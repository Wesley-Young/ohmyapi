import { GatewayError, type GatewayRequest } from '@ohmyapi/protocols';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { channelAccessible } from '../catalog/access.ts';
import type { ChannelConcurrency } from '../catalog/concurrency.ts';
import type { Database } from '../database/client.ts';
import { activeChannel, activeModel, availableSubscription } from '../database/query.ts';
import type { Endpoint, ReasoningEffortRule } from '../database/schema/index.ts';
import {
  aggregateChannelMembers,
  channelAvailableModels,
  channelEndpointFor,
  channelEndpoints,
  channels,
  effectiveChannelEndpoints,
  effectiveChannelModels,
  models,
  subscriptionAccounts,
} from '../database/schema/index.ts';
import { keyAllowsModel } from '../keys/access.ts';
import type { SubscriptionChannels } from './adapters.ts';
import type { AffinitySelection, ChannelAffinity } from './affinity.ts';
import type { ChannelHealth } from './health.ts';
import type { ForwardIdentity } from './identity.ts';

type Channel = typeof channels.$inferSelect;

/** Key 绑定的入口渠道和请求的模型；upstreamModel 和 reasoningEffortRules 是入口渠道为该模型配置的上游名称和推理强度规则。 */
export type EntryRoute = {
  model: { id: string; name: string; outputTokenLimit: number | null };
  channel: Channel;
  upstreamModel: string | null;
  reasoningEffortRules: ReasoningEffortRule[];
};

/** 执行渠道为模型配置的转发改写：上游名称（null 表示使用模型名称）和推理强度规则。 */
export type ExecutionCandidate = {
  channel: Channel;
  upstreamModel: string | null;
  reasoningEffortRules: ReasoningEffortRule[];
  /** 聚合渠道的订阅成员绑定的账号，按账号占用并发名额。 */
  account?: typeof subscriptionAccounts.$inferSelect;
};

/** 取出的执行渠道；release 释放这里占用的并发名额，可重复调用，直接使用的订阅渠道没有。 */
export type ExecutionRoute = ExecutionCandidate & { release?: () => void };

/** 执行请求的候选渠道，按尝试顺序排列；takeCandidate 每次取出一个。 */
export type ExecutionPlan = {
  entry: Channel;
  candidates: ExecutionCandidate[];
  affinity?: AffinitySelection;
};

/** API 渠道按渠道计数；未设置上限时只计数不限制。 */
export function reserveApiChannel(concurrency: ChannelConcurrency, channel: Channel) {
  return concurrency.tryAcquire(channel.id, channel.maxConcurrent ?? Number.POSITIVE_INFINITY);
}

/** 复用长连接时锁定执行渠道的连接配置快照，用于检测渠道配置变更。 */
export type LockedChannelSnapshot = {
  baseUrl: string | null;
  proxyUrlEncrypted: string | null;
  credentialEncrypted: string | null;
  subscriptionAccountId: string | null;
};

/** 校验 WebSocket 锁定的执行渠道仍然启用、支持透传、配置未变更且仍属于入口聚合渠道。 */
export async function resolveLockedChannel(options: {
  db: Database;
  channelId: string;
  snapshot: LockedChannelSnapshot;
  entryChannel: Channel;
  modelId: string;
  endpoint: Endpoint;
}): Promise<{ channel: Channel; upstreamModel: string | null; reasoningEffortRules: ReasoningEffortRule[] }> {
  const { db, channelId, snapshot, entryChannel, modelId, endpoint } = options;
  const [row] = await db
    .select({
      channel: channels,
      upstreamModel: channelAvailableModels.upstreamModel,
      reasoningEffortRules: channelAvailableModels.reasoningEffortRules,
    })
    .from(channels)
    .innerJoin(
      channelAvailableModels,
      and(eq(channelAvailableModels.channelId, channels.id), eq(channelAvailableModels.modelId, modelId)),
    )
    .innerJoin(
      channelEndpoints,
      and(eq(channelEndpoints.channelId, channels.id), eq(channelEndpoints.endpoint, channelEndpointFor(endpoint))),
    )
    .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));
  if (!row?.channel.enabled || row.channel.responsesWebsocketMode !== 'passthrough')
    throw new GatewayError(403, 'channel_changed', 'Upstream channel is disabled or no longer allows WebSocket');
  const c = row.channel;
  if (
    c.baseUrl !== snapshot.baseUrl ||
    c.proxyUrlEncrypted !== snapshot.proxyUrlEncrypted ||
    c.credentialEncrypted !== snapshot.credentialEncrypted ||
    c.subscriptionAccountId !== snapshot.subscriptionAccountId
  )
    throw new GatewayError(403, 'channel_changed', 'Upstream channel settings changed; reconnect required');
  if (entryChannel.type === 'aggregate') {
    const [member] = await db
      .select({ id: aggregateChannelMembers.memberChannelId })
      .from(aggregateChannelMembers)
      .where(
        and(
          eq(aggregateChannelMembers.aggregateChannelId, entryChannel.id),
          eq(aggregateChannelMembers.memberChannelId, c.id),
        ),
      );
    if (!member)
      throw new GatewayError(403, 'channel_changed', 'Upstream channel was removed from aggregate; reconnect required');
  }
  return {
    channel: c,
    upstreamModel: row.upstreamModel,
    reasoningEffortRules: row.reasoningEffortRules ?? [],
  };
}

/**
 * 列出执行请求的候选渠道。非聚合渠道只有入口渠道自己；聚合渠道的成员中，会话上次使用的成员排在最前，
 * 其余按优先级从高到低，同一优先级按权重随机排列。
 */
export async function planExecution(
  db: Database,
  subscriptions: SubscriptionChannels,
  route: EntryRoute,
  gatewayRequest: GatewayRequest,
  cache: ChannelAffinity,
  userId: string,
): Promise<ExecutionPlan> {
  const { channel: entry, model } = route;
  const { endpoint, transport, session } = gatewayRequest;
  if (entry.type !== 'aggregate') {
    if (transport === 'websocket' && entry.responsesWebsocketMode !== 'passthrough')
      throw new GatewayError(400, 'websocket_not_enabled', 'Responses WebSocket is not enabled for this channel');
    const { upstreamModel, reasoningEffortRules } = route;
    return { entry, candidates: [{ channel: entry, upstreamModel, reasoningEffortRules }] };
  }
  const affinity = session
    ? cache.lookup(entry.id, model.name, {
        family: session.family,
        value: JSON.stringify([userId, session.value]),
      })
    : undefined;
  // 聚合渠道的模型和端点是成员配置的并集，只有同时配置了请求模型和端点的成员可以执行请求。
  const rows = await db
    .select({
      channel: channels,
      member: aggregateChannelMembers,
      account: subscriptionAccounts,
      active: sql<boolean>`(${and(activeChannel(), availableSubscription())})`,
      upstreamModel: channelAvailableModels.upstreamModel,
      reasoningEffortRules: channelAvailableModels.reasoningEffortRules,
    })
    .from(aggregateChannelMembers)
    .innerJoin(channels, eq(channels.id, aggregateChannelMembers.memberChannelId))
    .leftJoin(subscriptionAccounts, eq(subscriptionAccounts.id, channels.subscriptionAccountId))
    .innerJoin(
      channelAvailableModels,
      and(eq(channelAvailableModels.channelId, channels.id), eq(channelAvailableModels.modelId, model.id)),
    )
    .innerJoin(
      channelEndpoints,
      and(eq(channelEndpoints.channelId, channels.id), eq(channelEndpoints.endpoint, channelEndpointFor(endpoint))),
    )
    .where(and(eq(aggregateChannelMembers.aggregateChannelId, entry.id), isNull(channels.deletedAt)))
    .orderBy(desc(aggregateChannelMembers.priority), channels.id);
  // 订阅不支持的参数由适配器删除或改写，不影响路由；WebSocket 请求只挑选开启透传的成员。
  const compatible = rows.filter(
    ({ channel, account }) =>
      (transport !== 'websocket' || channel.responsesWebsocketMode === 'passthrough') &&
      (channel.type === 'api' ||
        (channel.type === 'subscription' &&
          account !== null &&
          subscriptions.supportsEndpoint(account.provider, endpoint) &&
          (transport !== 'websocket' || subscriptions.supportsResponsesWebSocket(account.provider)))),
  );
  // 没有成员配置该组合时是请求不受支持；有成员配置但暂时停用时是渠道暂不可用。
  if (!compatible.length)
    throw new GatewayError(
      400,
      transport === 'websocket' ? 'websocket_not_enabled' : 'aggregate_request_unsupported',
      transport === 'websocket'
        ? 'No aggregate member enables Responses WebSocket for this model'
        : 'No member supports the requested model and endpoint',
    );
  // 订阅账号的模型冷却按发往上游的模型名记录；并发名额在取出候选时占用。
  const available = compatible.filter(
    ({ channel, account, active, upstreamModel }) =>
      active &&
      (channel.type === 'api' ||
        (account &&
          (!account.cooldownUntil || account.cooldownUntil.getTime() <= Date.now()) &&
          !(Date.parse(account.modelCooldowns[upstreamModel ?? model.name] ?? '') > Date.now()))),
  );
  const ordered: typeof available = [];
  for (let start = 0; start < available.length; ) {
    let end = start;
    while (end < available.length && available[end].member.priority === available[start].member.priority) end++;
    ordered.push(...weightedOrder(available.slice(start, end)));
    start = end;
  }
  const previous = affinity?.previous?.channelId;
  const bound = ordered.findIndex((row) => row.channel.id === previous);
  if (bound > 0) ordered.unshift(...ordered.splice(bound, 1));
  return {
    entry,
    affinity,
    candidates: ordered.map((row) => ({
      channel: row.channel,
      upstreamModel: row.upstreamModel,
      reasoningEffortRules: row.reasoningEffortRules ?? [],
      account: row.account ?? undefined,
    })),
  };
}

/** 按权重的随机顺序：权重越大越可能排在前面。 */
function weightedOrder<T extends { member: { weight: number } }>(rows: T[]) {
  const rest = [...rows];
  const result: T[] = [];
  while (rest.length) {
    let weight = Math.random() * rest.reduce((sum, row) => sum + row.member.weight, 0);
    let index = rest.findIndex((row) => {
      weight -= row.member.weight;
      return weight < 0;
    });
    if (index < 0) index = rest.length - 1;
    result.push(...rest.splice(index, 1));
  }
  return result;
}

/**
 * 取出下一个执行渠道并占用并发名额：API 渠道按渠道计数，聚合渠道的订阅成员按账号计数；
 * 直接使用的订阅渠道由适配器按账号占用。优先取未熔断的候选，都在熔断时按原顺序取。
 * 占不到名额的候选直接移除；没有可用候选时返回 undefined。
 */
export function takeCandidate(
  plan: ExecutionPlan,
  subscriptions: SubscriptionChannels,
  concurrency: ChannelConcurrency,
  health: ChannelHealth,
): ExecutionRoute | undefined {
  const { candidates } = plan;
  while (candidates.length) {
    const index = Math.max(
      0,
      candidates.findIndex((candidate) => health.ready(candidate.channel.id)),
    );
    const [candidate] = candidates.splice(index, 1);
    const { channel, account } = candidate;
    if (channel.type !== 'api' && !account) return candidate;
    const release =
      channel.type === 'api'
        ? reserveApiChannel(concurrency, channel)
        : account && subscriptions.reserve(account.id, account.maxConcurrent);
    if (release) return { ...candidate, release };
  }
  return undefined;
}

/** 第一次取候选就没有可用渠道时的错误。 */
export function noCandidate(plan: ExecutionPlan) {
  return plan.entry.type === 'aggregate'
    ? new GatewayError(503, 'aggregate_unavailable', 'No aggregate member is currently available')
    : new GatewayError(429, 'channel_concurrency_exceeded', 'The channel concurrency limit was reached');
}

/** 校验用户的渠道权限、模型与端点，使用 Key 时同时校验模型授权。 */
export async function resolveEntryRoute(
  db: Database,
  identity: ForwardIdentity,
  gatewayRequest: GatewayRequest,
  details: { modelName?: string; upstreamTimeoutMs?: number },
): Promise<EntryRoute> {
  const { endpoint, target } = gatewayRequest;
  const requestedModel = target.model;
  const [model] = await db
    .select({
      id: models.id,
      name: models.name,
      outputKind: models.outputKind,
      outputTokenLimit: models.outputTokenLimit,
    })
    .from(models)
    .where(and(eq(models.name, requestedModel), activeModel()));
  if (!model) throw new GatewayError(404, 'model_not_found', 'Unknown or disabled model');
  if ((model.outputKind === 'image') !== (gatewayRequest.operation === 'image'))
    throw new GatewayError(400, 'model_endpoint_mismatch', 'The model output type does not support this endpoint');
  details.modelName = model.name;

  if (!identity.channelId)
    throw new GatewayError(403, 'channel_unbound', 'Bind this legacy API Key to a channel before using it');
  // Key 的模型授权与渠道路由互不依赖，并行查询；渠道访问规则与 canUseChannel 相同，随路由一起判断。
  const access = channelAccessible(identity.user);
  const [modelAllowed, [route]] = await Promise.all([
    identity.key ? keyAllowsModel(db, identity.key, model.id) : true,
    db
      .select({
        channel: channels,
        accessible: access ? sql<boolean>`(${access})` : sql<boolean>`true`,
        upstreamModel: channelAvailableModels.upstreamModel,
        reasoningEffortRules: channelAvailableModels.reasoningEffortRules,
      })
      .from(channels)
      .innerJoin(effectiveChannelModels, eq(effectiveChannelModels.channelId, channels.id))
      .innerJoin(effectiveChannelEndpoints, eq(effectiveChannelEndpoints.channelId, channels.id))
      // 聚合渠道不配置上游名称和推理强度规则，由选中的子渠道提供。
      .leftJoin(
        channelAvailableModels,
        and(eq(channelAvailableModels.channelId, channels.id), eq(channelAvailableModels.modelId, model.id)),
      )
      .where(
        and(
          eq(channels.id, identity.channelId),
          activeChannel(),
          eq(effectiveChannelModels.modelId, model.id),
          eq(effectiveChannelEndpoints.endpoint, channelEndpointFor(endpoint)),
        ),
      ),
  ]);
  if (!modelAllowed) throw new GatewayError(403, 'model_forbidden', 'API Key does not authorize this model');
  if (!route)
    throw new GatewayError(503, 'channel_unavailable', 'The selected channel does not provide this model and endpoint');
  details.upstreamTimeoutMs = route.channel.timeoutMs;

  if (!route.accessible) throw new GatewayError(403, 'channel_forbidden', 'Channel is not authorized for this user');
  const configured = route.channel.type !== 'aggregate';
  return {
    model,
    channel: route.channel,
    upstreamModel: configured ? route.upstreamModel : null,
    reasoningEffortRules: configured ? (route.reasoningEffortRules ?? []) : [],
  };
}

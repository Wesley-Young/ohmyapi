import { GatewayError, type GatewayRequest, withRequestModel, withRequestReasoningEffort } from '@ohmyapi/protocols';
import type { RequestLifecycle } from '@ohmyapi/relay';

import { errorDetails } from '../../core/logging.ts';
import { validateBillableRequest } from '../billing/admission.ts';
import type { BillingService } from '../billing/service.ts';
import type { Database } from '../database/client.ts';
import { type channels, type ReasoningEffortRule, requestAttempts } from '../database/schema/index.ts';
import type { SampleInput } from '../moderation/sampler.ts';
import type { PricingService } from '../pricing/service.ts';
import { type ChannelAdapter, channelAdapter, type SubscriptionChannels } from './adapters.ts';
import type { AffinitySelection } from './affinity.ts';
import type { ForwardBillingSession } from './billing-session.ts';
import type { HealthReport } from './health.ts';
import type { ForwardIdentity } from './identity.ts';

import { randomUUID } from 'node:crypto';

type Channel = typeof channels.$inferSelect;

/** 选择渠道时占用的名额与适配器占用的上游资源一起释放；两者可能是同一个释放函数，重复调用没有副作用。 */
export const releaseBoth = (reservation?: () => void, release?: () => void) => () => {
  reservation?.();
  release?.();
};

/**
 * 会话历史开头产生于其他上游的条数。聚合渠道按会话选择成员；此前没有确认过的成员，或本次换了成员时，
 * 此前的全部历史都可能来自其他上游。仍由同一成员执行时沿用绑定记录的条数，客户端回退历史时不超过当前条数。
 * 非聚合渠道始终由同一渠道执行。
 */
export function foreignHistoryCount(
  affinity: AffinitySelection | undefined,
  channelId: string,
  request: GatewayRequest,
): number {
  if (!affinity) return 0;
  const length = request.historyLength;
  const { previous } = affinity;
  return previous?.channelId === channelId ? Math.min(previous.foreignHistory, length) : length;
}

/** 按执行渠道的上游模型名与推理强度规则派生本次尝试的请求模型，未改写时保留原始字节。 */
export async function deriveAttemptRequest(
  inboundRequest: GatewayRequest,
  upstreamModel: string | null,
  reasoningEffortRules: readonly ReasoningEffortRule[],
): Promise<GatewayRequest> {
  return withRequestReasoningEffort(await withRequestModel(inboundRequest, upstreamModel), reasoningEffortRules);
}

type PreparedAttemptBase = {
  billingRequest?: GatewayRequest;
  fastMultiplier?: number;
  fastRequested?: boolean;
  release?: () => void;
  usesModelOutputLimit?: boolean;
};

/**
 * 统一执行单次计费尝试的前置准备：派生尝试请求 → 写入尝试记录 → 锁价 → 准入校验 → 配置采集器 →
 * 调用渠道适配器准备上游请求 → 计费预占/重路由并标记转发。HTTP 与 WebSocket 共享这一骨架。
 */
export async function prepareBillableAttempt<TPrepared extends PreparedAttemptBase>(options: {
  db: Database;
  pricing: PricingService;
  billing: BillingService;
  subscriptions: SubscriptionChannels;
  requestId: string;
  receivedAt: Date;
  identity: ForwardIdentity;
  model: { id: string; outputTokenLimit: number | null };
  entryChannel: Channel;
  executionChannel: Channel;
  upstreamModel: string | null;
  reasoningEffortRules: readonly ReasoningEffortRule[];
  inboundRequest: GatewayRequest;
  lifecycle: RequestLifecycle;
  session: ForwardBillingSession;
  billingStarted: boolean;
  allowPreviousResponseId?: boolean;
  timeoutMs: number;
  prepare: (context: { adapter: ChannelAdapter; attemptRequest: GatewayRequest }) => Promise<TPrepared>;
}): Promise<{ adapter: ChannelAdapter; attemptRequest: GatewayRequest; prepared: TPrepared }> {
  const {
    db,
    pricing,
    billing,
    subscriptions,
    requestId,
    receivedAt,
    identity,
    model,
    entryChannel,
    executionChannel,
    upstreamModel,
    reasoningEffortRules,
    inboundRequest,
    lifecycle,
    session,
    billingStarted,
    allowPreviousResponseId,
    timeoutMs,
    prepare,
  } = options;
  const { abort } = lifecycle;

  // 价格、倍率和输出上限按请求的模型；适配器、计费估算和上游收到的是改写为上游名称和渠道推理强度的请求。
  const attemptRequest = await deriveAttemptRequest(inboundRequest, upstreamModel, reasoningEffortRules);
  const attemptId = randomUUID();
  await db.insert(requestAttempts).values({
    id: attemptId,
    requestId,
    sequence: session.attempts,
    channelId: executionChannel.id,
    channelName: executionChannel.name,
    channelType: executionChannel.type,
    subscriptionAccountId: executionChannel.subscriptionAccountId,
    upstreamModel,
  });
  session.attemptId = attemptId;

  const adapter = await channelAdapter(executionChannel, subscriptions);
  const lockedPrice = await pricing.lockRoute(model.id, receivedAt, entryChannel.id, executionChannel.id);
  if (!lockedPrice) throw new GatewayError(503, 'price_missing', 'No price is configured for this model');

  const { outputLimit: requestedOutputLimit, search } = validateBillableRequest(
    attemptRequest,
    model.outputTokenLimit,
    { allowPreviousResponseId },
  );
  session.collector.configureSearch(search);
  session.collector.configureRequest(attemptRequest.raw.parsed);
  session.upstreamTimeoutMs = timeoutMs;
  lifecycle.setTimeout('upstream_timeout', timeoutMs);
  lifecycle.syncClientAbort();

  const prepared = await prepare({ adapter, attemptRequest });
  lifecycle.releaseUpstream = releaseBoth(lifecycle.releaseUpstream, prepared.release);
  try {
    const outputLimit = prepared.usesModelOutputLimit ? (model.outputTokenLimit ?? undefined) : requestedOutputLimit;
    // 渠道规则和适配器（如强制工具调用时移除）都可能改写推理强度，采用实际发往上游的请求模型。
    session.collector.observeServiceTier = prepared.fastMultiplier !== undefined;
    const reservationInput = {
      requestId,
      userId: identity.user.id,
      modelId: model.id,
      channelId: entryChannel.id,
      subscriptionAccountId: executionChannel.subscriptionAccountId,
      price: { ...lockedPrice, fastMultiplier: prepared.fastMultiplier, fastRequested: prepared.fastRequested },
      outputLimit,
      request: prepared.billingRequest ?? attemptRequest,
    };
    if (billingStarted) {
      await billing.reroute(reservationInput, attemptId);
    } else {
      await billing.reserve(reservationInput);
      lifecycle.syncClientAbort();
      if (abort.signal.aborted)
        throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
      await billing.forwarding(requestId, attemptId);
    }
  } catch (error) {
    prepared.release?.();
    throw error;
  }
  return { adapter, attemptRequest, prepared };
}

/** 构造内容审计采样输入，始终使用不可变的入站请求模型。 */
export function buildModerationSampleInput(options: {
  requestId: string;
  identity: ForwardIdentity;
  inboundRequest: GatewayRequest;
  entry: Channel;
  execution: Channel;
}): SampleInput {
  return {
    requestId: options.requestId,
    userId: options.identity.user.id,
    apiKeyId: options.identity.key?.id ?? null,
    request: options.inboundRequest,
    entry: options.entry,
    execution: options.execution,
  };
}

/** 统一归类网关异常并上报渠道熔断状态，供 HTTP 转发与 WebSocket 轮次共用。 */
export function recordGatewayFailure(options: {
  error: unknown;
  abort: AbortController;
  session: ForwardBillingSession;
  report?: HealthReport;
}): GatewayError {
  const { error, abort, session, report } = options;
  session.failureDetails = errorDetails(error);
  const failure =
    error instanceof GatewayError
      ? error
      : session.notSent
        ? new GatewayError(502, 'upstream_unreachable', 'Unable to connect to the upstream service')
        : new GatewayError(
            abort.signal.reason === 'upstream_timeout' ? 504 : 502,
            abort.signal.reason === 'upstream_timeout' ? 'upstream_timeout' : 'gateway_error',
            'Unable to complete the upstream request',
          );
  // 已发出但没有收到响应（连接失败、超时、连接重置）计入熔断；客户端断开和停止服务与渠道无关。
  const reason = abort.signal.reason;
  if (
    session.dispatched &&
    session.upstreamStatus === undefined &&
    !(error instanceof GatewayError) &&
    reason !== 'client_disconnected' &&
    reason !== 'server_shutdown'
  )
    report?.failure(failure.code);
  else report?.neutral();
  session.httpStatus = failure.status;
  return failure;
}

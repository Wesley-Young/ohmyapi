import { serviceToken } from '@fraqjs/kernel';
import { isGeminiPathModel, isImageEndpoint } from '@ohmyapi/protocols';
import { and, asc, eq, inArray, isNotNull, isNull, max, min, notInArray, or, sql } from 'drizzle-orm';

import { AppError } from '../../core/errors.ts';
import { type EventLogger, errorDetails, formatEvent } from '../../core/logging.ts';
import { formatMoney, parseMoney } from '../../core/money.ts';
import type { CredentialVault } from '../../core/vault.ts';
import type { AuthService, Principal } from '../auth/service.ts';
import type { Database, Transaction } from '../database/client.ts';
import { compatibleModelEndpoint } from '../database/query.ts';
import {
  aggregateChannelMembers,
  channelAvailableModels,
  channelEndpoints,
  channelModelPrices,
  channels,
  effectiveChannelEndpoints,
  effectiveChannelModels,
  models,
  priceRules,
  type ReasoningEffortRule,
  subscriptionAccounts,
} from '../database/schema/index.ts';
import { channelProxy } from '../outbound/channel-proxy.ts';
import type { OutboundHttp } from '../outbound/index.ts';
import {
  providerEndpoints,
  providerSupports,
  providerSupportsResponsesCompression,
  providerSupportsResponsesWebSocket,
} from '../subscription/providers.ts';
import type { SubscriptionService } from '../subscription/service.ts';
import { auditCatalog } from './audit.ts';
import type { ChannelConcurrency } from './concurrency.ts';
import { compareChannels } from './order.ts';
import type { ChannelInput, FetchChannelModelsInput, SyncSubscriptionChannelsInput } from './schemas.ts';
import { fetchUpstreamModels, type UpstreamModelsTrace } from './upstream-models.ts';

type Channel = typeof channels.$inferSelect;
type ConfiguredModel = {
  name: string;
  multiplier: string | null;
  upstreamModel: string | null;
  reasoningEffortRules: ReasoningEffortRule[];
};

/** 透传倍率渠道的倍率区间；其他渠道或没有可用子渠道时为 null。 */
function passthroughRange(pricingMode: string, range: { minimum: bigint | null; maximum: bigint | null } | undefined) {
  if (pricingMode !== 'passthrough' || range?.minimum == null || range.maximum == null) return null;
  return { minimum: formatMoney(range.minimum), maximum: formatMoney(range.maximum) };
}

export class CatalogService {
  static readonly token = serviceToken<CatalogService>('ohmyapi/catalog');
  private readonly db: Database;
  private readonly auth: AuthService;
  private readonly vault: CredentialVault;
  private readonly subscription: SubscriptionService;
  private readonly outbound: OutboundHttp;
  private readonly concurrency: ChannelConcurrency;
  private readonly logger: EventLogger;
  private readonly channelInvalidationListeners = new Set<(channelId: string, reason: string) => void>();
  constructor(deps: {
    db: Database;
    auth: AuthService;
    vault: CredentialVault;
    subscription: SubscriptionService;
    outbound: OutboundHttp;
    concurrency: ChannelConcurrency;
    logger: EventLogger;
  }) {
    this.db = deps.db;
    this.auth = deps.auth;
    this.vault = deps.vault;
    this.subscription = deps.subscription;
    this.outbound = deps.outbound;
    this.concurrency = deps.concurrency;
    this.logger = deps.logger;
  }

  /** 订阅渠道禁用、删除或连接配置变更事件，用于主动释放长连接。 */
  onChannelInvalidated(listener: (channelId: string, reason: string) => void) {
    this.channelInvalidationListeners.add(listener);
    return () => {
      this.channelInvalidationListeners.delete(listener);
    };
  }

  private notifyChannelInvalidated(channelId: string, reason: string) {
    for (const listener of this.channelInvalidationListeners) listener(channelId, reason);
  }

  async list() {
    const [channelRows, modelRows, channelScopes, available, rewrites, activePrices, members, multiplierRanges] =
      await Promise.all([
        this.db
          .select({
            id: channels.id,
            name: channels.name,
            description: channels.description,
            type: channels.type,
            pricingMode: channels.pricingMode,
            responsesWebsocketMode: channels.responsesWebsocketMode,
            responsesRequestCompression: channels.responsesRequestCompression,
            subscription: {
              id: subscriptionAccounts.id,
              provider: subscriptionAccounts.provider,
              credentialEncrypted: subscriptionAccounts.credentialEncrypted,
              maxConcurrent: subscriptionAccounts.maxConcurrent,
              expiresAt: subscriptionAccounts.expiresAt,
              errorCode: subscriptionAccounts.errorCode,
              cooldownUntil: subscriptionAccounts.cooldownUntil,
              modelCooldowns: subscriptionAccounts.modelCooldowns,
            },
            baseUrl: channels.baseUrl,
            proxyUrlEncrypted: channels.proxyUrlEncrypted,
            enabled: channels.enabled,
            isPublic: channels.isPublic,
            timeoutMs: channels.timeoutMs,
            maxConcurrent: channels.maxConcurrent,
            multiplierMicros: channels.multiplierMicros,
            moderation: {
              samplePpm: channels.moderationSamplePpm,
              dailyFloor: channels.moderationDailyFloor,
              includeOutput: channels.moderationIncludeOutput,
            },
          })
          .from(channels)
          .leftJoin(subscriptionAccounts, eq(channels.subscriptionAccountId, subscriptionAccounts.id))
          .where(isNull(channels.deletedAt)),
        this.db.select().from(models).where(isNull(models.deletedAt)).orderBy(asc(models.name)),
        this.db.select().from(effectiveChannelEndpoints),
        this.db.select().from(effectiveChannelModels),
        this.db
          .select({
            channelId: channelAvailableModels.channelId,
            modelId: channelAvailableModels.modelId,
            upstreamModel: channelAvailableModels.upstreamModel,
            reasoningEffortRules: channelAvailableModels.reasoningEffortRules,
          })
          .from(channelAvailableModels)
          .where(
            or(
              isNotNull(channelAvailableModels.upstreamModel),
              sql`${channelAvailableModels.reasoningEffortRules} <> '[]'::jsonb`,
            ),
          ),
        this.db.select({ modelId: priceRules.modelId }).from(priceRules).where(eq(priceRules.kind, 'default')),
        this.db.select().from(aggregateChannelMembers),
        // 透传倍率按子渠道对各模型实际适用的倍率取区间。
        this.db
          .select({
            channelId: channelModelPrices.channelId,
            minimum: min(channelModelPrices.multiplierMicros),
            maximum: max(channelModelPrices.multiplierMicros),
          })
          .from(channelModelPrices)
          .groupBy(channelModelPrices.channelId),
      ]);
    channelRows.sort(compareChannels);
    return {
      subscriptionEndpoints: providerEndpoints,
      channels: channelRows.map(({ multiplierMicros, proxyUrlEncrypted, ...c }) => ({
        ...c,
        proxyUrl: proxyUrlEncrypted ? this.vault.decrypt(proxyUrlEncrypted) : null,
        active: c.type === 'api' ? this.concurrency.active(c.id) : 0,
        subscription: c.subscription
          ? {
              provider: c.subscription.provider,
              email: this.subscription.accountEmail(c.subscription.credentialEncrypted, c.subscription.provider),
              maxConcurrent: c.subscription.maxConcurrent,
              expiresAt: c.subscription.expiresAt?.toISOString() ?? null,
              errorCode: c.subscription.errorCode,
              cooldownUntil: c.subscription.cooldownUntil?.toISOString() ?? null,
              modelCooldowns: c.subscription.modelCooldowns,
              active: this.subscription.activeRequests(c.subscription.id),
            }
          : null,
        members: members
          .filter((member) => member.aggregateChannelId === c.id)
          .map((member) => ({
            channelId: member.memberChannelId,
            priority: member.priority,
            weight: member.weight,
          })),
        multiplier: formatMoney(multiplierMicros),
        multiplierRange: passthroughRange(
          c.pricingMode,
          multiplierRanges.find((r) => r.channelId === c.id),
        ),
        availableModels: available
          .filter((a) => a.channelId === c.id && modelRows.some((m) => m.id === a.modelId))
          .map((a) => {
            const rewrite = rewrites.find((r) => r.channelId === a.channelId && r.modelId === a.modelId);
            return {
              modelId: a.modelId,
              multiplier: a.multiplierMicros === null ? null : formatMoney(a.multiplierMicros),
              upstreamModel: rewrite?.upstreamModel ?? null,
              reasoningEffortRules: rewrite?.reasoningEffortRules ?? [],
            };
          }),
        endpoints: channelScopes.filter((s) => s.channelId === c.id).map((s) => s.endpoint),
      })),
      models: modelRows.map((m) => ({
        id: m.id,
        name: m.name,
        outputKind: m.outputKind,
        enabled: m.enabled,
        inputTokenLimit: m.inputTokenLimit,
        outputTokenLimit: m.outputTokenLimit,
        priced: activePrices.some((p) => p.modelId === m.id),
      })),
    };
  }

  async fetchChannelModels(principal: Principal, input: FetchChannelModelsInput) {
    const credential = await this.auth.authorized(principal, { admin: true }, async (tx) => {
      const [existing] = input.id
        ? await tx
            .select()
            .from(channels)
            .where(and(eq(channels.id, input.id), isNull(channels.deletedAt)))
        : [];
      if (input.id && !existing) throw new AppError('not_found', '渠道不存在');
      if (existing && existing.type !== 'api') throw new AppError('bad_request', '该渠道类型暂不支持拉取模型');
      if (input.credential) return input.credential;
      if (existing?.credentialEncrypted) return this.vault.decrypt(existing.credentialEncrypted);
      throw new AppError('bad_request', '请先填写上游凭据');
    });
    const proxyUrl = await channelProxy(this.auth, this.vault, principal, input.id, input.proxyUrl);
    const request = this.outbound.forProxy(proxyUrl);
    const signal = AbortSignal.timeout(20_000);
    const trace: UpstreamModelsTrace = { stage: 'fetch', format: 'openai', bytes: 0 };
    const startedAt = Date.now();
    let result: Awaited<ReturnType<typeof fetchUpstreamModels>>;
    try {
      result = await fetchUpstreamModels(request, input.baseUrl, credential, signal, trace);
    } catch (error) {
      this.logger.warn(
        formatEvent('上游模型列表获取失败', {
          actorId: principal.user.id,
          channelId: input.id,
          stage: trace.stage,
          format: trace.format,
          timedOut: signal.aborted,
          httpStatus: trace.httpStatus,
          durationMs: Date.now() - startedAt,
          responseBytes: trace.bytes,
          ...errorDetails(error),
        }),
      );
      if (error instanceof AppError) throw error;
      throw new AppError('bad_request', '无法获取上游模型，请检查地址、凭据和连接后重试');
    }
    this.logger.debug(
      formatEvent('上游模型列表获取完成', {
        actorId: principal.user.id,
        channelId: input.id,
        modelCount: result.names.length,
        ignored: result.ignored,
        durationMs: Date.now() - startedAt,
      }),
    );
    return result;
  }

  async saveChannel(principal: Principal, input: ChannelInput) {
    const credentials =
      input.type === 'subscription' && input.subscription
        ? await this.subscription.prepareCredentials(
            principal,
            input.subscription,
            await channelProxy(this.auth, this.vault, principal, input.id, input.proxyUrl),
          )
        : undefined;
    const result = await this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [existing] = input.id
        ? await tx
            .select()
            .from(channels)
            .where(and(eq(channels.id, input.id), isNull(channels.deletedAt)))
            .for('update')
        : [];
      if (input.id && !existing) throw new AppError('not_found', '渠道不存在');
      const pricingMode = input.pricingMode ?? existing?.pricingMode ?? 'unified';
      if (input.type !== 'aggregate' && pricingMode !== 'unified')
        throw new AppError('bad_request', '仅聚合渠道支持透传倍率');
      const passthrough = pricingMode === 'passthrough';
      // 未提交模型列表、上游名称或推理强度规则时沿用已有配置；透传倍率的聚合渠道不单独配置模型。
      const previous = existing ? await this.configuredModels(tx, existing.id) : [];
      const configuredModels = passthrough
        ? []
        : (input.availableModels?.map((model) => {
            const before = previous.find((entry) => entry.name === model.name);
            const upstreamModel =
              model.upstreamModel === undefined ? (before?.upstreamModel ?? null) : model.upstreamModel;
            return {
              name: model.name,
              multiplier: model.multiplier,
              upstreamModel: upstreamModel === model.name ? null : upstreamModel,
              reasoningEffortRules: model.reasoningEffortRules ?? before?.reasoningEffortRules ?? [],
            };
          }) ?? previous);
      const aggregateModels = await this.validateChannelType(tx, input, existing, configuredModels);
      const duplicateNames = input.createAggregate ? [input.name, input.createAggregate.name] : [input.name];
      const duplicates = await tx
        .select({ id: channels.id, name: channels.name })
        .from(channels)
        .where(and(inArray(channels.name, duplicateNames), isNull(channels.deletedAt)));
      if (duplicates.some((item) => item.name === input.name && item.id !== input.id))
        throw new AppError('conflict', '渠道名称已存在');
      if (input.createAggregate && duplicates.some((item) => item.name === input.createAggregate?.name))
        throw new AppError('conflict', '聚合渠道名称已存在');
      const names = (input.type === 'aggregate' ? aggregateModels : configuredModels).map((m) => m.name).sort();
      const resolved = await this.ensureModels(
        tx,
        actor.id,
        names,
        input.type !== 'aggregate',
        input.endpoints.length > 0 && input.endpoints.every((endpoint) => isImageEndpoint(endpoint)) ? 'image' : 'text',
      );
      const available = resolved.map((model) => {
        const configured = configuredModels.find((row) => row.name === model.name);
        if (
          model.outputKind === 'text' &&
          input.endpoints.includes('/v1beta/generateContent') &&
          configured?.upstreamModel &&
          !isGeminiPathModel(configured.upstreamModel)
        )
          throw new AppError(
            'bad_request',
            `Gemini 上游模型名只能包含字母、数字、_、- 和 .：${configured.upstreamModel}`,
          );
        return {
          modelId: model.id,
          multiplier: configured?.multiplier ?? null,
          upstreamModel: configured?.upstreamModel ?? null,
          reasoningEffortRules: configured?.reasoningEffortRules ?? [],
        };
      });
      const subscriptionAccountId =
        input.type === 'subscription' && input.subscription
          ? await this.subscription.saveAccount(
              tx,
              {
                id: existing?.subscriptionAccountId ?? undefined,
                name: input.name,
                enabled: input.enabled,
                maxConcurrent: input.subscription.maxConcurrent,
                provider: input.subscription.provider,
              },
              credentials,
            )
          : null;
      const values = this.channelValues(input, existing, pricingMode, subscriptionAccountId);
      const row = await this.writeChannel(tx, existing, values, input, available, passthrough);
      const attachments = input.attachToAggregates?.length
        ? input.attachToAggregates
        : input.attachToAggregate
          ? [input.attachToAggregate]
          : [];
      const attachedToAggregates: { channelId: string; name: string; priority: number; weight: number }[] = [];
      if (attachments.length) {
        const targetIds = attachments.map((item) => item.channelId).sort();
        const targets = await tx
          .select({ id: channels.id, name: channels.name, type: channels.type })
          .from(channels)
          .where(and(inArray(channels.id, targetIds), isNull(channels.deletedAt)))
          .orderBy(channels.id)
          .for('update');
        const targetById = new Map(targets.map((target) => [target.id, target]));
        if (targets.length !== targetIds.length || targets.some((target) => target.type !== 'aggregate'))
          throw new AppError('bad_request', '目标聚合渠道不存在或已删除');
        const existingMembers = await tx
          .select({ aggregateChannelId: aggregateChannelMembers.aggregateChannelId })
          .from(aggregateChannelMembers)
          .where(inArray(aggregateChannelMembers.aggregateChannelId, targetIds));
        const memberCounts = new Map<string, number>();
        for (const item of existingMembers)
          memberCounts.set(item.aggregateChannelId, (memberCounts.get(item.aggregateChannelId) ?? 0) + 1);
        for (const item of attachments) {
          const aggregate = targetById.get(item.channelId);
          if (!aggregate) throw new AppError('bad_request', '目标聚合渠道不存在或已删除');
          if ((memberCounts.get(aggregate.id) ?? 0) >= 100)
            throw new AppError('bad_request', `聚合渠道「${aggregate.name}」最多包含 100 个子渠道`);
        }
        await tx.insert(aggregateChannelMembers).values(
          attachments.map((item) => ({
            aggregateChannelId: item.channelId,
            memberChannelId: row.id,
            priority: item.priority,
            weight: item.weight,
          })),
        );
        for (const item of attachments) {
          const aggregate = targetById.get(item.channelId);
          if (aggregate) {
            attachedToAggregates.push({
              channelId: aggregate.id,
              name: aggregate.name,
              priority: item.priority,
              weight: item.weight,
            });
          }
        }
      }
      let createdAggregate: { id: string; name: string } | undefined;
      if (input.createAggregate) {
        const childModels = await this.aggregateMemberModels(tx, [row.id], input.enabled);
        const aggPricingMode = input.createAggregate.pricingMode;
        const aggPassthrough = aggPricingMode === 'passthrough';
        const aggMultiplierMicros = aggPassthrough
          ? parseMoney('1')
          : parseMoney(input.createAggregate.multiplier ?? '1');
        const [aggRow] = await tx
          .insert(channels)
          .values({
            name: input.createAggregate.name,
            description: input.createAggregate.description ?? null,
            type: 'aggregate',
            pricingMode: aggPricingMode,
            responsesWebsocketMode: 'off',
            responsesRequestCompression: 'off',
            baseUrl: null,
            proxyUrlEncrypted: null,
            subscriptionAccountId: null,
            enabled: input.enabled,
            isPublic: input.createAggregate.isPublic,
            timeoutMs: input.timeoutMs,
            maxConcurrent: null,
            multiplierMicros: aggMultiplierMicros,
            credentialEncrypted: null,
            moderationSamplePpm: 0,
            moderationDailyFloor: 0,
            moderationIncludeOutput: false,
          })
          .returning({ id: channels.id });
        await tx.insert(aggregateChannelMembers).values({
          aggregateChannelId: aggRow.id,
          memberChannelId: row.id,
          priority: 0,
          weight: 1,
        });
        if (!aggPassthrough && childModels.length) {
          await tx.insert(channelAvailableModels).values(
            childModels.map((model) => ({
              channelId: aggRow.id,
              modelId: model.id,
              multiplierMicros: null,
              upstreamModel: null,
              reasoningEffortRules: [],
            })),
          );
        }
        await auditCatalog(tx, actor.id, 'channel.save', aggRow.id, {
          name: input.createAggregate.name,
          description: input.createAggregate.description ?? null,
          type: 'aggregate',
          endpoints: [],
          enabled: input.enabled,
          isPublic: input.createAggregate.isPublic,
          pricingMode: aggPricingMode,
          responsesWebsocketMode: 'off',
          responsesRequestCompression: 'off',
          multiplier: formatMoney(aggMultiplierMicros),
          availableModels: aggPassthrough
            ? []
            : childModels.map((model) => ({
                name: model.name,
                multiplier: null,
                upstreamModel: null,
                reasoningEffortRules: [],
              })),
          members: [{ channelId: row.id, priority: 0, weight: 1 }],
          credentialChanged: false,
          proxyChanged: false,
          proxyEnabled: false,
          moderation: { samplePpm: 0, dailyFloor: 0, includeOutput: false },
        });
        createdAggregate = { id: aggRow.id, name: input.createAggregate.name };
      }
      const connectionInvalidated = Boolean(
        existing &&
          (!values.enabled ||
            values.responsesWebsocketMode === 'off' ||
            values.baseUrl !== existing.baseUrl ||
            values.proxyUrlEncrypted !== existing.proxyUrlEncrypted ||
            values.credentialEncrypted !== existing.credentialEncrypted ||
            values.subscriptionAccountId !== existing.subscriptionAccountId ||
            !input.endpoints.includes('/v1/responses')),
      );
      await auditCatalog(tx, actor.id, 'channel.save', row.id, {
        name: input.name,
        description: values.description,
        type: input.type,
        endpoints: input.endpoints,
        enabled: input.enabled,
        isPublic: input.isPublic,
        pricingMode,
        responsesWebsocketMode: values.responsesWebsocketMode,
        responsesRequestCompression: values.responsesRequestCompression,
        multiplier: formatMoney(values.multiplierMicros),
        availableModels: configuredModels,
        members: input.members,
        ...(attachedToAggregates.length === 1 ? { attachedToAggregate: attachedToAggregates[0] } : {}),
        ...(attachedToAggregates.length > 0 ? { attachedToAggregates } : {}),
        ...(createdAggregate ? { createdAggregate } : {}),
        credentialChanged: Boolean(input.credential || credentials),
        proxyChanged: values.proxyUrlEncrypted !== (existing?.proxyUrlEncrypted ?? null),
        proxyEnabled: Boolean(values.proxyUrlEncrypted),
        maxConcurrent: input.type === 'api' ? values.maxConcurrent : input.subscription?.maxConcurrent,
        moderation: {
          samplePpm: values.moderationSamplePpm,
          dailyFloor: values.moderationDailyFloor,
          includeOutput: values.moderationIncludeOutput,
        },
      });
      const priced = resolved.length
        ? await tx
            .select({ modelId: priceRules.modelId })
            .from(priceRules)
            .where(
              and(
                inArray(
                  priceRules.modelId,
                  resolved.map((m) => m.id),
                ),
                eq(priceRules.kind, 'default'),
              ),
            )
        : [];
      return {
        ...row,
        createdAggregate,
        connectionInvalidated,
        unpricedModels: resolved.filter((m) => !priced.some((p) => p.modelId === m.id)),
      };
    });
    if (result.connectionInvalidated) this.notifyChannelInvalidated(result.id, 'channel configuration changed');
    if (input.type === 'subscription' && input.subscription?.callbackUrl)
      this.subscription.consumeAuthorization(principal, input.subscription.callbackUrl, input.subscription.provider);
    const { connectionInvalidated: _, ...saved } = result;
    return saved;
  }

  private async configuredModels(tx: Transaction, channelId: string): Promise<ConfiguredModel[]> {
    const rows = await tx
      .select({
        name: models.name,
        multiplierMicros: channelAvailableModels.multiplierMicros,
        upstreamModel: channelAvailableModels.upstreamModel,
        reasoningEffortRules: channelAvailableModels.reasoningEffortRules,
      })
      .from(channelAvailableModels)
      .innerJoin(models, eq(models.id, channelAvailableModels.modelId))
      .where(and(eq(channelAvailableModels.channelId, channelId), isNull(models.deletedAt)));
    return rows.map((model) => ({
      name: model.name,
      multiplier: model.multiplierMicros === null ? null : formatMoney(model.multiplierMicros),
      upstreamModel: model.upstreamModel,
      reasoningEffortRules: model.reasoningEffortRules,
    }));
  }

  /** 按渠道类型校验连接、端点和子渠道；聚合渠道返回子渠道模型的并集。 */
  private async validateChannelType(
    tx: Transaction,
    input: ChannelInput,
    existing: Channel | undefined,
    configuredModels: ConfiguredModel[],
  ) {
    if (input.type === 'aggregate' && configuredModels.some((model) => model.upstreamModel !== null))
      throw new AppError('bad_request', '聚合渠道的上游模型名由子渠道配置');
    if (input.type === 'aggregate' && configuredModels.some((model) => model.reasoningEffortRules.length))
      throw new AppError('bad_request', '聚合渠道的推理强度映射由子渠道配置');
    if (existing && existing.type !== input.type)
      throw new AppError('bad_request', '渠道类型创建后不可更改，请新建渠道');
    if (input.attachToAggregate && input.attachToAggregates?.length)
      throw new AppError('bad_request', '请勿同时传入 attachToAggregate 和 attachToAggregates');
    const hasAttachments = Boolean(input.attachToAggregate || input.attachToAggregates?.length);
    if (hasAttachments && input.createAggregate)
      throw new AppError('bad_request', '新建渠道时不能同时加入已有聚合渠道和创建新的聚合渠道');
    if (hasAttachments || input.createAggregate) {
      if (existing) throw new AppError('bad_request', '仅新建渠道时支持加入或创建聚合渠道');
      if (input.type === 'aggregate') throw new AppError('bad_request', '聚合渠道不能作为子渠道加入或嵌套创建聚合渠道');
    }
    if (input.createAggregate && input.createAggregate.name === input.name)
      throw new AppError('bad_request', '聚合渠道名称不能与上游渠道名称相同');
    if (input.type !== 'aggregate' && (!input.endpoints.length || input.members.length))
      throw new AppError('bad_request', '普通渠道需配置端点，且不能配置子渠道');
    if (input.type !== 'api' && input.maxConcurrent != null)
      throw new AppError('bad_request', '只有 API 渠道可以设置渠道并发上限');
    if (input.responsesWebsocketMode && input.responsesWebsocketMode !== 'off') {
      if (input.type === 'aggregate') throw new AppError('bad_request', '聚合渠道的 Responses WebSocket 由子渠道配置');
      if (
        input.type === 'subscription' &&
        !providerSupportsResponsesWebSocket(input.subscription?.provider ?? 'openai')
      )
        throw new AppError('bad_request', '仅 OpenAI 订阅渠道支持 Responses WebSocket');
      if (!input.endpoints.includes('/v1/responses'))
        throw new AppError('bad_request', '开启 Responses WebSocket 前需选择 Responses 端点');
    }
    if (input.responsesRequestCompression && input.responsesRequestCompression !== 'off') {
      if (input.type === 'aggregate') throw new AppError('bad_request', '聚合渠道的 Responses 请求压缩由子渠道配置');
      if (
        input.type === 'subscription' &&
        !providerSupportsResponsesCompression(input.subscription?.provider ?? 'openai')
      )
        throw new AppError('bad_request', '仅 OpenAI 订阅渠道支持 Responses 请求压缩');
      if (!input.endpoints.includes('/v1/responses'))
        throw new AppError('bad_request', '开启 Responses 请求压缩前需选择 Responses 端点');
    }
    let aggregateModels: { id: string; name: string }[] = [];
    if (input.type === 'aggregate') {
      if (input.baseUrl || input.credential || input.subscription || input.endpoints.length || input.proxyUrl)
        throw new AppError('bad_request', '聚合渠道的连接和端点由子渠道提供');
      if (!input.members.length || input.members.some((member) => member.channelId === input.id))
        throw new AppError('bad_request', '至少选择一个子渠道，且不能引用自身');
      const memberIds = input.members.map((member) => member.channelId).sort();
      aggregateModels = await this.aggregateMemberModels(tx, memberIds, input.enabled);
      if (
        input.availableModels &&
        configuredModels.some((model) => !aggregateModels.some((member) => member.name === model.name))
      )
        throw new AppError('bad_request', '只能为子渠道提供的模型设置倍率，请刷新后重试');
    } else if (input.type === 'api') {
      if (!input.baseUrl || (!existing && !input.credential))
        throw new AppError('bad_request', '请填写 Base URL 和上游凭据');
      if (input.subscription) throw new AppError('bad_request', 'API 渠道不能配置订阅凭据');
    } else {
      if (!input.subscription) throw new AppError('bad_request', '请填写订阅配置');
      if (input.baseUrl || input.credential)
        throw new AppError('bad_request', '订阅渠道使用账号凭据，无需填写 API 连接信息');
      const { provider } = input.subscription;
      if (input.endpoints.some((endpoint) => !providerSupports(provider, endpoint)))
        throw new AppError(
          'bad_request',
          {
            openai: 'OpenAI 订阅渠道仅支持 Responses 协议',
            claude: 'Claude 订阅渠道仅支持 Messages',
            zhipu: '智谱订阅渠道支持 Responses、Chat Completions 和 Messages',
            antigravity: 'Antigravity 订阅渠道仅支持 Gemini 端点',
          }[provider],
        );
    }
    return aggregateModels;
  }

  private async aggregateMemberModels(tx: Transaction, memberIds: string[], enabled: boolean) {
    const children = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          inArray(channels.id, memberIds),
          inArray(channels.type, ['api', 'subscription']),
          isNull(channels.deletedAt),
        ),
      )
      .orderBy(channels.id)
      .for('share');
    if (children.length !== memberIds.length) throw new AppError('bad_request', '子渠道不存在、已删除或属于聚合类型');
    const childModels = await tx
      .selectDistinct({ id: models.id, name: models.name })
      .from(channelAvailableModels)
      .innerJoin(models, eq(models.id, channelAvailableModels.modelId))
      .innerJoin(channelEndpoints, eq(channelEndpoints.channelId, channelAvailableModels.channelId))
      .where(
        and(
          inArray(channelAvailableModels.channelId, memberIds),
          isNull(models.deletedAt),
          compatibleModelEndpoint(channelEndpoints.endpoint),
        ),
      );
    if (enabled && !childModels.length) throw new AppError('bad_request', '子渠道需至少提供一个模型及对应端点');
    return childModels;
  }

  /** 解析模型名称；普通渠道引用的新模型先以默认上限创建占位记录。 */
  private async ensureModels(
    tx: Transaction,
    actorId: string,
    names: string[],
    createMissing: boolean,
    outputKind: typeof models.$inferSelect.outputKind,
  ) {
    if (names.length && createMissing) {
      const limits = {
        inputTokenLimit: outputKind === 'image' ? null : 1_000_000,
        outputTokenLimit: outputKind === 'image' ? null : 128_000,
      };
      const created = await tx
        .insert(models)
        .values(names.map((name) => ({ name, outputKind, ...limits })))
        .onConflictDoNothing({ target: models.name, where: isNull(models.deletedAt) })
        .returning({ id: models.id, name: models.name });
      for (const model of created)
        await auditCatalog(tx, actorId, 'model.placeholder', model.id, {
          name: model.name,
          source: 'channel',
          outputKind,
          ...limits,
        });
    }
    const resolved = names.length
      ? await tx
          .select({ id: models.id, name: models.name, outputKind: models.outputKind })
          .from(models)
          .where(and(inArray(models.name, names), isNull(models.deletedAt)))
          .orderBy(models.name)
          .for('share')
      : [];
    if (resolved.length !== names.length) throw new AppError('conflict', '模型已变更，请重试');
    return resolved;
  }

  /** 渠道字段：加密凭据和代理地址，未修改时保留原有密文。 */
  private channelValues(
    input: ChannelInput,
    existing: Channel | undefined,
    pricingMode: Channel['pricingMode'],
    subscriptionAccountId: string | null,
  ) {
    const passthrough = pricingMode === 'passthrough';
    let proxyUrlEncrypted = existing?.proxyUrlEncrypted ?? null;
    if (input.type === 'aggregate' || input.proxyUrl === null) {
      proxyUrlEncrypted = null;
    } else if (
      input.proxyUrl !== undefined &&
      (!proxyUrlEncrypted || this.vault.decrypt(proxyUrlEncrypted) !== input.proxyUrl)
    ) {
      proxyUrlEncrypted = this.vault.encrypt(input.proxyUrl);
    }
    const canUseResponsesWs =
      input.type !== 'aggregate' &&
      input.endpoints.includes('/v1/responses') &&
      (input.type === 'api' ||
        (input.subscription !== undefined && providerSupportsResponsesWebSocket(input.subscription.provider)));
    const defaultResponsesWsMode: Channel['responsesWebsocketMode'] =
      input.type === 'subscription' &&
      input.subscription !== undefined &&
      providerSupportsResponsesWebSocket(input.subscription.provider)
        ? 'passthrough'
        : 'off';
    const responsesWebsocketMode = canUseResponsesWs
      ? (input.responsesWebsocketMode ?? existing?.responsesWebsocketMode ?? defaultResponsesWsMode)
      : 'off';
    const canUseResponsesCompression =
      input.type !== 'aggregate' &&
      input.endpoints.includes('/v1/responses') &&
      (input.type === 'api' ||
        (input.subscription !== undefined && providerSupportsResponsesCompression(input.subscription.provider)));
    const defaultResponsesCompression: Channel['responsesRequestCompression'] =
      input.type === 'subscription' &&
      input.subscription !== undefined &&
      providerSupportsResponsesCompression(input.subscription.provider)
        ? 'zstd'
        : 'off';
    const responsesRequestCompression = canUseResponsesCompression
      ? (input.responsesRequestCompression ?? existing?.responsesRequestCompression ?? defaultResponsesCompression)
      : 'off';
    return {
      name: input.name,
      description: input.description === undefined ? (existing?.description ?? null) : input.description,
      type: input.type,
      pricingMode,
      responsesWebsocketMode,
      responsesRequestCompression,
      baseUrl: input.type === 'api' ? input.baseUrl?.replace(/\/+$/, '') : null,
      proxyUrlEncrypted,
      subscriptionAccountId,
      enabled: input.enabled,
      isPublic: input.isPublic,
      timeoutMs: input.timeoutMs,
      // 未提交时沿用已有配置，null 表示不限。
      maxConcurrent:
        input.type !== 'api'
          ? null
          : input.maxConcurrent === undefined
            ? (existing?.maxConcurrent ?? null)
            : input.maxConcurrent,
      multiplierMicros:
        passthrough && existing
          ? existing.multiplierMicros
          : parseMoney(input.multiplier ?? (existing ? formatMoney(existing.multiplierMicros) : '1')),
      credentialEncrypted:
        input.type !== 'api'
          ? null
          : input.credential
            ? this.vault.encrypt(input.credential)
            : (existing?.credentialEncrypted as string),
      // 未提交时沿用已有配置；新建的订阅渠道默认每个用户每天保底审计一个 session。
      moderationSamplePpm: input.moderation?.samplePpm ?? existing?.moderationSamplePpm ?? 0,
      moderationDailyFloor:
        input.moderation?.dailyFloor ?? existing?.moderationDailyFloor ?? (input.type === 'subscription' ? 1 : 0),
      moderationIncludeOutput: input.moderation?.includeOutput ?? existing?.moderationIncludeOutput ?? false,
    };
  }

  /** 写入渠道及其端点、子渠道和可用模型。 */
  private async writeChannel(
    tx: Transaction,
    existing: Channel | undefined,
    values: ReturnType<CatalogService['channelValues']>,
    input: ChannelInput,
    available: {
      modelId: string;
      multiplier: string | null;
      upstreamModel: string | null;
      reasoningEffortRules: ReasoningEffortRule[];
    }[],
    passthrough: boolean,
  ) {
    const [row] = existing
      ? await tx.update(channels).set(values).where(eq(channels.id, existing.id)).returning({ id: channels.id })
      : await tx.insert(channels).values(values).returning({ id: channels.id });
    await tx
      .delete(channelEndpoints)
      .where(and(eq(channelEndpoints.channelId, row.id), notInArray(channelEndpoints.endpoint, input.endpoints)));
    if (input.endpoints.length)
      await tx
        .insert(channelEndpoints)
        .values(input.endpoints.map((endpoint) => ({ channelId: row.id, endpoint })))
        .onConflictDoNothing();
    await tx.delete(aggregateChannelMembers).where(eq(aggregateChannelMembers.aggregateChannelId, row.id));
    if (input.type === 'aggregate')
      await tx.insert(aggregateChannelMembers).values(
        input.members.map((member) => ({
          aggregateChannelId: row.id,
          memberChannelId: member.channelId,
          priority: member.priority,
          weight: member.weight,
        })),
      );
    if (!passthrough) await tx.delete(channelAvailableModels).where(eq(channelAvailableModels.channelId, row.id));
    if (!passthrough && available.length)
      await tx.insert(channelAvailableModels).values(
        available.map((m) => ({
          channelId: row.id,
          modelId: m.modelId,
          multiplierMicros: m.multiplier === null ? null : parseMoney(m.multiplier),
          upstreamModel: m.upstreamModel,
          reasoningEffortRules: m.reasoningEffortRules,
        })),
      );
    return row;
  }

  async setChannelEnabled(principal: Principal, channelId: string, enabled: boolean) {
    const changed = await this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [channel] = await tx
        .select({
          name: channels.name,
          type: channels.type,
          enabled: channels.enabled,
          subscriptionAccountId: channels.subscriptionAccountId,
        })
        .from(channels)
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
        .for('update');
      if (!channel) throw new AppError('not_found', '渠道不存在或已删除');
      if (channel.enabled === enabled) return false;
      if (enabled && channel.type === 'aggregate') {
        const members = await tx
          .select({ id: aggregateChannelMembers.memberChannelId })
          .from(aggregateChannelMembers)
          .where(eq(aggregateChannelMembers.aggregateChannelId, channelId));
        await this.aggregateMemberModels(
          tx,
          members.map((member) => member.id),
          enabled,
        );
      }
      if (channel.subscriptionAccountId)
        await this.subscription.setAccountEnabled(tx, channel.subscriptionAccountId, enabled);
      await tx.update(channels).set({ enabled }).where(eq(channels.id, channelId));
      await auditCatalog(tx, actor.id, enabled ? 'channel.enable' : 'channel.disable', channelId, {
        name: channel.name,
        enabled,
      });
      return true;
    });
    if (changed && !enabled) this.notifyChannelInvalidated(channelId, 'channel disabled');
  }

  async deleteChannel(principal: Principal, channelId: string) {
    const result = await this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [channel] = await tx
        .select()
        .from(channels)
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
        .for('update');
      if (!channel) throw new AppError('not_found', '渠道不存在或已删除');
      const [reference] = await tx
        .select({ name: channels.name })
        .from(aggregateChannelMembers)
        .innerJoin(channels, eq(channels.id, aggregateChannelMembers.aggregateChannelId))
        .where(and(eq(aggregateChannelMembers.memberChannelId, channelId), isNull(channels.deletedAt)))
        .limit(1);
      if (reference) throw new AppError('conflict', `请先从聚合渠道「${reference.name}」移除此子渠道`);
      if (channel.subscriptionAccountId) await this.subscription.removeAccount(tx, channel.subscriptionAccountId);
      await tx.delete(aggregateChannelMembers).where(eq(aggregateChannelMembers.aggregateChannelId, channelId));
      await tx.update(channels).set({ deletedAt: new Date(), enabled: false }).where(eq(channels.id, channel.id));
      await auditCatalog(tx, actor.id, 'channel.delete', channel.id, { name: channel.name });
      return { success: true };
    });
    this.notifyChannelInvalidated(channelId, 'channel deleted');
    return result;
  }

  /** 将某个订阅渠道的指定配置项批量同步到同平台的其他订阅渠道。 */
  async syncSubscriptionChannels(principal: Principal, input: SyncSubscriptionChannelsInput) {
    const result = await this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const allIds = [input.sourceChannelId, ...input.targetChannelIds].sort();
      const lockedChannels = await tx
        .select()
        .from(channels)
        .where(and(inArray(channels.id, allIds), isNull(channels.deletedAt)))
        .orderBy(channels.id)
        .for('update');
      const byId = new Map(lockedChannels.map((row) => [row.id, row]));
      const source = byId.get(input.sourceChannelId);
      if (!source) throw new AppError('not_found', '模板渠道不存在或已删除');
      if (source.type !== 'subscription' || !source.subscriptionAccountId)
        throw new AppError('bad_request', '仅支持从订阅渠道同步配置');
      const targets: Channel[] = [];
      for (const targetId of input.targetChannelIds) {
        const target = byId.get(targetId);
        if (!target) throw new AppError('not_found', '部分目标渠道不存在或已删除');
        if (target.type !== 'subscription' || !target.subscriptionAccountId)
          throw new AppError('bad_request', '只能同步到订阅渠道');
        targets.push(target);
      }

      const accountIds = [
        source.subscriptionAccountId,
        ...targets.map((t) => t.subscriptionAccountId as string),
      ].sort();
      const accountRows = await tx
        .select({
          id: subscriptionAccounts.id,
          provider: subscriptionAccounts.provider,
          maxConcurrent: subscriptionAccounts.maxConcurrent,
        })
        .from(subscriptionAccounts)
        .where(and(inArray(subscriptionAccounts.id, accountIds), isNull(subscriptionAccounts.deletedAt)))
        .orderBy(subscriptionAccounts.id)
        .for('update');
      const accountById = new Map(accountRows.map((row) => [row.id, row]));
      const sourceAccount = accountById.get(source.subscriptionAccountId);
      if (!sourceAccount) throw new AppError('not_found', '模板渠道的订阅账号不存在');
      for (const target of targets) {
        const account = accountById.get(target.subscriptionAccountId as string);
        if (!account) throw new AppError('not_found', '目标渠道的订阅账号不存在');
        if (account.provider !== sourceAccount.provider)
          throw new AppError('bad_request', '只能同步到同一订阅平台的渠道');
      }

      const fields = new Set(input.fields);
      const sourceEndpoints = fields.has('endpoints')
        ? (
            await tx
              .select({ endpoint: channelEndpoints.endpoint })
              .from(channelEndpoints)
              .where(eq(channelEndpoints.channelId, source.id))
          ).map((row) => row.endpoint)
        : [];
      if (fields.has('endpoints') && !sourceEndpoints.length)
        throw new AppError('bad_request', '模板渠道未配置端点，无法同步端点');

      const sourceModels =
        fields.has('models') || fields.has('multiplier')
          ? await tx
              .select({
                modelId: channelAvailableModels.modelId,
                multiplierMicros: channelAvailableModels.multiplierMicros,
                upstreamModel: channelAvailableModels.upstreamModel,
                reasoningEffortRules: channelAvailableModels.reasoningEffortRules,
              })
              .from(channelAvailableModels)
              .innerJoin(models, eq(models.id, channelAvailableModels.modelId))
              .where(and(eq(channelAvailableModels.channelId, source.id), isNull(models.deletedAt)))
          : [];

      const existingTargetModels =
        fields.has('models') || fields.has('multiplier')
          ? await tx
              .select({
                channelId: channelAvailableModels.channelId,
                modelId: channelAvailableModels.modelId,
                multiplierMicros: channelAvailableModels.multiplierMicros,
              })
              .from(channelAvailableModels)
              .where(
                inArray(
                  channelAvailableModels.channelId,
                  targets.map((t) => t.id),
                ),
              )
          : [];
      const targetModelMap = new Map<string, Map<string, bigint | null>>();
      for (const row of existingTargetModels) {
        let perChannel = targetModelMap.get(row.channelId);
        if (!perChannel) {
          perChannel = new Map();
          targetModelMap.set(row.channelId, perChannel);
        }
        perChannel.set(row.modelId, row.multiplierMicros);
      }

      const sourceProxy = fields.has('proxy')
        ? source.proxyUrlEncrypted
          ? this.vault.decrypt(source.proxyUrlEncrypted)
          : null
        : undefined;

      const invalidatedIds: string[] = [];
      for (const target of targets) {
        const patch: Partial<typeof channels.$inferInsert> = {};
        let invalidated = false;

        if (fields.has('endpoints')) {
          await tx
            .delete(channelEndpoints)
            .where(
              and(eq(channelEndpoints.channelId, target.id), notInArray(channelEndpoints.endpoint, sourceEndpoints)),
            );
          await tx
            .insert(channelEndpoints)
            .values(sourceEndpoints.map((endpoint) => ({ channelId: target.id, endpoint })))
            .onConflictDoNothing();
          patch.responsesWebsocketMode = source.responsesWebsocketMode;
          patch.responsesRequestCompression = source.responsesRequestCompression;
          if (source.responsesWebsocketMode === 'off' || !sourceEndpoints.includes('/v1/responses')) invalidated = true;
        }

        if (fields.has('runtime')) {
          patch.timeoutMs = source.timeoutMs;
          await tx
            .update(subscriptionAccounts)
            .set({ maxConcurrent: sourceAccount.maxConcurrent })
            .where(eq(subscriptionAccounts.id, target.subscriptionAccountId as string));
        }

        if (fields.has('multiplier')) patch.multiplierMicros = source.multiplierMicros;

        if (fields.has('moderation')) {
          patch.moderationSamplePpm = source.moderationSamplePpm;
          patch.moderationDailyFloor = source.moderationDailyFloor;
          patch.moderationIncludeOutput = source.moderationIncludeOutput;
        }

        if (fields.has('visibility')) patch.isPublic = source.isPublic;

        if (fields.has('proxy')) {
          const currentProxy = target.proxyUrlEncrypted ? this.vault.decrypt(target.proxyUrlEncrypted) : null;
          if (currentProxy !== sourceProxy) {
            patch.proxyUrlEncrypted = sourceProxy ? this.vault.encrypt(sourceProxy) : null;
            invalidated = true;
          }
        }

        if (Object.keys(patch).length > 0) await tx.update(channels).set(patch).where(eq(channels.id, target.id));

        const existingModels = targetModelMap.get(target.id);
        if (fields.has('models')) {
          await tx.delete(channelAvailableModels).where(eq(channelAvailableModels.channelId, target.id));
          if (sourceModels.length) {
            await tx.insert(channelAvailableModels).values(
              sourceModels.map((model) => ({
                channelId: target.id,
                modelId: model.modelId,
                multiplierMicros: fields.has('multiplier')
                  ? model.multiplierMicros
                  : (existingModels?.get(model.modelId) ?? null),
                upstreamModel: model.upstreamModel,
                reasoningEffortRules: model.reasoningEffortRules,
              })),
            );
          }
        } else if (fields.has('multiplier') && existingModels?.size) {
          for (const model of sourceModels) {
            if (!existingModels.has(model.modelId)) continue;
            if (existingModels.get(model.modelId) === model.multiplierMicros) continue;
            await tx
              .update(channelAvailableModels)
              .set({ multiplierMicros: model.multiplierMicros })
              .where(
                and(eq(channelAvailableModels.channelId, target.id), eq(channelAvailableModels.modelId, model.modelId)),
              );
          }
        }

        if (invalidated) invalidatedIds.push(target.id);
      }

      await auditCatalog(tx, actor.id, 'channel.sync', source.id, {
        sourceName: source.name,
        provider: sourceAccount.provider,
        fields: input.fields,
        targetChannelIds: targets.map((t) => t.id),
        targetNames: targets.map((t) => t.name),
      });

      return {
        syncedCount: targets.length,
        sourceName: source.name,
        targetChannelIds: targets.map((t) => t.id),
        invalidatedIds,
      };
    });

    for (const id of result.invalidatedIds) this.notifyChannelInvalidated(id, 'channel configuration synced');
    const { invalidatedIds: _, ...summary } = result;
    return summary;
  }
}

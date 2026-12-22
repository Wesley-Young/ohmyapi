import { GatewayError, type GatewayRequest, protocolFor } from '@ohmyapi/protocols';
import type { RequestLifecycle } from '@ohmyapi/relay';
import { and, eq, sql } from 'drizzle-orm';

import type { GatewayConfig } from '../../config.ts';
import { type EventLogger, formatEvent } from '../../core/logging.ts';
import type { CredentialVault } from '../../core/vault.ts';
import type { BillingService } from '../billing/service.ts';
import { channelAccessible } from '../catalog/access.ts';
import type { ChannelConcurrency } from '../catalog/concurrency.ts';
import type { Database } from '../database/client.ts';
import { activeChannel } from '../database/query.ts';
import { channels, type Endpoint, requests } from '../database/schema/index.ts';
import type { ModerationCapture, ModerationSampler, SampleInput } from '../moderation/sampler.ts';
import type { OutboundHttp } from '../outbound/index.ts';
import type { PricingService } from '../pricing/service.ts';
import type { ChannelAdapter, SubscriptionChannels } from './adapters.ts';
import type { AffinitySelection, ChannelAffinity } from './affinity.ts';
import {
  buildModerationSampleInput,
  foreignHistoryCount,
  prepareBillableAttempt,
  recordGatewayFailure,
  releaseBoth,
} from './attempt.ts';
import { ForwardBillingSession } from './billing-session.ts';
import { failoverError } from './failover.ts';
import type { ChannelHealth, HealthReport } from './health.ts';
import { type ForwardIdentity, identifyApiKey } from './identity.ts';
import type { UserRateLimiter } from './rate-limit.ts';
import {
  type EntryRoute,
  type ExecutionRoute,
  noCandidate,
  planExecution,
  resolveEntryRoute,
  takeCandidate,
} from './routing.ts';

type Channel = typeof channels.$inferSelect;

type PreparedAttemptBase = {
  billingRequest?: GatewayRequest;
  fastMultiplier?: number;
  fastRequested?: boolean;
  release?: () => void;
  usesModelOutputLimit?: boolean;
};

/** 网关转发与 WebSocket 轮次共用的运行时依赖集合。 */
export interface GatewayRuntime {
  readonly db: Database;
  readonly pricing: PricingService;
  readonly billing: BillingService;
  readonly vault: CredentialVault;
  readonly subscriptions: SubscriptionChannels;
  readonly concurrency: ChannelConcurrency;
  readonly outbound: OutboundHttp;
  readonly moderation: ModerationSampler;
  readonly affinity: ChannelAffinity;
  readonly rateLimiter: UserRateLimiter;
  readonly health: ChannelHealth;
  readonly config: GatewayConfig;
  readonly logger: EventLogger;
  readonly sampleLog: (key: string) => boolean;
}

export type AffinityBinding = {
  selection: AffinitySelection;
  channelId: string;
  foreignHistory: number;
};

/** 上游返回网络安全风控拦截（如 OpenAI Daybreak）时，强制将本次请求送入内容审计。 */
export function isCybersecurityFlagged(code: string | undefined, message: string | undefined) {
  if (code && /cyber/i.test(code)) return true;
  if (!message) return false;
  return /cybersecurity\s+(?:risk|policy|violation)|cyber\s+permissive\s+safeguards/i.test(message);
}

/**
 * 单次请求（HTTP 请求或 WebSocket 单轮）的共享执行上下文：
 * 统一管理计费会话、渠道亲和性绑定、健康熔断句柄、内容审计采样与收尾结算。
 */
export class GatewayTurn {
  readonly session: ForwardBillingSession;
  binding?: AffinityBinding;
  report?: HealthReport;
  private moderation?: ModerationCapture;
  private moderationInput?: SampleInput;
  private upstreamFlagged = false;
  private readonly runtime: GatewayRuntime;
  private readonly lifecycle: RequestLifecycle;

  constructor(runtime: GatewayRuntime, lifecycle: RequestLifecycle, endpoint: Endpoint) {
    this.runtime = runtime;
    this.lifecycle = lifecycle;
    this.session = new ForwardBillingSession({
      id: lifecycle.id,
      receivedAt: lifecycle.receivedAt,
      endpoint,
      config: runtime.config,
      billing: runtime.billing,
      db: runtime.db,
      logger: runtime.logger,
      sampleLog: runtime.sampleLog,
    });
  }

  /** 为当前执行渠道开启健康度上报句柄。 */
  beginHealth(channelId: string): HealthReport {
    const report = this.runtime.health.begin(channelId);
    this.report = report;
    return report;
  }

  /** 首次发往上游时按入口和执行渠道配置抽样送审；切换渠道后沿用首次采样结果。 */
  sampleModeration(identity: ForwardIdentity, inboundRequest: GatewayRequest, entry: Channel, execution: Channel) {
    if (!this.upstreamFlagged) {
      this.moderationInput = buildModerationSampleInput({
        requestId: this.lifecycle.id,
        identity,
        inboundRequest,
        entry,
        execution,
      });
    }
    if (!this.moderation && this.moderationInput) {
      this.moderation = this.runtime.moderation.sample(this.moderationInput);
      this.session.collector.output = this.moderation?.output;
    }
  }

  /** 记录上游错误文本中触发网络安全风控的信号，用于收尾时强制送审。 */
  observeUpstreamErrorDetail(detail: string) {
    if (isCybersecurityFlagged(undefined, detail)) this.upstreamFlagged = true;
  }

  /** 归类异常并上报当前执行渠道的熔断结果。 */
  fail(error: unknown): GatewayError {
    return recordGatewayFailure({
      error,
      abort: this.lifecycle.abort,
      session: this.session,
      report: this.report,
    });
  }

  /** 结束内容审计、记住成功的亲和性绑定、提交计费收尾并在命中风控时强制送审。 */
  finish(errorCode?: string) {
    const { session, runtime, lifecycle } = this;
    this.moderation?.finish();
    const forcedInput = this.moderationInput;
    this.moderationInput = undefined;
    const flagged =
      this.upstreamFlagged ||
      isCybersecurityFlagged(session.collector.upstreamErrorCode, session.collector.errorMessage);
    const result = session.summary(errorCode);
    const status = session.upstreamStatus ?? 0;
    const upstreamSucceeded = status === 101 || (status >= 200 && status < 300);
    return lifecycle.finish(
      async () => {
        if (this.binding && !result.errorCode && session.dispatched && upstreamSucceeded) {
          runtime.affinity.remember(this.binding.selection, this.binding.channelId, this.binding.foreignHistory);
        }
        await session.finish(result);
        if (flagged && forcedInput) await runtime.moderation.force(forcedInput);
      },
      () => session.log(result),
    );
  }
}

/** 鉴权并占用用户级限流并发名额，同时向计费会话写入用户与渠道标识。 */
export async function admitGatewayIdentity(options: {
  runtime: GatewayRuntime;
  req: Request;
  endpoint: Endpoint;
  lifecycle: RequestLifecycle;
  session: ForwardBillingSession;
  playground?: { user: ForwardIdentity['user']; channelId: string };
}): Promise<ForwardIdentity> {
  const { runtime, req, endpoint, lifecycle, session, playground } = options;
  const protocol = protocolFor(endpoint);
  const identity: ForwardIdentity = playground
    ? { ...playground, key: null }
    : await identifyApiKey(runtime.db, req, {
        headers: protocol.apiKeyHeaders,
        query: protocol.apiKeyQuery,
        rejectedQuery: protocol.rejectedApiKeyQuery,
      });
  session.userId = identity.user.id;
  session.channelId = identity.channelId ?? undefined;
  lifecycle.releaseCapacity = runtime.rateLimiter.acquire(identity.user);
  return identity;
}

/** 将已校验的入站请求入库并解析入口渠道与模型路由。 */
export async function recordAndResolveRoute(options: {
  runtime: GatewayRuntime;
  identity: ForwardIdentity;
  inboundRequest: GatewayRequest;
  lifecycle: RequestLifecycle;
  session: ForwardBillingSession;
  transport: 'http' | 'websocket';
  streaming: boolean;
  playgroundChannelId?: string;
}): Promise<EntryRoute> {
  const { runtime, identity, inboundRequest, lifecycle, session, transport, streaming, playgroundChannelId } = options;
  await runtime.db.insert(requests).values({
    id: lifecycle.id,
    receivedAt: lifecycle.receivedAt,
    userId: identity.user.id,
    apiKeyId: identity.key?.id ?? null,
    // Playground 的渠道来自客户端，拒绝记录只关联用户有权查看的渠道。
    channelId: playgroundChannelId
      ? sql`${runtime.db
          .select({ id: channels.id })
          .from(channels)
          .where(and(eq(channels.id, playgroundChannelId), channelAccessible(identity.user), activeChannel()))}`
      : identity.channelId,
    requestedModel: inboundRequest.target.model,
    endpoint: inboundRequest.endpoint,
    transport,
    streaming,
    reasoningEffort: inboundRequest.reasoningEffort,
  });
  session.recorded = true;
  return resolveEntryRoute(runtime.db, identity, inboundRequest, session);
}

/** `executeWithFailover` 的 `dispatch` 回调返回此标记表示已切换到下一候选渠道，继续下一轮尝试。 */
export const failoverRetry = Symbol('failover_retry');

/**
 * HTTP 与 WebSocket 首轮共用的候选渠道规划、计费预占、内容审计采样与故障转移循环。
 * 具体传输协议只需提供 `prepare`（调用适配器准备请求）与 `dispatch`（发送并处理上游响应）。
 */
export async function executeWithFailover<TPrepared extends PreparedAttemptBase, TResult>(options: {
  runtime: GatewayRuntime;
  turn: GatewayTurn;
  identity: ForwardIdentity;
  route: EntryRoute;
  inboundRequest: GatewayRequest;
  lifecycle: RequestLifecycle;
  allowPreviousResponseId?: boolean;
  preserveForeignHistory?: boolean;
  prepare: (context: {
    adapter: ChannelAdapter;
    attemptRequest: GatewayRequest;
    executionChannel: Channel;
    foreignHistory: number;
    reservation?: () => void;
  }) => Promise<TPrepared>;
  beforeDispatch?: (context: { prepared: TPrepared; executionChannel: Channel; timeoutMs: number }) => Promise<void>;
  dispatch: (context: {
    adapter: ChannelAdapter;
    prepared: TPrepared;
    executionChannel: Channel;
    timeoutMs: number;
    report: HealthReport;
    failover: () => ExecutionRoute | undefined;
    switchTo: (next: ExecutionRoute, errorCode: string, errorMessage: string) => Promise<void>;
  }) => Promise<TResult | typeof failoverRetry>;
}): Promise<TResult> {
  const {
    runtime,
    turn,
    identity,
    route,
    inboundRequest,
    lifecycle,
    allowPreviousResponseId,
    preserveForeignHistory = true,
    prepare,
    beforeDispatch,
    dispatch,
  } = options;
  const { id, receivedAt, abort } = lifecycle;
  const { session } = turn;
  const { model, channel } = route;

  const plan = await planExecution(
    runtime.db,
    runtime.subscriptions,
    route,
    inboundRequest,
    runtime.affinity,
    identity.user.id,
  );
  const take = () => takeCandidate(plan, runtime.subscriptions, runtime.concurrency, runtime.health);
  let execution = take();
  if (!execution) throw noCandidate(plan);
  // 入口渠道的超时是全部尝试的总时限，每次尝试另受执行渠道的超时限制。
  const deadline = Date.now() + channel.timeoutMs;
  let billingStarted = false;

  for (;;) {
    const current = execution;
    const { channel: executionChannel, upstreamModel, reasoningEffortRules, release: reservation } = current;
    // 选择时占用的并发名额在请求收尾时释放，失败时同样释放。
    lifecycle.releaseUpstream = reservation;
    const report = turn.beginHealth(executionChannel.id);
    session.attempts++;
    let prepared: TPrepared | undefined;
    // 这次尝试确认上游未执行时取出下一个候选；新候选的名额随请求收尾一起释放。
    const failover = () => {
      if (session.attempts >= runtime.config.maxAttempts || Date.now() >= deadline || abort.signal.aborted) return;
      const next = take();
      if (next) lifecycle.releaseUpstream = releaseBoth(lifecycle.releaseUpstream, next.release);
      return next;
    };
    const switchTo = async (next: ExecutionRoute, errorCode: string, errorMessage: string) => {
      releaseBoth(reservation, prepared?.release)();
      runtime.logger.debug(
        formatEvent('网关切换执行渠道', {
          requestId: id,
          channelId: channel.id,
          executionChannelId: executionChannel.id,
          nextChannelId: next.channel.id,
          attempt: session.attempts,
          upstreamStatus: session.upstreamStatus,
          errorCode,
        }),
      );
      await session.abandonAttempt({ errorCode, errorMessage });
      execution = next;
    };
    const timeoutMs = Math.max(1, Math.min(executionChannel.timeoutMs, deadline - Date.now()));
    const foreign = preserveForeignHistory
      ? foreignHistoryCount(plan.affinity, executionChannel.id, inboundRequest)
      : 0;
    turn.binding = plan.affinity
      ? { selection: plan.affinity, channelId: executionChannel.id, foreignHistory: foreign }
      : undefined;
    session.executionChannelId = executionChannel.id;
    session.upstreamModel = upstreamModel ?? undefined;

    let adapter: ChannelAdapter;
    try {
      const ready = await prepareBillableAttempt({
        db: runtime.db,
        pricing: runtime.pricing,
        billing: runtime.billing,
        subscriptions: runtime.subscriptions,
        requestId: id,
        receivedAt,
        identity,
        model,
        entryChannel: channel,
        executionChannel,
        upstreamModel,
        reasoningEffortRules,
        inboundRequest,
        lifecycle,
        session,
        billingStarted,
        allowPreviousResponseId,
        timeoutMs,
        prepare: ({ adapter: currentAdapter, attemptRequest }) =>
          prepare({
            adapter: currentAdapter,
            attemptRequest,
            executionChannel,
            foreignHistory: foreign,
            reservation,
          }),
      });
      adapter = ready.adapter;
      prepared = ready.prepared;
      billingStarted = true;
    } catch (error) {
      const next = failoverError(error) ? failover() : undefined;
      if (!next || !(error instanceof GatewayError)) throw error;
      report.neutral();
      await switchTo(next, error.code, error.message);
      continue;
    }

    lifecycle.setTimeout('upstream_timeout', timeoutMs);
    lifecycle.syncClientAbort();
    if (abort.signal.aborted)
      throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
    if (beforeDispatch) await beforeDispatch({ prepared, executionChannel, timeoutMs });
    // 客户端断开后继续读取上游以取得最终用量。
    lifecycle.retainUpstreamOnDisconnect(runtime.config.disconnectDrainTimeoutMs);
    turn.sampleModeration(identity, inboundRequest, channel, executionChannel);
    session.markDispatched();

    const outcome = await dispatch({
      adapter,
      prepared,
      executionChannel,
      timeoutMs,
      report,
      failover,
      switchTo,
    });
    if (outcome !== failoverRetry) return outcome;
  }
}

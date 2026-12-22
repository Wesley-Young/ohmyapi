import { type Disposable, serviceToken } from '@fraqjs/kernel';
import {
  GatewayError,
  type GatewayRequest,
  type ModelInfo,
  modelListBody,
  modelListPath,
  openAIErrorBody,
  parseGatewayRequest,
  protocolFor,
  supportsRequestCompression,
} from '@ohmyapi/protocols';
import {
  compressRequestBody,
  errorResponse,
  RequestLifecycle,
  readProtocolBody,
  requestNotSent,
  responseHeaders,
} from '@ohmyapi/relay';
import { and, eq, sql } from 'drizzle-orm';
import { WebSocketServer } from 'ws';

import type { GatewayConfig } from '../../config.ts';
import { createLogSampler, type EventLogger, errorDetails, formatEvent, safeErrorMessage } from '../../core/logging.ts';
import type { CredentialVault } from '../../core/vault.ts';
import type { BillingService } from '../billing/service.ts';
import { channelAccessible } from '../catalog/access.ts';
import type { ChannelConcurrency } from '../catalog/concurrency.ts';
import type { Database } from '../database/client.ts';
import { activeChannel, availableSubscription } from '../database/query.ts';
import type { Endpoint } from '../database/schema/index.ts';
import { channels, requests } from '../database/schema/index.ts';
import type { ModerationCapture, ModerationSampler, SampleInput } from '../moderation/sampler.ts';
import type { OutboundHttp } from '../outbound/index.ts';
import type { PricingService } from '../pricing/service.ts';
import { type ChannelAdapter, channelAdapter, type PreparedRequest, type SubscriptionChannels } from './adapters.ts';
import { type AffinitySelection, ChannelAffinity } from './affinity.ts';
import {
  buildModerationSampleInput,
  deriveAttemptRequest,
  foreignHistoryCount,
  prepareBillableAttempt,
  recordGatewayFailure,
  releaseBoth,
} from './attempt.ts';
import { ForwardBillingSession } from './billing-session.ts';
import { channelFaultStatus, errorSnippet, failoverError, failoverStatus, retryAfterMs } from './failover.ts';
import { ChannelHealth, type HealthReport } from './health.ts';
import { type ApiKeySources, type ForwardIdentity, identifyApiKey } from './identity.ts';
import { availableModels } from './models.ts';
import { playgroundOptions } from './playground.ts';
import { UserRateLimiter } from './rate-limit.ts';
import { type ForwardResponseOptions, forwardResponse } from './response.ts';
import { type ExecutionRoute, noCandidate, planExecution, resolveEntryRoute, takeCandidate } from './routing.ts';
import { ResponsesWebSocketRegistry } from './ws-registry.ts';
import { ResponsesWebSocketSession } from './ws-session.ts';

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';

/** 上游返回网络安全风控拦截（如 OpenAI Daybreak）时，强制将本次请求送入内容审计。 */
function isCybersecurityFlagged(code: string | undefined, message: string | undefined) {
  if (code && /cyber/i.test(code)) return true;
  if (!message) return false;
  return /cybersecurity\s+(?:risk|policy|violation)|cyber\s+permissive\s+safeguards/i.test(message);
}

/**
 * 网关请求流程：鉴权与限流 → 读取请求体 → 入库 → 解析路由 → 锁定价格 → 预占 → 转发 → 收尾计费。
 * 平滑停止时拒绝新请求，等待进行中的请求自然结束；强制停止时中止进行中的请求，并等待其完成计费收尾。
 */
export class GatewayService implements Disposable {
  static readonly token = serviceToken<GatewayService>('ohmyapi/gateway');
  private readonly affinity = new ChannelAffinity();
  private readonly db: Database;
  private readonly pricing: PricingService;
  private readonly billing: BillingService;
  private readonly vault: CredentialVault;
  private readonly subscriptions: SubscriptionChannels;
  private readonly concurrency: ChannelConcurrency;
  private readonly outbound: OutboundHttp;
  private readonly moderation: ModerationSampler;
  private readonly config: GatewayConfig;
  private readonly logger: EventLogger;
  private readonly sampleLog = createLogSampler();
  private readonly rateLimiter: UserRateLimiter;
  private readonly health: ChannelHealth;
  private readonly wsRegistry = new ResponsesWebSocketRegistry();
  private readonly wss: WebSocketServer;
  private draining = false;
  private stopping = false;
  private disposal?: Promise<void>;
  private readonly running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  constructor(deps: {
    db: Database;
    pricing: PricingService;
    billing: BillingService;
    vault: CredentialVault;
    subscriptions: SubscriptionChannels;
    concurrency: ChannelConcurrency;
    outbound: OutboundHttp;
    moderation: ModerationSampler;
    config: GatewayConfig;
    logger: EventLogger;
  }) {
    this.db = deps.db;
    this.pricing = deps.pricing;
    this.billing = deps.billing;
    this.vault = deps.vault;
    this.subscriptions = deps.subscriptions;
    this.concurrency = deps.concurrency;
    this.outbound = deps.outbound;
    this.moderation = deps.moderation;
    this.config = deps.config;
    this.logger = deps.logger;
    this.rateLimiter = new UserRateLimiter(deps.config);
    this.health = new ChannelHealth(deps.config, deps.logger);
    this.wss = new WebSocketServer({ noServer: true, maxPayload: deps.config.maxBodyBytes });
  }

  playgroundOptions(user: Pick<ForwardIdentity['user'], 'id' | 'role'>) {
    return playgroundOptions(this.db, user);
  }

  get activeRequests() {
    return this.running.size;
  }

  get isDraining() {
    return this.draining || this.stopping;
  }

  /** 当前进程内各渠道的内存熔断快照，仅用于健康度展示与审计。 */
  channelBreakers() {
    return this.health.snapshots();
  }

  /** 读取单个渠道的内存熔断快照。 */
  channelBreaker(channelId: string) {
    return this.health.snapshot(channelId);
  }

  /** 进入排水宽限期：标记服务不再就绪并关闭空闲 WebSocket 会话，仍放行宽限期内到达的 HTTP 请求。 */
  beginDrain() {
    if (this.draining) return;
    this.draining = true;
    this.wsRegistry.beginDrain();
  }

  /** 拒绝新请求，等待进行中的请求和 WebSocket 轮次自然结束并完成计费收尾。 */
  async drain() {
    this.draining = true;
    this.stopping = true;
    await Promise.all([
      this.wsRegistry.drain(),
      (async () => {
        while (this.running.size > 0) await Promise.allSettled([...this.running.values()].map((e) => e.done));
      })(),
    ]);
  }

  dispose() {
    this.stopping = true;
    this.disposal ??= (async () => {
      const entries = [...this.running.values()];
      for (const e of entries) e.abort.abort('server_shutdown');
      await Promise.allSettled([this.wsRegistry.dispose(), ...entries.map((e) => e.done)]);
      this.wss.close();
    })();
    return this.disposal;
  }

  /** 渠道停用、删除或连接配置变更时主动关闭绑定到该渠道的活跃 WebSocket 连接。 */
  closeChannelWebSockets(channelId: string, reason = 'channel configuration changed') {
    return this.wsRegistry.closeChannel(channelId, reason);
  }

  /** 处理 GET /v1/responses 的 WebSocket 升级请求；非该路径返回 false 交由其他处理器。 */
  handleResponsesWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const host = req.headers.host ?? 'localhost';
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', `http://${host}`).pathname;
    } catch {
      return false;
    }
    if (pathname !== '/v1/responses') return false;
    void this.upgradeResponsesWebSocket(req, socket, head);
    return true;
  }

  private async upgradeResponsesWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const id = randomUUID();
    const reject = (status: number, code: string, message: string, extraHeaders: Record<string, string> = {}) => {
      if (socket.destroyed) return;
      const type =
        status === 401
          ? 'authentication_error'
          : status === 403
            ? 'permission_error'
            : status === 429
              ? 'rate_limit_error'
              : status >= 500
                ? 'api_error'
                : 'invalid_request_error';
      const body = JSON.stringify(openAIErrorBody({ status, type, code, message, id }));
      const lines = [
        `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? 'Error'}`,
        'Content-Type: application/json; charset=utf-8',
        `Content-Length: ${Buffer.byteLength(body)}`,
        `X-Request-Id: ${id}`,
        'Connection: close',
        ...Object.entries(extraHeaders).map(([key, value]) => `${key}: ${value}`),
        '',
        body,
      ];
      socket.write(lines.join('\r\n'));
      socket.destroy();
    };
    if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      reject(426, 'upgrade_required', 'WebSocket upgrade required (Upgrade: websocket)', { Upgrade: 'websocket' });
      return;
    }
    if (this.stopping) {
      reject(503, 'server_stopping', 'Gateway is stopping', { 'Retry-After': '5' });
      return;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) for (const item of value) headers.append(key, item);
      else headers.set(key, value);
    }
    const host = req.headers.host ?? 'localhost';
    const handshakeReq = new Request(`http://${host}${req.url ?? '/v1/responses'}`, { method: 'GET', headers });
    const protocol = protocolFor('/v1/responses');
    let releaseUserSlot: (() => void) | undefined;
    try {
      const identity = await identifyApiKey(this.db, handshakeReq, {
        headers: protocol.apiKeyHeaders,
        query: protocol.apiKeyQuery,
        rejectedQuery: protocol.rejectedApiKeyQuery,
      });
      if (this.stopping) throw new GatewayError(503, 'server_stopping', 'Gateway is stopping');
      releaseUserSlot = this.wsRegistry.acquireUserSlot(identity.user.id, this.config.wsMaxConnectionsPerUser);
    } catch (error) {
      const failure =
        error instanceof GatewayError
          ? error
          : new GatewayError(502, 'gateway_error', 'Unable to authenticate WebSocket connection');
      reject(
        failure.status,
        failure.code,
        failure.message,
        failure.status === 429 || failure.status === 503 ? { 'Retry-After': '5' } : undefined,
      );
      return;
    }
    if (socket.destroyed || !socket.writable || this.stopping) {
      releaseUserSlot();
      if (!socket.destroyed) reject(503, 'server_stopping', 'Gateway is stopping', { 'Retry-After': '5' });
      return;
    }
    try {
      this.wss.handleUpgrade(req, socket, head, (client) => {
        new ResponsesWebSocketSession({
          deps: {
            db: this.db,
            pricing: this.pricing,
            billing: this.billing,
            vault: this.vault,
            subscriptions: this.subscriptions,
            concurrency: this.concurrency,
            outbound: this.outbound,
            moderation: this.moderation,
            affinity: this.affinity,
            rateLimiter: this.rateLimiter,
            health: this.health,
            registry: this.wsRegistry,
            config: this.config,
            logger: this.logger,
            sampleLog: this.sampleLog,
            isStopping: () => this.stopping,
            trackTurn: (turnId, entry) => {
              this.running.set(turnId, entry);
              return () => this.running.delete(turnId);
            },
          },
          client,
          handshakeReq,
          releaseUserSlot,
        });
      });
    } catch (error) {
      releaseUserSlot();
      this.logger.warn(formatEvent('WebSocket 升级失败', { requestId: id, ...errorDetails(error) }));
      if (!socket.destroyed) socket.destroy();
    }
  }

  error(endpoint: Endpoint | typeof modelListPath, status: number, code: string, message: string, id: string) {
    if (code === 'method_not_allowed' && this.sampleLog(code))
      this.logger.warn(
        formatEvent('网关请求被拒绝', {
          requestId: id,
          endpoint,
          httpStatus: status,
          errorCode: code,
          errorMessage: message,
        }),
      );
    return errorResponse(endpoint, status, code, message, id);
  }

  /** OpenAI 和 Anthropic 客户端共用的模型列表，按请求头选择响应格式。 */
  listModels(req: Request): Promise<Response> {
    return this.serveModels(req, modelListPath, { headers: ['x-api-key'] }, undefined, (available, id) =>
      Response.json(modelListBody(req, available, 'ohmyapi'), {
        headers: { 'x-request-id': id, 'cache-control': 'no-store' },
      }),
    );
  }

  /** 协议自带的模型接口：未指定 name 时返回列表，否则返回单个模型。 */
  protocolModels(req: Request, endpoint: Endpoint, name?: string): Promise<Response> {
    const protocol = protocolFor(endpoint);
    const format = protocol.modelList;
    if (!format) throw new Error(`${endpoint} does not provide a model list`);
    return this.serveModels(
      req,
      endpoint,
      { headers: protocol.apiKeyHeaders, query: protocol.apiKeyQuery, rejectedQuery: protocol.rejectedApiKeyQuery },
      endpoint,
      (available, id) => {
        const model = name === undefined ? undefined : available.find((item) => item.name === name);
        if (name !== undefined && !model)
          throw new GatewayError(404, 'model_not_found', 'Unknown or unavailable model');
        return Response.json(model ? format.get(model) : format.list(available), {
          headers: { 'x-request-id': id, 'cache-control': 'no-store' },
        });
      },
    );
  }

  private async serveModels(
    req: Request,
    errorEndpoint: Endpoint | typeof modelListPath,
    sources: ApiKeySources,
    endpoint: Endpoint | undefined,
    respond: (available: ModelInfo[], id: string) => Response,
  ): Promise<Response> {
    const id = randomUUID();
    const startedAt = Date.now();
    try {
      if (this.stopping) throw new GatewayError(503, 'server_stopping', 'Gateway is stopping');
      const identity = await identifyApiKey(this.db, req, sources);
      if (!identity.channelId)
        throw new GatewayError(403, 'channel_unbound', 'Bind this legacy API Key to a channel before using it');
      const [channel] = await this.db
        .select()
        .from(channels)
        .where(and(eq(channels.id, identity.channelId), activeChannel(), availableSubscription()));
      if (!channel) throw new GatewayError(503, 'channel_unavailable', 'The API Key channel is unavailable');
      if (channel.type !== 'aggregate') await channelAdapter(channel, this.subscriptions);
      const available = await availableModels(
        this.db,
        { ...identity, channelId: identity.channelId },
        channel,
        endpoint,
      );
      return respond(available, id);
    } catch (error) {
      const failure =
        error instanceof GatewayError
          ? error
          : new GatewayError(502, 'gateway_error', 'Unable to list available models');
      if (failure.status >= 500 || this.sampleLog(failure.code))
        this.logger[failure.status >= 500 ? 'error' : 'warn'](
          formatEvent('网关模型列表请求失败', {
            requestId: id,
            endpoint: errorEndpoint,
            httpStatus: failure.status,
            errorCode: failure.code,
            durationMs: Date.now() - startedAt,
            ...errorDetails(error),
          }),
        );
      return this.error(errorEndpoint, failure.status, failure.code, failure.message, id);
    }
  }

  /** params 为路由中的路径参数，由端点协议解析请求目标。 */
  async forward(
    req: Request,
    endpoint: Endpoint,
    params: Readonly<Record<string, string>> = {},
    playground?: { user: ForwardIdentity['user']; channelId: string },
  ): Promise<Response> {
    const protocol = protocolFor(endpoint);
    const lifecycle = new RequestLifecycle(req, () => this.running.delete(lifecycle.id));
    const { id, receivedAt, abort } = lifecycle;
    this.running.set(id, lifecycle);
    const session = new ForwardBillingSession({
      id,
      receivedAt,
      endpoint,
      config: this.config,
      billing: this.billing,
      db: this.db,
      logger: this.logger,
      sampleLog: this.sampleLog,
    });
    let binding: { selection: AffinitySelection; channelId: string; foreignHistory: number } | undefined;
    let report: HealthReport | undefined;
    let moderation: ModerationCapture | undefined;
    let moderationInput: SampleInput | undefined;
    let upstreamFlagged = false;
    const finish = (errorCode?: string) => {
      moderation?.finish();
      const forcedInput = moderationInput;
      moderationInput = undefined;
      const flagged =
        upstreamFlagged || isCybersecurityFlagged(session.collector.upstreamErrorCode, session.collector.errorMessage);
      const result = session.summary(errorCode);
      return lifecycle.finish(
        async () => {
          if (
            binding &&
            !result.errorCode &&
            session.dispatched &&
            (session.upstreamStatus ?? 0) >= 200 &&
            (session.upstreamStatus ?? 0) < 300
          ) {
            this.affinity.remember(binding.selection, binding.channelId, binding.foreignHistory);
          }
          await session.finish(result);
          if (flagged && forcedInput) await this.moderation.force(forcedInput);
        },
        () => session.log(result),
      );
    };

    try {
      if (this.stopping) throw new GatewayError(503, 'server_stopping', 'Gateway is stopping');
      if (protocol.family === 'messages' && /^claude-(?:cli|code)\//i.test(req.headers.get('user-agent')?.trim() ?? ''))
        throw new GatewayError(
          403,
          'client_not_allowed',
          '此端点不支持 Claude Code 客户端，请在其他兼容 Anthropic Messages 的客户端中使用。',
        );
      const identity: ForwardIdentity = playground
        ? { ...playground, key: null }
        : await identifyApiKey(this.db, req, {
            headers: protocol.apiKeyHeaders,
            query: protocol.apiKeyQuery,
            rejectedQuery: protocol.rejectedApiKeyQuery,
          });
      session.userId = identity.user.id;
      session.channelId = identity.channelId ?? undefined;
      lifecycle.releaseCapacity = this.rateLimiter.acquire(identity.user);

      const received = await lifecycle.withBodyTimeout(
        this.config.bodyTimeoutMs,
        this.config.bodyIdleTimeoutMs,
        (progress) =>
          readProtocolBody(protocol, req, abort.signal, session.bodyStats, progress, this.config.maxBodyBytes),
      );
      const inboundRequest = parseGatewayRequest({
        endpoint,
        request: req,
        parsed: received.parsed,
        bytes: received.bytes,
        form: received.form,
        contentType: received.contentType,
        params,
      });
      if (inboundRequest.operation === 'auxiliary') {
        if (playground) throw new GatewayError(400, 'unsupported_method', 'Playground only supports chat requests');
        session.unbilled = true;
        session.modelName = inboundRequest.target.model;
        return await this.relayUnbilled({ inboundRequest, identity, lifecycle, session, finish });
      }
      // Async/background Responses retrieval is outside this synchronous gateway's scope.
      if (inboundRequest.background)
        throw new GatewayError(400, 'unsupported_mode', 'Background responses are not supported');
      const streaming = inboundRequest.target.streaming;
      session.streaming = streaming;

      // 完整请求体通过校验后入库，后续模型或渠道拒绝仍保留记录。
      await this.db.insert(requests).values({
        id,
        receivedAt,
        userId: identity.user.id,
        apiKeyId: identity.key?.id ?? null,
        // Playground 的渠道来自客户端，拒绝记录只关联用户有权查看的渠道。
        channelId: playground
          ? sql`${this.db
              .select({ id: channels.id })
              .from(channels)
              .where(and(eq(channels.id, playground.channelId), channelAccessible(identity.user), activeChannel()))}`
          : identity.channelId,
        requestedModel: inboundRequest.target.model,
        endpoint,
        streaming,
        reasoningEffort: inboundRequest.reasoningEffort,
      });
      session.recorded = true;
      const route = await resolveEntryRoute(this.db, identity, inboundRequest, session);
      const { model, channel } = route;
      const plan = await planExecution(
        this.db,
        this.subscriptions,
        route,
        inboundRequest,
        this.affinity,
        identity.user.id,
      );
      const take = () => takeCandidate(plan, this.subscriptions, this.concurrency, this.health);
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
        report = this.health.begin(executionChannel.id);
        session.attempts++;
        let prepared: PreparedRequest | undefined;
        // 这次尝试确认上游未执行时取出下一个候选；新候选的名额随请求收尾一起释放。
        const failover = () => {
          if (session.attempts >= this.config.maxAttempts || Date.now() >= deadline || abort.signal.aborted) return;
          const next = take();
          if (next) lifecycle.releaseUpstream = releaseBoth(lifecycle.releaseUpstream, next.release);
          return next;
        };
        const switchTo = async (next: ExecutionRoute, errorCode: string, errorMessage: string) => {
          releaseBoth(reservation, prepared?.release)();
          this.logger.debug(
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
        const attemptTimeout = () => Math.max(1, Math.min(executionChannel.timeoutMs, deadline - Date.now()));

        const foreign = foreignHistoryCount(plan.affinity, executionChannel.id, inboundRequest);
        binding = plan.affinity
          ? { selection: plan.affinity, channelId: executionChannel.id, foreignHistory: foreign }
          : undefined;
        session.executionChannelId = executionChannel.id;
        session.upstreamModel = upstreamModel ?? undefined;
        let adapter: ChannelAdapter;
        const timeoutMs = attemptTimeout();
        try {
          const ready = await prepareBillableAttempt({
            db: this.db,
            pricing: this.pricing,
            billing: this.billing,
            subscriptions: this.subscriptions,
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
            timeoutMs,
            prepare: async ({ adapter: currentAdapter, attemptRequest }) =>
              currentAdapter.prepareRequest({
                userId: identity.user.id,
                channel: executionChannel,
                gatewayRequest: attemptRequest,
                foreignHistory: foreign,
                vault: this.vault,
                signal: abort.signal,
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

        let { url, body, headers } = prepared;
        const request = this.outbound.forProxy(
          executionChannel.proxyUrlEncrypted ? this.vault.decrypt(executionChannel.proxyUrlEncrypted) : null,
        );
        lifecycle.setTimeout('upstream_timeout', timeoutMs);
        lifecycle.syncClientAbort();
        if (abort.signal.aborted)
          throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
        if (supportsRequestCompression(endpoint) && executionChannel.responsesRequestCompression === 'zstd') {
          const encoded = await compressRequestBody(
            body,
            headers,
            executionChannel.type === 'subscription'
              ? { level: 3, minBytes: 1, maxExpansionRatio: 90 }
              : { level: 3, minBytes: 4096, maxRatio: 0.9, maxExpansionRatio: 90 },
          );
          body = encoded.body;
          headers = encoded.headers;
          lifecycle.syncClientAbort();
          if (abort.signal.aborted)
            throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
        }
        // 客户端断开后继续读取上游以取得最终用量。
        lifecycle.retainUpstreamOnDisconnect(this.config.disconnectDrainTimeoutMs);
        // 首次发往上游时按入口和执行渠道的配置决定是否抽样送审；切换渠道后沿用首次的决定。
        if (!upstreamFlagged) {
          moderationInput = buildModerationSampleInput({
            requestId: id,
            identity,
            inboundRequest,
            entry: channel,
            execution: executionChannel,
          });
        }
        if (!moderation && moderationInput) {
          moderation = this.moderation.sample(moderationInput);
          session.collector.output = moderation?.output;
        }
        session.markDispatched();
        let upstream: Response;
        try {
          upstream = await request(url, {
            method: 'POST',
            headers,
            body,
            signal: abort.signal,
            redirect: 'manual',
          });
        } catch (error) {
          if (!requestNotSent(error)) throw error;
          session.notSent = true;
          const next = failover();
          if (!next) throw error;
          report.failure('upstream_unreachable');
          await switchTo(next, 'upstream_unreachable', safeErrorMessage(error) ?? 'Unable to connect');
          continue;
        }
        if (prepared.onResponse) await prepared.onResponse(upstream).catch(() => {});
        session.httpStatus = upstream.status;
        session.upstreamStatus = upstream.status;
        const upstreamFailed = !upstream.ok;
        if (upstream.ok) report.success();
        else if (channelFaultStatus(upstream.status))
          report.failure('upstream_http_error', retryAfterMs(upstream.headers));
        else report.neutral();
        if (upstreamFailed && failoverStatus(upstream.status, endpoint)) {
          const next = failover();
          if (next) {
            // 订阅渠道的错误响应可能包含账号信息，只记录状态。
            let detail = '';
            if (executionChannel.type === 'api' && inboundRequest.operation !== 'image')
              detail = await errorSnippet(upstream);
            else await upstream.body?.cancel();
            if (isCybersecurityFlagged(undefined, detail)) upstreamFlagged = true;
            await switchTo(
              next,
              'upstream_http_error',
              [`Upstream returned HTTP ${upstream.status}`, detail].filter(Boolean).join('\n'),
            );
            continue;
          }
        }
        const forwardOptions: ForwardResponseOptions = {
          upstream,
          endpoint,
          streaming,
          lifecycle,
          collector: session.collector,
          config: this.config,
          onCheckpoint: () => session.checkpoint(),
          onFinish: (noExecution, errorCode) => {
            // 适配器可能把上游的成功响应改写为失败状态（如合并后的错误事件），按状态判断时只采用上游的真实状态。
            session.safeRejection =
              noExecution !== undefined &&
              (upstreamFailed || (noExecution !== 'http_error' && noExecution !== 'redirect'));
            return finish(errorCode);
          },
          onError: (error) => {
            session.failureDetails = errorDetails(error);
          },
        };
        const handler = prepared.forwardResponse ?? adapter.forwardResponse;
        return await (handler ? handler(forwardOptions, forwardResponse) : forwardResponse(forwardOptions));
      }
    } catch (error) {
      const failure = recordGatewayFailure({ error, abort, session, report });
      await finish(failure.code);
      return this.error(endpoint, failure.status, failure.code, failure.message, id);
    }
  }

  /** 不计费的辅助操作：校验路由和权限后转发，不写入请求记录，也不预占余额。 */
  private async relayUnbilled(options: {
    inboundRequest: GatewayRequest;
    identity: ForwardIdentity;
    lifecycle: RequestLifecycle;
    session: ForwardBillingSession;
    finish: (errorCode?: string) => Promise<void>;
  }): Promise<Response> {
    const { inboundRequest, identity, lifecycle, session, finish } = options;
    const { endpoint } = inboundRequest;
    const { id, abort } = lifecycle;
    const route = await resolveEntryRoute(this.db, identity, inboundRequest, session);
    const { channel } = route;
    const plan = await planExecution(
      this.db,
      this.subscriptions,
      route,
      inboundRequest,
      this.affinity,
      identity.user.id,
    );
    const execution = takeCandidate(plan, this.subscriptions, this.concurrency, this.health);
    if (!execution) throw noCandidate(plan);
    const { channel: executionChannel, upstreamModel, reasoningEffortRules, release: reservation } = execution;
    lifecycle.releaseUpstream = reservation;
    session.executionChannelId = executionChannel.id;
    session.upstreamModel = upstreamModel ?? undefined;
    const attemptRequest = await deriveAttemptRequest(inboundRequest, upstreamModel, reasoningEffortRules);
    const adapter = await channelAdapter(executionChannel, this.subscriptions);
    const timeoutMs = Math.min(channel.timeoutMs, executionChannel.timeoutMs);
    session.upstreamTimeoutMs = timeoutMs;
    lifecycle.setTimeout('upstream_timeout', timeoutMs);
    lifecycle.syncClientAbort();
    const prepared = await adapter.prepareRequest({
      userId: identity.user.id,
      channel: executionChannel,
      gatewayRequest: attemptRequest,
      foreignHistory: foreignHistoryCount(plan.affinity, executionChannel.id, inboundRequest),
      vault: this.vault,
      signal: abort.signal,
      reservation,
    });
    lifecycle.releaseUpstream = releaseBoth(reservation, prepared.release);
    const request = this.outbound.forProxy(
      executionChannel.proxyUrlEncrypted ? this.vault.decrypt(executionChannel.proxyUrlEncrypted) : null,
    );
    if (abort.signal.aborted)
      throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
    session.markDispatched();
    const upstream = await request(prepared.url, {
      method: 'POST',
      headers: prepared.headers,
      body: prepared.body,
      signal: abort.signal,
      redirect: 'manual',
    });
    if (prepared.onResponse) await prepared.onResponse(upstream).catch(() => {});
    session.httpStatus = upstream.status;
    session.upstreamStatus = upstream.status;
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      throw new GatewayError(502, 'upstream_redirect', 'Upstream redirects are not supported');
    }
    // 订阅渠道的错误响应可能包含账号信息，只返回状态；账号失效（401/403）对客户端表现为 502。
    if (!upstream.ok && executionChannel.type === 'subscription') {
      await upstream.body?.cancel();
      await finish('upstream_http_error');
      const status = upstream.status === 401 || upstream.status === 403 ? 502 : upstream.status;
      return this.error(endpoint, status, 'upstream_http_error', `Upstream returned HTTP ${upstream.status}`, id);
    }
    // 辅助操作的响应很小，完整读取后再返回，便于在收尾前释放上游连接。
    const declared = Number(upstream.headers.get('content-length'));
    if (declared > this.config.maxUsageBodyBytes) {
      await upstream.body?.cancel();
      throw new GatewayError(502, 'upstream_response_too_large', 'Upstream response is too large');
    }
    const content = await upstream.arrayBuffer();
    if (content.byteLength > this.config.maxUsageBodyBytes)
      throw new GatewayError(502, 'upstream_response_too_large', 'Upstream response is too large');
    await finish(upstream.ok ? undefined : 'upstream_http_error');
    return new Response(content, { status: upstream.status, headers: responseHeaders(upstream.headers, id) });
  }
}

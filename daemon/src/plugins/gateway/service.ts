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
import { and, eq } from 'drizzle-orm';
import { WebSocketServer } from 'ws';

import type { GatewayConfig } from '../../config.ts';
import { createLogSampler, type EventLogger, errorDetails, formatEvent, safeErrorMessage } from '../../core/logging.ts';
import type { CredentialVault } from '../../core/vault.ts';
import type { BillingService } from '../billing/service.ts';
import type { ChannelConcurrency } from '../catalog/concurrency.ts';
import type { Database } from '../database/client.ts';
import { activeChannel, availableSubscription } from '../database/query.ts';
import type { Endpoint } from '../database/schema/index.ts';
import { channels } from '../database/schema/index.ts';
import type { ModerationSampler } from '../moderation/sampler.ts';
import type { OutboundHttp } from '../outbound/index.ts';
import type { PricingService } from '../pricing/service.ts';
import { channelAdapter, type SubscriptionChannels } from './adapters.ts';
import { ChannelAffinity } from './affinity.ts';
import { deriveAttemptRequest, foreignHistoryCount, releaseBoth } from './attempt.ts';
import {
  admitGatewayIdentity,
  executeWithFailover,
  failoverRetry,
  type GatewayRuntime,
  GatewayTurn,
  recordAndResolveRoute,
} from './execution.ts';
import { channelFaultStatus, errorSnippet, failoverStatus, retryAfterMs } from './failover.ts';
import { ChannelHealth } from './health.ts';
import { type ApiKeySources, type ForwardIdentity, identifyApiKey } from './identity.ts';
import { availableModels } from './models.ts';
import { playgroundOptions } from './playground.ts';
import { UserRateLimiter } from './rate-limit.ts';
import { type ForwardResponseOptions, forwardResponse } from './response.ts';
import { noCandidate, planExecution, resolveEntryRoute, takeCandidate } from './routing.ts';
import { ResponsesWebSocketRegistry } from './ws-registry.ts';
import { ResponsesWebSocketSession } from './ws-session.ts';

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * 网关请求流程：鉴权与限流 → 读取请求体 → 入库 → 解析路由 → 锁定价格 → 预占 → 转发 → 收尾计费。
 * 平滑停止时拒绝新请求，等待进行中的请求自然结束；强制停止时中止进行中的请求，并等待其完成计费收尾。
 */
export class GatewayService implements Disposable {
  static readonly token = serviceToken<GatewayService>('ohmyapi/gateway');
  private readonly runtime: GatewayRuntime;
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
    this.runtime = {
      db: deps.db,
      pricing: deps.pricing,
      billing: deps.billing,
      vault: deps.vault,
      subscriptions: deps.subscriptions,
      concurrency: deps.concurrency,
      outbound: deps.outbound,
      moderation: deps.moderation,
      affinity: new ChannelAffinity(),
      rateLimiter: new UserRateLimiter(deps.config),
      health: new ChannelHealth(deps.config, deps.logger),
      config: deps.config,
      logger: deps.logger,
      sampleLog: createLogSampler(),
    };
    this.wss = new WebSocketServer({ noServer: true, maxPayload: deps.config.maxBodyBytes });
  }

  playgroundOptions(user: Pick<ForwardIdentity['user'], 'id' | 'role'>) {
    return playgroundOptions(this.runtime.db, user);
  }

  get activeRequests() {
    return this.running.size;
  }

  get isDraining() {
    return this.draining || this.stopping;
  }

  /** 当前进程内各渠道的内存熔断快照，仅用于健康度展示与审计。 */
  channelBreakers() {
    return this.runtime.health.snapshots();
  }

  /** 读取单个渠道的内存熔断快照。 */
  channelBreaker(channelId: string) {
    return this.runtime.health.snapshot(channelId);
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
      const identity = await identifyApiKey(this.runtime.db, handshakeReq, {
        headers: protocol.apiKeyHeaders,
        query: protocol.apiKeyQuery,
        rejectedQuery: protocol.rejectedApiKeyQuery,
      });
      if (this.stopping) throw new GatewayError(503, 'server_stopping', 'Gateway is stopping');
      releaseUserSlot = this.wsRegistry.acquireUserSlot(identity.user.id, this.runtime.config.wsMaxConnectionsPerUser);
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
            runtime: this.runtime,
            registry: this.wsRegistry,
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
      this.runtime.logger.warn(formatEvent('WebSocket 升级失败', { requestId: id, ...errorDetails(error) }));
      if (!socket.destroyed) socket.destroy();
    }
  }

  error(endpoint: Endpoint | typeof modelListPath, status: number, code: string, message: string, id: string) {
    if (code === 'method_not_allowed' && this.runtime.sampleLog(code))
      this.runtime.logger.warn(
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
      const identity = await identifyApiKey(this.runtime.db, req, sources);
      if (!identity.channelId)
        throw new GatewayError(403, 'channel_unbound', 'Bind this legacy API Key to a channel before using it');
      const [channel] = await this.runtime.db
        .select()
        .from(channels)
        .where(and(eq(channels.id, identity.channelId), activeChannel(), availableSubscription()));
      if (!channel) throw new GatewayError(503, 'channel_unavailable', 'The API Key channel is unavailable');
      if (channel.type !== 'aggregate') await channelAdapter(channel, this.runtime.subscriptions);
      const available = await availableModels(
        this.runtime.db,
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
      if (failure.status >= 500 || this.runtime.sampleLog(failure.code))
        this.runtime.logger[failure.status >= 500 ? 'error' : 'warn'](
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
    const { runtime } = this;
    const protocol = protocolFor(endpoint);
    const lifecycle = new RequestLifecycle(req, () => this.running.delete(lifecycle.id));
    const { id, abort } = lifecycle;
    this.running.set(id, lifecycle);
    const turn = new GatewayTurn(runtime, lifecycle, endpoint);
    const { session } = turn;

    try {
      if (this.stopping) throw new GatewayError(503, 'server_stopping', 'Gateway is stopping');
      if (protocol.family === 'messages' && /^claude-(?:cli|code)\//i.test(req.headers.get('user-agent')?.trim() ?? ''))
        throw new GatewayError(
          403,
          'client_not_allowed',
          '此端点不支持 Claude Code 客户端，请在其他兼容 Anthropic Messages 的客户端中使用。',
        );
      const identity = await admitGatewayIdentity({ runtime, req, endpoint, lifecycle, session, playground });

      const received = await lifecycle.withBodyTimeout(
        runtime.config.bodyTimeoutMs,
        runtime.config.bodyIdleTimeoutMs,
        (progress) =>
          readProtocolBody(protocol, req, abort.signal, session.bodyStats, progress, runtime.config.maxBodyBytes),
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
        return await this.relayUnbilled({ inboundRequest, identity, lifecycle, turn });
      }
      // Async/background Responses retrieval is outside this synchronous gateway's scope.
      if (inboundRequest.background)
        throw new GatewayError(400, 'unsupported_mode', 'Background responses are not supported');
      const streaming = inboundRequest.target.streaming;
      session.streaming = streaming;

      // 完整请求体通过校验后入库，后续模型或渠道拒绝仍保留记录。
      const route = await recordAndResolveRoute({
        runtime,
        identity,
        inboundRequest,
        lifecycle,
        session,
        transport: 'http',
        streaming,
        playgroundChannelId: playground?.channelId,
      });

      return await executeWithFailover({
        runtime,
        turn,
        identity,
        route,
        inboundRequest,
        lifecycle,
        prepare: async ({ adapter, attemptRequest, executionChannel, foreignHistory, reservation }) =>
          adapter.prepareRequest({
            userId: identity.user.id,
            channel: executionChannel,
            gatewayRequest: attemptRequest,
            foreignHistory,
            vault: runtime.vault,
            signal: abort.signal,
            reservation,
          }),
        beforeDispatch: async ({ prepared, executionChannel }) => {
          if (supportsRequestCompression(endpoint) && executionChannel.responsesRequestCompression === 'zstd') {
            const encoded = await compressRequestBody(
              prepared.body,
              prepared.headers,
              executionChannel.type === 'subscription'
                ? { level: 3, minBytes: 1, maxExpansionRatio: 90 }
                : { level: 3, minBytes: 4096, maxRatio: 0.9, maxExpansionRatio: 90 },
            );
            prepared.body = encoded.body;
            prepared.headers = encoded.headers;
            lifecycle.syncClientAbort();
            if (abort.signal.aborted)
              throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
          }
        },
        dispatch: async ({ adapter, prepared, executionChannel, report, failover, switchTo }) => {
          const request = runtime.outbound.forProxy(
            executionChannel.proxyUrlEncrypted ? runtime.vault.decrypt(executionChannel.proxyUrlEncrypted) : null,
          );
          let upstream: Response;
          try {
            upstream = await request(prepared.url, {
              method: 'POST',
              headers: prepared.headers,
              body: prepared.body,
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
            return failoverRetry;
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
              turn.observeUpstreamErrorDetail(detail);
              await switchTo(
                next,
                'upstream_http_error',
                [`Upstream returned HTTP ${upstream.status}`, detail].filter(Boolean).join('\n'),
              );
              return failoverRetry;
            }
          }
          const forwardOptions: ForwardResponseOptions = {
            upstream,
            endpoint,
            streaming,
            lifecycle,
            collector: session.collector,
            config: runtime.config,
            onCheckpoint: () => session.checkpoint(),
            onFinish: (noExecution, errorCode) => {
              // 适配器可能把上游的成功响应改写为失败状态（如合并后的错误事件），按状态判断时只采用上游的真实状态。
              session.safeRejection =
                noExecution !== undefined &&
                (upstreamFailed || (noExecution !== 'http_error' && noExecution !== 'redirect'));
              return turn.finish(errorCode);
            },
            onError: (error) => {
              session.failureDetails = errorDetails(error);
            },
          };
          const handler = prepared.forwardResponse ?? adapter.forwardResponse;
          return await (handler ? handler(forwardOptions, forwardResponse) : forwardResponse(forwardOptions));
        },
      });
    } catch (error) {
      const failure = turn.fail(error);
      await turn.finish(failure.code);
      return this.error(endpoint, failure.status, failure.code, failure.message, id);
    }
  }

  /** 不计费的辅助操作：校验路由和权限后转发，不写入请求记录，也不预占余额。 */
  private async relayUnbilled(options: {
    inboundRequest: GatewayRequest;
    identity: ForwardIdentity;
    lifecycle: RequestLifecycle;
    turn: GatewayTurn;
  }): Promise<Response> {
    const { runtime } = this;
    const { inboundRequest, identity, lifecycle, turn } = options;
    const { session } = turn;
    const { endpoint } = inboundRequest;
    const { id, abort } = lifecycle;
    const route = await resolveEntryRoute(runtime.db, identity, inboundRequest, session);
    const { channel } = route;
    const plan = await planExecution(
      runtime.db,
      runtime.subscriptions,
      route,
      inboundRequest,
      runtime.affinity,
      identity.user.id,
    );
    const execution = takeCandidate(plan, runtime.subscriptions, runtime.concurrency, runtime.health);
    if (!execution) throw noCandidate(plan);
    const { channel: executionChannel, upstreamModel, reasoningEffortRules, release: reservation } = execution;
    lifecycle.releaseUpstream = reservation;
    session.executionChannelId = executionChannel.id;
    session.upstreamModel = upstreamModel ?? undefined;
    const attemptRequest = await deriveAttemptRequest(inboundRequest, upstreamModel, reasoningEffortRules);
    const adapter = await channelAdapter(executionChannel, runtime.subscriptions);
    const timeoutMs = Math.min(channel.timeoutMs, executionChannel.timeoutMs);
    session.upstreamTimeoutMs = timeoutMs;
    lifecycle.setTimeout('upstream_timeout', timeoutMs);
    lifecycle.syncClientAbort();
    const prepared = await adapter.prepareRequest({
      userId: identity.user.id,
      channel: executionChannel,
      gatewayRequest: attemptRequest,
      foreignHistory: foreignHistoryCount(plan.affinity, executionChannel.id, inboundRequest),
      vault: runtime.vault,
      signal: abort.signal,
      reservation,
    });
    lifecycle.releaseUpstream = releaseBoth(reservation, prepared.release);
    const request = runtime.outbound.forProxy(
      executionChannel.proxyUrlEncrypted ? runtime.vault.decrypt(executionChannel.proxyUrlEncrypted) : null,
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
      await turn.finish('upstream_http_error');
      const status = upstream.status === 401 || upstream.status === 403 ? 502 : upstream.status;
      return this.error(endpoint, status, 'upstream_http_error', `Upstream returned HTTP ${upstream.status}`, id);
    }
    // 辅助操作的响应很小，完整读取后再返回，便于在收尾前释放上游连接。
    const declared = Number(upstream.headers.get('content-length'));
    if (declared > runtime.config.maxUsageBodyBytes) {
      await upstream.body?.cancel();
      throw new GatewayError(502, 'upstream_response_too_large', 'Upstream response is too large');
    }
    const content = await upstream.arrayBuffer();
    if (content.byteLength > runtime.config.maxUsageBodyBytes)
      throw new GatewayError(502, 'upstream_response_too_large', 'Upstream response is too large');
    await turn.finish(upstream.ok ? undefined : 'upstream_http_error');
    return new Response(content, { status: upstream.status, headers: responseHeaders(upstream.headers, id) });
  }
}

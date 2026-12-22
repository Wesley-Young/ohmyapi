import {
  buildResponsesWebSocketCreate,
  GatewayError,
  type GatewayRequest,
  isResponsesTerminalEvent,
  parseResponsesWebSocketEvent,
  parseWebSocketGatewayRequest,
  type ResponsesWebSocketEnvelope,
  responsesWebSocketErrorEvent,
} from '@ohmyapi/protocols';
import { RequestLifecycle } from '@ohmyapi/relay';
import WebSocket, { type RawData } from 'ws';

import { safeErrorMessage } from '../../core/logging.ts';
import { type OutboundHttp, WebSocketHandshakeError } from '../outbound/index.ts';
import { prepareBillableAttempt } from './attempt.ts';
import {
  admitGatewayIdentity,
  executeWithFailover,
  failoverRetry,
  type GatewayRuntime,
  GatewayTurn,
  recordAndResolveRoute,
} from './execution.ts';
import { channelFaultStatus, failoverStatus, retryAfterMs } from './failover.ts';
import type { ForwardIdentity } from './identity.ts';
import { type EntryRoute, type LockedChannelSnapshot, reserveApiChannel, resolveLockedChannel } from './routing.ts';
import type { ManagedWebSocketSession, ResponsesWebSocketRegistry } from './ws-registry.ts';

import { randomUUID } from 'node:crypto';

const endpoint = '/v1/responses' as const;

type LockedUpstream = {
  channelId: string;
  entryChannelId: string;
  snapshot: LockedChannelSnapshot;
};

type ControlCommand = {
  raw: string;
  eventId?: string;
  streamId?: string;
  responseId?: string;
};

type ActiveTurn = {
  onUpstreamFrame: (raw: string) => void;
  onUpstreamClosed: (reason: string) => void;
  onClientDisconnect: () => void;
  onControl: (command: ControlCommand) => void;
  abortForShutdown: () => void;
  done: Promise<void>;
};

export type ResponsesWebSocketDeps = {
  runtime: GatewayRuntime;
  registry: ResponsesWebSocketRegistry;
  isStopping: () => boolean;
  trackTurn: (id: string, entry: { abort: AbortController; done: Promise<void> }) => () => void;
};

const asObject = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const rawDataToUtf8 = (data: RawData): string => {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
};

/**
 * 判断上游 error 事件是否终止当前轮次；对 response.cancel 自身的失败错误只透传，不终止进行中的生成。
 */
function classifyErrorEvent(
  parsed: Record<string, unknown>,
  streamId: string | undefined,
  responseId: string | undefined,
  sentControl: ControlCommand | undefined,
): { terminal: boolean; ambiguous: boolean; controlError: boolean } {
  const errObj = asObject(parsed.error);
  const eventId = typeof parsed.event_id === 'string' ? parsed.event_id : '';
  const eventStreamId = typeof parsed.stream_id === 'string' ? parsed.stream_id : '';
  const eventResponseId = typeof parsed.response_id === 'string' ? parsed.response_id : '';
  if (sentControl) {
    if (eventId && sentControl.eventId && eventId === sentControl.eventId)
      return { terminal: false, ambiguous: false, controlError: true };
    if (
      eventResponseId &&
      sentControl.responseId &&
      eventResponseId === sentControl.responseId &&
      eventResponseId !== responseId
    )
      return { terminal: false, ambiguous: false, controlError: true };
    const code = typeof errObj?.code === 'string' ? errObj.code : '';
    const errType = typeof errObj?.type === 'string' ? errObj.type : '';
    if (
      (!eventStreamId || eventStreamId === (sentControl.streamId ?? '')) &&
      errType === 'invalid_request_error' &&
      ['response_not_found', 'response_not_active', 'response_already_completed'].includes(code)
    )
      return { terminal: false, ambiguous: false, controlError: true };
  }
  if (
    (eventStreamId && streamId && eventStreamId !== streamId) ||
    (responseId && eventResponseId && eventResponseId !== responseId)
  )
    return { terminal: false, ambiguous: false, controlError: false };
  return { terminal: true, ambiguous: Boolean(sentControl && !eventResponseId), controlError: false };
}

function errorStatusFromEvent(parsed: Record<string, unknown>): number {
  const candidates = [
    parsed.status,
    parsed.status_code,
    asObject(parsed.error)?.status,
    asObject(parsed.error)?.status_code,
  ];
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599) return value;
  }
  return 400;
}

/**
 * 单条客户端 Responses WebSocket 长连接会话：
 * - 首条 response.create 到达时按常规路由选出支持透传的渠道并拨号上游 WS，建连失败可 failover；
 * - 建连成功后锁定该执行渠道，后续轮次复用上游 WS 连接，每轮独立鉴权、校验配置变化、占/放并发和计费结算。
 */
export class ResponsesWebSocketSession implements ManagedWebSocketSession {
  readonly id = randomUUID();
  readonly done: Promise<void>;
  private readonly deps: ResponsesWebSocketDeps;
  private readonly client: WebSocket;
  private readonly handshakeReq: Request;
  private readonly releaseUserSlot: () => void;
  private upstream?: WebSocket;
  private locked?: LockedUpstream;
  private activeTurn?: ActiveTurn;
  private lastResponseId?: string;
  private draining = false;
  private closed = false;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private resolveDone: () => void = () => {};

  constructor(options: {
    deps: ResponsesWebSocketDeps;
    client: WebSocket;
    handshakeReq: Request;
    releaseUserSlot: () => void;
  }) {
    this.deps = options.deps;
    this.client = options.client;
    this.handshakeReq = options.handshakeReq;
    this.releaseUserSlot = options.releaseUserSlot;
    this.done = new Promise<void>((resolve) => {
      this.resolveDone = resolve;
    });
    this.deps.registry.register(this);
    this.armIdleTimer(this.deps.runtime.config.wsFirstMessageTimeoutMs, 'first message timeout');
    this.pingTimer = setInterval(() => {
      if (this.client.readyState === WebSocket.OPEN) this.client.ping();
      if (this.upstream?.readyState === WebSocket.OPEN) this.upstream.ping();
    }, this.deps.runtime.config.wsPingIntervalMs);
    this.pingTimer.unref();

    this.client.on('message', (data, isBinary) => this.onClientMessage(data, isBinary));
    this.client.once('close', () => this.onClientClosed());
    this.client.once('error', () => this.onClientClosed());
  }

  drain(reason: string) {
    this.draining = true;
    if (!this.activeTurn) this.closeAll(1001, reason);
  }

  forceClose(code: number, reason: string) {
    this.draining = true;
    this.activeTurn?.abortForShutdown();
    this.closeAll(code, reason);
  }

  private armIdleTimer(ms: number, reason: string) {
    this.clearIdleTimer();
    if (this.closed) return;
    this.idleTimer = setTimeout(() => {
      this.closeAll(1000, reason);
    }, ms);
    this.idleTimer.unref();
  }

  private clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private sendClient(payload: string): boolean {
    if (this.client.readyState !== WebSocket.OPEN) return false;
    try {
      this.client.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  private sendClientError(
    status: number,
    code: string,
    message: string,
    requestId: string,
    options?: { eventId?: string; streamId?: string },
  ) {
    this.sendClient(responsesWebSocketErrorEvent(status, code, message, requestId, options));
  }

  private sendUpstream(payload: string): boolean {
    if (!this.upstream || this.upstream.readyState !== WebSocket.OPEN) return false;
    try {
      this.upstream.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  private closeUpstream(code = 1000, reason = '') {
    const upstream = this.upstream;
    this.upstream = undefined;
    if (!upstream) return;
    upstream.removeAllListeners();
    if (upstream.readyState === WebSocket.OPEN) upstream.close(code, reason.slice(0, 120));
    else if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
  }

  private closeClient(code = 1000, reason = '') {
    if (this.client.readyState === WebSocket.OPEN) this.client.close(code, reason.slice(0, 120));
    else if (this.client.readyState === WebSocket.CONNECTING) this.client.terminate();
  }

  private closeAll(code = 1000, reason = '') {
    this.clearIdleTimer();
    this.closeClient(code, reason);
    if (!this.activeTurn) {
      this.closeUpstream(code, reason);
      this.finalizeSession();
    }
  }

  private onClientClosed() {
    this.clearIdleTimer();
    if (this.activeTurn) {
      this.activeTurn.onClientDisconnect();
      return;
    }
    this.closeUpstream(1000, 'client closed');
    this.finalizeSession();
  }

  private finalizeSession() {
    if (this.closed) return;
    this.closed = true;
    this.clearIdleTimer();
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    this.closeUpstream(1000, '');
    this.deps.registry.unregister(this);
    this.releaseUserSlot();
    this.resolveDone();
  }

  private attachUpstream(socket: WebSocket) {
    this.upstream = socket;
    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      const text = rawDataToUtf8(data);
      if (this.activeTurn) this.activeTurn.onUpstreamFrame(text);
      else if (!this.sendClient(text)) this.closeAll(1011, 'client write failed');
    });
    socket.once('close', (code, reason) => {
      if (this.upstream !== socket) return;
      this.upstream = undefined;
      const detail = reason.toString('utf8') || `upstream closed (${code})`;
      if (this.activeTurn) this.activeTurn.onUpstreamClosed(detail);
      else this.closeAll(code === 1000 ? 1000 : 1011, detail);
    });
    socket.once('error', (error) => {
      if (this.upstream !== socket) return;
      this.upstream = undefined;
      const detail = safeErrorMessage(error) ?? 'upstream socket error';
      if (this.activeTurn) this.activeTurn.onUpstreamClosed(detail);
      else this.closeAll(1011, detail);
    });
  }

  private onClientMessage(data: RawData, isBinary: boolean) {
    if (this.closed) return;
    if (isBinary) {
      this.sendClientError(400, 'invalid_request', 'Binary WebSocket frames are not supported', randomUUID());
      return;
    }
    const rawText = rawDataToUtf8(data);
    let envelope: ResponsesWebSocketEnvelope;
    try {
      envelope = parseResponsesWebSocketEvent(rawText);
    } catch (error) {
      const failure = error instanceof GatewayError ? error : new GatewayError(400, 'invalid_request', 'Invalid event');
      this.sendClientError(failure.status, failure.code, failure.message, randomUUID());
      return;
    }

    if (envelope.type === 'response.cancel') {
      if (!this.activeTurn) {
        this.sendClientError(400, 'invalid_request', 'No active response to cancel', randomUUID(), {
          eventId: envelope.eventId,
          streamId: envelope.streamId,
        });
        return;
      }
      this.activeTurn.onControl({
        raw: rawText,
        eventId: envelope.eventId,
        streamId: envelope.streamId,
        responseId: typeof envelope.raw.response_id === 'string' ? envelope.raw.response_id : undefined,
      });
      return;
    }

    if (envelope.type !== 'response.create') {
      this.sendClientError(400, 'invalid_request', `Unsupported WebSocket event ${envelope.type}`, randomUUID(), {
        eventId: envelope.eventId,
        streamId: envelope.streamId,
      });
      return;
    }

    if (this.activeTurn) {
      this.sendClientError(
        409,
        'invalid_request',
        'Another response.create is already in progress on this WebSocket connection',
        randomUUID(),
        { eventId: envelope.eventId, streamId: envelope.streamId },
      );
      return;
    }

    if (this.draining || this.deps.isStopping()) {
      this.sendClientError(503, 'server_stopping', 'Gateway is stopping', randomUUID(), {
        eventId: envelope.eventId,
        streamId: envelope.streamId,
      });
      this.closeAll(1001, 'server shutting down');
      return;
    }

    this.clearIdleTimer();
    this.startTurn(envelope, rawText);
  }

  private startTurn(envelope: ResponsesWebSocketEnvelope, rawText: string) {
    const clientAbort = new AbortController();
    let resolveFrame: (() => void) | undefined;
    let onUpstreamFrame: (raw: string) => void = () => {};
    let onUpstreamClosed: (reason: string) => void = () => {};
    let onControl: (command: ControlCommand) => void = () => {};
    let abortForShutdown = () => {};
    let resolveTurnDone: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      resolveTurnDone = resolve;
    });

    const active: ActiveTurn = {
      onUpstreamFrame: (raw) => onUpstreamFrame(raw),
      onUpstreamClosed: (reason) => onUpstreamClosed(reason),
      onClientDisconnect: () => clientAbort.abort('client_disconnected'),
      onControl: (command) => onControl(command),
      abortForShutdown: () => abortForShutdown(),
      done,
    };
    this.activeTurn = active;

    void this.runTurn(envelope, rawText, clientAbort.signal, {
      bindStream: (handlers) => {
        onUpstreamFrame = handlers.onFrame;
        onUpstreamClosed = handlers.onClosed;
        onControl = handlers.onControl;
        abortForShutdown = handlers.abortForShutdown;
        resolveFrame = handlers.wake;
      },
      clearActive: (outgoingFrame, closeAfter, closeCode, closeReason) => {
        if (outgoingFrame) {
          if (!this.sendClient(outgoingFrame)) closeAfter = true;
        }
        if (this.activeTurn === active) this.activeTurn = undefined;
        resolveTurnDone();
        if (this.client.readyState !== WebSocket.OPEN) {
          this.closeUpstream(1000, 'client closed');
          this.finalizeSession();
        } else if (closeAfter || this.draining || this.deps.isStopping()) {
          this.closeAll(closeCode, closeReason);
        } else {
          this.armIdleTimer(this.deps.runtime.config.wsIdleTimeoutMs, 'idle timeout');
        }
      },
    }).finally(() => {
      resolveFrame?.();
    });
  }

  private async runTurn(
    envelope: ResponsesWebSocketEnvelope,
    rawText: string,
    clientSignal: AbortSignal,
    hooks: {
      bindStream: (handlers: {
        onFrame: (raw: string) => void;
        onClosed: (reason: string) => void;
        onControl: (command: ControlCommand) => void;
        abortForShutdown: () => void;
        wake: () => void;
      }) => void;
      clearActive: (
        outgoingFrame: string | undefined,
        closeAfter: boolean,
        closeCode: number,
        closeReason: string,
      ) => void;
    },
  ) {
    const { deps, handshakeReq } = this;
    const { runtime } = deps;
    let untrackTurn: (() => void) | undefined;
    const lifecycle = new RequestLifecycle({ signal: clientSignal }, () => untrackTurn?.());
    const { id, abort } = lifecycle;
    untrackTurn = deps.trackTurn(id, lifecycle);

    const turn = new GatewayTurn(runtime, lifecycle, endpoint);
    const { session } = turn;
    session.streaming = true;
    session.bodyStats.bytes = Buffer.byteLength(rawText, 'utf8');

    let outgoingFrame: string | undefined;
    let closeAfter = false;
    let closeCode = 1000;
    let closeReason = '';

    try {
      if (deps.isStopping() || this.draining) throw new GatewayError(503, 'server_stopping', 'Gateway is stopping');
      const identity = await admitGatewayIdentity({ runtime, req: handshakeReq, endpoint, lifecycle, session });

      const inboundRequest = parseWebSocketGatewayRequest(handshakeReq, envelope);
      const wsMeta = inboundRequest.raw.websocket;
      const route = await recordAndResolveRoute({
        runtime,
        identity,
        inboundRequest,
        lifecycle,
        session,
        transport: 'websocket',
        streaming: true,
      });
      const { channel: entryChannel } = route;

      let pendingControl: ControlCommand | undefined;
      let sentControl: ControlCommand | undefined;
      let accepted = false;
      let turnResponseId: string | undefined;
      let finishStream!: (outcome: {
        errorCode?: string;
        fatalClose?: boolean;
        closeCode?: number;
        closeReason?: string;
      }) => void;
      let streamSettled = false;
      const streamDone = new Promise<{
        errorCode?: string;
        fatalClose?: boolean;
        closeCode?: number;
        closeReason?: string;
      }>((resolve) => {
        finishStream = (outcome) => {
          if (streamSettled) return;
          streamSettled = true;
          resolve(outcome);
        };
      });

      hooks.bindStream({
        onFrame: (raw) => {
          if (streamSettled) return;
          lifecycle.setTimeout('upstream_idle_timeout', runtime.config.streamIdleTimeoutMs);
          if (Buffer.byteLength(raw, 'utf8') > runtime.config.maxUsageEventBytes) {
            session.collector.truncated();
            if (!this.sendClient(raw)) lifecycle.disconnectClient();
            return;
          }
          let parsedFrame: Record<string, unknown> | undefined;
          try {
            parsedFrame = asObject(JSON.parse(raw));
          } catch (error) {
            session.collector.malformed(error);
            if (!this.sendClient(raw)) lifecycle.disconnectClient();
            return;
          }
          if (!parsedFrame) {
            if (!this.sendClient(raw)) lifecycle.disconnectClient();
            return;
          }
          const frameType = typeof parsedFrame.type === 'string' ? parsedFrame.type : '';
          const frameStreamId = typeof parsedFrame.stream_id === 'string' ? parsedFrame.stream_id : '';
          const responseObj = asObject(parsedFrame.response);
          const responseObjId = typeof responseObj?.id === 'string' ? responseObj.id : '';

          if (frameType !== 'error' && frameStreamId && wsMeta?.streamId && frameStreamId !== wsMeta.streamId) {
            if (!this.sendClient(raw)) lifecycle.disconnectClient();
            return;
          }
          if (responseObjId && responseObjId === this.lastResponseId) return;

          if (frameType === 'error') {
            const eventResponseId = typeof parsedFrame.response_id === 'string' ? parsedFrame.response_id : '';
            if (eventResponseId && eventResponseId === this.lastResponseId) return;
            const decision = classifyErrorEvent(parsedFrame, wsMeta?.streamId, turnResponseId, sentControl);
            if (!decision.terminal) {
              if (!this.sendClient(raw)) lifecycle.disconnectClient();
              if (decision.controlError) sentControl = undefined;
              return;
            }
            const status = errorStatusFromEvent(parsedFrame);
            session.httpStatus = status;
            if (!accepted) {
              session.safeRejection = true;
              session.collector.event(parsedFrame);
              outgoingFrame = raw;
              finishStream({ errorCode: 'upstream_error', fatalClose: decision.ambiguous });
              return;
            }
            session.collector.event(parsedFrame);
            void session.checkpoint();
            this.lastResponseId = turnResponseId;
            outgoingFrame = raw;
            finishStream({ errorCode: 'upstream_error', fatalClose: decision.ambiguous });
            return;
          }

          if (frameType.startsWith('response.')) {
            accepted = true;
            if (responseObjId) turnResponseId = responseObjId;
          }
          session.collector.event(parsedFrame);
          void session.checkpoint();

          if (isResponsesTerminalEvent(frameType)) {
            if (responseObjId || turnResponseId) this.lastResponseId = responseObjId || turnResponseId;
            session.httpStatus = 200;
            if (wsMeta?.generate === false && !session.collector.usageSeen && !session.collector.failed)
              session.unbilled = true;
            outgoingFrame = raw;
            finishStream({ errorCode: session.collector.failed ? 'upstream_error' : undefined });
            return;
          }

          if (!this.sendClient(raw)) lifecycle.disconnectClient();
          if (accepted && pendingControl) {
            const nextControl = pendingControl;
            pendingControl = undefined;
            if (this.sendUpstream(nextControl.raw)) sentControl = nextControl;
          }
        },
        onClosed: (reason) => {
          session.failureDetails = { errorMessage: reason };
          finishStream({
            errorCode: 'upstream_disconnected',
            fatalClose: true,
            closeCode: 1011,
            closeReason: reason,
          });
        },
        onControl: (command) => {
          if (pendingControl || sentControl) {
            this.sendClientError(400, 'invalid_request', 'A response control event is already pending', id, {
              eventId: command.eventId,
              streamId: command.streamId,
            });
            return;
          }
          if (!accepted) {
            pendingControl = command;
            return;
          }
          if (this.sendUpstream(command.raw)) sentControl = command;
        },
        abortForShutdown: () => {
          abort.abort('server_shutdown');
        },
        wake: () => {
          finishStream({ errorCode: 'gateway_error', fatalClose: true });
        },
      });

      const onAbort = () => {
        const reason = typeof abort.signal.reason === 'string' ? abort.signal.reason : 'gateway_error';
        if (reason === 'client_disconnected') {
          finishStream({ errorCode: 'client_disconnected', fatalClose: true, closeCode: 1000, closeReason: '' });
        } else if (reason === 'server_shutdown') {
          finishStream({
            errorCode: 'server_shutdown',
            fatalClose: true,
            closeCode: 1001,
            closeReason: 'server shutting down',
          });
        } else if (reason === 'upstream_idle_timeout' || reason === 'upstream_timeout') {
          finishStream({ errorCode: reason, fatalClose: true, closeCode: 1011, closeReason: reason });
        } else {
          finishStream({ errorCode: 'gateway_error', fatalClose: true, closeCode: 1011, closeReason: reason });
        }
      };
      abort.signal.addEventListener('abort', onAbort, { once: true });

      try {
        if (!this.locked) {
          await this.dispatchFirstTurn({ identity, route, inboundRequest, lifecycle, turn });
        } else {
          await this.dispatchLockedTurn({ identity, route, inboundRequest, lifecycle, turn });
        }

        lifecycle.setTimeout('upstream_idle_timeout', runtime.config.streamIdleTimeoutMs);
        const outcome = await streamDone;
        if (outcome.fatalClose) {
          closeAfter = true;
          closeCode = outcome.closeCode ?? 1011;
          closeReason = outcome.closeReason ?? '';
        }
        const errorCode =
          outcome.errorCode ??
          (lifecycle.clientDisconnected && !session.collector.complete ? 'client_disconnected' : undefined);
        if (
          errorCode &&
          !outgoingFrame &&
          errorCode !== 'client_disconnected' &&
          this.client.readyState === WebSocket.OPEN
        ) {
          const status = errorCode === 'server_shutdown' ? 503 : errorCode === 'upstream_idle_timeout' ? 504 : 502;
          outgoingFrame = responsesWebSocketErrorEvent(
            status,
            errorCode,
            errorCode === 'server_shutdown' ? 'Gateway is stopping' : 'Unable to complete the upstream request',
            id,
            { eventId: wsMeta?.eventId, streamId: wsMeta?.streamId },
          );
        }
        await turn.finish(errorCode);
      } finally {
        abort.signal.removeEventListener('abort', onAbort);
      }
      if (entryChannel.id && !closeAfter && this.upstream?.readyState !== WebSocket.OPEN) {
        closeAfter = true;
        closeCode = 1011;
        closeReason = 'upstream closed';
      }
    } catch (error) {
      const failure = turn.fail(error);
      if (
        failure.status === 401 ||
        failure.status === 403 ||
        failure.code === 'channel_changed' ||
        failure.code === 'upstream_disconnected' ||
        failure.code === 'server_stopping'
      ) {
        closeAfter = true;
        closeCode = failure.status === 401 || failure.status === 403 ? 1008 : 1011;
        closeReason = failure.message;
      }
      await turn.finish(failure.code);
      outgoingFrame = responsesWebSocketErrorEvent(failure.status, failure.code, failure.message, id, {
        eventId: envelope.eventId,
        streamId: envelope.streamId,
      });
    } finally {
      hooks.clearActive(outgoingFrame, closeAfter, closeCode, closeReason);
    }
  }

  private async dispatchFirstTurn(options: {
    identity: ForwardIdentity;
    route: EntryRoute;
    inboundRequest: GatewayRequest;
    lifecycle: RequestLifecycle;
    turn: GatewayTurn;
  }) {
    const { deps } = this;
    const { runtime } = deps;
    const { identity, route, inboundRequest, lifecycle, turn } = options;
    const { session } = turn;
    const { channel } = route;
    const { abort } = lifecycle;
    const wsMeta = inboundRequest.raw.websocket;

    await executeWithFailover({
      runtime,
      turn,
      identity,
      route,
      inboundRequest,
      lifecycle,
      allowPreviousResponseId: true,
      preserveForeignHistory: false,
      prepare: async ({ adapter, attemptRequest, executionChannel, reservation }) => {
        if (!adapter.prepareWebSocketTurn)
          throw new GatewayError(400, 'websocket_not_enabled', 'This channel does not support Responses WebSocket');
        return adapter.prepareWebSocketTurn({
          userId: identity.user.id,
          channel: executionChannel,
          gatewayRequest: attemptRequest,
          foreignHistory: 0,
          vault: runtime.vault,
          signal: abort.signal,
          handshake: true,
          reservation,
        });
      },
      beforeDispatch: async ({ prepared }) => {
        if (!prepared.url || !prepared.headers)
          throw new GatewayError(502, 'gateway_error', 'WebSocket handshake options missing');
      },
      dispatch: async ({ prepared, executionChannel, report, failover, switchTo }) => {
        const proxyUrl = executionChannel.proxyUrlEncrypted
          ? runtime.vault.decrypt(executionChannel.proxyUrlEncrypted)
          : null;
        let opened: Awaited<ReturnType<OutboundHttp['openWebSocket']>>;
        try {
          opened = await runtime.outbound.openWebSocket(prepared.url as string, {
            headers: prepared.headers as Headers,
            proxyUrl,
            signal: abort.signal,
            maxPayload: runtime.config.maxBodyBytes,
          });
        } catch (error) {
          if (error instanceof WebSocketHandshakeError) {
            if (prepared.onHandshakeResponse)
              await prepared.onHandshakeResponse(error.status, error.headers).catch(() => {});
            session.httpStatus = error.status;
            session.upstreamStatus = error.status;
            if (channelFaultStatus(error.status)) report.failure('upstream_http_error', retryAfterMs(error.headers));
            else report.neutral();
            if (failoverStatus(error.status, endpoint)) {
              const next = failover();
              if (next) {
                const detail = executionChannel.type === 'api' ? error.body : '';
                await switchTo(
                  next,
                  'upstream_http_error',
                  [`Upstream returned HTTP ${error.status}`, detail].filter(Boolean).join('\n'),
                );
                return failoverRetry;
              }
            }
            session.safeRejection = true;
            const clientStatus =
              executionChannel.type === 'subscription' && (error.status === 401 || error.status === 403)
                ? 502
                : error.status;
            throw new GatewayError(clientStatus, 'upstream_http_error', `Upstream returned HTTP ${error.status}`);
          }
          session.notSent = true;
          const next = failover();
          if (!next) throw error;
          report.failure('upstream_unreachable');
          await switchTo(next, 'upstream_unreachable', safeErrorMessage(error) ?? 'Unable to connect');
          return failoverRetry;
        }

        if (prepared.onHandshakeResponse)
          await prepared.onHandshakeResponse(101, opened.responseHeaders).catch(() => {});
        report.success();
        session.httpStatus = 200;
        session.upstreamStatus = 101;
        const upstreamId = opened.responseHeaders.get('x-request-id') ?? opened.responseHeaders.get('request-id');
        if (upstreamId) session.collector.upstreamId = upstreamId.slice(0, 256);

        this.attachUpstream(opened.socket);
        this.locked = {
          channelId: executionChannel.id,
          entryChannelId: channel.id,
          snapshot: {
            baseUrl: executionChannel.baseUrl,
            proxyUrlEncrypted: executionChannel.proxyUrlEncrypted,
            credentialEncrypted: executionChannel.credentialEncrypted,
            subscriptionAccountId: executionChannel.subscriptionAccountId,
          },
        };
        deps.registry.bindChannel(this, executionChannel.id);

        const outboundPayload = buildResponsesWebSocketCreate(prepared.body, {
          streamId: wsMeta?.streamId,
          generate: wsMeta?.generate,
        });
        if (!this.sendUpstream(outboundPayload)) {
          session.notSent = true;
          this.closeUpstream(1011, 'write failed');
          throw new GatewayError(502, 'upstream_disconnected', 'Unable to send request to upstream WebSocket');
        }
      },
    });
  }

  private async dispatchLockedTurn(options: {
    identity: ForwardIdentity;
    route: EntryRoute;
    inboundRequest: GatewayRequest;
    lifecycle: RequestLifecycle;
    turn: GatewayTurn;
  }) {
    const { locked } = this;
    const { runtime } = this.deps;
    if (!locked) throw new GatewayError(500, 'gateway_error', 'WebSocket session is not locked');
    const { identity, route, inboundRequest, lifecycle, turn } = options;
    const { session } = turn;
    const { model, channel: entryChannel } = route;
    const { id, receivedAt, abort } = lifecycle;
    const wsMeta = inboundRequest.raw.websocket;

    if (entryChannel.id !== locked.entryChannelId)
      throw new GatewayError(403, 'channel_changed', 'API Key channel changed; reconnect required');

    const executionChannel = await resolveLockedChannel({
      db: runtime.db,
      channelId: locked.channelId,
      snapshot: locked.snapshot,
      entryChannel,
      modelId: model.id,
      endpoint,
    });
    if (!this.upstream || this.upstream.readyState !== WebSocket.OPEN)
      throw new GatewayError(502, 'upstream_disconnected', 'Upstream WebSocket connection is closed');

    let reservation: (() => void) | undefined;
    if (executionChannel.channel.type === 'api') {
      reservation = reserveApiChannel(runtime.concurrency, executionChannel.channel);
      if (!reservation)
        throw new GatewayError(429, 'channel_concurrency_exceeded', 'The channel concurrency limit was reached');
      lifecycle.releaseUpstream = reservation;
    }

    const report = turn.beginHealth(executionChannel.channel.id);
    session.attempts = 1;
    session.executionChannelId = executionChannel.channel.id;
    session.upstreamModel = executionChannel.upstreamModel ?? undefined;

    const timeoutMs = Math.min(entryChannel.timeoutMs, executionChannel.channel.timeoutMs);
    const { prepared } = await prepareBillableAttempt({
      db: runtime.db,
      pricing: runtime.pricing,
      billing: runtime.billing,
      subscriptions: runtime.subscriptions,
      requestId: id,
      receivedAt,
      identity,
      model,
      entryChannel,
      executionChannel: executionChannel.channel,
      upstreamModel: executionChannel.upstreamModel,
      reasoningEffortRules: executionChannel.reasoningEffortRules,
      inboundRequest,
      lifecycle,
      session,
      billingStarted: false,
      allowPreviousResponseId: true,
      timeoutMs,
      prepare: async ({ adapter, attemptRequest }) => {
        if (!adapter.prepareWebSocketTurn)
          throw new GatewayError(400, 'websocket_not_enabled', 'This channel does not support Responses WebSocket');
        return adapter.prepareWebSocketTurn({
          userId: identity.user.id,
          channel: executionChannel.channel,
          gatewayRequest: attemptRequest,
          foreignHistory: 0,
          vault: runtime.vault,
          signal: abort.signal,
          handshake: false,
          reservation,
        });
      },
    });

    lifecycle.retainUpstreamOnDisconnect(runtime.config.disconnectDrainTimeoutMs);
    turn.sampleModeration(identity, inboundRequest, entryChannel, executionChannel.channel);

    session.markDispatched();
    session.httpStatus = 200;
    session.upstreamStatus = 101;
    const outboundPayload = buildResponsesWebSocketCreate(prepared.body, {
      streamId: wsMeta?.streamId,
      generate: wsMeta?.generate,
    });
    if (!this.sendUpstream(outboundPayload)) {
      session.notSent = true;
      throw new GatewayError(502, 'upstream_disconnected', 'Upstream WebSocket connection is closed');
    }
    report.success();
  }
}

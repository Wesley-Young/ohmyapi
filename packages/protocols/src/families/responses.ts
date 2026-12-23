import { createContentCollector, isContentToolCallType } from '../content.ts';
import { GatewayError } from '../errors.ts';
import type { ApiProtocol, UsageReader } from '../types.ts';
import { bodyTarget, isFunctionTool, object, versionedUrl, withBodyModel } from '../util.ts';
import { bearerHeaders, mergeDetails, openAIErrorBody, openAIUsage } from './openai-shared.ts';

export const responsesWebSocketBeta = 'responses_websockets=2026-02-06';

const streamIdPattern = /^[A-Za-z0-9_.-]{1,256}$/;

export type ResponsesWebSocketEnvelope = {
  type: string;
  eventId?: string;
  streamId?: string;
  generate?: boolean;
  response?: Record<string, unknown>;
  raw: Record<string, unknown>;
};

export type ResponsesWebSocketCreate = {
  parsed: Record<string, unknown>;
  bytes: Buffer<ArrayBuffer>;
  eventId?: string;
  streamId?: string;
  generate?: boolean;
};

/** 将 HTTP(S) 上游地址转换为对应的 WS(S) 地址。 */
export function toWebSocketUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GatewayError(502, 'invalid_upstream_url', 'Invalid upstream WebSocket URL');
  }
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol !== 'ws:' && url.protocol !== 'wss:')
    throw new GatewayError(502, 'invalid_upstream_url', 'Unsupported upstream WebSocket protocol');
  return url.toString();
}

export function isResponsesTerminalEvent(type: unknown): boolean {
  return typeof type === 'string' && terminalEvents.has(type);
}

/** 解析 Responses WebSocket 客户端事件信封，校验事件类型、stream_id 与 generate 字段。 */
export function parseResponsesWebSocketEvent(text: string): ResponsesWebSocketEnvelope {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new GatewayError(400, 'invalid_request', 'Invalid WebSocket event JSON');
  }
  const raw = object(decoded);
  if (!raw) throw new GatewayError(400, 'invalid_request', 'WebSocket event must be a JSON object');
  const type = typeof raw.type === 'string' ? raw.type.trim() : '';
  if (!type) throw new GatewayError(400, 'invalid_request', 'WebSocket event type is required');
  let eventId: string | undefined;
  if (raw.event_id !== undefined && raw.event_id !== null) {
    if (typeof raw.event_id !== 'string' || raw.event_id.length > 256)
      throw new GatewayError(400, 'invalid_request', 'event_id must be a string up to 256 characters');
    eventId = raw.event_id;
  }
  let response: Record<string, unknown> | undefined;
  if (raw.response !== undefined && raw.response !== null) {
    response = object(raw.response);
    if (!response) throw new GatewayError(400, 'invalid_request', 'response must be a JSON object');
  }
  const rawStreamId = raw.stream_id !== undefined ? raw.stream_id : response?.stream_id;
  let streamId: string | undefined;
  if (rawStreamId !== undefined && rawStreamId !== null) {
    if (typeof rawStreamId !== 'string' || !streamIdPattern.test(rawStreamId))
      throw new GatewayError(
        400,
        'invalid_request',
        'stream_id must contain 1-256 ASCII letters, digits, underscores, hyphens, or periods',
      );
    streamId = rawStreamId;
  }
  const rawGenerate = raw.generate !== undefined ? raw.generate : response?.generate;
  let generate: boolean | undefined;
  if (rawGenerate !== undefined && rawGenerate !== null) {
    if (typeof rawGenerate !== 'boolean') throw new GatewayError(400, 'invalid_request', 'generate must be a boolean');
    generate = rawGenerate;
  }
  return { type, eventId, streamId, generate, response, raw };
}

/** 将 response.create 事件（兼容扁平和 response 包裹两种结构）归一化为普通 Responses 请求体。 */
export function normalizeResponsesWebSocketCreate(envelope: ResponsesWebSocketEnvelope): ResponsesWebSocketCreate {
  const source = envelope.response ?? envelope.raw;
  if (source.background === true)
    throw new GatewayError(400, 'unsupported_mode', 'Background responses are not supported');
  const parsed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (['type', 'event_id', 'stream_id', 'generate', 'background', 'stream', 'stream_options'].includes(key)) continue;
    parsed[key] = value;
  }
  return {
    parsed,
    bytes: Buffer.from(JSON.stringify(parsed)),
    eventId: envelope.eventId,
    streamId: envelope.streamId,
    generate: envelope.generate,
  };
}

/** 将改写后的请求体包装为发往上游的 response.create WebSocket 事件。 */
export function buildResponsesWebSocketCreate(
  body: Record<string, unknown>,
  options?: { streamId?: string; generate?: boolean },
): string {
  const event: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (['type', 'event_id', 'stream_id', 'generate', 'background', 'stream', 'stream_options'].includes(key)) continue;
    event[key] = value;
  }
  event.type = 'response.create';
  if (options?.streamId) event.stream_id = options.streamId;
  if (options?.generate !== undefined) event.generate = options.generate;
  return JSON.stringify(event);
}

function openAIErrorType(status: number): string {
  if (status === 401) return 'authentication_error';
  if (status === 403) return 'permission_error';
  if (status === 429) return 'rate_limit_error';
  return status >= 500 ? 'api_error' : 'invalid_request_error';
}

/** 构造 OpenAI Responses WebSocket 格式的错误事件帧。 */
export function responsesWebSocketErrorEvent(
  status: number,
  code: string,
  message: string,
  id: string,
  options?: { eventId?: string; streamId?: string },
): string {
  const body = openAIErrorBody({ status, type: openAIErrorType(status), code, message, id });
  return JSON.stringify({
    type: 'error',
    status,
    ...(options?.eventId ? { event_id: options.eventId } : {}),
    ...(options?.streamId ? { stream_id: options.streamId } : {}),
    error: body.error,
  });
}

const detailsKey = 'input_tokens_details';
const terminalStatuses = new Set(['completed', 'incomplete', 'failed', 'cancelled', 'canceled']);
const terminalEvents = new Set([
  'response.completed',
  'response.done',
  'response.incomplete',
  'response.failed',
  'response.cancelled',
  'response.canceled',
]);
const outputDeltaEvents = new Set([
  'response.output_text.delta',
  'response.function_call_arguments.delta',
  'response.reasoning_summary_text.delta',
  'response.reasoning_text.delta',
  'response.refusal.delta',
  'response.custom_tool_call_input.delta',
]);

/** Codex 客户端的请求头：按协议命名空间保留新增能力头，鉴权、Cookie 和传输层字段由出站请求单独处理。 */
export function codexRequestHeaders(request: Request): Headers {
  const headers = new Headers();
  const connectionHeaders = new Set(
    (request.headers.get('connection') ?? '').split(',').map((name) => name.trim().toLowerCase()),
  );
  for (const [name, value] of request.headers) {
    if (connectionHeaders.has(name)) continue;
    if (
      name.startsWith('x-codex-') ||
      name.startsWith('x-openai-internal-codex-') ||
      [
        'session_id',
        'session-id',
        'conversation_id',
        'thread_id',
        'thread-id',
        'openai-beta',
        'accept-language',
      ].includes(name)
    )
      headers.set(name, value);
  }
  return headers;
}

function usageReader(compact: boolean): UsageReader {
  return {
    inputKey: 'input_tokens',
    outputKey: 'output_tokens',
    envelope: (data) => object(data.response) ?? data,
    failed: (data, envelope) =>
      data.type === 'response.failed' ||
      data.type === 'response.error' ||
      Boolean(envelope.error) ||
      envelope.status === 'failed',
    terminal: (data, envelope) =>
      (compact && data.object === 'response.compaction') ||
      terminalEvents.has(String(data.type)) ||
      terminalStatuses.has(String(envelope.status)),
    finalizes: (_data, complete, hasUsage) => hasUsage && complete,
    completesOnDone: false,
    merge: mergeDetails(detailsKey),
    normalize: (raw) => openAIUsage(raw, 'input_tokens', 'output_tokens', detailsKey, { allowInputAudio: true }),
  };
}

function responsesProtocol(compact: boolean): ApiProtocol {
  const path = compact ? '/v1/responses/compact' : '/v1/responses';
  const reader = usageReader(compact);
  return {
    endpoint: path,
    family: 'responses',
    operationKind: compact ? 'compaction' : 'conversation',
    transportCapabilities: compact ? undefined : { websocket: true, requestCompression: true },
    routes: [path],
    apiKeyHeaders: [],
    target: (_request, body) => bodyTarget(body),
    withModel: withBodyModel,
    reasoningEffort: (body) => object(body.reasoning)?.effort,
    withReasoningEffort(body, effort) {
      const reasoning = object(body.reasoning);
      return typeof reasoning?.effort === 'string' ? { ...body, reasoning: { ...reasoning, effort } } : undefined;
    },
    session: {
      family: 'responses',
      candidates(request, body) {
        const metadata = object(body.client_metadata);
        return [
          body.prompt_cache_key,
          request.headers.get('session_id'),
          request.headers.get('session-id'),
          request.headers.get('conversation_id'),
          request.headers.get('thread_id'),
          request.headers.get('thread-id'),
          metadata?.session_id,
          metadata?.conversation_id,
          metadata?.thread_id,
        ];
      },
    },
    errorBody: openAIErrorBody,
    request: {
      outputLimit: { fields: ['max_output_tokens'], required: false, minimum: 16 },
      imageType: 'input_image',
      messages: () => [],
      contentRoots: (body) => [body.input],
      toolKind(tool) {
        if (isFunctionTool(tool)) return 'client';
        if (typeof tool.type === 'string') {
          if (/^web_search(?:_\d{4}_\d{2}_\d{2})?$/.test(tool.type)) return 'webSearch';
          if (/^web_search_preview(?:_\d{4}_\d{2}_\d{2})?$/.test(tool.type)) return 'webSearchPreview';
        }
        if (
          tool.type === 'namespace' &&
          typeof tool.name === 'string' &&
          tool.name.length > 0 &&
          Array.isArray(tool.tools) &&
          tool.tools.every((child) => {
            const value = object(child);
            return value !== undefined && isFunctionTool(value);
          })
        )
          return 'client';
      },
      search: { requestLimit: 'max_tool_calls' },
      allowInputAudio: true,
    },
    extractContent(body) {
      const collector = createContentCollector();
      collector.push('system', body.instructions);
      if (typeof body.input === 'string') collector.push('user', body.input);
      else {
        const items = Array.isArray(body.input) ? body.input : body.input === undefined ? [] : [body.input];
        for (const value of items) {
          const item = object(value);
          if (!item) continue;
          if (item.type === 'message' || (item.type === undefined && item.role))
            collector.push(typeof item.role === 'string' ? item.role : undefined, item.content);
          else if (isContentToolCallType(item.type)) collector.push('assistant', item);
        }
      }
      return collector.finish();
    },
    upstream: {
      url: (baseUrl) => versionedUrl(baseUrl, path),
      headers(request, credential) {
        const headers = bearerHeaders(credential);
        for (const [name, value] of codexRequestHeaders(request)) headers.set(name, value);
        return headers;
      },
    },
    responseFeatures: { searchOutputItems: true, serverTools: false },
    observeOutput(data, sink) {
      const type = String(data.type);
      if (['response.created', 'response.in_progress'].includes(type) && object(data.response)) sink.start();
      if (outputDeltaEvents.has(type) && typeof data.delta === 'string') {
        sink.start();
        sink.append(data.delta, type === 'response.reasoning_text.delta');
      }
      const item = object(data.item);
      if (type === 'response.output_item.added' && item) {
        sink.start();
        if (item.type === 'reasoning') sink.startReasoning?.();
        if (item.type === 'function_call' || item.type === 'custom_tool_call') sink.append(item.name);
      }
      if (type === 'response.reasoning_summary_part.added') {
        sink.start();
        sink.startReasoning?.();
      }
      const part = object(data.part);
      if (type === 'response.content_part.added' && part?.type === 'reasoning_text') {
        sink.start();
        sink.startReasoning?.();
      }
      const response = object(data.response);
      // 只有终止事件携带完整输出时，用它补足此前没有观察到的生成内容。
      if (!terminalEvents.has(type) || !Array.isArray(response?.output) || sink.hasOutput) return;
      for (const value of response.output) {
        const output = object(value);
        if (!output) continue;
        sink.start();
        if (output.type === 'function_call') {
          sink.append(output.name);
          sink.append(output.arguments);
        }
        if (output.type === 'custom_tool_call') {
          sink.append(output.name);
          sink.append(output.input);
        }
        const content = Array.isArray(output.content) ? output.content : output.summary;
        if (Array.isArray(content)) {
          for (const part of content) {
            const block = object(part);
            sink.append(block?.text);
            sink.append(block?.refusal);
          }
        }
      }
    },
    createUsageReader: () => reader,
    cacheReadTokens: (raw) => object(raw[detailsKey])?.cached_tokens,
    reasoningTokens: (raw) => {
      const details = object(raw.output_tokens_details);
      return details?.reasoning_tokens ?? details?.thinking_tokens;
    },
  };
}

export const responses = responsesProtocol(false);
export const responsesCompact = responsesProtocol(true);

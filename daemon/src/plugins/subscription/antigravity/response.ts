import { GatewayError } from '@ohmyapi/protocols';

import type { SubscriptionForwardFn, SubscriptionForwardOptions } from '../driver.ts';

type Data = Record<string, unknown>;
const object = (value: unknown): Data | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : undefined;

const rpcStatus: Record<number, string> = {
  400: 'INVALID_ARGUMENT',
  404: 'NOT_FOUND',
  429: 'RESOURCE_EXHAUSTED',
  500: 'INTERNAL',
  502: 'UNAVAILABLE',
  503: 'UNAVAILABLE',
  504: 'DEADLINE_EXCEEDED',
};

/** 上游状态与客户端看到的错误信息。 */
export type AntigravityResponseContext = {
  projectId: string;
  /** 记录账号失效或模型限流；retryAfterMs 来自上游的重试提示。 */
  report: (status: number, retryAfterMs: number | undefined) => Promise<void>;
};

/** 按 SSE 规则拆分事件，返回每个事件的 data；单个事件超过上限时报错。 */
async function* sseData(body: ReadableStream<Uint8Array>, maxEventBytes: number): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let match = /\r\n|\r|\n/.exec(buffer);
      while (match) {
        const line = buffer.slice(0, match.index);
        // 行尾的 \r 可能与下一块的 \n 组成 CRLF，留到下一块再判断。
        if (match[0] === '\r' && match.index === buffer.length - 1 && !done) break;
        buffer = buffer.slice(match.index + match[0].length);
        if (line === '') {
          if (data.length) yield data.join('\n');
          data = [];
          size = 0;
        } else if (line.startsWith('data:')) {
          size += line.length;
          if (size > maxEventBytes) throw new GatewayError(502, 'usage_observation_limit', 'Upstream event too large');
          data.push(line.slice(5).replace(/^ /, ''));
        }
        match = /\r\n|\r|\n/.exec(buffer);
      }
      if (buffer.length > maxEventBytes)
        throw new GatewayError(502, 'usage_observation_limit', 'Upstream event too large');
      if (done) break;
    }
    if (buffer.startsWith('data:')) data.push(buffer.slice(5).replace(/^ /, ''));
    if (data.length) yield data.join('\n');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** v1internal 的事件把 Gemini 响应放在 response 字段中；错误事件保持原样。 */
function unwrap(raw: string): Data {
  const event = object(JSON.parse(raw));
  if (!event) throw new GatewayError(502, 'invalid_response', 'Antigravity returned an invalid event');
  return object(event.response) ?? event;
}

const textOnly = (part: Data) =>
  Object.keys(part).every((key) => ['text', 'thought', 'thoughtSignature'].includes(key));

const nonTerminalFinishReasons = new Set(['CONTINUE', 'PAUSE_TURN', 'FINISH_REASON_UNSPECIFIED']);

/** 将流式事件合并为一个 generateContent 响应：拼接相邻的同类文本，保留函数调用、签名与终态 finishReason，取最后的用量。 */
function aggregate(events: Data[]) {
  const result: Data = {};
  const candidates: Data[] = [];
  for (const event of events) {
    if (event.error) return { error: event, status: 502 };
    for (const key of ['responseId', 'modelVersion', 'createTime', 'usageMetadata', 'promptFeedback'])
      if (event[key] !== undefined) result[key] = event[key];
    const list = Array.isArray(event.candidates) ? event.candidates : [];
    list.forEach((value, position) => {
      const candidate = object(value);
      if (!candidate) return;
      const index = typeof candidate.index === 'number' ? candidate.index : position;
      if (!Number.isSafeInteger(index) || index < 0 || index > 16) return;
      candidates[index] ??= { content: { role: 'model', parts: [] } };
      const target = candidates[index];
      for (const [key, field] of Object.entries(candidate)) {
        if (key === 'content') continue;
        // 对齐 CPA 3ef605182：不被后续仅含 usageMetadata 的空 chunk 覆盖已收到的终态 finishReason。
        if (key === 'finishReason') {
          if (typeof field === 'string' && field.trim()) {
            target.finishReason = field;
            if (!nonTerminalFinishReasons.has(field)) delete target.continuationToken;
          }
          continue;
        }
        if (
          key === 'continuationToken' &&
          typeof target.finishReason === 'string' &&
          !nonTerminalFinishReasons.has(target.finishReason)
        )
          continue;
        target[key] = field;
      }
      const content = object(candidate.content);
      const parts = (object(target.content) as Data).parts as Data[];
      if (typeof content?.role === 'string' && content.role.trim()) (target.content as Data).role = content.role;
      for (const item of Array.isArray(content?.parts) ? content.parts : []) {
        const part = object(item);
        if (!part) continue;
        const last = parts.at(-1);
        if (
          last &&
          typeof last.text === 'string' &&
          typeof part.text === 'string' &&
          textOnly(last) &&
          textOnly(part) &&
          Boolean(last.thought) === Boolean(part.thought) &&
          last.thoughtSignature === undefined
        ) {
          last.text += part.text;
          if (part.thoughtSignature !== undefined) last.thoughtSignature = part.thoughtSignature;
        } else parts.push({ ...part });
      }
    });
  }
  return { body: { ...result, candidates: candidates.filter(Boolean) }, status: 200 };
}

const messageRetryPattern =
  /\b(?:after|retry\s+in|resets?\s+in)\s+(\d+(?:\.\d+)?(?:h|ms|m|s)(?:\d+(?:\.\d+)?(?:ms|m|s))*)\b/gi;

/**
 * 解析 Google 错误中的重试提示，取所有有效信号中的最大值（对齐 CPA 60be7d9ea MaxRetryDelayWithHeaders）：
 * RetryInfo.retryDelay、ErrorInfo.metadata.quotaResetDelay、LocalizedMessage、error.message 与 Retry-After。
 */
function retryAfterMs(error: Data | undefined, headers: Headers) {
  let maxDelay: number | undefined;
  const observe = (ms: number | undefined) => {
    if (ms !== undefined && Number.isFinite(ms) && ms > 0 && (maxDelay === undefined || ms > maxDelay)) maxDelay = ms;
  };
  const duration = (value: unknown) => {
    if (typeof value !== 'string') return undefined;
    let total = 0;
    let matched = false;
    for (const [, amount, unit] of value.toLowerCase().matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
      matched = true;
      total += Number(amount) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit as 'ms' | 's' | 'm' | 'h'];
    }
    return matched && Number.isFinite(total) ? total : undefined;
  };
  const observeMessage = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) return;
    for (const match of value.matchAll(messageRetryPattern)) observe(duration(match[1]));
  };
  for (const item of Array.isArray(error?.details) ? error.details : []) {
    const detail = object(item);
    if (!detail) continue;
    observe(duration(detail.retryDelay ?? detail.retry_delay));
    const metadata = object(detail.metadata);
    observe(duration(metadata?.quotaResetDelay ?? metadata?.quota_reset_delay));
    if (detail['@type'] === 'type.googleapis.com/google.rpc.LocalizedMessage') observeMessage(detail.message);
  }
  observeMessage(error?.message);
  const header = headers.get('retry-after')?.trim();
  if (header) {
    if (/^\d+(?:\.\d+)?$/.test(header)) observe(Number(header) * 1000);
    else {
      const date = Date.parse(header);
      if (Number.isFinite(date)) observe(date - Date.now());
    }
  }
  return maxDelay;
}

async function readText(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value.subarray(0, limit - size));
      size += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 失败响应只返回状态和脱敏后的消息；上游的 401/403 是账号问题，对客户端表现为 502。 */
async function errorResponse<T extends SubscriptionForwardOptions>(
  options: T,
  forward: SubscriptionForwardFn<T>,
  context: AntigravityResponseContext,
) {
  const { upstream } = options;
  const text = await readText(upstream, 65_536).catch(() => '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {}
  const root = Array.isArray(parsed) ? parsed[0] : parsed;
  const error = object(object(root)?.error) ?? object(object(object(root)?.response)?.error);
  await context.report(upstream.status, retryAfterMs(error, upstream.headers)).catch(() => {});
  const status = upstream.status === 401 || upstream.status === 403 ? 502 : upstream.status;
  const upstreamMessage = typeof error?.message === 'string' ? error.message : '';
  const message = (
    upstream.status === 401 || upstream.status === 403
      ? 'The Antigravity account was rejected by the upstream service'
      : upstreamMessage || `Antigravity returned HTTP ${upstream.status}`
  )
    .replaceAll(context.projectId, '[project]')
    .slice(0, 1000);
  const headers = new Headers({ 'content-type': 'application/json' });
  const retry = upstream.headers.get('retry-after');
  if (retry) headers.set('retry-after', retry);
  return forward({
    ...options,
    upstream: new Response(
      JSON.stringify({
        error: {
          code: status,
          message,
          status:
            (typeof error?.status === 'string' && status === upstream.status ? error.status : undefined) ??
            rpcStatus[status] ??
            'UNKNOWN',
        },
      }),
      { status, headers },
    ),
  });
}

export async function forwardAntigravityResponse<T extends SubscriptionForwardOptions>(
  options: T,
  forward: SubscriptionForwardFn<T>,
  context: AntigravityResponseContext,
) {
  const { upstream, config } = options;
  if (upstream.status >= 300 && upstream.status < 400) return forward(options);
  if (!upstream.ok) return errorResponse(options, forward, context);
  if (!upstream.body) return forward(options);
  const headers = new Headers(upstream.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  const events = sseData(upstream.body, config.maxUsageEventBytes);
  if (!options.streaming) {
    // 上游统一使用流式接口；非流式请求在网关合并后返回，合并内容受用量观察容量限制。
    const collected: Data[] = [];
    let size = 0;
    for await (const raw of events) {
      size += raw.length;
      if (size > config.maxUsageBodyBytes)
        throw new GatewayError(502, 'response_too_large', 'Antigravity response exceeds the gateway limit');
      collected.push(unwrap(raw));
    }
    const merged = aggregate(collected);
    headers.set('content-type', 'application/json');
    return forward({
      ...options,
      upstream: new Response(JSON.stringify('error' in merged ? merged.error : merged.body), {
        status: merged.status,
        headers,
      }),
    });
  }
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await events.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(`data: ${JSON.stringify(unwrap(next.value))}\n\n`));
      },
      async cancel() {
        await events.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
  headers.set('content-type', 'text/event-stream; charset=utf-8');
  return forward({ ...options, upstream: new Response(stream, { status: upstream.status, headers }) });
}

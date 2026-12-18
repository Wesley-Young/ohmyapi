import { type ApiProtocol, type Data, GatewayError } from '@ohmyapi/protocols';

import { promisify } from 'node:util';
import { brotliDecompress, constants, gunzip, inflate, zstdCompress, zstdDecompress } from 'node:zlib';

const zstdEncode = promisify(zstdCompress);
const maxZstdBodyBytes = 128 * 1024 * 1024;
const signedContentHeaders = [
  'content-md5',
  'digest',
  'content-digest',
  'signature',
  'signature-input',
  'x-amz-content-sha256',
] as const;

let activeCompressions = 0;

export type RequestCompression = 'zstd';

export type CompressRequestBodyOptions = {
  /** 最小压缩字节数，低于此值跳过压缩；默认 1。 */
  minBytes?: number;
  /** 压缩后体积占原文的最大比例上限（不含等号），例如 0.9 表示至少节省 10%。 */
  maxRatio?: number;
  /** 允许的最大解压/压缩膨胀比，避免触发上游解压炸弹限制（如 OpenAI 的 100 倍）；默认 90。 */
  maxExpansionRatio?: number;
  /** 同时执行的压缩任务上限，满额时跳过压缩直接发送原文；默认 4。 */
  maxConcurrent?: number;
  /** zstd 压缩等级；默认 3。 */
  level?: number;
};

export type CompressedRequestBody = {
  body: NonSharedBuffer;
  headers: Headers;
  compressed: boolean;
};

function isCompressibleJsonHeaders(headers: Headers) {
  const mediaType = (headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
  if (mediaType !== 'application/json' && !mediaType.endsWith('+json')) return false;
  const encoding = (headers.get('content-encoding') ?? '').trim().toLowerCase();
  if (encoding && encoding !== 'identity') return false;
  for (const name of signedContentHeaders) if (headers.has(name)) return false;
  if ((headers.get('authorization') ?? '').trim().toUpperCase().startsWith('AWS4-')) return false;
  return true;
}

/**
 * 使用 zstd 异步压缩发往上游的 JSON 请求体。
 * 不满足类型、体积、压缩收益、膨胀比或并发保护条件时原样返回，避免影响正常转发。
 */
export async function compressRequestBody(
  body: NonSharedBuffer,
  headers: Headers,
  options: CompressRequestBodyOptions = {},
): Promise<CompressedRequestBody> {
  const minBytes = options.minBytes ?? 1;
  const maxExpansionRatio = options.maxExpansionRatio ?? 90;
  const maxConcurrent = options.maxConcurrent ?? 4;
  const level = options.level ?? 3;
  if (
    body.byteLength === 0 ||
    body.byteLength < minBytes ||
    body.byteLength > maxZstdBodyBytes ||
    !isCompressibleJsonHeaders(headers) ||
    activeCompressions >= maxConcurrent
  )
    return { body, headers, compressed: false };

  activeCompressions++;
  let compressed: NonSharedBuffer;
  try {
    compressed = await zstdEncode(body, { params: { [constants.ZSTD_c_compressionLevel]: level } });
  } catch {
    return { body, headers, compressed: false };
  } finally {
    activeCompressions--;
  }
  if (compressed.byteLength === 0 || compressed.byteLength > maxZstdBodyBytes)
    return { body, headers, compressed: false };
  if (options.maxRatio !== undefined && compressed.byteLength >= body.byteLength * options.maxRatio)
    return { body, headers, compressed: false };
  if (maxExpansionRatio > 0 && body.byteLength > compressed.byteLength * maxExpansionRatio)
    return { body, headers, compressed: false };

  const encodedHeaders = new Headers(headers);
  encodedHeaders.delete('content-length');
  encodedHeaders.set('content-encoding', 'zstd');
  return { body: compressed, headers: encodedHeaders, compressed: true };
}

type Decoder = (bytes: NonSharedBuffer, options: { maxOutputLength: number }) => Promise<NonSharedBuffer>;

/** 请求体支持的 Content-Encoding。 */
const decoders = new Map<string, Decoder>([
  ['gzip', promisify(gunzip)],
  ['x-gzip', promisify(gunzip)],
  ['deflate', promisify(inflate)],
  ['br', promisify(brotliDecompress)],
  ['zstd', promisify(zstdDecompress)],
]);

/** 按 Content-Encoding 取得解压步骤，编码不受支持时在读取请求体之前拒绝。 */
function contentDecoders(req: Request) {
  return (req.headers.get('content-encoding') ?? '')
    .split(',')
    .map((encoding) => encoding.trim().toLowerCase())
    .filter((encoding) => encoding && encoding !== 'identity')
    .map((encoding) => {
      const decode = decoders.get(encoding);
      if (!decode)
        throw new GatewayError(415, 'unsupported_content_encoding', `Content-Encoding ${encoding} is not supported`);
      return { encoding, decode };
    });
}

/** Content-Encoding 按编码顺序列出，逆序解压；解压后的大小同样受 `maxBodyBytes` 限制。 */
async function decodeBody(raw: NonSharedBuffer, steps: ReturnType<typeof contentDecoders>, maxBodyBytes: number) {
  let bytes = raw;
  for (const { encoding, decode } of steps.toReversed()) {
    try {
      bytes = await decode(bytes, { maxOutputLength: maxBodyBytes });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
        throw new GatewayError(413, 'request_too_large', 'Request body exceeds the gateway limit');
      throw new GatewayError(400, 'invalid_content_encoding', `Request body is not valid ${encoding} data`);
    }
  }
  return bytes;
}

async function readBodyBytes(
  req: Request,
  signal: AbortSignal,
  stats: { bytes: number },
  progress: () => void,
  maxBodyBytes: number,
) {
  const steps = contentDecoders(req);
  const reader = req.body?.getReader();
  if (!reader) throw new GatewayError(400, 'invalid_request', 'A request body is required');
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength) progress();
      size += value.byteLength;
      stats.bytes = size;
      if (size > maxBodyBytes) {
        await reader.cancel();
        throw new GatewayError(413, 'request_too_large', 'Request body exceeds the gateway limit');
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  if (signal.aborted) {
    const message = 'Request body was not completed before admission';
    if (signal.reason === 'body_idle_timeout')
      throw new GatewayError(408, 'body_idle_timeout', 'Request body upload stalled');
    if (signal.reason === 'body_timeout') throw new GatewayError(408, 'body_timeout', message);
    throw new GatewayError(400, 'request_cancelled', message);
  }
  return decodeBody(Buffer.concat(chunks), steps, maxBodyBytes);
}

/** 读取有大小和超时限制的 JSON 对象，并保留解压后的原始字节。 */
export async function readJsonBody(
  req: Request,
  signal: AbortSignal,
  stats: { bytes: number },
  progress: () => void,
  maxBodyBytes: number,
) {
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    throw new GatewayError(415, 'unsupported_media_type', 'Content-Type must be application/json');
  const bytes = await readBodyBytes(req, signal, stats, progress, maxBodyBytes);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new GatewayError(400, 'invalid_json', 'Invalid JSON body');
  }
  // 模型和流式选项由端点协议解析，请求体至少是一个对象。
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new GatewayError(400, 'invalid_request', 'A model name and a boolean stream option are required');
  return { parsed, bytes };
}

/** 协议声明支持上传时接受 multipart，同时保留原始字节和对应的 boundary。 */
export async function readProtocolBody(
  protocol: ApiProtocol,
  ...args: Parameters<typeof readJsonBody>
): Promise<{ parsed: Data; bytes: NonSharedBuffer; form?: FormData; contentType?: string }> {
  const [req] = args;
  const contentType = req.headers.get('content-type') ?? '';
  if (contentType.split(';', 1)[0].trim().toLowerCase() !== 'multipart/form-data') return readJsonBody(...args);
  if (!protocol.multipart || !new URL(req.url).pathname.endsWith(protocol.multipart.path))
    throw new GatewayError(415, 'unsupported_media_type', 'This route does not accept multipart/form-data');
  const bytes = await readBodyBytes(...args);
  let form: FormData;
  try {
    form = await new Response(bytes, { headers: { 'content-type': contentType } }).formData();
  } catch {
    throw new GatewayError(400, 'invalid_request', 'Invalid multipart form data');
  }
  return { parsed: protocol.multipart.parse(form), bytes, form, contentType };
}

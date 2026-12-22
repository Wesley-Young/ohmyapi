import type { Endpoint, ProtocolFamily } from './endpoints.ts';
import type {
  ApiProtocol,
  Data,
  GatewayRequest,
  RequestCapabilities,
  RequestContent,
  RequestContinuity,
  RequestFacts,
  RequestImageMeta,
  RequestOperationKind,
  RequestOutputLimit,
  RequestReasoningRule,
  RequestSearchFacts,
  RequestSession,
  RequestTarget,
  RequestTransport,
  SearchKind,
  UpstreamContext,
  WebSocketRequestMeta,
} from './types.ts';
import { object, valueAt } from './util.ts';

const imageBlockTypes = new Set(['image', 'image_url', 'input_image']);
const forbiddenContentTypes = new Set(['audio', 'output_audio', 'video', 'computer_use']);
const blockedContinuityFields = ['conversation', 'prompt', 'audio', 'prediction'] as const;

const list = (value: unknown): unknown[] => (value == null ? [] : Array.isArray(value) ? value : [value]);

/** 规范化推理强度：只接受短小的小写标识，忽略客户端传入的任意长字符串。 */
export function normalizeReasoningEffort(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const effort = value.trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,15}$/.test(effort) ? effort : null;
}

/** 按协议约定的候选列表提取第一个非空且长度受限的会话标识。 */
export function extractRequestSession(protocol: ApiProtocol, request: Request, body: Data): RequestSession | undefined {
  const session = protocol.session;
  if (!session) return undefined;
  for (const raw of session.candidates(request, body)) {
    if (typeof raw !== 'string' || raw.length > 4096) continue;
    const value = raw.trim();
    if (value) return { family: session.family, value };
  }
  return undefined;
}

/** 只遍历协议内容，工具定义和业务对象保持原样。 */
function* walkContentBlocks(protocol: ApiProtocol, body: Data): Generator<Data> {
  const stack: unknown[] = [...protocol.request.contentRoots(body)];
  while (stack.length) {
    const item = stack.pop();
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item)) {
      for (const value of item) stack.push(value);
      continue;
    }
    const block = item as Data;
    yield block;
    if (block.type === 'message' || block.type === 'tool_result' || (block.type == null && block.role))
      stack.push(block.content);
    if (block.type === 'function_call_output' || block.type === 'custom_tool_call_output') stack.push(block.output);
  }
}

function inspectOutputLimit(protocol: ApiProtocol, body: Data): RequestOutputLimit {
  const { fields, required, minimum } = protocol.request.outputLimit;
  const suppliedFields = fields.filter((field) => valueAt(body, field) != null);
  return {
    fields,
    required,
    minimum,
    suppliedFields,
    value: suppliedFields.length === 1 ? valueAt(body, suppliedFields[0]) : undefined,
  };
}

function inspectSearch(protocol: ApiProtocol, body: Data): RequestSearchFacts {
  const { request } = protocol;
  const { search } = request;
  const vendorEnableSearch = body.enable_search === true;
  let webSearchOptions: RequestSearchFacts['webSearchOptions'] = 'none';
  if (body.web_search_options != null) {
    if (!search.implicit) webSearchOptions = 'unsupported';
    else if (typeof body.web_search_options !== 'object' || Array.isArray(body.web_search_options))
      webSearchOptions = 'invalid';
    else webSearchOptions = 'valid';
  }
  const implicitKind =
    webSearchOptions === 'none' || webSearchOptions === 'valid' ? search.implicit?.(body) : undefined;
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const toolKinds: SearchKind[] = [];
  const perToolLimits: { field: string; value: unknown }[] = [];
  let searchToolCount = 0;
  for (const value of tools) {
    const tool = object(value);
    if (!tool) continue;
    const candidate = request.toolKind(tool);
    if (!candidate || candidate === 'client') continue;
    if (!toolKinds.includes(candidate)) toolKinds.push(candidate);
    searchToolCount++;
    if (search.perToolLimit) perToolLimits.push({ field: search.perToolLimit, value: tool[search.perToolLimit] });
  }
  const requestLimit =
    toolKinds.length > 0 && search.requestLimit
      ? { field: search.requestLimit, value: body[search.requestLimit] }
      : undefined;
  return {
    vendorEnableSearch,
    webSearchOptions,
    implicitKind,
    toolKinds,
    searchToolCount,
    perToolLimits: search.perToolLimit ? perToolLimits : undefined,
    requestLimit,
  };
}

function inspectContinuity(body: Data): RequestContinuity {
  const blockedFields: string[] = [];
  for (const field of blockedContinuityFields) {
    if (body[field] !== undefined && body[field] !== null) blockedFields.push(field);
  }
  const hasPreviousResponseId = body.previous_response_id !== undefined && body.previous_response_id !== null;
  return {
    hasPreviousResponseId,
    previousResponseId: hasPreviousResponseId ? body.previous_response_id : undefined,
    blockedFields,
  };
}

function inspectCapabilities(protocol: ApiProtocol, body: Data): RequestCapabilities {
  const { request } = protocol;
  const allowInputAudio = protocol.request.allowInputAudio === true;
  const outputModalities = request.outputModalities ? request.outputModalities(body) : body.modalities;
  const toolsNotArray = body.tools !== undefined && body.tools !== null && !Array.isArray(body.tools);
  const hasUnsupportedTool =
    Array.isArray(body.tools) &&
    body.tools.some((value) => {
      const tool = object(value);
      return !tool || request.toolKind(tool) === undefined;
    });
  const hasMessageAudio = request.messages(body).some((message) => message.audio != null);

  let mismatchedImageType: RequestCapabilities['mismatchedImageType'];
  let hasUnsupportedContent = false;
  const { imageType, serverSearchBlock } = request;
  for (const block of walkContentBlocks(protocol, body)) {
    const type = request.blockType ? request.blockType(block) : block.type;
    if (!mismatchedImageType && imageBlockTypes.has(String(type)) && type !== imageType) {
      mismatchedImageType = { found: String(type), expected: imageType };
    }
    if (
      (typeof type === 'string' && (forbiddenContentTypes.has(type) || (!allowInputAudio && type === 'input_audio'))) ||
      ((type === 'server_tool_use' || type === 'web_search_tool_result') && !serverSearchBlock?.(block))
    ) {
      hasUnsupportedContent = true;
    }
  }

  return {
    continuity: inspectContinuity(body),
    outputModalities,
    toolsNotArray,
    hasUnsupportedTool,
    hasMessageAudio,
    mismatchedImageType,
    hasUnsupportedContent,
  };
}

function inspectImageMeta(protocol: ApiProtocol, target: RequestTarget, body: Data): RequestImageMeta | undefined {
  if (protocol.outputKind !== 'image') return undefined;
  const source = body.images ?? body.image;
  return {
    action: target.operation === 'edits' ? 'edits' : 'generations',
    count: typeof body.n === 'number' && Number.isInteger(body.n) ? body.n : 1,
    size: typeof body.size === 'string' ? body.size : undefined,
    quality: typeof body.quality === 'string' ? body.quality : undefined,
    sourceImageCount: list(source).length,
  };
}

function operationKindFor(protocol: ApiProtocol, target: RequestTarget): RequestOperationKind {
  if (target.unbilled) return 'auxiliary';
  if (protocol.operationKind) return protocol.operationKind;
  if (protocol.outputKind === 'image') return 'image';
  if (protocol.family === 'decisions' || protocol.family === 'systemone') return 'decision';
  return 'conversation';
}

function inspectFacts(protocol: ApiProtocol, target: RequestTarget, body: Data): RequestFacts {
  const image = inspectImageMeta(protocol, target, body);
  if (image) {
    return {
      outputLimit: inspectOutputLimit(protocol, body),
      search: inspectSearch(protocol, body),
      capabilities: {
        continuity: { hasPreviousResponseId: false, blockedFields: [] },
        outputModalities: undefined,
        toolsNotArray: false,
        hasUnsupportedTool: false,
        hasMessageAudio: false,
        hasUnsupportedContent: false,
      },
      image,
    };
  }
  return {
    outputLimit: inspectOutputLimit(protocol, body),
    search: inspectSearch(protocol, body),
    capabilities: inspectCapabilities(protocol, body),
  };
}

export type ParseGatewayRequestOptions = {
  protocol: ApiProtocol;
  request: Request;
  parsed: Data;
  bytes: Buffer<ArrayBuffer>;
  form?: FormData;
  contentType?: string;
  params?: Readonly<Record<string, string>>;
  transport?: RequestTransport;
  websocket?: WebSocketRequestMeta;
  /** 覆盖协议解析得到的目标（例如 WebSocket 轮次固定为流式）。 */
  targetOverride?: Partial<RequestTarget>;
};

function buildGatewayRequest(options: {
  protocol: ApiProtocol;
  transport: RequestTransport;
  target: RequestTarget;
  parsed: Data;
  bytes: Buffer<ArrayBuffer>;
  request: Request;
  form?: FormData;
  contentType?: string;
  websocket?: WebSocketRequestMeta;
  session?: RequestSession;
}): GatewayRequest {
  const { protocol, transport, target, parsed, bytes, request, form, contentType, websocket } = options;
  const endpoint: Endpoint = protocol.endpoint;
  const family: ProtocolFamily = protocol.family;
  const session = options.session ?? extractRequestSession(protocol, request, parsed);
  const historyLength = protocol.session?.historyLength?.(parsed) ?? 0;
  const reasoningEffort = normalizeReasoningEffort(protocol.reasoningEffort(parsed));
  const operation = operationKindFor(protocol, target);
  const facts = inspectFacts(protocol, target, parsed);
  return {
    endpoint,
    family,
    transport,
    operation,
    target,
    session,
    historyLength,
    reasoningEffort,
    background: parsed.background === true,
    facts,
    raw: {
      request,
      parsed,
      bytes,
      form,
      contentType,
      websocket,
    },
  };
}

/** 从入站 HTTP 或 WebSocket 载荷构造不可变的通用请求概念模型。 */
export function parseGatewayRequest(options: ParseGatewayRequestOptions): GatewayRequest {
  const { protocol, request, bytes, form, contentType, websocket, targetOverride } = options;
  const baseTarget = protocol.target(request, options.parsed, options.params ?? {});
  const target: RequestTarget = targetOverride ? { ...baseTarget, ...targetOverride } : baseTarget;
  // 计费和路由读取统一写法后的请求体，未改写时上游仍收到解压后的原始字节。
  const parsed = protocol.canonicalBody ? protocol.canonicalBody(options.parsed) : options.parsed;
  return buildGatewayRequest({
    protocol,
    transport: options.transport ?? 'http',
    target,
    parsed,
    bytes,
    request,
    form,
    contentType,
    websocket,
  });
}

/** 按渠道配置的上游模型名派生新请求；未配置或与当前一致时原样返回，保持原始字节零拷贝。 */
export async function withRequestModel(
  protocol: ApiProtocol,
  gatewayRequest: GatewayRequest,
  upstreamModel: string | null,
): Promise<GatewayRequest> {
  if (upstreamModel === null || upstreamModel === gatewayRequest.target.model) return gatewayRequest;
  const { target, body } = protocol.withModel(gatewayRequest.target, gatewayRequest.raw.parsed, upstreamModel);
  if (!body) {
    return buildGatewayRequest({
      protocol,
      transport: gatewayRequest.transport,
      target,
      parsed: gatewayRequest.raw.parsed,
      bytes: gatewayRequest.raw.bytes,
      request: gatewayRequest.raw.request,
      form: gatewayRequest.raw.form,
      contentType: gatewayRequest.raw.contentType,
      websocket: gatewayRequest.raw.websocket,
      session: gatewayRequest.session,
    });
  }
  if (gatewayRequest.raw.form) {
    // 每个候选渠道可以映射到不同的上游模型，保留入站请求的原表单供下一次尝试。
    const form = new FormData();
    for (const [name, value] of gatewayRequest.raw.form) form.append(name, name === 'model' ? upstreamModel : value);
    const encoded = new Response(form);
    return buildGatewayRequest({
      protocol,
      transport: gatewayRequest.transport,
      target,
      parsed: body,
      bytes: Buffer.from(await encoded.arrayBuffer()),
      request: gatewayRequest.raw.request,
      form,
      contentType: encoded.headers.get('content-type') ?? undefined,
      websocket: gatewayRequest.raw.websocket,
      session: gatewayRequest.session,
    });
  }
  return buildGatewayRequest({
    protocol,
    transport: gatewayRequest.transport,
    target,
    parsed: body,
    bytes: Buffer.from(JSON.stringify(body)),
    request: gatewayRequest.raw.request,
    contentType: gatewayRequest.raw.contentType,
    websocket: gatewayRequest.raw.websocket,
    session: gatewayRequest.session,
  });
}

/** 按渠道推理强度规则派生新请求；无匹配或未变更时原样返回。 */
export function withRequestReasoningEffort(
  protocol: ApiProtocol,
  gatewayRequest: GatewayRequest,
  rules: readonly RequestReasoningRule[],
): GatewayRequest {
  if (!rules.length) return gatewayRequest;
  const current = gatewayRequest.reasoningEffort;
  const mapped = current === null ? undefined : rules.find((rule) => rule.from === current)?.to;
  if (mapped === undefined || mapped === current) return gatewayRequest;
  const body = protocol.withReasoningEffort(gatewayRequest.raw.parsed, mapped);
  if (!body) return gatewayRequest;
  return buildGatewayRequest({
    protocol,
    transport: gatewayRequest.transport,
    target: gatewayRequest.target,
    parsed: body,
    bytes: Buffer.from(JSON.stringify(body)),
    request: gatewayRequest.raw.request,
    form: gatewayRequest.raw.form,
    contentType: gatewayRequest.raw.contentType,
    websocket: gatewayRequest.raw.websocket,
    session: gatewayRequest.session,
  });
}

/** 渠道适配器改写请求体后，基于改写后的对象同步重算语义事实（如推理强度、搜索与图像信息）。 */
export function withRequestBody(
  protocol: ApiProtocol,
  gatewayRequest: GatewayRequest,
  body: Data,
  bytes?: Buffer<ArrayBuffer>,
): GatewayRequest {
  return buildGatewayRequest({
    protocol,
    transport: gatewayRequest.transport,
    target: gatewayRequest.target,
    parsed: body,
    bytes: bytes ?? gatewayRequest.raw.bytes,
    request: gatewayRequest.raw.request,
    form: gatewayRequest.raw.form,
    contentType: gatewayRequest.raw.contentType,
    websocket: gatewayRequest.raw.websocket,
    session: gatewayRequest.session,
  });
}

/** 构造发往标准 API 上游的请求字节；不需要协议级改写时直接返回原始字节。 */
export function buildUpstreamBody(
  protocol: ApiProtocol,
  gatewayRequest: GatewayRequest,
  context: UpstreamContext,
): Buffer<ArrayBuffer> {
  return protocol.upstream.body
    ? protocol.upstream.body(gatewayRequest.raw.parsed, gatewayRequest.raw.bytes, context)
    : gatewayRequest.raw.bytes;
}

/** 按需提取请求的系统提示与对话文本，供内容审计等消费方使用；不参与转发热路径。 */
export function extractRequestContent(
  protocol: ApiProtocol,
  gatewayRequest: GatewayRequest,
): RequestContent | undefined {
  return protocol.extractContent?.(gatewayRequest.raw.parsed);
}

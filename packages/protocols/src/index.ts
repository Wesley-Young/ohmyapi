import type { Endpoint } from './endpoints.ts';
import { chatProtocol } from './families/chat.ts';
import { decisionsProtocol } from './families/decisions.ts';
import { geminiProtocol } from './families/gemini.ts';
import { imagesProtocol } from './families/images.ts';
import { messagesProtocol } from './families/messages.ts';
import {
  normalizeResponsesWebSocketCreate,
  type ResponsesWebSocketEnvelope,
  responses,
  responsesCompact,
} from './families/responses.ts';
import { systemOneProtocol } from './families/systemone.ts';
import {
  buildUpstreamBody as buildProtocolUpstreamBody,
  extractRequestContent as extractProtocolRequestContent,
  extractRequestSession as extractProtocolRequestSession,
  normalizeReasoningEffort,
  parseGatewayRequest as parseProtocolGatewayRequest,
  withRequestBody as withProtocolRequestBody,
  withRequestModel as withProtocolRequestModel,
  withRequestReasoningEffort as withProtocolRequestReasoningEffort,
} from './request.ts';
import type {
  ApiProtocol,
  Data,
  GatewayRequest,
  OutputKind,
  RequestContent,
  RequestReasoningRule,
  RequestSession,
  UpstreamContext,
} from './types.ts';

export {
  type Endpoint,
  endpoints,
  type FamilyEndpoint,
  familyEndpoints,
  type ProtocolFamily,
} from './endpoints.ts';
export { GatewayError } from './errors.ts';
export { isPathModel as isGeminiPathModel, repairGeminiHistory } from './families/gemini.ts';
export { openAIErrorBody } from './families/openai-shared.ts';
export {
  buildResponsesWebSocketCreate,
  codexRequestHeaders,
  isResponsesTerminalEvent,
  normalizeResponsesWebSocketCreate,
  parseResponsesWebSocketEvent,
  type ResponsesWebSocketCreate,
  type ResponsesWebSocketEnvelope,
  responsesWebSocketBeta,
  responsesWebSocketErrorEvent,
  toWebSocketUrl,
} from './families/responses.ts';
export { modelListBody, modelListPath } from './models.ts';
export type * from './types.ts';
export { valueAt } from './util.ts';

export { normalizeReasoningEffort };

const registry = {
  '/v1/chat/completions': chatProtocol,
  '/v1/responses': responses,
  '/v1/messages': messagesProtocol,
  '/v1/responses/compact': responsesCompact,
  '/v1beta/generateContent': geminiProtocol,
  '/v1/systemone': systemOneProtocol,
  '/v1/decisions': decisionsProtocol,
  '/v1/images': imagesProtocol,
} as const satisfies Record<Endpoint, ApiProtocol>;

/** 端点对应的协议描述。 */
export const protocolFor = (endpoint: Endpoint): ApiProtocol => registry[endpoint];

/** 全部协议，顺序与端点列表一致。 */
export const protocols: readonly ApiProtocol[] = Object.values(registry);

/** 全部主输出形态为图像的端点。 */
export const imageEndpoints: readonly Endpoint[] = protocols
  .filter((protocol) => protocol.outputKind === 'image')
  .map((protocol) => protocol.endpoint);

/** 端点的主输出形态，缺省为文本。 */
export const endpointOutputKind = (endpoint: Endpoint): OutputKind => protocolFor(endpoint).outputKind ?? 'text';

/** 端点是否属于按张计费的图像生成/编辑协议。 */
export const isImageEndpoint = (endpoint: Endpoint): boolean => endpointOutputKind(endpoint) === 'image';

/** 端点是否支持 WebSocket 升级与透传。 */
export const supportsWebSocket = (endpoint: Endpoint): boolean =>
  protocolFor(endpoint).transportCapabilities?.websocket === true;

/** 端点是否支持出站请求体压缩。 */
export const supportsRequestCompression = (endpoint: Endpoint): boolean =>
  protocolFor(endpoint).transportCapabilities?.requestCompression === true;

export type CreateGatewayRequestOptions = {
  endpoint: Endpoint;
  request: Request;
  parsed: Data;
  bytes: Buffer<ArrayBuffer>;
  form?: FormData;
  contentType?: string;
  params?: Readonly<Record<string, string>>;
};

/** 从入站 HTTP 请求构造不可变的通用请求概念模型。 */
export function parseGatewayRequest(options: CreateGatewayRequestOptions): GatewayRequest {
  return parseProtocolGatewayRequest({
    protocol: protocolFor(options.endpoint),
    request: options.request,
    parsed: options.parsed,
    bytes: options.bytes,
    form: options.form,
    contentType: options.contentType,
    params: options.params,
  });
}

/** 从 Responses WebSocket 的 response.create 事件构造不可变的通用请求概念模型。 */
export function parseWebSocketGatewayRequest(
  handshakeRequest: Request,
  envelope: ResponsesWebSocketEnvelope,
): GatewayRequest {
  const create = normalizeResponsesWebSocketCreate(envelope);
  return parseProtocolGatewayRequest({
    protocol: protocolFor('/v1/responses'),
    request: handshakeRequest,
    parsed: create.parsed,
    bytes: create.bytes,
    transport: 'websocket',
    websocket: {
      eventId: create.eventId,
      streamId: create.streamId,
      generate: create.generate,
    },
    targetOverride: { streaming: true },
  });
}

/** 按渠道配置的上游模型名派生新请求；未改写时保持原对象和原始字节不变。 */
export function withRequestModel(
  gatewayRequest: GatewayRequest,
  upstreamModel: string | null,
): Promise<GatewayRequest> {
  return withProtocolRequestModel(protocolFor(gatewayRequest.endpoint), gatewayRequest, upstreamModel);
}

/** 按渠道推理强度规则派生新请求；未匹配或未变化时保持原对象和原始字节不变。 */
export function withRequestReasoningEffort(
  gatewayRequest: GatewayRequest,
  rules: readonly RequestReasoningRule[],
): GatewayRequest {
  return withProtocolRequestReasoningEffort(protocolFor(gatewayRequest.endpoint), gatewayRequest, rules);
}

/** 适配器改写请求体后，基于新请求体同步重算语义事实（如推理强度、搜索和图像元信息）。 */
export function withRequestBody(
  gatewayRequest: GatewayRequest,
  body: Data,
  bytes?: Buffer<ArrayBuffer>,
): GatewayRequest {
  return withProtocolRequestBody(protocolFor(gatewayRequest.endpoint), gatewayRequest, body, bytes);
}

/** 构造发往标准 API 上游的请求字节；不需要协议级改写时直接返回原始字节。 */
export function buildUpstreamBody(gatewayRequest: GatewayRequest, context: UpstreamContext): Buffer<ArrayBuffer> {
  return buildProtocolUpstreamBody(protocolFor(gatewayRequest.endpoint), gatewayRequest, context);
}

/** 按需提取请求的系统提示、对话轮次和图像计数，供审计等消费方使用。 */
export function extractRequestContent(gatewayRequest: GatewayRequest): RequestContent | undefined {
  return extractProtocolRequestContent(protocolFor(gatewayRequest.endpoint), gatewayRequest);
}

/** 从原始请求与请求体提取协议约定的会话标识。 */
export function extractRequestSession(endpoint: Endpoint, request: Request, body: Data): RequestSession | undefined {
  return extractProtocolRequestSession(protocolFor(endpoint), request, body);
}

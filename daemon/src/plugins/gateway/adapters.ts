import {
  buildUpstreamBody,
  GatewayError,
  type GatewayRequest,
  protocolFor,
  responsesWebSocketBeta,
  toWebSocketUrl,
} from '@ohmyapi/protocols';

import type { CredentialVault } from '../../core/vault.ts';
import type { ChannelType, channels } from '../database/schema/catalog.ts';
import type { Endpoint, SubscriptionProvider } from '../database/schema/index.ts';
import type { ForwardResponseOptions } from './response.ts';

export type ForwardResponse = (options: ForwardResponseOptions) => Promise<Response>;
export type ForwardResponseHandler = (options: ForwardResponseOptions, forward: ForwardResponse) => Promise<Response>;

export type PrepareRequestOptions = {
  userId: string;
  channel: typeof channels.$inferSelect;
  gatewayRequest: GatewayRequest;
  /** 会话历史开头产生于其他上游的条数，见 UpstreamContext。 */
  foreignHistory: number;
  vault: CredentialVault;
  signal: AbortSignal;
  /** 聚合渠道选择订阅成员时已占用的账号并发名额，适配器用它代替重新占用；重复释放没有副作用，网关在请求结束时也会释放。 */
  reservation?: () => void;
};

export type PreparedRequest = {
  /** 适配器改写了影响计费的字段（如移除推理强度）时提供改写后的请求模型。 */
  billingRequest?: GatewayRequest;
  /** Fast 计费时采用的 Token 单价倍率。 */
  fastMultiplier?: number;
  /** 按适配器改写后的出站请求判断。 */
  fastRequested?: boolean;
  forwardResponse?: ForwardResponseHandler;
  url: string;
  headers: Headers;
  body: Buffer<ArrayBuffer>;
  release?: () => void;
  /** 上游不采用请求中的输出上限时，按模型输出上限预占。 */
  usesModelOutputLimit?: boolean;
  onResponse?: (response: Response) => Promise<void>;
};

export type PrepareWebSocketTurnOptions = {
  userId: string;
  channel: typeof channels.$inferSelect;
  gatewayRequest: GatewayRequest;
  foreignHistory: number;
  vault: CredentialVault;
  signal: AbortSignal;
  /** 本轮是否需要建立新的上游 WebSocket 握手；首轮为 true，复用长连接时为 false。 */
  handshake: boolean;
  reservation?: () => void;
};

export type PreparedWebSocketTurn = {
  body: Record<string, unknown>;
  /** 适配器改写了影响计费的字段时提供改写后的请求模型。 */
  billingRequest?: GatewayRequest;
  fastMultiplier?: number;
  fastRequested?: boolean;
  release?: () => void;
  usesModelOutputLimit?: boolean;
  /** handshake 为 true 时提供上游 WebSocket 地址和握手头。 */
  url?: string;
  headers?: Headers;
  onHandshakeResponse?: (status: number, headers: Headers) => Promise<void>;
};

/** 订阅渠道由订阅模块实现，网关只依赖这一接口。 */
export interface SubscriptionChannels {
  /** 为绑定订阅账号的渠道提供对应平台的适配器。 */
  adapterFor(channel: typeof channels.$inferSelect): Promise<ChannelAdapter>;
  /** 订阅平台是否支持该端点，用于聚合渠道选择成员。 */
  supportsEndpoint(provider: SubscriptionProvider, endpoint: Endpoint): boolean;
  /** 订阅平台是否支持 OpenAI Responses WebSocket。 */
  supportsResponsesWebSocket(provider: SubscriptionProvider): boolean;
  /** 订阅账号当前正在执行的请求数。 */
  activeRequests(accountId: string): number;
  /** 未达并发上限时同步占用订阅账号的一个名额，返回释放函数；已满或服务停止时返回 undefined。 */
  reserve(accountId: string, maximum: number): (() => void) | undefined;
}

export interface ChannelAdapter {
  prepareRequest(options: PrepareRequestOptions): PreparedRequest | Promise<PreparedRequest>;
  prepareWebSocketTurn?(options: PrepareWebSocketTurnOptions): PreparedWebSocketTurn | Promise<PreparedWebSocketTurn>;
  // 适配器可按需改写上游响应；未提供时由网关使用统一的 forwardResponse 转发。
  forwardResponse?: ForwardResponseHandler;
}

const apiAdapter: ChannelAdapter = {
  prepareRequest({ channel, gatewayRequest, foreignHistory, vault }) {
    if (!channel.baseUrl || !channel.credentialEncrypted)
      throw new GatewayError(503, 'channel_unavailable', 'The API channel connection is not configured');
    const { upstream } = protocolFor(gatewayRequest.endpoint);
    const body = buildUpstreamBody(gatewayRequest, { foreignHistory });
    const credential = vault.decrypt(channel.credentialEncrypted);
    const headers = upstream.headers(gatewayRequest.raw.request, credential);
    headers.set('user-agent', 'ohmyapi');
    headers.set('content-type', gatewayRequest.raw.contentType ?? 'application/json');
    headers.set('accept', gatewayRequest.target.streaming ? 'text/event-stream' : 'application/json');
    return { url: upstream.url(channel.baseUrl, gatewayRequest.target), headers, body };
  },
  prepareWebSocketTurn({ channel, gatewayRequest, vault, handshake }) {
    if (!channel.baseUrl || !channel.credentialEncrypted)
      throw new GatewayError(503, 'channel_unavailable', 'The API channel connection is not configured');
    if (!handshake) return { body: gatewayRequest.raw.parsed };
    const { upstream } = protocolFor(gatewayRequest.endpoint);
    const credential = vault.decrypt(channel.credentialEncrypted);
    const headers = upstream.headers(gatewayRequest.raw.request, credential);
    headers.set('user-agent', 'ohmyapi');
    if (!headers.get('openai-beta')) headers.set('openai-beta', responsesWebSocketBeta);
    return {
      url: toWebSocketUrl(upstream.url(channel.baseUrl, gatewayRequest.target)),
      headers,
      body: gatewayRequest.raw.parsed,
    };
  },
};

const adapters: Record<ChannelType, ChannelAdapter | undefined> = {
  api: apiAdapter,
  subscription: undefined,
  aggregate: undefined,
};

export async function channelAdapter(
  channel: typeof channels.$inferSelect,
  subscriptions: SubscriptionChannels,
): Promise<ChannelAdapter> {
  const type = channel.type;
  if (type === 'subscription') return subscriptions.adapterFor(channel);
  const adapter = adapters[type];
  if (!adapter) throw new GatewayError(503, 'channel_type_unsupported', 'This channel type is not available yet');
  return adapter;
}

import { type FamilyEndpoint, familyEndpoints } from '@ohmyapi/protocols';

import { channelEndpointFor, type Endpoint, type SubscriptionProvider } from '../database/schema/index.ts';

export type SubscriptionAuthKind = 'oauth' | 'api_key';

export interface SubscriptionProviderCapabilities {
  readonly endpoints: readonly FamilyEndpoint[];
  /** 是否同时支持所属协议族下的子端点（如 /v1/responses/compact）。 */
  readonly supportsSubEndpoints: boolean;
  readonly authKind: SubscriptionAuthKind;
  readonly supportsResponsesWebSocket: boolean;
  readonly supportsResponsesCompression: boolean;
  readonly supportsModelFetch: boolean;
  readonly supportsTokenRefresh: boolean;
  readonly supportsManualCycleReset: boolean;
  readonly supportsResetCredits: boolean;
  readonly unsupportedEndpointMessage: string;
}

/** 各订阅平台的能力声明，作为后端校验与前端展示的单一事实来源。 */
export const subscriptionProviderCapabilities = {
  openai: {
    endpoints: [familyEndpoints.responses],
    supportsSubEndpoints: true,
    authKind: 'oauth',
    supportsResponsesWebSocket: true,
    supportsResponsesCompression: true,
    supportsModelFetch: true,
    supportsTokenRefresh: true,
    supportsManualCycleReset: false,
    supportsResetCredits: true,
    unsupportedEndpointMessage: 'OpenAI 订阅渠道仅支持 Responses 协议',
  },
  claude: {
    endpoints: [familyEndpoints.messages],
    supportsSubEndpoints: true,
    authKind: 'oauth',
    supportsResponsesWebSocket: false,
    supportsResponsesCompression: false,
    supportsModelFetch: true,
    supportsTokenRefresh: true,
    supportsManualCycleReset: true,
    supportsResetCredits: false,
    unsupportedEndpointMessage: 'Claude 订阅渠道仅支持 Messages',
  },
  antigravity: {
    endpoints: [familyEndpoints.gemini],
    supportsSubEndpoints: true,
    authKind: 'oauth',
    supportsResponsesWebSocket: false,
    supportsResponsesCompression: false,
    supportsModelFetch: true,
    supportsTokenRefresh: true,
    supportsManualCycleReset: false,
    supportsResetCredits: false,
    unsupportedEndpointMessage: 'Antigravity 订阅渠道仅支持 Gemini 端点',
  },
  zhipu: {
    endpoints: [familyEndpoints.responses, familyEndpoints.chat, familyEndpoints.messages],
    supportsSubEndpoints: false,
    authKind: 'api_key',
    supportsResponsesWebSocket: false,
    supportsResponsesCompression: false,
    supportsModelFetch: false,
    supportsTokenRefresh: false,
    supportsManualCycleReset: false,
    supportsResetCredits: false,
    unsupportedEndpointMessage: '智谱订阅渠道支持 Responses、Chat Completions 和 Messages',
  },
} as const satisfies Record<SubscriptionProvider, SubscriptionProviderCapabilities>;

/** 各订阅平台支持的协议主端点。 */
export const providerEndpoints: Record<SubscriptionProvider, FamilyEndpoint[]> = {
  openai: [...subscriptionProviderCapabilities.openai.endpoints],
  claude: [...subscriptionProviderCapabilities.claude.endpoints],
  antigravity: [...subscriptionProviderCapabilities.antigravity.endpoints],
  zhipu: [...subscriptionProviderCapabilities.zhipu.endpoints],
};

export function providerCapabilities(provider: SubscriptionProvider): SubscriptionProviderCapabilities {
  return subscriptionProviderCapabilities[provider];
}

export function providerSupports(provider: SubscriptionProvider, endpoint: Endpoint) {
  const caps: SubscriptionProviderCapabilities = subscriptionProviderCapabilities[provider];
  const family = channelEndpointFor(endpoint);
  return (caps.supportsSubEndpoints || endpoint === family) && caps.endpoints.includes(family);
}

export function providerSupportsResponsesWebSocket(provider: SubscriptionProvider) {
  return subscriptionProviderCapabilities[provider].supportsResponsesWebSocket;
}

export function providerSupportsResponsesCompression(provider: SubscriptionProvider) {
  return subscriptionProviderCapabilities[provider].supportsResponsesCompression;
}

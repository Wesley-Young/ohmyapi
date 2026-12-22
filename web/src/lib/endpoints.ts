import type { RouterOutputs } from '@ohmyapi/daemon/trpc';

/** 网关支持的端点，与后端定义保持一致。 */
export type Endpoint = RouterOutputs['admin']['catalog']['list']['channels'][number]['endpoints'][number];

export type EndpointVendor = 'openai' | 'anthropic' | 'google' | 'typesafe';

/** 端点所属协议家族，用于在模型广场按厂商聚合显示。 */
export const endpointVendors = {
  '/v1/chat/completions': 'openai',
  '/v1/responses': 'openai',
  '/v1/messages': 'anthropic',
  '/v1beta/generateContent': 'google',
  '/v1/systemone': 'typesafe',
  '/v1/decisions': 'openai',
  '/v1/images': 'openai',
} satisfies Record<Endpoint, EndpointVendor>;

/** 去除厂商前缀后的协议短名，与图标或厂商标题搭配使用。 */
export const endpointProtocolShortNames = {
  '/v1/chat/completions': 'Chat Completions',
  '/v1/responses': 'Responses',
  '/v1/messages': 'Messages',
  '/v1beta/generateContent': 'Generative AI',
  '/v1/systemone': 'System One',
  '/v1/decisions': 'Decisions',
  '/v1/images': 'Images',
} satisfies Record<Endpoint, string>;

/** 端点对应的协议名称，用于在界面上选择协议。 */
export const endpointProtocolNames = {
  '/v1/chat/completions': 'OpenAI Chat Completions',
  '/v1/responses': 'OpenAI Responses',
  '/v1/messages': 'Anthropic Messages',
  '/v1beta/generateContent': 'Google Generative AI',
  '/v1/systemone': 'Typesafe System One',
  '/v1/decisions': 'OpenAI Decisions',
  '/v1/images': 'OpenAI Images',
} satisfies Record<Endpoint, string>;

/** 端点的主输出形态，用于区分按 Token 计费与按张计费的界面展示。 */
export const endpointOutputKinds = {
  '/v1/chat/completions': 'text',
  '/v1/responses': 'text',
  '/v1/messages': 'text',
  '/v1beta/generateContent': 'text',
  '/v1/systemone': 'text',
  '/v1/decisions': 'text',
  '/v1/images': 'image',
} satisfies Record<Endpoint, 'text' | 'image'>;

export const isImageEndpoint = (endpoint: string): boolean => endpointOutputKinds[endpoint as Endpoint] === 'image';

export const imageEndpointsOf = (list: readonly Endpoint[]): Endpoint[] => list.filter(isImageEndpoint);

export const endpoints = Object.keys(endpointProtocolNames) as Endpoint[];

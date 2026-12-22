import { buildUpstreamBody, type Endpoint, GatewayError, protocolFor } from '@ohmyapi/protocols';

import type { SubscriptionChannelAdapter } from '../driver.ts';

const urls: Partial<Record<Endpoint, string>> = {
  '/v1/responses': 'https://open.bigmodel.cn/api/v1/responses',
  '/v1/chat/completions': 'https://open.bigmodel.cn/api/coding/paas/v4/chat/completions',
  '/v1/messages': 'https://open.bigmodel.cn/api/anthropic/v1/messages',
};

export interface ZhipuAccount {
  encrypted: string;
  apiKey: string;
  maximum: number;
  cooldownUntil: Date | null;
  errorCode: string | null;
}

export interface ZhipuAdapterDeps {
  loadAccount(id: string): Promise<ZhipuAccount>;
  acquireConcurrency(id: string, maximum: number): () => void;
  reportStatus(id: string, encrypted: string, status: number, headers: Headers): Promise<void>;
}

export function zhipuAdapter(deps: ZhipuAdapterDeps): SubscriptionChannelAdapter {
  return {
    async prepareRequest({ channel, gatewayRequest, foreignHistory, signal, reservation }) {
      const { endpoint, target } = gatewayRequest;
      const url = urls[endpoint];
      if (!url) throw new GatewayError(400, 'subscription_endpoint_unsupported', 'Unsupported Zhipu endpoint');
      const id = channel.subscriptionAccountId;
      if (!id) throw new GatewayError(503, 'subscription_unavailable', 'Bind a subscription account first');
      const account = await deps.loadAccount(id);
      if (account.errorCode) throw new GatewayError(503, 'subscription_unavailable', 'Replace the Zhipu API key');
      if (account.cooldownUntil && account.cooldownUntil.getTime() > Date.now())
        throw new GatewayError(429, 'subscription_rate_limited', 'The subscription account is cooling down');
      if (signal.aborted) throw new GatewayError(400, 'request_cancelled', 'Request cancelled before forwarding');
      const { upstream } = protocolFor(endpoint);
      const body = buildUpstreamBody(gatewayRequest, { foreignHistory });
      const headers = upstream.headers(gatewayRequest.raw.request, account.apiKey);
      headers.delete('x-api-key');
      headers.set('authorization', `Bearer ${account.apiKey}`);
      headers.set('content-type', 'application/json');
      headers.set('accept', target.streaming ? 'text/event-stream' : 'application/json');
      return {
        url,
        headers,
        body,
        release: reservation ?? deps.acquireConcurrency(id, account.maximum),
        onResponse: (response) => deps.reportStatus(id, account.encrypted, response.status, response.headers),
      };
    },
  };
}

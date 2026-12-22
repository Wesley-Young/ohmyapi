import { codexRequestHeaders, GatewayError, responsesWebSocketBeta, toWebSocketUrl } from '@ohmyapi/protocols';

import type { SubscriptionChannelAdapter } from '../driver.ts';
import { accountHeaders, codexBaseUrl } from './client.ts';
import type { OpenAICredentials } from './credentials.ts';
import { prepareBody } from './request.ts';
import { forwardOpenAIResponse } from './response.ts';
import { prepareSession } from './session.ts';

export interface OpenAIAdapterDeps {
  acquire(
    id: string,
    signal: AbortSignal,
    reservation?: () => void,
  ): Promise<{ credentials: OpenAICredentials; release: () => void }>;
  acquireSlot(id: string, reservation?: () => void): Promise<{ release: () => void }>;
  reportStatus(id: string, status: number, headers: Headers, accessToken: string): Promise<void>;
}

export function openAIAdapter(deps: OpenAIAdapterDeps): SubscriptionChannelAdapter {
  return {
    async prepareRequest({ channel, gatewayRequest, signal, reservation }) {
      const { endpoint } = gatewayRequest;
      const { parsed, request } = gatewayRequest.raw;
      const body = prepareBody(parsed, endpoint);
      if (!channel.subscriptionAccountId)
        throw new GatewayError(503, 'subscription_unavailable', 'Bind a subscription account first');
      const sessionHeaders = codexRequestHeaders(request);
      prepareSession(sessionHeaders, body, gatewayRequest, channel.id);
      const id = channel.subscriptionAccountId;
      const lease = await deps.acquire(id, signal, reservation);
      if (signal.aborted) {
        lease.release();
        throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
      }
      const headers = accountHeaders(
        lease.credentials,
        endpoint === '/v1/responses/compact' ? 'application/json' : 'text/event-stream',
      );
      for (const [name, value] of sessionHeaders) headers.set(name, value);
      return {
        url: `${codexBaseUrl}${endpoint === '/v1/responses/compact' ? '/responses/compact' : '/responses'}`,
        headers,
        body: Buffer.from(JSON.stringify(body)),
        release: lease.release,
        // Codex 不接受请求中的输出上限，按模型上限预占。
        usesModelOutputLimit: true,
        fastMultiplier: 2,
        fastRequested: body.service_tier === 'priority',
        onResponse: (response) =>
          deps.reportStatus(id, response.status, response.headers, lease.credentials.accessToken),
      };
    },
    async prepareWebSocketTurn({ channel, gatewayRequest, signal, handshake, reservation }) {
      const { endpoint } = gatewayRequest;
      const { parsed, request } = gatewayRequest.raw;
      const body = prepareBody(parsed, endpoint, { websocket: true });
      if (!channel.subscriptionAccountId)
        throw new GatewayError(503, 'subscription_unavailable', 'Bind a subscription account first');
      const sessionHeaders = codexRequestHeaders(request);
      prepareSession(sessionHeaders, body, gatewayRequest, channel.id);
      const id = channel.subscriptionAccountId;
      if (!handshake) {
        const slot = await deps.acquireSlot(id, reservation);
        if (signal.aborted) {
          slot.release();
          throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
        }
        return {
          body,
          release: slot.release,
          usesModelOutputLimit: true,
          fastMultiplier: 2,
          fastRequested: body.service_tier === 'priority',
        };
      }
      const lease = await deps.acquire(id, signal, reservation);
      if (signal.aborted) {
        lease.release();
        throw new GatewayError(400, 'request_cancelled', 'Request was cancelled before forwarding');
      }
      const headers = accountHeaders(lease.credentials, 'text/event-stream');
      headers.delete('content-type');
      headers.delete('accept');
      for (const [name, value] of sessionHeaders) headers.set(name, value);
      if (!headers.get('openai-beta')) headers.set('openai-beta', responsesWebSocketBeta);
      return {
        url: toWebSocketUrl(`${codexBaseUrl}/responses`),
        headers,
        body,
        release: lease.release,
        usesModelOutputLimit: true,
        fastMultiplier: 2,
        fastRequested: body.service_tier === 'priority',
        onHandshakeResponse: (status, responseHeaders) =>
          deps.reportStatus(id, status, responseHeaders, lease.credentials.accessToken),
      };
    },
    forwardResponse: forwardOpenAIResponse,
  };
}

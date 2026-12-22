import { codexRequestHeaders, GatewayError, responsesWebSocketBeta, toWebSocketUrl } from '@ohmyapi/protocols';

import type { ChannelAdapter } from '../../gateway/adapters.ts';
import type { SubscriptionRuntime } from '../runtime.ts';
import { accountHeaders, codexBaseUrl } from './client.ts';
import { prepareBody } from './request.ts';
import { forwardOpenAIResponse } from './response.ts';
import { prepareSession } from './session.ts';

export function openAIAdapter(service: SubscriptionRuntime): ChannelAdapter {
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
      const lease = await service.acquire(id, signal, reservation);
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
          service.reportStatus(id, response.status, response.headers, lease.credentials.accessToken),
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
        const slot = await service.acquireOpenAISlot(id, reservation);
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
      const lease = await service.acquire(id, signal, reservation);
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
          service.reportStatus(id, status, responseHeaders, lease.credentials.accessToken),
      };
    },
    forwardResponse: forwardOpenAIResponse,
  };
}

import { GatewayError, withRequestBody } from '@ohmyapi/protocols';

import type { SubscriptionChannelAdapter } from '../driver.ts';
import { claudeBaseUrl } from './client.ts';
import type { ClaudeCredentials } from './credentials.ts';
import { prepareClaudeRequest, validateClaudeRequest } from './request.ts';
import { forwardClaudeResponse } from './response.ts';
import type { ClaudeSessions } from './session.ts';

export interface ClaudeAdapterDeps {
  readonly sessions: ClaudeSessions;
  acquire(
    id: string,
    signal: AbortSignal,
    model: string,
    proxyUrl: string | null,
    reservation?: () => void,
  ): Promise<{ credentials: ClaudeCredentials; release: () => void }>;
  reportStatus(id: string, model: string, response: Response, accessToken: string): Promise<void>;
}

export function claudeAdapter(deps: ClaudeAdapterDeps): SubscriptionChannelAdapter {
  return {
    async prepareRequest({ channel, gatewayRequest, signal, vault, userId, reservation }) {
      const { endpoint } = gatewayRequest;
      const { parsed, request } = gatewayRequest.raw;
      if (endpoint !== '/v1/messages')
        throw new GatewayError(400, 'subscription_endpoint_unsupported', 'Claude subscriptions support Messages only');
      validateClaudeRequest(parsed);
      const id = channel.subscriptionAccountId;
      if (!id) throw new GatewayError(503, 'subscription_unavailable', 'Bind a Claude subscription account first');
      const proxy = channel.proxyUrlEncrypted ? vault.decrypt(channel.proxyUrlEncrypted) : null;
      const lease = await deps.acquire(id, signal, String(parsed.model), proxy, reservation);
      try {
        const session = deps.sessions.begin(id, userId, channel.id, request, parsed);
        const prepared = await prepareClaudeRequest(parsed, request, lease.credentials, session, `${id}:${userId}`);
        if (signal.aborted) throw new GatewayError(400, 'request_cancelled', 'Request cancelled before forwarding');
        return {
          url: `${claudeBaseUrl}/v1/messages?beta=true`,
          headers: prepared.headers,
          body: prepared.body,
          billingRequest: withRequestBody(gatewayRequest, prepared.billingBody),
          release: lease.release,
          onResponse: (response: Response) =>
            deps.reportStatus(id, String(parsed.model), response, lease.credentials.accessToken),
          forwardResponse: (options, forward) => forwardClaudeResponse(options, forward, prepared.reverse, session),
        };
      } catch (error) {
        lease.release();
        throw error;
      }
    },
  };
}

import { GatewayError, repairGeminiHistory } from '@ohmyapi/protocols';

import type { SubscriptionChannelAdapter } from '../driver.ts';
import { antigravityBaseUrl, antigravityUserAgent } from './client.ts';
import type { AntigravityCredentials } from './credentials.ts';
import { thinkingLevel, upstreamModel } from './models.ts';
import { antigravityCountTokensRequest, antigravityRequest } from './request.ts';
import { forwardAntigravityResponse } from './response.ts';

export interface AntigravityAdapterDeps {
  acquire(
    id: string,
    signal: AbortSignal,
    model: string,
    proxyUrl: string | null,
    reservation?: () => void,
  ): Promise<{ credentials: AntigravityCredentials; release: () => void }>;
  catalog(
    id: string,
    credentials: AntigravityCredentials,
    proxyUrl: string | null,
  ): Promise<ReadonlySet<string> | undefined>;
  reportStatus(
    id: string,
    model: string,
    status: number,
    retryAfterMs: number | undefined,
    accessToken: string,
  ): Promise<void>;
}

export function antigravityAdapter(deps: AntigravityAdapterDeps): SubscriptionChannelAdapter {
  return {
    async prepareRequest({ channel, gatewayRequest, foreignHistory, signal, vault, reservation }) {
      const { endpoint, target } = gatewayRequest;
      const { parsed, request } = gatewayRequest.raw;
      if (endpoint !== '/v1beta/generateContent')
        throw new GatewayError(
          400,
          'subscription_endpoint_unsupported',
          'Antigravity subscriptions support Gemini generateContent only',
        );
      const id = channel.subscriptionAccountId;
      if (!id) throw new GatewayError(503, 'subscription_unavailable', 'Bind an Antigravity account first');
      const counting = target.operation === 'countTokens';
      // 先构造请求，格式错误时不占用账号并发。
      const body = counting ? undefined : (repairGeminiHistory(parsed, foreignHistory) ?? parsed);
      const proxy = channel.proxyUrlEncrypted ? vault.decrypt(channel.proxyUrlEncrypted) : null;
      const lease = await deps.acquire(id, signal, target.model, proxy, reservation);
      try {
        const { credentials } = lease;
        const projectId = credentials.projectId as string;
        // 规范模型名在上游可能只有思考档位变体，按请求的 thinkingConfig 选择；网关和计费仍使用规范名称。
        const catalog = await deps.catalog(id, credentials, proxy);
        const model = upstreamModel(target.model, catalog, thinkingLevel(body ?? parsed));
        const payload = body
          ? antigravityRequest(model, body, projectId)
          : antigravityCountTokensRequest(model, parsed);
        if (signal.aborted) throw new GatewayError(400, 'request_cancelled', 'Request cancelled before forwarding');
        const headers = new Headers({
          authorization: `Bearer ${credentials.accessToken}`,
          'content-type': 'application/json',
          accept: counting ? 'application/json' : 'text/event-stream',
          'user-agent': antigravityUserAgent,
        });
        // 对齐 CPA helps/antigravity_headers.go：仅透传允许的原生请求头。
        for (const name of ['x-goog-request-reason', 'x-vertex-ai-llm-shared-request-type']) {
          const value = request.headers.get(name)?.trim();
          if (value && !/[\r\n]/.test(value)) headers.set(name, value);
        }
        return {
          // 上游统一使用流式接口，非流式请求由网关合并。
          url: counting
            ? `${antigravityBaseUrl}/v1internal:countTokens`
            : `${antigravityBaseUrl}/v1internal:streamGenerateContent?alt=sse`,
          headers,
          body: Buffer.from(JSON.stringify(payload)),
          release: lease.release,
          forwardResponse: (options, forward) =>
            forwardAntigravityResponse(options, forward, {
              projectId,
              report: (status, retryAfterMs) =>
                deps.reportStatus(id, target.model, status, retryAfterMs, credentials.accessToken),
            }),
        };
      } catch (error) {
        lease.release();
        throw error;
      }
    },
  };
}

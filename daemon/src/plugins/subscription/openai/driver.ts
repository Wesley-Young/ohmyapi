import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { AppError } from '../../../core/errors.ts';
import { subscriptionAccounts } from '../../database/schema/index.ts';
import { acquireAccountCredentials, acquireAccountSlot, reportCredentialStatus } from '../account-store.ts';
import type { PreparedAccountCredentials, SubscriptionDriver, SubscriptionDriverContext } from '../driver.ts';
import { readJson } from '../http.ts';
import { subscriptionProviderCapabilities } from '../providers.ts';
import { openAIAdapter } from './adapter.ts';
import { accountHeaders, codexBaseUrl, codexClientVersion } from './client.ts';
import { credentialsSchema, type OpenAICredentials, parseCredentials } from './credentials.ts';
import { OpenAIOAuth } from './oauth.ts';
import { createOpenAIQuota } from './quota.ts';
import { OpenAIResetCredits } from './reset-credits.ts';
import { OpenAITokens } from './tokens.ts';

function toPrepared(credentials: OpenAICredentials): PreparedAccountCredentials {
  return {
    accountId: credentials.accountId,
    userId: credentials.userId,
    expiresAt: new Date(credentials.expiresAt),
    payload: credentials,
    verifyIdentity: true,
  };
}

export function createOpenAIDriver(ctx: SubscriptionDriverContext): SubscriptionDriver {
  const tokens = new OpenAITokens(ctx.db, ctx.vault, ctx.outbound);
  const oauth = new OpenAIOAuth();
  const quota = createOpenAIQuota(tokens);
  const resetCredits = new OpenAIResetCredits();

  const extractEmail = (raw: unknown): string | null => {
    try {
      // 已保存的旧凭据可从 access_token 读取邮箱，后续刷新会写入 email。
      return parseCredentials(raw).email ?? null;
    } catch {
      return null;
    }
  };

  const reportStatus = async (id: string, status: number, headers: Headers, accessToken: string) => {
    if (status !== 401 && status !== 429) return;
    const [current] = await ctx.db.select().from(subscriptionAccounts).where(eq(subscriptionAccounts.id, id));
    if (
      !current ||
      credentialsSchema.parse(JSON.parse(ctx.vault.decrypt(current.credentialEncrypted))).accessToken !== accessToken
    )
      return;
    await reportCredentialStatus(
      ctx.db,
      id,
      current.credentialEncrypted,
      status,
      headers,
      'subscription_reauthorization_required',
    );
  };

  const adapter = openAIAdapter({
    acquire: (id, signal, reservation) =>
      acquireAccountCredentials(
        ctx,
        {
          id,
          provider: 'openai',
          unavailableMessage: 'The subscription account is unavailable',
          rateLimitedMessage: 'The subscription account is cooling down',
          cancelledMessage: 'Request was cancelled before forwarding',
          signal,
          reservation,
        },
        () => tokens.get(id),
      ),
    acquireSlot: async (id, reservation) => {
      const { release } = await acquireAccountSlot(ctx, {
        id,
        provider: 'openai',
        unavailableMessage: 'The subscription account is unavailable',
        rateLimitedMessage: 'The subscription account is cooling down',
        reservation,
      });
      return { release };
    },
    reportStatus,
  });

  return {
    provider: 'openai',
    capabilities: subscriptionProviderCapabilities.openai,
    adapter,
    missingCredentialsMessage: '请导入凭据或完成授权',
    extractEmail,
    startOAuth: (actorId) => oauth.start(actorId),
    consumeOAuth: (actorId, callbackUrl) => oauth.consume(actorId, callbackUrl),
    async prepareCredentials(actorId, input, proxyUrl) {
      if (input.callbackUrl) {
        try {
          return toPrepared(await oauth.complete(actorId, input.callbackUrl, ctx.outbound.forProxy(proxyUrl)));
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw new AppError('bad_request', '授权失败，请重新授权并粘贴完整回调地址');
        }
      }
      if (!input.credentials) return undefined;
      try {
        return toPrepared(parseCredentials(JSON.parse(input.credentials)));
      } catch {
        throw new AppError('bad_request', '凭据格式无效，需要 access_token、账号 ID 和有效期；支持 Codex auth.json');
      }
    },
    mergeCredentials(existingRaw, next) {
      const saved = credentialsSchema.parse(existingRaw);
      const nextCreds = credentialsSchema.parse(next.payload);
      const merged: OpenAICredentials = {
        ...nextCreds,
        refreshToken: nextCreds.refreshToken ?? saved.refreshToken,
        email: nextCreds.email ?? saved.email ?? extractEmail(existingRaw) ?? undefined,
      };
      return { ...next, payload: merged };
    },
    async refreshToken(accountId, force) {
      await tokens.get(accountId, force);
    },
    getQuota: (accountId, force) => quota.get(accountId, force),
    async fetchModels({ accountId, prepared, proxyUrl }) {
      const credentials = prepared
        ? credentialsSchema.parse(prepared.payload)
        : accountId
          ? await tokens.get(accountId, false, proxyUrl)
          : undefined;
      if (!credentials) throw new Error('缺少订阅凭据');
      const request = ctx.outbound.forProxy(proxyUrl);
      const response = await request(`${codexBaseUrl}/models?client_version=${codexClientVersion}`, {
        headers: accountHeaders(credentials, 'application/json'),
        signal: AbortSignal.timeout(20_000),
        redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('获取模型失败');
      }
      const parsed = z
        .object({ models: z.array(z.object({ slug: z.string() })).max(1000) })
        .parse(await readJson(response));
      return {
        names: [
          ...new Set(
            parsed.models.map((m) => m.slug).filter((name) => /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$/.test(name)),
          ),
        ].sort(),
        ignored: 0,
      };
    },
    resetCredits: {
      list: (accountId) => resetCredits.list(tokens, accountId),
      consume: (accountId, creditId, redeemRequestId) =>
        resetCredits.consume(tokens, accountId, creditId, redeemRequestId),
    },
    maintain: () => oauth.prune(),
    invalidateAccount: (accountId) => quota.invalidate(accountId),
    async dispose() {
      oauth.dispose();
      quota.dispose();
      await tokens.dispose();
    },
  };
}

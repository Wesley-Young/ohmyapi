import { and, eq, sql } from 'drizzle-orm';

import { AppError } from '../../../core/errors.ts';
import { subscriptionAccounts } from '../../database/schema/index.ts';
import { acquireAccountCredentials } from '../account-store.ts';
import type { PreparedAccountCredentials, SubscriptionDriver, SubscriptionDriverContext } from '../driver.ts';
import { subscriptionProviderCapabilities } from '../providers.ts';
import { claudeAdapter } from './adapter.ts';
import { fetchClaudeModels } from './catalog.ts';
import { importClaudeCredentials } from './client.ts';
import { type ClaudeCredentials, claudeCredentialsSchema } from './credentials.ts';
import { ClaudeOAuth } from './oauth.ts';
import { createClaudeQuota } from './quota.ts';
import { claudeRateLimit } from './ratelimit.ts';
import { ClaudeSessions } from './session.ts';
import { ClaudeTokens } from './tokens.ts';

function toPrepared(credentials: ClaudeCredentials): PreparedAccountCredentials {
  return {
    accountId: credentials.accountId,
    userId: credentials.userId,
    expiresAt: new Date(credentials.expiresAt),
    payload: credentials,
    verifyIdentity: true,
  };
}

export function createClaudeDriver(ctx: SubscriptionDriverContext): SubscriptionDriver {
  const tokens = new ClaudeTokens(ctx.db, ctx.vault, ctx.outbound);
  const oauth = new ClaudeOAuth();
  const quota = createClaudeQuota(tokens);
  const sessions = new ClaudeSessions();

  const extractEmail = (raw: unknown): string | null => {
    try {
      return claudeCredentialsSchema.parse(raw).email ?? null;
    } catch {
      return null;
    }
  };

  const reportStatus = async (id: string, model: string, response: Response, accessToken: string) => {
    let errorBody = '';
    if (response.status === 429) {
      const reader = response.clone().body?.getReader();
      if (reader) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (size < 16_384) {
            const { value, done } = await reader.read();
            if (done) break;
            const part = value.subarray(0, 16_384 - size);
            chunks.push(part);
            size += part.byteLength;
          }
          errorBody = Buffer.concat(chunks).toString('utf8');
        } finally {
          // tee 的另一个分支由响应转发消费，不能等待此分支取消完成。
          void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      }
    }
    const limit = claudeRateLimit(response.headers, response.status, errorBody);
    if (response.status !== 401 && !limit) return;
    const [row] = await ctx.db.select().from(subscriptionAccounts).where(eq(subscriptionAccounts.id, id));
    if (
      row?.provider !== 'claude' ||
      claudeCredentialsSchema.parse(JSON.parse(ctx.vault.decrypt(row.credentialEncrypted))).accessToken !== accessToken
    )
      return;
    const values =
      response.status === 401
        ? { errorCode: 'subscription_reauthorization_required' }
        : limit?.modelOnly
          ? {
              modelCooldowns: sql`jsonb_set(${subscriptionAccounts.modelCooldowns}, ARRAY[${model}]::text[], to_jsonb(greatest(${subscriptionAccounts.modelCooldowns}->>${model}, ${limit.until.toISOString()}::text)))`,
            }
          : {
              cooldownUntil: sql`greatest(${subscriptionAccounts.cooldownUntil}, ${limit?.until.toISOString()}::timestamptz)`,
            };
    await ctx.db
      .update(subscriptionAccounts)
      .set(values)
      .where(
        and(eq(subscriptionAccounts.id, id), eq(subscriptionAccounts.credentialEncrypted, row.credentialEncrypted)),
      );
  };

  const adapter = claudeAdapter({
    sessions,
    acquire: (id, signal, model, proxyUrl, reservation) =>
      acquireAccountCredentials(
        ctx,
        {
          id,
          provider: 'claude',
          model,
          unavailableMessage: 'The Claude account is unavailable',
          rateLimitedMessage: 'The Claude account or model is cooling down',
          signal,
          reservation,
        },
        () => tokens.get(id, false, proxyUrl),
      ),
    reportStatus,
  });

  return {
    provider: 'claude',
    capabilities: subscriptionProviderCapabilities.claude,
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
        return toPrepared(
          await importClaudeCredentials(JSON.parse(input.credentials), ctx.outbound.forProxy(proxyUrl)),
        );
      } catch {
        throw new AppError(
          'bad_request',
          'Claude 凭据无效；需要 OAuth 令牌、有效期及 account_uuid，缺少账号信息时将通过代理查询',
        );
      }
    },
    mergeCredentials(existingRaw, next) {
      const saved = claudeCredentialsSchema.parse(existingRaw);
      const nextCreds = claudeCredentialsSchema.parse(next.payload);
      const merged: ClaudeCredentials = {
        ...nextCreds,
        deviceId: saved.deviceId,
        refreshToken: nextCreds.refreshToken ?? saved.refreshToken,
        email: nextCreds.email ?? saved.email ?? undefined,
      };
      return { ...next, payload: merged };
    },
    async refreshToken(accountId, force) {
      await tokens.get(accountId, force);
    },
    getQuota: (accountId, force) => quota.get(accountId, force),
    async fetchModels({ accountId, prepared, proxyUrl }) {
      const credentials = prepared
        ? claudeCredentialsSchema.parse(prepared.payload)
        : accountId
          ? await tokens.get(accountId, false, proxyUrl)
          : undefined;
      if (!credentials) throw new Error('缺少订阅凭据');
      return fetchClaudeModels(credentials, ctx.outbound.forProxy(proxyUrl));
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

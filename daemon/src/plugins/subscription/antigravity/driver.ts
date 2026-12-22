import { GatewayError } from '@ohmyapi/protocols';
import { and, eq, sql } from 'drizzle-orm';

import { AppError } from '../../../core/errors.ts';
import { subscriptionAccounts } from '../../database/schema/index.ts';
import { acquireAccountCredentials } from '../account-store.ts';
import type { PreparedAccountCredentials, SubscriptionDriver, SubscriptionDriverContext } from '../driver.ts';
import { subscriptionProviderCapabilities } from '../providers.ts';
import { antigravityAdapter } from './adapter.ts';
import { fetchAntigravityModels } from './client.ts';
import {
  type AntigravityCredentials,
  antigravityCredentialsSchema,
  importAntigravityCredentials,
} from './credentials.ts';
import { AntigravityModelCatalog } from './models.ts';
import { AntigravityOAuth } from './oauth.ts';
import { antigravityModelNames, createAntigravityQuota } from './quota.ts';
import { AntigravityTokens } from './tokens.ts';

function toPrepared(credentials: AntigravityCredentials): PreparedAccountCredentials {
  return {
    accountId: credentials.accountId,
    userId: credentials.userId,
    expiresAt: new Date(credentials.expiresAt),
    payload: credentials,
    verifyIdentity: true,
  };
}

export function createAntigravityDriver(ctx: SubscriptionDriverContext): SubscriptionDriver {
  const tokens = new AntigravityTokens(ctx.db, ctx.vault, ctx.outbound);
  const oauth = new AntigravityOAuth();
  const quota = createAntigravityQuota(tokens);
  const models = new AntigravityModelCatalog();

  const extractEmail = (raw: unknown): string | null => {
    try {
      return antigravityCredentialsSchema.parse(raw).email ?? null;
    } catch {
      return null;
    }
  };

  /**
   * 401 表示访问令牌已失效，下次使用前刷新；刷新被拒绝时才要求重新授权。
   * 429 表示该模型的额度耗尽，按上游提示冷却该模型。只处理仍在使用同一访问令牌的凭据。
   */
  const reportStatus = async (
    id: string,
    model: string,
    status: number,
    retryAfterMs: number | undefined,
    accessToken: string,
  ) => {
    if (status !== 401 && status !== 429) return;
    const [row] = await ctx.db.select().from(subscriptionAccounts).where(eq(subscriptionAccounts.id, id));
    if (
      row?.provider !== 'antigravity' ||
      antigravityCredentialsSchema.parse(JSON.parse(ctx.vault.decrypt(row.credentialEncrypted))).accessToken !==
        accessToken
    )
      return;
    const until = new Date(Date.now() + Math.max(1000, Math.min(retryAfterMs ?? 60_000, 86_400_000)));
    await ctx.db
      .update(subscriptionAccounts)
      .set(
        status === 401
          ? { expiresAt: new Date() }
          : {
              modelCooldowns: sql`jsonb_set(${subscriptionAccounts.modelCooldowns}, ARRAY[${model}]::text[], to_jsonb(greatest(${subscriptionAccounts.modelCooldowns}->>${model}, ${until.toISOString()}::text)))`,
            },
      )
      .where(
        and(eq(subscriptionAccounts.id, id), eq(subscriptionAccounts.credentialEncrypted, row.credentialEncrypted)),
      );
  };

  const adapter = antigravityAdapter({
    acquire: (id, signal, model, proxyUrl, reservation) =>
      acquireAccountCredentials(
        ctx,
        {
          id,
          provider: 'antigravity',
          model,
          unavailableMessage: 'The Antigravity account is unavailable',
          rateLimitedMessage: 'The Antigravity account or model is cooling down',
          signal,
          reservation,
        },
        () => tokens.get(id, false, proxyUrl),
      ),
    catalog: (id, credentials, proxyUrl) =>
      models.get(id, async () =>
        (
          await fetchAntigravityModels(
            credentials.accessToken,
            credentials.projectId as string,
            ctx.outbound.forProxy(proxyUrl),
            AbortSignal.timeout(10_000),
          )
        ).map((model) => model.name),
      ),
    reportStatus,
  });

  return {
    provider: 'antigravity',
    capabilities: subscriptionProviderCapabilities.antigravity,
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
          await importAntigravityCredentials(
            JSON.parse(input.credentials),
            ctx.outbound.forProxy(proxyUrl),
            AbortSignal.timeout(60_000),
          ),
        );
      } catch (error) {
        throw new AppError(
          'bad_request',
          error instanceof GatewayError && error.code === 'subscription_reauthorization_required'
            ? 'Google 拒绝了该 refresh token，请重新授权'
            : 'Antigravity 凭据无效；需要 refresh_token，并通过出站代理查询 Google 账号',
        );
      }
    },
    mergeCredentials(existingRaw, next) {
      const saved = antigravityCredentialsSchema.parse(existingRaw);
      const nextCreds = antigravityCredentialsSchema.parse(next.payload);
      const merged: AntigravityCredentials = {
        ...nextCreds,
        projectId: nextCreds.projectId || saved.projectId,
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
        ? antigravityCredentialsSchema.parse(prepared.payload)
        : accountId
          ? await tokens.get(accountId, false, proxyUrl)
          : undefined;
      if (!credentials) throw new Error('缺少订阅凭据');
      const { names, ignored, upstream } = await antigravityModelNames(credentials, ctx.outbound.forProxy(proxyUrl));
      // 已保存的账号用最新目录更新变体缓存。
      if (accountId && !prepared) models.set(accountId, upstream);
      return { names, ignored };
    },
    maintain: () => oauth.prune(),
    invalidateAccount(accountId) {
      quota.invalidate(accountId);
      // 更换凭据后账号可用的模型可能变化。
      models.invalidate(accountId);
    },
    async dispose() {
      oauth.dispose();
      quota.dispose();
      await tokens.dispose();
    },
  };
}

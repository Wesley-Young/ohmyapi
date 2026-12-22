import { GatewayError } from '@ohmyapi/protocols';
import { and, eq, isNull } from 'drizzle-orm';

import { AppError } from '../../../core/errors.ts';
import { channels, subscriptionAccounts } from '../../database/schema/index.ts';
import { reportCredentialStatus } from '../account-store.ts';
import type { SubscriptionDriver, SubscriptionDriverContext } from '../driver.ts';
import { subscriptionProviderCapabilities } from '../providers.ts';
import { zhipuAdapter } from './adapter.ts';
import { createZhipuQuota } from './quota.ts';

import { createHash } from 'node:crypto';

export function createZhipuDriver(ctx: SubscriptionDriverContext): SubscriptionDriver {
  const loadAccount = async (id: string) => {
    const [account] = await ctx.db
      .select({
        encrypted: subscriptionAccounts.credentialEncrypted,
        proxy: channels.proxyUrlEncrypted,
        maximum: subscriptionAccounts.maxConcurrent,
        cooldownUntil: subscriptionAccounts.cooldownUntil,
        errorCode: subscriptionAccounts.errorCode,
      })
      .from(subscriptionAccounts)
      .innerJoin(channels, eq(channels.subscriptionAccountId, subscriptionAccounts.id))
      .where(
        and(
          eq(subscriptionAccounts.id, id),
          eq(subscriptionAccounts.provider, 'zhipu'),
          eq(subscriptionAccounts.enabled, true),
          isNull(subscriptionAccounts.deletedAt),
          isNull(channels.deletedAt),
        ),
      );
    if (ctx.isStopped() || !account)
      throw new GatewayError(503, 'subscription_unavailable', 'The Zhipu subscription account is unavailable');
    const { apiKey } = JSON.parse(ctx.vault.decrypt(account.encrypted)) as { apiKey: string };
    return {
      ...account,
      apiKey,
      request: ctx.outbound.forProxy(account.proxy ? ctx.vault.decrypt(account.proxy) : null),
    };
  };

  const quota = createZhipuQuota(loadAccount);
  const adapter = zhipuAdapter({
    loadAccount,
    acquireConcurrency: (id, maximum) => ctx.concurrency.acquire(id, maximum),
    reportStatus: (id, encrypted, status, headers) =>
      reportCredentialStatus(ctx.db, id, encrypted, status, headers, 'subscription_api_key_invalid'),
  });

  return {
    provider: 'zhipu',
    capabilities: subscriptionProviderCapabilities.zhipu,
    adapter,
    missingCredentialsMessage: '请填写智谱 API Key',
    extractEmail: () => null,
    async prepareCredentials(_actorId, input) {
      if (input.callbackUrl) throw new AppError('bad_request', '智谱订阅使用 API Key');
      if (input.credentials === undefined) return undefined;
      const apiKey = input.credentials.trim();
      if (!/^[!-~]{1,4096}$/.test(apiKey)) throw new AppError('bad_request', '请输入有效的智谱 API Key');
      const accountId = createHash('sha256').update(apiKey).digest('hex');
      return {
        accountId,
        userId: '',
        expiresAt: null,
        payload: { apiKey, accountId, userId: '' },
        verifyIdentity: false,
      };
    },
    getQuota: (accountId, force) => quota.get(accountId, force),
    invalidateAccount: (accountId) => quota.invalidate(accountId),
    dispose: () => quota.dispose(),
  };
}

import { type Disposable, serviceToken } from '@fraqjs/kernel';
import { GatewayError } from '@ohmyapi/protocols';
import { and, eq, isNull, lt } from 'drizzle-orm';

import type { CredentialVault } from '../../core/vault.ts';
import type { Database } from '../database/client.ts';
import { type channels, type SubscriptionProvider, subscriptionAccounts } from '../database/schema/index.ts';
import type { OutboundHttp } from '../outbound/index.ts';
import { SubscriptionConcurrency } from './concurrency.ts';
import type { SubscriptionChannelAdapter, SubscriptionDriver } from './driver.ts';
import { createSubscriptionDrivers, type SubscriptionDrivers } from './drivers.ts';
import { providerSupports, providerSupportsResponsesWebSocket } from './providers.ts';

/**
 * 订阅渠道的运行时：按平台驱动分派适配器、并发名额与令牌生命周期，不感知具体平台实现。
 */
export class SubscriptionRuntime implements Disposable {
  static readonly token = serviceToken<SubscriptionRuntime>('ohmyapi/subscription-runtime');
  readonly concurrency = new SubscriptionConcurrency();
  private readonly drivers: SubscriptionDrivers;
  private refreshing = false;
  private stopped = false;

  private readonly db: Database;
  constructor(deps: { db: Database; vault: CredentialVault; outbound: OutboundHttp }) {
    this.db = deps.db;
    this.drivers = createSubscriptionDrivers({
      db: deps.db,
      vault: deps.vault,
      outbound: deps.outbound,
      concurrency: this.concurrency,
      isStopped: () => this.stopped,
    });
  }

  driver(provider: SubscriptionProvider): SubscriptionDriver {
    return this.drivers[provider];
  }

  allDrivers(): SubscriptionDriver[] {
    return Object.values(this.drivers);
  }

  async adapterFor(channel: typeof channels.$inferSelect): Promise<SubscriptionChannelAdapter> {
    if (!channel.subscriptionAccountId)
      throw new GatewayError(503, 'subscription_unavailable', 'Bind a subscription account first');
    const provider = await this.provider(channel.subscriptionAccountId);
    return this.driver(provider).adapter;
  }

  readonly supportsEndpoint = providerSupports;
  readonly supportsResponsesWebSocket = providerSupportsResponsesWebSocket;

  activeRequests(accountId: string) {
    return this.concurrency.active(accountId);
  }

  reserve(accountId: string, maximum: number) {
    return this.stopped ? undefined : this.concurrency.tryAcquire(accountId, maximum);
  }

  async provider(id: string) {
    const [row] = await this.db
      .select({ provider: subscriptionAccounts.provider })
      .from(subscriptionAccounts)
      .where(and(eq(subscriptionAccounts.id, id), isNull(subscriptionAccounts.deletedAt)));
    if (!row) throw new GatewayError(503, 'subscription_unavailable', 'The subscription account is unavailable');
    return row.provider;
  }

  /** 提前刷新即将过期的订阅令牌。 */
  async refreshExpiringTokens() {
    if (this.refreshing || this.stopped) return;
    this.refreshing = true;
    try {
      const rows = await this.db
        .select({ id: subscriptionAccounts.id, provider: subscriptionAccounts.provider })
        .from(subscriptionAccounts)
        .where(
          and(
            eq(subscriptionAccounts.enabled, true),
            isNull(subscriptionAccounts.deletedAt),
            isNull(subscriptionAccounts.errorCode),
            lt(subscriptionAccounts.expiresAt, new Date(Date.now() + 60_000)),
          ),
        )
        .limit(100);
      for (const row of rows) {
        if (this.stopped) break;
        const refresh = this.driver(row.provider).refreshToken;
        if (!refresh) continue;
        await refresh(row.id).catch(() => {});
      }
    } finally {
      this.refreshing = false;
    }
  }

  async dispose() {
    this.stopped = true;
    await Promise.all(this.allDrivers().map((driver) => driver.dispose()));
  }
}

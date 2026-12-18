import { serviceToken } from '@fraqjs/kernel';
import { and, eq, sql } from 'drizzle-orm';

import { AppError, requestErrorMessage } from '../../core/errors.ts';
import { formatMoney } from '../../core/money.ts';
import type { Principal } from '../auth/service.ts';
import type { Database } from '../database/client.ts';
import { requestAttempts, requests, requestUsage, users, walletLedger, wallets } from '../database/schema/index.ts';
import { type PricingService, publicPricingSnapshot } from '../pricing/service.ts';
import { ledgerAmounts } from '../wallet/ledger.ts';
import { displayUsage } from './requests.ts';
import { type PricedUsage, priceRecordedUsage } from './settlement.ts';

/** 账单查询：请求的计费明细与钱包对账。 */
export class BillingRecords {
  static readonly token = serviceToken<BillingRecords>('ohmyapi/billing-records');
  private readonly db: Database;
  private readonly pricing: PricingService;
  constructor(deps: { db: Database; pricing: PricingService }) {
    this.db = deps.db;
    this.pricing = deps.pricing;
  }

  async detail(principal: Principal, id: string) {
    return this.loadDetail(
      id,
      principal.user.role === 'admin' ? undefined : principal.user.id,
      principal.user.role === 'admin',
    );
  }

  /** 用户视角查询自己的单条请求详情，不包含管理员路由尝试等内部字段。 */
  async detailForUser(userId: string, id: string) {
    return this.loadDetail(id, userId, false);
  }

  private async loadDetail(id: string, ownerId: string | undefined, isAdmin: boolean) {
    const [r] = await this.db
      .select()
      .from(requests)
      .where(and(eq(requests.id, id), ownerId ? eq(requests.userId, ownerId) : undefined));
    if (!r) throw new AppError('not_found', '请求不存在');
    const [usage] = await this.db.select().from(requestUsage).where(eq(requestUsage.requestId, id));
    const attempts = isAdmin
      ? await this.db
          .select()
          .from(requestAttempts)
          .where(eq(requestAttempts.requestId, id))
          .orderBy(requestAttempts.sequence)
      : [];
    const ledger = await this.db
      .select({ entry: walletLedger, actor: users.username })
      .from(walletLedger)
      .leftJoin(users, eq(walletLedger.actorId, users.id))
      .where(eq(walletLedger.requestId, id))
      .orderBy(walletLedger.createdAt, walletLedger.id);
    let preview: PricedUsage | undefined;
    let previewError: string | undefined;
    const recorded = usage ? priceRecordedUsage(this.pricing, r, usage) : undefined;
    if (recorded?.problem === 'cache_unknown') previewError = '缓存用量未知，请依据上游账单核对，不能按零缓存计算费用';
    else if (r.billingEnabled && recorded) {
      preview = recorded.priced;
      if (recorded.problem) previewError = '保存的用量或价格不足以自动计算，请依据上游账单人工核对';
    }
    return {
      id: r.id,
      userId: r.userId,
      status: r.status,
      model: r.requestedModel,
      endpoint: r.endpoint,
      transport: r.transport,
      subscriptionAccountId: isAdmin ? r.subscriptionAccountId : null,
      channelId: r.channelId,
      attempts: attempts.map((attempt) => ({
        ...attempt,
        startedAt: attempt.startedAt.toISOString(),
        dispatchedAt: attempt.dispatchedAt?.toISOString() ?? null,
        finishedAt: attempt.finishedAt?.toISOString() ?? null,
      })),
      billingEnabled: r.billingEnabled,
      usageFinal: r.usageFinal,
      usageEstimate: r.usageEstimate,
      reserved: formatMoney(r.reservedMicros),
      held: formatMoney(r.heldMicros),
      charged: r.chargedMicros === null ? null : formatMoney(r.chargedMicros),
      currency: this.pricing.currency,
      errorCode: r.errorCode,
      errorMessage:
        r.errorMessage ??
        requestErrorMessage(r.errorCode) ??
        (r.status === 'needs_review' ? '该历史请求未保存具体错误消息，请通过请求 ID 查询服务日志。' : null),
      httpStatus: r.httpStatus,
      upstreamRequestId: r.upstreamRequestId,
      upstreamServiceTier: r.upstreamServiceTier,
      pricing: isAdmin ? r.pricingSnapshot : publicPricingSnapshot(r.pricingSnapshot),
      reservation: isAdmin ? r.reservationSnapshot : publicPricingSnapshot(r.reservationSnapshot),
      usage: usage ? displayUsage(r, usage) : null,
      preview: preview ? { ...preview, routing: isAdmin ? preview.routing : undefined } : undefined,
      previewError,
      receivedAt: r.receivedAt.toISOString(),
      durationMs: r.finishedAt ? r.finishedAt.getTime() - r.receivedAt.getTime() : null,
      ledger: ledger.map(({ entry: e, actor }) => ({
        id: e.id,
        kind: e.kind,
        ...ledgerAmounts(e),
        reason: e.reason,
        actor: actor ?? '系统',
        createdAt: e.createdAt.toISOString(),
        metadata: isAdmin ? e.metadata : publicPricingSnapshot(e.metadata),
      })),
    };
  }

  async reconcile(userId: string) {
    return this.db.transaction(
      async (tx) => {
        const [wallet] = await tx.select().from(wallets).where(eq(wallets.userId, userId));
        if (!wallet) throw new AppError('not_found', '钱包不存在');
        const [ledger] = await tx
          .select({
            balance: sql<string>`coalesce(sum(${walletLedger.balanceDeltaMicros}), 0)::text`,
            reserved: sql<string>`coalesce(sum(${walletLedger.reservedDeltaMicros}), 0)::text`,
          })
          .from(walletLedger)
          .where(eq(walletLedger.userId, userId));
        const [holds] = await tx
          .select({ total: sql<string>`coalesce(sum(${requests.heldMicros}), 0)::text` })
          .from(requests)
          .where(eq(requests.userId, userId));
        return {
          consistent:
            wallet.balanceMicros === BigInt(ledger.balance) &&
            wallet.reservedMicros === BigInt(ledger.reserved) &&
            wallet.reservedMicros === BigInt(holds.total),
          balance: formatMoney(wallet.balanceMicros),
          ledgerBalance: formatMoney(BigInt(ledger.balance)),
          reserved: formatMoney(wallet.reservedMicros),
          ledgerReserved: formatMoney(BigInt(ledger.reserved)),
          requestHeld: formatMoney(BigInt(holds.total)),
          currency: this.pricing.currency,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}

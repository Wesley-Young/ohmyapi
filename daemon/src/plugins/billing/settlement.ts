import { isImageEndpoint } from '@ohmyapi/protocols';
import { eq } from 'drizzle-orm';

import { formatMoney } from '../../core/money.ts';
import type { Transaction } from '../database/client.ts';
import { requests, type Usage } from '../database/schema/index.ts';
import type { PricingService } from '../pricing/service.ts';
import { lockWallet, postLedgerEntry } from '../wallet/ledger.ts';
import { cacheReadForDisplay } from './cache-usage.ts';
import type { RequestRow } from './requests.ts';

/** 按请求受理时锁定的价格快照计算费用。 */
export function priceRequestUsage(pricing: PricingService, r: RequestRow, usage: Usage) {
  const locked = pricing.restore(r.reservationSnapshot?.pricing, r.receivedAt);
  if (locked.modelId !== r.modelId) throw new Error('Price snapshot scope mismatch');
  // Decisions 复用模型规则，仅免除输出费用；真实输出用量仍保留在账单明细。
  if (r.endpoint === '/v1/decisions') locked.rules = locked.rules.map((rule) => ({ ...rule, outputPriceMicros: 0n }));
  if (isImageEndpoint(r.endpoint)) return pricing.calculate(locked, { generatedImages: usage.generatedImages });
  return pricing.calculate(locked, usage, r.upstreamServiceTier);
}

export type PricedUsage = ReturnType<typeof priceRequestUsage>;

/**
 * 按保存的用量自动计价。缓存用量未确认时不按零缓存计算，返回 cache_unknown；
 * 保存的用量或价格快照无法计算时返回 unpriceable。两种情况都需要依据上游账单人工核对。
 */
export function priceRecordedUsage(
  pricing: PricingService,
  r: RequestRow,
  usage: Usage,
): { priced: PricedUsage; problem?: undefined } | { priced?: undefined; problem: 'cache_unknown' | 'unpriceable' } {
  if (cacheReadForDisplay(r.endpoint, r.usageFinal, usage.rawUsage, usage.cacheReadTokens) === null)
    return { problem: 'cache_unknown' };
  try {
    return { priced: priceRequestUsage(pricing, r, usage) };
  } catch {
    return { problem: 'unpriceable' };
  }
}

/** 释放请求的全部预占，不扣费。 */
export async function releaseRequest(tx: Transaction, r: RequestRow, actorId: string | undefined, reason: string) {
  const wallet = await lockWallet(tx, r.userId);
  if (!wallet || wallet.reservedMicros < r.heldMicros) throw new Error('Wallet reservation mismatch');
  if (r.heldMicros > 0n)
    await postLedgerEntry(tx, wallet, {
      requestId: r.id,
      kind: 'release',
      idempotencyKey: `release:${r.id}`,
      balanceDeltaMicros: 0n,
      reservedDeltaMicros: -r.heldMicros,
      actorId,
      reason,
      metadata: { released: formatMoney(r.heldMicros), upstreamRequestId: r.upstreamRequestId },
    });
  await tx
    .update(requests)
    .set({ status: 'released', heldMicros: 0n, chargedMicros: 0n, finishedAt: new Date() })
    .where(eq(requests.id, r.id));
}

/** 按确定的金额结算：扣除费用并释放早期请求的预占。报价明细保存在请求的 pricingSnapshot，流水不重复保存。 */
export async function settleRequest(
  tx: Transaction,
  r: RequestRow,
  amount: bigint,
  snapshot: Record<string, unknown>,
  actorId?: string,
  reason = '结算',
) {
  const wallet = await lockWallet(tx, r.userId);
  if (!wallet || wallet.reservedMicros < r.heldMicros) throw new Error('Wallet reservation mismatch');
  await postLedgerEntry(tx, wallet, {
    requestId: r.id,
    kind: 'settlement',
    idempotencyKey: `settle:${r.id}`,
    balanceDeltaMicros: -amount,
    reservedDeltaMicros: -r.heldMicros,
    actorId,
    reason,
  });
  await tx
    .update(requests)
    .set({
      status: 'settled',
      heldMicros: 0n,
      chargedMicros: amount,
      quotedMicros: typeof snapshot.totalMicros === 'string' ? BigInt(snapshot.totalMicros) : r.quotedMicros,
      pricingSnapshot: { ...snapshot, billed: true },
      finishedAt: r.finishedAt ?? new Date(),
    })
    .where(eq(requests.id, r.id));
}

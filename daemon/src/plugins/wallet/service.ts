import { serviceToken } from '@fraqjs/kernel';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';

import { AppError } from '../../core/errors.ts';
import { formatMoney, parseMoney } from '../../core/money.ts';
import { createdCursor, decodeCursor, toCursorPage, toPage } from '../../core/pagination.ts';
import { recordAudit } from '../auth/audit.ts';
import type { AuthService, Principal } from '../auth/service.ts';
import type { Database } from '../database/client.ts';
import { createdBefore, createdPosition, paginate } from '../database/query.ts';
import { users, walletLedger, wallets } from '../database/schema/index.ts';
import { type LedgerEntry, ledgerAmounts, lockWallet, postLedgerEntry } from './ledger.ts';
import type { AdjustWalletInput, LedgerFilter } from './schemas.ts';

const ledgerDto = (entry: LedgerEntry) => ({
  id: entry.id,
  kind: entry.kind,
  ...ledgerAmounts(entry),
  reason: entry.reason,
  actorId: entry.actorId,
  requestId: entry.requestId,
  createdAt: entry.createdAt.toISOString(),
});

export class WalletService {
  static readonly token = serviceToken<WalletService>('ohmyapi/wallet');
  private readonly db: Database;
  private readonly auth: AuthService;
  private readonly currency: string;
  constructor({ db, auth, currency }: { db: Database; auth: AuthService; currency: string }) {
    this.db = db;
    this.auth = auth;
    this.currency = currency;
  }

  async get(userId: string) {
    const [wallet] = await this.db
      .select({
        balanceMicros: wallets.balanceMicros,
        reservedMicros: wallets.reservedMicros,
        allowOverdraft: users.allowOverdraft,
      })
      .from(wallets)
      .innerJoin(users, eq(wallets.userId, users.id))
      .where(eq(wallets.userId, userId));
    if (!wallet) throw new AppError('not_found', '钱包不存在');
    return {
      currency: this.currency,
      balance: formatMoney(wallet.balanceMicros),
      reserved: formatMoney(wallet.reservedMicros),
      available: formatMoney(wallet.balanceMicros - wallet.reservedMicros),
      allowOverdraft: wallet.allowOverdraft,
    };
  }

  async ledger(userId: string, page: number, filter: LedgerFilter = 'all') {
    const where =
      filter === 'manual'
        ? and(eq(walletLedger.userId, userId), isNotNull(walletLedger.actorId))
        : eq(walletLedger.userId, userId);
    const rows = await paginate(
      this.db
        .select({ entry: walletLedger, actorName: users.username })
        .from(walletLedger)
        .leftJoin(users, eq(walletLedger.actorId, users.id))
        .where(where)
        .orderBy(desc(walletLedger.createdAt), desc(walletLedger.id))
        .$dynamic(),
      page,
    );
    const { items, hasMore } = toPage(rows);
    return { items: items.map(({ entry, actorName }) => ({ ...ledgerDto(entry), actorName })), hasMore };
  }

  /** 按创建时间倒序的资金流水游标分页；钱包不存在时抛 not_found。 */
  async ledgerPage(
    userId: string,
    { cursor, limit, filter = 'all' }: { cursor?: string; limit: number; filter?: LedgerFilter },
  ) {
    const [wallet] = await this.db.select({ userId: wallets.userId }).from(wallets).where(eq(wallets.userId, userId));
    if (!wallet) throw new AppError('not_found', '钱包不存在');
    const after = cursor ? decodeCursor(cursor, createdCursor) : undefined;
    const rows = await this.db
      .select({ entry: walletLedger, actorName: users.username, position: createdPosition(walletLedger.createdAt) })
      .from(walletLedger)
      .leftJoin(users, eq(walletLedger.actorId, users.id))
      .where(
        and(
          eq(walletLedger.userId, userId),
          filter === 'manual' ? isNotNull(walletLedger.actorId) : undefined,
          createdBefore(walletLedger.createdAt, walletLedger.id, after),
        ),
      )
      .orderBy(desc(walletLedger.createdAt), desc(walletLedger.id))
      .limit(limit + 1);
    const { items, nextCursor } = toCursorPage(rows, limit, (row) => ({ createdAt: row.position, id: row.entry.id }));
    return {
      currency: this.currency,
      items: items.map(({ entry, actorName }) => ({ ...ledgerDto(entry), actorName })),
      nextCursor,
    };
  }

  async adjust(principal: Principal, input: AdjustWalletInput) {
    const delta = parseMoney(input.amount);
    if (!delta) throw new AppError('bad_request', '调整金额不能为零');
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const key = `adjust:${actor.id}:${input.idempotencyKey}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      const [existing] = await tx.select().from(walletLedger).where(eq(walletLedger.idempotencyKey, key));
      if (existing) {
        if (
          existing.userId !== input.userId ||
          existing.balanceDeltaMicros !== delta ||
          existing.reason !== input.reason
        )
          throw new AppError('conflict', '该操作标识已用于其他余额调整');
        return ledgerDto(existing);
      }
      const [target] = await tx.select().from(users).where(eq(users.id, input.userId)).for('update');
      if (!target || target.deletedAt) throw new AppError('not_found', '用户不存在或已删除');
      const wallet = await lockWallet(tx, input.userId);
      if (!wallet) throw new AppError('not_found', '钱包不存在');
      const next = wallet.balanceMicros + delta;
      if (!target.allowOverdraft && delta < 0n && next < wallet.reservedMicros)
        throw new AppError('bad_request', '扣减金额超过可用余额');
      if (next < -9223372036854775808n || next > 9223372036854775807n)
        throw new AppError('bad_request', '调整后的余额超出范围');
      const entry = await postLedgerEntry(tx, wallet, {
        kind: 'adjustment',
        idempotencyKey: key,
        balanceDeltaMicros: delta,
        reservedDeltaMicros: 0n,
        actorId: actor.id,
        reason: input.reason,
      });
      await recordAudit(tx, {
        actorId: actor.id,
        action: 'wallet.adjust',
        targetType: 'user',
        targetId: input.userId,
        metadata: {
          ledgerId: entry.id,
          amount: formatMoney(delta),
          balanceBefore: formatMoney(wallet.balanceMicros),
          balanceAfter: formatMoney(next),
          reason: input.reason,
        },
      });
      return ledgerDto(entry);
    });
  }
}

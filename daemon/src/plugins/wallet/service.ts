import { serviceToken } from '@fraqjs/kernel';
import { and, desc, eq, gte, isNotNull, lt, lte, type SQL, sql } from 'drizzle-orm';

import { AppError } from '../../core/errors.ts';
import { formatMoney, parseMoney } from '../../core/money.ts';
import { createdCursor, decodeCursor, toCursorPage, toPage } from '../../core/pagination.ts';
import { recordAudit } from '../auth/audit.ts';
import type { AuthService, Principal } from '../auth/service.ts';
import type { Database } from '../database/client.ts';
import { createdBefore, createdPosition, paginate } from '../database/query.ts';
import {
  models,
  requestAttempts,
  requests,
  requestUsage,
  userGroupMembers,
  userGroups,
  users,
  walletLedger,
  wallets,
} from '../database/schema/index.ts';
import { type LedgerEntry, ledgerAmounts, lockWallet, postLedgerEntry } from './ledger.ts';
import type { AdjustWalletInput, LedgerFilter, StatsRange, TrendRange } from './schemas.ts';

const ledgerDto = (entry: LedgerEntry) => ({
  id: entry.id,
  kind: entry.kind,
  ...ledgerAmounts(entry),
  reason: entry.reason,
  actorId: entry.actorId,
  requestId: entry.requestId,
  createdAt: entry.createdAt.toISOString(),
});

const usageStats = () => ({
  requestCount: sql<string>`count(*)::text`,
  tokens: sql<string>`coalesce(sum(${requestUsage.inputTokens} + ${requestUsage.outputTokens} + ${requestUsage.cacheReadTokens} + ${requestUsage.cacheWriteTokens}), 0)::text`,
  chargedMicros: sql<string>`coalesce(sum(${requests.chargedMicros}) filter (where ${requests.status} = 'settled'), 0)::text`,
});

const within = (range: StatsRange) =>
  sql`${requests.receivedAt} >= now() - ${range === '24h' ? sql`interval '24 hours'` : sql`interval '30 days'`} and ${requests.receivedAt} <= now()`;

const statsDto = (stats: { requestCount: string; tokens: string; chargedMicros: string }) => ({
  requestCount: stats.requestCount,
  tokens: stats.tokens,
  chargedAmount: formatMoney(BigInt(stats.chargedMicros)),
});

const descending = (a: string, b: string) => {
  const difference = BigInt(b) - BigInt(a);
  return difference > 0n ? 1 : difference < 0n ? -1 : 0;
};

type UsageRow = { requestCount: string; tokens: string; chargedMicros: string };

const sumStats = (rows: UsageRow[]) => {
  const sum = (key: keyof UsageRow) => rows.reduce((total, row) => total + BigInt(row[key]), 0n).toString();
  return statsDto({ requestCount: sum('requestCount'), tokens: sum('tokens'), chargedMicros: sum('chargedMicros') });
};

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

  async stats(userId: string) {
    // Rolling windows ending now.
    const settled = (since: SQL) =>
      sql<string>`coalesce(sum(${requests.chargedMicros}) filter (where ${requests.status} = 'settled' and ${requests.receivedAt} >= ${since}), 0)::text`;
    const [stats, [spending]] = await Promise.all([
      this.aggregateStats(userId),
      this.db
        .select({
          last7Days: settled(sql`now() - interval '7 days'`),
          last30Days: settled(sql`now() - interval '30 days'`),
        })
        .from(requests)
        .where(and(eq(requests.userId, userId), within('30d'))),
    ]);
    return {
      ...stats,
      last7DaysChargedAmount: formatMoney(BigInt(spending.last7Days)),
      last30DaysChargedAmount: formatMoney(BigInt(spending.last30Days)),
    };
  }

  /**
   * 个人按消费排序；全站按 Token 量排行，前 10 名之后与未识别模型的请求合并为“其他”一行，合计仍与卡片一致。
   * `others` 只在合并行上有值，表示其中已识别的模型数。
   */
  async models(userId: string | undefined, range: StatsRange) {
    const rows = await this.db
      .select({ modelId: requests.modelId, name: models.name, ...usageStats() })
      .from(requests)
      .leftJoin(requestUsage, eq(requestUsage.requestId, requests.id))
      .leftJoin(models, eq(models.id, requests.modelId))
      .where(and(userId ? eq(requests.userId, userId) : undefined, within(range)))
      .groupBy(requests.modelId, models.name);
    const sorted = rows.sort((a, b) =>
      userId
        ? descending(a.chargedMicros, b.chargedMicros) || descending(a.requestCount, b.requestCount)
        : descending(a.tokens, b.tokens) ||
          descending(a.requestCount, b.requestCount) ||
          descending(a.chargedMicros, b.chargedMicros),
    );
    // Requests rejected before model resolution carry no model and are reported together.
    const items = sorted.map(({ modelId, name, ...stats }) => ({
      modelId,
      name: modelId ? name : null,
      others: null as number | null,
      ...statsDto(stats),
    }));
    if (userId) return items;
    const known = items.filter((row) => row.modelId);
    const unknown = sorted.filter((row) => !row.modelId);
    if (!unknown.length && known.length <= 11) return known;
    const extra = sorted.filter((row) => row.modelId).slice(10);
    return [
      ...known.slice(0, 10),
      { modelId: null, name: null, others: extra.length, ...sumStats([...extra, ...unknown]) },
    ];
  }

  /** 全站用户按消费降序排行，前 10 名之后合并为“其他”一行，合计仍与卡片一致。`others` 只在合并行上有值。 */
  async userRanking(range: StatsRange) {
    const rows = await this.db
      .select({ userId: requests.userId, username: users.username, ...usageStats() })
      .from(requests)
      .innerJoin(users, eq(users.id, requests.userId))
      .leftJoin(requestUsage, eq(requestUsage.requestId, requests.id))
      .where(within(range))
      .groupBy(requests.userId, users.username);
    const sorted = rows.sort(
      (a, b) => descending(a.chargedMicros, b.chargedMicros) || descending(a.requestCount, b.requestCount),
    );
    const items = sorted.map(({ userId, username, ...stats }) => ({
      userId: userId as string | null,
      username: username as string | null,
      others: null as number | null,
      ...statsDto(stats),
    }));
    if (sorted.length <= 11) return items;
    const rest = sorted.slice(10);
    return [...items.slice(0, 10), { userId: null, username: null, others: rest.length, ...sumStats(rest) }];
  }

  /** 指定时间段 `[from, until)` 内的用户消费排行；仅包含有已结算消费的用户，按消费金额降序。 */
  async spendingRanking({
    from,
    until,
    limit,
    role,
    groupId,
  }: {
    from: string;
    until?: string;
    limit: number;
    role?: 'admin' | 'user';
    groupId?: string;
  }) {
    const fromDate = new Date(from);
    const untilDate = until ? new Date(until) : new Date();
    if (fromDate.getTime() >= untilDate.getTime()) throw new AppError('bad_request', '开始时间必须早于结束时间');
    if (untilDate.getTime() - fromDate.getTime() > 366 * 86_400_000)
      throw new AppError('bad_request', '时间跨度不能超过 366 天');
    if (groupId) {
      const [group] = await this.db.select({ id: userGroups.id }).from(userGroups).where(eq(userGroups.id, groupId));
      if (!group) throw new AppError('not_found', '用户组不存在');
    }
    const baseQuery = this.db
      .select({
        userId: requests.userId,
        username: users.username,
        role: users.role,
        deletedAt: users.deletedAt,
        ...usageStats(),
      })
      .from(requests)
      .innerJoin(users, eq(users.id, requests.userId))
      .leftJoin(requestUsage, eq(requestUsage.requestId, requests.id));
    const scopedQuery = groupId
      ? baseQuery.innerJoin(
          userGroupMembers,
          and(eq(userGroupMembers.userId, users.id), eq(userGroupMembers.groupId, groupId)),
        )
      : baseQuery;
    const rows = await scopedQuery
      .where(
        and(
          gte(requests.receivedAt, fromDate),
          lt(requests.receivedAt, untilDate),
          role ? eq(users.role, role) : undefined,
        ),
      )
      .groupBy(requests.userId, users.username, users.role, users.deletedAt);
    const spenders = rows
      .filter((row) => BigInt(row.chargedMicros) > 0n)
      .sort(
        (a, b) =>
          descending(a.chargedMicros, b.chargedMicros) ||
          descending(a.requestCount, b.requestCount) ||
          descending(a.tokens, b.tokens) ||
          a.userId.localeCompare(b.userId),
      );
    return {
      currency: this.currency,
      from: fromDate.toISOString(),
      until: untilDate.toISOString(),
      total: {
        userCount: spenders.length,
        ...sumStats(spenders),
      },
      items: spenders.slice(0, limit).map(({ userId, username, role: userRole, deletedAt, ...stats }, index) => ({
        rank: index + 1,
        userId,
        username,
        role: userRole,
        deleted: deletedAt !== null,
        ...statsDto(stats),
      })),
    };
  }

  private async aggregateStats(userId?: string, range: StatsRange = '24h') {
    const [stats] = await this.db
      .select(usageStats())
      .from(requests)
      .leftJoin(requestUsage, eq(requestUsage.requestId, requests.id))
      .where(and(userId ? eq(requests.userId, userId) : undefined, within(range)));
    return statsDto(stats);
  }

  /** 不传 `userId` 时统计全站。 */
  async trend(userId?: string, range: TrendRange = '7d') {
    const now = new Date();
    // Calendar days in Asia/Shanghai, including the current partial day.
    const totalDays = range === '30d' ? 30 : 7;
    const dayMs = 86_400_000;
    const offsetMs = 8 * 3_600_000;
    const today = new Date(now.getTime() + offsetMs).toISOString().slice(0, 10);
    const start = new Date(`${today}T00:00:00+08:00`).getTime() - (totalDays - 1) * dayMs;
    const date = sql<string>`to_char(${requests.receivedAt} at time zone 'Asia/Shanghai', 'YYYY-MM-DD')`;
    const rows = await this.db
      .select({ date, ...usageStats() })
      .from(requests)
      .leftJoin(requestUsage, eq(requestUsage.requestId, requests.id))
      .where(
        and(
          userId ? eq(requests.userId, userId) : undefined,
          gte(requests.receivedAt, new Date(start)),
          lte(requests.receivedAt, now),
        ),
      )
      .groupBy(date);
    const byDate = new Map(rows.map((row) => [row.date, statsDto(row)]));
    return Array.from({ length: totalDays }, (_, index) => {
      const date = new Date(start + index * dayMs + offsetMs).toISOString().slice(0, 10);
      return { date, ...(byDate.get(date) ?? { requestCount: '0', tokens: '0', chargedAmount: '0.000000' }) };
    });
  }

  /** 近 24 小时和近 30 天实际执行在各 API 渠道上的已结算扣费。网关每个请求只有一次执行尝试。 */
  async channelSpending() {
    const settled = (window: SQL) =>
      sql<string>`coalesce(sum(${requests.chargedMicros}) filter (where ${requests.status} = 'settled' and ${requests.receivedAt} >= now() - ${window}), 0)::text`;
    const rows = await this.db
      .select({
        channelId: requestAttempts.channelId,
        last24Hours: settled(sql`interval '24 hours'`),
        last30Days: settled(sql`interval '30 days'`),
      })
      .from(requests)
      .innerJoin(requestAttempts, eq(requestAttempts.requestId, requests.id))
      .where(and(within('30d'), eq(requestAttempts.channelType, 'api')))
      .groupBy(requestAttempts.channelId);
    return {
      currency: this.currency,
      channels: rows.map((row) => ({
        channelId: row.channelId,
        last24Hours: formatMoney(BigInt(row.last24Hours)),
        last30Days: formatMoney(BigInt(row.last30Days)),
      })),
    };
  }

  async platformStats() {
    const [last24Hours, last30Days] = await Promise.all([
      this.aggregateStats(undefined, '24h'),
      this.aggregateStats(undefined, '30d'),
    ]);
    return { last24Hours, last30Days, currency: this.currency };
  }

  /** 与请求列表「待核对」筛选条件一致，供导航徽标轮询。 */
  async reviewCount() {
    const [review] = await this.db
      .select({ count: sql<number>`count(*)::integer` })
      .from(requests)
      .where(and(eq(requests.status, 'needs_review'), eq(requests.billingEnabled, true)));
    return review.count;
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

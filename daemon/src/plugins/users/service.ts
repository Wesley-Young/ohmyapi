import { serviceToken } from '@fraqjs/kernel';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { AppError } from '../../core/errors.ts';
import { formatMoney, parseMoney } from '../../core/money.ts';
import { createdCursor, decodeCursor, toCursorPage, toPage } from '../../core/pagination.ts';
import { recordAudit } from '../auth/audit.ts';
import { generatePassword, hashPassword } from '../auth/password.ts';
import { type AuthService, type Principal, publicUser } from '../auth/service.ts';
import type { Database, Transaction } from '../database/client.ts';
import { containsText, createdBefore, createdPosition, paginate } from '../database/query.ts';
import { adminTokens, apiKeys, sessions, userGroupMembers, users, wallets } from '../database/schema/index.ts';
import type { GroupService } from '../groups/service.ts';
import { postLedgerEntry } from '../wallet/ledger.ts';

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ('code' in error && error.code === '23505') return true;
  return 'cause' in error && isUniqueViolation(error.cause);
}

export class UserService {
  static readonly token = serviceToken<UserService>('ohmyapi/users');
  private readonly db: Database;
  private readonly auth: AuthService;
  private readonly groups: GroupService;
  private readonly initialBalanceMicros: bigint;
  private readonly currency: string;
  private readonly defaultMaxConcurrent: number;
  constructor(deps: {
    db: Database;
    auth: AuthService;
    groups: GroupService;
    initialBalanceMicros: bigint;
    currency: string;
    /** GATEWAY_USER_CONCURRENCY，用户未单独设置并发上限时使用。 */
    defaultMaxConcurrent: number;
  }) {
    this.db = deps.db;
    this.auth = deps.auth;
    this.groups = deps.groups;
    this.initialBalanceMicros = deps.initialBalanceMicros;
    this.currency = deps.currency;
    this.defaultMaxConcurrent = deps.defaultMaxConcurrent;
  }

  /** 创建用户表单的预填值。 */
  createDefaults() {
    return { currency: this.currency, initialBalance: formatMoney(this.initialBalanceMicros) };
  }

  async list(page: number, search: string) {
    const rows = await paginate(
      this.db
        .select({ user: users, wallet: wallets })
        .from(users)
        .innerJoin(wallets, eq(users.id, wallets.userId))
        .where(and(isNull(users.deletedAt), containsText(users.username, search)))
        .orderBy(desc(users.createdAt), desc(users.id))
        .$dynamic(),
      page,
    );
    const { items, hasMore } = toPage(rows);
    return {
      currency: this.currency,
      items: items.map(({ user, wallet }) => ({
        ...publicUser(user),
        allowOverdraft: user.allowOverdraft,
        createdAt: user.createdAt.toISOString(),
        balance: formatMoney(wallet.balanceMicros),
      })),
      hasMore,
    };
  }

  /** 按创建时间倒序的游标分页，可按用户名精确查找；不含已删除的用户。 */
  async page({ cursor, limit, username }: { cursor?: string; limit: number; username?: string }) {
    const after = cursor ? decodeCursor(cursor, createdCursor) : undefined;
    const rows = await this.db
      .select({ user: users, position: createdPosition(users.createdAt) })
      .from(users)
      .where(
        and(
          isNull(users.deletedAt),
          username === undefined ? undefined : eq(users.username, username),
          createdBefore(users.createdAt, users.id, after),
        ),
      )
      .orderBy(desc(users.createdAt), desc(users.id))
      .limit(limit + 1);
    const { items, nextCursor } = toCursorPage(rows, limit, (row) => ({ createdAt: row.position, id: row.user.id }));
    return {
      items: items.map(({ user }) => ({
        ...publicUser(user),
        maxConcurrent: user.maxConcurrent,
        allowOverdraft: user.allowOverdraft,
        createdAt: user.createdAt.toISOString(),
      })),
      nextCursor,
    };
  }

  async get(userId: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!user) throw new AppError('not_found', '用户不存在');
    return {
      ...publicUser(user),
      maxConcurrent: user.maxConcurrent,
      defaultMaxConcurrent: this.defaultMaxConcurrent,
      allowOverdraft: user.allowOverdraft,
      createdAt: user.createdAt.toISOString(),
      deleted: user.deletedAt !== null,
    };
  }

  /** 修改未删除用户的用户名；与当前相同时不修改。 */
  async rename(principal: Principal, userId: string, username: string) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [target] = await tx
        .select()
        .from(users)
        .where(and(eq(users.id, userId), isNull(users.deletedAt)))
        .for('update');
      if (!target) throw new AppError('not_found', '用户不存在');
      const updated = await this.applyRename(tx, actor.id, target, username);
      return publicUser(updated);
    });
  }

  /** 在同一事务内更新未删除用户的用户名、并发上限、透支开关和状态；修改状态仅适用于普通用户。 */
  async update(
    principal: Principal,
    userId: string,
    patch: {
      username?: string;
      status?: 'active' | 'disabled';
      maxConcurrent?: number | null;
      allowOverdraft?: boolean;
    },
  ) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [target] = await tx
        .select()
        .from(users)
        .where(and(eq(users.id, userId), isNull(users.deletedAt)))
        .for('update');
      if (!target) throw new AppError('not_found', '用户不存在');
      if (patch.status !== undefined && target.role !== 'user')
        throw new AppError('forbidden', '此操作仅适用于普通用户');
      let current = target;
      if (patch.username !== undefined) current = await this.applyRename(tx, actor.id, current, patch.username);
      if (patch.maxConcurrent !== undefined && patch.maxConcurrent !== current.maxConcurrent) {
        const previous = current.maxConcurrent;
        const [updated] = await tx
          .update(users)
          .set({ maxConcurrent: patch.maxConcurrent })
          .where(eq(users.id, userId))
          .returning();
        await recordAudit(tx, {
          actorId: actor.id,
          action: 'user.set_concurrency',
          targetType: 'user',
          targetId: userId,
          metadata: { username: updated.username, previous, maxConcurrent: patch.maxConcurrent },
        });
        current = updated;
      }
      if (patch.allowOverdraft !== undefined && patch.allowOverdraft !== current.allowOverdraft) {
        const previous = current.allowOverdraft;
        const [updated] = await tx
          .update(users)
          .set({ allowOverdraft: patch.allowOverdraft })
          .where(eq(users.id, userId))
          .returning();
        await recordAudit(tx, {
          actorId: actor.id,
          action: 'user.set_overdraft',
          targetType: 'user',
          targetId: userId,
          metadata: { username: updated.username, previous, allowOverdraft: patch.allowOverdraft },
        });
        current = updated;
      }
      if (patch.status !== undefined && patch.status !== current.status) {
        const [updated] = await tx.update(users).set({ status: patch.status }).where(eq(users.id, userId)).returning();
        if (patch.status === 'disabled')
          await tx
            .update(sessions)
            .set({ revokedAt: new Date() })
            .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
        await recordAudit(tx, {
          actorId: actor.id,
          action: patch.status === 'active' ? 'user.enable' : 'user.disable',
          targetType: 'user',
          targetId: userId,
          metadata: { username: updated.username },
        });
        current = updated;
      }
      return {
        ...publicUser(current),
        maxConcurrent: current.maxConcurrent,
        allowOverdraft: current.allowOverdraft,
        createdAt: current.createdAt.toISOString(),
      };
    });
  }

  /** 重置普通用户密码；未指定时随机生成并在结果中返回。 */
  async resetPassword(principal: Principal, userId: string, password?: string) {
    const next = password ?? generatePassword();
    await this.manage(principal, userId, 'reset_password', next);
    return { generatedPassword: password === undefined ? next : null };
  }

  private async applyRename(tx: Transaction, actorId: string, target: typeof users.$inferSelect, username: string) {
    if (target.username === username) return target;
    const [duplicate] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.username, username), isNull(users.deletedAt)));
    if (duplicate) throw new AppError('conflict', '用户名已存在');
    try {
      const [updated] = await tx.update(users).set({ username }).where(eq(users.id, target.id)).returning();
      await recordAudit(tx, {
        actorId,
        action: 'user.rename',
        targetType: 'user',
        targetId: target.id,
        metadata: { previousUsername: target.username, username },
      });
      return updated;
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError('conflict', '用户名已存在', { cause: error });
      throw error;
    }
  }

  /** 设置用户的网关并发上限，覆盖全局配置；null 恢复使用全局配置。下一个请求起生效。 */
  async setConcurrency(principal: Principal, userId: string, maxConcurrent: number | null) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [target] = await tx
        .select()
        .from(users)
        .where(and(eq(users.id, userId), isNull(users.deletedAt)))
        .for('update');
      if (!target) throw new AppError('not_found', '用户不存在');
      if (target.maxConcurrent === maxConcurrent) return { maxConcurrent };
      await tx.update(users).set({ maxConcurrent }).where(eq(users.id, userId));
      await recordAudit(tx, {
        actorId: actor.id,
        action: 'user.set_concurrency',
        targetType: 'user',
        targetId: userId,
        metadata: { username: target.username, previous: target.maxConcurrent, maxConcurrent },
      });
      return { maxConcurrent };
    });
  }

  /** 设置用户是否允许透支；开启后可用余额为零或负数仍可发起计费请求，下一个请求起生效。 */
  async setOverdraft(principal: Principal, userId: string, allowOverdraft: boolean) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [target] = await tx
        .select()
        .from(users)
        .where(and(eq(users.id, userId), isNull(users.deletedAt)))
        .for('update');
      if (!target) throw new AppError('not_found', '用户不存在');
      if (target.allowOverdraft === allowOverdraft) return { allowOverdraft };
      await tx.update(users).set({ allowOverdraft }).where(eq(users.id, userId));
      await recordAudit(tx, {
        actorId: actor.id,
        action: 'user.set_overdraft',
        targetType: 'user',
        targetId: userId,
        metadata: { username: target.username, previous: target.allowOverdraft, allowOverdraft },
      });
      return { allowOverdraft };
    });
  }

  /**
   * 创建普通用户，可同时加入用户组；sync 时授予各组原有成员共有的渠道。
   * 钱包以零余额创建，非零的初始余额再作为一笔余额调整记入流水，与其他余额变动一样可追溯。
   */
  async create(
    principal: Principal,
    {
      username,
      password = generatePassword(),
      groupIds = [],
      sync = true,
      initialBalance,
      allowOverdraft = false,
    }: {
      username: string;
      password?: string;
      groupIds?: string[];
      sync?: boolean;
      initialBalance?: string;
      allowOverdraft?: boolean;
    },
  ) {
    const initialMicros = initialBalance === undefined ? this.initialBalanceMicros : parseMoney(initialBalance);
    if (initialMicros < 0n) throw new AppError('bad_request', '初始余额不能为负数');
    const passwordHash = await hashPassword(password);
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [user] = await tx
        .insert(users)
        .values({ username, passwordHash, allowOverdraft })
        .onConflictDoNothing({ target: users.username, where: isNull(users.deletedAt) })
        .returning();
      if (!user) throw new AppError('conflict', '用户名已存在');
      const [wallet] = await tx.insert(wallets).values({ userId: user.id }).returning();
      await recordAudit(tx, {
        actorId: actor.id,
        action: 'user.create',
        targetType: 'user',
        targetId: user.id,
        metadata: { username, ...(allowOverdraft ? { allowOverdraft: true } : {}) },
      });
      const groups = await this.groups.addNewUser(tx, actor.id, user.id, groupIds, sync);
      if (initialMicros > 0n) {
        // 新钱包在事务提交前对其他事务不可见，无需再锁定。
        const entry = await postLedgerEntry(tx, wallet, {
          kind: 'adjustment',
          idempotencyKey: `initial:${user.id}`,
          balanceDeltaMicros: initialMicros,
          reservedDeltaMicros: 0n,
          actorId: actor.id,
          reason: '初始余额',
          metadata: { source: 'user.create' },
        });
        await recordAudit(tx, {
          actorId: actor.id,
          action: 'wallet.adjust',
          targetType: 'user',
          targetId: user.id,
          metadata: {
            ledgerId: entry.id,
            amount: formatMoney(initialMicros),
            balanceBefore: formatMoney(wallet.balanceMicros),
            balanceAfter: formatMoney(entry.balanceAfterMicros),
            reason: '初始余额',
          },
        });
      }
      return {
        user: publicUser(user),
        password,
        ...groups,
        initialBalance: formatMoney(initialMicros),
        allowOverdraft: user.allowOverdraft,
      };
    });
  }

  async setRole(principal: Principal, userId: string, role: 'admin' | 'user') {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [target] = await tx
        .select()
        .from(users)
        .where(and(eq(users.id, userId), isNull(users.deletedAt)))
        .for('update');
      if (!target) throw new AppError('not_found', '用户不存在');
      if (target.role === role) return publicUser(target);
      if (actor.id === userId) throw new AppError('forbidden', '请由其他管理员将你降级为普通用户');
      if (role === 'admin' && target.status !== 'active')
        throw new AppError('bad_request', '请先启用该用户，再提升为管理员');
      const [updated] = await tx.update(users).set({ role }).where(eq(users.id, userId)).returning();
      // 管理员不属于任何用户组。
      const leftGroups =
        role === 'admin'
          ? await tx
              .delete(userGroupMembers)
              .where(eq(userGroupMembers.userId, userId))
              .returning({ groupId: userGroupMembers.groupId })
          : [];
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
      // 管理令牌只属于管理员；降级后吊销，重新提升也不会恢复。
      if (role === 'user')
        await tx
          .update(adminTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(adminTokens.userId, userId), isNull(adminTokens.revokedAt)));
      await recordAudit(tx, {
        actorId: actor.id,
        action: 'user.set_role',
        targetType: 'user',
        targetId: userId,
        metadata: {
          username: target.username,
          previousRole: target.role,
          role,
          ...(leftGroups.length ? { leftGroupIds: leftGroups.map((group) => group.groupId) } : {}),
        },
      });
      return publicUser(updated);
    });
  }

  async manage(
    principal: Principal,
    userId: string,
    action: 'enable' | 'disable' | 'revoke_sessions' | 'reset_password' | 'delete',
    password?: string,
  ) {
    const passwordHash = action === 'reset_password' && password ? await hashPassword(password) : undefined;
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [target] = await tx
        .select()
        .from(users)
        .where(and(eq(users.id, userId), isNull(users.deletedAt)))
        .for('update');
      if (!target) throw new AppError('not_found', '用户不存在');
      if (target.role !== 'user') throw new AppError('forbidden', '此操作仅适用于普通用户');
      if (action === 'reset_password' && !passwordHash) throw new AppError('bad_request', '请填写新密码');
      if (action === 'enable' || action === 'disable')
        await tx
          .update(users)
          .set({ status: action === 'enable' ? 'active' : 'disabled' })
          .where(eq(users.id, userId));
      if (action === 'reset_password') await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
      if (action === 'delete') {
        const now = new Date();
        await tx.update(users).set({ deletedAt: now, status: 'disabled' }).where(eq(users.id, userId));
        await tx
          .update(apiKeys)
          .set({ deletedAt: now, revokedAt: sql`coalesce(${apiKeys.revokedAt}, ${now})` })
          .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.deletedAt)));
        await tx.delete(userGroupMembers).where(eq(userGroupMembers.userId, userId));
      }
      if (action !== 'enable')
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
      if (action === 'reset_password')
        await tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.userId, userId));
      await recordAudit(tx, {
        actorId: actor.id,
        action: `user.${action}`,
        targetType: 'user',
        targetId: userId,
        metadata: { username: target.username },
      });
      return { success: true };
    });
  }
}

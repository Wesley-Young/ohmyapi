import { serviceToken } from '@fraqjs/kernel';
import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';

import { AppError } from '../../core/errors.ts';
import { toPage } from '../../core/pagination.ts';
import type { AuthService, Principal } from '../auth/service.ts';
import type { Database, Transaction } from '../database/client.ts';
import { containsText, paginate } from '../database/query.ts';
import { channels, userChannelBlocks, userChannelGrants, users } from '../database/schema/index.ts';
import { auditCatalog } from './audit.ts';

/** 非公开渠道的授权（grant）和公开渠道的屏蔽（block）。 */
export type ChannelAccessKind = 'grant' | 'block';

const accessTable = { grant: userChannelGrants, block: userChannelBlocks } as const;
const accessChannel = (kind: ChannelAccessKind) =>
  and(eq(channels.isPublic, kind === 'block'), isNull(channels.deletedAt));

/** 非公开渠道的用户授权（可按用户或按渠道维护），以及公开渠道的用户屏蔽。 */
export class ChannelGrants {
  static readonly token = serviceToken<ChannelGrants>('ohmyapi/channel-grants');
  private readonly db: Database;
  private readonly auth: AuthService;
  constructor(deps: { db: Database; auth: AuthService }) {
    this.db = deps.db;
    this.auth = deps.auth;
  }

  async grants(userId: string) {
    return this.db
      .select({ channelId: userChannelGrants.channelId })
      .from(userChannelGrants)
      .innerJoin(channels, eq(channels.id, userChannelGrants.channelId))
      .where(and(eq(userChannelGrants.userId, userId), isNull(channels.deletedAt), eq(channels.isPublic, false)));
  }

  async channelGrants(channelId: string, page: number, search: string) {
    const [channel] = await this.db
      .select({ isPublic: channels.isPublic })
      .from(channels)
      .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));
    if (!channel) throw new AppError('not_found', '渠道不存在或已删除');
    if (channel.isPublic) throw new AppError('bad_request', '公开渠道默认对所有用户开放');
    const rows = await paginate(
      this.db
        .select({
          id: users.id,
          username: users.username,
          status: users.status,
          granted: sql<boolean>`${userChannelGrants.userId} is not null`,
        })
        .from(users)
        .leftJoin(
          userChannelGrants,
          and(eq(userChannelGrants.userId, users.id), eq(userChannelGrants.channelId, channelId)),
        )
        .where(and(eq(users.role, 'user'), isNull(users.deletedAt), containsText(users.username, search)))
        .orderBy(asc(users.username), asc(users.id))
        .$dynamic(),
      page,
    );
    return toPage(rows);
  }

  async setChannelGrants(principal: Principal, channelId: string, grants: { userId: string; granted: boolean }[]) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const userIds = grants.map((grant) => grant.userId).sort();
      const validUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, userIds), eq(users.role, 'user'), isNull(users.deletedAt)))
        .orderBy(asc(users.id))
        .for('update');
      if (validUsers.length !== userIds.length) throw new AppError('bad_request', '仅为未删除的普通用户设置渠道授权');
      const [channel] = await tx
        .select({ isPublic: channels.isPublic })
        .from(channels)
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
        .for('share');
      if (!channel) throw new AppError('not_found', '渠道不存在或已删除');
      if (channel.isPublic) throw new AppError('bad_request', '公开渠道默认对所有用户开放');
      const revokedIds = grants.filter((grant) => !grant.granted).map((grant) => grant.userId);
      if (revokedIds.length)
        await tx
          .delete(userChannelGrants)
          .where(and(eq(userChannelGrants.channelId, channelId), inArray(userChannelGrants.userId, revokedIds)));
      const grantedUsers = grants.filter((grant) => grant.granted);
      if (grantedUsers.length)
        await tx
          .insert(userChannelGrants)
          .values(grantedUsers.map(({ userId }) => ({ userId, channelId })))
          .onConflictDoNothing();
      await auditCatalog(tx, actor.id, 'channel.users', channelId, { grants });
      return { success: true };
    });
  }

  async setGrants(principal: Principal, userId: string, channelIds: string[]) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
      if (user?.role !== 'user' || user.deletedAt)
        throw new AppError('bad_request', '仅为未删除的普通用户设置渠道授权');
      const ids = [...new Set(channelIds)];
      if (
        ids.length &&
        (
          await tx
            .select({ id: channels.id })
            .from(channels)
            .where(and(inArray(channels.id, ids), isNull(channels.deletedAt), eq(channels.isPublic, false)))
            .for('share')
        ).length !== ids.length
      )
        throw new AppError('bad_request', '渠道不存在或已公开');
      await tx.delete(userChannelGrants).where(eq(userChannelGrants.userId, userId));
      if (ids.length) await tx.insert(userChannelGrants).values(ids.map((channelId) => ({ userId, channelId })));
      await auditCatalog(tx, actor.id, 'user.channels', userId, { channelIds: ids });
      return { success: true };
    });
  }

  /** 用户被屏蔽的公开渠道。 */
  async blocks(userId: string) {
    return this.db
      .select({ channelId: userChannelBlocks.channelId })
      .from(userChannelBlocks)
      .innerJoin(channels, eq(channels.id, userChannelBlocks.channelId))
      .where(and(eq(userChannelBlocks.userId, userId), isNull(channels.deletedAt), eq(channels.isPublic, true)));
  }

  /** 设置用户被屏蔽的公开渠道，替换已有的屏蔽。 */
  async setBlocks(principal: Principal, userId: string, channelIds: string[]) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
      if (user?.role !== 'user' || user.deletedAt)
        throw new AppError('bad_request', '仅为未删除的普通用户设置渠道屏蔽');
      const ids = [...new Set(channelIds)];
      if (
        ids.length &&
        (
          await tx
            .select({ id: channels.id })
            .from(channels)
            .where(and(inArray(channels.id, ids), isNull(channels.deletedAt), eq(channels.isPublic, true)))
            .for('share')
        ).length !== ids.length
      )
        throw new AppError('bad_request', '渠道不存在或未公开');
      await tx.delete(userChannelBlocks).where(eq(userChannelBlocks.userId, userId));
      if (ids.length) await tx.insert(userChannelBlocks).values(ids.map((channelId) => ({ userId, channelId })));
      await auditCatalog(tx, actor.id, 'user.channel_blocks', userId, { channelIds: ids });
      return { success: true };
    });
  }

  /** 给定用户共有的非公开渠道授权或公开渠道屏蔽；lock 时以共享锁锁定这些渠道。 */
  async commonChannels(userIds: string[], kind: ChannelAccessKind, options?: { tx?: Transaction; lock?: boolean }) {
    const ids = [...new Set(userIds)];
    if (!ids.length) return [];
    const db = options?.tx ?? this.db;
    const table = accessTable[kind];
    const query = db
      .select({ id: channels.id, name: channels.name })
      .from(channels)
      .where(
        and(
          accessChannel(kind),
          sql`(${db
            .select({ total: count() })
            .from(table)
            .where(and(eq(table.channelId, channels.id), inArray(table.userId, ids)))}) = ${ids.length}`,
        ),
      )
      .orderBy(asc(channels.name), asc(channels.id));
    return options?.lock ? query.for('share') : query;
  }

  /** 在事务内批量写入缺失的非公开渠道授权或公开渠道屏蔽，返回新增记录的用户标识。 */
  async addAccess(tx: Transaction, kind: ChannelAccessKind, userIds: string[], channelIds: string[]) {
    if (!userIds.length || !channelIds.length) return [];
    const table = accessTable[kind];
    const rows = await tx
      .insert(table)
      .values(userIds.flatMap((userId) => channelIds.map((channelId) => ({ userId, channelId }))))
      .onConflictDoNothing()
      .returning({ userId: table.userId });
    return rows.map((row) => row.userId);
  }

  /** 在事务内校验并共享锁定目标渠道，为指定用户批量授予/撤销非公开渠道，或屏蔽/解除屏蔽公开渠道。 */
  async setUsersAccess(
    tx: Transaction,
    kind: ChannelAccessKind,
    userIds: string[],
    channelIds: string[],
    enabled: boolean,
  ) {
    const ids = [...new Set(channelIds)].sort();
    const locked = ids.length
      ? await tx
          .select({ id: channels.id })
          .from(channels)
          .where(and(inArray(channels.id, ids), accessChannel(kind)))
          .orderBy(asc(channels.id))
          .for('share')
      : [];
    if (locked.length !== ids.length)
      throw new AppError('bad_request', kind === 'grant' ? '渠道不存在或已公开' : '渠道不存在或未公开');
    const table = accessTable[kind];
    let affected: string[] = [];
    if (enabled) affected = await this.addAccess(tx, kind, userIds, ids);
    else if (userIds.length && ids.length)
      affected = (
        await tx
          .delete(table)
          .where(and(inArray(table.userId, userIds), inArray(table.channelId, ids)))
          .returning({ userId: table.userId })
      ).map((row) => row.userId);
    return { channelIds: ids, affectedUsers: [...new Set(affected)] };
  }
}

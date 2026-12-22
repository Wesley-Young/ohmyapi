import { imageEndpoints } from '@ohmyapi/protocols';
import { and, type Column, eq, gt, isNull, like, or, sql } from 'drizzle-orm';
import type { PgSelect } from 'drizzle-orm/pg-core';

import { type CreatedCursor, pageSize } from '../../core/pagination.ts';
import {
  apiKeys,
  channelEndpointFor,
  type channelEndpoints,
  channels,
  effectiveChannelEndpoints,
  models,
  subscriptionAccounts,
  users,
} from './schema/index.ts';

// ---- 可用性条件：软删除、启用状态与有效期 ----

export const activeUser = () => and(eq(users.status, 'active'), isNull(users.deletedAt));

/** 未吊销、未删除且未过期的 API Key。 */
export const activeApiKey = () =>
  and(
    isNull(apiKeys.revokedAt),
    isNull(apiKeys.deletedAt),
    or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date())),
  );

export const activeChannel = () => and(eq(channels.enabled, true), isNull(channels.deletedAt));

const imageChannelEndpoints = sql.join(
  [...new Set(imageEndpoints.map(channelEndpointFor))].map((item) => sql`${item}`),
  sql`, `,
);

export const compatibleModelEndpoint = (
  endpoint:
    | typeof effectiveChannelEndpoints.endpoint
    | typeof channelEndpoints.endpoint = effectiveChannelEndpoints.endpoint,
) => sql`(${models.outputKind} = 'image') = (${endpoint} in (${imageChannelEndpoints}))`;

export const activeModel = () => and(eq(models.enabled, true), isNull(models.deletedAt));

/** 非订阅渠道，或绑定的订阅账号已启用、未删除且没有错误。 */
export function availableSubscription() {
  return sql`(${channels.type} <> 'subscription' or exists (
    select 1 from ${subscriptionAccounts}
    where ${subscriptionAccounts.id} = ${channels.subscriptionAccountId}
      and ${subscriptionAccounts.enabled} = true
      and ${subscriptionAccounts.deletedAt} is null
      and ${subscriptionAccounts.errorCode} is null
  ))`;
}

// ---- 列表查询 ----

/** 按页读取，多取一条用于判断是否还有下一页；配合 core/pagination 的 toPage 使用。 */
export function paginate<T extends PgSelect>(query: T, page: number) {
  return query.limit(pageSize + 1).offset(page * pageSize);
}

/** 游标中记录的创建时间，以文本读取以保留微秒精度。 */
export const createdPosition = (createdAt: Column) => sql<string>`${createdAt}::text`;

/** 按（创建时间, id）倒序排列时，位于游标之后的行。 */
export function createdBefore(createdAt: Column, id: Column, cursor: CreatedCursor | undefined) {
  return cursor ? sql`(${createdAt}, ${id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : undefined;
}

/** 包含匹配；转义 LIKE 通配符，空字符串不加条件。 */
export function containsText(column: Column, search: string) {
  return search
    ? like(column, `%${search.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`)
    : undefined;
}

const channelNameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

/** 面向用户的渠道排序：公开渠道优先，组内按名称自然顺序排列。 */
export function compareUserChannels(
  a: { id: string; name: string; isPublic: boolean },
  b: { id: string; name: string; isPublic: boolean },
) {
  return (
    Number(b.isPublic) - Number(a.isPublic) || channelNameCollator.compare(a.name, b.name) || a.id.localeCompare(b.id)
  );
}

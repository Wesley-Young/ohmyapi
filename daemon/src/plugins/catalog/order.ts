import type { channels } from '../database/schema/index.ts';

const channelTypeOrder = {
  aggregate: 0,
  api: 1,
  subscription: 2,
} satisfies Record<(typeof channels.$inferSelect)['type'], number>;

type OrderedChannel = {
  id: string;
  name: string;
  type: keyof typeof channelTypeOrder;
  enabled: boolean;
  subscription?: { errorCode: string | null } | null;
};

type UserOrderedChannel = {
  id: string;
  name: string;
  isPublic: boolean;
};

const channelNameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

/** 渠道列表的统一排序：需要重新授权的渠道在前，其次启用优先、按类型分组，名称按自然顺序排列。 */
export function compareChannels(a: OrderedChannel, b: OrderedChannel) {
  return (
    Number(!a.subscription?.errorCode) - Number(!b.subscription?.errorCode) ||
    Number(b.enabled) - Number(a.enabled) ||
    channelTypeOrder[a.type] - channelTypeOrder[b.type] ||
    a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) ||
    a.id.localeCompare(b.id)
  );
}

/** 面向用户的渠道排序：公开渠道优先，组内按名称自然顺序排列。 */
export function compareUserChannels(a: UserOrderedChannel, b: UserOrderedChannel) {
  return (
    Number(b.isPublic) - Number(a.isPublic) || channelNameCollator.compare(a.name, b.name) || a.id.localeCompare(b.id)
  );
}

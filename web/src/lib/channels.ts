import type { RouterOutputs } from '@ohmyapi/daemon/trpc';

import { type ChannelHealthSummary, formatAvailabilityRate } from './channel-health';
import { localDateTime } from './format';
import { ppmToPercent } from './moderation';

/** 渠道类型，与后端定义保持一致。 */
export type ChannelType = RouterOutputs['admin']['catalog']['list']['channels'][number]['type'];

export const channelTypeLabels = {
  api: 'API 渠道',
  subscription: '订阅渠道',
  aggregate: '聚合渠道',
} satisfies Record<ChannelType, string>;

export type CatalogChannel = RouterOutputs['admin']['catalog']['list']['channels'][number];
export type ResponsesWebsocketMode = CatalogChannel['responsesWebsocketMode'];
export const responsesWebsocketModeLabels = {
  off: '关闭',
  passthrough: '直通透传',
} satisfies Record<ResponsesWebsocketMode, string>;
export type ResponsesRequestCompression = CatalogChannel['responsesRequestCompression'];
export const responsesRequestCompressionLabels = {
  off: '关闭',
  zstd: 'zstd',
} satisfies Record<ResponsesRequestCompression, string>;
export type ChannelStatus = { color: string; label: string };
export type ChannelNotice = { key: string; tone: 'red' | 'orange'; text: string };
export type ResolvedMember = { channel: CatalogChannel; priority: number; weight: number };
export type ChannelTableKind = 'api' | 'subscription';
export type ChannelDefaultAggregate = { id: string; priority: number; weight: number };
export type ChannelCloneOptions = {
  sourceAggregateId?: string;
  defaultAggregates?: ChannelDefaultAggregate[];
};
export type MemberRouting = {
  priority?: {
    value: number;
    tier: 'top' | 'middle' | 'bottom';
  };
  weight?: {
    value: number;
    total: number;
    sharePercent: number;
  };
  tierBoundary?: boolean;
};

const channelNameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

export function compareChannelNames(a: string, b: string) {
  return channelNameCollator.compare(a, b);
}

/** 面向用户的渠道排序：公开渠道优先，组内按名称自然顺序排列。 */
export function compareUserChannels(
  a: { id: string; name: string; isPublic: boolean },
  b: { id: string; name: string; isPublic: boolean },
) {
  return (
    Number(b.isPublic) - Number(a.isPublic) || channelNameCollator.compare(a.name, b.name) || a.id.localeCompare(b.id)
  );
}

export const coolingDown = (until: string | null) => !!until && Date.parse(until) > Date.now();

export function subscriptionErrorLabel(code: string) {
  if (code === 'subscription_api_key_invalid') return '请更换 API Key';
  return code === 'subscription_refresh_uncertain' ? '需重新导入凭据' : '需要重新授权';
}

const subscriptionNoticeReasonCodes = new Set([
  'subscription_reauth_required',
  'subscription_cooldown',
  'subscription_model_cooldown',
]);

/** 渠道的健康状态，以类型图标上的状态点表示。 */
export function channelStatus(c: CatalogChannel, health?: ChannelHealthSummary): ChannelStatus {
  if (!c.enabled) return { color: 'fg.subtle', label: '已禁用' };
  const sub = c.subscription;
  if (sub?.errorCode)
    return {
      color: 'red.500',
      label: subscriptionErrorLabel(sub.errorCode),
    };
  if (health?.status === 'unhealthy') {
    const primary = health.reasons.find((r) => r.severity === 'error') ?? health.reasons[0];
    return {
      color: 'red.500',
      label: primary?.message ?? '渠道异常',
    };
  }
  if (sub && (coolingDown(sub.cooldownUntil) || Object.values(sub.modelCooldowns).some(coolingDown)))
    return { color: 'orange.400', label: '冷却中' };
  if (health?.status === 'degraded') {
    const primary = health.reasons[0];
    return {
      color: 'orange.400',
      label: primary?.message ?? '渠道亚健康',
    };
  }
  if (health?.status === 'healthy' && health.metrics.availabilityRate !== null) {
    return {
      color: 'green.500',
      label: `健康 · 近 ${health.metrics.windowMinutes} 分钟可用率 ${formatAvailabilityRate(health.metrics.availabilityRate)}`,
    };
  }
  return { color: 'green.500', label: '已启用' };
}

/** 聚合渠道的综合健康状态：结合自身启用状态与子渠道状态。 */
export function aggregateStatus(
  c: CatalogChannel,
  members: readonly ResolvedMember[],
  healthByChannel?: ReadonlyMap<string, ChannelHealthSummary>,
): ChannelStatus {
  if (!c.enabled) return { color: 'fg.subtle', label: '已禁用' };
  if (!members.length) return { color: 'fg.subtle', label: '无子渠道' };
  if (members.length === 1) {
    const member = members[0].channel;
    if (!member.enabled) return { color: 'fg.subtle', label: `上游「${member.name}」已禁用` };
    return channelStatus(member, healthByChannel?.get(member.id));
  }
  const enabledMembers = members.filter(({ channel }) => channel.enabled);
  if (!enabledMembers.length) return { color: 'fg.subtle', label: '全部子渠道已禁用' };
  const statuses = enabledMembers.map(({ channel }) => channelStatus(channel, healthByChannel?.get(channel.id)));
  const errors = statuses.filter((s) => s.color === 'red.500').length;
  const warnings = statuses.filter((s) => s.color === 'orange.400').length;
  if (errors === enabledMembers.length) return { color: 'red.500', label: '全部启用子渠道异常' };
  if (errors > 0) return { color: 'orange.400', label: `${errors} 个子渠道异常` };
  if (warnings === enabledMembers.length) return { color: 'orange.400', label: '全部启用子渠道亚健康或冷却中' };
  if (warnings > 0) return { color: 'orange.400', label: `${warnings} 个子渠道亚健康或冷却中` };
  return { color: 'green.500', label: `${enabledMembers.length}/${members.length} 个子渠道可用` };
}

/** 需要处理的异常，以通栏提示显示在行下方。 */
export function channelNotices(c: CatalogChannel, health?: ChannelHealthSummary): ChannelNotice[] {
  const notices: ChannelNotice[] = [];
  const sub = c.subscription;
  if (sub) {
    if (sub.errorCode)
      notices.push({
        key: 'error',
        tone: 'red',
        text: subscriptionErrorLabel(sub.errorCode),
      });
    if (sub.cooldownUntil && coolingDown(sub.cooldownUntil))
      notices.push({ key: 'cooldown', tone: 'orange', text: `限流冷却中，${localDateTime(sub.cooldownUntil)} 恢复` });
    for (const [model, until] of Object.entries(sub.modelCooldowns))
      if (coolingDown(until))
        notices.push({ key: `model:${model}`, tone: 'orange', text: `${model} 冷却中，${localDateTime(until)} 恢复` });
  }
  if (c.enabled && health && (health.status === 'degraded' || health.status === 'unhealthy')) {
    for (const reason of health.reasons) {
      if (subscriptionNoticeReasonCodes.has(reason.code)) continue;
      notices.push({
        key: `health:${reason.code}`,
        tone: reason.severity === 'error' ? 'red' : 'orange',
        text: reason.message,
      });
    }
  }
  return notices;
}

/** 子渠道按优先级从高到低分档。 */
export function memberTiers(members: readonly ResolvedMember[]): ResolvedMember[][] {
  return [...new Set(members.map((member) => member.priority))]
    .sort((a, b) => b - a)
    .map((priority) => members.filter((member) => member.priority === priority));
}

/** 按对外入口（聚合渠道与直接公开渠道）与未编组内部上游分组，并统计每个底层渠道被聚合引用的关系。 */
export function organizeChannels(channels: readonly CatalogChannel[]) {
  const byId = new Map(channels.map((c) => [c.id, c]));
  const referencedBy = new Map<string, CatalogChannel[]>();
  for (const channel of channels) {
    if (channel.type !== 'aggregate') continue;
    for (const member of channel.members) {
      if (!byId.has(member.channelId)) continue;
      const list = referencedBy.get(member.channelId);
      if (list) list.push(channel);
      else referencedBy.set(member.channelId, [channel]);
    }
  }
  const exposed: CatalogChannel[] = [];
  const ungrouped: CatalogChannel[] = [];
  for (const channel of channels) {
    if (channel.type === 'aggregate' || channel.isPublic) {
      exposed.push(channel);
    } else if (!referencedBy.has(channel.id)) {
      ungrouped.push(channel);
    }
  }
  const resolveMembers = (channel: CatalogChannel): ResolvedMember[] =>
    channel.members.flatMap((member) => {
      const target = byId.get(member.channelId);
      return target ? [{ channel: target, priority: member.priority, weight: member.weight }] : [];
    });
  return { byId, referencedBy, exposed, ungrouped, resolveMembers };
}

/** 精确累加十进制金额字符串，避免浮点误差。 */
export function sumDecimalStrings(values: readonly string[]): string {
  if (!values.length) return '0';
  let scale = 0;
  const parts = values.map((raw) => {
    const trimmed = raw.trim();
    const negative = trimmed.startsWith('-');
    const unsigned = negative ? trimmed.slice(1) : trimmed;
    const [intPart = '0', fracPart = ''] = unsigned.split('.');
    scale = Math.max(scale, fracPart.length);
    return { negative, intPart: intPart || '0', fracPart };
  });
  let total = 0n;
  for (const { negative, intPart, fracPart } of parts) {
    const digits = `${intPart}${fracPart.padEnd(scale, '0')}`;
    const amount = BigInt(digits || '0');
    total += negative ? -amount : amount;
  }
  const sign = total < 0n ? '-' : '';
  const abs = total < 0n ? -total : total;
  if (scale === 0) return `${sign}${abs.toString()}`;
  const padded = abs.toString().padStart(scale + 1, '0');
  return `${sign}${padded.slice(0, -scale)}.${padded.slice(-scale)}`;
}

/** 根据底层资源性质归类渠道所在的同构表（API 消费表或订阅额度表）。 */
export function channelTableKind(
  c: CatalogChannel,
  resolveMembers: (c: CatalogChannel) => ResolvedMember[],
): ChannelTableKind {
  if (c.type === 'subscription') return 'subscription';
  if (c.type === 'api') return 'api';
  return resolveMembers(c).some((m) => Boolean(m.channel.subscription)) ? 'subscription' : 'api';
}

/** 构造渠道内容审计配置的简短摘要，未启用审计时返回 null。 */
export function channelModerationSummary(moderation: CatalogChannel['moderation']): string | null {
  const { samplePpm, dailyFloor, includeOutput } = moderation;
  if (samplePpm <= 0 && dailyFloor <= 0) return null;
  return [
    samplePpm > 0 && `抽样 ${ppmToPercent(samplePpm)}%`,
    dailyFloor > 0 && `每用户每天保底 ${dailyFloor} 个 session`,
    includeOutput && '含模型输出',
  ]
    .filter(Boolean)
    .join('，');
}

/** 判断渠道或其子渠道是否命中搜索关键字。 */
export function matchesChannelQuery(
  channel: CatalogChannel,
  members: readonly ResolvedMember[],
  query: string,
): boolean {
  if (!query) return true;
  const hit = (c: CatalogChannel) =>
    c.name.toLowerCase().includes(query) ||
    (c.description?.toLowerCase().includes(query) ?? false) ||
    (c.baseUrl?.toLowerCase().includes(query) ?? false) ||
    (c.subscription?.email?.toLowerCase().includes(query) ?? false);
  return hit(channel) || members.some(({ channel: m }) => hit(m));
}

/** 判断渠道或其任一子渠道是否存在需要关注的异常提示。 */
export function channelHasIssue(
  channel: CatalogChannel,
  members: readonly ResolvedMember[],
  healthByChannel: ReadonlyMap<string, ChannelHealthSummary>,
): boolean {
  if (channelNotices(channel, healthByChannel.get(channel.id)).length > 0) return true;
  return members.some(({ channel: m }) => channelNotices(m, healthByChannel.get(m.id)).length > 0);
}

/** 计算聚合池内按优先级分档排序后的子渠道及其调度展示元数据。 */
export function resolveMemberRoutings(
  members: readonly ResolvedMember[],
): { member: ResolvedMember; routing: MemberRouting }[] {
  const tiers = memberTiers(members);
  return tiers.flatMap((tier, tierIndex) => {
    const tierTotalWeight = tier.reduce((sum, item) => sum + item.weight, 0);
    const tierLevel = tierIndex === 0 ? 'top' : tierIndex === tiers.length - 1 ? 'bottom' : 'middle';
    return tier.map((member, memberIndex) => ({
      member,
      routing: {
        priority: tiers.length > 1 ? { value: member.priority, tier: tierLevel } : undefined,
        weight:
          tier.length > 1
            ? {
                value: member.weight,
                total: tierTotalWeight,
                sharePercent: tierTotalWeight > 0 ? (member.weight / tierTotalWeight) * 100 : 100 / tier.length,
              }
            : undefined,
        tierBoundary: tierIndex > 0 && memberIndex === 0,
      },
    }));
  });
}

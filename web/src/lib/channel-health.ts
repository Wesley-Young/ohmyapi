import type { RouterOutputs } from '@ohmyapi/daemon/trpc';

export type ChannelHealthSummaryResponse = RouterOutputs['admin']['channelHealth']['summary'];
export type ChannelHealthSummary = ChannelHealthSummaryResponse['items'][number];
export type ChannelHealthDetail = RouterOutputs['admin']['channelHealth']['detail'];
export type ChannelHealthEvent = RouterOutputs['admin']['channelHealth']['events']['items'][number];
export type ChannelHealthStatus = ChannelHealthSummary['status'];
export type ChannelHealthDimension = ChannelHealthEvent['dimension'];
export type ChannelHealthSource = ChannelHealthEvent['source'];
export type ChannelHealthReason = ChannelHealthSummary['reasons'][number];
export type ChannelHealthRange = ChannelHealthDetail['range'];
export type ChannelBreakerState = NonNullable<ChannelHealthSummary['breaker']>;

export const healthStatusLabels = {
  healthy: '健康',
  degraded: '亚健康',
  unhealthy: '异常',
  idle: '暂无流量',
} satisfies Record<ChannelHealthStatus, string>;

export const healthStatusColors = {
  healthy: 'green.500',
  degraded: 'orange.400',
  unhealthy: 'red.500',
  idle: 'fg.subtle',
} satisfies Record<ChannelHealthStatus, string>;

export const healthDimensionLabels = {
  availability: '可用性',
  quality: '质量校验',
} satisfies Record<ChannelHealthDimension, string>;

export const healthSourceLabels = {
  traffic: '实时流量',
  breaker: '熔断器',
  subscription: '订阅状态',
  probe: '主动拨测',
} satisfies Record<ChannelHealthSource, string>;

export const breakerStateLabels = {
  closed: '正常',
  open: '熔断中',
  half_open: '试探中',
} satisfies Record<ChannelBreakerState['state'], string>;

export const healthRangeLabels = {
  '1h': '近 1 小时',
  '24h': '近 24 小时',
  '7d': '近 7 天',
} satisfies Record<ChannelHealthRange, string>;

export function formatAvailabilityRate(rate: number | null) {
  if (rate === null) return '—';
  const percent = rate * 100;
  if (percent >= 99.95) return '100%';
  if (percent <= 0) return '0%';
  return `${percent.toFixed(percent >= 99 ? 2 : 1)}%`;
}

export function formatCacheHitRate(rate: number | null) {
  if (rate === null) return '—';
  const percent = rate * 100;
  if (percent >= 99.95) return '100%';
  if (percent <= 0) return '0%';
  return `${percent.toFixed(1)}%`;
}

export function formatLatencyMs(ms: number | null) {
  if (ms === null) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)}s`;
}

export type CacheQualitySummary = {
  windowMinutes: number;
  baselineHours: number;
  currentRate: number;
  baselineRate: number;
  dropRatio: number;
  penalty: number;
};

export function readCacheQuality(extensions: Record<string, unknown> | undefined): CacheQualitySummary | null {
  const raw = extensions?.cache;
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.windowMinutes !== 'number' ||
    typeof record.baselineHours !== 'number' ||
    typeof record.currentRate !== 'number' ||
    typeof record.baselineRate !== 'number' ||
    typeof record.dropRatio !== 'number' ||
    typeof record.penalty !== 'number'
  ) {
    return null;
  }
  return {
    windowMinutes: record.windowMinutes,
    baselineHours: record.baselineHours,
    currentRate: record.currentRate,
    baselineRate: record.baselineRate,
    dropRatio: record.dropRatio,
    penalty: record.penalty,
  };
}

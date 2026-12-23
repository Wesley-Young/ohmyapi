import { Box, Button, Collapsible, Grid, Heading, HStack, Input, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, CheckCheck, ChevronRight, CornerDownRight, Eye } from 'lucide-react';
import { type MouseEvent, type ReactNode, useMemo, useState } from 'react';

import { ChannelHealthDialog, HealthStatusLabel } from '../components/channel-health-dialog';
import { ChannelTypeIcon, StatusDot } from '../components/channel-icon';
import { IconButton } from '../components/icon-button';
import { ErrorText, Loading, NameAction, PageControls, Title } from '../components/ui';
import { ViewSwitch } from '../components/view-switch';
import { refreshChannelHealth } from '../lib/cache';
import {
  type ChannelHealthStatus,
  type ChannelHealthSummary,
  formatAvailabilityRate,
  formatCacheHitRate,
  formatLatencyMs,
  healthDimensionLabels,
  healthSourceLabels,
  healthStatusLabels,
  readCacheQuality,
} from '../lib/channel-health';
import {
  type CatalogChannel,
  channelTypeLabels,
  compareChannelNames,
  memberTiers,
  organizeChannels,
  type ResolvedMember,
} from '../lib/channels';
import { compactCount, formError, localDateTime } from '../lib/format';
import { textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';

type Tab = 'overview' | 'alerts' | 'all';
type HealthMap = ReadonlyMap<string, ChannelHealthSummary>;

const overviewOuterColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 1fr) auto 44px',
};
const overviewOuterAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const overviewMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: '88px 68px 64px 72px 72px 84px 52px',
  xl: '96px 76px 72px 80px 80px 88px 56px',
};

const eventOuterColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 1.2fr) minmax(0, 2.8fr) 76px',
};
const eventOuterAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const eventMetricColumns = {
  base: 'minmax(0, 1fr)',
  sm: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(160px, 1fr) minmax(0, 1.6fr) 92px',
};

const statusOrder: Record<ChannelHealthStatus, number> = {
  unhealthy: 0,
  degraded: 1,
  healthy: 2,
  idle: 3,
};

const interactiveTargetSelector = 'button, a, input, label, [role="menuitem"], [role="menu"]';
function isInteractiveTarget(event: MouseEvent) {
  return event.target instanceof Element && Boolean(event.target.closest(interactiveTargetSelector));
}

function ExpandChevron({ expanded, size = 14 }: { expanded: boolean; size?: number }) {
  return (
    <Box
      as="span"
      display="inline-flex"
      transform={expanded ? 'rotate(90deg)' : 'rotate(0deg)'}
      transition="transform 0.18s ease"
      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
    >
      <ChevronRight size={size} aria-hidden="true" />
    </Box>
  );
}

function compareHealthChannels(a: CatalogChannel, b: CatalogChannel, healthByChannel: HealthMap) {
  if (a.enabled !== b.enabled) return Number(b.enabled) - Number(a.enabled);
  const statusA = healthByChannel.get(a.id)?.status ?? 'idle';
  const statusB = healthByChannel.get(b.id)?.status ?? 'idle';
  const orderDiff = statusOrder[statusA] - statusOrder[statusB];
  if (orderDiff !== 0) return orderDiff;
  return compareChannelNames(a.name, b.name) || a.id.localeCompare(b.id);
}

function matchesQuery(channel: CatalogChannel, members: readonly ResolvedMember[], query: string) {
  if (!query) return true;
  const hit = (c: CatalogChannel) =>
    c.name.toLowerCase().includes(query) ||
    (c.baseUrl?.toLowerCase().includes(query) ?? false) ||
    (c.subscription?.email?.toLowerCase().includes(query) ?? false);
  return hit(channel) || members.some(({ channel: member }) => hit(member));
}

function isAbnormalStatus(status: ChannelHealthStatus | undefined) {
  return status === 'unhealthy' || status === 'degraded';
}

function hasAbnormalHealth(channel: CatalogChannel, members: readonly ResolvedMember[], healthByChannel: HealthMap) {
  if (isAbnormalStatus(healthByChannel.get(channel.id)?.status)) return true;
  return members.some(({ channel: member }) => isAbnormalStatus(healthByChannel.get(member.id)?.status));
}

/** 健康概览行外壳：统一桌面列对齐、窄屏折排与聚合子行缩进引导线。 */
function HealthRowFrame({
  channel,
  health,
  identity,
  indented = false,
  tierBoundary = false,
  onRowClick,
  onInspect,
}: {
  channel: CatalogChannel;
  health?: ChannelHealthSummary;
  identity: ReactNode;
  indented?: boolean;
  tierBoundary?: boolean;
  onRowClick: () => void;
  onInspect: (target: { id: string; name: string }) => void;
}) {
  const rowBg = indented ? (channel.enabled ? 'bg.nested' : 'bg.muted') : channel.enabled ? 'bg.panel' : 'bg.subtle';
  const metrics = health?.metrics;
  const status = health?.status ?? 'idle';
  const cacheQuality = readCacheQuality(health?.extensions);
  const hasCacheDrop = health?.reasons.some((reason) => reason.code === 'cache_hit_rate_drop') ?? false;
  const cacheTitle = (() => {
    const parts: string[] = [];
    if (metrics && metrics.cacheSampleCount > 0) {
      parts.push(
        `缓存读取 ${compactCount(metrics.cacheReadTokens)} / 上下文 ${compactCount(metrics.cacheContextTokens)}（${metrics.cacheSampleCount.toLocaleString()} 次采样）`,
      );
    }
    if (cacheQuality) {
      const penaltyText = cacheQuality.penalty > 0 ? `，扣 ${cacheQuality.penalty} 分` : '';
      parts.push(
        `近 ${cacheQuality.windowMinutes}m ${formatCacheHitRate(cacheQuality.currentRate)} / ${cacheQuality.baselineHours}h 基线 ${formatCacheHitRate(cacheQuality.baselineRate)}${penaltyText}`,
      );
    }
    return parts.length > 0 ? parts.join('；') : undefined;
  })();
  return (
    <Box
      as="article"
      aria-label={channel.name}
      bg={rowBg}
      borderTopWidth="1px"
      borderColor={tierBoundary ? 'border.emphasized' : 'border.muted'}
      _first={indented ? undefined : { borderTopWidth: '0' }}
      transition="background-color 0.15s ease"
      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
      _hover={{ bg: channel.enabled ? 'bg.subtle' : undefined }}
    >
      <Grid
        templateColumns={overviewOuterColumns}
        templateAreas={overviewOuterAreas}
        columnGap={{ base: '3', xl: '5' }}
        rowGap="2.5"
        ps={indented ? { base: '3', xl: '3.5' } : { base: '3.5', xl: '4' }}
        pe={{ base: '3.5', xl: '4' }}
        py={indented ? '2' : '2.5'}
        alignItems="center"
        borderLeftWidth={indented ? '2px' : undefined}
        borderLeftColor={indented ? 'border' : undefined}
        cursor="pointer"
        onClick={(event) => {
          if (!isInteractiveTarget(event)) onRowClick();
        }}
      >
        <Box gridArea="identity" minW="0" ps={indented ? { base: '3', lg: '4' } : undefined}>
          {identity}
        </Box>

        <Grid
          gridArea="metrics"
          templateColumns={overviewMetricColumns}
          columnGap={{ base: '3', lg: '2.5', xl: '3.5' }}
          rowGap="2"
          alignItems="center"
          minW="0"
        >
          <Box>
            {channel.enabled ? (
              <HealthStatusLabel status={status} />
            ) : (
              <HStack as="span" gap="1.5" fontSize="sm" color="fg.subtle" whiteSpace="nowrap">
                <StatusDot color="fg.subtle" ring="transparent" />
                <Text as="span">已停用</Text>
              </HStack>
            )}
          </Box>

          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
              可用率
            </Text>
            <Text
              fontSize="sm"
              fontWeight="500"
              fontVariantNumeric="tabular-nums"
              color={
                metrics?.availabilityRate !== null &&
                metrics?.availabilityRate !== undefined &&
                metrics.availabilityRate < 0.85
                  ? 'fg.error'
                  : textColor
              }
            >
              {formatAvailabilityRate(metrics?.availabilityRate ?? null)}
            </Text>
          </HStack>

          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
              缓存率
            </Text>
            <Text
              fontSize="sm"
              fontWeight={hasCacheDrop ? '500' : undefined}
              color={hasCacheDrop ? 'orange.fg' : 'fg.muted'}
              fontVariantNumeric="tabular-nums"
              title={cacheTitle}
            >
              {formatCacheHitRate(metrics?.cacheHitRate ?? null)}
            </Text>
          </HStack>

          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
              P50 TTFT
            </Text>
            <Text fontSize="sm" color="fg.muted" fontVariantNumeric="tabular-nums">
              {formatLatencyMs(metrics?.p50TtftMs ?? null)}
            </Text>
          </HStack>

          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
              P95 TTFT
            </Text>
            <Text fontSize="sm" color="fg.muted" fontVariantNumeric="tabular-nums">
              {formatLatencyMs(metrics?.p95TtftMs ?? null)}
            </Text>
          </HStack>

          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
              故障 / 有效
            </Text>
            <Text
              fontSize="sm"
              fontVariantNumeric="tabular-nums"
              color={metrics && metrics.faultCount > 0 ? 'fg.error' : 'fg.muted'}
            >
              {metrics ? `${metrics.faultCount} / ${metrics.effectiveAttempts}` : '—'}
            </Text>
          </HStack>

          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
              健康分
            </Text>
            <Text fontSize="sm" fontWeight="500" color={textColor} fontVariantNumeric="tabular-nums">
              {health?.score !== null && health?.score !== undefined ? health.score : '—'}
            </Text>
          </HStack>
        </Grid>

        <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }}>
          <IconButton
            size="sm"
            variant="ghost"
            aria-label={`查看「${channel.name}」健康详情`}
            aria-haspopup="dialog"
            onClick={() => onInspect({ id: channel.id, name: channel.name })}
          >
            <Eye size={16} aria-hidden="true" />
          </IconButton>
        </HStack>
      </Grid>
    </Box>
  );
}

/** 单个底层渠道健康行（独立公开渠道、未编组上游或聚合池展开后的子行）。 */
function LeafHealthRow({
  channel,
  health,
  indented = false,
  tierBoundary = false,
  priority,
  onInspect,
}: {
  channel: CatalogChannel;
  health?: ChannelHealthSummary;
  indented?: boolean;
  tierBoundary?: boolean;
  priority?: number;
  onInspect: (target: { id: string; name: string }) => void;
}) {
  const primaryReason = health?.reasons[0]?.message;
  const openDetail = () => onInspect({ id: channel.id, name: channel.name });
  return (
    <HealthRowFrame
      channel={channel}
      health={health}
      indented={indented}
      tierBoundary={tierBoundary}
      onRowClick={openDetail}
      onInspect={onInspect}
      identity={
        <Stack gap="0.5" minW="0">
          <HStack gap="2" minW="0">
            <ChannelTypeIcon channel={channel} />
            <NameAction
              aria-haspopup="dialog"
              fontSize="sm"
              fontWeight={indented ? '500' : '600'}
              color={channel.enabled ? textColor : 'fg.muted'}
              flexShrink="1"
              onClick={openDetail}
            >
              <Text as="span" truncate>
                {channel.name}
              </Text>
            </NameAction>
            <Text as="span" fontSize="xs" color="fg.subtle" flexShrink="0">
              {channelTypeLabels[channel.type]}
            </Text>
            {priority !== undefined && (
              <Text
                as="span"
                fontSize="xs"
                fontFamily="mono"
                fontVariantNumeric="tabular-nums"
                color="fg.muted"
                flexShrink="0"
              >
                P{priority}
              </Text>
            )}
          </HStack>
          {primaryReason && (
            <Text
              fontSize="xs"
              color={health?.status === 'unhealthy' ? 'fg.error' : 'orange.fg'}
              ps="6"
              truncate
              title={primaryReason}
            >
              {primaryReason}
            </Text>
          )}
        </Stack>
      }
    />
  );
}

/** 1:1 别名聚合行：主行呈现聚合渠道健康度，次行关联唯一上游并可直接查看上游详情。 */
function AliasAggregateHealthRow({
  aggregate,
  member,
  healthByChannel,
  onInspect,
}: {
  aggregate: CatalogChannel;
  member: ResolvedMember;
  healthByChannel: HealthMap;
  onInspect: (target: { id: string; name: string }) => void;
}) {
  const upstream = member.channel;
  const aggregateHealth = healthByChannel.get(aggregate.id);
  const upstreamHealth = healthByChannel.get(upstream.id);
  const primaryReason =
    aggregate.enabled && upstream.enabled
      ? (upstreamHealth?.reasons[0]?.message ?? aggregateHealth?.reasons[0]?.message)
      : aggregateHealth?.reasons[0]?.message;
  const openAggregate = () => onInspect({ id: aggregate.id, name: aggregate.name });
  return (
    <HealthRowFrame
      channel={aggregate}
      health={aggregateHealth}
      onRowClick={openAggregate}
      onInspect={onInspect}
      identity={
        <Stack gap="0.5" minW="0">
          <HStack gap="2" minW="0">
            <ChannelTypeIcon channel={upstream} />
            <NameAction
              aria-haspopup="dialog"
              fontSize="sm"
              fontWeight="600"
              color={aggregate.enabled ? textColor : 'fg.muted'}
              flexShrink="1"
              onClick={openAggregate}
            >
              <Text as="span" truncate>
                {aggregate.name}
              </Text>
            </NameAction>
          </HStack>
          <HStack gap="2" minW="0" fontSize="xs" color="fg.muted" ps="6">
            <HStack gap="1.5" minW="0" flexShrink="1">
              <CornerDownRight size={12} aria-hidden="true" style={{ flexShrink: 0, opacity: 0.6 }} />
              <NameAction
                aria-label={`查看上游渠道「${upstream.name}」健康详情`}
                aria-haspopup="dialog"
                fontSize="xs"
                fontWeight="400"
                whiteSpace="nowrap"
                color={upstream.enabled ? 'fg.muted' : 'fg.subtle'}
                onClick={() => onInspect({ id: upstream.id, name: upstream.name })}
              >
                <Text as="span" truncate>
                  {upstream.name}
                </Text>
              </NameAction>
            </HStack>
            <Text as="span" color="fg.subtle" flexShrink="0" whiteSpace="nowrap">
              {channelTypeLabels[upstream.type]}
            </Text>
            {!upstream.enabled && (
              <Text as="span" color="fg.subtle" flexShrink="0" whiteSpace="nowrap">
                （已停用）
              </Text>
            )}
          </HStack>
          {primaryReason && (
            <Text
              fontSize="xs"
              color={aggregateHealth?.status === 'unhealthy' ? 'fg.error' : 'orange.fg'}
              ps="6"
              truncate
              title={primaryReason}
            >
              {primaryReason}
            </Text>
          )}
        </Stack>
      }
    />
  );
}

/** 1:N 聚合池健康行（含空聚合）：主行展示聚合健康汇总，点击行或箭头展开各子渠道健康明细。 */
function PoolAggregateHealthRow({
  aggregate,
  members,
  healthByChannel,
  expanded,
  onToggle,
  onInspect,
}: {
  aggregate: CatalogChannel;
  members: readonly ResolvedMember[];
  healthByChannel: HealthMap;
  expanded: boolean;
  onToggle: () => void;
  onInspect: (target: { id: string; name: string }) => void;
}) {
  const aggregateHealth = healthByChannel.get(aggregate.id);
  const tiers = memberTiers(members).map((tier) =>
    [...tier].sort((a, b) => compareHealthChannels(a.channel, b.channel, healthByChannel)),
  );
  const memberChannels = members.map((item) => item.channel);
  const enabledCount = memberChannels.filter((item) => item.enabled).length;
  const previewNames = memberChannels.map((item) => item.name).join('、');
  const primaryReason = aggregateHealth?.reasons[0]?.message;
  const openAggregate = () => onInspect({ id: aggregate.id, name: aggregate.name });

  return (
    <>
      <HealthRowFrame
        channel={aggregate}
        health={aggregateHealth}
        onRowClick={members.length > 0 ? onToggle : openAggregate}
        onInspect={onInspect}
        identity={
          <Stack gap="0.5" minW="0">
            <HStack gap="1.5" minW="0">
              {members.length > 0 && (
                <IconButton
                  aria-label={expanded ? `收起「${aggregate.name}」的子渠道` : `展开「${aggregate.name}」的子渠道`}
                  aria-expanded={expanded}
                  title={expanded ? '收起子渠道' : '展开子渠道'}
                  variant="ghost"
                  size="2xs"
                  minW="5"
                  h="5"
                  ms="-1"
                  color="fg.muted"
                  onClick={onToggle}
                >
                  <ExpandChevron expanded={expanded} />
                </IconButton>
              )}
              <ChannelTypeIcon channel={aggregate} />
              <NameAction
                aria-haspopup="dialog"
                fontSize="sm"
                fontWeight="600"
                color={aggregate.enabled ? textColor : 'fg.muted'}
                flexShrink="1"
                onClick={openAggregate}
              >
                <Text as="span" truncate>
                  {aggregate.name}
                </Text>
              </NameAction>
            </HStack>
            {members.length > 0 ? (
              <HStack gap="2" minW="0" fontSize="xs" color="fg.muted" ps="6">
                <Text as="span" color="fg.muted" flexShrink="0" whiteSpace="nowrap">
                  {enabledCount === members.length
                    ? `${members.length} 个子渠道`
                    : `${enabledCount}/${members.length} 个可用`}
                </Text>
                <Text as="span" flex="1" minW="0" color="fg.subtle" truncate title={previewNames}>
                  {previewNames}
                </Text>
              </HStack>
            ) : (
              <Text fontSize="xs" color="fg.subtle" ps="6">
                暂无子渠道
              </Text>
            )}
            {primaryReason && (
              <Text
                fontSize="xs"
                color={aggregateHealth?.status === 'unhealthy' ? 'fg.error' : 'orange.fg'}
                ps="6"
                truncate
                title={primaryReason}
              >
                {primaryReason}
              </Text>
            )}
          </Stack>
        }
      />
      {members.length > 0 && (
        <Collapsible.Root open={expanded} lazyMount>
          <Collapsible.Content css={{ '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }}>
            {tiers.map((tier, tierIndex) =>
              tier.map(({ channel: member, priority }, memberIndex) => (
                <LeafHealthRow
                  key={`${aggregate.id}:${member.id}`}
                  channel={member}
                  health={healthByChannel.get(member.id)}
                  indented
                  tierBoundary={tierIndex > 0 && memberIndex === 0}
                  priority={tiers.length > 1 ? priority : undefined}
                  onInspect={onInspect}
                />
              )),
            )}
          </Collapsible.Content>
        </Collapsible.Root>
      )}
    </>
  );
}

function HealthOverviewTable({
  channels,
  resolveMembers,
  healthByChannel,
  isPoolExpanded,
  onTogglePool,
  onInspect,
}: {
  channels: readonly CatalogChannel[];
  resolveMembers: (channel: CatalogChannel) => ResolvedMember[];
  healthByChannel: HealthMap;
  isPoolExpanded: (channel: CatalogChannel) => boolean;
  onTogglePool: (channel: CatalogChannel) => void;
  onInspect: (target: { id: string; name: string }) => void;
}) {
  return (
    <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
      <Grid
        display={{ base: 'none', lg: 'grid' }}
        templateColumns={overviewOuterColumns}
        columnGap={{ base: '3', xl: '5' }}
        px={{ base: '3.5', xl: '4' }}
        py="2"
        bg="bg.subtle"
        borderBottomWidth="1px"
        borderColor="border"
        fontSize="xs"
        fontWeight="500"
        color="fg.muted"
        aria-hidden="true"
      >
        <Text>渠道</Text>
        <Grid templateColumns={overviewMetricColumns} columnGap={{ base: '3', lg: '2.5', xl: '3.5' }} minW="0">
          <Text>状态</Text>
          <Text textAlign="end">可用率</Text>
          <Text textAlign="end">缓存率</Text>
          <Text textAlign="end">P50 TTFT</Text>
          <Text textAlign="end">P95 TTFT</Text>
          <Text textAlign="end">故障 / 有效</Text>
          <Text textAlign="end">健康分</Text>
        </Grid>
        <Box />
      </Grid>
      <Box>
        {channels.map((channel) => {
          if (channel.type !== 'aggregate') {
            return (
              <LeafHealthRow
                key={channel.id}
                channel={channel}
                health={healthByChannel.get(channel.id)}
                onInspect={onInspect}
              />
            );
          }
          const members = resolveMembers(channel);
          if (members.length === 1) {
            return (
              <AliasAggregateHealthRow
                key={channel.id}
                aggregate={channel}
                member={members[0]}
                healthByChannel={healthByChannel}
                onInspect={onInspect}
              />
            );
          }
          return (
            <PoolAggregateHealthRow
              key={channel.id}
              aggregate={channel}
              members={members}
              healthByChannel={healthByChannel}
              expanded={isPoolExpanded(channel)}
              onToggle={() => onTogglePool(channel)}
              onInspect={onInspect}
            />
          );
        })}
      </Box>
    </Box>
  );
}

export default function ChannelHealth() {
  const [tab, setTab] = useState<Tab>('overview');
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [poolOverrides, setPoolOverrides] = useState<Map<string, boolean>>(() => new Map());
  const [ungroupedOpen, setUngroupedOpen] = useState(true);
  const [selected, setSelected] = useState<{ id: string; name: string }>();

  const summary = useQuery(trpc.admin.channelHealth.summary.queryOptions(undefined, { refetchInterval: 30_000 }));
  const catalog = useQuery(trpc.admin.catalog.list.queryOptions(undefined, { enabled: tab === 'overview' }));
  const eventsQuery = useQuery(
    trpc.admin.channelHealth.events.queryOptions(
      { filter: tab === 'alerts' ? 'alerts' : 'all', page },
      { enabled: tab !== 'overview' },
    ),
  );
  const acknowledge = useMutation(
    trpc.admin.channelHealth.acknowledge.mutationOptions({ onSuccess: refreshChannelHealth }),
  );

  const healthByChannel: HealthMap = useMemo(
    () => new Map((summary.data?.items ?? []).map((item) => [item.channelId, item])),
    [summary.data],
  );
  const catalogChannels = catalog.data?.channels ?? [];
  const { exposed, ungrouped, resolveMembers } = useMemo(() => organizeChannels(catalogChannels), [catalogChannels]);

  const query = search.trim().toLowerCase();
  const visibleExposed = useMemo(
    () =>
      exposed
        .filter((channel) => matchesQuery(channel, resolveMembers(channel), query))
        .sort((a, b) => compareHealthChannels(a, b, healthByChannel)),
    [exposed, resolveMembers, query, healthByChannel],
  );
  const visibleUngrouped = useMemo(
    () =>
      ungrouped
        .filter((channel) => matchesQuery(channel, resolveMembers(channel), query))
        .sort((a, b) => compareHealthChannels(a, b, healthByChannel)),
    [ungrouped, resolveMembers, query, healthByChannel],
  );

  const defaultExpanded = (channel: CatalogChannel) =>
    hasAbnormalHealth(channel, resolveMembers(channel), healthByChannel);
  const isPoolExpanded = (channel: CatalogChannel) =>
    Boolean(query) || (poolOverrides.get(channel.id) ?? defaultExpanded(channel));
  const pools = visibleExposed.filter((channel) => channel.type === 'aggregate' && resolveMembers(channel).length > 1);
  const allPoolsExpanded = pools.length > 0 && pools.every((channel) => isPoolExpanded(channel));
  const togglePool = (channel: CatalogChannel) =>
    setPoolOverrides((previous) => {
      const next = new Map(previous);
      const current = previous.get(channel.id) ?? defaultExpanded(channel);
      next.set(channel.id, !current);
      return next;
    });
  const toggleAllPools = () =>
    setPoolOverrides((previous) => {
      const next = new Map(previous);
      const target = !allPoolsExpanded;
      for (const pool of pools) next.set(pool.id, target);
      return next;
    });

  const unacknowledgedAlerts = summary.data?.unacknowledgedAlerts ?? 0;
  const tabItems = [
    { value: 'overview' as const, label: '渠道概览' },
    {
      value: 'alerts' as const,
      label: unacknowledgedAlerts > 0 ? `待确认异常 (${unacknowledgedAlerts})` : '待确认异常',
    },
    { value: 'all' as const, label: '全部事件' },
  ];

  const eventItems = eventsQuery.data?.items ?? [];
  const alertIds = eventItems
    .filter((item) => (item.currentStatus === 'degraded' || item.currentStatus === 'unhealthy') && !item.acknowledgedAt)
    .map((item) => item.id);

  const overviewPending = summary.isPending || catalog.isPending;
  const hasVisibleOverview = visibleExposed.length > 0 || visibleUngrouped.length > 0;

  return (
    <Stack gap="7">
      <Title>健康审计</Title>
      {selected && (
        <ChannelHealthDialog
          key={selected.id}
          channelId={selected.id}
          channelName={selected.name}
          onClose={() => setSelected(undefined)}
        />
      )}

      <HStack justify="space-between" gap="3" flexWrap="wrap">
        <ViewSwitch
          label="切换视图"
          items={tabItems}
          value={tab}
          onChange={(value) => {
            setTab(value);
            setPage(0);
          }}
        />
        {tab === 'overview' && catalogChannels.length > 0 && (
          <Input
            size="sm"
            type="search"
            aria-label="搜索渠道"
            placeholder="搜索渠道、上游、邮箱或地址…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            maxW={{ base: 'full', sm: '260px' }}
            borderRadius="lg"
          />
        )}
        {tab === 'alerts' && alertIds.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            loading={acknowledge.isPending}
            onClick={() => acknowledge.mutate({ ids: alertIds })}
          >
            <CheckCheck size={16} aria-hidden="true" />
            确认本页异常
          </Button>
        )}
      </HStack>

      <ErrorText>
        {formError(summary.error ?? catalog.error ?? eventsQuery.error ?? acknowledge.error)?.message}
      </ErrorText>

      {tab === 'overview' ? (
        overviewPending ? (
          <Loading />
        ) : catalogChannels.length ? (
          <Stack gap="5">
            {(summary.data || (pools.length > 0 && !query)) && (
              <HStack justify="space-between" gap="3" flexWrap="wrap">
                {summary.data ? (
                  <Text fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
                    最近评估：{localDateTime(summary.data.evaluatedAt)}，统计窗口：近 {summary.data.windowMinutes}{' '}
                    分钟（仅用于展示与预警）
                  </Text>
                ) : (
                  <Box />
                )}
                {pools.length > 0 && !query && (
                  <Button type="button" variant="ghost" size="xs" color="fg.muted" onClick={toggleAllPools}>
                    {allPoolsExpanded ? '收起全部子渠道' : '展开全部子渠道'}
                  </Button>
                )}
              </HStack>
            )}

            {!hasVisibleOverview ? (
              <Text py="6" fontSize="sm" color="fg.muted">
                没有匹配的渠道
              </Text>
            ) : (
              <Stack gap="6">
                {visibleExposed.length > 0 && (
                  <Stack as="section" gap="2.5" aria-labelledby="health-exposed">
                    <Heading as="h2" id="health-exposed" fontSize="sm" fontWeight="600" color={textColor}>
                      对外渠道{' '}
                      <Text as="span" color="fg.muted" fontWeight="400">
                        ({visibleExposed.length})
                      </Text>
                    </Heading>
                    <HealthOverviewTable
                      channels={visibleExposed}
                      resolveMembers={resolveMembers}
                      healthByChannel={healthByChannel}
                      isPoolExpanded={isPoolExpanded}
                      onTogglePool={togglePool}
                      onInspect={setSelected}
                    />
                  </Stack>
                )}

                {visibleUngrouped.length > 0 && (
                  <Stack as="section" gap="0" aria-labelledby="health-ungrouped">
                    <HStack gap="1">
                      <Button
                        type="button"
                        variant="plain"
                        h="auto"
                        p="0"
                        gap="1"
                        color="fg.muted"
                        aria-expanded={ungroupedOpen || Boolean(query)}
                        onClick={() => setUngroupedOpen((open) => !open)}
                      >
                        <ExpandChevron expanded={ungroupedOpen || Boolean(query)} size={15} />
                        <Heading as="h2" id="health-ungrouped" fontSize="sm" fontWeight="600" color={textColor}>
                          未编组上游{' '}
                          <Text as="span" color="fg.muted" fontWeight="400">
                            ({visibleUngrouped.length})
                          </Text>
                        </Heading>
                      </Button>
                    </HStack>
                    <Collapsible.Root open={ungroupedOpen || Boolean(query)} lazyMount>
                      <Collapsible.Content css={{ '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }}>
                        <Box pt="2.5">
                          <HealthOverviewTable
                            channels={visibleUngrouped}
                            resolveMembers={resolveMembers}
                            healthByChannel={healthByChannel}
                            isPoolExpanded={isPoolExpanded}
                            onTogglePool={togglePool}
                            onInspect={setSelected}
                          />
                        </Box>
                      </Collapsible.Content>
                    </Collapsible.Root>
                  </Stack>
                )}
              </Stack>
            )}
          </Stack>
        ) : (
          <Text py="8" color="fg.muted" fontSize="sm">
            暂无渠道
          </Text>
        )
      ) : eventsQuery.isPending ? (
        <Loading />
      ) : eventItems.length ? (
        <Stack gap="4">
          <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
            <Grid
              display={{ base: 'none', lg: 'grid' }}
              templateColumns={eventOuterColumns}
              columnGap={{ base: '3', xl: '5' }}
              px={{ base: '3.5', xl: '4' }}
              py="2"
              bg="bg.subtle"
              borderBottomWidth="1px"
              borderColor="border"
              fontSize="xs"
              fontWeight="500"
              color="fg.muted"
              aria-hidden="true"
            >
              <Text>渠道与时间</Text>
              <Grid templateColumns={eventMetricColumns} columnGap={{ base: '3', xl: '5' }} minW="0">
                <Text>状态跃迁</Text>
                <Text>原因与来源</Text>
                <Text textAlign="end">可用率</Text>
              </Grid>
              <Box />
            </Grid>
            <Box>
              {eventItems.map((item) => {
                const unacked = alertIds.includes(item.id);
                return (
                  <Box
                    key={item.id}
                    as="article"
                    aria-label={`${item.channelName} ${healthStatusLabels[item.currentStatus]}`}
                    bg="bg.panel"
                    borderTopWidth="1px"
                    borderColor="border.muted"
                    _first={{ borderTopWidth: '0' }}
                    transition="background-color 0.15s ease"
                    css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                    _hover={{ bg: 'bg.subtle' }}
                  >
                    <Grid
                      templateColumns={eventOuterColumns}
                      templateAreas={eventOuterAreas}
                      columnGap={{ base: '3', xl: '5' }}
                      rowGap="2.5"
                      px={{ base: '3.5', xl: '4' }}
                      py="2.5"
                      alignItems="center"
                      cursor="pointer"
                      onClick={(event) => {
                        if (!isInteractiveTarget(event)) setSelected({ id: item.channelId, name: item.channelName });
                      }}
                    >
                      <Stack gridArea="identity" gap="0.5" minW="0">
                        <NameAction
                          aria-haspopup="dialog"
                          alignSelf="start"
                          fontSize="sm"
                          fontWeight="600"
                          color={textColor}
                          onClick={() => setSelected({ id: item.channelId, name: item.channelName })}
                        >
                          <Text as="span" truncate>
                            {item.channelName}
                          </Text>
                        </NameAction>
                        <Text fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums" truncate>
                          {localDateTime(item.createdAt)}
                        </Text>
                      </Stack>

                      <Grid
                        gridArea="metrics"
                        templateColumns={eventMetricColumns}
                        columnGap={{ base: '3', xl: '5' }}
                        rowGap="2"
                        alignItems="center"
                        minW="0"
                      >
                        <HStack gap="2" flexWrap="wrap" minW="0">
                          <Text fontSize="xs" color="fg.muted">
                            {healthStatusLabels[item.previousStatus]}
                          </Text>
                          <ArrowRight size={12} aria-hidden="true" />
                          <HealthStatusLabel status={item.currentStatus} />
                          {item.acknowledgedAt && (
                            <HStack as="span" gap="1" fontSize="xs" color="fg.subtle">
                              <Check size={12} aria-hidden="true" />
                              <Text as="span">已确认</Text>
                            </HStack>
                          )}
                        </HStack>

                        <Stack gap="0.5" minW="0">
                          <Text fontSize="sm" color={textColor} truncate title={item.reasons[0]?.message}>
                            {item.reasons[0]?.message ?? '状态已恢复'}
                          </Text>
                          <HStack gap="2" fontSize="xs" color="fg.subtle">
                            <Text as="span">{healthDimensionLabels[item.dimension]}</Text>
                            <Text as="span">{healthSourceLabels[item.source]}</Text>
                          </HStack>
                        </Stack>

                        <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
                          <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                            可用率
                          </Text>
                          <Text fontSize="sm" fontWeight="500" color={textColor} fontVariantNumeric="tabular-nums">
                            {formatAvailabilityRate(item.metrics.availabilityRate)}
                          </Text>
                        </HStack>
                      </Grid>

                      <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }} gap="1">
                        <IconButton
                          size="sm"
                          variant="ghost"
                          aria-label="查看渠道健康详情"
                          aria-haspopup="dialog"
                          onClick={() => setSelected({ id: item.channelId, name: item.channelName })}
                        >
                          <Eye size={16} aria-hidden="true" />
                        </IconButton>
                        {unacked && (
                          <IconButton
                            size="sm"
                            variant="ghost"
                            aria-label="确认异常事件"
                            disabled={acknowledge.isPending}
                            onClick={() => acknowledge.mutate({ ids: [item.id] })}
                          >
                            <CheckCheck size={16} aria-hidden="true" />
                          </IconButton>
                        )}
                      </HStack>
                    </Grid>
                  </Box>
                );
              })}
            </Box>
          </Box>
          <PageControls
            page={page}
            hasMore={eventsQuery.data?.hasMore ?? false}
            pending={eventsQuery.isFetching}
            onPage={setPage}
          />
        </Stack>
      ) : (
        <Text py="8" color="fg.muted" fontSize="sm">
          {tab === 'alerts' ? '暂无待确认的健康异常' : '暂无状态变更记录'}
        </Text>
      )}
    </Stack>
  );
}

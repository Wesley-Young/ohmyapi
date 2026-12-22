import {
  Box,
  Button,
  Collapsible,
  Grid,
  Heading,
  HStack,
  Input,
  Link,
  Menu,
  Portal,
  Progress,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowLeftRight,
  Cable,
  ChevronRight,
  CircleAlert,
  CopyCheck,
  CopyPlus,
  CornerDownRight,
  Ellipsis,
  FileText,
  Lock,
  Minimize2,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  UserRoundKey,
  X,
} from 'lucide-react';
import { Fragment, type MouseEvent, type ReactNode, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router';

import { ModelIcon } from '../components/brand-icon';
import { ChannelForm } from '../components/channel-form';
import { ChannelUsersDialog } from '../components/channel-grants';
import { ChannelHealthDialog } from '../components/channel-health-dialog';
import { ChannelIcon } from '../components/channel-icon';
import { ChannelSyncDialog, type ChannelSyncEntry } from '../components/channel-sync-dialog';
import { IconButton, Tooltip } from '../components/icon-button';
import { PlanBadge } from '../components/plan-badge';
import { SubscriptionQuota, subscriptionQuotaQuery } from '../components/subscription-quota';
import { Attribute, ConfirmAction, ErrorText, Loading, NameAction, PrimaryButton, Title } from '../components/ui';
import { ViewSwitch } from '../components/view-switch';
import { refreshCatalog } from '../lib/cache';
import type { ChannelHealthSummary } from '../lib/channel-health';
import {
  aggregateStatus,
  type CatalogChannel,
  type ChannelNotice,
  channelNotices,
  memberTiers,
  organizeChannels,
  type ResolvedMember,
  responsesRequestCompressionLabels,
  responsesWebsocketModeLabels,
  sumDecimalStrings,
} from '../lib/channels';
import { displayAmount, displayMultiplier, formError } from '../lib/format';
import { ppmToPercent } from '../lib/moderation';
import type { SubscriptionCapabilitiesMap } from '../lib/subscription';
import { brandColor, textColor } from '../lib/theme';
import { trpc, trpcClient } from '../lib/trpc';

type Catalog = RouterOutputs['admin']['catalog']['list'];
type Spending = RouterOutputs['admin']['channelSpending']['channels'][number];
type SpendingInfo = { currency: string; byChannel: Map<string, Spending> } | undefined;
type HealthMap = ReadonlyMap<string, ChannelHealthSummary>;
type StatusFilter = 'all' | 'enabled' | 'issues';

const outerColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 210px) minmax(0, 1fr) 72px',
  xl: 'minmax(0, 310px) minmax(0, 1fr) 76px',
};
const outerColumnsWithRouting = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 180px) 108px minmax(0, 1fr) 72px',
  xl: 'minmax(0, 270px) 118px minmax(0, 1fr) 76px',
  '2xl': 'minmax(0, 310px) 124px minmax(0, 1fr) 76px',
};
const outerAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const outerAreasWithRouting = {
  base: `"identity actions" "routing routing" "metrics metrics"`,
  lg: `"identity routing metrics actions"`,
};
const outerAreasWithEmptyRouting = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity routing metrics actions"`,
};
const apiMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(92px, 1fr) minmax(92px, 1fr) 72px 92px',
  xl: 'minmax(115px, 1fr) minmax(115px, 1fr) 88px 112px',
};
const apiMetricColumnsWithRouting = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(76px, 1fr) minmax(76px, 1fr) 60px 78px',
  xl: 'minmax(100px, 1fr) minmax(100px, 1fr) 78px 98px',
  '2xl': 'minmax(115px, 1fr) minmax(115px, 1fr) 88px 112px',
};
const subscriptionMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(96px, 1fr) minmax(136px, 1.35fr) 64px 82px',
  xl: 'minmax(120px, 1fr) minmax(168px, 1.35fr) 84px 104px',
};
const subscriptionMetricColumnsWithRouting = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(82px, 1fr) minmax(114px, 1.35fr) 54px 72px',
  xl: 'minmax(104px, 1fr) minmax(148px, 1.35fr) 72px 92px',
  '2xl': 'minmax(120px, 1fr) minmax(168px, 1.35fr) 84px 104px',
};
const outerColumnGap = { base: '3', lg: '3', xl: '5' };
const outerColumnGapWithRouting = { base: '3', lg: '2.5', xl: '4', '2xl': '5' };
const metricColumnGap = { base: '4', lg: '3', xl: '5' };
const metricColumnGapWithRouting = { base: '4', lg: '2.5', xl: '3', '2xl': '5' };

type MemberRouting = {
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

type TableKind = 'api' | 'subscription';

function channelTableKind(c: CatalogChannel, resolveMembers: (c: CatalogChannel) => ResolvedMember[]): TableKind {
  if (c.type === 'subscription') return 'subscription';
  if (c.type === 'api') return 'api';
  return resolveMembers(c).some((m) => Boolean(m.channel.subscription)) ? 'subscription' : 'api';
}

function moderationSummary(moderation: CatalogChannel['moderation']) {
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

function ChannelAttributes({
  channel: c,
  upstream,
  modelNames,
}: {
  channel: CatalogChannel;
  upstream?: CatalogChannel;
  modelNames: Map<string, string>;
}) {
  const mappingSource = upstream ?? c;
  const wsMode = mappingSource.responsesWebsocketMode;
  const compression = mappingSource.responsesRequestCompression;
  const mappedModels = mappingSource.availableModels.filter((model) => model.upstreamModel !== null);
  const selfMod = moderationSummary(c.moderation);
  const upstreamMod = upstream ? moderationSummary(upstream.moderation) : null;
  const moderationLabel =
    selfMod && upstreamMod
      ? `内容审计：${selfMod}；上游 ${upstreamMod}`
      : selfMod
        ? `内容审计：${selfMod}`
        : upstreamMod
          ? `上游内容审计：${upstreamMod}`
          : null;
  return (
    <>
      {c.description && (
        <Attribute label={`渠道描述：${c.description}`}>
          <FileText size={13} aria-hidden="true" />
        </Attribute>
      )}
      {wsMode !== 'off' && (
        <Attribute label={`Responses WebSocket：${responsesWebsocketModeLabels[wsMode]}`}>
          <Cable size={13} aria-hidden="true" style={{ width: 13, height: 13, flexShrink: 0 }} />
        </Attribute>
      )}
      {compression !== 'off' && (
        <Attribute label={`Responses 请求压缩：${responsesRequestCompressionLabels[compression]}`}>
          <Minimize2 size={13} aria-hidden="true" style={{ width: 13, height: 13, flexShrink: 0 }} />
        </Attribute>
      )}
      {!c.isPublic && (
        <Attribute label="非公开，仅授权用户可用">
          <Lock size={13} aria-hidden="true" />
        </Attribute>
      )}
      {moderationLabel && (
        <Attribute label={moderationLabel}>
          <ShieldCheck size={13} aria-hidden="true" />
        </Attribute>
      )}
      {mappedModels.length > 0 && (
        <Attribute
          label={`上游模型名：${mappedModels
            .map((model) => `${modelNames.get(model.modelId) ?? model.modelId} → ${model.upstreamModel}`)
            .join('、')}`}
        >
          <ArrowLeftRight size={13} aria-hidden="true" />
        </Attribute>
      )}
    </>
  );
}

/** 金额单元格，宽屏共享表头，窄屏（或混排子行）附行内标签。 */
function AmountCell({
  mobileLabel,
  value,
  currency,
  tooltip,
  alwaysShowLabel = false,
}: {
  mobileLabel: string;
  value: string | undefined;
  currency: string | undefined;
  tooltip?: string;
  alwaysShowLabel?: boolean;
}) {
  const display = currency !== undefined ? displayAmount(value ?? '0', currency) : '—';
  const node = (
    <Text
      as="span"
      tabIndex={tooltip ? 0 : undefined}
      fontSize="sm"
      fontWeight="500"
      color={currency !== undefined ? textColor : 'fg.subtle'}
      fontVariantNumeric="tabular-nums"
      whiteSpace="nowrap"
      borderRadius="sm"
    >
      {display}
    </Text>
  );
  return (
    <HStack gap="1.5" minW="0" minH="5">
      <Text
        as="span"
        display={alwaysShowLabel ? 'inline' : { base: 'inline', lg: 'none' }}
        fontSize="xs"
        color="fg.muted"
        flexShrink="0"
      >
        {mobileLabel}
      </Text>
      {tooltip ? <Tooltip content={tooltip}>{node}</Tooltip> : node}
    </HStack>
  );
}

/** 进行中的请求数；有上限时附细占用条，按占用比例着色。 */
function ConcurrencyCell({ active, maximum, tooltip }: { active: number; maximum: number | null; tooltip?: string }) {
  const ratio = maximum === null || maximum <= 0 ? 0 : active / maximum;
  const color = ratio >= 0.8 ? 'red.500' : ratio >= 0.5 ? 'yellow.500' : 'green.500';
  const text = (
    <HStack
      gap="1"
      minH="5"
      fontSize="sm"
      fontWeight="500"
      color={textColor}
      fontVariantNumeric="tabular-nums"
      whiteSpace="nowrap"
      tabIndex={tooltip ? 0 : undefined}
      borderRadius="sm"
    >
      <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" fontWeight="400" color="fg.muted">
        并发
      </Text>
      <Text as="span">{active}</Text>
      {maximum !== null && (
        <Text as="span" fontSize="xs" fontWeight="400" color="fg.muted">
          / {maximum}
        </Text>
      )}
    </HStack>
  );
  return (
    <Stack gap="1.5" minW="0">
      {tooltip ? <Tooltip content={tooltip}>{text}</Tooltip> : text}
      {maximum !== null && (
        <Progress.Root value={Math.min(ratio * 100, 100)} aria-label="并发占用">
          <Progress.Track h="1" bg="bg.muted" borderRadius="full">
            <Progress.Range bg={color} borderRadius="full" />
          </Progress.Track>
        </Progress.Root>
      )}
    </Stack>
  );
}

/** 扣费倍率；透传模式与模型专属倍率紧凑置于次行或悬停提示中。 */
function MultiplierCell({ channel: c, modelNames }: { channel: CatalogChannel; modelNames: Map<string, string> }) {
  if (c.pricingMode === 'passthrough') {
    const text = c.multiplierRange ? displayMultiplier(c.multiplierRange.minimum, c.multiplierRange.maximum) : '—';
    return (
      <Stack gap="0.5" minW="0">
        <HStack gap="1.5" minH="5" whiteSpace="nowrap">
          <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
            倍率
          </Text>
          <Text as="span" fontSize="sm" fontWeight="500" color={textColor} fontVariantNumeric="tabular-nums">
            {text}
          </Text>
        </HStack>
        <Text fontSize="xs" color="fg.subtle" lineHeight="1.2">
          透传
        </Text>
      </Stack>
    );
  }
  const specialModels = c.availableModels.filter((model) => model.multiplier !== null);
  return (
    <Stack gap="0.5" minW="0">
      <HStack gap="1.5" minH="5" whiteSpace="nowrap">
        <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
          倍率
        </Text>
        <Text as="span" fontSize="sm" fontWeight="500" color={textColor} fontVariantNumeric="tabular-nums">
          {displayMultiplier(c.multiplier)}
        </Text>
      </HStack>
      {specialModels.length > 0 && (
        <Tooltip
          content={`模型专属倍率：${specialModels
            .map(
              (model) =>
                `${modelNames.get(model.modelId) ?? model.modelId} ${displayMultiplier(model.multiplier ?? c.multiplier)}`,
            )
            .join('、')}`}
        >
          <Text
            as="span"
            tabIndex={0}
            fontSize="xs"
            color="fg.subtle"
            lineHeight="1.2"
            w="fit-content"
            whiteSpace="nowrap"
            borderRadius="sm"
          >
            +{specialModels.length} 个模型
          </Text>
        </Tooltip>
      )}
    </Stack>
  );
}

/** 同级流量占比迷你环形图，用几何形状与右侧用量进度条区分。 */
function ShareDonut({ percent, dimmed = false }: { percent: number; dimmed?: boolean }) {
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const dash = (clamped / 100) * circumference;
  return (
    <svg width={18} height={18} viewBox="0 0 18 18" aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle cx={9} cy={9} r={radius} fill="none" stroke="var(--chakra-colors-border)" strokeWidth={2.5} />
      {clamped > 0 && (
        <circle
          cx={9}
          cy={9}
          r={radius}
          fill="none"
          stroke={dimmed ? 'var(--chakra-colors-fg-subtle)' : brandColor}
          strokeWidth={2.5}
          strokeDasharray={`${dash.toFixed(2)} ${circumference.toFixed(2)}`}
          strokeLinecap={clamped >= 99.5 ? 'butt' : 'round'}
          transform="rotate(-90 9 9)"
        />
      )}
    </svg>
  );
}

function PriorityBadge({
  value,
  tier,
  dimmed = false,
}: {
  value: number;
  tier: 'top' | 'middle' | 'bottom';
  dimmed?: boolean;
}) {
  const style = dimmed
    ? { bg: 'bg.muted', color: 'fg.muted', borderWidth: '1px', borderColor: 'border', fontWeight: '500' }
    : tier === 'top'
      ? { bg: brandColor, color: 'white', borderWidth: '1px', borderColor: brandColor, fontWeight: '600' }
      : tier === 'middle'
        ? {
            bg: 'rgba(99, 91, 255, 0.12)',
            color: brandColor,
            borderWidth: '1px',
            borderColor: 'rgba(99, 91, 255, 0.22)',
            fontWeight: '600',
          }
        : { bg: 'bg.panel', color: 'fg.muted', borderWidth: '1px', borderColor: 'border', fontWeight: '500' };
  return (
    <Tooltip content={`优先级 ${value}（数值越大越优先）`}>
      <Box
        as="span"
        tabIndex={0}
        display="inline-flex"
        alignItems="center"
        justifyContent="center"
        minW="28px"
        h="5"
        px="1.5"
        borderRadius="md"
        fontSize="xs"
        fontFamily="mono"
        fontVariantNumeric="tabular-nums"
        lineHeight="1"
        flexShrink="0"
        {...style}
      >
        P{value}
      </Box>
    </Tooltip>
  );
}

/** 聚合子渠道的优先级与权重单元格，仅展示当前渠道实际存在的调度维度。 */
function RoutingCell({ routing, enabled }: { routing: MemberRouting; enabled: boolean }) {
  const { priority, weight } = routing;
  if (!priority && !weight) return null;
  const roundedShare = weight ? Math.round(weight.sharePercent) : 0;
  return (
    <HStack gap="2" minW="0" ps={{ base: '6', lg: '0' }} align="center">
      {priority && <PriorityBadge value={priority.value} tier={priority.tier} dimmed={!enabled} />}
      {weight && (
        <Tooltip content={`同优先级权重 ${weight.value} / ${weight.total}（约 ${roundedShare}%）`}>
          <HStack gap="1.5" minW="0" tabIndex={0} borderRadius="sm">
            <ShareDonut percent={weight.sharePercent} dimmed={!enabled} />
            <Stack
              direction={{ base: 'row', lg: 'column' }}
              gap={{ base: '1.5', lg: '0.5' }}
              align={{ base: 'baseline', lg: 'start' }}
              minW="0"
            >
              <Text
                as="span"
                fontSize="sm"
                fontWeight="600"
                color={enabled ? textColor : 'fg.muted'}
                fontVariantNumeric="tabular-nums"
                lineHeight="1.15"
                whiteSpace="nowrap"
              >
                {roundedShare}%
              </Text>
              <Text
                as="span"
                fontSize="xs"
                color="fg.muted"
                fontVariantNumeric="tabular-nums"
                lineHeight="1.15"
                whiteSpace="nowrap"
              >
                权重 {weight.value}
              </Text>
            </Stack>
          </HStack>
        </Tooltip>
      )}
    </HStack>
  );
}

function NoticeStrip({ notices, indented = false }: { notices: readonly ChannelNotice[]; indented?: boolean }) {
  if (!notices.length) return null;
  return (
    <Stack gap="0" borderTopWidth="1px" borderColor="border.muted" role="status">
      {notices.map((notice) => (
        <HStack
          key={notice.key}
          gap="2"
          ps={indented ? { base: '7', lg: '9' } : { base: '3.5', xl: '4' }}
          pe={{ base: '3.5', xl: '4' }}
          py="1.5"
          bg={notice.tone === 'red' ? 'bg.error' : 'bg.warning'}
          color={`${notice.tone}.fg`}
          fontSize="xs"
        >
          <CircleAlert size={13} aria-hidden="true" style={{ flexShrink: 0 }} />
          <Text>{notice.text}</Text>
        </HStack>
      ))}
    </Stack>
  );
}

function ChannelActions({
  channel: c,
  upstream,
  onEdit,
  onHealth,
  onGrant,
  onQuickAdd,
  quickAddLabel = '快捷添加子渠道',
  onClone,
  onSync,
}: {
  channel: CatalogChannel;
  upstream?: CatalogChannel;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onQuickAdd?: () => void;
  quickAddLabel?: string;
  onClone?: () => void;
  onSync?: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      <Menu.Root
        positioning={{ placement: 'bottom-end' }}
        onSelect={({ value }) => {
          if (value === 'edit') onEdit(c.id);
          else if (value === 'edit-upstream' && upstream) onEdit(upstream.id);
          else if (value === 'health') onHealth({ id: c.id, name: c.name });
          else if (value === 'quick-add') onQuickAdd?.();
          else if (value === 'clone') onClone?.();
          else if (value === 'sync') onSync?.();
          else if (value === 'grant') onGrant(c);
          else if (value === 'delete') setDeleting(true);
        }}
      >
        <Menu.Trigger asChild>
          <IconButton aria-label={`「${c.name}」的操作`} title="操作" variant="ghost" size="xs" color="fg.muted">
            <Ellipsis size={15} aria-hidden="true" />
          </IconButton>
        </Menu.Trigger>
        <Portal>
          <Menu.Positioner>
            <Menu.Content minW="184px" borderRadius="xl">
              <Menu.Item value="edit" borderRadius="lg">
                <Pencil size={14} aria-hidden="true" />
                {upstream ? '编辑聚合渠道' : '编辑'}
              </Menu.Item>
              {upstream && (
                <Menu.Item value="edit-upstream" borderRadius="lg">
                  <Pencil size={14} aria-hidden="true" />
                  <Text truncate>编辑上游（{upstream.name}）</Text>
                </Menu.Item>
              )}
              <Menu.Item value="health" borderRadius="lg">
                <Activity size={14} aria-hidden="true" />
                健康度审计
              </Menu.Item>
              {onQuickAdd && (
                <Menu.Item value="quick-add" borderRadius="lg">
                  <Plus size={14} aria-hidden="true" />
                  {quickAddLabel}
                </Menu.Item>
              )}
              {onClone && (
                <Menu.Item value="clone" borderRadius="lg">
                  <CopyPlus size={14} aria-hidden="true" />
                  复制配置新建
                </Menu.Item>
              )}
              {onSync && (
                <Menu.Item value="sync" borderRadius="lg">
                  <CopyCheck size={14} aria-hidden="true" />
                  {c.type === 'aggregate' ? '同步子渠道配置' : '同步配置到其他渠道'}
                </Menu.Item>
              )}
              {!c.isPublic && (
                <Menu.Item value="grant" borderRadius="lg">
                  <UserRoundKey size={14} aria-hidden="true" />
                  用户授权
                </Menu.Item>
              )}
              <Menu.Item value="delete" borderRadius="lg" color="fg.error" _highlighted={{ bg: 'bg.error' }}>
                <Trash2 size={14} aria-hidden="true" />
                删除
              </Menu.Item>
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
      <ConfirmAction
        open={deleting}
        onClose={() => setDeleting(false)}
        label="删除"
        danger
        description={`删除渠道「${c.name}」后，绑定它的 Key 将无法发起新请求。历史请求与账单仍然保留。`}
        action={() => trpcClient.admin.catalog.deleteChannel.mutate({ channelId: c.id })}
        onSuccess={refreshCatalog}
      />
    </>
  );
}

const interactiveTargetSelector = 'button, a, input, label, [role="switch"], [role="menuitem"], [role="menu"]';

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

/** 渠道列表行外壳：统一桌面列对齐、窄屏折排与启停开关。 */
function ChannelRowFrame({
  channel: c,
  upstream,
  tableKind,
  showRouting = false,
  identity,
  routing,
  metrics,
  notices,
  indented = false,
  tierBoundary = false,
  onRowClick,
  onEdit,
  onHealth,
  onGrant,
  onQuickAdd,
  quickAddLabel,
  onClone,
  onSync,
}: {
  channel: CatalogChannel;
  upstream?: CatalogChannel;
  tableKind: TableKind;
  showRouting?: boolean;
  identity: ReactNode;
  routing?: ReactNode;
  metrics: ReactNode;
  notices: readonly ChannelNotice[];
  indented?: boolean;
  tierBoundary?: boolean;
  onRowClick?: () => void;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onQuickAdd?: () => void;
  quickAddLabel?: string;
  onClone?: () => void;
  onSync?: () => void;
}) {
  const setEnabled = useMutation(trpc.admin.catalog.setChannelEnabled.mutationOptions({ onSuccess: refreshCatalog }));
  const rowBg = indented ? (c.enabled ? 'bg.nested' : 'bg.muted') : c.enabled ? 'bg.panel' : 'bg.subtle';
  const cols = showRouting
    ? tableKind === 'subscription'
      ? subscriptionMetricColumnsWithRouting
      : apiMetricColumnsWithRouting
    : tableKind === 'subscription'
      ? subscriptionMetricColumns
      : apiMetricColumns;
  const areas = showRouting ? (routing ? outerAreasWithRouting : outerAreasWithEmptyRouting) : outerAreas;
  return (
    <Box
      as="article"
      aria-label={c.name}
      bg={rowBg}
      borderTopWidth="1px"
      borderColor={tierBoundary ? 'border.emphasized' : 'border.muted'}
      _first={indented ? undefined : { borderTopWidth: '0' }}
      transition="background-color 0.15s ease"
      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
      _hover={{ bg: c.enabled ? 'bg.subtle' : undefined }}
    >
      <Grid
        templateColumns={showRouting ? outerColumnsWithRouting : outerColumns}
        templateAreas={areas}
        columnGap={showRouting ? outerColumnGapWithRouting : outerColumnGap}
        rowGap="2.5"
        ps={indented ? { base: '3', xl: '3.5' } : { base: '3.5', xl: '4' }}
        pe={{ base: '3.5', xl: '4' }}
        py={indented ? '2' : '2.5'}
        alignItems="center"
        borderLeftWidth={indented ? '2px' : undefined}
        borderLeftColor={indented ? 'border' : undefined}
        cursor={onRowClick ? 'pointer' : undefined}
        onClick={
          onRowClick
            ? (event) => {
                if (!isInteractiveTarget(event)) onRowClick();
              }
            : undefined
        }
      >
        <Box gridArea="identity" minW="0" ps={indented ? { base: '3', lg: '4' } : undefined}>
          {identity}
        </Box>
        {showRouting && (
          <Box
            gridArea="routing"
            minW="0"
            ps={indented ? { base: '3', lg: '0' } : undefined}
            display={routing ? 'block' : { base: 'none', lg: 'block' }}
          >
            {routing}
          </Box>
        )}
        <Grid
          gridArea="metrics"
          templateColumns={cols}
          columnGap={showRouting ? metricColumnGapWithRouting : metricColumnGap}
          rowGap="2.5"
          alignItems="center"
          minW="0"
        >
          {metrics}
        </Grid>
        <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }} gap="1">
          <Switch.Root
            size="sm"
            colorPalette="green"
            checked={setEnabled.isPending ? setEnabled.variables.enabled : c.enabled}
            disabled={setEnabled.isPending}
            onCheckedChange={({ checked }) => setEnabled.mutate({ channelId: c.id, enabled: checked })}
            title={c.enabled ? '停用渠道' : '启用渠道'}
          >
            <Switch.HiddenInput aria-label={`启用渠道「${c.name}」`} />
            <Switch.Control />
          </Switch.Root>
          <ChannelActions
            channel={c}
            upstream={upstream}
            onEdit={onEdit}
            onHealth={onHealth}
            onGrant={onGrant}
            onQuickAdd={onQuickAdd}
            quickAddLabel={quickAddLabel}
            onClone={onClone}
            onSync={onSync}
          />
        </HStack>
      </Grid>
      {setEnabled.isError && (
        <Box px={{ base: '3.5', xl: '4' }} pb="2">
          <ErrorText>{formError(setEnabled.error)?.message}</ErrorText>
        </Box>
      )}
      <NoticeStrip notices={notices} indented={indented} />
    </Box>
  );
}

type DefaultAggregate = { id: string; priority: number; weight: number };

type CloneOptions = {
  sourceAggregateId?: string;
  defaultAggregates?: DefaultAggregate[];
};

type ChannelFormState =
  | { mode: 'create' }
  | { mode: 'edit'; id: string }
  | { mode: 'clone'; templateId: string; sourceAggregateId?: string; defaultAggregates?: DefaultAggregate[] };

/** 直接渲染单个底层渠道（独立公开渠道、未编组上游或聚合池展开后的子行）。 */
function LeafChannelRow({
  channel: c,
  tableKind,
  showRouting = false,
  spending,
  healthByChannel,
  modelNames,
  providerCounts,
  subscriptionCapabilities,
  parentAggregate,
  routing,
  indented = false,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: {
  channel: CatalogChannel;
  tableKind: TableKind;
  showRouting?: boolean;
  spending: SpendingInfo;
  healthByChannel: HealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
  parentAggregate?: DefaultAggregate;
  routing?: MemberRouting;
  indented?: boolean;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onClone: (templateId: string, options?: CloneOptions) => void;
  onSync: (entry: ChannelSyncEntry) => void;
}) {
  const subscription = c.subscription;
  const subscriptionCaps = subscription ? subscriptionCapabilities[subscription.provider] : undefined;
  const health = healthByChannel.get(c.id);
  const canSync = Boolean(subscription && (providerCounts.get(subscription.provider) ?? 0) > 1);
  const quotaOptions: ReturnType<typeof subscriptionQuotaQuery>[] =
    subscription && c.enabled && !subscription.errorCode ? [subscriptionQuotaQuery(c.id, true)] : [];
  const [quotaQuery] = useQueries({ queries: quotaOptions });
  const quota = quotaQuery?.data;
  const subtitle = subscription
    ? subscriptionCaps?.authKind === 'api_key'
      ? quota?.email
      : (subscription.email ?? '（未获取邮箱）')
    : c.baseUrl;
  const rowSpending = spending?.byChannel.get(c.id);
  const ring = indented ? (c.enabled ? 'bg.nested' : 'bg.muted') : c.enabled ? 'bg.panel' : 'bg.subtle';
  const hasRoutingContent = Boolean(routing && (routing.priority || routing.weight));
  return (
    <ChannelRowFrame
      channel={c}
      tableKind={tableKind}
      showRouting={showRouting}
      indented={indented}
      tierBoundary={routing?.tierBoundary}
      notices={channelNotices(c, health)}
      onEdit={onEdit}
      onHealth={onHealth}
      onGrant={onGrant}
      onClone={() => onClone(c.id, parentAggregate ? { defaultAggregates: [parentAggregate] } : undefined)}
      onSync={
        canSync ? () => onSync({ kind: 'subscription', channelId: c.id, aggregateId: parentAggregate?.id }) : undefined
      }
      routing={hasRoutingContent && routing ? <RoutingCell routing={routing} enabled={c.enabled} /> : undefined}
      identity={
        <Stack gap="0.5" minW="0">
          <HStack gap="2" minW="0">
            <ChannelIcon channel={c} health={health} ring={ring} />
            <NameAction
              aria-haspopup="dialog"
              fontSize="sm"
              fontWeight={indented ? '500' : '600'}
              color={c.enabled ? textColor : 'fg.muted'}
              flexShrink="1"
              onClick={() => onEdit(c.id)}
            >
              <Text as="span" truncate>
                {c.name}
              </Text>
            </NameAction>
            {subscription && quota?.plan && (
              <PlanBadge provider={subscription.provider} plan={quota.plan} tokenPlan={quota.tokenPlan} />
            )}
            <ChannelAttributes channel={c} modelNames={modelNames} />
          </HStack>
          {subtitle && (
            <Text fontSize="xs" color="fg.subtle" ps="6" truncate title={subtitle}>
              {subtitle}
            </Text>
          )}
        </Stack>
      }
      metrics={
        subscription && subscriptionCaps ? (
          <>
            <SubscriptionQuota
              capabilities={subscriptionCaps}
              channelId={c.id}
              enabled={c.enabled}
              reauthorizationRequired={!!subscription.errorCode}
            />
            <ConcurrencyCell active={subscription.active} maximum={subscription.maxConcurrent} />
            <MultiplierCell channel={c} modelNames={modelNames} />
          </>
        ) : (
          <>
            <AmountCell
              mobileLabel="24h"
              value={rowSpending?.last24Hours}
              currency={spending?.currency}
              alwaysShowLabel={tableKind === 'subscription'}
            />
            <AmountCell
              mobileLabel="30d"
              value={rowSpending?.last30Days}
              currency={spending?.currency}
              alwaysShowLabel={tableKind === 'subscription'}
            />
            <ConcurrencyCell active={c.active} maximum={c.maxConcurrent} />
            <MultiplierCell channel={c} modelNames={modelNames} />
          </>
        )
      }
    />
  );
}

/** 1:1 别名聚合行：直接融合唯一子渠道的运行指标，次行优先完整展示上游渠道名。 */
function AliasAggregateRow({
  aggregate,
  member: resolvedMember,
  tableKind,
  showRouting = false,
  spending,
  healthByChannel,
  modelNames,
  providerCounts,
  subscriptionCapabilities,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: {
  aggregate: CatalogChannel;
  member: ResolvedMember;
  tableKind: TableKind;
  showRouting?: boolean;
  spending: SpendingInfo;
  healthByChannel: HealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onClone: (templateId: string, options?: CloneOptions) => void;
  onSync: (entry: ChannelSyncEntry) => void;
}) {
  const member = resolvedMember.channel;
  const subscription = member.subscription;
  const subscriptionCaps = subscription ? subscriptionCapabilities[subscription.provider] : undefined;
  const canSync = Boolean(subscription && (providerCounts.get(subscription.provider) ?? 0) > 1);
  const quotaOptions: ReturnType<typeof subscriptionQuotaQuery>[] =
    subscription && member.enabled && !subscription.errorCode ? [subscriptionQuotaQuery(member.id, true)] : [];
  const [quotaQuery] = useQueries({ queries: quotaOptions });
  const quota = quotaQuery?.data;
  const memberSubtitle = subscription
    ? subscriptionCaps?.authKind === 'api_key'
      ? quota?.email
      : subscription.email
    : member.baseUrl;
  const status = aggregateStatus(aggregate, [resolvedMember], healthByChannel);
  const rowSpending = spending?.byChannel.get(member.id);
  const ring = aggregate.enabled ? 'bg.panel' : 'bg.subtle';
  return (
    <ChannelRowFrame
      channel={aggregate}
      upstream={member}
      tableKind={tableKind}
      showRouting={showRouting}
      notices={channelNotices(member, healthByChannel.get(member.id))}
      onEdit={onEdit}
      onHealth={onHealth}
      onGrant={onGrant}
      onQuickAdd={() =>
        onClone(member.id, {
          sourceAggregateId: aggregate.id,
          defaultAggregates: [
            {
              id: aggregate.id,
              priority: resolvedMember.priority,
              weight: resolvedMember.weight,
            },
          ],
        })
      }
      quickAddLabel={subscription ? '快捷添加订阅号' : '快捷添加子渠道'}
      onSync={
        canSync ? () => onSync({ kind: 'subscription', channelId: member.id, aggregateId: aggregate.id }) : undefined
      }
      identity={
        <Stack gap="0.5" minW="0">
          <HStack gap="2" minW="0">
            <ChannelIcon channel={member} status={status} ring={ring} />
            <NameAction
              aria-haspopup="dialog"
              fontSize="sm"
              fontWeight="600"
              color={aggregate.enabled ? textColor : 'fg.muted'}
              flexShrink="1"
              onClick={() => onEdit(aggregate.id)}
            >
              <Text as="span" truncate>
                {aggregate.name}
              </Text>
            </NameAction>
            {subscription && quota?.plan && (
              <PlanBadge provider={subscription.provider} plan={quota.plan} tokenPlan={quota.tokenPlan} />
            )}
            <ChannelAttributes channel={aggregate} upstream={member} modelNames={modelNames} />
          </HStack>
          <HStack gap="2" minW="0" fontSize="xs" color="fg.muted" ps="6">
            <HStack gap="1.5" minW="0" flexShrink="0" maxW="full">
              <CornerDownRight size={12} aria-hidden="true" style={{ flexShrink: 0, opacity: 0.6 }} />
              <NameAction
                aria-label={`编辑上游渠道「${member.name}」`}
                aria-haspopup="dialog"
                fontSize="xs"
                fontWeight="400"
                whiteSpace="nowrap"
                color={member.enabled ? 'fg.muted' : 'fg.subtle'}
                title={memberSubtitle ? `${member.name} · ${memberSubtitle}` : member.name}
                onClick={() => onEdit(member.id)}
              >
                <Text as="span" truncate>
                  {member.name}
                </Text>
              </NameAction>
            </HStack>
            {!member.enabled && (
              <Text as="span" color="fg.subtle" flexShrink="0" whiteSpace="nowrap">
                （已禁用）
              </Text>
            )}
            {memberSubtitle && (
              <Text
                as="span"
                flex="1"
                minW="0"
                display={{ base: 'none', xl: 'inline' }}
                color="fg.subtle"
                truncate
                title={memberSubtitle}
              >
                {memberSubtitle}
              </Text>
            )}
          </HStack>
        </Stack>
      }
      metrics={
        subscription && subscriptionCaps ? (
          <>
            <SubscriptionQuota
              capabilities={subscriptionCaps}
              channelId={member.id}
              enabled={member.enabled}
              reauthorizationRequired={!!subscription.errorCode}
            />
            <ConcurrencyCell active={subscription.active} maximum={subscription.maxConcurrent} />
            <MultiplierCell channel={aggregate} modelNames={modelNames} />
          </>
        ) : (
          <>
            <AmountCell mobileLabel="24h" value={rowSpending?.last24Hours} currency={spending?.currency} />
            <AmountCell mobileLabel="30d" value={rowSpending?.last30Days} currency={spending?.currency} />
            <ConcurrencyCell active={member.active} maximum={member.maxConcurrent} />
            <MultiplierCell channel={aggregate} modelNames={modelNames} />
          </>
        )
      }
    />
  );
}

/** 1:N 聚合池行（含 0 子渠道空聚合）：主行展示健康与指标汇总，可展开查看各子渠道明细。 */
function PoolAggregateRow({
  aggregate,
  members,
  tableKind,
  showRouting = false,
  spending,
  healthByChannel,
  modelNames,
  providerCounts,
  subscriptionCapabilities,
  expanded,
  onToggle,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: {
  aggregate: CatalogChannel;
  members: readonly ResolvedMember[];
  tableKind: TableKind;
  showRouting?: boolean;
  spending: SpendingInfo;
  healthByChannel: HealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
  expanded: boolean;
  onToggle: () => void;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onClone: (templateId: string, options?: CloneOptions) => void;
  onSync: (entry: ChannelSyncEntry) => void;
}) {
  const tiers = memberTiers(members);
  const memberChannels = members.map((m) => m.channel);
  const subscriptionMembers = members.filter((m) => Boolean(m.channel.subscription));
  const defaultTemplateMember =
    subscriptionMembers.find((m) => m.channel.enabled) ??
    subscriptionMembers[0] ??
    members.find((m) => m.channel.enabled) ??
    members[0];
  const allSubscriptions = members.length > 0 && subscriptionMembers.length === members.length;
  const canSyncPool = subscriptionMembers.some((m) => {
    const provider = m.channel.subscription?.provider;
    return provider ? (providerCounts.get(provider) ?? 0) > 1 : false;
  });
  const hasSubscriptions = subscriptionMembers.length > 0;
  const enabledCount = memberChannels.filter((m) => m.enabled).length;
  const totalActive = memberChannels.reduce((sum, m) => sum + (m.subscription ? m.subscription.active : m.active), 0);
  const allBounded =
    memberChannels.length > 0 &&
    memberChannels.every((m) => (m.subscription ? m.subscription.maxConcurrent : m.maxConcurrent) !== null);
  const totalMax = allBounded
    ? memberChannels.reduce(
        (sum, m) => sum + ((m.subscription ? m.subscription.maxConcurrent : m.maxConcurrent) ?? 0),
        0,
      )
    : null;
  const concurrencyDetail = memberChannels.length
    ? memberChannels
        .map((m) => {
          const active = m.subscription ? m.subscription.active : m.active;
          const max = m.subscription ? m.subscription.maxConcurrent : m.maxConcurrent;
          return `${m.name} ${active}${max !== null ? `/${max}` : ''}`;
        })
        .join('、')
    : undefined;
  const collapsedNotices: ChannelNotice[] = expanded
    ? []
    : memberChannels.flatMap((m) =>
        channelNotices(m, healthByChannel.get(m.id)).map((notice) => ({
          ...notice,
          key: `${m.id}:${notice.key}`,
          text: `${m.name}：${notice.text}`,
        })),
      );
  const sum24h =
    !hasSubscriptions && spending
      ? sumDecimalStrings(memberChannels.map((m) => spending.byChannel.get(m.id)?.last24Hours ?? '0'))
      : undefined;
  const sum30d =
    !hasSubscriptions && spending
      ? sumDecimalStrings(memberChannels.map((m) => spending.byChannel.get(m.id)?.last30Days ?? '0'))
      : undefined;
  const spendingDetail24h =
    !hasSubscriptions && spending && memberChannels.length
      ? `子渠道合计：${memberChannels
          .map((m) => `${m.name} ${displayAmount(spending.byChannel.get(m.id)?.last24Hours ?? '0', spending.currency)}`)
          .join('、')}`
      : undefined;
  const spendingDetail30d =
    !hasSubscriptions && spending && memberChannels.length
      ? `子渠道合计：${memberChannels
          .map((m) => `${m.name} ${displayAmount(spending.byChannel.get(m.id)?.last30Days ?? '0', spending.currency)}`)
          .join('、')}`
      : undefined;
  const previewNames = memberChannels.map((m) => m.name).join('、');
  const status = aggregateStatus(aggregate, members, healthByChannel);
  const ring = aggregate.enabled ? 'bg.panel' : 'bg.subtle';
  return (
    <>
      <ChannelRowFrame
        channel={aggregate}
        tableKind={tableKind}
        showRouting={showRouting}
        notices={collapsedNotices}
        onRowClick={members.length > 0 ? onToggle : undefined}
        onEdit={onEdit}
        onHealth={onHealth}
        onGrant={onGrant}
        onQuickAdd={
          defaultTemplateMember
            ? () =>
                onClone(defaultTemplateMember.channel.id, {
                  sourceAggregateId: aggregate.id,
                  defaultAggregates: [
                    {
                      id: aggregate.id,
                      priority: defaultTemplateMember.priority,
                      weight: defaultTemplateMember.weight,
                    },
                  ],
                })
            : undefined
        }
        quickAddLabel={allSubscriptions ? '快捷添加订阅号' : '快捷添加子渠道'}
        onSync={canSyncPool ? () => onSync({ kind: 'aggregate', aggregateId: aggregate.id }) : undefined}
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
              <ChannelIcon channel={aggregate} status={status} ring={ring} />
              <NameAction
                aria-haspopup="dialog"
                fontSize="sm"
                fontWeight="600"
                color={aggregate.enabled ? textColor : 'fg.muted'}
                flexShrink="1"
                onClick={() => onEdit(aggregate.id)}
              >
                <Text as="span" truncate>
                  {aggregate.name}
                </Text>
              </NameAction>
              <ChannelAttributes channel={aggregate} modelNames={modelNames} />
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
          </Stack>
        }
        metrics={
          !members.length || hasSubscriptions ? (
            <>
              <HStack gap="1.5" minW="0" minH="5">
                <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                  {hasSubscriptions ? '5h' : '24h'}
                </Text>
                <Text as="span" fontSize="sm" color="fg.subtle">
                  —
                </Text>
              </HStack>
              <HStack gap="1.5" minW="0" minH="5">
                <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                  {hasSubscriptions ? '7d' : '30d'}
                </Text>
                <Text as="span" fontSize="sm" color="fg.subtle">
                  —
                </Text>
              </HStack>
              <ConcurrencyCell
                active={totalActive}
                maximum={members.length ? totalMax : null}
                tooltip={concurrencyDetail}
              />
              <MultiplierCell channel={aggregate} modelNames={modelNames} />
            </>
          ) : (
            <>
              <AmountCell mobileLabel="24h" value={sum24h} currency={spending?.currency} tooltip={spendingDetail24h} />
              <AmountCell mobileLabel="30d" value={sum30d} currency={spending?.currency} tooltip={spendingDetail30d} />
              <ConcurrencyCell active={totalActive} maximum={totalMax} tooltip={concurrencyDetail} />
              <MultiplierCell channel={aggregate} modelNames={modelNames} />
            </>
          )
        }
      />
      {members.length > 0 && (
        <Collapsible.Root open={expanded} lazyMount>
          <Collapsible.Content css={{ '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }}>
            {tiers.map((tier, tierIndex) => {
              const tierTotalWeight = tier.reduce((sum, item) => sum + item.weight, 0);
              const tierLevel = tierIndex === 0 ? 'top' : tierIndex === tiers.length - 1 ? 'bottom' : 'middle';
              return tier.map(({ channel: member, priority, weight }, memberIndex) => {
                const routing: MemberRouting = {
                  priority: tiers.length > 1 ? { value: priority, tier: tierLevel } : undefined,
                  weight:
                    tier.length > 1
                      ? {
                          value: weight,
                          total: tierTotalWeight,
                          sharePercent: tierTotalWeight > 0 ? (weight / tierTotalWeight) * 100 : 100 / tier.length,
                        }
                      : undefined,
                  tierBoundary: tierIndex > 0 && memberIndex === 0,
                };
                return (
                  <LeafChannelRow
                    key={`${aggregate.id}:${member.id}`}
                    channel={member}
                    tableKind={tableKind}
                    showRouting={showRouting}
                    spending={spending}
                    healthByChannel={healthByChannel}
                    modelNames={modelNames}
                    providerCounts={providerCounts}
                    subscriptionCapabilities={subscriptionCapabilities}
                    parentAggregate={{ id: aggregate.id, priority, weight }}
                    routing={routing}
                    indented
                    onEdit={onEdit}
                    onHealth={onHealth}
                    onGrant={onGrant}
                    onClone={onClone}
                    onSync={onSync}
                  />
                );
              });
            })}
          </Collapsible.Content>
        </Collapsible.Root>
      )}
    </>
  );
}

const tableHeaders: Record<TableKind, { name: string; first: string; second: string }> = {
  api: { name: 'API 渠道', first: '近 24 小时', second: '近 30 天' },
  subscription: { name: '订阅渠道', first: '5h 额度', second: '7d 额度' },
};

function TableHeader({ kind, showRouting }: { kind: TableKind; showRouting: boolean }) {
  const header = tableHeaders[kind];
  const cols = showRouting
    ? kind === 'subscription'
      ? subscriptionMetricColumnsWithRouting
      : apiMetricColumnsWithRouting
    : kind === 'subscription'
      ? subscriptionMetricColumns
      : apiMetricColumns;
  return (
    <Grid
      display={{ base: 'none', lg: 'grid' }}
      templateColumns={showRouting ? outerColumnsWithRouting : outerColumns}
      columnGap={showRouting ? outerColumnGapWithRouting : outerColumnGap}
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
      <Text>{header.name}</Text>
      {showRouting && <Text>优先级 / 权重</Text>}
      <Grid templateColumns={cols} columnGap={showRouting ? metricColumnGapWithRouting : metricColumnGap} minW="0">
        <Text>{header.first}</Text>
        <Text>{header.second}</Text>
        <Text>并发</Text>
        <Text>倍率</Text>
      </Grid>
      <Box />
    </Grid>
  );
}

function HomogeneousChannelTable({
  kind,
  channels,
  resolveMembers,
  spending,
  healthByChannel,
  modelNames,
  providerCounts,
  subscriptionCapabilities,
  isPoolExpanded,
  onTogglePool,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: {
  kind: TableKind;
  channels: readonly CatalogChannel[];
  resolveMembers: (c: CatalogChannel) => ResolvedMember[];
  spending: SpendingInfo;
  healthByChannel: HealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
  isPoolExpanded: (channel: CatalogChannel) => boolean;
  onTogglePool: (channel: CatalogChannel) => void;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onClone: (templateId: string, options?: CloneOptions) => void;
  onSync: (entry: ChannelSyncEntry) => void;
}) {
  const showRouting = channels.some((channel) => channel.type === 'aggregate' && resolveMembers(channel).length > 1);
  return (
    <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
      <TableHeader kind={kind} showRouting={showRouting} />
      <Box>
        {channels.map((channel) => {
          if (channel.type !== 'aggregate') {
            return (
              <LeafChannelRow
                key={channel.id}
                channel={channel}
                tableKind={kind}
                showRouting={showRouting}
                spending={spending}
                healthByChannel={healthByChannel}
                modelNames={modelNames}
                providerCounts={providerCounts}
                subscriptionCapabilities={subscriptionCapabilities}
                onEdit={onEdit}
                onHealth={onHealth}
                onGrant={onGrant}
                onClone={onClone}
                onSync={onSync}
              />
            );
          }
          const members = resolveMembers(channel);
          if (members.length === 1) {
            return (
              <AliasAggregateRow
                key={channel.id}
                aggregate={channel}
                member={members[0]}
                tableKind={kind}
                showRouting={showRouting}
                spending={spending}
                healthByChannel={healthByChannel}
                modelNames={modelNames}
                providerCounts={providerCounts}
                subscriptionCapabilities={subscriptionCapabilities}
                onEdit={onEdit}
                onHealth={onHealth}
                onGrant={onGrant}
                onClone={onClone}
                onSync={onSync}
              />
            );
          }
          return (
            <PoolAggregateRow
              key={channel.id}
              aggregate={channel}
              members={members}
              tableKind={kind}
              showRouting={showRouting}
              spending={spending}
              healthByChannel={healthByChannel}
              modelNames={modelNames}
              providerCounts={providerCounts}
              subscriptionCapabilities={subscriptionCapabilities}
              expanded={isPoolExpanded(channel)}
              onToggle={() => onTogglePool(channel)}
              onEdit={onEdit}
              onHealth={onHealth}
              onGrant={onGrant}
              onClone={onClone}
              onSync={onSync}
            />
          );
        })}
      </Box>
    </Box>
  );
}

/** 按底层资源性质（API 消费 vs 订阅额度）自动拆分为同构表，避免异类指标混排。 */
function ChannelTable({
  channels,
  resolveMembers,
  spending,
  healthByChannel,
  modelNames,
  providerCounts,
  subscriptionCapabilities,
  isPoolExpanded,
  onTogglePool,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: {
  channels: readonly CatalogChannel[];
  resolveMembers: (c: CatalogChannel) => ResolvedMember[];
  spending: SpendingInfo;
  healthByChannel: HealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
  isPoolExpanded: (channel: CatalogChannel) => boolean;
  onTogglePool: (channel: CatalogChannel) => void;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onClone: (templateId: string, options?: CloneOptions) => void;
  onSync: (entry: ChannelSyncEntry) => void;
}) {
  const apiChannels = channels.filter((c) => channelTableKind(c, resolveMembers) === 'api');
  const subscriptionChannels = channels.filter((c) => channelTableKind(c, resolveMembers) === 'subscription');
  const groups: { kind: TableKind; items: CatalogChannel[] }[] = [
    ...(apiChannels.length ? [{ kind: 'api' as const, items: apiChannels }] : []),
    ...(subscriptionChannels.length ? [{ kind: 'subscription' as const, items: subscriptionChannels }] : []),
  ];
  return (
    <Stack gap="3.5">
      {groups.map(({ kind, items }) => (
        <HomogeneousChannelTable
          key={kind}
          kind={kind}
          channels={items}
          resolveMembers={resolveMembers}
          spending={spending}
          healthByChannel={healthByChannel}
          modelNames={modelNames}
          providerCounts={providerCounts}
          subscriptionCapabilities={subscriptionCapabilities}
          isPoolExpanded={isPoolExpanded}
          onTogglePool={onTogglePool}
          onEdit={onEdit}
          onHealth={onHealth}
          onGrant={onGrant}
          onClone={onClone}
          onSync={onSync}
        />
      ))}
    </Stack>
  );
}

function matchesQuery(channel: CatalogChannel, members: readonly ResolvedMember[], query: string) {
  if (!query) return true;
  const hit = (c: CatalogChannel) =>
    c.name.toLowerCase().includes(query) ||
    (c.description?.toLowerCase().includes(query) ?? false) ||
    (c.baseUrl?.toLowerCase().includes(query) ?? false) ||
    (c.subscription?.email?.toLowerCase().includes(query) ?? false);
  return hit(channel) || members.some(({ channel: m }) => hit(m));
}

function hasIssue(channel: CatalogChannel, members: readonly ResolvedMember[], healthByChannel: HealthMap) {
  if (channelNotices(channel, healthByChannel.get(channel.id)).length > 0) return true;
  return members.some(({ channel: m }) => channelNotices(m, healthByChannel.get(m.id)).length > 0);
}

function ChannelList({
  catalog,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: {
  catalog: Catalog;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onClone: (templateId: string, options?: CloneOptions) => void;
  onSync: (entry: ChannelSyncEntry) => void;
}) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [poolOverrides, setPoolOverrides] = useState<Map<string, boolean>>(() => new Map());
  const [ungroupedOpen, setUngroupedOpen] = useState(true);

  const modelNames = useMemo(() => new Map(catalog.models.map((m) => [m.id, m.name])), [catalog.models]);
  const providerCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const channel of catalog.channels) {
      const provider = channel.subscription?.provider;
      if (provider) counts.set(provider, (counts.get(provider) ?? 0) + 1);
    }
    return counts;
  }, [catalog.channels]);
  const spendingQuery = useQuery(trpc.admin.channelSpending.queryOptions());
  const healthQuery = useQuery(trpc.admin.channelHealth.summary.queryOptions(undefined, { refetchInterval: 30_000 }));
  const spending: SpendingInfo = useMemo(
    () =>
      spendingQuery.data && {
        currency: spendingQuery.data.currency,
        byChannel: new Map(spendingQuery.data.channels.map((row) => [row.channelId, row])),
      },
    [spendingQuery.data],
  );
  const healthByChannel: HealthMap = useMemo(
    () => new Map((healthQuery.data?.items ?? []).map((item) => [item.channelId, item])),
    [healthQuery.data],
  );
  const { exposed, ungrouped, referencedBy, resolveMembers } = useMemo(
    () => organizeChannels(catalog.channels),
    [catalog.channels],
  );

  const handleClone = (templateId: string, options?: CloneOptions) => {
    if (options?.sourceAggregateId) {
      onClone(templateId, options);
      return;
    }
    const parents = referencedBy.get(templateId) ?? [];
    const primaryId = options?.defaultAggregates?.[0]?.id;
    const orderedParents = primaryId
      ? [...parents].sort((a, b) => Number(b.id === primaryId) - Number(a.id === primaryId))
      : parents;
    if (orderedParents.length > 0) {
      onClone(templateId, {
        defaultAggregates: orderedParents.map((parent) => {
          const member = parent.members.find((item) => item.channelId === templateId);
          return {
            id: parent.id,
            priority: member?.priority ?? 0,
            weight: member?.weight ?? 1,
          };
        }),
      });
      return;
    }
    onClone(templateId, options);
  };

  const query = search.trim().toLowerCase();
  const issueCount = useMemo(
    () => [...exposed, ...ungrouped].filter((c) => hasIssue(c, resolveMembers(c), healthByChannel)).length,
    [exposed, ungrouped, resolveMembers, healthByChannel],
  );
  const effectiveFilter: StatusFilter = statusFilter === 'issues' && issueCount === 0 ? 'all' : statusFilter;

  const filterList = (list: readonly CatalogChannel[]) =>
    list.filter((c) => {
      const members = resolveMembers(c);
      if (effectiveFilter === 'enabled' && !c.enabled) return false;
      if (effectiveFilter === 'issues' && !hasIssue(c, members, healthByChannel)) return false;
      return matchesQuery(c, members, query);
    });

  const visibleExposed = filterList(exposed);
  const visibleUngrouped = filterList(ungrouped);

  const defaultExpanded = (c: CatalogChannel) => channelTableKind(c, resolveMembers) === 'subscription';
  const isPoolExpanded = (c: CatalogChannel) => Boolean(query) || (poolOverrides.get(c.id) ?? defaultExpanded(c));
  const pools = visibleExposed.filter((c) => c.type === 'aggregate' && resolveMembers(c).length > 1);
  const allPoolsExpanded = pools.length > 0 && pools.every((c) => poolOverrides.get(c.id) ?? defaultExpanded(c));
  const togglePool = (c: CatalogChannel) =>
    setPoolOverrides((previous) => {
      const next = new Map(previous);
      const current = previous.get(c.id) ?? defaultExpanded(c);
      next.set(c.id, !current);
      return next;
    });
  const toggleAllPools = () =>
    setPoolOverrides((previous) => {
      const next = new Map(previous);
      const target = !allPoolsExpanded;
      for (const pool of pools) next.set(pool.id, target);
      return next;
    });

  const filterItems = [
    { value: 'all' as const, label: '全部' },
    { value: 'enabled' as const, label: '仅启用' },
    ...(issueCount > 0 ? [{ value: 'issues' as const, label: `异常 (${issueCount})` }] : []),
  ];

  const hasVisible = visibleExposed.length > 0 || visibleUngrouped.length > 0;

  return (
    <Stack gap="5">
      <HStack justify="space-between" gap="3" flexWrap="wrap">
        <Input
          size="sm"
          type="search"
          aria-label="搜索渠道"
          placeholder="搜索渠道、上游、邮箱或地址…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          maxW={{ base: 'full', sm: '280px' }}
          borderRadius="lg"
        />
        <HStack gap="2" flexWrap="wrap">
          {pools.length > 0 && !query && (
            <Button type="button" variant="ghost" size="xs" color="fg.muted" onClick={toggleAllPools}>
              {allPoolsExpanded ? '收起全部子渠道' : '展开全部子渠道'}
            </Button>
          )}
          <ViewSwitch label="筛选渠道状态" items={filterItems} value={effectiveFilter} onChange={setStatusFilter} />
        </HStack>
      </HStack>

      {!hasVisible ? (
        <Text py="6" fontSize="sm" color="fg.muted">
          没有匹配的渠道
        </Text>
      ) : (
        <Stack gap="6">
          {visibleExposed.length > 0 && (
            <Stack as="section" gap="2.5" aria-labelledby="channels-exposed">
              <Heading as="h2" id="channels-exposed" fontSize="sm" fontWeight="600" color={textColor}>
                对外渠道{' '}
                <Text as="span" color="fg.muted" fontWeight="400">
                  ({visibleExposed.length})
                </Text>
              </Heading>
              <ChannelTable
                channels={visibleExposed}
                resolveMembers={resolveMembers}
                spending={spending}
                healthByChannel={healthByChannel}
                modelNames={modelNames}
                providerCounts={providerCounts}
                subscriptionCapabilities={catalog.subscriptionCapabilities}
                isPoolExpanded={isPoolExpanded}
                onTogglePool={togglePool}
                onEdit={onEdit}
                onHealth={onHealth}
                onGrant={onGrant}
                onClone={handleClone}
                onSync={onSync}
              />
            </Stack>
          )}

          {visibleUngrouped.length > 0 && (
            <Stack as="section" gap="0" aria-labelledby="channels-ungrouped">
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
                  <Heading as="h2" id="channels-ungrouped" fontSize="sm" fontWeight="600" color={textColor}>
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
                    <ChannelTable
                      channels={visibleUngrouped}
                      resolveMembers={resolveMembers}
                      spending={spending}
                      healthByChannel={healthByChannel}
                      modelNames={modelNames}
                      providerCounts={providerCounts}
                      subscriptionCapabilities={catalog.subscriptionCapabilities}
                      isPoolExpanded={isPoolExpanded}
                      onTogglePool={togglePool}
                      onEdit={onEdit}
                      onHealth={onHealth}
                      onGrant={onGrant}
                      onClone={handleClone}
                      onSync={onSync}
                    />
                  </Box>
                </Collapsible.Content>
              </Collapsible.Root>
            </Stack>
          )}
        </Stack>
      )}
    </Stack>
  );
}

export default function Channels() {
  const data = useQuery(trpc.admin.catalog.list.queryOptions());
  const [formState, setFormState] = useState<ChannelFormState>();
  const [syncEntry, setSyncEntry] = useState<ChannelSyncEntry>();
  const [syncNotice, setSyncNotice] = useState<{ sourceName: string; syncedCount: number }>();
  const [grantChannel, setGrantChannel] = useState<{ id: string; name: string }>();
  const [healthChannel, setHealthChannel] = useState<{ id: string; name: string }>();
  const [saved, setSaved] = useState<RouterOutputs['admin']['catalog']['saveChannel']>();
  const close = () => setFormState(undefined);
  return (
    <Stack gap="6">
      <Title
        action={
          <PrimaryButton
            size="sm"
            onClick={() => {
              setSaved(undefined);
              setSyncNotice(undefined);
              setFormState({ mode: 'create' });
            }}
          >
            添加渠道
          </PrimaryButton>
        }
      >
        渠道
      </Title>
      <ErrorText>{formError(data.error)?.message}</ErrorText>
      {grantChannel && (
        <ChannelUsersDialog
          key={grantChannel.id}
          channelId={grantChannel.id}
          channelName={grantChannel.name}
          onClose={() => setGrantChannel(undefined)}
        />
      )}
      {healthChannel && (
        <ChannelHealthDialog
          key={healthChannel.id}
          channelId={healthChannel.id}
          channelName={healthChannel.name}
          onClose={() => setHealthChannel(undefined)}
        />
      )}
      {syncNotice && (
        <HStack
          justify="space-between"
          gap="3"
          borderWidth="1px"
          borderColor="border"
          borderRadius="lg"
          px="4"
          py="3"
          role="status"
        >
          <Text fontSize="sm">
            已将「{syncNotice.sourceName}」的配置同步到 {syncNotice.syncedCount} 个订阅渠道。
          </Text>
          <IconButton
            aria-label="关闭提示"
            variant="ghost"
            size="xs"
            color="fg.muted"
            onClick={() => setSyncNotice(undefined)}
          >
            <X size={14} aria-hidden="true" />
          </IconButton>
        </HStack>
      )}
      {saved && saved.unpricedModels.length > 0 && (
        <Stack gap="3" borderWidth="1px" borderColor="border" borderRadius="lg" p="4" role="status">
          <Text fontSize="sm">
            渠道已保存，{saved.unpricedModels.length} 个模型尚未定价。请前往模型页面配置规则或从 models.dev 导入定价。
          </Text>
          <HStack columnGap="3.5" rowGap="1.5" flexWrap="wrap">
            {saved.unpricedModels.slice(0, 10).map((model) => (
              <Link
                key={model.id}
                asChild
                fontSize="xs"
                fontWeight="500"
                color={brandColor}
                _hover={{ textDecoration: 'underline' }}
              >
                <RouterLink to={`/console/models/${model.id}/pricing`}>
                  <HStack as="span" gap="1">
                    <ModelIcon model={model.name} size={12} />
                    <Text as="span">{model.name}</Text>
                  </HStack>
                </RouterLink>
              </Link>
            ))}
            <Link asChild fontSize="xs" color="fg.muted" _hover={{ color: brandColor }}>
              <RouterLink to="/console/models">前往模型页面</RouterLink>
            </Link>
          </HStack>
        </Stack>
      )}
      {data.isPending ? (
        <Loading />
      ) : (
        data.data && (
          <Fragment>
            {formState && (
              <ChannelForm
                key={
                  formState.mode === 'edit'
                    ? formState.id
                    : formState.mode === 'clone'
                      ? `clone:${formState.templateId}:${formState.sourceAggregateId ?? ''}:${(formState.defaultAggregates ?? []).map((item) => item.id).join(',')}`
                      : 'new'
                }
                initial={formState.mode === 'edit' ? data.data.channels.find((c) => c.id === formState.id) : undefined}
                template={
                  formState.mode === 'clone' ? data.data.channels.find((c) => c.id === formState.templateId) : undefined
                }
                sourceAggregateId={formState.mode === 'clone' ? formState.sourceAggregateId : undefined}
                defaultAggregates={formState.mode === 'clone' ? formState.defaultAggregates : undefined}
                data={data.data}
                close={close}
                onSaved={setSaved}
              />
            )}
            {syncEntry && (
              <ChannelSyncDialog
                key={
                  syncEntry.kind === 'aggregate'
                    ? `agg:${syncEntry.aggregateId}`
                    : `sub:${syncEntry.channelId}:${syncEntry.aggregateId ?? ''}`
                }
                entry={syncEntry}
                catalog={data.data}
                onClose={() => setSyncEntry(undefined)}
                onSynced={setSyncNotice}
              />
            )}
            {data.data.channels.length ? (
              <ChannelList
                catalog={data.data}
                onEdit={(id) => {
                  setSyncNotice(undefined);
                  setFormState({ mode: 'edit', id });
                }}
                onHealth={(c) => setHealthChannel(c)}
                onGrant={(c) => setGrantChannel({ id: c.id, name: c.name })}
                onClone={(templateId, options) => {
                  setSaved(undefined);
                  setSyncNotice(undefined);
                  setFormState({
                    mode: 'clone',
                    templateId,
                    sourceAggregateId: options?.sourceAggregateId,
                    defaultAggregates: options?.defaultAggregates,
                  });
                }}
                onSync={(entry) => {
                  setSyncNotice(undefined);
                  setSyncEntry(entry);
                }}
              />
            ) : (
              <Text fontSize="sm" color="fg.muted">
                暂无渠道
              </Text>
            )}
          </Fragment>
        )
      )}
    </Stack>
  );
}

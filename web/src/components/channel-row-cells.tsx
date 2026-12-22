import { Box, HStack, Progress, Stack, Text } from '@chakra-ui/react';
import { ArrowLeftRight, Cable, ChevronRight, CircleAlert, FileText, Lock, Minimize2, ShieldCheck } from 'lucide-react';

import {
  type CatalogChannel,
  type ChannelNotice,
  channelModerationSummary,
  type MemberRouting,
  responsesRequestCompressionLabels,
  responsesWebsocketModeLabels,
} from '../lib/channels';
import { displayAmount, displayMultiplier } from '../lib/format';
import { brandColor, textColor } from '../lib/theme';
import { Tooltip } from './icon-button';
import { Attribute } from './ui';

export function ChannelAttributes({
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
  const selfMod = channelModerationSummary(c.moderation);
  const upstreamMod = upstream ? channelModerationSummary(upstream.moderation) : null;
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
export function AmountCell({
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
export function ConcurrencyCell({
  active,
  maximum,
  tooltip,
}: {
  active: number;
  maximum: number | null;
  tooltip?: string;
}) {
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
export function MultiplierCell({
  channel: c,
  modelNames,
}: {
  channel: CatalogChannel;
  modelNames: Map<string, string>;
}) {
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
export function RoutingCell({ routing, enabled }: { routing: MemberRouting; enabled: boolean }) {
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

export function NoticeStrip({ notices, indented = false }: { notices: readonly ChannelNotice[]; indented?: boolean }) {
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

export function ExpandChevron({ expanded, size = 14 }: { expanded: boolean; size?: number }) {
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

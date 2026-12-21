import { Box, Button, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, CheckCheck, Eye } from 'lucide-react';
import { type MouseEvent, useMemo, useState } from 'react';

import { ChannelHealthDialog, HealthStatusLabel } from '../components/channel-health-dialog';
import { StatusDot } from '../components/channel-icon';
import { IconButton } from '../components/icon-button';
import { ErrorText, Loading, NameAction, PageControls, Title } from '../components/ui';
import { ViewSwitch } from '../components/view-switch';
import { refreshChannelHealth } from '../lib/cache';
import {
  type ChannelHealthStatus,
  formatAvailabilityRate,
  formatLatencyMs,
  healthDimensionLabels,
  healthSourceLabels,
  healthStatusLabels,
} from '../lib/channel-health';
import { channelTypeLabels } from '../lib/channels';
import { formError, localDateTime } from '../lib/format';
import { textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';

type Tab = 'overview' | 'alerts' | 'all';

const overviewOuterColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 1.2fr) minmax(0, 2.8fr) 52px',
};
const overviewOuterAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const overviewMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: '96px 84px 84px 84px 92px 68px',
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

export default function ChannelHealth() {
  const [tab, setTab] = useState<Tab>('overview');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<{ id: string; name: string }>();

  const summary = useQuery(trpc.admin.channelHealth.summary.queryOptions(undefined, { refetchInterval: 30_000 }));
  const eventsQuery = useQuery(
    trpc.admin.channelHealth.events.queryOptions(
      { filter: tab === 'alerts' ? 'alerts' : 'all', page },
      { enabled: tab !== 'overview' },
    ),
  );
  const acknowledge = useMutation(
    trpc.admin.channelHealth.acknowledge.mutationOptions({ onSuccess: refreshChannelHealth }),
  );

  const sortedChannels = useMemo(() => {
    const items = [...(summary.data?.items ?? [])];
    items.sort((a, b) => {
      if (a.enabled !== b.enabled) return Number(b.enabled) - Number(a.enabled);
      const orderDiff = statusOrder[a.status] - statusOrder[b.status];
      if (orderDiff !== 0) return orderDiff;
      return a.channelName.localeCompare(b.channelName);
    });
    return items;
  }, [summary.data]);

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

      <ErrorText>{formError(summary.error ?? eventsQuery.error ?? acknowledge.error)?.message}</ErrorText>

      {tab === 'overview' ? (
        summary.isPending ? (
          <Loading />
        ) : sortedChannels.length ? (
          <Stack gap="3">
            {summary.data && (
              <Text fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
                最近评估：{localDateTime(summary.data.evaluatedAt)}，统计窗口：近 {summary.data.windowMinutes}{' '}
                分钟（仅用于展示与预警）
              </Text>
            )}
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
                <Grid templateColumns={overviewMetricColumns} columnGap={{ base: '3', xl: '4' }} minW="0">
                  <Text>状态</Text>
                  <Text textAlign="end">可用率</Text>
                  <Text textAlign="end">P50 TTFT</Text>
                  <Text textAlign="end">P95 TTFT</Text>
                  <Text textAlign="end">故障 / 有效</Text>
                  <Text textAlign="end">健康分</Text>
                </Grid>
                <Box />
              </Grid>
              <Box>
                {sortedChannels.map((item) => {
                  const primaryReason = item.reasons[0]?.message;
                  return (
                    <Box
                      key={item.channelId}
                      as="article"
                      aria-label={item.channelName}
                      bg={item.enabled ? 'bg.panel' : 'bg.subtle'}
                      borderTopWidth="1px"
                      borderColor="border.muted"
                      _first={{ borderTopWidth: '0' }}
                      transition="background-color 0.15s ease"
                      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                      _hover={{ bg: item.enabled ? 'bg.subtle' : undefined }}
                    >
                      <Grid
                        templateColumns={overviewOuterColumns}
                        templateAreas={overviewOuterAreas}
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
                          <HStack gap="2" minW="0">
                            <NameAction
                              aria-haspopup="dialog"
                              fontSize="sm"
                              fontWeight="600"
                              color={item.enabled ? textColor : 'fg.muted'}
                              onClick={() => setSelected({ id: item.channelId, name: item.channelName })}
                            >
                              <Text as="span" truncate>
                                {item.channelName}
                              </Text>
                            </NameAction>
                            <Text as="span" fontSize="xs" color="fg.subtle" flexShrink="0">
                              {channelTypeLabels[item.channelType]}
                            </Text>
                            {!item.enabled && (
                              <Text as="span" fontSize="xs" color="fg.subtle" flexShrink="0">
                                已停用
                              </Text>
                            )}
                          </HStack>
                          {primaryReason && (
                            <Text
                              fontSize="xs"
                              color={item.status === 'unhealthy' ? 'fg.error' : 'orange.fg'}
                              truncate
                              title={primaryReason}
                            >
                              {primaryReason}
                            </Text>
                          )}
                        </Stack>

                        <Grid
                          gridArea="metrics"
                          templateColumns={overviewMetricColumns}
                          columnGap={{ base: '3', xl: '4' }}
                          rowGap="2"
                          alignItems="center"
                          minW="0"
                        >
                          <Box>
                            {item.enabled ? (
                              <HealthStatusLabel status={item.status} />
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
                                item.metrics.availabilityRate !== null && item.metrics.availabilityRate < 0.85
                                  ? 'fg.error'
                                  : textColor
                              }
                            >
                              {formatAvailabilityRate(item.metrics.availabilityRate)}
                            </Text>
                          </HStack>

                          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
                            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                              P50 TTFT
                            </Text>
                            <Text fontSize="sm" color="fg.muted" fontVariantNumeric="tabular-nums">
                              {formatLatencyMs(item.metrics.p50TtftMs)}
                            </Text>
                          </HStack>

                          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
                            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                              P95 TTFT
                            </Text>
                            <Text fontSize="sm" color="fg.muted" fontVariantNumeric="tabular-nums">
                              {formatLatencyMs(item.metrics.p95TtftMs)}
                            </Text>
                          </HStack>

                          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
                            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                              故障 / 有效
                            </Text>
                            <Text
                              fontSize="sm"
                              fontVariantNumeric="tabular-nums"
                              color={item.metrics.faultCount > 0 ? 'fg.error' : 'fg.muted'}
                            >
                              {item.metrics.faultCount} / {item.metrics.effectiveAttempts}
                            </Text>
                          </HStack>

                          <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
                            <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                              健康分
                            </Text>
                            <Text fontSize="sm" fontWeight="500" color={textColor} fontVariantNumeric="tabular-nums">
                              {item.score !== null ? item.score : '—'}
                            </Text>
                          </HStack>
                        </Grid>

                        <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }}>
                          <IconButton
                            size="sm"
                            variant="ghost"
                            aria-label={`查看「${item.channelName}」健康详情`}
                            aria-haspopup="dialog"
                            onClick={() => setSelected({ id: item.channelId, name: item.channelName })}
                          >
                            <Eye size={16} aria-hidden="true" />
                          </IconButton>
                        </HStack>
                      </Grid>
                    </Box>
                  );
                })}
              </Box>
            </Box>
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

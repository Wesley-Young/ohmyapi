import { Box, Button, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, CheckCheck, CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { refreshChannelHealth } from '../lib/cache';
import {
  breakerStateLabels,
  type ChannelHealthDetail,
  type ChannelHealthRange,
  type ChannelHealthStatus,
  formatAvailabilityRate,
  formatCacheHitRate,
  formatLatencyMs,
  healthDimensionLabels,
  healthRangeLabels,
  healthSourceLabels,
  healthStatusColors,
  healthStatusLabels,
  readCacheQuality,
} from '../lib/channel-health';
import { channelTypeLabels } from '../lib/channels';
import { compactCount, formError, localDateTime, localTime } from '../lib/format';
import { textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { ModelLabel } from './brand-icon';
import { ChannelCacheChart } from './channel-cache-chart';
import { StatusDot } from './channel-icon';
import { Tooltip } from './icon-button';
import { ErrorText, Facts, FormDialog, Loading, Section } from './ui';
import { ViewSwitch } from './view-switch';

const rangeItems = [
  { value: '3h' as const, label: healthRangeLabels['3h'] },
  { value: '24h' as const, label: healthRangeLabels['24h'] },
  { value: '7d' as const, label: healthRangeLabels['7d'] },
];

const healthStatusTextColors = {
  healthy: 'fg.muted',
  degraded: 'orange.fg',
  unhealthy: 'fg.error',
  idle: 'fg.muted',
} satisfies Record<ChannelHealthStatus, string>;

/** 健康状态呈现：统一使用状态点配文本，异常与亚健康以语义色和字重区分。 */
export function HealthStatusLabel({ status }: { status: ChannelHealthStatus }) {
  const alert = status === 'unhealthy' || status === 'degraded';
  return (
    <HStack
      as="span"
      gap="1.5"
      fontSize="sm"
      fontWeight={alert ? '500' : undefined}
      color={healthStatusTextColors[status]}
      whiteSpace="nowrap"
    >
      <StatusDot color={healthStatusColors[status]} ring="transparent" />
      <Text as="span">{healthStatusLabels[status]}</Text>
    </HStack>
  );
}

function timelineColor(point: ChannelHealthDetail['timeline'][number]) {
  if (point.effectiveAttempts === 0) return 'border';
  const rate = point.availabilityRate ?? 1;
  if (rate < 0.5) return 'red.500';
  if (rate < 0.85) return 'orange.400';
  return 'green.500';
}

function AvailabilityTimeline({
  points,
  range,
}: {
  points: ChannelHealthDetail['timeline'];
  range: ChannelHealthRange;
}) {
  if (!points.length) {
    return (
      <Text fontSize="sm" color="fg.muted">
        暂无趋势数据
      </Text>
    );
  }
  const first = points[0];
  const last = points[points.length - 1];
  const dense = points.length > 48;
  const formatEdge = (iso: string) => (range === '7d' ? localDateTime(iso) : localTime.format(new Date(iso)));
  return (
    <Stack gap="2">
      <HStack
        gap={dense ? { base: '1px', sm: '2px' } : { base: '2px', sm: '3px' }}
        h="32px"
        align="stretch"
        role="img"
        aria-label="可用性时间线"
      >
        {points.map((point) => {
          const ttftTip =
            point.p50TtftMs !== null || point.p95TtftMs !== null
              ? ` · TTFT P50 ${formatLatencyMs(point.p50TtftMs)} / P95 ${formatLatencyMs(point.p95TtftMs)}`
              : '';
          const cacheTip = point.cacheHitRate !== null ? ` · 缓存率 ${formatCacheHitRate(point.cacheHitRate)}` : '';
          const tip =
            point.effectiveAttempts > 0
              ? `${localDateTime(point.bucketStart)} · 可用率 ${formatAvailabilityRate(point.availabilityRate)}（成功 ${point.successCount} / 故障 ${point.faultCount}）${cacheTip}${ttftTip}`
              : `${localDateTime(point.bucketStart)} · 暂无有效样本`;
          return (
            <Tooltip key={point.bucketStart} content={tip}>
              <Box
                flex="1"
                minW="0"
                borderRadius={dense ? '2px' : 'sm'}
                bg={timelineColor(point)}
                opacity={point.effectiveAttempts > 0 ? 0.92 : 0.45}
                transition="opacity 0.15s ease"
                _hover={{ opacity: 1 }}
                tabIndex={0}
              />
            </Tooltip>
          );
        })}
      </HStack>
      <HStack justify="space-between" fontSize="xs" color="fg.subtle" fontVariantNumeric="tabular-nums">
        <Text>{formatEdge(first.bucketStart)}</Text>
        <Text>{formatEdge(last.bucketStart)}</Text>
      </HStack>
    </Stack>
  );
}

function ErrorBreakdownBar({ metrics }: { metrics: ChannelHealthDetail['rangeMetrics'] }) {
  const items = [
    { label: '有效请求', value: metrics.effectiveAttempts },
    { label: '成功', value: metrics.successCount },
    { label: '上游 5xx', value: metrics.upstreamErrorCount, warn: metrics.upstreamErrorCount > 0 },
    { label: '超时', value: metrics.timeoutCount, warn: metrics.timeoutCount > 0 },
    { label: '限流 429', value: metrics.rateLimitCount, warn: metrics.rateLimitCount > 0 },
    { label: '鉴权 401/403', value: metrics.authErrorCount, warn: metrics.authErrorCount > 0 },
    { label: '模型 404', value: metrics.modelNotFoundCount, warn: metrics.modelNotFoundCount > 0 },
    { label: '切流次数', value: metrics.failoverCount },
  ];
  return (
    <Grid
      templateColumns={{ base: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' }}
      gap="2.5"
      p="3"
      borderWidth="1px"
      borderColor="border"
      borderRadius="lg"
      bg="bg.subtle"
    >
      {items.map((item) => (
        <Stack key={item.label} gap="0.5" minW="0">
          <Text fontSize="xs" color="fg.muted">
            {item.label}
          </Text>
          <Text
            fontSize="sm"
            fontWeight="600"
            color={item.warn ? 'fg.error' : textColor}
            fontVariantNumeric="tabular-nums"
          >
            {item.value.toLocaleString()}
          </Text>
        </Stack>
      ))}
    </Grid>
  );
}

/** 渠道健康度详情弹窗：展示实时可用性评估、趋势时间线、模型/子渠道拆解、错误样本和状态变更记录。 */
export function ChannelHealthDialog({
  channelId,
  channelName,
  onClose,
}: {
  channelId: string;
  channelName: string;
  onClose: () => void;
}) {
  const [range, setRange] = useState<ChannelHealthRange>('24h');
  const query = useQuery(trpc.admin.channelHealth.detail.queryOptions({ channelId, range }));
  const acknowledge = useMutation(
    trpc.admin.channelHealth.acknowledge.mutationOptions({ onSuccess: refreshChannelHealth }),
  );
  const data = query.data;
  const cacheQuality = readCacheQuality(data?.channel.extensions);

  return (
    <FormDialog open title={`健康详情 · ${channelName}`} busy={acknowledge.isPending} onClose={onClose} size="xl">
      <Stack gap="6">
        <ErrorText>{formError(query.error ?? acknowledge.error)?.message}</ErrorText>
        {query.isPending ? (
          <Loading />
        ) : (
          data && (
            <>
              <Facts
                items={[
                  { label: '当前状态', value: <HealthStatusLabel status={data.channel.status} /> },
                  {
                    label: '健康分',
                    value: (
                      <Text as="span" fontVariantNumeric="tabular-nums">
                        {data.channel.score !== null ? `${data.channel.score} / 100` : '—'}
                      </Text>
                    ),
                  },
                  {
                    label: `可用率（近 ${data.channel.metrics.windowMinutes}m）`,
                    value: (
                      <Text as="span" fontVariantNumeric="tabular-nums">
                        {formatAvailabilityRate(data.channel.metrics.availabilityRate)}
                      </Text>
                    ),
                  },
                  {
                    label: `缓存率（近 ${data.channel.metrics.windowMinutes}m）`,
                    value:
                      data.channel.metrics.cacheSampleCount > 0 ? (
                        <HStack
                          as="span"
                          gap="1.5"
                          fontVariantNumeric="tabular-nums"
                          title={`缓存读取 ${compactCount(data.channel.metrics.cacheReadTokens)} / 上下文 ${compactCount(data.channel.metrics.cacheContextTokens)}（${data.channel.metrics.cacheSampleCount.toLocaleString()} 次采样）`}
                        >
                          <Text as="span">{formatCacheHitRate(data.channel.metrics.cacheHitRate)}</Text>
                          <Text as="span" fontSize="xs" fontWeight="400" color="fg.muted">
                            {compactCount(data.channel.metrics.cacheReadTokens)} /{' '}
                            {compactCount(data.channel.metrics.cacheContextTokens)}
                          </Text>
                        </HStack>
                      ) : (
                        <Text as="span" fontVariantNumeric="tabular-nums">
                          —
                        </Text>
                      ),
                  },
                  {
                    label: 'P50 TTFT',
                    value: (
                      <Text as="span" fontVariantNumeric="tabular-nums">
                        {formatLatencyMs(data.channel.metrics.p50TtftMs)}
                      </Text>
                    ),
                  },
                  {
                    label: 'P95 TTFT',
                    value: (
                      <Text as="span" fontVariantNumeric="tabular-nums">
                        {formatLatencyMs(data.channel.metrics.p95TtftMs)}
                      </Text>
                    ),
                  },
                  {
                    label: 'TTFT 样本',
                    value: (
                      <Text as="span" fontVariantNumeric="tabular-nums">
                        {data.channel.metrics.ttftCount.toLocaleString()}
                      </Text>
                    ),
                  },
                  {
                    label: 'P95 耗时',
                    value: (
                      <Text as="span" fontVariantNumeric="tabular-nums">
                        {formatLatencyMs(data.channel.metrics.p95DurationMs)}
                      </Text>
                    ),
                  },
                  { label: '渠道类型', value: channelTypeLabels[data.channel.channelType] },
                  ...(data.channel.breaker
                    ? [
                        {
                          label: '熔断器',
                          value: `${breakerStateLabels[data.channel.breaker.state]}（连续失败 ${data.channel.breaker.failures} 次）`,
                        },
                      ]
                    : []),
                  {
                    label: '质量校验',
                    value: data.channel.qualityStatus ? (
                      <HStack as="span" gap="2" flexWrap="wrap">
                        <HealthStatusLabel status={data.channel.qualityStatus} />
                        {cacheQuality && (
                          <Text
                            as="span"
                            fontSize="xs"
                            fontWeight="400"
                            color="fg.muted"
                            fontVariantNumeric="tabular-nums"
                          >
                            {cacheQuality.windowMinutes}m {formatCacheHitRate(cacheQuality.currentRate)} /{' '}
                            {cacheQuality.baselineHours}h 基线 {formatCacheHitRate(cacheQuality.baselineRate)}
                          </Text>
                        )}
                      </HStack>
                    ) : (
                      <Text as="span" color="fg.subtle">
                        样本不足
                      </Text>
                    ),
                  },
                ]}
              />

              {data.channel.reasons.length > 0 && (
                <Stack gap="1.5">
                  {data.channel.reasons.map((reason) => (
                    <HStack
                      key={`${reason.code}:${reason.message}`}
                      gap="2"
                      px="3"
                      py="2"
                      borderRadius="lg"
                      bg={reason.severity === 'error' ? 'bg.error' : 'bg.warning'}
                      color={reason.severity === 'error' ? 'red.fg' : 'orange.fg'}
                      fontSize="xs"
                    >
                      <CircleAlert size={14} aria-hidden="true" style={{ flexShrink: 0 }} />
                      <Text>{reason.message}</Text>
                    </HStack>
                  ))}
                </Stack>
              )}

              <Section
                title="健康趋势"
                action={<ViewSwitch label="选择时间范围" items={rangeItems} value={range} onChange={setRange} />}
              >
                <Stack gap="2">
                  <HStack gap="2" align="baseline">
                    <Text fontSize="xs" fontWeight="500" color="fg.muted">
                      可用率
                    </Text>
                    <Text fontSize="xs" fontWeight="600" color={textColor} fontVariantNumeric="tabular-nums">
                      {formatAvailabilityRate(data.rangeMetrics.availabilityRate)}
                    </Text>
                  </HStack>
                  <AvailabilityTimeline points={data.timeline} range={range} />
                </Stack>
                <ChannelCacheChart
                  key={range}
                  points={data.timeline}
                  range={range}
                  summaryRate={data.rangeMetrics.cacheHitRate}
                  baseline={
                    cacheQuality ? { rate: cacheQuality.baselineRate, hours: cacheQuality.baselineHours } : null
                  }
                />
                <ErrorBreakdownBar metrics={data.rangeMetrics} />
              </Section>

              {data.members.length > 0 && (
                <Section title="子渠道">
                  <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
                    <Grid
                      display={{ base: 'none', sm: 'grid' }}
                      templateColumns="minmax(0, 1.3fr) 80px 64px 64px 72px 76px"
                      columnGap="3"
                      px="3.5"
                      py="2"
                      bg="bg.subtle"
                      borderBottomWidth="1px"
                      borderColor="border"
                      fontSize="xs"
                      fontWeight="500"
                      color="fg.muted"
                    >
                      <Text>子渠道</Text>
                      <Text>状态</Text>
                      <Text textAlign="end">可用率</Text>
                      <Text textAlign="end">缓存率</Text>
                      <Text textAlign="end">P50 TTFT</Text>
                      <Text textAlign="end">故障/有效</Text>
                    </Grid>
                    {data.members.map((member) => (
                      <Grid
                        key={member.channelId}
                        templateColumns={{
                          base: 'minmax(0, 1fr) auto',
                          sm: 'minmax(0, 1.3fr) 80px 64px 64px 72px 76px',
                        }}
                        columnGap="3"
                        rowGap="1"
                        px="3.5"
                        py="2"
                        alignItems="center"
                        borderTopWidth="1px"
                        borderColor="border.muted"
                        _first={{ borderTopWidth: '0' }}
                        bg={member.enabled ? 'bg.panel' : 'bg.subtle'}
                      >
                        <Stack gap="0.5" minW="0">
                          <Text fontSize="sm" fontWeight="500" color={member.enabled ? textColor : 'fg.muted'} truncate>
                            {member.channelName}
                          </Text>
                          <Text fontSize="xs" color="fg.subtle" fontVariantNumeric="tabular-nums">
                            P{member.priority} / 权重 {member.weight}
                            {member.reasons[0] ? ` · ${member.reasons[0].message}` : ''}
                          </Text>
                        </Stack>
                        <Box>
                          {member.enabled ? (
                            <HealthStatusLabel status={member.status} />
                          ) : (
                            <HStack as="span" gap="1.5" fontSize="sm" color="fg.subtle" whiteSpace="nowrap">
                              <StatusDot color="fg.subtle" ring="transparent" />
                              <Text as="span">已停用</Text>
                            </HStack>
                          )}
                        </Box>
                        <Text
                          fontSize="sm"
                          fontVariantNumeric="tabular-nums"
                          textAlign={{ base: 'start', sm: 'end' }}
                          color={textColor}
                        >
                          {formatAvailabilityRate(member.availabilityRate)}
                        </Text>
                        <Text
                          display={{ base: 'none', sm: 'block' }}
                          fontSize="xs"
                          fontVariantNumeric="tabular-nums"
                          textAlign="end"
                          color="fg.muted"
                        >
                          {formatCacheHitRate(member.cacheHitRate)}
                        </Text>
                        <Text
                          display={{ base: 'none', sm: 'block' }}
                          fontSize="xs"
                          fontVariantNumeric="tabular-nums"
                          textAlign="end"
                          color="fg.muted"
                        >
                          {formatLatencyMs(member.p50TtftMs)}
                        </Text>
                        <Text
                          fontSize="xs"
                          fontVariantNumeric="tabular-nums"
                          textAlign={{ base: 'end', sm: 'end' }}
                          color={member.faultCount > 0 ? 'fg.error' : 'fg.muted'}
                        >
                          {member.faultCount} / {member.effectiveAttempts}
                        </Text>
                      </Grid>
                    ))}
                  </Box>
                </Section>
              )}

              {data.models.length > 0 && (
                <Section title="模型可用性">
                  <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
                    <Grid
                      display={{ base: 'none', sm: 'grid' }}
                      templateColumns="minmax(0, 1.5fr) 64px 64px 72px 44px 68px 68px"
                      columnGap="3"
                      px="3.5"
                      py="2"
                      bg="bg.subtle"
                      borderBottomWidth="1px"
                      borderColor="border"
                      fontSize="xs"
                      fontWeight="500"
                      color="fg.muted"
                    >
                      <Text>模型</Text>
                      <Text textAlign="end">可用率</Text>
                      <Text textAlign="end">缓存率</Text>
                      <Text textAlign="end">故障/有效</Text>
                      <Text textAlign="end">404</Text>
                      <Text textAlign="end">P50 TTFT</Text>
                      <Text textAlign="end">P95 TTFT</Text>
                    </Grid>
                    {data.models.map((item) => (
                      <Grid
                        key={item.model}
                        templateColumns={{
                          base: 'minmax(0, 1fr) auto',
                          sm: 'minmax(0, 1.5fr) 64px 64px 72px 44px 68px 68px',
                        }}
                        columnGap="3"
                        rowGap="1"
                        px="3.5"
                        py="2"
                        alignItems="center"
                        borderTopWidth="1px"
                        borderColor="border.muted"
                        _first={{ borderTopWidth: '0' }}
                      >
                        <ModelLabel
                          model={item.model}
                          size={14}
                          fontSize="sm"
                          fontWeight="500"
                          color={textColor}
                          css={{ '& > span': { truncate: true } }}
                        />
                        <Text
                          fontSize="sm"
                          fontVariantNumeric="tabular-nums"
                          textAlign="end"
                          color={
                            item.availabilityRate !== null && item.availabilityRate < 0.85 ? 'fg.error' : textColor
                          }
                        >
                          {formatAvailabilityRate(item.availabilityRate)}
                        </Text>
                        <Text
                          display={{ base: 'none', sm: 'block' }}
                          fontSize="xs"
                          fontVariantNumeric="tabular-nums"
                          textAlign="end"
                          color="fg.muted"
                          title={
                            item.cacheSampleCount > 0
                              ? `缓存读取 ${compactCount(item.cacheReadTokens)} / 上下文 ${compactCount(item.cacheContextTokens)}（${item.cacheSampleCount.toLocaleString()} 次采样）`
                              : undefined
                          }
                        >
                          {formatCacheHitRate(item.cacheHitRate)}
                        </Text>
                        <Text
                          display={{ base: 'none', sm: 'block' }}
                          fontSize="xs"
                          fontVariantNumeric="tabular-nums"
                          textAlign="end"
                          color={item.faultCount > 0 ? 'fg.error' : 'fg.muted'}
                        >
                          {item.faultCount} / {item.effectiveAttempts}
                        </Text>
                        <Text
                          display={{ base: 'none', sm: 'block' }}
                          fontSize="xs"
                          fontVariantNumeric="tabular-nums"
                          textAlign="end"
                          color={item.modelNotFoundCount > 0 ? 'orange.fg' : 'fg.muted'}
                        >
                          {item.modelNotFoundCount}
                        </Text>
                        <Text
                          display={{ base: 'none', sm: 'block' }}
                          fontSize="xs"
                          fontVariantNumeric="tabular-nums"
                          textAlign="end"
                          color="fg.muted"
                        >
                          {formatLatencyMs(item.p50TtftMs)}
                        </Text>
                        <Text
                          display={{ base: 'none', sm: 'block' }}
                          fontSize="xs"
                          fontVariantNumeric="tabular-nums"
                          textAlign="end"
                          color="fg.muted"
                        >
                          {formatLatencyMs(item.p95TtftMs)}
                        </Text>
                      </Grid>
                    ))}
                  </Box>
                </Section>
              )}

              {data.recentErrors.length > 0 && (
                <Section title={`近期故障 (${data.recentErrors.length})`}>
                  <Stack gap="2">
                    {data.recentErrors.map((err) => (
                      <Stack
                        key={err.id}
                        gap="1"
                        px="3"
                        py="2"
                        borderWidth="1px"
                        borderColor="border"
                        borderRadius="lg"
                        bg="bg.panel"
                      >
                        <HStack justify="space-between" gap="2" flexWrap="wrap">
                          <HStack gap="2" minW="0" flexWrap="wrap">
                            <Text fontSize="xs" fontWeight="600" color={textColor}>
                              {err.model}
                            </Text>
                            {err.httpStatus !== null && (
                              <Text fontSize="xs" fontFamily="mono" color="fg.error">
                                HTTP {err.httpStatus}
                              </Text>
                            )}
                            {err.errorCode && (
                              <Text fontSize="xs" fontFamily="mono" color="fg.muted">
                                {err.errorCode}
                              </Text>
                            )}
                            {err.noExecution && (
                              <Text fontSize="xs" color="fg.subtle">
                                未执行
                              </Text>
                            )}
                          </HStack>
                          <Text fontSize="xs" color="fg.subtle" fontVariantNumeric="tabular-nums">
                            {localDateTime(err.startedAt)}
                          </Text>
                        </HStack>
                        {err.errorMessage && (
                          <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere" lineClamp={2}>
                            {err.errorMessage}
                          </Text>
                        )}
                      </Stack>
                    ))}
                  </Stack>
                </Section>
              )}

              {data.recentEvents.length > 0 && (
                <Section title="状态变更">
                  <Stack gap="2">
                    {data.recentEvents.map((event) => {
                      const unacked =
                        (event.currentStatus === 'degraded' || event.currentStatus === 'unhealthy') &&
                        !event.acknowledgedAt;
                      return (
                        <HStack
                          key={event.id}
                          justify="space-between"
                          align="start"
                          gap="3"
                          px="3"
                          py="2.5"
                          borderWidth="1px"
                          borderColor="border"
                          borderRadius="lg"
                        >
                          <Stack gap="1" minW="0">
                            <HStack gap="2" flexWrap="wrap">
                              <Text fontSize="xs" color="fg.muted">
                                {healthStatusLabels[event.previousStatus]}
                              </Text>
                              <ArrowRight size={12} aria-hidden="true" />
                              <HealthStatusLabel status={event.currentStatus} />
                              <Text fontSize="xs" color="fg.subtle">
                                {healthDimensionLabels[event.dimension]}
                              </Text>
                              <Text fontSize="xs" color="fg.subtle">
                                {healthSourceLabels[event.source]}
                              </Text>
                            </HStack>
                            {event.reasons[0] && (
                              <Text fontSize="xs" color="fg.muted">
                                {event.reasons[0].message}
                              </Text>
                            )}
                            <Text fontSize="xs" color="fg.subtle" fontVariantNumeric="tabular-nums">
                              {localDateTime(event.createdAt)}
                            </Text>
                          </Stack>
                          {unacked ? (
                            <Button
                              size="xs"
                              variant="outline"
                              flexShrink="0"
                              loading={acknowledge.isPending}
                              onClick={() => acknowledge.mutate({ ids: [event.id] })}
                            >
                              <CheckCheck size={14} aria-hidden="true" />
                              确认
                            </Button>
                          ) : (
                            event.acknowledgedAt && (
                              <HStack
                                as="span"
                                gap="1"
                                fontSize="xs"
                                color="fg.subtle"
                                flexShrink="0"
                                title={`确认于 ${localDateTime(event.acknowledgedAt)}`}
                              >
                                <Check size={12} aria-hidden="true" />
                                <Text as="span">已确认</Text>
                              </HStack>
                            )
                          )}
                        </HStack>
                      );
                    })}
                  </Stack>
                </Section>
              )}
            </>
          )
        )}
      </Stack>
    </FormDialog>
  );
}

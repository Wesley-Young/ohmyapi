import { Box, chakra, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { useId, useState } from 'react';

import { type ChannelHealthDetail, type ChannelHealthRange, formatCacheHitRate } from '../lib/channel-health';
import { compactCount, localDateTime, localTime } from '../lib/format';
import { brandColor, textColor } from '../lib/theme';

type TimelinePoint = ChannelHealthDetail['timeline'][number];

const PLOT_HEIGHT = 128;
const SVG_WIDTH = 1000;
/** 所有步长均整除 100，保证上下界与刻度始终落在整步长上。 */
const NICE_PERCENT_STEPS = [0.5, 1, 2, 2.5, 5, 10, 20, 25, 50] as const;

const shortMonthDay = new Intl.DateTimeFormat(undefined, { month: '2-digit', day: '2-digit' });

function clampRate(rate: number) {
  return Math.max(0, Math.min(1, rate));
}

function formatPercentTick(tick: number) {
  return `${Number.isInteger(tick) ? tick : tick.toFixed(1)}%`;
}

/** 根据当前区间样本（含基线参考值）动态计算纵轴范围与刻度，放大高位波动细节。 */
function computePercentScale(values: readonly number[]) {
  let rawMin = Math.min(...values);
  let rawMax = Math.max(...values);

  if (rawMax - rawMin < 0.5) {
    const center = (rawMin + rawMax) / 2;
    rawMin = Math.max(0, center - 1);
    rawMax = Math.min(100, center + 1);
  } else {
    const pad = (rawMax - rawMin) * 0.08;
    rawMin = Math.max(0, rawMin - pad);
    rawMax = Math.min(100, rawMax + pad);
  }

  for (const step of NICE_PERCENT_STEPS) {
    let min = Math.max(0, Math.floor(rawMin / step) * step);
    let max = Math.min(100, Math.ceil(rawMax / step) * step);
    while (Math.round((max - min) / step) < 2) {
      if (min >= step) min = Number((min - step).toPrecision(12));
      else if (max + step <= 100) max = Number((max + step).toPrecision(12));
      else break;
    }
    const intervals = Math.round((max - min) / step);
    if (intervals <= 4) {
      const ticks = Array.from({ length: intervals + 1 }, (_, i) => Number((min + step * i).toPrecision(12)));
      return { min, max, ticks };
    }
  }

  return { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] };
}

function formatAxisTick(iso: string, range: ChannelHealthRange) {
  const date = new Date(iso);
  return range === '7d' ? shortMonthDay.format(date) : localTime.format(date);
}

function axisIndices(count: number) {
  if (count <= 1) return count === 1 ? [0] : [];
  const last = count - 1;
  return [...new Set([0, Math.round(last * 0.25), Math.round(last * 0.5), Math.round(last * 0.75), last])];
}

function pointAriaLabel(point: TimelinePoint) {
  const time = localDateTime(point.bucketStart);
  if (point.cacheHitRate === null) return `${time}，暂无缓存采样`;
  return `${time}，缓存率 ${formatCacheHitRate(point.cacheHitRate)}，读取 ${compactCount(point.cacheReadTokens)} / 上下文 ${compactCount(point.cacheContextTokens)}，采样 ${point.cacheSampleCount.toLocaleString()} 次`;
}

/** 将非空采样点切分为连续折线段与孤立单点，避免无采样桶被误画为 0%。 */
function splitSegments(points: readonly TimelinePoint[], toRatio: (rate: number) => number) {
  const lines: Array<{ key: string; points: string }> = [];
  const isolated: Array<{ key: string; index: number; rate: number }> = [];
  const count = Math.max(points.length, 1);

  let run: Array<{ index: number; rate: number; key: string }> = [];
  const flush = () => {
    if (run.length === 1) {
      isolated.push(run[0]);
    } else if (run.length > 1) {
      const polyline = run
        .map((item) => {
          const x = ((item.index + 0.5) / count) * SVG_WIDTH;
          const y = PLOT_HEIGHT - toRatio(item.rate) * PLOT_HEIGHT;
          return `${x},${y}`;
        })
        .join(' ');
      lines.push({ key: run[0].key, points: polyline });
    }
    run = [];
  };

  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    if (point.cacheHitRate === null) {
      flush();
    } else {
      run.push({ index, rate: point.cacheHitRate, key: point.bucketStart });
    }
  }
  flush();

  return { lines, isolated };
}

/** 渠道缓存命中率随时间变化的折线图，直接消费健康详情时间线数据。 */
export function ChannelCacheChart({
  points,
  range,
  summaryRate,
  baseline,
}: {
  points: readonly TimelinePoint[];
  range: ChannelHealthRange;
  summaryRate: number | null;
  baseline?: { rate: number; hours: number } | null;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const labelId = useId();
  const hasSamples = points.some((point) => point.cacheHitRate !== null);

  const header = (
    <HStack justify="space-between" align="baseline" gap="3" flexWrap="wrap">
      <HStack gap="2" align="baseline">
        <Text id={labelId} fontSize="xs" fontWeight="500" color="fg.muted">
          缓存率
        </Text>
        <Text fontSize="xs" fontWeight="600" color={textColor} fontVariantNumeric="tabular-nums">
          {formatCacheHitRate(summaryRate)}
        </Text>
      </HStack>
      {baseline && (
        <HStack gap="1.5" fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
          <Box
            w="14px"
            borderBottomWidth="1px"
            borderStyle="dashed"
            borderColor="border.emphasized"
            aria-hidden="true"
          />
          <Text>
            {baseline.hours}h 基线 {formatCacheHitRate(baseline.rate)}
          </Text>
        </HStack>
      )}
    </HStack>
  );

  if (!points.length || !hasSamples) {
    return (
      <Stack gap="2">
        {header}
        <Text fontSize="sm" color="fg.muted">
          暂无缓存采样
        </Text>
      </Stack>
    );
  }

  const percentValues = points
    .filter((point): point is TimelinePoint & { cacheHitRate: number } => point.cacheHitRate !== null)
    .map((point) => clampRate(point.cacheHitRate) * 100);
  if (baseline) percentValues.push(clampRate(baseline.rate) * 100);

  const scale = computePercentScale(percentValues);
  const span = Math.max(scale.max - scale.min, 0.5);
  const toRatio = (rate: number) => Math.max(0, Math.min(1, (clampRate(rate) * 100 - scale.min) / span));

  const { lines, isolated } = splitSegments(points, toRatio);
  const ticks = axisIndices(points.length);
  const activePoint = activeIndex !== null ? points[activeIndex] : undefined;
  const activePercentX = activeIndex !== null ? ((activeIndex + 0.5) / points.length) * 100 : 0;
  const activeAnchorPx =
    activePoint && activePoint.cacheHitRate !== null ? toRatio(activePoint.cacheHitRate) * PLOT_HEIGHT : null;
  const tooltipTop =
    activeAnchorPx !== null ? Math.max(4, Math.min(PLOT_HEIGHT - activeAnchorPx - 20, PLOT_HEIGHT - 96)) : 4;
  const openLeftOnDesktop = activeIndex !== null && activeIndex >= Math.ceil(points.length / 2);
  const openRightOnMobile = activeIndex !== null && activeIndex < Math.floor(points.length / 2);

  return (
    <Stack gap="2.5">
      {header}
      <Grid templateColumns="auto minmax(0, 1fr)" pt="1" role="region" aria-labelledby={labelId}>
        <Box position="relative" h={`${PLOT_HEIGHT}px`} pr="2.5" alignSelf="start" aria-hidden="true">
          <Stack gap="0" visibility="hidden" fontSize="11px" fontVariantNumeric="tabular-nums" whiteSpace="nowrap">
            {scale.ticks.map((tick) => (
              <Text key={tick} lineHeight="1">
                {formatPercentTick(tick)}
              </Text>
            ))}
          </Stack>
          {scale.ticks.map((tick, index) => {
            const percent = (index / Math.max(1, scale.ticks.length - 1)) * 100;
            return (
              <Text
                key={tick}
                position="absolute"
                right="2.5"
                bottom={`${percent}%`}
                transform="translateY(50%)"
                fontSize="11px"
                lineHeight="1"
                color="fg.subtle"
                fontVariantNumeric="tabular-nums"
                whiteSpace="nowrap"
              >
                {formatPercentTick(tick)}
              </Text>
            );
          })}
        </Box>

        <Box position="relative" minW="0">
          <Box position="absolute" top="0" left="0" right="0" h={`${PLOT_HEIGHT}px`} pointerEvents="none">
            {scale.ticks.map((tick, index) => {
              const percent = (index / Math.max(1, scale.ticks.length - 1)) * 100;
              return (
                <Box
                  key={tick}
                  position="absolute"
                  left="0"
                  right="0"
                  bottom={`${percent}%`}
                  borderBottomWidth="1px"
                  borderColor={index === 0 ? 'border' : 'border.muted'}
                />
              );
            })}
            {baseline && (
              <Box
                position="absolute"
                left="0"
                right="0"
                bottom={`${toRatio(baseline.rate) * 100}%`}
                borderBottomWidth="1px"
                borderStyle="dashed"
                borderColor="border.emphasized"
              />
            )}
          </Box>

          <Box position="relative" h={`${PLOT_HEIGHT}px`} zIndex="1" onMouseLeave={() => setActiveIndex(null)}>
            <svg
              viewBox={`0 0 ${SVG_WIDTH} ${PLOT_HEIGHT}`}
              preserveAspectRatio="none"
              width="100%"
              height="100%"
              aria-hidden="true"
              style={{ display: 'block', overflow: 'visible', pointerEvents: 'none' }}
            >
              {lines.map((segment) => (
                <polyline
                  key={segment.key}
                  points={segment.points}
                  fill="none"
                  stroke={brandColor}
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>

            {isolated.map((point) => (
              <Box
                key={point.key}
                position="absolute"
                left={`${((point.index + 0.5) / points.length) * 100}%`}
                bottom={`${toRatio(point.rate) * PLOT_HEIGHT}px`}
                transform="translate(-50%, 50%)"
                w="6px"
                h="6px"
                borderRadius="full"
                bg={brandColor}
                pointerEvents="none"
              />
            ))}

            {activePoint && activeIndex !== null && (
              <>
                <Box
                  position="absolute"
                  top="0"
                  bottom="0"
                  left={`${activePercentX}%`}
                  w="1px"
                  bg="border"
                  transform="translateX(-50%)"
                  pointerEvents="none"
                />
                {activeAnchorPx !== null && (
                  <Box
                    position="absolute"
                    left={`${activePercentX}%`}
                    bottom={`${activeAnchorPx}px`}
                    transform="translate(-50%, 50%)"
                    w="9px"
                    h="9px"
                    borderRadius="full"
                    bg={brandColor}
                    borderWidth="2px"
                    borderColor="bg.panel"
                    boxShadow="0 0 0 1px rgba(99, 91, 255, 0.25)"
                    pointerEvents="none"
                  />
                )}
              </>
            )}

            <Grid position="absolute" inset="0" templateColumns={`repeat(${points.length}, minmax(0, 1fr))`} zIndex="2">
              {points.map((point, index) => (
                <chakra.button
                  key={point.bucketStart}
                  type="button"
                  h="full"
                  w="full"
                  p="0"
                  bg="transparent"
                  border="none"
                  cursor="pointer"
                  aria-label={pointAriaLabel(point)}
                  _focusVisible={{
                    outline: `2px solid ${brandColor}`,
                    outlineOffset: '0',
                    borderRadius: 'sm',
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                  onFocus={() => setActiveIndex(index)}
                  onBlur={() => setActiveIndex((current) => (current === index ? null : current))}
                />
              ))}
            </Grid>
          </Box>

          <Box position="relative" h="22px" pt="2" aria-hidden="true">
            {ticks.map((index) => {
              const point = points[index];
              if (!point) return null;
              const isFirst = index === 0;
              const isLast = index === points.length - 1;
              return (
                <Text
                  key={point.bucketStart}
                  position="absolute"
                  top="2"
                  left={isLast ? undefined : isFirst ? '0' : `${((index + 0.5) / points.length) * 100}%`}
                  right={isLast ? '0' : undefined}
                  transform={isFirst || isLast ? undefined : 'translateX(-50%)'}
                  fontSize="xs"
                  color="fg.subtle"
                  fontVariantNumeric="tabular-nums"
                  whiteSpace="nowrap"
                >
                  {formatAxisTick(point.bucketStart, range)}
                </Text>
              );
            })}
          </Box>

          {activePoint && activeIndex !== null && (
            <Box
              position="absolute"
              zIndex="10"
              pointerEvents="none"
              top={{ base: '4px', sm: `${tooltipTop}px` }}
              left={{
                base: openRightOnMobile ? 'auto' : '4px',
                sm: openLeftOnDesktop ? 'auto' : `calc(${activePercentX}% + 12px)`,
              }}
              right={{
                base: openRightOnMobile ? '4px' : 'auto',
                sm: openLeftOnDesktop ? `calc(${100 - activePercentX}% + 12px)` : 'auto',
              }}
              bg="bg.panel"
              borderWidth="1px"
              borderColor="border"
              borderRadius="lg"
              px="3"
              py="2"
              minW="172px"
              boxShadow="0 4px 16px rgba(15, 23, 42, 0.08)"
            >
              <Text fontSize="xs" fontWeight="600" color={textColor} mb="1.5" fontVariantNumeric="tabular-nums">
                {localDateTime(activePoint.bucketStart)}
              </Text>
              {activePoint.cacheHitRate !== null ? (
                <Stack gap="1">
                  {[
                    {
                      key: 'rate',
                      label: '缓存率',
                      value: formatCacheHitRate(activePoint.cacheHitRate),
                      primary: true,
                    },
                    {
                      key: 'tokens',
                      label: '读取 / 上下文',
                      value: `${compactCount(activePoint.cacheReadTokens)} / ${compactCount(activePoint.cacheContextTokens)}`,
                      primary: false,
                    },
                    {
                      key: 'samples',
                      label: '采样',
                      value: `${activePoint.cacheSampleCount.toLocaleString()} 次`,
                      primary: false,
                    },
                  ].map((item) => (
                    <HStack key={item.key} justify="space-between" gap="4" fontSize="xs">
                      <HStack gap="1.5">
                        <Box
                          w="1.5"
                          h="1.5"
                          borderRadius="full"
                          bg={item.primary ? brandColor : 'border.emphasized'}
                          flexShrink="0"
                        />
                        <Text color={item.primary ? textColor : 'fg.muted'} fontWeight={item.primary ? '500' : '400'}>
                          {item.label}
                        </Text>
                      </HStack>
                      <Text
                        fontVariantNumeric="tabular-nums"
                        color={item.primary ? textColor : 'fg.muted'}
                        fontWeight={item.primary ? '600' : '400'}
                        whiteSpace="nowrap"
                      >
                        {item.value}
                      </Text>
                    </HStack>
                  ))}
                </Stack>
              ) : (
                <Text fontSize="xs" color="fg.muted">
                  暂无缓存采样
                </Text>
              )}
            </Box>
          )}
        </Box>
      </Grid>
    </Stack>
  );
}

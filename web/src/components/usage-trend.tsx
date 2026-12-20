import { Box, chakra, Flex, Grid, Heading, HStack, Stack, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';

import { compactCount, currencySymbol, formatAmount, formatCount, formError } from '../lib/format';
import { brandColor, brandHoverColor, textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { ErrorText, Loading, Panel } from './ui';
import { ViewSwitch } from './view-switch';

const ranges = [
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
] as const;
type Range = (typeof ranges)[number]['value'];
type Scope = 'self' | 'platform';
type Day = RouterOutputs['wallet']['trend'][number];

const PLOT_HEIGHT = 200;
const SVG_WIDTH = 1000;
const NICE_STEPS = [1, 2, 2.5, 5, 10] as const;

function niceScale(maxValue: number) {
  if (maxValue <= 0) return { max: 0, ticks: [0] };
  const rawStep = maxValue / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const multiplier = NICE_STEPS.find((step) => step >= normalized) ?? 10;
  const step = Number((multiplier * magnitude).toPrecision(12));
  const intervals = Math.max(1, Math.ceil(maxValue / step));
  const max = Number((step * intervals).toPrecision(12));
  const ticks = Array.from({ length: intervals + 1 }, (_, i) => Number((step * i).toPrecision(12)));
  return { max, ticks };
}

function currencyPrefix(currency: string | undefined) {
  const symbol = currency ? currencySymbol(currency) : '';
  return symbol && /[A-Za-z]$/.test(symbol) ? `${symbol} ` : symbol;
}

function formatTick(tick: number, currency: string | undefined) {
  const prefix = currencyPrefix(currency);
  if (tick === 0) return `${prefix}0`;
  if (tick >= 1000) return `${prefix}${compactCount(tick)}`;
  return `${prefix}${tick.toLocaleString('en-US', { maximumFractionDigits: 6 })}`;
}

function shortDate(date: string) {
  return date.slice(5).replace('-', '/');
}

function dayAriaLabel(day: Day, currency: string | undefined) {
  return `${day.date}，消费 ${formatAmount(day.chargedAmount, currency)}，Token 量 ${formatCount(day.tokens)}，请求数 ${formatCount(day.requestCount)} 次`;
}

/** 30 天折线图底部显示的稀疏日期刻度（首尾固定，间隔约一周）。 */
function lineAxisIndices(count: number) {
  if (count <= 1) return count === 1 ? [0] : [];
  const last = count - 1;
  const picks = [0, Math.round(last * 0.25), Math.round(last * 0.5), Math.round(last * 0.75), last];
  return [...new Set(picks)];
}

export default function UsageTrend({ currency, scope = 'self' }: { currency?: string; scope?: Scope }) {
  const [range, setRange] = useState<Range>('7d');
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const titleId = useId();
  const endpoint = scope === 'platform' ? trpc.admin.trend : trpc.wallet.trend;
  const trend = useQuery(
    endpoint.queryOptions(
      { range },
      {
        refetchOnMount: 'always',
        refetchInterval: scope === 'platform' ? 60_000 : 10_000,
        placeholderData: (previous) => previous,
      },
    ),
  );

  const days = trend.data ?? [];
  const isLineChart = days.length > 7;
  const numericValues = days.map((day) => Number(day.chargedAmount));
  const maximum = numericValues.reduce((max, value) => (value > max ? value : max), 0);
  const scale = niceScale(maximum);
  const gridPercents =
    scale.max === 0 ? [0, 50, 100] : scale.ticks.map((_, index) => (index / Math.max(1, scale.ticks.length - 1)) * 100);

  const barHeight = (value: number) => {
    if (value <= 0 || scale.max <= 0) return 0;
    return Math.max(3, Math.round((value / scale.max) * PLOT_HEIGHT));
  };
  const pointBottom = (value: number) => {
    if (value <= 0 || scale.max <= 0) return 0;
    return (value / scale.max) * PLOT_HEIGHT;
  };

  const activeDay = activeIndex !== null ? days[activeIndex] : undefined;
  const activeValue = activeIndex !== null ? (numericValues[activeIndex] ?? 0) : 0;
  const activeAnchorPx = isLineChart ? pointBottom(activeValue) : barHeight(activeValue);
  const tooltipTop = Math.max(4, Math.min(PLOT_HEIGHT - activeAnchorPx - 24, PLOT_HEIGHT - 116));
  const openLeftOnDesktop = activeIndex !== null && activeIndex >= Math.ceil(days.length / 2);
  const openRightOnMobile = activeIndex !== null && activeIndex < Math.floor(days.length / 2);
  const tooltipOffsetPx = isLineChart ? 14 : 24;

  const polylinePoints = days
    .map((_, index) => {
      const x = ((index + 0.5) / Math.max(days.length, 1)) * SVG_WIDTH;
      const y = PLOT_HEIGHT - pointBottom(numericValues[index] ?? 0);
      return `${x},${y}`;
    })
    .join(' ');
  const activePercentX = activeIndex !== null && days.length > 0 ? ((activeIndex + 0.5) / days.length) * 100 : 0;
  const axisIndices = lineAxisIndices(days.length);

  return (
    <Panel>
      <Stack gap="5">
        <HStack justify="space-between" gap="4" flexWrap="wrap">
          <Heading as="h2" id={titleId} fontSize="lg" fontWeight="600">
            使用量趋势
          </Heading>
          <ViewSwitch
            label="统计范围"
            items={ranges}
            value={range}
            onChange={(next) => {
              setActiveIndex(null);
              setRange(next);
            }}
          />
        </HStack>

        <ErrorText>{formError(trend.error)?.message}</ErrorText>
        {trend.isPending ? (
          <Loading />
        ) : (
          days.length > 0 && (
            <Grid templateColumns="auto minmax(0, 1fr)" pt="2" role="region" aria-labelledby={titleId}>
              <Box position="relative" h={`${PLOT_HEIGHT}px`} pr="3" alignSelf="start" aria-hidden="true">
                {/* 不可见占位，让左侧刻度列按最宽标签自动撑开 */}
                <Stack
                  gap="0"
                  visibility="hidden"
                  fontSize="11px"
                  fontVariantNumeric="tabular-nums"
                  whiteSpace="nowrap"
                >
                  {scale.ticks.map((tick) => (
                    <Text key={tick} lineHeight="1">
                      {formatTick(tick, currency)}
                    </Text>
                  ))}
                </Stack>
                {scale.ticks.map((tick, index) => {
                  const percent = scale.max === 0 ? 0 : (index / Math.max(1, scale.ticks.length - 1)) * 100;
                  return (
                    <Text
                      key={tick}
                      position="absolute"
                      right="3"
                      bottom={`${percent}%`}
                      transform="translateY(50%)"
                      fontSize="11px"
                      lineHeight="1"
                      color="fg.subtle"
                      fontVariantNumeric="tabular-nums"
                      whiteSpace="nowrap"
                    >
                      {formatTick(tick, currency)}
                    </Text>
                  );
                })}
              </Box>

              <Box position="relative" minW="0">
                <Box position="absolute" top="0" left="0" right="0" h={`${PLOT_HEIGHT}px`} pointerEvents="none">
                  {gridPercents.map((percent, index) => (
                    <Box
                      key={percent}
                      position="absolute"
                      left="0"
                      right="0"
                      bottom={`${percent}%`}
                      borderBottomWidth="1px"
                      borderColor={index === 0 ? 'border' : 'border.muted'}
                    />
                  ))}
                </Box>

                {isLineChart ? (
                  <>
                    <Box
                      position="relative"
                      h={`${PLOT_HEIGHT}px`}
                      zIndex="1"
                      onMouseLeave={() => setActiveIndex(null)}
                    >
                      <svg
                        viewBox={`0 0 ${SVG_WIDTH} ${PLOT_HEIGHT}`}
                        preserveAspectRatio="none"
                        width="100%"
                        height="100%"
                        aria-hidden="true"
                        style={{ display: 'block', overflow: 'visible', pointerEvents: 'none' }}
                      >
                        <polyline
                          points={polylinePoints}
                          fill="none"
                          stroke={brandColor}
                          strokeWidth="2"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>

                      {activeDay && activeIndex !== null && (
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
                          <Box
                            position="absolute"
                            left={`${activePercentX}%`}
                            bottom={`${activeAnchorPx}px`}
                            transform="translate(-50%, 50%)"
                            w="10px"
                            h="10px"
                            borderRadius="full"
                            bg={brandColor}
                            borderWidth="2px"
                            borderColor="bg.panel"
                            boxShadow="0 0 0 1px rgba(99, 91, 255, 0.25)"
                            pointerEvents="none"
                          />
                        </>
                      )}

                      <Grid
                        position="absolute"
                        inset="0"
                        templateColumns={`repeat(${days.length}, minmax(0, 1fr))`}
                        zIndex="2"
                      >
                        {days.map((day, index) => (
                          <chakra.button
                            key={day.date}
                            type="button"
                            h="full"
                            w="full"
                            p="0"
                            bg="transparent"
                            border="none"
                            cursor="pointer"
                            aria-label={dayAriaLabel(day, currency)}
                            _focusVisible={{
                              outline: `2px solid ${brandColor}`,
                              outlineOffset: '-2px',
                              borderRadius: 'sm',
                            }}
                            onMouseEnter={() => setActiveIndex(index)}
                            onFocus={() => setActiveIndex(index)}
                            onBlur={() => setActiveIndex((current) => (current === index ? null : current))}
                          />
                        ))}
                      </Grid>
                    </Box>

                    <Box position="relative" h="24px" pt="2.5" aria-hidden="true">
                      {axisIndices.map((index) => {
                        const day = days[index];
                        if (!day) return null;
                        const isFirst = index === 0;
                        const isLast = index === days.length - 1;
                        return (
                          <Text
                            key={day.date}
                            position="absolute"
                            top="2.5"
                            left={isLast ? undefined : isFirst ? '0' : `${((index + 0.5) / days.length) * 100}%`}
                            right={isLast ? '0' : undefined}
                            transform={isFirst || isLast ? undefined : 'translateX(-50%)'}
                            fontSize="xs"
                            color="fg.muted"
                            fontVariantNumeric="tabular-nums"
                            whiteSpace="nowrap"
                          >
                            {shortDate(day.date)}
                          </Text>
                        );
                      })}
                    </Box>
                  </>
                ) : (
                  <Grid
                    templateColumns={`repeat(${days.length}, minmax(0, 1fr))`}
                    position="relative"
                    zIndex="1"
                    onMouseLeave={() => setActiveIndex(null)}
                  >
                    {days.map((day, index) => {
                      const heightPx = barHeight(numericValues[index] ?? 0);
                      const isActive = activeIndex === index;
                      const isDimmed = activeIndex !== null && !isActive;
                      return (
                        <chakra.button
                          key={day.date}
                          type="button"
                          display="flex"
                          flexDirection="column"
                          alignItems="center"
                          minW="0"
                          p="0"
                          bg="transparent"
                          border="none"
                          cursor="pointer"
                          textAlign="center"
                          aria-label={dayAriaLabel(day, currency)}
                          _focusVisible={{
                            outline: `2px solid ${brandColor}`,
                            outlineOffset: '2px',
                            borderRadius: 'md',
                          }}
                          onMouseEnter={() => setActiveIndex(index)}
                          onFocus={() => setActiveIndex(index)}
                          onBlur={() => setActiveIndex((current) => (current === index ? null : current))}
                        >
                          <Flex
                            w="full"
                            h={`${PLOT_HEIGHT}px`}
                            align="flex-end"
                            justify="center"
                            px={{ base: 1, sm: 2 }}
                            position="relative"
                          >
                            <Box
                              position="absolute"
                              insetX={{ base: 0.5, sm: 1.5 }}
                              insetY="0"
                              bg={isActive ? 'bg.subtle' : 'transparent'}
                              borderTopRadius="md"
                              transition="background-color 150ms ease"
                              _motionReduce={{ transition: 'none' }}
                              pointerEvents="none"
                            />
                            <Box
                              position="relative"
                              zIndex="1"
                              w="full"
                              maxW="36px"
                              h={`${heightPx}px`}
                              bg={isActive ? brandHoverColor : brandColor}
                              opacity={isDimmed ? 0.3 : 1}
                              borderTopRadius="5px"
                              transition="height 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease, background-color 150ms ease"
                              _motionReduce={{ transition: 'none' }}
                            />
                          </Flex>
                          <Stack gap="0.5" pt="2.5" pb="0.5" w="full" align="center">
                            <Text
                              fontSize="xs"
                              color={isActive ? textColor : 'fg.muted'}
                              fontWeight={isActive ? '500' : '400'}
                              fontVariantNumeric="tabular-nums"
                              transition="color 150ms ease"
                              _motionReduce={{ transition: 'none' }}
                            >
                              {shortDate(day.date)}
                            </Text>
                            <Text
                              display={{ base: 'none', sm: 'block' }}
                              fontSize="xs"
                              fontVariantNumeric="tabular-nums"
                              color={isActive ? textColor : 'fg.muted'}
                              fontWeight={isActive ? '600' : '500'}
                              whiteSpace="nowrap"
                              transition="color 150ms ease"
                              _motionReduce={{ transition: 'none' }}
                            >
                              {formatAmount(day.chargedAmount, currency)}
                            </Text>
                          </Stack>
                        </chakra.button>
                      );
                    })}
                  </Grid>
                )}

                {activeDay && activeIndex !== null && (
                  <Box
                    position="absolute"
                    zIndex="10"
                    pointerEvents="none"
                    top={{ base: '4px', sm: `${tooltipTop}px` }}
                    left={{
                      base: openRightOnMobile ? 'auto' : '4px',
                      sm: openLeftOnDesktop ? 'auto' : `calc(${activePercentX}% + ${tooltipOffsetPx}px)`,
                    }}
                    right={{
                      base: openRightOnMobile ? '4px' : 'auto',
                      sm: openLeftOnDesktop ? `calc(${100 - activePercentX}% + ${tooltipOffsetPx}px)` : 'auto',
                    }}
                    bg="bg.panel"
                    borderWidth="1px"
                    borderColor="border"
                    borderRadius="lg"
                    px="3"
                    py="2.5"
                    minW="172px"
                    boxShadow="0 4px 16px rgba(15, 23, 42, 0.08)"
                  >
                    <Text fontSize="xs" fontWeight="600" color={textColor} mb="1.5" fontVariantNumeric="tabular-nums">
                      {activeDay.date}
                    </Text>
                    <Stack gap="1">
                      {[
                        {
                          key: 'charged',
                          label: '消费',
                          value: formatAmount(activeDay.chargedAmount, currency),
                          primary: true,
                        },
                        { key: 'tokens', label: 'Token 量', value: formatCount(activeDay.tokens), primary: false },
                        {
                          key: 'requests',
                          label: '请求数',
                          value: `${formatCount(activeDay.requestCount)} 次`,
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
                            <Text
                              color={item.primary ? textColor : 'fg.muted'}
                              fontWeight={item.primary ? '500' : '400'}
                            >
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
                  </Box>
                )}
              </Box>
            </Grid>
          )
        )}
      </Stack>
    </Panel>
  );
}

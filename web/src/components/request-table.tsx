import { Badge, Box, Button, Grid, Heading, HStack, Spinner, Stack, Text } from '@chakra-ui/react';
import { Cable } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import { localDay, localTime } from '../lib/format';
import {
  type RequestItem,
  requestMetricColumns,
  requestMetrics,
  requestOwner,
  requestTransportLabels,
} from '../lib/request-metrics';
import { textColor } from '../lib/theme';
import { ModelLabel } from './brand-icon';

const HEADER_CLEARANCE_PX = 48;
const DAY_STACK_GAP_PX = 24;
const MAX_ANIMATED_INCOMING = 10;
const SLIDE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const HIGHLIGHT_DURATION_MS = 1500;
const HIGHLIGHT_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';

type LayoutSnapshot = {
  scopeKey: string;
  ids: Set<string>;
  days: Set<string>;
  bodyHeights: Map<string, number>;
  rowTops: Map<string, { day: string; top: number }>;
};

function canAnimateElement(el: HTMLElement | undefined): el is HTMLElement {
  return Boolean(el && typeof el.animate === 'function');
}

function useRequestListAnimation(
  days: Map<string, RequestItem[]>,
  items: RequestItem[],
  scopeKey: string,
  animate: boolean,
) {
  const sectionRefs = useRef(new Map<string, HTMLElement>());
  const bodyRefs = useRef(new Map<string, HTMLElement>());
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const highlightRefs = useRef(new Map<string, HTMLElement>());
  const slideAnimationsRef = useRef(new Set<Animation>());
  const snapshotRef = useRef<LayoutSnapshot | null>(null);
  const animateRef = useRef(animate);
  animateRef.current = animate;

  useEffect(() => {
    const animations = slideAnimationsRef.current;
    return () => {
      for (const anim of animations) anim.cancel();
      animations.clear();
    };
  }, []);

  useLayoutEffect(() => {
    const slideAnimations = slideAnimationsRef.current;
    for (const anim of slideAnimations) anim.cancel();
    slideAnimations.clear();

    const dayList = [...days];
    const nextDays = new Set<string>();
    const nextBodyHeights = new Map<string, number>();
    const nextRowTops = new Map<string, { day: string; top: number }>();

    for (const [day, requests] of dayList) {
      nextDays.add(day);
      const bodyEl = bodyRefs.current.get(day);
      if (!bodyEl) continue;
      const bodyRect = bodyEl.getBoundingClientRect();
      nextBodyHeights.set(day, bodyRect.height);
      for (const r of requests) {
        const rowEl = rowRefs.current.get(r.id);
        if (rowEl) {
          nextRowTops.set(r.id, { day, top: rowEl.getBoundingClientRect().top - bodyRect.top });
        }
      }
    }

    const prev = snapshotRef.current;
    const nextSnapshot: LayoutSnapshot = {
      scopeKey,
      ids: new Set(items.map((r) => r.id)),
      days: nextDays,
      bodyHeights: nextBodyHeights,
      rowTops: nextRowTops,
    };
    snapshotRef.current = nextSnapshot;

    if (!animateRef.current || !prev || prev.scopeKey !== scopeKey) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

    const firstDay = dayList[0]?.[0];
    const firstBodyEl = firstDay ? bodyRefs.current.get(firstDay) : undefined;
    if (!firstBodyEl || firstBodyEl.getBoundingClientRect().top < HEADER_CLEARANCE_PX) return;

    let lastRetainedIndex = -1;
    for (let i = items.length - 1; i >= 0; i--) {
      if (prev.ids.has(items[i].id)) {
        lastRetainedIndex = i;
        break;
      }
    }
    if (lastRetainedIndex === -1) return;

    const incomingIds: string[] = [];
    for (let i = 0; i < lastRetainedIndex; i++) {
      if (!prev.ids.has(items[i].id)) incomingIds.push(items[i].id);
    }
    if (incomingIds.length === 0 || incomingIds.length > MAX_ANIMATED_INCOMING) return;

    const incomingSet = new Set(incomingIds);
    const reducedMotion =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const trackSlide = (anim: Animation) => {
      slideAnimations.add(anim);
      const cleanup = () => slideAnimations.delete(anim);
      anim.addEventListener('finish', cleanup, { once: true });
      anim.addEventListener('cancel', cleanup, { once: true });
    };

    if (!reducedMotion) {
      const slideDuration = Math.min(340, 260 + Math.min(incomingIds.length, 5) * 16);

      for (let sectionIdx = 0; sectionIdx < dayList.length; sectionIdx++) {
        const [day, requests] = dayList[sectionIdx];
        const sectionEl = sectionRefs.current.get(day);
        const bodyEl = bodyRefs.current.get(day);

        if (!prev.days.has(day)) {
          if (canAnimateElement(sectionEl)) {
            const sectionHeight = sectionEl.getBoundingClientRect().height;
            const hasNextSection = sectionIdx < dayList.length - 1;
            const fromFrame: Keyframe = {
              height: '0px',
              opacity: 0,
              overflow: 'hidden',
              ...(hasNextSection ? { marginBottom: `-${DAY_STACK_GAP_PX}px` } : {}),
            };
            const toFrame: Keyframe = {
              height: `${sectionHeight}px`,
              opacity: 1,
              overflow: 'hidden',
              ...(hasNextSection ? { marginBottom: '0px' } : {}),
            };
            trackSlide(sectionEl.animate([fromFrame, toFrame], { duration: slideDuration, easing: SLIDE_EASING }));
          }
          continue;
        }

        const prevBodyHeight = prev.bodyHeights.get(day);
        const nextBodyHeight = nextBodyHeights.get(day);
        if (
          canAnimateElement(bodyEl) &&
          prevBodyHeight !== undefined &&
          nextBodyHeight !== undefined &&
          Math.abs(nextBodyHeight - prevBodyHeight) >= 0.5
        ) {
          trackSlide(
            bodyEl.animate([{ height: `${prevBodyHeight}px` }, { height: `${nextBodyHeight}px` }], {
              duration: slideDuration,
              easing: SLIDE_EASING,
            }),
          );
        }

        let topPrefixCount = 0;
        while (topPrefixCount < requests.length && incomingSet.has(requests[topPrefixCount].id)) {
          topPrefixCount++;
        }

        let prefixShiftY = 0;
        if (topPrefixCount > 0 && topPrefixCount < requests.length) {
          const anchorId = requests[topPrefixCount].id;
          const prevAnchor = prev.rowTops.get(anchorId);
          const nextAnchor = nextRowTops.get(anchorId);
          if (prevAnchor && nextAnchor && prevAnchor.day === day) {
            prefixShiftY = prevAnchor.top - nextAnchor.top;
          }
        }

        for (let idx = 0; idx < requests.length; idx++) {
          const r = requests[idx];
          const rowEl = rowRefs.current.get(r.id);
          if (!canAnimateElement(rowEl)) continue;

          if (prev.ids.has(r.id)) {
            const prevRow = prev.rowTops.get(r.id);
            const nextRow = nextRowTops.get(r.id);
            if (prevRow && nextRow && prevRow.day === day) {
              const deltaY = prevRow.top - nextRow.top;
              if (Math.abs(deltaY) >= 0.5) {
                trackSlide(
                  rowEl.animate([{ transform: `translateY(${deltaY}px)` }, { transform: 'translateY(0)' }], {
                    duration: slideDuration,
                    easing: SLIDE_EASING,
                  }),
                );
              }
            }
          } else if (incomingSet.has(r.id)) {
            if (idx < topPrefixCount && prefixShiftY < -0.5) {
              trackSlide(
                rowEl.animate([{ transform: `translateY(${prefixShiftY}px)` }, { transform: 'translateY(0)' }], {
                  duration: slideDuration,
                  easing: SLIDE_EASING,
                }),
              );
              trackSlide(
                rowEl.animate([{ opacity: 0 }, { opacity: 1 }], {
                  duration: Math.round(slideDuration * 0.75),
                  easing: 'ease-out',
                }),
              );
            } else {
              trackSlide(
                rowEl.animate(
                  [
                    { opacity: 0, transform: 'translateY(-6px)' },
                    { opacity: 1, transform: 'translateY(0)' },
                  ],
                  { duration: slideDuration, easing: SLIDE_EASING },
                ),
              );
            }
          }
        }
      }
    }

    for (const id of incomingIds) {
      const hlEl = highlightRefs.current.get(id);
      if (canAnimateElement(hlEl)) {
        hlEl.animate(
          reducedMotion
            ? [{ opacity: 0.85 }, { opacity: 0 }]
            : [{ opacity: 1 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }],
          {
            duration: HIGHLIGHT_DURATION_MS,
            easing: HIGHLIGHT_EASING,
          },
        );
      }
    }
  }, [days, items, scopeKey]);

  const setSectionRef = (day: string) => (el: HTMLElement | null) => {
    if (el) sectionRefs.current.set(day, el);
    else sectionRefs.current.delete(day);
  };

  const setBodyRef = (day: string) => (el: HTMLElement | null) => {
    if (el) bodyRefs.current.set(day, el);
    else bodyRefs.current.delete(day);
  };

  const setRowRef = (id: string) => (el: HTMLElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else rowRefs.current.delete(id);
  };

  const setHighlightRef = (id: string) => (el: HTMLElement | null) => {
    if (el) highlightRefs.current.set(id, el);
    else highlightRefs.current.delete(id);
  };

  return { setSectionRef, setBodyRef, setRowRef, setHighlightRef };
}

function RequestRow({
  request: r,
  platform,
  selection,
  onDetail,
  rowRef,
  highlightRef,
}: {
  onDetail: (id: string) => void;
  request: RequestItem;
  platform: boolean;
  selection?: ReactNode;
  rowRef: (el: HTMLElement | null) => void;
  highlightRef: (el: HTMLElement | null) => void;
}) {
  const values = requestMetrics(r);
  const channel = r.channelName ?? r.channelId ?? '—';
  const routedChannels =
    platform && r.executionChannels.some((c) => c.channelId !== r.channelId)
      ? r.executionChannels.map((c) => c.channelName).join(' → ')
      : undefined;
  const channelTitle = routedChannels ? `${channel}（执行：${routedChannels}）` : (r.channelName ?? undefined);
  const owner = requestOwner(r, platform);
  const time = localTime.format(new Date(r.receivedAt));
  const hasIssue =
    Boolean(r.errorCode) ||
    (r.httpStatus ?? 0) >= 400 ||
    r.status === 'rejected' ||
    r.status === 'released' ||
    r.status === 'needs_review';
  return (
    <HStack
      ref={rowRef}
      position="relative"
      gap="0"
      borderTopWidth="1px"
      borderColor="border.muted"
      _first={{ borderTopWidth: '0' }}
      bg={hasIssue ? 'bg.error' : 'bg.panel'}
      transition="background-color 0.15s ease"
      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
      _hover={{ bg: hasIssue ? 'red.subtle' : 'bg.subtle' }}
    >
      <Box
        ref={highlightRef}
        aria-hidden="true"
        pointerEvents="none"
        position="absolute"
        inset="0"
        opacity="0"
        bg={
          hasIssue
            ? { _light: 'rgba(99, 91, 255, 0.05)', _dark: 'rgba(99, 91, 255, 0.12)' }
            : { _light: 'rgba(99, 91, 255, 0.08)', _dark: 'rgba(99, 91, 255, 0.18)' }
        }
      />
      {selection && (
        <Box ps="2" w="8" flexShrink="0">
          {selection}
        </Box>
      )}
      <Button
        type="button"
        variant="plain"
        flex="1"
        h="auto"
        border="0"
        borderRadius="0"
        textAlign="start"
        aria-haspopup="dialog"
        onClick={() => onDetail(r.id)}
        className="request-grid"
        aria-label={`${hasIssue ? '查看异常请求详情' : '查看详情'}，${time} ${r.model} 请求 ${r.id}`}
        fontWeight="normal"
        minW="0"
        minH="9"
        py="0"
        _hover={{ bg: 'transparent' }}
      >
        <Box as="time" data-column="time">
          {time}
        </Box>
        <HStack as="span" minW="0" gap="1" overflow="hidden">
          <ModelLabel model={r.model} size={14} fontWeight="medium" css={{ '& > span': { truncate: true } }} />
          {r.transport === 'websocket' && (
            <Box
              as="span"
              display="inline-flex"
              alignItems="center"
              flexShrink="0"
              color="fg.subtle"
              title={requestTransportLabels[r.transport]}
              role="img"
              aria-label={requestTransportLabels[r.transport]}
            >
              <Cable size={12} aria-hidden="true" style={{ width: 12, height: 12, flexShrink: 0 }} />
            </Box>
          )}
          {r.status === 'forwarding' ? (
            <Spinner flexShrink="0" size="xs" role="status" aria-label="请求正在转发" />
          ) : (
            r.usageEstimate && (
              <Badge size="sm" colorPalette="orange">
                估算
              </Badge>
            )
          )}
        </HStack>
        <Text as="span" data-column="context" truncate title={channelTitle}>
          {channel}
        </Text>
        <Text as="span" data-column="context" truncate>
          {owner}
        </Text>
        {requestMetricColumns.map(({ key, group }) => {
          const metric = values[key];
          const color = 'color' in metric ? metric.color : undefined;
          return (
            <Text
              as="span"
              key={key}
              data-column={group}
              textAlign="end"
              truncate
              color={color ?? (metric.value === '—' || metric.value === '0' ? 'fg.muted' : undefined)}
            >
              {metric.value}
            </Text>
          );
        })}
        <Text as="span" textAlign="end" truncate>
          {r.chargedAmount ?? '—'}
        </Text>
      </Button>
    </HStack>
  );
}

export function RequestTable({
  items,
  currency,
  platform,
  selectPage,
  selectRow,
  onDetail,
  scopeKey = '0',
  animate = true,
}: {
  onDetail: (id: string) => void;
  items: RequestItem[];
  currency: string;
  platform: boolean;
  selectPage?: ReactNode;
  selectRow?: (r: RequestItem) => ReactNode;
  scopeKey?: string;
  animate?: boolean;
}) {
  const days = useMemo(() => {
    const map = new Map<string, RequestItem[]>();
    for (const r of items) {
      const day = localDay.format(new Date(r.receivedAt));
      const group = map.get(day);
      if (group) group.push(r);
      else map.set(day, [r]);
    }
    return map;
  }, [items]);
  const { setSectionRef, setBodyRef, setRowRef, setHighlightRef } = useRequestListAnimation(
    days,
    items,
    scopeKey,
    animate,
  );
  return (
    <Box minW="0" containerType="inline-size">
      <Stack
        gap="6"
        minW="0"
        fontVariantNumeric="tabular-nums"
        css={{
          '--request-columns':
            '5ch minmax(0, 2fr) minmax(0, 1.4fr) minmax(0, 1fr) repeat(3, minmax(7ch, .7fr)) 5ch repeat(2, 7ch) 10ch',
          '& .request-grid': {
            display: 'grid',
            gridTemplateColumns: 'var(--request-columns)',
            gap: '3',
            px: '3',
            alignItems: 'center',
            whiteSpace: 'nowrap',
            fontSize: 'sm',
          },
          '@media (pointer: coarse)': { '& button.request-grid': { minH: '44px' } },
          '@container (max-width: 1030px)': {
            '--request-columns': '5ch minmax(0, 1fr) repeat(3, 7ch) 5ch repeat(2, 7ch) 10ch',
            '& [data-column="context"]': { display: 'none' },
          },
          '@container (max-width: 680px)': {
            '--request-columns': '5ch minmax(0, 1fr) repeat(4, 6ch) 9ch',
            '& [data-column="throughput"]': { display: 'none' },
            '& .request-grid': { gap: '1.5', px: '1.5' },
          },
          '@container (max-width: 510px)': {
            '--request-columns': '5ch minmax(0, 1fr) repeat(2, 6ch) 9ch',
            '& [data-column="tokens"]': { display: 'none' },
          },
          '@container (max-width: 399px)': {
            '--request-columns': '5ch minmax(0, 1fr) 6ch 9ch',
            '& [data-column="first"]': { display: 'none' },
          },
          '@container (max-width: 350px)': {
            '--request-columns': '5ch minmax(0, 1fr) 9ch',
            '& [data-column="total"]': { display: 'none' },
          },
          '@container (max-width: 270px)': {
            '--request-columns': 'minmax(0, 1fr) 9ch',
            '& [data-column="time"]': { display: 'none' },
          },
        }}
      >
        {[...days].map(([day, requests], index) => (
          <Box key={day} ref={setSectionRef(day)} as="section" aria-label={day} minW="0">
            <Stack gap="2.5" minW="0">
              <Heading as="h2" fontSize="sm" fontWeight="600" color={textColor}>
                {day}
              </Heading>
              <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
                <HStack gap="0" bg="bg.subtle" borderBottomWidth="1px" borderColor="border">
                  {selectRow && (
                    <Box ps="2" w="8" flexShrink="0">
                      {index === 0 && selectPage}
                    </Box>
                  )}
                  <Grid
                    className="request-grid"
                    flex="1"
                    minW="0"
                    py="2"
                    fontWeight="500"
                    color="fg.muted"
                    css={{ '& > p': { fontSize: 'xs' } }}
                  >
                    <Text data-column="time">时间</Text>
                    <Text>模型</Text>
                    <Text data-column="context">渠道</Text>
                    <Text data-column="context">{platform ? '用户' : 'API Key'}</Text>
                    {requestMetricColumns.map(({ key, label, group }) => (
                      <Text key={key} data-column={group} textAlign="end">
                        {label}
                      </Text>
                    ))}
                    <Text textAlign="end">扣费（{currency}）</Text>
                  </Grid>
                </HStack>
                <Box ref={setBodyRef(day)} overflow="hidden">
                  {requests.map((r) => (
                    <RequestRow
                      key={r.id}
                      request={r}
                      platform={platform}
                      selection={selectRow?.(r)}
                      onDetail={onDetail}
                      rowRef={setRowRef(r.id)}
                      highlightRef={setHighlightRef(r.id)}
                    />
                  ))}
                </Box>
              </Box>
            </Stack>
          </Box>
        ))}
      </Stack>
    </Box>
  );
}

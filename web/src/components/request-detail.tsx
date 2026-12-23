import { Badge, Box, Button, Dialog, Flex, Heading, HStack, Portal, Stack, Table, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useQuery } from '@tanstack/react-query';
import { Cable, Check, ChevronDown, ChevronRight, CircleAlert, Copy, CreditCard, Plug, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { isImageEndpoint } from '../lib/endpoints';
import {
  currencySymbol,
  displayMoney,
  displayMultiplier,
  formatCount,
  formatSeconds,
  formError,
  isZeroMoney,
  localDate,
} from '../lib/format';
import { priceUnits } from '../lib/pricing';
import { type RequestItem, requestMetrics, requestOwner, requestTransportLabels } from '../lib/request-metrics';
import { brandColor, textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { ModelLabel } from './brand-icon';
import { StatusDot } from './channel-icon';
import { IconButton, Tooltip } from './icon-button';
import { ErrorText, Loading, PrimaryButton } from './ui';

type Detail = RouterOutputs['requestDetail'];

const requestStatuses = {
  received: { label: '处理中', color: 'fg.subtle' },
  reserved: { label: '已受理', color: 'fg.subtle' },
  forwarding: { label: '转发中', color: 'blue.500' },
  settling: { label: '结算中', color: 'blue.500' },
  settled: { label: '已结算', color: 'green.500' },
  released: { label: '已释放', color: 'fg.subtle' },
  rejected: { label: '已拒绝', color: 'red.500' },
  needs_review: { label: '待核对', color: 'orange.400' },
  completed: { label: '历史未计费', color: 'fg.subtle' },
} satisfies Record<Detail['status'], { label: string; color: string }>;

const attemptStatuses = {
  prepared: { label: '准备中', color: 'fg.subtle' },
  forwarding: { label: '转发中', color: 'blue.500' },
  completed: { label: '已完成', color: 'green.500' },
  failed: { label: '失败', color: 'red.500' },
  unknown: { label: '待核对', color: 'orange.400' },
} satisfies Record<Detail['attempts'][number]['status'], { label: string; color: string }>;

const priceCategories: Record<string, string> = {
  images: '图像生成',
  input: '输入',
  output: '输出',
  cacheRead: '缓存读',
  cacheWrite: '缓存写',
  webSearch: 'Web Search',
  webSearchPreview: 'Web Search Preview',
};

const ledgerKinds = { reserve: '预占', settlement: '消费', release: '释放', correction: '修正', adjustment: '调账' };

function Notice({ tone, children }: { tone: 'red' | 'orange'; children: ReactNode }) {
  return (
    <HStack
      gap="2"
      align="start"
      px="3.5"
      py="2.5"
      borderRadius="lg"
      bg={tone === 'red' ? 'bg.error' : 'bg.warning'}
      borderWidth="1px"
      borderColor={`${tone}.muted`}
      color={`${tone}.fg`}
      fontSize="sm"
    >
      <Box pt="0.5" flexShrink="0">
        <CircleAlert size={14} aria-hidden="true" />
      </Box>
      <Stack gap="1" minW="0">
        {children}
      </Stack>
    </HStack>
  );
}

/** 紧凑的可复制标识，默认展示简短片段，悬停查看完整值。 */
function CopyValue({ label, value, display }: { label: string; value: string; display?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <HStack gap="1" minW="0" maxW="full">
      <Tooltip content={value}>
        <Text
          as="span"
          tabIndex={0}
          fontFamily="mono"
          fontSize="xs"
          color="fg.muted"
          truncate
          borderRadius="sm"
          _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '2px' }}
        >
          {display ?? value}
        </Text>
      </Tooltip>
      <IconButton
        variant="ghost"
        size="2xs"
        color="fg.subtle"
        _hover={{ color: textColor }}
        aria-label={copied ? `已复制${label}` : `复制${label}`}
        title={copied ? '已复制' : `复制${label}`}
        onClick={() =>
          navigator.clipboard.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      </IconButton>
    </HStack>
  );
}

/** 去重后的轻量指标条：仅展示不与下方明细重复、且有实际意义的性能与上下文指标。 */
function MetricsStrip({ detail, summary }: { detail: Detail; summary?: RequestItem }) {
  const items: { label: string; value: ReactNode }[] = [];
  if (summary) {
    const values = requestMetrics(summary);
    if (values.total.value !== '—') {
      items.push({
        label: '耗时',
        value: (
          <Text as="span" color={values.total.color}>
            {values.total.value}s
          </Text>
        ),
      });
    }
    if ((summary.streaming || summary.ttftMs !== null) && values.first.value !== '—') {
      items.push({
        label: '首字',
        value: (
          <Text as="span" color={values.first.color}>
            {values.first.value}s
          </Text>
        ),
      });
    }
    if (values.rate.value !== '—') {
      items.push({
        label: '输出速率',
        value: (
          <>
            {values.rate.value}
            <Text as="span" ms="1" fontSize="xs" fontWeight="400" color="fg.muted">
              tok/s
            </Text>
          </>
        ),
      });
    }
    if (detail.attempts.length === 0) {
      items.push({ label: '渠道', value: summary.channelName ?? summary.channelId ?? '—' });
    }
    if (summary.reasoningEffort) {
      items.push({ label: '推理强度', value: summary.reasoningEffort });
    }
    if (!detail.preview && summary.status !== 'forwarding' && summary.usage) {
      items.push(
        { label: '输入', value: values.input.value },
        { label: '输出', value: values.output.value },
        { label: '缓存读', value: values.cache.value },
      );
    }
  }
  if (isImageEndpoint(detail.endpoint) && detail.reservation) {
    items.push(
      { label: '请求张数', value: String(detail.reservation.requestedImages ?? '—') },
      { label: '实际张数', value: detail.usage?.generatedImages ?? '待确认' },
      { label: '尺寸', value: String(detail.reservation.imageSize ?? '默认') },
      { label: '质量', value: String(detail.reservation.imageQuality ?? '默认') },
    );
  }
  if (!items.length) return null;
  return (
    <Box bg="bg.subtle" borderWidth="1px" borderColor="border" borderRadius="lg" px="4" py="3">
      <Flex flexWrap="wrap" columnGap="7" rowGap="3">
        {items.map((item) => (
          <Stack key={item.label} gap="0.5" minW="0">
            <Text fontSize="xs" color="fg.muted">
              {item.label}
            </Text>
            <Text fontSize="sm" fontWeight="500" color={textColor} fontVariantNumeric="tabular-nums">
              {item.value}
            </Text>
          </Stack>
        ))}
      </Flex>
    </Box>
  );
}

/** 每次转发尝试是时间线上的一个节点，失败节点附错误码。 */
function Attempts({ attempts }: { attempts: Detail['attempts'] }) {
  return (
    <Stack as="ol" gap="3" listStyleType="none" position="relative">
      {attempts.length > 1 && (
        <Box position="absolute" left="4px" top="2" bottom="2" borderLeftWidth="1px" borderColor="border" />
      )}
      {attempts.map((attempt) => {
        const status = attemptStatuses[attempt.status];
        const seconds = attempt.finishedAt
          ? (Date.parse(attempt.finishedAt) - Date.parse(attempt.startedAt)) / 1000
          : null;
        const Icon = attempt.channelType === 'api' ? Plug : CreditCard;
        return (
          <HStack as="li" key={attempt.id} gap="3" align="start" position="relative">
            <Box pt="1.5" role="img" aria-label={status.label} title={status.label}>
              <StatusDot color={status.color} ring="white" />
            </Box>
            <Stack gap="0.5" minW="0" flex="1">
              <HStack gap="2" minW="0" fontSize="sm">
                <Box
                  color="fg.muted"
                  flexShrink="0"
                  role="img"
                  aria-label={attempt.channelType === 'api' ? 'API 渠道' : '订阅渠道'}
                >
                  <Icon size={14} aria-hidden="true" />
                </Box>
                <Text fontWeight="500" color={textColor} truncate>
                  {attempt.channelName}
                </Text>
                {attempt.upstreamModel && (
                  <Text fontSize="xs" fontFamily="mono" color="fg.muted" truncate>
                    → {attempt.upstreamModel}
                  </Text>
                )}
                <HStack
                  gap="3"
                  ms="auto"
                  flexShrink="0"
                  fontSize="xs"
                  color="fg.muted"
                  fontVariantNumeric="tabular-nums"
                >
                  {attempt.httpStatus !== null && (
                    <Text color={attempt.httpStatus >= 400 ? 'fg.error' : 'fg.muted'}>HTTP {attempt.httpStatus}</Text>
                  )}
                  {seconds !== null && <Text>{formatSeconds(Math.max(0, seconds))}</Text>}
                </HStack>
              </HStack>
              {attempt.status === 'failed' && attempt.errorCode && (
                <Text fontSize="xs" color="fg.muted" fontFamily="mono" overflowWrap="anywhere">
                  {attempt.errorCode}
                </Text>
              )}
            </Stack>
          </HStack>
        );
      })}
    </Stack>
  );
}

/** 费用明细表：默认隐藏零用量项目以突出实际计费项，可按需展开全部类别。 */
function PreviewItemsTable({
  preview,
  symbol,
  currency,
}: {
  preview: NonNullable<Detail['preview']>;
  symbol: string;
  currency: string;
}) {
  const [showZero, setShowZero] = useState(false);
  const activeItems = preview.items.filter((item) => Number(item.tokens) > 0 || !isZeroMoney(item.amount));
  const zeroCount = preview.items.length - activeItems.length;
  const canCollapseZero = zeroCount > 0 && activeItems.length > 0;
  const visibleItems = showZero || !canCollapseZero ? preview.items : activeItems;

  return (
    <Stack gap="2">
      <Box bg="bg.panel" borderWidth="1px" borderColor="border" borderRadius="lg" overflow="hidden">
        <Box overflowX="auto">
          <Table.Root size="sm" whiteSpace="nowrap" fontVariantNumeric="tabular-nums">
            <Table.Header>
              <Table.Row bg="bg.subtle">
                <Table.ColumnHeader fontSize="xs" fontWeight="500" color="fg.muted" py="2" px="3.5">
                  类别
                </Table.ColumnHeader>
                <Table.ColumnHeader fontSize="xs" fontWeight="500" color="fg.muted" py="2" px="3.5" textAlign="end">
                  用量
                </Table.ColumnHeader>
                <Table.ColumnHeader fontSize="xs" fontWeight="500" color="fg.muted" py="2" px="3.5" textAlign="end">
                  单价
                </Table.ColumnHeader>
                <Table.ColumnHeader fontSize="xs" fontWeight="500" color="fg.muted" py="2" px="3.5" textAlign="end">
                  金额
                </Table.ColumnHeader>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {visibleItems.map((item) => {
                const zeroAmount = isZeroMoney(item.amount);
                return (
                  <Table.Row key={item.category} bg="bg.panel">
                    <Table.Cell py="2.5" px="3.5" color={textColor}>
                      {priceCategories[item.category] ?? item.category}
                    </Table.Cell>
                    <Table.Cell py="2.5" px="3.5" textAlign="end">
                      {formatCount(item.tokens)} {priceUnits[item.unit].quantity}
                    </Table.Cell>
                    <Table.Cell py="2.5" px="3.5" textAlign="end" color="fg.muted">
                      {item.price === null ? (
                        <Text as="span" color="fg.subtle">
                          —
                        </Text>
                      ) : (
                        `${symbol}${displayMoney(item.price)} / ${priceUnits[item.unit].price}`
                      )}
                    </Table.Cell>
                    <Table.Cell py="2.5" px="3.5" textAlign="end" color={zeroAmount ? 'fg.subtle' : textColor}>
                      {symbol}
                      {displayMoney(item.amount)}
                    </Table.Cell>
                  </Table.Row>
                );
              })}
              <Table.Row bg="bg.subtle" fontWeight="600" _last={{ '& td': { borderBottomWidth: '0' } }}>
                <Table.Cell py="2.5" px="3.5" color={textColor}>
                  合计
                </Table.Cell>
                <Table.Cell py="2.5" px="3.5" />
                <Table.Cell py="2.5" px="3.5" />
                <Table.Cell py="2.5" px="3.5" textAlign="end" color={textColor}>
                  {symbol}
                  {displayMoney(preview.total)}{' '}
                  <Text as="span" fontSize="xs" fontWeight="400" color="fg.muted">
                    {currency}
                  </Text>
                </Table.Cell>
              </Table.Row>
            </Table.Body>
          </Table.Root>
        </Box>
      </Box>
      {canCollapseZero && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          alignSelf="start"
          color="fg.muted"
          px="1"
          h="auto"
          py="1"
          _hover={{ color: textColor, bg: 'transparent' }}
          onClick={() => setShowZero((prev) => !prev)}
        >
          {showZero ? '隐藏零用量' : `显示 ${zeroCount} 项零用量`}
        </Button>
      )}
    </Stack>
  );
}

/** 关联流水：多笔记录或含冻结变动时默认展开，常规单笔扣费默认折叠为一行。 */
function LedgerSection({
  ledger,
  ledgerHolds,
  defaultOpen,
}: {
  ledger: Detail['ledger'];
  ledgerHolds: boolean;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (!ledger.length) {
    return (
      <Flex
        justify="space-between"
        align="center"
        borderTopWidth="1px"
        borderColor="border.muted"
        pt="4"
        fontSize="sm"
        color="fg.muted"
      >
        <Text fontWeight="500">关联流水</Text>
        <Text fontSize="xs" color="fg.subtle">
          无
        </Text>
      </Flex>
    );
  }
  return (
    <Stack as="section" gap="3" borderTopWidth="1px" borderColor="border.muted" pt="4">
      <Button
        type="button"
        variant="plain"
        h="auto"
        p="0"
        w="full"
        justifyContent="space-between"
        aria-expanded={open}
        _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '4px' }}
        onClick={() => setOpen((prev) => !prev)}
      >
        <HStack as="span" gap="1.5" fontSize="sm" fontWeight="600" color={textColor}>
          {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <span>关联流水</span>
        </HStack>
        <Text as="span" fontSize="xs" fontWeight="400" color="fg.muted" fontVariantNumeric="tabular-nums">
          {ledger.length} 条
        </Text>
      </Button>
      {open && (
        <Box bg="bg.panel" borderWidth="1px" borderColor="border" borderRadius="lg" overflow="hidden">
          <Box overflowX="auto">
            <Table.Root size="sm" whiteSpace="nowrap" fontVariantNumeric="tabular-nums">
              <Table.Header>
                <Table.Row bg="bg.subtle">
                  <Table.ColumnHeader fontSize="xs" fontWeight="500" color="fg.muted" py="2" px="3.5">
                    类型
                  </Table.ColumnHeader>
                  <Table.ColumnHeader fontSize="xs" fontWeight="500" color="fg.muted" py="2" px="3.5">
                    时间
                  </Table.ColumnHeader>
                  <Table.ColumnHeader fontSize="xs" fontWeight="500" color="fg.muted" py="2" px="3.5" textAlign="end">
                    余额变化
                  </Table.ColumnHeader>
                  {ledgerHolds && (
                    <Table.ColumnHeader fontSize="xs" fontWeight="500" color="fg.muted" py="2" px="3.5" textAlign="end">
                      冻结变化
                    </Table.ColumnHeader>
                  )}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {ledger.map((entry) => (
                  <Table.Row key={entry.id} bg="bg.panel" _last={{ '& td': { borderBottomWidth: '0' } }}>
                    <Table.Cell py="2.5" px="3.5" whiteSpace="normal" minW="120px">
                      <Stack gap="0.5">
                        <Text color={textColor}>{ledgerKinds[entry.kind]}</Text>
                        {(entry.kind === 'correction' || entry.kind === 'adjustment') && entry.reason && (
                          <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                            {entry.reason}
                          </Text>
                        )}
                      </Stack>
                    </Table.Cell>
                    <Table.Cell py="2.5" px="3.5" color="fg.muted">
                      {localDate(entry.createdAt)}
                    </Table.Cell>
                    <Table.Cell py="2.5" px="3.5" textAlign="end" color={textColor}>
                      {displayMoney(entry.amount)}
                    </Table.Cell>
                    {ledgerHolds && (
                      <Table.Cell py="2.5" px="3.5" textAlign="end" color="fg.muted">
                        {displayMoney(entry.reservedAmount)}
                      </Table.Cell>
                    )}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          </Box>
        </Box>
      )}
    </Stack>
  );
}

export function RequestDetail({
  requestId,
  summary,
  platform,
  onBilling,
  close,
}: {
  requestId: string;
  summary?: RequestItem;
  platform: boolean;
  onBilling: (kind: 'resolve' | 'correct') => void;
  close: () => void;
}) {
  const data = useQuery(
    trpc.requestDetail.queryOptions(
      { requestId },
      {
        refetchInterval: (query) =>
          query.state.data && ['received', 'reserved', 'forwarding', 'settling'].includes(query.state.data.status)
            ? 3000
            : false,
      },
    ),
  );
  const r = data.data;
  const ledgerHolds = r?.ledger.some((e) => !isZeroMoney(e.reservedAmount)) ?? false;
  const status = r && requestStatuses[r.status];
  const symbol = r ? currencySymbol(r.currency) : '';
  const hasBillingSection = Boolean(
    r &&
      (r.preview ||
        r.pricing?.source === 'administrator_amount' ||
        r.pricing?.source === 'no_usage_reported' ||
        r.previewError),
  );

  return (
    <Dialog.Root
      open
      placement="center"
      size="xl"
      scrollBehavior="inside"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      onFocusOutside={(event) => {
        const dialog = event.currentTarget;
        if (dialog instanceof HTMLElement && dialog.contains(dialog.ownerDocument.activeElement)) {
          event.preventDefault();
        }
      }}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content mx="3" maxW="42rem" maxH="calc(100dvh - 32px)" minW="0" borderRadius="xl" overflow="hidden">
            <Dialog.Header
              px={{ base: '4', sm: '6' }}
              py="4"
              borderBottomWidth="1px"
              borderColor="border.muted"
              alignItems="start"
              gap="4"
              flex="none"
            >
              {r && status ? (
                <Flex flex="1" minW="0" justify="space-between" align="start" gap="4" flexWrap="wrap">
                  <Stack gap="1.5" minW="0" flex="1">
                    <Dialog.Title fontSize="lg" fontWeight="600" color={textColor} overflowWrap="anywhere">
                      <ModelLabel model={r.model} size={18} />
                    </Dialog.Title>
                    <HStack flexWrap="wrap" columnGap="3" rowGap="1" fontSize="xs" color="fg.muted">
                      <HStack gap="1.5">
                        <StatusDot color={status.color} ring="transparent" />
                        <Text color="fg.muted" fontWeight="500">
                          {status.label}
                        </Text>
                      </HStack>
                      <HStack gap="1">
                        <Text fontFamily="mono">{r.endpoint}</Text>
                        {r.transport === 'websocket' && (
                          <Tooltip content={requestTransportLabels[r.transport]}>
                            <Box
                              as="span"
                              display="inline-flex"
                              alignItems="center"
                              color="fg.subtle"
                              role="img"
                              aria-label={requestTransportLabels[r.transport]}
                            >
                              <Cable size={12} aria-hidden="true" style={{ width: 12, height: 12, flexShrink: 0 }} />
                            </Box>
                          </Tooltip>
                        )}
                      </HStack>
                      {summary && <Text>{requestOwner(summary, platform)}</Text>}
                      {summary && <Text>{localDate(summary.receivedAt)}</Text>}
                      <CopyValue label="请求 ID" value={r.id} display={`#${r.id.slice(0, 8)}`} />
                    </HStack>
                  </Stack>
                  <Stack gap="0.5" align={{ base: 'start', sm: 'end' }} flexShrink="0">
                    <Text fontSize="xs" color="fg.muted">
                      扣费
                    </Text>
                    <Text
                      fontSize="2xl"
                      fontFamily="mono"
                      fontWeight="600"
                      letterSpacing="-0.03em"
                      lineHeight="1.1"
                      color={textColor}
                      fontVariantNumeric="tabular-nums"
                    >
                      {r.charged === null ? '—' : `${symbol}${displayMoney(r.charged)}`}
                    </Text>
                    {(!isZeroMoney(r.held) || !isZeroMoney(r.reserved)) && (
                      <HStack gap="2.5" fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
                        {!isZeroMoney(r.held) && (
                          <Text as="span">
                            冻结 {symbol}
                            {displayMoney(r.held)}
                          </Text>
                        )}
                        {!isZeroMoney(r.reserved) && (
                          <Text as="span">
                            预占 {symbol}
                            {displayMoney(r.reserved)}
                          </Text>
                        )}
                      </HStack>
                    )}
                  </Stack>
                </Flex>
              ) : (
                <Dialog.Title flex="1">请求详情</Dialog.Title>
              )}
              <Dialog.CloseTrigger asChild position="static">
                <IconButton aria-label="关闭" variant="ghost" size="sm" mt="-1" me="-1">
                  <X size={16} aria-hidden="true" />
                </IconButton>
              </Dialog.CloseTrigger>
            </Dialog.Header>

            <Dialog.Body px={{ base: '4', sm: '6' }} py="5" minH="0" css={{ scrollbarGutter: 'stable' }}>
              <Stack gap="5">
                <ErrorText>{formError(data.error)?.message}</ErrorText>
                {data.isPending ? (
                  <Loading />
                ) : (
                  r &&
                  status && (
                    <>
                      {platform && r.billingEnabled && r.status === 'needs_review' && (
                        <HStack
                          justify="space-between"
                          align="center"
                          gap="3"
                          flexWrap="wrap"
                          px="3.5"
                          py="2.5"
                          borderRadius="lg"
                          bg="bg.warning"
                          borderWidth="1px"
                          borderColor="orange.muted"
                        >
                          <HStack gap="2" color="orange.fg" fontSize="sm">
                            <CircleAlert size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
                            <Text fontWeight="500">费用待核对</Text>
                          </HStack>
                          <PrimaryButton size="xs" onClick={() => onBilling('resolve')}>
                            核对
                          </PrimaryButton>
                        </HStack>
                      )}

                      {!hasBillingSection && platform && r.billingEnabled && r.status === 'settled' && (
                        <Button size="xs" variant="outline" alignSelf="start" onClick={() => onBilling('correct')}>
                          修正费用
                        </Button>
                      )}

                      {r.usageEstimate && (
                        <Notice tone="orange">
                          <Text>客户端断连，用量为估算值，可能与最终账单有差异。</Text>
                          {r.usage?.cacheReadTokens === null && <Text fontWeight="500">缓存用量未知。</Text>}
                        </Notice>
                      )}

                      {(r.errorCode || r.errorMessage) && (
                        <Notice tone="red">
                          {r.errorMessage && (
                            <Text whiteSpace="pre-wrap" overflowWrap="anywhere">
                              {r.errorMessage}
                            </Text>
                          )}
                          {(r.errorCode || r.httpStatus !== null) && (
                            <Text fontSize="xs" color="fg.error" fontFamily="mono" overflowWrap="anywhere">
                              {r.errorCode} {r.httpStatus !== null && `(HTTP ${r.httpStatus})`}
                            </Text>
                          )}
                        </Notice>
                      )}

                      <MetricsStrip detail={r} summary={summary} />

                      {(r.attempts.length > 0 || r.upstreamRequestId || r.subscriptionAccountId) && (
                        <Stack as="section" gap="3">
                          <Heading as="h3" fontSize="sm" fontWeight="600" color={textColor}>
                            转发路径
                          </Heading>
                          <Box bg="bg.panel" borderWidth="1px" borderColor="border" borderRadius="lg" px="4" py="3">
                            <Stack gap="3">
                              {r.attempts.length > 0 && <Attempts attempts={r.attempts} />}
                              {(r.upstreamRequestId || r.subscriptionAccountId) && (
                                <Flex
                                  flexWrap="wrap"
                                  columnGap="5"
                                  rowGap="1.5"
                                  pt={r.attempts.length > 0 ? '2.5' : '0'}
                                  borderTopWidth={r.attempts.length > 0 ? '1px' : '0'}
                                  borderColor="border.muted"
                                  fontSize="xs"
                                  color="fg.muted"
                                >
                                  {r.upstreamRequestId && (
                                    <HStack gap="1.5" minW="0">
                                      <Text flexShrink="0">上游请求 ID</Text>
                                      <CopyValue label="上游请求 ID" value={r.upstreamRequestId} />
                                    </HStack>
                                  )}
                                  {r.subscriptionAccountId && (
                                    <HStack gap="1.5" minW="0">
                                      <Text flexShrink="0">订阅账号</Text>
                                      <CopyValue label="订阅账号 ID" value={r.subscriptionAccountId} />
                                    </HStack>
                                  )}
                                </Flex>
                              )}
                            </Stack>
                          </Box>
                        </Stack>
                      )}

                      {hasBillingSection && (
                        <Stack as="section" gap="3">
                          <Flex justify="space-between" align="center" gap="3" flexWrap="wrap">
                            <HStack gap="2">
                              <Heading as="h3" fontSize="sm" fontWeight="600" color={textColor}>
                                费用明细
                              </Heading>
                              {r.usageEstimate ? (
                                <Badge size="sm" colorPalette="orange">
                                  估算
                                </Badge>
                              ) : (
                                r.preview &&
                                !r.usageFinal && (
                                  <Badge size="sm" colorPalette="gray">
                                    待确认
                                  </Badge>
                                )
                              )}
                            </HStack>
                            {platform && r.billingEnabled && r.status === 'settled' && (
                              <Button size="xs" variant="outline" onClick={() => onBilling('correct')}>
                                修正费用
                              </Button>
                            )}
                          </Flex>

                          {r.preview && (
                            <>
                              <HStack flexWrap="wrap" columnGap="4" rowGap="1" fontSize="xs" color="fg.muted">
                                <Text>
                                  规则{' '}
                                  <Text as="span" color={textColor} fontWeight="500">
                                    {r.preview.ruleLabel}
                                  </Text>
                                </Text>
                                <Text>
                                  倍率{' '}
                                  <Text
                                    as="span"
                                    fontFamily="mono"
                                    color={textColor}
                                    fontWeight="500"
                                    fontVariantNumeric="tabular-nums"
                                  >
                                    {displayMultiplier(r.preview.multiplier)}
                                  </Text>{' '}
                                  （{r.preview.pricingMode === 'passthrough' ? '透传' : '统一'} /{' '}
                                  {r.preview.multiplierSource === 'model' ? '模型专属' : '整体'}）
                                </Text>
                                {(r.preview.fastRequested !== undefined || r.upstreamServiceTier) && (
                                  <>
                                    <Text>
                                      档位{' '}
                                      <Text as="span" color={textColor} fontWeight="500">
                                        {r.preview.fastMultiplier ? `Fast (×${r.preview.fastMultiplier})` : '标准'}
                                      </Text>
                                    </Text>
                                    <Text>
                                      上游返回{' '}
                                      <Text as="span" color={textColor} fontWeight="500">
                                        {r.upstreamServiceTier ?? '未报告'}
                                      </Text>
                                    </Text>
                                  </>
                                )}
                              </HStack>
                              <PreviewItemsTable preview={r.preview} symbol={symbol} currency={r.currency} />
                            </>
                          )}

                          {r.pricing?.source === 'administrator_amount' && (
                            <Text fontSize="sm" color="fg.muted">
                              人工核对：{String(r.pricing.reason)}
                            </Text>
                          )}
                          {r.pricing?.source === 'no_usage_reported' && (
                            <Text fontSize="sm" color="fg.muted">
                              无上游用量，按 0 结算。
                            </Text>
                          )}
                          <ErrorText>{r.previewError}</ErrorText>
                        </Stack>
                      )}

                      <LedgerSection
                        key={r.id}
                        ledger={r.ledger}
                        ledgerHolds={ledgerHolds}
                        defaultOpen={r.ledger.length > 1 || ledgerHolds}
                      />
                    </>
                  )
                )}
              </Stack>
            </Dialog.Body>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

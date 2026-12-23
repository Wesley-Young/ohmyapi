import { Box, Button, Flex, HStack, Progress, Stack, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useMutation, useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { formatUsd, localDateTime } from '../lib/format';
import type { SubscriptionCapabilities } from '../lib/subscription';
import { textColor } from '../lib/theme';
import { queryClient, trpc } from '../lib/trpc';
import { IconButton, Tooltip } from './icon-button';
import { SubscriptionCycleDialog, subscriptionCycleQuery } from './subscription-cycle';

type Quota = RouterOutputs['admin']['catalog']['subscriptionQuota'];

/** 额度与套餐共用同一个查询，组件各自订阅时不会重复请求。 */
export function subscriptionQuotaQuery(channelId: string, enabled: boolean) {
  return trpc.admin.catalog.subscriptionQuota.queryOptions(
    { channelId },
    { enabled, staleTime: 60_000, refetchInterval: 60_000, retry: false },
  );
}

const usageColor = (used: number | null | undefined) =>
  used != null && used >= 90 ? '#ef4444' : used != null && used >= 75 ? '#f59e0b' : '#22c55e';

const formatPercent = (used: number | null | undefined) =>
  used == null ? '—' : used > 999 ? '>999%' : `${Math.round(used)}%`;

function QuotaMeter({ value, color, label }: { value: number | null; color: string; label: string }) {
  return value === null ? (
    <Box h="1" bg="bg.muted" borderRadius="full" />
  ) : (
    <Progress.Root value={Math.min(value, 100)} aria-label={label}>
      <Progress.Track h="1" bg="bg.muted" borderRadius="full">
        <Progress.Range bg={color} borderRadius="full" />
      </Progress.Track>
    </Progress.Root>
  );
}

function QuotaWindow({
  label,
  window,
  unavailable,
  extra,
  children,
}: {
  label: '5h' | '7d';
  window: Quota['fiveHour'];
  unavailable: string;
  extra?: ReactNode;
  children?: ReactNode;
}) {
  const used = window?.usedPercent;
  const color = usageColor(used);
  const percent = formatPercent(used);
  const resetAt = window?.resetsAt ? new Date(window.resetsAt).getTime() : Number.NaN;
  const minutesUntilReset = Math.max(0, Math.floor((resetAt - Date.now()) / 60_000));
  const hoursUntilReset = Math.floor(minutesUntilReset / 60);
  const resetCountdown = Number.isFinite(resetAt)
    ? label === '5h'
      ? `${hoursUntilReset}h ${minutesUntilReset % 60}m`
      : `${Math.floor(hoursUntilReset / 24)}d ${hoursUntilReset % 24}h`
    : '';
  const description = window
    ? `${label} 已用 ${percent}，${window.resetsAt ? `${localDateTime(window.resetsAt)} 重置` : '重置时间未知'}`
    : `${label}：${unavailable}`;
  return (
    <Stack gap="1.5" minW="0" gridColumn={{ base: '1 / -1', md: 'auto' }}>
      <Flex align="center" justify="space-between" columnGap="1.5" rowGap="0.5" flexWrap="wrap" minH="5">
        <HStack gap="1.5" rowGap="0.5" flexWrap="wrap" minW="0" whiteSpace="nowrap">
          <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
            {label}
          </Text>
          <Tooltip content={description}>
            <Text
              as="span"
              tabIndex={0}
              aria-label={description}
              fontSize="sm"
              fontWeight="500"
              fontVariantNumeric="tabular-nums"
              color={used == null ? 'fg.subtle' : used >= 75 ? color : textColor}
              borderRadius="sm"
            >
              {percent}
            </Text>
          </Tooltip>
          {children}
        </HStack>
        {(resetCountdown || extra) && (
          <HStack gap="1" flexShrink="0" ms="auto" whiteSpace="nowrap">
            {resetCountdown && (
              <Text as="span" fontSize="xs" color="fg.subtle" fontVariantNumeric="tabular-nums">
                {resetCountdown}
              </Text>
            )}
            {extra}
          </HStack>
        )}
      </Flex>
      <QuotaMeter value={used ?? null} color={color} label={`${label} 已用额度`} />
    </Stack>
  );
}

/** 5h 和 7d 两个紧凑额度单元，放在渠道列表行的指标网格中。 */
export function SubscriptionQuota({
  capabilities,
  channelId,
  enabled,
  reauthorizationRequired,
}: {
  capabilities: SubscriptionCapabilities;
  channelId: string;
  enabled: boolean;
  reauthorizationRequired: boolean;
}) {
  const canFetch = enabled && !reauthorizationRequired;
  const quotaKey = trpc.admin.catalog.subscriptionQuota.queryKey({ channelId });
  const refresh = useMutation(
    trpc.admin.catalog.refreshSubscriptionQuota.mutationOptions({
      onMutate: () => queryClient.cancelQueries({ queryKey: quotaKey, exact: true }),
      onSuccess: async (quota) => {
        queryClient.setQueryData(quotaKey, quota);
        await queryClient.invalidateQueries(trpc.admin.catalog.subscriptionCycleUsage.queryFilter({ channelId }));
      },
    }),
  );
  const query = useQuery(subscriptionQuotaQuery(channelId, canFetch && !refresh.isPending));
  const refreshFailed = refresh.isError && refresh.submittedAt > query.dataUpdatedAt;
  const data = canFetch && !query.isError ? query.data : undefined;
  const [showingCycle, setShowingCycle] = useState(false);
  // 周期起点依赖上游 7d 重置时间，额度就绪后再估算费用。
  const cycle = useQuery(subscriptionCycleQuery(channelId, !!data?.sevenDay && !refresh.isPending));
  const authorizationHint = capabilities.authKind === 'api_key' ? '请更换 API Key' : '需要重新授权';
  const unavailable = !enabled
    ? '渠道已禁用'
    : reauthorizationRequired
      ? authorizationHint
      : query.isError
        ? '额度获取失败，将自动重试'
        : query.isPending
          ? '正在获取额度'
          : '上游未提供此窗口额度';
  const failed = canFetch && (query.isError || refreshFailed);
  const refreshTitle = !enabled
    ? '渠道已禁用'
    : reauthorizationRequired
      ? authorizationHint
      : refreshFailed
        ? '刷新失败，点击重试'
        : query.isError
          ? '额度获取失败，点击重试'
          : '刷新额度';
  return (
    <>
      <QuotaWindow
        label="5h"
        window={data?.fiveHour ?? null}
        unavailable={unavailable}
        extra={
          <IconButton
            aria-label={refreshTitle}
            title={refreshTitle}
            variant="ghost"
            size="2xs"
            minW="5"
            h="5"
            color={failed ? 'fg.error' : 'fg.subtle'}
            _hover={{ color: failed ? 'red.fg' : 'fg' }}
            disabled={!canFetch || query.isFetching || refresh.isPending}
            loading={refresh.isPending}
            onClick={() => refresh.mutate({ channelId })}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </IconButton>
        }
      />
      <QuotaWindow label="7d" window={data?.sevenDay ?? null} unavailable={unavailable}>
        {cycle.data && data?.sevenDay && (
          <Button
            variant="ghost"
            size="2xs"
            h="5"
            px="1"
            fontSize="xs"
            fontWeight="500"
            color="fg.muted"
            fontVariantNumeric="tabular-nums"
            aria-label={`本周期等效 API 费用约 ${formatUsd(cycle.data.amount)}，查看明细`}
            title={
              cycle.data.projectedAmount !== null
                ? `本周期等效 API 费用（估算），整个周期约 ${formatUsd(cycle.data.projectedAmount)}`
                : '本周期等效 API 费用（估算）'
            }
            onClick={() => setShowingCycle(true)}
          >
            ≈ {formatUsd(cycle.data.amount)}
          </Button>
        )}
      </QuotaWindow>
      {showingCycle && (
        <SubscriptionCycleDialog
          channelId={channelId}
          supportsManualReset={capabilities.supportsManualCycleReset}
          onClose={() => setShowingCycle(false)}
        />
      )}
    </>
  );
}

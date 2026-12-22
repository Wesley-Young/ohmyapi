import { HStack, Stack, Text } from '@chakra-ui/react';
import { useQueries } from '@tanstack/react-query';

import {
  type CatalogChannel,
  type ChannelDefaultAggregate,
  type ChannelTableKind,
  channelNotices,
  type MemberRouting,
} from '../lib/channels';
import type { SubscriptionCapabilitiesMap } from '../lib/subscription';
import { textColor } from '../lib/theme';
import { ChannelIcon } from './channel-icon';
import { AmountCell, ChannelAttributes, ConcurrencyCell, MultiplierCell, RoutingCell } from './channel-row-cells';
import {
  type ChannelHealthMap,
  type ChannelRowCallbacks,
  ChannelRowFrame,
  type ChannelSpendingInfo,
} from './channel-row-frame';
import { PlanBadge } from './plan-badge';
import { SubscriptionQuota, subscriptionQuotaQuery } from './subscription-quota';
import { NameAction } from './ui';

/** 直接渲染单个底层渠道（独立公开渠道、未编组上游或聚合池展开后的子行）。 */
export function LeafChannelRow({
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
}: ChannelRowCallbacks & {
  channel: CatalogChannel;
  tableKind: ChannelTableKind;
  showRouting?: boolean;
  spending: ChannelSpendingInfo;
  healthByChannel: ChannelHealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
  parentAggregate?: ChannelDefaultAggregate;
  routing?: MemberRouting;
  indented?: boolean;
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

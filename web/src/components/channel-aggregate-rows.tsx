import { Collapsible, HStack, Stack, Text } from '@chakra-ui/react';
import { useQueries } from '@tanstack/react-query';
import { CornerDownRight } from 'lucide-react';

import {
  aggregateStatus,
  type CatalogChannel,
  type ChannelNotice,
  type ChannelTableKind,
  channelNotices,
  type ResolvedMember,
  resolveMemberRoutings,
  sumDecimalStrings,
} from '../lib/channels';
import { displayAmount } from '../lib/format';
import type { SubscriptionCapabilitiesMap } from '../lib/subscription';
import { textColor } from '../lib/theme';
import { ChannelIcon } from './channel-icon';
import { LeafChannelRow } from './channel-leaf-row';
import { AmountCell, ChannelAttributes, ConcurrencyCell, ExpandChevron, MultiplierCell } from './channel-row-cells';
import {
  type ChannelHealthMap,
  type ChannelRowCallbacks,
  ChannelRowFrame,
  type ChannelSpendingInfo,
} from './channel-row-frame';
import { IconButton } from './icon-button';
import { PlanBadge } from './plan-badge';
import { SubscriptionQuota, subscriptionQuotaQuery } from './subscription-quota';
import { NameAction } from './ui';

/** 1:1 别名聚合行：直接融合唯一子渠道的运行指标，次行优先完整展示上游渠道名。 */
export function AliasAggregateRow({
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
}: ChannelRowCallbacks & {
  aggregate: CatalogChannel;
  member: ResolvedMember;
  tableKind: ChannelTableKind;
  showRouting?: boolean;
  spending: ChannelSpendingInfo;
  healthByChannel: ChannelHealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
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
export function PoolAggregateRow({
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
}: ChannelRowCallbacks & {
  aggregate: CatalogChannel;
  members: readonly ResolvedMember[];
  tableKind: ChannelTableKind;
  showRouting?: boolean;
  spending: ChannelSpendingInfo;
  healthByChannel: ChannelHealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
  expanded: boolean;
  onToggle: () => void;
}) {
  const routedMembers = resolveMemberRoutings(members);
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
            {routedMembers.map(({ member: { channel: member, priority, weight }, routing }) => (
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
            ))}
          </Collapsible.Content>
        </Collapsible.Root>
      )}
    </>
  );
}

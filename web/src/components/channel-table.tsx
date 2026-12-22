import { Box, Stack } from '@chakra-ui/react';

import { type CatalogChannel, type ChannelTableKind, channelTableKind, type ResolvedMember } from '../lib/channels';
import type { SubscriptionCapabilitiesMap } from '../lib/subscription';
import { AliasAggregateRow, PoolAggregateRow } from './channel-aggregate-rows';
import { LeafChannelRow } from './channel-leaf-row';
import {
  type ChannelHealthMap,
  type ChannelRowCallbacks,
  type ChannelSpendingInfo,
  ChannelTableHeader,
} from './channel-row-frame';

type ChannelTableBaseProps = ChannelRowCallbacks & {
  channels: readonly CatalogChannel[];
  resolveMembers: (c: CatalogChannel) => ResolvedMember[];
  spending: ChannelSpendingInfo;
  healthByChannel: ChannelHealthMap;
  modelNames: Map<string, string>;
  providerCounts: ReadonlyMap<string, number>;
  subscriptionCapabilities: SubscriptionCapabilitiesMap;
  isPoolExpanded: (channel: CatalogChannel) => boolean;
  onTogglePool: (channel: CatalogChannel) => void;
};

function HomogeneousChannelTable({
  kind,
  channels,
  resolveMembers,
  spending,
  healthByChannel,
  modelNames,
  providerCounts,
  subscriptionCapabilities,
  isPoolExpanded,
  onTogglePool,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: ChannelTableBaseProps & { kind: ChannelTableKind }) {
  const showRouting = channels.some((channel) => channel.type === 'aggregate' && resolveMembers(channel).length > 1);
  return (
    <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
      <ChannelTableHeader kind={kind} showRouting={showRouting} />
      <Box>
        {channels.map((channel) => {
          if (channel.type !== 'aggregate') {
            return (
              <LeafChannelRow
                key={channel.id}
                channel={channel}
                tableKind={kind}
                showRouting={showRouting}
                spending={spending}
                healthByChannel={healthByChannel}
                modelNames={modelNames}
                providerCounts={providerCounts}
                subscriptionCapabilities={subscriptionCapabilities}
                onEdit={onEdit}
                onHealth={onHealth}
                onGrant={onGrant}
                onClone={onClone}
                onSync={onSync}
              />
            );
          }
          const members = resolveMembers(channel);
          if (members.length === 1) {
            return (
              <AliasAggregateRow
                key={channel.id}
                aggregate={channel}
                member={members[0]}
                tableKind={kind}
                showRouting={showRouting}
                spending={spending}
                healthByChannel={healthByChannel}
                modelNames={modelNames}
                providerCounts={providerCounts}
                subscriptionCapabilities={subscriptionCapabilities}
                onEdit={onEdit}
                onHealth={onHealth}
                onGrant={onGrant}
                onClone={onClone}
                onSync={onSync}
              />
            );
          }
          return (
            <PoolAggregateRow
              key={channel.id}
              aggregate={channel}
              members={members}
              tableKind={kind}
              showRouting={showRouting}
              spending={spending}
              healthByChannel={healthByChannel}
              modelNames={modelNames}
              providerCounts={providerCounts}
              subscriptionCapabilities={subscriptionCapabilities}
              expanded={isPoolExpanded(channel)}
              onToggle={() => onTogglePool(channel)}
              onEdit={onEdit}
              onHealth={onHealth}
              onGrant={onGrant}
              onClone={onClone}
              onSync={onSync}
            />
          );
        })}
      </Box>
    </Box>
  );
}

/** 按底层资源性质（API 消费 vs 订阅额度）自动拆分为同构表，避免异类指标混排。 */
export function ChannelTable({
  channels,
  resolveMembers,
  spending,
  healthByChannel,
  modelNames,
  providerCounts,
  subscriptionCapabilities,
  isPoolExpanded,
  onTogglePool,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: ChannelTableBaseProps) {
  const apiChannels = channels.filter((c) => channelTableKind(c, resolveMembers) === 'api');
  const subscriptionChannels = channels.filter((c) => channelTableKind(c, resolveMembers) === 'subscription');
  const groups: { kind: ChannelTableKind; items: CatalogChannel[] }[] = [
    ...(apiChannels.length ? [{ kind: 'api' as const, items: apiChannels }] : []),
    ...(subscriptionChannels.length ? [{ kind: 'subscription' as const, items: subscriptionChannels }] : []),
  ];
  return (
    <Stack gap="3.5">
      {groups.map(({ kind, items }) => (
        <HomogeneousChannelTable
          key={kind}
          kind={kind}
          channels={items}
          resolveMembers={resolveMembers}
          spending={spending}
          healthByChannel={healthByChannel}
          modelNames={modelNames}
          providerCounts={providerCounts}
          subscriptionCapabilities={subscriptionCapabilities}
          isPoolExpanded={isPoolExpanded}
          onTogglePool={onTogglePool}
          onEdit={onEdit}
          onHealth={onHealth}
          onGrant={onGrant}
          onClone={onClone}
          onSync={onSync}
        />
      ))}
    </Stack>
  );
}

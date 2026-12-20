import { Box, Button, Checkbox, Dialog, HStack, Input, NativeSelect, Portal, Stack, Text } from '@chakra-ui/react';
import type { RouterInputs, RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useMutation } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useMemo, useState } from 'react';

import { refreshCatalog } from '../lib/cache';
import { type CatalogChannel, responsesRequestCompressionLabels, responsesWebsocketModeLabels } from '../lib/channels';
import { endpointProtocolNames } from '../lib/endpoints';
import { displayMultiplier, formError } from '../lib/format';
import { ppmToPercent } from '../lib/moderation';
import { subscriptionProviderLabels } from '../lib/subscription';
import { textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { ChannelIcon } from './channel-icon';
import { IconButton } from './icon-button';
import { ErrorText, PrimaryButton } from './ui';

type CatalogData = RouterOutputs['admin']['catalog']['list'];
type SyncField = RouterInputs['admin']['catalog']['syncSubscriptionChannels']['fields'][number];

export type ChannelSyncEntry =
  | { kind: 'subscription'; channelId: string; aggregateId?: string }
  | { kind: 'aggregate'; aggregateId: string };

const syncFieldOrder = [
  'models',
  'endpoints',
  'runtime',
  'multiplier',
  'moderation',
  'visibility',
  'proxy',
] as const satisfies readonly SyncField[];

const defaultSyncFields: readonly SyncField[] = [
  'models',
  'endpoints',
  'runtime',
  'multiplier',
  'moderation',
  'visibility',
];

const syncFieldLabels = {
  models: '模型与改写规则',
  endpoints: '端点与协议选项',
  runtime: '超时与并发上限',
  multiplier: '扣费倍率',
  moderation: '内容审计',
  visibility: '访问权限',
  proxy: '代理地址',
} satisfies Record<SyncField, string>;

function fieldSummary(source: CatalogChannel, field: SyncField): string {
  switch (field) {
    case 'models': {
      const rewrites = source.availableModels.filter(
        (model) => model.upstreamModel !== null || model.reasoningEffortRules.length > 0,
      ).length;
      const base = `${source.availableModels.length} 个模型`;
      return rewrites > 0 ? `${base}，含 ${rewrites} 项改写` : base;
    }
    case 'endpoints': {
      const parts = [
        source.endpoints.map((ep) => endpointProtocolNames[ep]).join('、') || '无端点',
        source.responsesWebsocketMode !== 'off'
          ? `WS ${responsesWebsocketModeLabels[source.responsesWebsocketMode]}`
          : '',
        source.responsesRequestCompression !== 'off'
          ? `压缩 ${responsesRequestCompressionLabels[source.responsesRequestCompression]}`
          : '',
      ].filter(Boolean);
      return parts.join('，');
    }
    case 'runtime':
      return `超时 ${source.timeoutMs} ms，并发上限 ${source.subscription?.maxConcurrent ?? '—'}`;
    case 'multiplier': {
      const special = source.availableModels.filter((model) => model.multiplier !== null).length;
      const base = displayMultiplier(source.multiplier);
      return special > 0 ? `${base}（+${special} 个模型专属）` : base;
    }
    case 'moderation': {
      const { samplePpm, dailyFloor, includeOutput } = source.moderation;
      if (samplePpm <= 0 && dailyFloor <= 0) return '未启用抽样';
      return [
        samplePpm > 0 && `抽样 ${ppmToPercent(samplePpm)}%`,
        dailyFloor > 0 && `每用户每天保底 ${dailyFloor} 个会话`,
        includeOutput && '含模型输出',
      ]
        .filter(Boolean)
        .join('，');
    }
    case 'visibility':
      return source.isPublic ? '公开渠道' : '非公开渠道';
    case 'proxy':
      return source.proxyUrl ? '已配置代理' : '直连 / 无代理';
  }
}

/** 选出聚合渠道内最合适的默认模板订阅渠道（优先同类数量最多且已启用的成员）。 */
function pickDefaultAggregateTemplate(aggregate: CatalogChannel, catalog: CatalogData): CatalogChannel | undefined {
  const byId = new Map(catalog.channels.map((channel) => [channel.id, channel]));
  const subMembers = aggregate.members.flatMap((member) => {
    const channel = byId.get(member.channelId);
    return channel?.subscription ? [channel] : [];
  });
  if (!subMembers.length) return undefined;
  const providerCounts = new Map<string, number>();
  for (const channel of subMembers) {
    const provider = channel.subscription?.provider;
    if (provider) providerCounts.set(provider, (providerCounts.get(provider) ?? 0) + 1);
  }
  const catalogProviderCounts = new Map<string, number>();
  for (const channel of catalog.channels) {
    const provider = channel.subscription?.provider;
    if (provider) catalogProviderCounts.set(provider, (catalogProviderCounts.get(provider) ?? 0) + 1);
  }
  const eligible = subMembers.filter((channel) => {
    const provider = channel.subscription?.provider;
    return provider ? (catalogProviderCounts.get(provider) ?? 0) > 1 : false;
  });
  if (!eligible.length) return undefined;
  eligible.sort((a, b) => {
    const countA = a.subscription ? (providerCounts.get(a.subscription.provider) ?? 0) : 0;
    const countB = b.subscription ? (providerCounts.get(b.subscription.provider) ?? 0) : 0;
    return countB - countA || Number(b.enabled) - Number(a.enabled);
  });
  return eligible[0];
}

/** 计算与源渠道同平台的候选目标，按「同聚合渠道」与「其他同平台渠道」分组。 */
function groupSyncTargets(source: CatalogChannel, catalog: CatalogData, contextAggregate?: CatalogChannel) {
  const provider = source.subscription?.provider;
  if (!provider) return { primaryLabel: '', primary: [] as CatalogChannel[], secondary: [] as CatalogChannel[] };

  const sameProvider = catalog.channels.filter(
    (channel) => channel.id !== source.id && channel.subscription?.provider === provider,
  );
  const primaryIds = new Set<string>();
  let primaryLabel = '';

  if (contextAggregate) {
    primaryLabel = `聚合渠道「${contextAggregate.name}」内`;
    for (const member of contextAggregate.members) {
      if (member.channelId !== source.id) primaryIds.add(member.channelId);
    }
  } else {
    const parentAggregates = catalog.channels.filter(
      (channel) => channel.type === 'aggregate' && channel.members.some((member) => member.channelId === source.id),
    );
    if (parentAggregates.length) {
      primaryLabel = parentAggregates.length === 1 ? `聚合渠道「${parentAggregates[0].name}」内` : '同聚合渠道内';
      for (const aggregate of parentAggregates) {
        for (const member of aggregate.members) {
          if (member.channelId !== source.id) primaryIds.add(member.channelId);
        }
      }
    }
  }

  const primary = sameProvider.filter((channel) => primaryIds.has(channel.id));
  const secondary = sameProvider.filter((channel) => !primaryIds.has(channel.id));
  return { primaryLabel, primary, secondary };
}

function TargetGroup({
  title,
  channels,
  selectedIds,
  onToggle,
  onToggleGroup,
  disabled,
}: {
  title: string;
  channels: readonly CatalogChannel[];
  selectedIds: ReadonlySet<string>;
  onToggle: (id: string, checked: boolean) => void;
  onToggleGroup: (ids: string[], checked: boolean) => void;
  disabled: boolean;
}) {
  if (!channels.length) return null;
  const allSelected = channels.every((channel) => selectedIds.has(channel.id));
  return (
    <Stack gap="2">
      <HStack justify="space-between" gap="2">
        <Text fontSize="xs" fontWeight="500" color="fg.muted">
          {title} ({channels.length})
        </Text>
        <Button
          type="button"
          size="2xs"
          variant="ghost"
          color="fg.muted"
          disabled={disabled}
          onClick={() =>
            onToggleGroup(
              channels.map((channel) => channel.id),
              !allSelected,
            )
          }
        >
          {allSelected ? '取消此组' : '全选此组'}
        </Button>
      </HStack>
      <Box borderWidth="1px" borderColor="border" borderRadius="xl" overflow="hidden">
        {channels.map((channel, index) => {
          const checked = selectedIds.has(channel.id);
          return (
            <Box
              key={channel.id}
              borderTopWidth={index === 0 ? '0' : '1px'}
              borderColor="border.muted"
              bg={channel.enabled ? 'bg.panel' : 'bg.subtle'}
              _hover={{ bg: 'bg.subtle' }}
            >
              <Checkbox.Root
                w="full"
                px="3.5"
                py="2.5"
                checked={checked}
                disabled={disabled}
                onCheckedChange={(event) => onToggle(channel.id, event.checked === true)}
              >
                <Checkbox.HiddenInput />
                <Checkbox.Control />
                <Checkbox.Label flex="1" minW="0" cursor="pointer">
                  <HStack gap="2" minW="0">
                    <ChannelIcon channel={channel} ring={channel.enabled ? 'bg.panel' : 'bg.subtle'} />
                    <Stack gap="0" minW="0" flex="1">
                      <HStack gap="1.5" minW="0">
                        <Text fontSize="sm" fontWeight="500" color={channel.enabled ? textColor : 'fg.muted'} truncate>
                          {channel.name}
                        </Text>
                        {!channel.enabled && (
                          <Text as="span" fontSize="xs" color="fg.subtle" flexShrink="0">
                            （已禁用）
                          </Text>
                        )}
                      </HStack>
                      {channel.subscription?.email && (
                        <Text fontSize="xs" color="fg.subtle" truncate>
                          {channel.subscription.email}
                        </Text>
                      )}
                    </Stack>
                  </HStack>
                </Checkbox.Label>
              </Checkbox.Root>
            </Box>
          );
        })}
      </Box>
    </Stack>
  );
}

/** 订阅渠道配置同步弹窗：支持从单个订阅渠道或聚合渠道入口打开，按项批量同步到同平台渠道。 */
export function ChannelSyncDialog({
  entry,
  catalog,
  onClose,
  onSynced,
}: {
  entry: ChannelSyncEntry;
  catalog: CatalogData;
  onClose: () => void;
  onSynced: (result: { sourceName: string; syncedCount: number }) => void;
}) {
  const contextAggregate =
    entry.kind === 'aggregate'
      ? catalog.channels.find((channel) => channel.id === entry.aggregateId && channel.type === 'aggregate')
      : entry.aggregateId
        ? catalog.channels.find((channel) => channel.id === entry.aggregateId && channel.type === 'aggregate')
        : undefined;

  const aggregateTemplates = useMemo(() => {
    if (entry.kind !== 'aggregate' || !contextAggregate) return [];
    const byId = new Map(catalog.channels.map((channel) => [channel.id, channel]));
    const catalogProviderCounts = new Map<string, number>();
    for (const channel of catalog.channels) {
      const provider = channel.subscription?.provider;
      if (provider) catalogProviderCounts.set(provider, (catalogProviderCounts.get(provider) ?? 0) + 1);
    }
    return contextAggregate.members.flatMap((member) => {
      const channel = byId.get(member.channelId);
      if (!channel?.subscription) return [];
      return (catalogProviderCounts.get(channel.subscription.provider) ?? 0) > 1 ? [channel] : [];
    });
  }, [entry.kind, contextAggregate, catalog.channels]);

  const initialSource = useMemo(() => {
    if (entry.kind === 'subscription') {
      return catalog.channels.find((channel) => channel.id === entry.channelId && Boolean(channel.subscription));
    }
    return contextAggregate ? pickDefaultAggregateTemplate(contextAggregate, catalog) : undefined;
  }, [entry, catalog, contextAggregate]);

  const [sourceId, setSourceId] = useState(initialSource?.id ?? '');
  const source =
    catalog.channels.find((channel) => channel.id === sourceId && Boolean(channel.subscription)) ?? initialSource;

  const grouped = useMemo(
    () =>
      source ? groupSyncTargets(source, catalog, contextAggregate) : { primaryLabel: '', primary: [], secondary: [] },
    [source, catalog, contextAggregate],
  );

  const [selectedFields, setSelectedFields] = useState<SyncField[]>(() => [...defaultSyncFields]);
  const [selectedTargetIds, setSelectedTargetIds] = useState<Set<string>>(
    () => new Set(grouped.primary.map((channel) => channel.id)),
  );
  const [search, setSearch] = useState('');

  const allTargets = useMemo(() => [...grouped.primary, ...grouped.secondary], [grouped]);
  const query = search.trim().toLowerCase();
  const matchesTarget = (channel: CatalogChannel) =>
    !query ||
    channel.name.toLowerCase().includes(query) ||
    (channel.subscription?.email?.toLowerCase().includes(query) ?? false);
  const visiblePrimary = grouped.primary.filter(matchesTarget);
  const visibleSecondary = grouped.secondary.filter(matchesTarget);

  const syncTask = useMutation(
    trpc.admin.catalog.syncSubscriptionChannels.mutationOptions({
      onSuccess: async (result) => {
        await refreshCatalog();
        onSynced({ sourceName: result.sourceName, syncedCount: result.syncedCount });
        onClose();
      },
    }),
  );

  if (!source?.subscription) return null;

  const providerLabel = subscriptionProviderLabels[source.subscription.provider];
  const activeTargetIds = allTargets
    .filter((channel) => selectedTargetIds.has(channel.id))
    .map((channel) => channel.id);

  const toggleField = (field: SyncField, checked: boolean) =>
    setSelectedFields((previous) =>
      checked
        ? previous.includes(field)
          ? previous
          : [...previous, field]
        : previous.filter((item) => item !== field),
    );

  const toggleTarget = (id: string, checked: boolean) =>
    setSelectedTargetIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });

  const toggleGroup = (ids: string[], checked: boolean) =>
    setSelectedTargetIds((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const handleSourceChange = (nextId: string) => {
    setSourceId(nextId);
    const nextSource = catalog.channels.find((channel) => channel.id === nextId && Boolean(channel.subscription));
    if (nextSource) {
      const nextGrouped = groupSyncTargets(nextSource, catalog, contextAggregate);
      setSelectedTargetIds(new Set(nextGrouped.primary.map((channel) => channel.id)));
    }
  };

  return (
    <Dialog.Root
      open
      placement="center"
      size="xl"
      scrollBehavior="inside"
      closeOnEscape={!syncTask.isPending}
      closeOnInteractOutside={!syncTask.isPending}
      onOpenChange={({ open }) => {
        if (!open && !syncTask.isPending) onClose();
      }}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content mx="3" maxW="40rem" maxH="calc(100dvh - 24px)" minW="0" borderRadius="xl" overflow="hidden">
            <Dialog.Header gap="3" px={{ base: '4', sm: '6' }} alignItems="center" borderBottomWidth="1px" flex="none">
              <Dialog.Title flex="1">同步订阅渠道配置</Dialog.Title>
              <Dialog.CloseTrigger asChild position="static">
                <IconButton aria-label="关闭" size="sm" variant="ghost" disabled={syncTask.isPending}>
                  <X size={16} />
                </IconButton>
              </Dialog.CloseTrigger>
            </Dialog.Header>

            <Dialog.Body px={{ base: '4', sm: '6' }} py="5" minH="0" css={{ scrollbarGutter: 'stable' }}>
              <Stack gap="5">
                <Stack gap="2">
                  <Text fontSize="sm" fontWeight="500">
                    模板渠道
                  </Text>
                  {entry.kind === 'aggregate' && aggregateTemplates.length > 1 ? (
                    <NativeSelect.Root disabled={syncTask.isPending}>
                      <NativeSelect.Field
                        aria-label="选择模板渠道"
                        value={source.id}
                        onChange={(event) => handleSourceChange(event.target.value)}
                      >
                        {aggregateTemplates.map((channel) => (
                          <option key={channel.id} value={channel.id}>
                            {channel.name}
                            {channel.subscription?.email ? `（${channel.subscription.email}）` : ''}
                            {channel.subscription
                              ? ` - ${subscriptionProviderLabels[channel.subscription.provider]}`
                              : ''}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                  ) : (
                    <HStack
                      gap="2.5"
                      px="3.5"
                      py="2.5"
                      borderWidth="1px"
                      borderColor="border"
                      borderRadius="xl"
                      bg="bg.subtle"
                    >
                      <ChannelIcon channel={source} ring="bg.subtle" />
                      <Stack gap="0" minW="0" flex="1">
                        <Text fontSize="sm" fontWeight="500" truncate>
                          {source.name}
                        </Text>
                        <HStack gap="2" minW="0" fontSize="xs" color="fg.muted">
                          <Text flexShrink="0">{providerLabel}</Text>
                          {source.subscription.email && (
                            <Text color="fg.subtle" truncate>
                              {source.subscription.email}
                            </Text>
                          )}
                        </HStack>
                      </Stack>
                    </HStack>
                  )}
                </Stack>

                <Stack gap="2">
                  <Stack gap="0.5">
                    <Text fontSize="sm" fontWeight="500">
                      同步内容
                    </Text>
                    <Text fontSize="xs" color="fg.muted">
                      仅覆盖勾选的配置项；渠道名称、订阅凭据与启停状态保持不变。
                    </Text>
                  </Stack>
                  <Box borderWidth="1px" borderColor="border" borderRadius="xl" overflow="hidden">
                    {syncFieldOrder.map((field, index) => (
                      <Box
                        key={field}
                        borderTopWidth={index === 0 ? '0' : '1px'}
                        borderColor="border.muted"
                        _hover={{ bg: 'bg.subtle' }}
                      >
                        <Checkbox.Root
                          w="full"
                          px="3.5"
                          py="2.5"
                          checked={selectedFields.includes(field)}
                          disabled={syncTask.isPending}
                          onCheckedChange={(event) => toggleField(field, event.checked === true)}
                        >
                          <Checkbox.HiddenInput />
                          <Checkbox.Control />
                          <Checkbox.Label flex="1" minW="0" cursor="pointer">
                            <Stack gap="0.5" minW="0">
                              <Text fontSize="sm" fontWeight="500" color={textColor}>
                                {syncFieldLabels[field]}
                              </Text>
                              <Text fontSize="xs" color="fg.muted">
                                {fieldSummary(source, field)}
                              </Text>
                            </Stack>
                          </Checkbox.Label>
                        </Checkbox.Root>
                      </Box>
                    ))}
                  </Box>
                </Stack>

                <Stack gap="3">
                  <HStack justify="space-between" gap="2" flexWrap="wrap">
                    <Text fontSize="sm" fontWeight="500">
                      目标渠道{' '}
                      <Text as="span" fontSize="xs" fontWeight="400" color="fg.muted" fontVariantNumeric="tabular-nums">
                        已选 {activeTargetIds.length} / {allTargets.length}
                      </Text>
                    </Text>
                    {allTargets.length > 0 && (
                      <HStack gap="1">
                        <Button
                          type="button"
                          size="2xs"
                          variant="ghost"
                          color="fg.muted"
                          disabled={syncTask.isPending || activeTargetIds.length === allTargets.length}
                          onClick={() => setSelectedTargetIds(new Set(allTargets.map((channel) => channel.id)))}
                        >
                          全选
                        </Button>
                        <Button
                          type="button"
                          size="2xs"
                          variant="ghost"
                          color="fg.muted"
                          disabled={syncTask.isPending || activeTargetIds.length === 0}
                          onClick={() => setSelectedTargetIds(new Set())}
                        >
                          清空
                        </Button>
                      </HStack>
                    )}
                  </HStack>

                  {allTargets.length > 6 && (
                    <Input
                      size="sm"
                      type="search"
                      aria-label="筛选目标渠道"
                      placeholder="按名称或邮箱筛选目标渠道…"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      borderRadius="lg"
                    />
                  )}

                  {allTargets.length === 0 ? (
                    <Text fontSize="sm" color="fg.muted">
                      没有其他同平台的 {providerLabel} 订阅渠道。
                    </Text>
                  ) : visiblePrimary.length === 0 && visibleSecondary.length === 0 ? (
                    <Text fontSize="sm" color="fg.muted">
                      没有匹配的目标渠道。
                    </Text>
                  ) : (
                    <Stack gap="3.5">
                      <TargetGroup
                        title={grouped.primaryLabel}
                        channels={visiblePrimary}
                        selectedIds={selectedTargetIds}
                        onToggle={toggleTarget}
                        onToggleGroup={toggleGroup}
                        disabled={syncTask.isPending}
                      />
                      <TargetGroup
                        title={grouped.primary.length ? `其他 ${providerLabel} 订阅渠道` : `${providerLabel} 订阅渠道`}
                        channels={visibleSecondary}
                        selectedIds={selectedTargetIds}
                        onToggle={toggleTarget}
                        onToggleGroup={toggleGroup}
                        disabled={syncTask.isPending}
                      />
                    </Stack>
                  )}
                </Stack>
              </Stack>
            </Dialog.Body>

            <Dialog.Footer
              borderTopWidth="1px"
              borderColor="border"
              px={{ base: '4', sm: '6' }}
              flexShrink="0"
              flexWrap="wrap"
            >
              {syncTask.isError && (
                <Box flexBasis="100%">
                  <ErrorText>{formError(syncTask.error)?.message}</ErrorText>
                </Box>
              )}
              <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={syncTask.isPending}>
                取消
              </Button>
              <PrimaryButton
                size="sm"
                loading={syncTask.isPending}
                disabled={syncTask.isPending || selectedFields.length === 0 || activeTargetIds.length === 0}
                onClick={() =>
                  syncTask.mutate({
                    sourceChannelId: source.id,
                    targetChannelIds: activeTargetIds,
                    fields: selectedFields,
                  })
                }
              >
                {activeTargetIds.length > 0 ? `同步到 ${activeTargetIds.length} 个渠道` : '同步配置'}
              </PrimaryButton>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

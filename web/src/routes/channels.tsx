import { Box, Button, Collapsible, Heading, HStack, Input, Link, Stack, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router';

import { ModelIcon } from '../components/brand-icon';
import { ChannelForm } from '../components/channel-form';
import { ChannelUsersDialog } from '../components/channel-grants';
import { ChannelHealthDialog } from '../components/channel-health-dialog';
import { ExpandChevron } from '../components/channel-row-cells';
import type { ChannelHealthMap, ChannelSpendingInfo } from '../components/channel-row-frame';
import { ChannelSyncDialog, type ChannelSyncEntry } from '../components/channel-sync-dialog';
import { ChannelTable } from '../components/channel-table';
import { IconButton } from '../components/icon-button';
import { ErrorText, Loading, PrimaryButton, Title } from '../components/ui';
import { ViewSwitch } from '../components/view-switch';
import {
  type CatalogChannel,
  type ChannelCloneOptions,
  type ChannelDefaultAggregate,
  channelHasIssue,
  channelTableKind,
  matchesChannelQuery,
  organizeChannels,
} from '../lib/channels';
import { formError } from '../lib/format';
import { brandColor, textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';

type Catalog = RouterOutputs['admin']['catalog']['list'];
type StatusFilter = 'all' | 'enabled' | 'issues';

type ChannelFormState =
  | { mode: 'create' }
  | { mode: 'edit'; id: string }
  | { mode: 'clone'; templateId: string; sourceAggregateId?: string; defaultAggregates?: ChannelDefaultAggregate[] };

function ChannelList({
  catalog,
  onEdit,
  onHealth,
  onGrant,
  onClone,
  onSync,
}: {
  catalog: Catalog;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onClone: (templateId: string, options?: ChannelCloneOptions) => void;
  onSync: (entry: ChannelSyncEntry) => void;
}) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [poolOverrides, setPoolOverrides] = useState<Map<string, boolean>>(() => new Map());
  const [ungroupedOpen, setUngroupedOpen] = useState(true);

  const modelNames = useMemo(() => new Map(catalog.models.map((m) => [m.id, m.name])), [catalog.models]);
  const providerCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const channel of catalog.channels) {
      const provider = channel.subscription?.provider;
      if (provider) counts.set(provider, (counts.get(provider) ?? 0) + 1);
    }
    return counts;
  }, [catalog.channels]);
  const spendingQuery = useQuery(trpc.admin.channelSpending.queryOptions());
  const healthQuery = useQuery(trpc.admin.channelHealth.summary.queryOptions(undefined, { refetchInterval: 30_000 }));
  const spending: ChannelSpendingInfo = useMemo(
    () =>
      spendingQuery.data && {
        currency: spendingQuery.data.currency,
        byChannel: new Map(spendingQuery.data.channels.map((row) => [row.channelId, row])),
      },
    [spendingQuery.data],
  );
  const healthByChannel: ChannelHealthMap = useMemo(
    () => new Map((healthQuery.data?.items ?? []).map((item) => [item.channelId, item])),
    [healthQuery.data],
  );
  const { exposed, ungrouped, referencedBy, resolveMembers } = useMemo(
    () => organizeChannels(catalog.channels),
    [catalog.channels],
  );

  const handleClone = (templateId: string, options?: ChannelCloneOptions) => {
    if (options?.sourceAggregateId) {
      onClone(templateId, options);
      return;
    }
    const parents = referencedBy.get(templateId) ?? [];
    const primaryId = options?.defaultAggregates?.[0]?.id;
    const orderedParents = primaryId
      ? [...parents].sort((a, b) => Number(b.id === primaryId) - Number(a.id === primaryId))
      : parents;
    if (orderedParents.length > 0) {
      onClone(templateId, {
        defaultAggregates: orderedParents.map((parent) => {
          const member = parent.members.find((item) => item.channelId === templateId);
          return {
            id: parent.id,
            priority: member?.priority ?? 0,
            weight: member?.weight ?? 1,
          };
        }),
      });
      return;
    }
    onClone(templateId, options);
  };

  const query = search.trim().toLowerCase();
  const issueCount = useMemo(
    () => [...exposed, ...ungrouped].filter((c) => channelHasIssue(c, resolveMembers(c), healthByChannel)).length,
    [exposed, ungrouped, resolveMembers, healthByChannel],
  );
  const effectiveFilter: StatusFilter = statusFilter === 'issues' && issueCount === 0 ? 'all' : statusFilter;

  const filterList = (list: readonly CatalogChannel[]) =>
    list.filter((c) => {
      const members = resolveMembers(c);
      if (effectiveFilter === 'enabled' && !c.enabled) return false;
      if (effectiveFilter === 'issues' && !channelHasIssue(c, members, healthByChannel)) return false;
      return matchesChannelQuery(c, members, query);
    });

  const visibleExposed = filterList(exposed);
  const visibleUngrouped = filterList(ungrouped);

  const defaultExpanded = (c: CatalogChannel) => channelTableKind(c, resolveMembers) === 'subscription';
  const isPoolExpanded = (c: CatalogChannel) => Boolean(query) || (poolOverrides.get(c.id) ?? defaultExpanded(c));
  const pools = visibleExposed.filter((c) => c.type === 'aggregate' && resolveMembers(c).length > 1);
  const allPoolsExpanded = pools.length > 0 && pools.every((c) => poolOverrides.get(c.id) ?? defaultExpanded(c));
  const togglePool = (c: CatalogChannel) =>
    setPoolOverrides((previous) => {
      const next = new Map(previous);
      const current = previous.get(c.id) ?? defaultExpanded(c);
      next.set(c.id, !current);
      return next;
    });
  const toggleAllPools = () =>
    setPoolOverrides((previous) => {
      const next = new Map(previous);
      const target = !allPoolsExpanded;
      for (const pool of pools) next.set(pool.id, target);
      return next;
    });

  const filterItems = [
    { value: 'all' as const, label: '全部' },
    { value: 'enabled' as const, label: '仅启用' },
    ...(issueCount > 0 ? [{ value: 'issues' as const, label: `异常 (${issueCount})` }] : []),
  ];

  const hasVisible = visibleExposed.length > 0 || visibleUngrouped.length > 0;

  return (
    <Stack gap="5">
      <HStack justify="space-between" gap="3" flexWrap="wrap">
        <Input
          size="sm"
          type="search"
          aria-label="搜索渠道"
          placeholder="搜索渠道、上游、邮箱或地址…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          maxW={{ base: 'full', sm: '280px' }}
          borderRadius="lg"
        />
        <HStack gap="2" flexWrap="wrap">
          {pools.length > 0 && !query && (
            <Button type="button" variant="ghost" size="xs" color="fg.muted" onClick={toggleAllPools}>
              {allPoolsExpanded ? '收起全部子渠道' : '展开全部子渠道'}
            </Button>
          )}
          <ViewSwitch label="筛选渠道状态" items={filterItems} value={effectiveFilter} onChange={setStatusFilter} />
        </HStack>
      </HStack>

      {!hasVisible ? (
        <Text py="6" fontSize="sm" color="fg.muted">
          没有匹配的渠道
        </Text>
      ) : (
        <Stack gap="6">
          {visibleExposed.length > 0 && (
            <Stack as="section" gap="2.5" aria-labelledby="channels-exposed">
              <Heading as="h2" id="channels-exposed" fontSize="sm" fontWeight="600" color={textColor}>
                对外渠道{' '}
                <Text as="span" color="fg.muted" fontWeight="400">
                  ({visibleExposed.length})
                </Text>
              </Heading>
              <ChannelTable
                channels={visibleExposed}
                resolveMembers={resolveMembers}
                spending={spending}
                healthByChannel={healthByChannel}
                modelNames={modelNames}
                providerCounts={providerCounts}
                subscriptionCapabilities={catalog.subscriptionCapabilities}
                isPoolExpanded={isPoolExpanded}
                onTogglePool={togglePool}
                onEdit={onEdit}
                onHealth={onHealth}
                onGrant={onGrant}
                onClone={handleClone}
                onSync={onSync}
              />
            </Stack>
          )}

          {visibleUngrouped.length > 0 && (
            <Stack as="section" gap="0" aria-labelledby="channels-ungrouped">
              <HStack gap="1">
                <Button
                  type="button"
                  variant="plain"
                  h="auto"
                  p="0"
                  gap="1"
                  color="fg.muted"
                  aria-expanded={ungroupedOpen || Boolean(query)}
                  onClick={() => setUngroupedOpen((open) => !open)}
                >
                  <ExpandChevron expanded={ungroupedOpen || Boolean(query)} size={15} />
                  <Heading as="h2" id="channels-ungrouped" fontSize="sm" fontWeight="600" color={textColor}>
                    未编组上游{' '}
                    <Text as="span" color="fg.muted" fontWeight="400">
                      ({visibleUngrouped.length})
                    </Text>
                  </Heading>
                </Button>
              </HStack>
              <Collapsible.Root open={ungroupedOpen || Boolean(query)} lazyMount>
                <Collapsible.Content css={{ '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }}>
                  <Box pt="2.5">
                    <ChannelTable
                      channels={visibleUngrouped}
                      resolveMembers={resolveMembers}
                      spending={spending}
                      healthByChannel={healthByChannel}
                      modelNames={modelNames}
                      providerCounts={providerCounts}
                      subscriptionCapabilities={catalog.subscriptionCapabilities}
                      isPoolExpanded={isPoolExpanded}
                      onTogglePool={togglePool}
                      onEdit={onEdit}
                      onHealth={onHealth}
                      onGrant={onGrant}
                      onClone={handleClone}
                      onSync={onSync}
                    />
                  </Box>
                </Collapsible.Content>
              </Collapsible.Root>
            </Stack>
          )}
        </Stack>
      )}
    </Stack>
  );
}

export default function Channels() {
  const data = useQuery(trpc.admin.catalog.list.queryOptions());
  const [formState, setFormState] = useState<ChannelFormState>();
  const [syncEntry, setSyncEntry] = useState<ChannelSyncEntry>();
  const [syncNotice, setSyncNotice] = useState<{ sourceName: string; syncedCount: number }>();
  const [grantChannel, setGrantChannel] = useState<{ id: string; name: string }>();
  const [healthChannel, setHealthChannel] = useState<{ id: string; name: string }>();
  const [saved, setSaved] = useState<RouterOutputs['admin']['catalog']['saveChannel']>();
  const close = () => setFormState(undefined);
  return (
    <Stack gap="6">
      <Title
        action={
          <PrimaryButton
            size="sm"
            onClick={() => {
              setSaved(undefined);
              setSyncNotice(undefined);
              setFormState({ mode: 'create' });
            }}
          >
            添加渠道
          </PrimaryButton>
        }
      >
        渠道
      </Title>
      <ErrorText>{formError(data.error)?.message}</ErrorText>
      {grantChannel && (
        <ChannelUsersDialog
          key={grantChannel.id}
          channelId={grantChannel.id}
          channelName={grantChannel.name}
          onClose={() => setGrantChannel(undefined)}
        />
      )}
      {healthChannel && (
        <ChannelHealthDialog
          key={healthChannel.id}
          channelId={healthChannel.id}
          channelName={healthChannel.name}
          onClose={() => setHealthChannel(undefined)}
        />
      )}
      {syncNotice && (
        <HStack
          justify="space-between"
          gap="3"
          borderWidth="1px"
          borderColor="border"
          borderRadius="lg"
          px="4"
          py="3"
          role="status"
        >
          <Text fontSize="sm">
            已将「{syncNotice.sourceName}」的配置同步到 {syncNotice.syncedCount} 个订阅渠道。
          </Text>
          <IconButton
            aria-label="关闭提示"
            variant="ghost"
            size="xs"
            color="fg.muted"
            onClick={() => setSyncNotice(undefined)}
          >
            <X size={14} aria-hidden="true" />
          </IconButton>
        </HStack>
      )}
      {saved && saved.unpricedModels.length > 0 && (
        <Stack gap="3" borderWidth="1px" borderColor="border" borderRadius="lg" p="4" role="status">
          <Text fontSize="sm">
            渠道已保存，{saved.unpricedModels.length} 个模型尚未定价。请前往模型页面配置规则或从 models.dev 导入定价。
          </Text>
          <HStack columnGap="3.5" rowGap="1.5" flexWrap="wrap">
            {saved.unpricedModels.slice(0, 10).map((model) => (
              <Link
                key={model.id}
                asChild
                fontSize="xs"
                fontWeight="500"
                color={brandColor}
                _hover={{ textDecoration: 'underline' }}
              >
                <RouterLink to={`/console/models/${model.id}/pricing`}>
                  <HStack as="span" gap="1">
                    <ModelIcon model={model.name} size={12} />
                    <Text as="span">{model.name}</Text>
                  </HStack>
                </RouterLink>
              </Link>
            ))}
            <Link asChild fontSize="xs" color="fg.muted" _hover={{ color: brandColor }}>
              <RouterLink to="/console/models">前往模型页面</RouterLink>
            </Link>
          </HStack>
        </Stack>
      )}
      {data.isPending ? (
        <Loading />
      ) : (
        data.data && (
          <Fragment>
            {formState && (
              <ChannelForm
                key={
                  formState.mode === 'edit'
                    ? formState.id
                    : formState.mode === 'clone'
                      ? `clone:${formState.templateId}:${formState.sourceAggregateId ?? ''}:${(formState.defaultAggregates ?? []).map((item) => item.id).join(',')}`
                      : 'new'
                }
                initial={formState.mode === 'edit' ? data.data.channels.find((c) => c.id === formState.id) : undefined}
                template={
                  formState.mode === 'clone' ? data.data.channels.find((c) => c.id === formState.templateId) : undefined
                }
                sourceAggregateId={formState.mode === 'clone' ? formState.sourceAggregateId : undefined}
                defaultAggregates={formState.mode === 'clone' ? formState.defaultAggregates : undefined}
                data={data.data}
                close={close}
                onSaved={setSaved}
              />
            )}
            {syncEntry && (
              <ChannelSyncDialog
                key={
                  syncEntry.kind === 'aggregate'
                    ? `agg:${syncEntry.aggregateId}`
                    : `sub:${syncEntry.channelId}:${syncEntry.aggregateId ?? ''}`
                }
                entry={syncEntry}
                catalog={data.data}
                onClose={() => setSyncEntry(undefined)}
                onSynced={setSyncNotice}
              />
            )}
            {data.data.channels.length ? (
              <ChannelList
                catalog={data.data}
                onEdit={(id) => {
                  setSyncNotice(undefined);
                  setFormState({ mode: 'edit', id });
                }}
                onHealth={(c) => setHealthChannel(c)}
                onGrant={(c) => setGrantChannel({ id: c.id, name: c.name })}
                onClone={(templateId, options) => {
                  setSaved(undefined);
                  setSyncNotice(undefined);
                  setFormState({
                    mode: 'clone',
                    templateId,
                    sourceAggregateId: options?.sourceAggregateId,
                    defaultAggregates: options?.defaultAggregates,
                  });
                }}
                onSync={(entry) => {
                  setSyncNotice(undefined);
                  setSyncEntry(entry);
                }}
              />
            ) : (
              <Text fontSize="sm" color="fg.muted">
                暂无渠道
              </Text>
            )}
          </Fragment>
        )
      )}
    </Stack>
  );
}

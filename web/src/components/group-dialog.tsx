import {
  Badge,
  Box,
  Button,
  Collapsible,
  Dialog,
  Flex,
  Grid,
  HStack,
  Input,
  Portal,
  Stack,
  Tabs,
  Text,
} from '@chakra-ui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, X } from 'lucide-react';
import { useMemo, useState } from 'react';

import { aggregateStatus, type CatalogChannel, organizeChannels, type ResolvedMember } from '../lib/channels';
import { formError, localDate } from '../lib/format';
import { brandColor, textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { GroupChannelRow, groupChannelColumns } from './group-access';
import { GroupMembersPanel } from './group-members';
import { IconButton } from './icon-button';
import { ErrorText, Loading } from './ui';
import { UserDialog } from './user-dialog';
import { ViewSwitch } from './view-switch';

type GroupTab = 'members' | 'grants' | 'blocks';
type ChannelFilter = 'all' | 'active' | 'inactive';

const channelSections = {
  grant: {
    hint: '授予和撤销只作用于当前成员。新成员加入时，可选择同步现有成员共有的渠道。',
    column: '已授权',
    activeLabel: '已授权',
    inactiveLabel: '未授权',
    empty: '暂无非公开渠道',
    emptyMembers: '当前用户组暂无成员，请先在「成员」中添加成员后再批量授权。',
  },
  block: {
    hint: '屏蔽和解除只作用于当前成员。被屏蔽的成员看不到也无法调用该渠道。',
    column: '已屏蔽',
    activeLabel: '已屏蔽',
    inactiveLabel: '未屏蔽',
    empty: '暂无公开渠道',
    emptyMembers: '当前用户组暂无成员，请先在「成员」中添加成员后再批量屏蔽。',
  },
} as const;

type ChannelItem = { id: string; name: string; enabled: boolean; count: number };
type ChannelCounts = { memberCount: number; items: ChannelItem[] };
type CatalogContext = {
  byId: Map<string, CatalogChannel>;
  referencedBy: Map<string, CatalogChannel[]>;
  resolveMembers: (channel: CatalogChannel) => ResolvedMember[];
};

function ChannelTable({
  kind,
  groupId,
  groupName,
  memberCount,
  items,
  catalog,
}: {
  kind: 'grant' | 'block';
  groupId: string;
  groupName: string;
  memberCount: number;
  items: ChannelItem[];
  catalog?: CatalogContext;
}) {
  const text = channelSections[kind];
  return (
    <Box borderWidth="1px" borderColor="gray.200" borderRadius="xl" bg="white" overflow="hidden">
      <Grid
        display={{ base: 'none', sm: 'grid' }}
        templateColumns={groupChannelColumns}
        columnGap="3"
        px="3.5"
        py="2"
        bg="gray.50"
        borderBottomWidth="1px"
        borderColor="gray.200"
        fontSize="xs"
        fontWeight="500"
        color="gray.500"
        aria-hidden="true"
      >
        <Text>渠道</Text>
        <Text textAlign="end">{text.column}</Text>
        <Box />
      </Grid>
      <Box>
        {items.map((channel) => {
          const catalogChannel = catalog?.byId.get(channel.id);
          const status =
            catalogChannel?.type === 'aggregate' && catalog
              ? aggregateStatus(catalogChannel, catalog.resolveMembers(catalogChannel))
              : undefined;
          const parentNames = catalog?.referencedBy.get(channel.id)?.map((parent) => parent.name);
          return (
            <GroupChannelRow
              key={channel.id}
              kind={kind}
              groupId={groupId}
              groupName={groupName}
              channel={channel}
              catalogChannel={catalogChannel}
              channelStatus={status}
              parentNames={parentNames}
              members={memberCount}
            />
          );
        })}
      </Box>
    </Box>
  );
}

function GroupChannelsTab({
  kind,
  groupId,
  groupName,
  query,
  data,
  catalog,
}: {
  kind: 'grant' | 'block';
  groupId: string;
  groupName: string;
  query: { error: unknown; isPending: boolean };
  data: ChannelCounts | undefined;
  catalog?: CatalogContext;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ChannelFilter>('all');
  const [subChannelsOpen, setSubChannelsOpen] = useState(false);
  const text = channelSections[kind];

  const items = data?.items ?? [];
  const activeCount = items.filter((c) => c.count > 0).length;
  const inactiveCount = items.length - activeCount;
  const needle = search.trim().toLowerCase();

  const filtered = useMemo(
    () =>
      items.filter((channel) => {
        if (filter === 'active' && channel.count === 0) return false;
        if (filter === 'inactive' && channel.count > 0) return false;
        if (!needle) return true;
        if (channel.name.toLowerCase().includes(needle)) return true;
        const parents = catalog?.referencedBy.get(channel.id);
        return Boolean(parents?.some((parent) => parent.name.toLowerCase().includes(needle)));
      }),
    [items, filter, needle, catalog],
  );

  // 非公开渠道中，已被聚合渠道引用且尚未直接授权的底层子渠道折叠放置，避免淹没对外入口。
  const { primary, subChannels } = useMemo(() => {
    if (kind !== 'grant' || !catalog) return { primary: filtered, subChannels: [] as ChannelItem[] };
    const main: ChannelItem[] = [];
    const nested: ChannelItem[] = [];
    for (const channel of filtered) {
      if (channel.count === 0 && catalog.referencedBy.has(channel.id)) nested.push(channel);
      else main.push(channel);
    }
    return { primary: main, subChannels: nested };
  }, [kind, filtered, catalog]);

  const filterItems = [
    { value: 'all' as const, label: `全部 (${items.length})` },
    { value: 'active' as const, label: `${text.activeLabel} (${activeCount})` },
    { value: 'inactive' as const, label: `${text.inactiveLabel} (${inactiveCount})` },
  ];

  const showSubExpanded = subChannelsOpen || Boolean(needle) || primary.length === 0;

  return (
    <Stack gap="4">
      <Text fontSize="sm" color="gray.500">
        {text.hint}
      </Text>
      <ErrorText>{formError(query.error)?.message}</ErrorText>
      {query.isPending ? (
        <Loading />
      ) : (
        data &&
        (items.length === 0 ? (
          <Text py="6" color="gray.500" fontSize="sm">
            {text.empty}
          </Text>
        ) : (
          <>
            {data.memberCount === 0 && (
              <Box px="3.5" py="2.5" bg="gray.50" borderWidth="1px" borderColor="gray.200" borderRadius="lg">
                <Text fontSize="xs" color="gray.600">
                  {text.emptyMembers}
                </Text>
              </Box>
            )}

            <Flex justify="space-between" align="center" gap="3" flexWrap="wrap">
              <ViewSwitch label="筛选渠道授权状态" items={filterItems} value={filter} onChange={setFilter} />
              {items.length > 5 && (
                <Input
                  size="sm"
                  type="search"
                  aria-label="筛选渠道"
                  placeholder="筛选渠道…"
                  value={search}
                  maxW={{ base: 'full', sm: '200px' }}
                  borderRadius="lg"
                  focusRingColor={brandColor}
                  onChange={(event) => setSearch(event.target.value)}
                />
              )}
            </Flex>

            {filtered.length === 0 ? (
              <Text py="6" color="gray.500" fontSize="sm">
                没有匹配的渠道
              </Text>
            ) : (
              <Stack gap="4">
                {primary.length > 0 && (
                  <ChannelTable
                    kind={kind}
                    groupId={groupId}
                    groupName={groupName}
                    memberCount={data.memberCount}
                    items={primary}
                    catalog={catalog}
                  />
                )}

                {subChannels.length > 0 && (
                  <Stack gap="0">
                    <HStack gap="1">
                      <Button
                        type="button"
                        variant="plain"
                        h="auto"
                        p="0"
                        gap="1"
                        color="gray.500"
                        aria-expanded={showSubExpanded}
                        onClick={() => setSubChannelsOpen((open) => !open)}
                      >
                        <Box
                          as="span"
                          display="inline-flex"
                          transition="transform 0.18s ease"
                          transform={showSubExpanded ? 'rotate(90deg)' : 'rotate(0deg)'}
                          css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                        >
                          <ChevronRight size={14} aria-hidden="true" />
                        </Box>
                        <Text as="span" fontSize="xs" fontWeight="500" color={textColor}>
                          聚合子渠道{' '}
                          <Text as="span" color="gray.500" fontWeight="400" fontVariantNumeric="tabular-nums">
                            ({subChannels.length})
                          </Text>
                        </Text>
                      </Button>
                    </HStack>
                    <Collapsible.Root open={showSubExpanded} lazyMount>
                      <Collapsible.Content css={{ '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }}>
                        <Box pt="2.5">
                          <ChannelTable
                            kind={kind}
                            groupId={groupId}
                            groupName={groupName}
                            memberCount={data.memberCount}
                            items={subChannels}
                            catalog={catalog}
                          />
                        </Box>
                      </Collapsible.Content>
                    </Collapsible.Root>
                  </Stack>
                )}
              </Stack>
            )}
          </>
        ))
      )}
    </Stack>
  );
}

/** 管理单个用户组：成员、非公开渠道授权和公开渠道屏蔽。重命名和删除在用户组列表中操作。 */
export function GroupDialog({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const [tab, setTab] = useState<GroupTab>('members');
  const [viewingUser, setViewingUser] = useState<string>();
  const group = useQuery(trpc.admin.groups.get.queryOptions({ groupId }));
  const grants = useQuery(trpc.admin.groups.channels.queryOptions({ groupId }));
  const blocks = useQuery(trpc.admin.groups.channelBlocks.queryOptions({ groupId }));
  const catalogQuery = useQuery(trpc.admin.catalog.list.queryOptions());

  const catalog = useMemo<CatalogContext | undefined>(() => {
    if (!catalogQuery.data) return undefined;
    const { byId, referencedBy, resolveMembers } = organizeChannels(catalogQuery.data.channels);
    return { byId, referencedBy, resolveMembers };
  }, [catalogQuery.data]);

  const grantedData = useMemo(
    () =>
      grants.data && {
        memberCount: grants.data.memberCount,
        items: grants.data.items.map((channel) => ({ ...channel, count: channel.granted })),
      },
    [grants.data],
  );
  const blockedData = useMemo(
    () =>
      blocks.data && {
        memberCount: blocks.data.memberCount,
        items: blocks.data.items.map((channel) => ({ ...channel, count: channel.blocked })),
      },
    [blocks.data],
  );

  const grantedCount = grants.data?.items.filter((channel) => channel.granted > 0).length;
  const blockedCount = blocks.data?.items.filter((channel) => channel.blocked > 0).length;

  const tabs: { value: GroupTab; label: string; count?: number }[] = [
    { value: 'members', label: '成员', count: group.data?.memberCount },
    { value: 'grants', label: '渠道授权', count: grantedCount },
    { value: 'blocks', label: '渠道屏蔽', count: blockedCount },
  ];

  return (
    <Dialog.Root
      open
      placement="center"
      size="xl"
      scrollBehavior="inside"
      onOpenChange={({ open }) => {
        if (!open) onClose();
      }}
      onFocusOutside={(event) => {
        // Chakra 延后一帧处理失焦事件，此时焦点可能已经回到弹窗。
        const dialog = event.currentTarget;
        if (dialog instanceof HTMLElement && dialog.contains(dialog.ownerDocument.activeElement)) {
          event.preventDefault();
        }
      }}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content
            mx="3"
            maxW="44rem"
            h="40rem"
            maxH="calc(100dvh - 24px)"
            minW="0"
            borderRadius="xl"
            overflow="hidden"
          >
            <Dialog.Header gap="3" px={{ base: '4', sm: '6' }} alignItems="center" flex="none">
              <HStack gap="2.5" flex="1" minW="0" flexWrap="wrap" align="center">
                <Dialog.Title overflowWrap="anywhere">{group.data?.name ?? '用户组'}</Dialog.Title>
                {group.data && (
                  <HStack gap="2" flexShrink="0">
                    <Badge colorPalette="gray" fontVariantNumeric="tabular-nums">
                      {group.data.memberCount} 人
                    </Badge>
                    <Text fontSize="xs" color="gray.500" fontVariantNumeric="tabular-nums">
                      创建于 {localDate(group.data.createdAt)}
                    </Text>
                  </HStack>
                )}
              </HStack>
              <Dialog.CloseTrigger asChild position="static">
                <IconButton aria-label="关闭" size="sm" variant="ghost">
                  <X size={16} aria-hidden="true" />
                </IconButton>
              </Dialog.CloseTrigger>
            </Dialog.Header>

            {group.isPending || !group.data ? (
              <Dialog.Body px={{ base: '4', sm: '6' }} py="5" minH="0" css={{ scrollbarGutter: 'stable' }}>
                <Stack gap="4">
                  <ErrorText>{formError(group.error)?.message}</ErrorText>
                  {group.isPending && <Loading />}
                </Stack>
              </Dialog.Body>
            ) : (
              <Tabs.Root
                value={tab}
                onValueChange={({ value }) => setTab(value as GroupTab)}
                _horizontal={{ display: 'flex' }}
                flex="1"
                flexDirection="column"
                minH="0"
                size="sm"
              >
                <Tabs.List
                  px={{ base: '4', sm: '6' }}
                  gap={{ base: '4', sm: '6' }}
                  flexShrink="0"
                  overflowX="auto"
                  flexWrap="nowrap"
                  aria-label="用户组管理分区"
                >
                  {tabs.map(({ value, label, count }) => (
                    <Tabs.Trigger
                      key={value}
                      value={value}
                      px="0"
                      fontSize={{ base: 'xs', sm: 'sm' }}
                      whiteSpace="nowrap"
                      flexShrink="0"
                      _selected={{ color: 'gray.900', '--indicator-color': brandColor }}
                    >
                      {label}
                      {count !== undefined && count > 0 && (
                        <Text as="span" fontSize="xs" color="gray.500" fontVariantNumeric="tabular-nums">
                          {count}
                        </Text>
                      )}
                    </Tabs.Trigger>
                  ))}
                </Tabs.List>
                <Dialog.Body px={{ base: '4', sm: '6' }} py="0" minH="0" css={{ scrollbarGutter: 'stable' }}>
                  <Tabs.Content value="members" py="5">
                    <GroupMembersPanel
                      groupId={groupId}
                      memberCount={group.data.memberCount}
                      onViewUser={setViewingUser}
                    />
                  </Tabs.Content>
                  <Tabs.Content value="grants" py="5">
                    <GroupChannelsTab
                      kind="grant"
                      groupId={groupId}
                      groupName={group.data.name}
                      query={grants}
                      data={grantedData}
                      catalog={catalog}
                    />
                  </Tabs.Content>
                  <Tabs.Content value="blocks" py="5">
                    <GroupChannelsTab
                      kind="block"
                      groupId={groupId}
                      groupName={group.data.name}
                      query={blocks}
                      data={blockedData}
                      catalog={catalog}
                    />
                  </Tabs.Content>
                </Dialog.Body>
              </Tabs.Root>
            )}
            {viewingUser && (
              <UserDialog key={viewingUser} userId={viewingUser} onClose={() => setViewingUser(undefined)} />
            )}
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

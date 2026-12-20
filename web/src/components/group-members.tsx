import { Badge, Box, Button, Checkbox, Flex, Grid, HStack, Input, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Ban, Settings2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { refreshGrants } from '../lib/cache';
import { formError } from '../lib/format';
import { brandColor, textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { StatusDot } from './channel-icon';
import { IconButton, Tooltip } from './icon-button';
import { ErrorText, Loading, PageControls, PrimaryButton } from './ui';
import { ViewSwitch } from './view-switch';

function SyncCheckbox({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <Stack gap="2">
      <Checkbox.Root
        size="sm"
        colorPalette="purple"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(event) => onChange(event.checked === true)}
      >
        <Checkbox.HiddenInput />
        <Checkbox.Control />
        <Checkbox.Label>同步共有渠道</Checkbox.Label>
      </Checkbox.Root>
      {children}
    </Stack>
  );
}

type MemberScope = 'members' | 'all';

/** 用户组详情中的成员管理面板；支持筛选查看成员、勾选增减，以及为新成员同步共有渠道。 */
export function GroupMembersPanel({
  groupId,
  memberCount,
  onViewUser,
}: {
  groupId: string;
  memberCount: number;
  onViewUser: (userId: string) => void;
}) {
  const [scope, setScope] = useState<MemberScope>(memberCount > 0 ? 'members' : 'all');
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [draftSearch, setDraftSearch] = useState('');
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [sync, setSync] = useState(true);
  const data = useQuery(
    trpc.admin.groups.members.queryOptions({ groupId, page, search, membersOnly: scope === 'members' }),
  );
  const shared = useQuery(trpc.admin.groups.sharedChannels.queryOptions({ groupId }));
  const task = useMutation(
    trpc.admin.groups.setMembers.mutationOptions({
      onSuccess: async () => {
        setDraft({});
        await refreshGrants();
      },
    }),
  );
  const changes = Object.entries(draft).map(([userId, member]) => ({ userId, member }));
  const adding = changes.some((change) => change.member);
  const scopeItems = [
    { value: 'members' as const, label: `当前成员 (${memberCount})` },
    { value: 'all' as const, label: '全部用户' },
  ];

  return (
    <Stack gap="4">
      <Flex justify="space-between" align="center" gap="3" flexWrap="wrap">
        <ViewSwitch
          label="筛选成员范围"
          items={scopeItems}
          value={scope}
          disabled={task.isPending}
          onChange={(next) => {
            setScope(next);
            setPage(0);
          }}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (task.isPending) return;
            setPage(0);
            setSearch(draftSearch.trim());
          }}
        >
          <HStack gap="2">
            <Input
              size="sm"
              type="search"
              aria-label="搜索用户名"
              placeholder="搜索用户名…"
              value={draftSearch}
              maxLength={64}
              w={{ base: '160px', sm: '200px' }}
              borderRadius="lg"
              focusRingColor={brandColor}
              disabled={task.isPending}
              onChange={(event) => {
                const next = event.target.value;
                setDraftSearch(next);
                if (!next.trim() && search) {
                  setPage(0);
                  setSearch('');
                }
              }}
            />
            <Button type="submit" size="sm" variant="outline" disabled={task.isPending} flexShrink="0">
              搜索
            </Button>
          </HStack>
        </form>
      </Flex>

      <ErrorText>{formError(data.error ?? shared.error ?? task.error)?.message}</ErrorText>

      {data.isPending ? (
        <Loading />
      ) : (
        data.data &&
        (data.data.items.length ? (
          <>
            <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
              <HStack
                justify="space-between"
                px="3.5"
                py="2"
                bg="bg.subtle"
                borderBottomWidth="1px"
                borderColor="border"
                fontSize="xs"
                fontWeight="500"
                color="fg.muted"
                aria-hidden="true"
              >
                <Text>用户</Text>
                <Text>详情</Text>
              </HStack>
              <Box>
                {data.data.items.map((user) => {
                  const active = user.status === 'active';
                  const pending = draft[user.id];
                  const checked = pending ?? user.member;
                  return (
                    <HStack
                      key={user.id}
                      justify="space-between"
                      gap="3"
                      px="3.5"
                      py="2"
                      bg={active ? 'bg.panel' : 'bg.subtle'}
                      borderTopWidth="1px"
                      borderColor="border.muted"
                      _first={{ borderTopWidth: '0' }}
                      transition="background-color 0.15s ease"
                      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                      _hover={{ bg: 'bg.subtle' }}
                    >
                      <Checkbox.Root
                        size="sm"
                        colorPalette="purple"
                        checked={checked}
                        disabled={task.isPending}
                        display="flex"
                        flex="1"
                        minW="0"
                        py="0.5"
                        cursor={task.isPending ? 'not-allowed' : 'pointer'}
                        onCheckedChange={(event) => {
                          task.reset();
                          setDraft((previous) => {
                            const next = { ...previous };
                            const member = event.checked === true;
                            if (member === user.member) delete next[user.id];
                            else next[user.id] = member;
                            return next;
                          });
                        }}
                      >
                        <Checkbox.HiddenInput />
                        <Checkbox.Control />
                        <Checkbox.Label flex="1" minW="0">
                          <HStack as="span" gap="2" minW="0" flexWrap="wrap">
                            <StatusDot
                              color={active ? 'green.500' : 'fg.subtle'}
                              ring={active ? 'bg.panel' : 'bg.subtle'}
                            />
                            <Text
                              as="span"
                              fontSize="sm"
                              fontWeight={checked ? '500' : '400'}
                              color={active ? textColor : 'fg.muted'}
                              truncate
                              title={user.username}
                            >
                              {user.username}
                            </Text>
                            {!active && (
                              <Text as="span" fontSize="xs" color="fg.subtle">
                                已禁用
                              </Text>
                            )}
                            {pending === true && (
                              <Badge size="xs" colorPalette="purple">
                                将加入
                              </Badge>
                            )}
                            {pending === false && (
                              <Badge size="xs" colorPalette="red">
                                将移出
                              </Badge>
                            )}
                          </HStack>
                        </Checkbox.Label>
                      </Checkbox.Root>
                      <Tooltip content="查看用户详情">
                        <IconButton
                          size="xs"
                          variant="ghost"
                          color="fg.muted"
                          aria-label={`查看用户「${user.username}」`}
                          onClick={() => onViewUser(user.id)}
                        >
                          <Settings2 size={14} aria-hidden="true" />
                        </IconButton>
                      </Tooltip>
                    </HStack>
                  );
                })}
              </Box>
            </Box>
            {(page > 0 || data.data.hasMore) && (
              <PageControls page={page} hasMore={data.data.hasMore} pending={task.isPending} onPage={setPage} />
            )}
          </>
        ) : scope === 'members' && !search ? (
          <HStack
            justify="space-between"
            gap="3"
            flexWrap="wrap"
            px="4"
            py="5"
            borderWidth="1px"
            borderColor="border"
            borderRadius="xl"
            bg="bg.subtle"
          >
            <Text color="fg.muted" fontSize="sm">
              暂无成员
            </Text>
            <Button
              size="xs"
              variant="outline"
              bg="bg.panel"
              onClick={() => {
                setScope('all');
                setPage(0);
              }}
            >
              添加成员
            </Button>
          </HStack>
        ) : (
          <Text py="6" color="fg.muted" fontSize="sm">
            没有匹配的用户
          </Text>
        ))
      )}

      {adding && (
        <Box p="3" bg="bg.subtle" borderWidth="1px" borderColor="border" borderRadius="lg">
          <SyncCheckbox checked={sync} disabled={task.isPending} onChange={setSync}>
            {sync && shared.data && (
              <HStack columnGap="3" rowGap="1" flexWrap="wrap">
                {shared.data.map((channel) =>
                  channel.blocked ? (
                    <HStack key={`${channel.blocked}-${channel.id}`} as="span" gap="1" fontSize="xs" color="fg.error">
                      <Ban size={12} aria-hidden="true" />
                      <Text as="span">屏蔽 {channel.name}</Text>
                    </HStack>
                  ) : (
                    <Text key={`${channel.blocked}-${channel.id}`} fontSize="xs" color="fg.muted">
                      {channel.name}
                    </Text>
                  ),
                )}
                {!shared.data.length && (
                  <Text fontSize="xs" color="fg.muted">
                    现有成员没有共有的渠道授权或屏蔽
                  </Text>
                )}
              </HStack>
            )}
          </SyncCheckbox>
        </Box>
      )}

      {(changes.length > 0 || task.isSuccess) && (
        <HStack gap="3" flexWrap="wrap" pt="1">
          <PrimaryButton
            size="sm"
            loading={task.isPending}
            disabled={!changes.length || !data.data || data.isError}
            onClick={() => task.mutate({ groupId, changes, sync: adding && sync })}
          >
            保存成员
          </PrimaryButton>
          {changes.length > 0 && (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={task.isPending}
                onClick={() => {
                  task.reset();
                  setDraft({});
                }}
              >
                还原
              </Button>
              <Text fontSize="xs" color="fg.muted" role="status" fontVariantNumeric="tabular-nums">
                已修改 {changes.length} 个用户
              </Text>
            </>
          )}
          {task.isSuccess && !changes.length && (
            <Text role="status" fontSize="sm" color="fg.muted">
              {task.data.syncedChannels ? `已保存，同步了 ${task.data.syncedChannels} 个渠道` : '成员已保存'}
            </Text>
          )}
        </HStack>
      )}
    </Stack>
  );
}

function sameIds(a: string[], b: string[]) {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((id) => set.has(id));
}

/** 用户详情中的所属用户组。 */
export function UserGroups({ userId }: { userId: string }) {
  const groups = useQuery(trpc.admin.groups.list.queryOptions());
  const current = useQuery(trpc.admin.groups.userGroups.queryOptions({ userId }));
  const [draft, setDraft] = useState<string[]>();
  const [search, setSearch] = useState('');
  const [sync, setSync] = useState(true);
  const task = useMutation(
    trpc.admin.groups.setUserGroups.mutationOptions({
      onSuccess: async () => {
        await refreshGrants();
        setDraft(undefined);
      },
    }),
  );
  const currentIds = current.data?.map((group) => group.id) ?? [];
  const selected = draft ?? currentIds;
  const hasChanges = draft !== undefined && current.data !== undefined && !sameIds(draft, currentIds);
  const joining = selected.some((id) => !current.data?.some((group) => group.id === id));
  const query = search.trim().toLowerCase();
  const visible = groups.data
    ? query
      ? groups.data.filter((group) => group.name.toLowerCase().includes(query))
      : groups.data
    : [];

  return (
    <Stack gap="4">
      <ErrorText>{formError(groups.error ?? current.error ?? task.error)?.message}</ErrorText>
      {groups.isPending || current.isPending ? (
        <Loading />
      ) : (
        groups.data &&
        current.data && (
          <>
            <Flex justify="space-between" align="center" gap="3" flexWrap="wrap">
              <Text fontSize="sm" color="fg.muted">
                勾选该用户所属的用户组。
              </Text>
              {groups.data.length > 0 && (
                <Text fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
                  已加入 {selected.length} / {groups.data.length}
                </Text>
              )}
            </Flex>
            {groups.data.length > 6 && (
              <Input
                size="sm"
                type="search"
                aria-label="筛选用户组"
                placeholder="筛选用户组…"
                value={search}
                maxW="240px"
                borderRadius="lg"
                focusRingColor={brandColor}
                onChange={(event) => setSearch(event.target.value)}
              />
            )}
            {groups.data.length === 0 ? (
              <Text color="fg.muted" fontSize="sm">
                暂无用户组
              </Text>
            ) : visible.length === 0 ? (
              <Text color="fg.muted" fontSize="sm">
                没有匹配的用户组
              </Text>
            ) : (
              <Grid templateColumns={{ base: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }} gap="2">
                {visible.map((group) => {
                  const checked = selected.includes(group.id);
                  return (
                    <Checkbox.Root
                      key={group.id}
                      size="sm"
                      colorPalette="purple"
                      checked={checked}
                      disabled={task.isPending}
                      display="flex"
                      w="full"
                      minW="0"
                      px="3"
                      py="2"
                      borderWidth="1px"
                      borderRadius="lg"
                      cursor={task.isPending ? 'not-allowed' : 'pointer'}
                      bg={checked ? 'bg.subtle' : 'bg.panel'}
                      borderColor={checked ? 'border.emphasized' : 'border'}
                      transition="background-color 0.15s ease, border-color 0.15s ease"
                      _hover={task.isPending ? undefined : { bg: 'bg.subtle', borderColor: 'border.emphasized' }}
                      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                      onCheckedChange={(event) => {
                        task.reset();
                        const next = event.checked ? [...selected, group.id] : selected.filter((id) => id !== group.id);
                        setDraft(sameIds(next, currentIds) ? undefined : next);
                      }}
                    >
                      <Checkbox.HiddenInput />
                      <Checkbox.Control />
                      <Checkbox.Label flex="1" minW="0">
                        <HStack as="span" gap="2" justify="space-between" minW="0" w="full">
                          <Text
                            as="span"
                            fontSize="sm"
                            fontWeight={checked ? '500' : '400'}
                            color={textColor}
                            truncate
                            title={group.name}
                          >
                            {group.name}
                          </Text>
                          <Text
                            as="span"
                            fontSize="xs"
                            color="fg.subtle"
                            fontVariantNumeric="tabular-nums"
                            flexShrink="0"
                          >
                            {group.memberCount} 人
                          </Text>
                        </HStack>
                      </Checkbox.Label>
                    </Checkbox.Root>
                  );
                })}
              </Grid>
            )}
            {hasChanges && joining && (
              <Box p="3" bg="bg.subtle" borderWidth="1px" borderColor="border" borderRadius="lg">
                <SyncCheckbox checked={sync} disabled={task.isPending} onChange={setSync}>
                  <Text fontSize="xs" color="fg.muted">
                    同步新加入的组中现有成员共有的渠道授权和屏蔽
                  </Text>
                </SyncCheckbox>
              </Box>
            )}
            {groups.data.length > 0 && (
              <HStack gap="3" flexWrap="wrap" pt="1">
                <PrimaryButton
                  size="sm"
                  loading={task.isPending}
                  disabled={!hasChanges}
                  onClick={() => task.mutate({ userId, groupIds: selected, sync: joining && sync })}
                >
                  保存用户组
                </PrimaryButton>
                {hasChanges && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={task.isPending}
                    onClick={() => {
                      task.reset();
                      setDraft(undefined);
                    }}
                  >
                    还原
                  </Button>
                )}
                {task.isSuccess && !hasChanges && (
                  <Text role="status" fontSize="sm" color="fg.muted">
                    {task.data.syncedChannels ? `已保存，同步了 ${task.data.syncedChannels} 个渠道` : '用户组已保存'}
                  </Text>
                )}
              </HStack>
            )}
          </>
        )
      )}
    </Stack>
  );
}

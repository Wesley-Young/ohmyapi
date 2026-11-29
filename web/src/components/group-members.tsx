import { Badge, Box, Button, Checkbox, Flex, Grid, HStack, Input, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';

import { refreshGrants } from '../lib/cache';
import { formError } from '../lib/format';
import { brandColor, textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { ErrorText, FormDialog, FormInput, Loading, PageControls, PrimaryButton } from './ui';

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

/** 维护组成员；可为新成员同步组内原有成员共有的渠道授权和屏蔽。 */
export function GroupMembersDialog({
  groupId,
  groupName,
  onClose,
}: {
  groupId: string;
  groupName: string;
  onClose: () => void;
}) {
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [draftSearch, setDraftSearch] = useState('');
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [sync, setSync] = useState(true);
  const data = useQuery(trpc.admin.groups.members.queryOptions({ groupId, page, search }));
  const shared = useQuery(trpc.admin.groups.sharedChannels.queryOptions({ groupId }));
  const task = useMutation(
    trpc.admin.groups.setMembers.mutationOptions({
      onSuccess: async () => {
        await refreshGrants();
        onClose();
      },
    }),
  );
  const changes = Object.entries(draft).map(([userId, member]) => ({ userId, member }));
  const adding = changes.some((change) => change.member);
  return (
    <FormDialog open title={`「${groupName}」成员`} onClose={onClose} busy={task.isPending}>
      <Stack gap="5">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (task.isPending) return;
            setPage(0);
            setSearch(draftSearch.trim());
          }}
        >
          <HStack align="end">
            <FormInput
              label="搜索用户名"
              value={draftSearch}
              maxLength={64}
              disabled={task.isPending}
              onChange={(event) => setDraftSearch(event.target.value)}
            />
            <Button type="submit" variant="outline" disabled={task.isPending} flexShrink="0">
              搜索
            </Button>
          </HStack>
        </form>
        <ErrorText>{formError(data.error ?? shared.error ?? task.error)?.message}</ErrorText>
        {data.isPending ? (
          <Loading />
        ) : (
          data.data && (
            <>
              <Stack gap="3" as="fieldset">
                <Text as="legend" fontSize="sm" fontWeight="500" mb="3">
                  成员
                </Text>
                {data.data.items.map((user) => (
                  <Checkbox.Root
                    key={user.id}
                    checked={draft[user.id] ?? user.member}
                    disabled={task.isPending}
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
                    <Checkbox.Label>
                      <HStack as="span" gap="2" flexWrap="wrap">
                        <Text as="span" overflowWrap="anywhere">
                          {user.username}
                        </Text>
                        {user.status === 'disabled' && <Badge colorPalette="gray">已禁用</Badge>}
                      </HStack>
                    </Checkbox.Label>
                  </Checkbox.Root>
                ))}
                {!data.data.items.length && (
                  <Text color="gray.500" fontSize="sm">
                    没有匹配的用户
                  </Text>
                )}
              </Stack>
              <PageControls page={page} hasMore={data.data.hasMore} pending={task.isPending} onPage={setPage} />
            </>
          )
        )}
        {adding && (
          <SyncCheckbox checked={sync} disabled={task.isPending} onChange={setSync}>
            {sync && shared.data && (
              <HStack gap="2" flexWrap="wrap">
                {shared.data.map((channel) => (
                  <Badge key={`${channel.blocked}-${channel.id}`} colorPalette={channel.blocked ? 'red' : 'gray'}>
                    {channel.blocked ? `屏蔽 ${channel.name}` : channel.name}
                  </Badge>
                ))}
                {!shared.data.length && (
                  <Text fontSize="sm" color="gray.500">
                    现有成员没有共有的渠道授权或屏蔽
                  </Text>
                )}
              </HStack>
            )}
          </SyncCheckbox>
        )}
        <HStack gap="3" flexWrap="wrap">
          <PrimaryButton
            loading={task.isPending}
            disabled={!changes.length || !data.data || data.isError}
            onClick={() => task.mutate({ groupId, changes, sync: adding && sync })}
          >
            保存成员
          </PrimaryButton>
          <Button variant="ghost" disabled={task.isPending} onClick={onClose}>
            取消
          </Button>
          {changes.length > 0 && (
            <Text fontSize="sm" color="gray.500" role="status">
              已修改 {changes.length} 个用户
            </Text>
          )}
        </HStack>
      </Stack>
    </FormDialog>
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
              <Text fontSize="sm" color="gray.500">
                勾选该用户所属的用户组。
              </Text>
              {groups.data.length > 0 && (
                <Text fontSize="xs" color="gray.500" fontVariantNumeric="tabular-nums">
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
              <Text color="gray.500" fontSize="sm">
                暂无用户组
              </Text>
            ) : visible.length === 0 ? (
              <Text color="gray.500" fontSize="sm">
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
                      bg={checked ? 'gray.50' : 'white'}
                      borderColor={checked ? 'gray.400' : 'gray.200'}
                      transition="background-color 0.15s ease, border-color 0.15s ease"
                      _hover={
                        task.isPending ? undefined : { bg: 'gray.50', borderColor: checked ? 'gray.400' : 'gray.300' }
                      }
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
                            color="gray.400"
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
              <Box p="3" bg="gray.50" borderWidth="1px" borderColor="gray.200" borderRadius="lg">
                <SyncCheckbox checked={sync} disabled={task.isPending} onChange={setSync}>
                  <Text fontSize="xs" color="gray.500">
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
                  <Text role="status" fontSize="sm" color="gray.600">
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

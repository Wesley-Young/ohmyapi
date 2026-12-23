import { Button, Checkbox, Flex, Grid, HStack, Input, Stack, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { refreshGrants } from '../lib/cache';
import { formError } from '../lib/format';
import { brandColor, textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { ChannelGroupAccess } from './group-access';
import { ErrorText, FormDialog, FormInput, Loading, PageControls, PrimaryButton } from './ui';

export function ChannelUsersDialog({
  channelId,
  channelName,
  onClose,
}: {
  channelId: string;
  channelName: string;
  onClose: () => void;
}) {
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [draftSearch, setDraftSearch] = useState('');
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const data = useQuery(trpc.admin.catalog.channelGrants.queryOptions({ channelId, page, search }));
  const task = useMutation(
    trpc.admin.catalog.setChannelGrants.mutationOptions({
      onSuccess: async () => {
        await refreshGrants();
        onClose();
      },
    }),
  );
  const changes = Object.entries(draft).map(([userId, granted]) => ({ userId, granted }));
  return (
    <FormDialog open title={`「${channelName}」用户授权`} onClose={onClose} busy={task.isPending}>
      <Stack gap="5">
        <ChannelGroupAccess channelId={channelId} channelName={channelName} />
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
        <ErrorText>{formError(data.error ?? task.error)?.message}</ErrorText>
        {data.isPending ? (
          <Loading />
        ) : (
          data.data && (
            <>
              <Stack gap="3" as="fieldset">
                <Text as="legend" fontSize="sm" fontWeight="500" mb="3">
                  可访问用户
                </Text>
                {data.data.items.map((user) => (
                  <Checkbox.Root
                    key={user.id}
                    checked={draft[user.id] ?? user.granted}
                    disabled={task.isPending}
                    onCheckedChange={(event) => {
                      task.reset();
                      setDraft((previous) => {
                        const next = { ...previous };
                        const granted = event.checked === true;
                        if (granted === user.granted) delete next[user.id];
                        else next[user.id] = granted;
                        return next;
                      });
                    }}
                  >
                    <Checkbox.HiddenInput />
                    <Checkbox.Control />
                    <Checkbox.Label>
                      <HStack as="span" gap="2" flexWrap="wrap">
                        <Text
                          as="span"
                          color={user.status === 'disabled' ? 'fg.muted' : undefined}
                          overflowWrap="anywhere"
                        >
                          {user.username}
                        </Text>
                        {user.status === 'disabled' && (
                          <Text as="span" fontSize="xs" color="fg.subtle">
                            已停用
                          </Text>
                        )}
                      </HStack>
                    </Checkbox.Label>
                  </Checkbox.Root>
                ))}
                {!data.data.items.length && (
                  <Text color="fg.muted" fontSize="sm">
                    无匹配用户
                  </Text>
                )}
              </Stack>
              <PageControls page={page} hasMore={data.data.hasMore} pending={task.isPending} onPage={setPage} />
            </>
          )
        )}
        <HStack gap="3" flexWrap="wrap">
          <PrimaryButton
            loading={task.isPending}
            disabled={!changes.length || !data.data || data.isError}
            onClick={() => task.mutate({ channelId, grants: changes })}
          >
            保存
          </PrimaryButton>
          <Button variant="ghost" disabled={task.isPending} onClick={onClose}>
            取消
          </Button>
          {changes.length > 0 && (
            <Text fontSize="sm" color="fg.muted" role="status">
              {changes.length} 项变更
            </Text>
          )}
        </HStack>
      </Stack>
    </FormDialog>
  );
}

type CatalogChannel = RouterOutputs['admin']['catalog']['list']['channels'][number];

function sameIds(a: string[], b: string[]) {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((id) => set.has(id));
}

/** 用户详情中按渠道勾选的面板，由非公开渠道授权和公开渠道屏蔽共用。 */
function UserChannelChecklist({
  hint,
  countLabel,
  empty,
  saveLabel,
  savedText,
  tone = 'default',
  channels,
  current,
  loading,
  error,
  pending,
  saved,
  onEdit,
  onSave,
}: {
  hint?: string;
  countLabel: string;
  empty: string;
  saveLabel: string;
  savedText: string;
  tone?: 'default' | 'danger';
  channels: CatalogChannel[];
  current: string[] | undefined;
  loading: boolean;
  error: unknown;
  pending: boolean;
  saved: boolean;
  onEdit: () => void;
  onSave: (channelIds: string[], done: () => void) => void;
}) {
  const [draft, setDraft] = useState<string[]>();
  const [search, setSearch] = useState('');
  const selected = draft ?? current ?? [];
  const hasChanges = draft !== undefined && current !== undefined && !sameIds(draft, current);
  const query = search.trim().toLowerCase();
  const visible = query ? channels.filter((channel) => channel.name.toLowerCase().includes(query)) : channels;

  return (
    <Stack gap="4">
      <ErrorText>{formError(error)?.message}</ErrorText>
      {loading ? (
        <Loading />
      ) : (
        current && (
          <>
            {(hint || channels.length > 0) && (
              <Flex justify="space-between" align="center" gap="3" flexWrap="wrap">
                {hint && (
                  <Text fontSize="sm" color="fg.muted">
                    {hint}
                  </Text>
                )}
                {channels.length > 0 && (
                  <Text fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums" ms="auto">
                    {countLabel} {selected.length} / {channels.length}
                  </Text>
                )}
              </Flex>
            )}
            {channels.length > 6 && (
              <Input
                size="sm"
                type="search"
                aria-label="筛选渠道"
                placeholder="筛选渠道"
                value={search}
                maxW="240px"
                borderRadius="lg"
                focusRingColor={brandColor}
                onChange={(event) => setSearch(event.target.value)}
              />
            )}
            {channels.length === 0 ? (
              <Text color="fg.muted" fontSize="sm">
                {empty}
              </Text>
            ) : visible.length === 0 ? (
              <Text color="fg.muted" fontSize="sm">
                无匹配渠道
              </Text>
            ) : (
              <Grid templateColumns={{ base: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }} gap="2">
                {visible.map((channel) => {
                  const checked = selected.includes(channel.id);
                  return (
                    <Checkbox.Root
                      key={channel.id}
                      size="sm"
                      colorPalette={tone === 'danger' ? 'red' : 'purple'}
                      checked={checked}
                      disabled={pending}
                      display="flex"
                      w="full"
                      minW="0"
                      px="3"
                      py="2"
                      borderWidth="1px"
                      borderRadius="lg"
                      cursor={pending ? 'not-allowed' : 'pointer'}
                      bg={checked ? 'bg.subtle' : 'bg.panel'}
                      borderColor={checked ? 'border.emphasized' : 'border'}
                      transition="background-color 0.15s ease, border-color 0.15s ease"
                      _hover={pending ? undefined : { bg: 'bg.subtle', borderColor: 'border.emphasized' }}
                      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                      onCheckedChange={(e) => {
                        onEdit();
                        const next = e.checked ? [...selected, channel.id] : selected.filter((id) => id !== channel.id);
                        setDraft(sameIds(next, current) ? undefined : next);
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
                            color={channel.enabled ? textColor : 'fg.muted'}
                            truncate
                            title={channel.name}
                          >
                            {channel.name}
                          </Text>
                          {!channel.enabled && (
                            <Text as="span" fontSize="xs" color="fg.subtle" flexShrink="0">
                              已停用
                            </Text>
                          )}
                        </HStack>
                      </Checkbox.Label>
                    </Checkbox.Root>
                  );
                })}
              </Grid>
            )}
            {channels.length > 0 && (
              <HStack gap="3" flexWrap="wrap" pt="1">
                <PrimaryButton
                  size="sm"
                  loading={pending}
                  disabled={!hasChanges}
                  onClick={() => onSave(selected, () => setDraft(undefined))}
                >
                  {saveLabel}
                </PrimaryButton>
                {hasChanges && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => {
                      onEdit();
                      setDraft(undefined);
                    }}
                  >
                    还原
                  </Button>
                )}
                {saved && !hasChanges && (
                  <Text role="status" fontSize="sm" color="fg.muted">
                    {savedText}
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

export function ChannelGrants({ userId }: { userId: string }) {
  const catalog = useQuery(trpc.admin.catalog.list.queryOptions());
  const grants = useQuery(trpc.admin.catalog.grants.queryOptions({ userId }));
  const task = useMutation(trpc.admin.catalog.setGrants.mutationOptions());
  return (
    <UserChannelChecklist
      countLabel="已授权"
      empty="暂无非公开渠道"
      saveLabel="保存"
      savedText="已保存"
      channels={catalog.data?.channels.filter((channel) => !channel.isPublic) ?? []}
      current={catalog.data && grants.data?.map((grant) => grant.channelId)}
      loading={catalog.isPending || grants.isPending}
      error={catalog.error ?? grants.error ?? task.error}
      pending={task.isPending}
      saved={task.isSuccess}
      onEdit={task.reset}
      onSave={(channelIds, done) =>
        task.mutate(
          { userId, channelIds },
          {
            onSuccess: async () => {
              await refreshGrants();
              done();
            },
          },
        )
      }
    />
  );
}

export function ChannelBlocks({ userId }: { userId: string }) {
  const catalog = useQuery(trpc.admin.catalog.list.queryOptions());
  const blocks = useQuery(trpc.admin.catalog.blocks.queryOptions({ userId }));
  const task = useMutation(trpc.admin.catalog.setBlocks.mutationOptions());
  return (
    <UserChannelChecklist
      hint="屏蔽后该用户不可见且无法调用"
      countLabel="已屏蔽"
      empty="暂无公开渠道"
      saveLabel="保存"
      savedText="已保存"
      tone="danger"
      channels={catalog.data?.channels.filter((channel) => channel.isPublic) ?? []}
      current={catalog.data && blocks.data?.map((block) => block.channelId)}
      loading={catalog.isPending || blocks.isPending}
      error={catalog.error ?? blocks.error ?? task.error}
      pending={task.isPending}
      saved={task.isSuccess}
      onEdit={task.reset}
      onSave={(channelIds, done) =>
        task.mutate(
          { userId, channelIds },
          {
            onSuccess: async () => {
              await refreshGrants();
              done();
            },
          },
        )
      }
    />
  );
}

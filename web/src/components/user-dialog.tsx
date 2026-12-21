import { Badge, Dialog, HStack, Portal, Separator, Stack, Switch, Tabs, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CreditCard, Pencil, Shield, X } from 'lucide-react';
import { useState } from 'react';

import { refreshUser } from '../lib/cache';
import { displayMoney, formError, localDate } from '../lib/format';
import { brandColor } from '../lib/theme';
import { trpc, trpcClient } from '../lib/trpc';
import { ChannelBlocks, ChannelGrants } from './channel-grants';
import { UserGroups } from './group-members';
import { IconButton } from './icon-button';
import {
  ConfirmAction,
  ErrorText,
  Facts,
  FormInput,
  Loading,
  PageControls,
  PrimaryButton,
  Section,
  SettingRow,
} from './ui';
import { UserRoleAction } from './user-role-action';
import { Ledger, type LedgerFilter, LedgerFilterSwitch, WalletSummary } from './wallet';
import { WalletAdjustmentDialog } from './wallet-adjustment';
import { WalletReconciliation } from './wallet-reconciliation';

function ResetPassword({ userId }: { userId: string }) {
  const [password, setPassword] = useState('');
  const task = useMutation(
    trpc.admin.users.resetPassword.mutationOptions({
      onSuccess: async () => {
        setPassword('');
        await refreshUser(userId);
      },
    }),
  );
  const error = formError(task.error);
  return (
    <Section title="重置密码">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!task.isPending) task.mutate({ userId, password });
        }}
      >
        <Stack gap="4" maxW="400px">
          <FormInput
            label="新密码"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              task.reset();
            }}
            minLength={8}
            maxLength={1024}
            required
            error={error?.fields.password?.[0]}
            helper="至少 8 个字符；会话和 API Key 将失效"
          />
          <ErrorText>{error?.message}</ErrorText>
          {task.isSuccess && (
            <Text role="status" fontSize="sm">
              密码已重置
            </Text>
          )}
          <PrimaryButton type="submit" size="sm" alignSelf="start" loading={task.isPending}>
            重置
          </PrimaryButton>
        </Stack>
      </form>
    </Section>
  );
}

function RenameUsername({ userId, value }: { userId: string; value: string }) {
  const [draft, setDraft] = useState(value);
  const task = useMutation(
    trpc.admin.users.rename.mutationOptions({
      onSuccess: async (updated) => {
        setDraft(updated.username);
        await refreshUser(userId);
      },
    }),
  );
  const error = formError(task.error);
  const unchanged = draft.trim().toLowerCase() === value;
  return (
    <Section title="用户名">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!task.isPending && !unchanged) task.mutate({ userId, username: draft });
        }}
      >
        <Stack gap="4" maxW="400px">
          <FormInput
            label="登录用户名"
            value={draft}
            autoComplete="off"
            required
            minLength={3}
            maxLength={64}
            onChange={(event) => {
              setDraft(event.target.value);
              task.reset();
            }}
            error={error?.fields.username?.[0]}
            helper="3–64 位小写字母、数字、点、下划线或连字符；会话和 API Key 不受影响"
          />
          <ErrorText>{error?.fields.username ? undefined : error?.message}</ErrorText>
          {task.isSuccess && (
            <Text role="status" fontSize="sm">
              已保存
            </Text>
          )}
          <PrimaryButton type="submit" size="sm" alignSelf="start" disabled={unchanged} loading={task.isPending}>
            保存
          </PrimaryButton>
        </Stack>
      </form>
    </Section>
  );
}

function ConcurrencyLimit({ userId, value, fallback }: { userId: string; value: number | null; fallback: number }) {
  const [draft, setDraft] = useState(value === null ? '' : String(value));
  const task = useMutation(
    trpc.admin.users.setConcurrency.mutationOptions({
      onSuccess: () => refreshUser(userId),
    }),
  );
  const error = formError(task.error);
  return (
    <Section title="并发上限">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!task.isPending) task.mutate({ userId, maxConcurrent: draft.trim() ? Number(draft) : null });
        }}
      >
        <Stack gap="4" maxW="400px">
          <FormInput
            label="同时进行的请求数"
            type="number"
            min={1}
            max={1000}
            value={draft}
            placeholder={String(fallback)}
            onChange={(event) => {
              setDraft(event.target.value);
              task.reset();
            }}
            error={error?.fields.maxConcurrent?.[0]}
            helper={`1–1000，留空使用全局配置（${fallback}）`}
          />
          <ErrorText>{error?.message}</ErrorText>
          {task.isSuccess && (
            <Text role="status" fontSize="sm">
              已保存
            </Text>
          )}
          <PrimaryButton type="submit" size="sm" alignSelf="start" loading={task.isPending}>
            保存
          </PrimaryButton>
        </Stack>
      </form>
    </Section>
  );
}

type AccountUser = {
  id: string;
  username: string;
  role: 'admin' | 'user';
  status: 'active' | 'disabled';
  allowOverdraft: boolean;
};

function Account({ user, onDeleted }: { user: AccountUser; onDeleted: () => void }) {
  const userId = user.id;
  const active = user.status === 'active';
  const overdraft = useMutation(
    trpc.admin.users.setOverdraft.mutationOptions({
      onSuccess: () => refreshUser(userId),
    }),
  );
  return (
    <Section title="账号操作">
      <Stack gap="4" separator={<Separator borderColor="border.muted" />}>
        {user.role === 'user' && (
          <SettingRow
            title="状态"
            hint={
              active ? '目前启用，禁用后会话失效，API Key 暂停访问' : '目前禁用，启用后可重新登录并使用未撤销的 API Key'
            }
            action={
              <ConfirmAction
                label={active ? '禁用用户' : '启用用户'}
                description={
                  active ? '该用户的会话将失效，API Key 将暂停访问。' : '重新允许该用户登录及使用尚未撤销的 API Key。'
                }
                action={async () => {
                  await trpcClient.admin.users.setStatus.mutate({ userId, status: active ? 'disabled' : 'active' });
                  await refreshUser(userId);
                }}
              />
            }
          />
        )}
        {user.role === 'user' && (
          <SettingRow
            title="登录会话"
            hint="强制重新登录，API Key 不受影响"
            action={
              <ConfirmAction
                label="退出所有会话"
                description="该用户需要重新登录，API Key 不受影响。"
                action={async () => {
                  await trpcClient.admin.users.revokeSessions.mutate({ userId });
                  await refreshUser(userId);
                }}
              />
            }
          />
        )}
        <SettingRow
          title="角色"
          hint={user.role === 'admin' ? '降级后失去管理员权限' : '提升后可管理用户、渠道、定价和余额'}
          action={<UserRoleAction user={user} />}
        />
        <Stack gap="2">
          <SettingRow
            title="允许透支"
            hint="开启后，可用余额为零或负数仍可发起请求，按实际用量正常扣费"
            action={
              <Switch.Root
                size="sm"
                colorPalette="purple"
                checked={overdraft.isPending ? overdraft.variables.allowOverdraft : user.allowOverdraft}
                disabled={overdraft.isPending}
                onCheckedChange={({ checked }) => overdraft.mutate({ userId, allowOverdraft: checked })}
              >
                <Switch.HiddenInput aria-label="允许透支" />
                <Switch.Control />
              </Switch.Root>
            }
          />
          <ErrorText>{formError(overdraft.error)?.message}</ErrorText>
        </Stack>
        {user.role === 'user' && (
          <SettingRow
            title="删除用户"
            hint="会话和 API Key 失效，余额、请求与流水保留"
            action={
              <ConfirmAction
                label="删除用户"
                danger
                description={`删除用户「${user.username}」后，其会话和所有 API Key 将失效。余额、历史请求与流水保留。`}
                action={() => trpcClient.admin.users.delete.mutate({ userId })}
                onSuccess={async () => {
                  await refreshUser(userId);
                  onDeleted();
                }}
              />
            }
          />
        )}
      </Stack>
    </Section>
  );
}

function UserLedgerSection({ userId }: { userId: string }) {
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<LedgerFilter>('all');
  const ledger = useQuery(trpc.admin.wallet.ledger.queryOptions({ userId, page, filter }));
  return (
    <Section
      title="资金流水"
      action={
        <HStack gap="2" flexWrap="wrap">
          <LedgerFilterSwitch
            value={filter}
            onChange={(next) => {
              setFilter(next);
              setPage(0);
            }}
          />
          <WalletReconciliation userId={userId} />
        </HStack>
      }
    >
      <ErrorText>{formError(ledger.error)?.message}</ErrorText>
      {ledger.isPending ? (
        <Loading />
      ) : (
        ledger.data && (
          <>
            <Ledger items={ledger.data.items} empty={filter === 'manual' ? '暂无充值或人工流水' : undefined} />
            <PageControls page={page} hasMore={ledger.data.hasMore} pending={ledger.isFetching} onPage={setPage} />
          </>
        )
      )}
    </Section>
  );
}

type UserTab = 'account' | 'groups' | 'grants' | 'blocks' | 'wallet';

/** 管理单个用户：账号状态与角色、用户名、并发上限、钱包、密码、用户组、渠道授权与屏蔽、资金流水。 */
export function UserDialog({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [tab, setTab] = useState<UserTab>('account');
  const [adjusting, setAdjusting] = useState(false);
  const user = useQuery(trpc.admin.users.get.queryOptions({ userId }));
  const wallet = useQuery(trpc.admin.wallet.get.queryOptions({ userId }));
  const managed = user.data?.role === 'user' && !user.data.deleted;
  const userGroups = useQuery(trpc.admin.groups.userGroups.queryOptions({ userId }, { enabled: managed }));
  const grants = useQuery(trpc.admin.catalog.grants.queryOptions({ userId }, { enabled: managed }));
  const blocks = useQuery(trpc.admin.catalog.blocks.queryOptions({ userId }, { enabled: managed }));

  const tabs: { value: UserTab; label: string; count?: number }[] = [
    { value: 'account', label: '账号' },
    ...(managed
      ? [
          { value: 'groups' as const, label: '用户组', count: userGroups.data?.length },
          { value: 'grants' as const, label: '渠道授权', count: grants.data?.length },
          { value: 'blocks' as const, label: '渠道屏蔽', count: blocks.data?.length },
        ]
      : []),
    { value: 'wallet', label: '钱包流水' },
  ];
  const activeTab = tabs.some((item) => item.value === tab) ? tab : 'account';
  const errorMessage = formError(user.error ?? wallet.error)?.message;
  const ready = !user.isPending && !wallet.isPending && user.data && wallet.data;
  const editBalanceButton = user.data && !user.data.deleted && (
    <IconButton
      type="button"
      variant="ghost"
      size="2xs"
      minW="5"
      h="5"
      color="fg.muted"
      aria-label={`调整「${user.data.username}」的余额`}
      title="调整余额"
      onClick={() => setAdjusting(true)}
    >
      <Pencil size={13} strokeWidth={1.75} aria-hidden="true" focusable="false" />
    </IconButton>
  );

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
              <HStack gap="2.5" flex="1" minW="0" flexWrap="wrap">
                <Dialog.Title overflowWrap="anywhere">{user.data?.username ?? '用户'}</Dialog.Title>
                {user.data && (
                  <HStack gap="2.5" flexShrink="0" flexWrap="wrap">
                    {(user.data.deleted || user.data.status === 'disabled') && (
                      <Badge colorPalette="gray">{user.data.deleted ? '已删除' : '已禁用'}</Badge>
                    )}
                    <HStack gap="1" fontSize="xs" color="fg.muted">
                      {user.data.role === 'admin' && <Shield size={12} aria-hidden="true" />}
                      <Text as="span">{user.data.role === 'admin' ? '管理员' : '普通用户'}</Text>
                    </HStack>
                    {user.data.allowOverdraft && (
                      <HStack gap="1" fontSize="xs" color="fg.muted">
                        <CreditCard size={12} aria-hidden="true" />
                        <Text as="span">允许透支</Text>
                      </HStack>
                    )}
                  </HStack>
                )}
              </HStack>
              <Dialog.CloseTrigger asChild position="static">
                <IconButton aria-label="关闭" size="sm" variant="ghost">
                  <X size={16} aria-hidden="true" />
                </IconButton>
              </Dialog.CloseTrigger>
            </Dialog.Header>

            {!ready ? (
              <Dialog.Body px={{ base: '4', sm: '6' }} py="5" minH="0" css={{ scrollbarGutter: 'stable' }}>
                <Stack gap="4">
                  <ErrorText>{errorMessage}</ErrorText>
                  {(user.isPending || wallet.isPending) && <Loading />}
                </Stack>
              </Dialog.Body>
            ) : user.data.deleted ? (
              <Dialog.Body px={{ base: '4', sm: '6' }} py="5" minH="0" css={{ scrollbarGutter: 'stable' }}>
                <Stack gap="6">
                  <ErrorText>{errorMessage}</ErrorText>
                  <Facts items={[{ label: '创建时间', value: localDate(user.data.createdAt) }]} />
                  <WalletSummary wallet={wallet.data} />
                  <UserLedgerSection userId={userId} />
                </Stack>
              </Dialog.Body>
            ) : (
              <Tabs.Root
                value={activeTab}
                onValueChange={({ value }) => setTab(value as UserTab)}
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
                  aria-label="用户管理分区"
                >
                  {tabs.map(({ value, label, count }) => (
                    <Tabs.Trigger
                      key={value}
                      value={value}
                      px="0"
                      fontSize={{ base: 'xs', sm: 'sm' }}
                      whiteSpace="nowrap"
                      flexShrink="0"
                      _selected={{ color: 'fg', '--indicator-color': brandColor }}
                    >
                      {label}
                      {count !== undefined && count > 0 && (
                        <Text as="span" fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
                          {count}
                        </Text>
                      )}
                    </Tabs.Trigger>
                  ))}
                </Tabs.List>
                <Dialog.Body px={{ base: '4', sm: '6' }} py="0" minH="0" css={{ scrollbarGutter: 'stable' }}>
                  <Tabs.Content value="account" py="5">
                    <Stack gap="6">
                      <Facts
                        items={[
                          {
                            label: '可用余额',
                            value: (
                              <HStack gap="1" fontVariantNumeric="tabular-nums">
                                <Text as="span">
                                  {displayMoney(wallet.data.available)} {wallet.data.currency}
                                </Text>
                                {editBalanceButton}
                              </HStack>
                            ),
                          },
                          { label: '创建时间', value: localDate(user.data.createdAt) },
                          {
                            label: '并发上限',
                            value:
                              user.data.maxConcurrent === null
                                ? `${user.data.defaultMaxConcurrent}（全局默认）`
                                : `${user.data.maxConcurrent}（自定义）`,
                          },
                        ]}
                      />
                      <Account user={user.data} onDeleted={onClose} />
                      <RenameUsername userId={userId} value={user.data.username} />
                      <ConcurrencyLimit
                        userId={userId}
                        value={user.data.maxConcurrent}
                        fallback={user.data.defaultMaxConcurrent}
                      />
                      {managed && <ResetPassword userId={userId} />}
                    </Stack>
                  </Tabs.Content>
                  {managed && (
                    <>
                      <Tabs.Content value="groups" py="5">
                        <UserGroups userId={userId} />
                      </Tabs.Content>
                      <Tabs.Content value="grants" py="5">
                        <ChannelGrants userId={userId} />
                      </Tabs.Content>
                      <Tabs.Content value="blocks" py="5">
                        <ChannelBlocks userId={userId} />
                      </Tabs.Content>
                    </>
                  )}
                  <Tabs.Content value="wallet" py="5">
                    <Stack gap="6">
                      <WalletSummary wallet={wallet.data} availableAction={editBalanceButton} />
                      <UserLedgerSection userId={userId} />
                    </Stack>
                  </Tabs.Content>
                </Dialog.Body>
              </Tabs.Root>
            )}
            {adjusting && user.data && !user.data.deleted && wallet.data && (
              <WalletAdjustmentDialog
                userId={userId}
                username={user.data.username}
                balance={wallet.data.balance}
                allowOverdraft={user.data.allowOverdraft}
                currency={wallet.data.currency}
                onClose={() => setAdjusting(false)}
              />
            )}
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

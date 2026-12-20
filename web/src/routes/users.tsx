import { Badge, Box, Button, Checkbox, Code, Grid, HStack, Input, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CreditCard, Pencil, Settings2, Shield, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { StatusDot } from '../components/channel-icon';
import { IconButton } from '../components/icon-button';
import {
  Attribute,
  ConfirmAction,
  ErrorText,
  FormDialog,
  FormInput,
  Loading,
  NameAction,
  PageControls,
  Panel,
  PrimaryButton,
  Title,
} from '../components/ui';
import { UserDialog } from '../components/user-dialog';
import { UserRoleAction } from '../components/user-role-action';
import { WalletAdjustmentDialog } from '../components/wallet-adjustment';
import { refreshGrants, refreshUser } from '../lib/cache';
import { displayMoney, formError, localDate } from '../lib/format';
import { textColor } from '../lib/theme';
import { queryClient, trpc, trpcClient } from '../lib/trpc';

const userOuterColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 1.3fr) minmax(0, 2.7fr) 108px',
};
const userOuterAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const userMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: '88px 80px minmax(110px, 1fr) minmax(136px, 1.1fr)',
};

export default function Users() {
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [draftSearch, setDraftSearch] = useState('');
  const data = useQuery(trpc.admin.users.list.queryOptions({ page, search }));
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState<string>();
  const [adjustingUser, setAdjustingUser] = useState<{
    id: string;
    username: string;
    balance: string;
    allowOverdraft: boolean;
  } | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [sync, setSync] = useState(true);
  const [allowOverdraft, setAllowOverdraft] = useState(false);
  const groups = useQuery({ ...trpc.admin.groups.list.queryOptions(), enabled: creating });
  const defaults = useQuery({ ...trpc.admin.users.createDefaults.queryOptions(), enabled: creating });
  const [initialBalance, setInitialBalance] = useState<string>();
  const balanceValue = initialBalance ?? (defaults.data ? displayMoney(defaults.data.initialBalance) : '');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string>();
  const task = useMutation(
    trpc.admin.users.create.mutationOptions({
      onSuccess: async () => {
        setPassword('');
        setCopied(false);
        setCopyError(undefined);
        setCreating(false);
        setUsername('');
        setGroupIds([]);
        setSync(true);
        setAllowOverdraft(false);
        setInitialBalance(undefined);
        setPage(0);
        await Promise.all([queryClient.invalidateQueries(trpc.admin.users.list.pathFilter()), refreshGrants()]);
      },
    }),
  );
  const credentials = task.data;
  const error = formError(task.error);
  return (
    <Stack gap="7">
      <Title
        action={
          <PrimaryButton
            size="sm"
            disabled={Boolean(credentials)}
            onClick={() => {
              setCreating(!creating);
              task.reset();
            }}
          >
            创建用户
          </PrimaryButton>
        }
      >
        用户
      </Title>
      {managing && <UserDialog key={managing} userId={managing} onClose={() => setManaging(undefined)} />}
      {adjustingUser && data.data && (
        <WalletAdjustmentDialog
          key={adjustingUser.id}
          userId={adjustingUser.id}
          username={adjustingUser.username}
          balance={adjustingUser.balance}
          allowOverdraft={adjustingUser.allowOverdraft}
          currency={data.data.currency}
          onClose={() => setAdjustingUser(null)}
        />
      )}
      {credentials && (
        <Panel>
          <Stack gap="4">
            <Stack gap="1.5">
              <HStack gap="2" flexWrap="wrap">
                <Text fontWeight="600" overflowWrap="anywhere">
                  {credentials.user.username}
                </Text>
                <Badge colorPalette="green">已创建</Badge>
              </HStack>
              {(credentials.joined > 0 ||
                Number(credentials.initialBalance) > 0 ||
                credentials.allowOverdraft ||
                credentials.syncedChannels > 0) && (
                <HStack columnGap="4" rowGap="1" flexWrap="wrap" fontSize="xs" color="fg.muted">
                  {credentials.joined > 0 && (
                    <Text fontVariantNumeric="tabular-nums">加入 {credentials.joined} 个用户组</Text>
                  )}
                  {Number(credentials.initialBalance) > 0 && (
                    <Text fontVariantNumeric="tabular-nums">初始余额 {displayMoney(credentials.initialBalance)}</Text>
                  )}
                  {credentials.allowOverdraft && <Text>允许透支</Text>}
                  {credentials.syncedChannels > 0 && (
                    <Text fontVariantNumeric="tabular-nums">同步 {credentials.syncedChannels} 个渠道</Text>
                  )}
                </HStack>
              )}
            </Stack>
            <Text fontSize="sm" color="fg.muted">
              请保存密码，关闭后无法再次查看。
            </Text>
            <Code p="4" alignSelf="start" userSelect="all">
              {credentials.password}
            </Code>
            <HStack flexWrap="wrap">
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(credentials.password);
                    setCopied(true);
                  } catch {
                    setCopyError('复制失败，请手动选择并复制密码');
                  }
                }}
              >
                {copied ? '已复制' : '复制密码'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCopyError(undefined);
                  task.reset();
                }}
              >
                关闭
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setManaging(credentials.user.id)}>
                管理用户
              </Button>
            </HStack>
            <ErrorText>{copyError ?? error?.message}</ErrorText>
          </Stack>
        </Panel>
      )}
      {creating && (
        <FormDialog
          open
          title="创建用户"
          onClose={() => {
            setCreating(false);
            setPassword('');
            setGroupIds([]);
            setSync(true);
            setAllowOverdraft(false);
            setInitialBalance(undefined);
            task.reset();
          }}
          busy={task.isPending}
        >
          <Box maxW="400px">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!task.isPending)
                  task.mutate({
                    username,
                    password: password || undefined,
                    groupIds,
                    sync: groupIds.length > 0 && sync,
                    initialBalance: balanceValue.trim() || undefined,
                    allowOverdraft,
                  });
              }}
            >
              <Stack gap="5">
                <FormInput
                  label="用户名"
                  value={username}
                  autoComplete="off"
                  required
                  minLength={3}
                  maxLength={64}
                  onChange={(event) => setUsername(event.target.value)}
                  error={error?.fields.username?.[0]}
                />
                <FormInput
                  label="密码（可选）"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  minLength={8}
                  maxLength={1024}
                  onChange={(event) => setPassword(event.target.value)}
                  error={error?.fields.password?.[0]}
                  helper="留空自动生成 16 字符密码"
                />
                <FormInput
                  label={`初始余额${defaults.data ? `（${defaults.data.currency}）` : ''}`}
                  inputMode="decimal"
                  autoComplete="off"
                  value={balanceValue}
                  disabled={defaults.isPending}
                  onChange={(event) => setInitialBalance(event.target.value)}
                  error={error?.fields.initialBalance?.[0] ?? formError(defaults.error)?.message}
                />
                <Checkbox.Root
                  checked={allowOverdraft}
                  disabled={task.isPending}
                  onCheckedChange={(event) => setAllowOverdraft(event.checked === true)}
                >
                  <Checkbox.HiddenInput />
                  <Checkbox.Control />
                  <Checkbox.Label>允许透支</Checkbox.Label>
                </Checkbox.Root>
                <Stack gap="3" as="fieldset">
                  <Text as="legend" fontSize="sm" fontWeight="500" mb="3">
                    用户组
                  </Text>
                  <ErrorText>{formError(groups.error)?.message}</ErrorText>
                  {groups.isPending ? (
                    <Loading />
                  ) : (
                    groups.data && (
                      <>
                        {groups.data.map((group) => (
                          <Checkbox.Root
                            key={group.id}
                            checked={groupIds.includes(group.id)}
                            disabled={task.isPending}
                            onCheckedChange={(event) =>
                              setGroupIds((previous) =>
                                event.checked ? [...previous, group.id] : previous.filter((id) => id !== group.id),
                              )
                            }
                          >
                            <Checkbox.HiddenInput />
                            <Checkbox.Control />
                            <Checkbox.Label overflowWrap="anywhere">{group.name}</Checkbox.Label>
                          </Checkbox.Root>
                        ))}
                        {!groups.data.length && (
                          <Text color="fg.muted" fontSize="sm">
                            暂无用户组
                          </Text>
                        )}
                      </>
                    )
                  )}
                </Stack>
                {groupIds.length > 0 && (
                  <Checkbox.Root
                    checked={sync}
                    disabled={task.isPending}
                    onCheckedChange={(event) => setSync(event.checked === true)}
                  >
                    <Checkbox.HiddenInput />
                    <Checkbox.Control />
                    <Checkbox.Label>同步各组现有成员共有的渠道</Checkbox.Label>
                  </Checkbox.Root>
                )}
                <ErrorText>{copyError ?? error?.message}</ErrorText>
                <HStack>
                  <PrimaryButton type="submit" loading={task.isPending}>
                    创建用户
                  </PrimaryButton>
                  <Button
                    variant="ghost"
                    disabled={task.isPending}
                    onClick={() => {
                      setCreating(false);
                      setPassword('');
                      setGroupIds([]);
                      setSync(true);
                      setAllowOverdraft(false);
                      setInitialBalance(undefined);
                      task.reset();
                    }}
                  >
                    取消
                  </Button>
                </HStack>
              </Stack>
            </form>
          </Box>
        </FormDialog>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPage(0);
          setSearch(draftSearch.trim());
        }}
      >
        <HStack maxW="440px">
          <Input
            aria-label="搜索用户名"
            placeholder="搜索用户名"
            value={draftSearch}
            maxLength={64}
            onChange={(event) => setDraftSearch(event.target.value)}
          />
          <Button variant="outline" type="submit">
            搜索
          </Button>
        </HStack>
      </form>
      <ErrorText>{formError(data.error)?.message}</ErrorText>
      {data.isPending ? (
        <Loading />
      ) : (
        data.data && (
          <>
            {data.data.items.length ? (
              <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
                <Grid
                  display={{ base: 'none', lg: 'grid' }}
                  templateColumns={userOuterColumns}
                  columnGap={{ base: '3', xl: '5' }}
                  px={{ base: '3.5', xl: '4' }}
                  py="2"
                  bg="bg.subtle"
                  borderBottomWidth="1px"
                  borderColor="border"
                  fontSize="xs"
                  fontWeight="500"
                  color="fg.muted"
                  aria-hidden="true"
                >
                  <Text>用户名</Text>
                  <Grid templateColumns={userMetricColumns} columnGap={{ base: '3', xl: '5' }} minW="0">
                    <Text>角色</Text>
                    <Text>状态</Text>
                    <Text textAlign="end">余额（{data.data.currency}）</Text>
                    <Text>创建时间</Text>
                  </Grid>
                  <Box />
                </Grid>
                <Box>
                  {data.data.items.map((user) => {
                    const disabled = user.status === 'disabled';
                    return (
                      <Box
                        key={user.id}
                        as="article"
                        aria-label={user.username}
                        bg={disabled ? 'bg.subtle' : 'bg.panel'}
                        borderTopWidth="1px"
                        borderColor="border.muted"
                        _first={{ borderTopWidth: '0' }}
                        transition="background-color 0.15s ease"
                        css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                        _hover={{ bg: disabled ? undefined : 'bg.subtle' }}
                      >
                        <Grid
                          templateColumns={userOuterColumns}
                          templateAreas={userOuterAreas}
                          columnGap={{ base: '3', xl: '5' }}
                          rowGap="2.5"
                          px={{ base: '3.5', xl: '4' }}
                          py="2.5"
                          alignItems="center"
                        >
                          <HStack gridArea="identity" gap="1.5" minW="0">
                            <NameAction
                              fontSize="sm"
                              fontWeight="600"
                              color={disabled ? 'fg.muted' : textColor}
                              flexShrink="1"
                              onClick={() => setManaging(user.id)}
                            >
                              <Text as="span" truncate>
                                {user.username}
                              </Text>
                            </NameAction>
                            {user.allowOverdraft && (
                              <Attribute label="允许透支：可用余额为零或负数仍可发起请求">
                                <CreditCard size={13} aria-hidden="true" />
                              </Attribute>
                            )}
                          </HStack>

                          <Grid
                            gridArea="metrics"
                            templateColumns={userMetricColumns}
                            columnGap={{ base: '3', xl: '5' }}
                            rowGap="2"
                            alignItems="center"
                            minW="0"
                          >
                            <HStack gap="1.5" minW="0">
                              <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                                角色
                              </Text>
                              {user.role === 'admin' ? (
                                <HStack gap="1.5" color={disabled ? 'fg.muted' : textColor}>
                                  <Box as="span" display="inline-flex" color={disabled ? 'fg.subtle' : 'fg.muted'}>
                                    <Shield size={13} aria-hidden="true" />
                                  </Box>
                                  <Text fontSize="sm" fontWeight="500">
                                    管理员
                                  </Text>
                                </HStack>
                              ) : (
                                <Text fontSize="sm" color="fg.muted">
                                  普通用户
                                </Text>
                              )}
                            </HStack>

                            <HStack gap="1.5" minW="0">
                              <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                                状态
                              </Text>
                              <StatusDot color={disabled ? 'fg.subtle' : 'green.500'} ring="transparent" />
                              <Text fontSize="sm" color={disabled ? 'fg.muted' : textColor}>
                                {disabled ? '已禁用' : '启用'}
                              </Text>
                            </HStack>

                            <HStack
                              justify={{ base: 'start', lg: 'end' }}
                              gap="1"
                              minW="0"
                              fontVariantNumeric="tabular-nums"
                            >
                              <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                                余额
                              </Text>
                              <Text as="span" fontSize="sm" fontWeight="500" color={disabled ? 'fg.muted' : textColor}>
                                {displayMoney(user.balance)}
                              </Text>
                              <IconButton
                                type="button"
                                variant="ghost"
                                size="2xs"
                                minW="5"
                                h="5"
                                color="fg.muted"
                                aria-label={`调整「${user.username}」的余额`}
                                title="调整余额"
                                onClick={() => setAdjustingUser(user)}
                              >
                                <Pencil size={13} strokeWidth={1.75} aria-hidden="true" focusable="false" />
                              </IconButton>
                            </HStack>

                            <HStack gap="1.5" minW="0">
                              <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                                创建
                              </Text>
                              <Text fontSize="sm" color="fg.muted" fontVariantNumeric="tabular-nums" truncate>
                                {localDate(user.createdAt)}
                              </Text>
                            </HStack>
                          </Grid>

                          <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }} gap="1">
                            <IconButton
                              size="sm"
                              variant="ghost"
                              aria-label={`管理「${user.username}」`}
                              onClick={() => setManaging(user.id)}
                            >
                              <Settings2 size={16} aria-hidden="true" />
                            </IconButton>
                            <UserRoleAction user={user} compact />
                            {user.role === 'user' && (
                              <ConfirmAction
                                label="删除"
                                icon={<Trash2 size={16} aria-hidden="true" />}
                                danger
                                description={`删除用户「${user.username}」后，其会话和所有 API Key 将失效。余额、历史请求与流水保留。`}
                                action={() => trpcClient.admin.users.delete.mutate({ userId: user.id })}
                                onSuccess={async () => {
                                  if (credentials?.user.id === user.id) task.reset();
                                  setPage(0);
                                  await refreshUser(user.id);
                                }}
                              />
                            )}
                          </HStack>
                        </Grid>
                      </Box>
                    );
                  })}
                </Box>
              </Box>
            ) : (
              <Text py="8" color="fg.muted" fontSize="sm">
                没有匹配的用户
              </Text>
            )}
            <PageControls page={page} hasMore={data.data.hasMore} onPage={setPage} />
          </>
        )
      )}
    </Stack>
  );
}

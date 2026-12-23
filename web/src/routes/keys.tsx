import { Badge, Box, Button, Grid, HStack, Menu, Portal, Stack, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpen, Check, Copy, Download, Pencil, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';

import { ChannelVendorIcon } from '../components/brand-icon';
import { CCSwitchDialog } from '../components/cc-switch-dialog';
import { ChannelCombobox, type ChannelOption } from '../components/channel-select';
import { IconButton } from '../components/icon-button';
import { KeyForm } from '../components/key-form';
import { KeyUsageDialog } from '../components/key-usage-dialog';
import { OhmyswitchDialog } from '../components/ohmyswitch-dialog';
import { ErrorText, Loading, NameAction, PageControls, PrimaryButton, Title } from '../components/ui';
import { supportsCCSwitch } from '../lib/cc-switch';
import { displayAmount, displayMultiplier, formError, localDate } from '../lib/format';
import { channelVendors, modelVendorOf } from '../lib/model-brands';
import { ohmyswitchEndpointsOf } from '../lib/ohmyswitch';
import { textColor } from '../lib/theme';
import { queryClient, trpc } from '../lib/trpc';

const keyOuterColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 1.35fr) minmax(0, 2.65fr) 104px',
};
const keyOuterAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const keyMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(0, 1.25fr) minmax(96px, 0.95fr) 88px 88px',
};

type ApiKey = RouterOutputs['keys']['list']['items'][number];

const exportTargets = [
  { id: 'ohmyswitch', label: 'ohmyswitch', supports: (endpoints) => ohmyswitchEndpointsOf(endpoints).length > 0 },
  { id: 'cc-switch', label: 'CC Switch', supports: supportsCCSwitch },
] as const satisfies readonly { id: string; label: string; supports: (endpoints: ApiKey['endpoints']) => boolean }[];

type ExportTarget = (typeof exportTargets)[number]['id'];

function ExportMenu({
  apiKey,
  disabled,
  onSelect,
}: {
  apiKey: ApiKey;
  disabled: boolean;
  onSelect: (target: ExportTarget) => void;
}) {
  const available = exportTargets.filter((target) => target.supports(apiKey.endpoints));
  return (
    <Menu.Root
      positioning={{ placement: 'bottom-end' }}
      onSelect={({ value }) => {
        const target = available.find((item) => item.id === value);
        if (target) onSelect(target.id);
      }}
    >
      <Menu.Trigger asChild>
        <IconButton
          aria-label={`导出「${apiKey.name}」`}
          title="导出"
          variant="ghost"
          size="sm"
          disabled={disabled || !available.length}
        >
          <Download size={16} aria-hidden="true" />
        </IconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="160px" borderRadius="xl">
            <Menu.ItemGroup>
              <Menu.ItemGroupLabel fontSize="xs" color="fg.muted">
                导出到
              </Menu.ItemGroupLabel>
              {exportTargets.map((target) => (
                <Menu.Item key={target.id} value={target.id} borderRadius="lg" disabled={!available.includes(target)}>
                  {target.label}
                </Menu.Item>
              ))}
            </Menu.ItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

export default function Keys() {
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);
  const [showingUsage, setShowingUsage] = useState(false);
  const [exporting, setExporting] = useState<{ keyId: string; target: ExportTarget }>();
  const data = useQuery(trpc.keys.list.queryOptions({ page }));
  const channels = useQuery(trpc.keys.channels.queryOptions());
  const vendors = useMemo(() => (channels.data ? channelVendors(channels.data) : undefined), [channels.data]);
  const channelOptions = useMemo<ChannelOption[]>(
    () =>
      (channels.data ?? []).map((channel) => ({
        id: channel.id,
        name: channel.name,
        vendor: modelVendorOf(channel.models.map((model) => model.name)),
        meta: channel.multiplierRange
          ? displayMultiplier(channel.multiplierRange.minimum, channel.multiplierRange.maximum)
          : displayMultiplier(channel.multiplier),
        description: channel.description ?? undefined,
      })),
    [channels.data],
  );
  const currency = useQuery(trpc.wallet.get.queryOptions()).data?.currency;
  const [copiedId, setCopiedId] = useState<string>();
  const [copyError, setCopyError] = useState<string>();
  const [editing, setEditing] = useState<ApiKey>();
  const refresh = () => queryClient.invalidateQueries(trpc.keys.pathFilter());
  const switchChannel = useMutation(
    trpc.keys.update.mutationOptions({
      onSuccess: refresh,
    }),
  );
  const deletion = useMutation(
    trpc.keys.delete.mutationOptions({
      onSuccess: async () => {
        setCopiedId(undefined);
        setPage(0);
        await refresh();
      },
    }),
  );
  const close = () => {
    setCreating(false);
    setEditing(undefined);
  };
  return (
    <Stack gap="7">
      <Title
        action={
          <HStack gap="3" flexWrap="wrap">
            <Button type="button" size="sm" variant="ghost" onClick={() => setShowingUsage(true)}>
              <BookOpen size={16} aria-hidden="true" />
              使用说明
            </Button>
            <PrimaryButton
              size="sm"
              onClick={() => {
                close();
                setCreating(true);
              }}
            >
              创建
            </PrimaryButton>
          </HStack>
        }
      >
        API Key
      </Title>
      <ErrorText>{formError(data.error ?? channels.error)?.message}</ErrorText>
      <ErrorText>{copyError}</ErrorText>
      <ErrorText>{formError(switchChannel.error)?.message}</ErrorText>
      <ErrorText>{formError(deletion.error)?.message}</ErrorText>
      {showingUsage && <KeyUsageDialog onClose={() => setShowingUsage(false)} />}
      {exporting?.target === 'cc-switch' && (
        <CCSwitchDialog keyId={exporting.keyId} onClose={() => setExporting(undefined)} />
      )}
      {exporting?.target === 'ohmyswitch' && (
        <OhmyswitchDialog keyId={exporting.keyId} onClose={() => setExporting(undefined)} />
      )}
      {(creating || editing) && (
        <KeyForm
          key={editing?.id ?? 'new'}
          editing={editing}
          onClose={close}
          onCreated={async () => {
            setCreating(false);
            setCopiedId(undefined);
            setCopyError(undefined);
            setPage(0);
            await refresh();
          }}
        />
      )}
      {data.isPending ? (
        <Loading />
      ) : (
        data.data && (
          <>
            {data.data.items.length ? (
              <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
                <Grid
                  display={{ base: 'none', lg: 'grid' }}
                  templateColumns={keyOuterColumns}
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
                  <Text>名称</Text>
                  <Grid templateColumns={keyMetricColumns} columnGap={{ base: '3', xl: '5' }} minW="0">
                    <Text>渠道</Text>
                    <Text>状态</Text>
                    <Text textAlign="end">近 24 小时</Text>
                    <Text textAlign="end">近 30 天</Text>
                  </Grid>
                  <Box />
                </Grid>
                <Box>
                  {data.data.items.map((key) => {
                    const expired = key.expiresAt !== null && new Date(key.expiresAt).getTime() <= Date.now();
                    const inactive = Boolean(key.revokedAt) || expired || key.channelDeleted;
                    const statusLabel = key.revokedAt
                      ? '已撤销'
                      : expired
                        ? '已过期'
                        : key.channelDeleted
                          ? '渠道已删除'
                          : !key.channelId
                            ? '待绑定'
                            : '有效';
                    const expiryLabel = key.expiresAt ? localDate(key.expiresAt) : '长期';
                    return (
                      <Box
                        key={key.id}
                        as="article"
                        aria-label={key.name}
                        bg={inactive ? 'bg.subtle' : 'bg.panel'}
                        borderTopWidth="1px"
                        borderColor="border.muted"
                        _first={{ borderTopWidth: '0' }}
                        transition="background-color 0.15s ease"
                        css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                        _hover={{ bg: inactive ? undefined : 'bg.subtle' }}
                      >
                        <Grid
                          templateColumns={keyOuterColumns}
                          templateAreas={keyOuterAreas}
                          columnGap={{ base: '3', xl: '5' }}
                          rowGap="2.5"
                          px={{ base: '3.5', xl: '4' }}
                          py="2.5"
                          alignItems="center"
                        >
                          <Stack gridArea="identity" gap="0.5" minW="0">
                            {key.revokedAt ? (
                              <Text fontSize="sm" fontWeight="600" color="fg.muted" truncate>
                                {key.name}
                              </Text>
                            ) : (
                              <NameAction
                                aria-haspopup="dialog"
                                alignSelf="start"
                                fontSize="sm"
                                fontWeight="600"
                                color={inactive ? 'fg.muted' : textColor}
                                disabled={deletion.isPending}
                                onClick={() => {
                                  close();
                                  setEditing(key);
                                }}
                              >
                                <Text as="span" truncate>
                                  {key.name}
                                </Text>
                              </NameAction>
                            )}
                            <HStack gap="1" minW="0">
                              <Text as="span" fontFamily="mono" fontSize="xs" color="fg.muted" truncate>
                                {key.token.slice(0, 12)}…
                              </Text>
                              <IconButton
                                variant="ghost"
                                size="2xs"
                                minW="5"
                                h="5"
                                color="fg.muted"
                                aria-label={
                                  copiedId === key.id ? `已复制「${key.name}」的 Key` : `复制「${key.name}」的 Key`
                                }
                                title={copiedId === key.id ? '已复制' : '复制'}
                                onClick={async () => {
                                  setCopyError(undefined);
                                  setCopiedId(undefined);
                                  try {
                                    await navigator.clipboard.writeText(key.token);
                                    setCopiedId(key.id);
                                  } catch {
                                    setCopyError('复制失败，请检查剪贴板权限');
                                  }
                                }}
                              >
                                {copiedId === key.id ? (
                                  <Check size={13} strokeWidth={1.75} aria-hidden="true" focusable="false" />
                                ) : (
                                  <Copy size={13} strokeWidth={1.75} aria-hidden="true" focusable="false" />
                                )}
                              </IconButton>
                            </HStack>
                          </Stack>

                          <Grid
                            gridArea="metrics"
                            templateColumns={keyMetricColumns}
                            columnGap={{ base: '3', xl: '5' }}
                            rowGap="2"
                            alignItems="center"
                            minW="0"
                          >
                            <HStack gap="2" minW="0">
                              <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                                渠道
                              </Text>
                              {key.revokedAt ? (
                                <>
                                  {key.channelId && <ChannelVendorIcon vendor={vendors?.get(key.channelId)} />}
                                  <Text fontSize="sm" color="fg.muted" truncate title={key.channelName ?? '未绑定'}>
                                    {key.channelName ?? '未绑定'}
                                  </Text>
                                  {key.channelDeleted && (
                                    <Badge flexShrink="0" colorPalette="gray">
                                      已删除
                                    </Badge>
                                  )}
                                </>
                              ) : (
                                <ChannelCombobox
                                  ariaLabel={`切换「${key.name}」的渠道（${key.channelName ?? '未绑定'}）`}
                                  value={key.channelId ?? ''}
                                  displayName={key.channelName ?? undefined}
                                  displayVendor={key.channelId ? vendors?.get(key.channelId) : undefined}
                                  options={channelOptions}
                                  dimmed={inactive}
                                  disabled={deletion.isPending}
                                  loading={channels.isPending}
                                  saving={switchChannel.isPending && switchChannel.variables?.keyId === key.id}
                                  badge={
                                    key.channelDeleted ? (
                                      <Badge flexShrink="0" colorPalette="gray">
                                        已删除
                                      </Badge>
                                    ) : undefined
                                  }
                                  onOpen={() => switchChannel.reset()}
                                  onChange={(channelId) =>
                                    switchChannel.mutate({
                                      keyId: key.id,
                                      name: key.name,
                                      channelId,
                                      expiresAt: key.expiresAt,
                                    })
                                  }
                                />
                              )}
                            </HStack>

                            <Stack gap="0.5" minW="0">
                              <HStack gap="1.5" minW="0">
                                <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                                  状态
                                </Text>
                                <Text
                                  fontSize="sm"
                                  color={inactive ? 'fg.muted' : !key.channelId ? 'fg.warning' : textColor}
                                >
                                  {statusLabel}
                                </Text>
                              </HStack>
                              <Text
                                fontSize="xs"
                                color="fg.subtle"
                                fontVariantNumeric="tabular-nums"
                                truncate
                                title={`有效期：${expiryLabel}`}
                              >
                                {expiryLabel}
                              </Text>
                            </Stack>

                            <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
                              <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                                24h
                              </Text>
                              <Text
                                fontSize="sm"
                                fontWeight="500"
                                color={inactive ? 'fg.muted' : textColor}
                                fontVariantNumeric="tabular-nums"
                                whiteSpace="nowrap"
                              >
                                {displayAmount(key.chargedAmount24h, currency)}
                              </Text>
                            </HStack>

                            <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
                              <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                                30d
                              </Text>
                              <Text
                                fontSize="sm"
                                fontWeight="500"
                                color={inactive ? 'fg.muted' : textColor}
                                fontVariantNumeric="tabular-nums"
                                whiteSpace="nowrap"
                              >
                                {displayAmount(key.chargedAmount30d, currency)}
                              </Text>
                            </HStack>
                          </Grid>

                          <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }} gap="1">
                            <ExportMenu
                              apiKey={key}
                              disabled={expired}
                              onSelect={(target) => setExporting({ keyId: key.id, target })}
                            />
                            <IconButton
                              aria-label={`编辑「${key.name}」`}
                              title="编辑"
                              variant="ghost"
                              size="sm"
                              disabled={Boolean(key.revokedAt) || deletion.isPending}
                              onClick={() => {
                                close();
                                setEditing(key);
                              }}
                            >
                              <Pencil size={16} aria-hidden="true" />
                            </IconButton>
                            <IconButton
                              variant="ghost"
                              size="sm"
                              color="fg.error"
                              aria-label={`删除「${key.name}」`}
                              title="删除"
                              disabled={deletion.isPending}
                              loading={deletion.isPending && deletion.variables?.keyId === key.id}
                              onClick={() => deletion.mutate({ keyId: key.id })}
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </IconButton>
                          </HStack>
                        </Grid>
                      </Box>
                    );
                  })}
                </Box>
              </Box>
            ) : (
              <Text color="fg.muted" py="8" fontSize="sm">
                暂无 Key
              </Text>
            )}
            <PageControls page={page} hasMore={data.data.hasMore} onPage={setPage} />
          </>
        )
      )}
    </Stack>
  );
}

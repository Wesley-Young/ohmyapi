import { Box, Grid, HStack, Menu, Portal, Switch, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useMutation } from '@tanstack/react-query';
import { Activity, CopyCheck, CopyPlus, Ellipsis, Pencil, Plus, Trash2, UserRoundKey } from 'lucide-react';
import { type MouseEvent, type ReactNode, useState } from 'react';

import { refreshCatalog } from '../lib/cache';
import type { ChannelHealthSummary } from '../lib/channel-health';
import type { CatalogChannel, ChannelCloneOptions, ChannelNotice, ChannelTableKind } from '../lib/channels';
import { formError } from '../lib/format';
import { trpc, trpcClient } from '../lib/trpc';
import { NoticeStrip } from './channel-row-cells';
import type { ChannelSyncEntry } from './channel-sync-dialog';
import { IconButton } from './icon-button';
import { ConfirmAction, ErrorText } from './ui';

export type ChannelSpending = RouterOutputs['admin']['channelSpending']['channels'][number];
export type ChannelSpendingInfo = { currency: string; byChannel: Map<string, ChannelSpending> } | undefined;
export type ChannelHealthMap = ReadonlyMap<string, ChannelHealthSummary>;

export type ChannelRowCallbacks = {
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onClone: (templateId: string, options?: ChannelCloneOptions) => void;
  onSync: (entry: ChannelSyncEntry) => void;
};

const outerColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 210px) minmax(0, 1fr) 72px',
  xl: 'minmax(0, 310px) minmax(0, 1fr) 76px',
};
const outerColumnsWithRouting = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 180px) 108px minmax(0, 1fr) 72px',
  xl: 'minmax(0, 270px) 118px minmax(0, 1fr) 76px',
  '2xl': 'minmax(0, 310px) 124px minmax(0, 1fr) 76px',
};
const outerAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const outerAreasWithRouting = {
  base: `"identity actions" "routing routing" "metrics metrics"`,
  lg: `"identity routing metrics actions"`,
};
const outerAreasWithEmptyRouting = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity routing metrics actions"`,
};
const apiMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(92px, 1fr) minmax(92px, 1fr) 72px 92px',
  xl: 'minmax(115px, 1fr) minmax(115px, 1fr) 88px 112px',
};
const apiMetricColumnsWithRouting = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(76px, 1fr) minmax(76px, 1fr) 60px 78px',
  xl: 'minmax(100px, 1fr) minmax(100px, 1fr) 78px 98px',
  '2xl': 'minmax(115px, 1fr) minmax(115px, 1fr) 88px 112px',
};
const subscriptionMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(96px, 1fr) minmax(136px, 1.35fr) 64px 82px',
  xl: 'minmax(120px, 1fr) minmax(168px, 1.35fr) 84px 104px',
};
const subscriptionMetricColumnsWithRouting = {
  base: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(82px, 1fr) minmax(114px, 1.35fr) 54px 72px',
  xl: 'minmax(104px, 1fr) minmax(148px, 1.35fr) 72px 92px',
  '2xl': 'minmax(120px, 1fr) minmax(168px, 1.35fr) 84px 104px',
};
const outerColumnGap = { base: '3', lg: '3', xl: '5' };
const outerColumnGapWithRouting = { base: '3', lg: '2.5', xl: '4', '2xl': '5' };
const metricColumnGap = { base: '4', lg: '3', xl: '5' };
const metricColumnGapWithRouting = { base: '4', lg: '2.5', xl: '3', '2xl': '5' };

function metricColumnsFor(tableKind: ChannelTableKind, showRouting: boolean) {
  if (showRouting) {
    return tableKind === 'subscription' ? subscriptionMetricColumnsWithRouting : apiMetricColumnsWithRouting;
  }
  return tableKind === 'subscription' ? subscriptionMetricColumns : apiMetricColumns;
}

const tableHeaders: Record<ChannelTableKind, { name: string; first: string; second: string }> = {
  api: { name: 'API 渠道', first: '近 24 小时', second: '近 30 天' },
  subscription: { name: '订阅渠道', first: '5h 额度', second: '7d 额度' },
};

export function ChannelTableHeader({ kind, showRouting }: { kind: ChannelTableKind; showRouting: boolean }) {
  const header = tableHeaders[kind];
  const cols = metricColumnsFor(kind, showRouting);
  return (
    <Grid
      display={{ base: 'none', lg: 'grid' }}
      templateColumns={showRouting ? outerColumnsWithRouting : outerColumns}
      columnGap={showRouting ? outerColumnGapWithRouting : outerColumnGap}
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
      <Text>{header.name}</Text>
      {showRouting && <Text>优先级 / 权重</Text>}
      <Grid templateColumns={cols} columnGap={showRouting ? metricColumnGapWithRouting : metricColumnGap} minW="0">
        <Text>{header.first}</Text>
        <Text>{header.second}</Text>
        <Text>并发</Text>
        <Text>倍率</Text>
      </Grid>
      <Box />
    </Grid>
  );
}

function ChannelActions({
  channel: c,
  upstream,
  onEdit,
  onHealth,
  onGrant,
  onQuickAdd,
  quickAddLabel = '快捷添加子渠道',
  onClone,
  onSync,
}: {
  channel: CatalogChannel;
  upstream?: CatalogChannel;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onQuickAdd?: () => void;
  quickAddLabel?: string;
  onClone?: () => void;
  onSync?: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      <Menu.Root
        positioning={{ placement: 'bottom-end' }}
        onSelect={({ value }) => {
          if (value === 'edit') onEdit(c.id);
          else if (value === 'edit-upstream' && upstream) onEdit(upstream.id);
          else if (value === 'health') onHealth({ id: c.id, name: c.name });
          else if (value === 'quick-add') onQuickAdd?.();
          else if (value === 'clone') onClone?.();
          else if (value === 'sync') onSync?.();
          else if (value === 'grant') onGrant(c);
          else if (value === 'delete') setDeleting(true);
        }}
      >
        <Menu.Trigger asChild>
          <IconButton aria-label={`「${c.name}」的操作`} title="操作" variant="ghost" size="xs" color="fg.muted">
            <Ellipsis size={15} aria-hidden="true" />
          </IconButton>
        </Menu.Trigger>
        <Portal>
          <Menu.Positioner>
            <Menu.Content minW="184px" borderRadius="xl">
              <Menu.Item value="edit" borderRadius="lg">
                <Pencil size={14} aria-hidden="true" />
                {upstream ? '编辑聚合渠道' : '编辑'}
              </Menu.Item>
              {upstream && (
                <Menu.Item value="edit-upstream" borderRadius="lg">
                  <Pencil size={14} aria-hidden="true" />
                  <Text truncate>编辑上游（{upstream.name}）</Text>
                </Menu.Item>
              )}
              <Menu.Item value="health" borderRadius="lg">
                <Activity size={14} aria-hidden="true" />
                健康度审计
              </Menu.Item>
              {onQuickAdd && (
                <Menu.Item value="quick-add" borderRadius="lg">
                  <Plus size={14} aria-hidden="true" />
                  {quickAddLabel}
                </Menu.Item>
              )}
              {onClone && (
                <Menu.Item value="clone" borderRadius="lg">
                  <CopyPlus size={14} aria-hidden="true" />
                  复制配置新建
                </Menu.Item>
              )}
              {onSync && (
                <Menu.Item value="sync" borderRadius="lg">
                  <CopyCheck size={14} aria-hidden="true" />
                  {c.type === 'aggregate' ? '同步子渠道配置' : '同步配置到其他渠道'}
                </Menu.Item>
              )}
              {!c.isPublic && (
                <Menu.Item value="grant" borderRadius="lg">
                  <UserRoundKey size={14} aria-hidden="true" />
                  用户授权
                </Menu.Item>
              )}
              <Menu.Item value="delete" borderRadius="lg" color="fg.error" _highlighted={{ bg: 'bg.error' }}>
                <Trash2 size={14} aria-hidden="true" />
                删除
              </Menu.Item>
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
      <ConfirmAction
        open={deleting}
        onClose={() => setDeleting(false)}
        label="删除"
        danger
        description={`删除渠道「${c.name}」后，绑定它的 Key 将无法发起新请求。历史请求与账单仍然保留。`}
        action={() => trpcClient.admin.catalog.deleteChannel.mutate({ channelId: c.id })}
        onSuccess={refreshCatalog}
      />
    </>
  );
}

const interactiveTargetSelector = 'button, a, input, label, [role="switch"], [role="menuitem"], [role="menu"]';

function isInteractiveTarget(event: MouseEvent) {
  return event.target instanceof Element && Boolean(event.target.closest(interactiveTargetSelector));
}

/** 渠道列表行外壳：统一桌面列对齐、窄屏折排与启停开关。 */
export function ChannelRowFrame({
  channel: c,
  upstream,
  tableKind,
  showRouting = false,
  identity,
  routing,
  metrics,
  notices,
  indented = false,
  tierBoundary = false,
  onRowClick,
  onEdit,
  onHealth,
  onGrant,
  onQuickAdd,
  quickAddLabel,
  onClone,
  onSync,
}: {
  channel: CatalogChannel;
  upstream?: CatalogChannel;
  tableKind: ChannelTableKind;
  showRouting?: boolean;
  identity: ReactNode;
  routing?: ReactNode;
  metrics: ReactNode;
  notices: readonly ChannelNotice[];
  indented?: boolean;
  tierBoundary?: boolean;
  onRowClick?: () => void;
  onEdit: (id: string) => void;
  onHealth: (channel: { id: string; name: string }) => void;
  onGrant: (channel: CatalogChannel) => void;
  onQuickAdd?: () => void;
  quickAddLabel?: string;
  onClone?: () => void;
  onSync?: () => void;
}) {
  const setEnabled = useMutation(trpc.admin.catalog.setChannelEnabled.mutationOptions({ onSuccess: refreshCatalog }));
  const rowBg = indented ? (c.enabled ? 'bg.nested' : 'bg.muted') : c.enabled ? 'bg.panel' : 'bg.subtle';
  const cols = metricColumnsFor(tableKind, showRouting);
  const areas = showRouting ? (routing ? outerAreasWithRouting : outerAreasWithEmptyRouting) : outerAreas;
  return (
    <Box
      as="article"
      aria-label={c.name}
      bg={rowBg}
      borderTopWidth="1px"
      borderColor={tierBoundary ? 'border.emphasized' : 'border.muted'}
      _first={indented ? undefined : { borderTopWidth: '0' }}
      transition="background-color 0.15s ease"
      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
      _hover={{ bg: c.enabled ? 'bg.subtle' : undefined }}
    >
      <Grid
        templateColumns={showRouting ? outerColumnsWithRouting : outerColumns}
        templateAreas={areas}
        columnGap={showRouting ? outerColumnGapWithRouting : outerColumnGap}
        rowGap="2.5"
        ps={indented ? { base: '3', xl: '3.5' } : { base: '3.5', xl: '4' }}
        pe={{ base: '3.5', xl: '4' }}
        py={indented ? '2' : '2.5'}
        alignItems="center"
        borderLeftWidth={indented ? '2px' : undefined}
        borderLeftColor={indented ? 'border' : undefined}
        cursor={onRowClick ? 'pointer' : undefined}
        onClick={
          onRowClick
            ? (event) => {
                if (!isInteractiveTarget(event)) onRowClick();
              }
            : undefined
        }
      >
        <Box gridArea="identity" minW="0" ps={indented ? { base: '3', lg: '4' } : undefined}>
          {identity}
        </Box>
        {showRouting && (
          <Box
            gridArea="routing"
            minW="0"
            ps={indented ? { base: '3', lg: '0' } : undefined}
            display={routing ? 'block' : { base: 'none', lg: 'block' }}
          >
            {routing}
          </Box>
        )}
        <Grid
          gridArea="metrics"
          templateColumns={cols}
          columnGap={showRouting ? metricColumnGapWithRouting : metricColumnGap}
          rowGap="2.5"
          alignItems="center"
          minW="0"
        >
          {metrics}
        </Grid>
        <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }} gap="1">
          <Switch.Root
            size="sm"
            colorPalette="green"
            checked={setEnabled.isPending ? setEnabled.variables.enabled : c.enabled}
            disabled={setEnabled.isPending}
            onCheckedChange={({ checked }) => setEnabled.mutate({ channelId: c.id, enabled: checked })}
            title={c.enabled ? '停用渠道' : '启用渠道'}
          >
            <Switch.HiddenInput aria-label={`启用渠道「${c.name}」`} />
            <Switch.Control />
          </Switch.Root>
          <ChannelActions
            channel={c}
            upstream={upstream}
            onEdit={onEdit}
            onHealth={onHealth}
            onGrant={onGrant}
            onQuickAdd={onQuickAdd}
            quickAddLabel={quickAddLabel}
            onClone={onClone}
            onSync={onSync}
          />
        </HStack>
      </Grid>
      {setEnabled.isError && (
        <Box px={{ base: '3.5', xl: '4' }} pb="2">
          <ErrorText>{formError(setEnabled.error)?.message}</ErrorText>
        </Box>
      )}
      <NoticeStrip notices={notices} indented={indented} />
    </Box>
  );
}

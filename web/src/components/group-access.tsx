import { Badge, Box, Button, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';

import { refreshGrants } from '../lib/cache';
import type { CatalogChannel, ChannelStatus } from '../lib/channels';
import { formError } from '../lib/format';
import { textColor } from '../lib/theme';
import { trpc, trpcClient } from '../lib/trpc';
import { ChannelIcon } from './channel-icon';
import { ConfirmAction, ErrorText, Loading } from './ui';

const actionText = {
  grant: { done: '已授权', apply: '授予全部', undo: '撤销全部', applyVerb: '授予', undoVerb: '授权' },
  block: { done: '已屏蔽', apply: '屏蔽全部', undo: '解除全部', applyVerb: '屏蔽', undoVerb: '屏蔽' },
} as const;

export const groupChannelColumns = {
  base: 'minmax(0, 1fr) auto',
  sm: 'minmax(0, 1fr) 84px 160px',
};

const groupChannelAreas = {
  base: `"channel count" "actions actions"`,
  sm: `"channel count actions"`,
};

function useGroupAccess(kind: 'grant' | 'block', groupId: string, channelId: string) {
  const grant = useMutation(trpc.admin.groups.setChannelAccess.mutationOptions({ onSuccess: refreshGrants }));
  const block = useMutation(trpc.admin.groups.setChannelBlocks.mutationOptions({ onSuccess: refreshGrants }));
  const task = kind === 'grant' ? grant : block;
  const apply = () =>
    kind === 'grant'
      ? grant.mutate({ groupId, channelIds: [channelId], granted: true })
      : block.mutate({ groupId, channelIds: [channelId], blocked: true });
  const undo = () =>
    kind === 'grant'
      ? trpcClient.admin.groups.setChannelAccess.mutate({ groupId, channelIds: [channelId], granted: false })
      : trpcClient.admin.groups.setChannelBlocks.mutate({ groupId, channelIds: [channelId], blocked: false });
  return { task, apply, undo };
}

function CoverageIndicator({
  kind,
  count,
  members,
  showLabel,
}: {
  kind: 'grant' | 'block';
  count: number;
  members: number;
  showLabel?: boolean;
}) {
  const text = actionText[kind];
  const full = members > 0 && count === members;
  const partial = count > 0 && count < members;
  if (full || partial) {
    const colorPalette = full ? (kind === 'grant' ? 'green' : 'red') : 'orange';
    return (
      <Badge size="sm" colorPalette={colorPalette} fontVariantNumeric="tabular-nums">
        {showLabel ? `${text.done} ` : ''}
        {count}/{members}
      </Badge>
    );
  }
  return showLabel ? (
    <Badge size="sm" colorPalette="gray" fontVariantNumeric="tabular-nums">
      {text.done} {count}/{members}
    </Badge>
  ) : (
    <Text fontSize="xs" color="fg.subtle" fontVariantNumeric="tabular-nums">
      0/{members}
    </Text>
  );
}

/**
 * 为组的当前成员一次性授予或撤销非公开渠道（grant），或屏蔽或解除公开渠道（block）；不改变组本身。
 */
export function GroupAccessActions({
  kind = 'grant',
  groupId,
  groupName,
  channelId,
  channelName,
  granted,
  members,
}: {
  kind?: 'grant' | 'block';
  groupId: string;
  groupName: string;
  channelId: string;
  channelName: string;
  /** 已授权（grant）或已屏蔽（block）的成员数。 */
  granted: number;
  members: number;
}) {
  const { task, apply, undo } = useGroupAccess(kind, groupId, channelId);
  const text = actionText[kind];
  const canApply = members > 0 && granted < members;
  const canUndo = granted > 0;
  return (
    <Stack gap="2" align="start">
      <HStack gap="2" flexWrap="wrap">
        <CoverageIndicator kind={kind} count={granted} members={members} showLabel />
        {canApply && (
          <Button
            size="xs"
            variant="outline"
            aria-label={`为「${groupName}」全部成员${text.applyVerb}「${channelName}」`}
            loading={task.isPending}
            onClick={apply}
          >
            {text.apply}
          </Button>
        )}
        {canUndo && (
          <ConfirmAction
            size="xs"
            label={text.undo}
            danger={kind === 'grant'}
            disabled={task.isPending}
            description={`将${kind === 'grant' ? '撤销' : '解除'}「${groupName}」中 ${granted} 个成员对「${channelName}」的${text.undoVerb}，包括单独${text.applyVerb}或经其他用户组${text.applyVerb}的${text.undoVerb}。`}
            action={undo}
            onSuccess={refreshGrants}
          />
        )}
      </HStack>
      <ErrorText>{formError(task.error)?.message}</ErrorText>
    </Stack>
  );
}

/** 用户组详情渠道列表中的单行：渠道标识、成员覆盖率与上下文操作按钮。 */
export function GroupChannelRow({
  kind,
  groupId,
  groupName,
  channel,
  catalogChannel,
  channelStatus,
  parentNames,
  members,
}: {
  kind: 'grant' | 'block';
  groupId: string;
  groupName: string;
  channel: { id: string; name: string; enabled: boolean; count: number };
  catalogChannel?: CatalogChannel;
  channelStatus?: ChannelStatus;
  parentNames?: string[];
  members: number;
}) {
  const { task, apply, undo } = useGroupAccess(kind, groupId, channel.id);
  const text = actionText[kind];
  const canApply = members > 0 && channel.count < members;
  const canUndo = channel.count > 0;
  const ring = channel.enabled ? 'bg.panel' : 'bg.subtle';
  const errorMessage = formError(task.error)?.message;

  return (
    <Box
      as="article"
      aria-label={channel.name}
      bg={channel.enabled ? 'bg.panel' : 'bg.subtle'}
      borderTopWidth="1px"
      borderColor="border.muted"
      _first={{ borderTopWidth: '0' }}
      transition="background-color 0.15s ease"
      css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
      _hover={{ bg: 'bg.subtle' }}
    >
      <Grid
        templateColumns={groupChannelColumns}
        templateAreas={groupChannelAreas}
        columnGap="3"
        rowGap="2"
        px="3.5"
        py="2.5"
        alignItems="center"
      >
        <HStack gridArea="channel" gap="2.5" minW="0">
          {catalogChannel && <ChannelIcon channel={catalogChannel} ring={ring} status={channelStatus} />}
          <Stack gap="0.5" minW="0">
            <HStack gap="1.5" minW="0">
              <Text
                fontSize="sm"
                fontWeight="500"
                color={channel.enabled ? textColor : 'fg.muted'}
                truncate
                title={channel.name}
              >
                {channel.name}
              </Text>
              {!channel.enabled && (
                <Badge size="xs" colorPalette="gray" flexShrink="0">
                  已禁用
                </Badge>
              )}
            </HStack>
            {parentNames && parentNames.length > 0 && (
              <Text fontSize="xs" color="fg.subtle" truncate title={`归属聚合：${parentNames.join('、')}`}>
                归属聚合：{parentNames.join('、')}
              </Text>
            )}
          </Stack>
        </HStack>

        <HStack gridArea="count" justify="end" gap="1.5" minW="0">
          <Text as="span" display={{ base: 'inline', sm: 'none' }} fontSize="xs" color="fg.muted">
            {text.done}
          </Text>
          <CoverageIndicator kind={kind} count={channel.count} members={members} />
        </HStack>

        <HStack
          gridArea="actions"
          display={members === 0 ? { base: 'none', sm: 'flex' } : 'flex'}
          justify="end"
          gap="1.5"
          flexWrap="wrap"
        >
          {canApply && (
            <Button
              size="xs"
              variant="outline"
              aria-label={`为「${groupName}」全部成员${text.applyVerb}「${channel.name}」`}
              loading={task.isPending}
              onClick={apply}
            >
              {text.apply}
            </Button>
          )}
          {canUndo && (
            <ConfirmAction
              size="xs"
              label={text.undo}
              danger={kind === 'grant'}
              disabled={task.isPending}
              description={`将${kind === 'grant' ? '撤销' : '解除'}「${groupName}」中 ${channel.count} 个成员对「${channel.name}」的${text.undoVerb}，包括单独${text.applyVerb}或经其他用户组${text.applyVerb}的${text.undoVerb}。`}
              action={undo}
              onSuccess={refreshGrants}
            />
          )}
          {members === 0 && (
            <Text fontSize="xs" color="fg.subtle">
              —
            </Text>
          )}
        </HStack>
      </Grid>
      {errorMessage && (
        <Box px="3.5" pb="2.5">
          <ErrorText>{errorMessage}</ErrorText>
        </Box>
      )}
    </Box>
  );
}

/** 渠道授权弹窗中的用户组分区。 */
export function ChannelGroupAccess({ channelId, channelName }: { channelId: string; channelName: string }) {
  const groups = useQuery(trpc.admin.groups.channelGroups.queryOptions({ channelId }));
  return (
    <Stack gap="3">
      <Text fontSize="sm" fontWeight="500">
        用户组
      </Text>
      <ErrorText>{formError(groups.error)?.message}</ErrorText>
      {groups.isPending ? (
        <Loading />
      ) : (
        groups.data && (
          <>
            {groups.data.map((group) => (
              <Stack key={group.id} gap="2" borderBottomWidth="1px" borderColor="border.muted" pb="3">
                <Text overflowWrap="anywhere">{group.name}</Text>
                <GroupAccessActions
                  groupId={group.id}
                  groupName={group.name}
                  channelId={channelId}
                  channelName={channelName}
                  granted={group.granted}
                  members={group.memberCount}
                />
              </Stack>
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
  );
}

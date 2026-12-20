import { Box, Button, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, CheckCheck, Eye, Settings2 } from 'lucide-react';
import { type MouseEvent, useState } from 'react';

import { ModelLabel } from '../components/brand-icon';
import { IconButton } from '../components/icon-button';
import { ModerationDetail, VerdictBadge } from '../components/moderation-detail';
import { ModerationSettings } from '../components/moderation-settings';
import { ErrorText, Loading, NameAction, PageControls, Title } from '../components/ui';
import { ViewSwitch } from '../components/view-switch';
import { refreshModeration } from '../lib/cache';
import { formError, localDateTime } from '../lib/format';
import { categoryLabels } from '../lib/moderation';
import { textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';

type Filter = 'alerts' | 'all';
const filters = [
  { value: 'alerts', label: '待确认预警' },
  { value: 'all', label: '全部' },
] as const;

const moderationOuterColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 1.15fr) minmax(0, 2.85fr) 72px',
};
const moderationOuterAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const moderationMetricColumns = {
  base: 'minmax(0, 1fr)',
  sm: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(0, 1.55fr) minmax(130px, 1.1fr) 68px',
};

const interactiveTargetSelector = 'button, a, input, label, [role="menuitem"], [role="menu"]';
function isInteractiveTarget(event: MouseEvent) {
  return event.target instanceof Element && Boolean(event.target.closest(interactiveTargetSelector));
}

export default function Moderation() {
  const [filter, setFilter] = useState<Filter>('alerts');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState(false);
  const settings = useQuery(trpc.admin.moderation.settings.queryOptions());
  const list = useQuery(trpc.admin.moderation.list.queryOptions({ filter, page }));
  const acknowledge = useMutation(trpc.admin.moderation.acknowledge.mutationOptions({ onSuccess: refreshModeration }));
  const items = list.data?.items ?? [];
  const alertIds = items
    .filter((item) => (item.verdict === 'suspect' || item.verdict === 'violation') && !item.acknowledgedAt)
    .map((item) => item.id);
  const current = items.find((item) => item.id === selected);
  return (
    <Stack gap="7">
      <Title
        action={
          <Button size="sm" variant="outline" disabled={!settings.data} onClick={() => setEditing(true)}>
            <Settings2 size={16} aria-hidden="true" />
            审核设置
          </Button>
        }
      >
        内容审计
      </Title>
      {editing && settings.data && <ModerationSettings settings={settings.data} onClose={() => setEditing(false)} />}
      {current && <ModerationDetail key={current.id} item={current} onClose={() => setSelected(undefined)} />}
      <HStack justify="space-between" gap="3" flexWrap="wrap">
        <ViewSwitch
          label="筛选"
          items={filters}
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setPage(0);
          }}
        />
        {filter === 'alerts' && alertIds.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            loading={acknowledge.isPending}
            onClick={() => acknowledge.mutate({ ids: alertIds })}
          >
            <CheckCheck size={16} aria-hidden="true" />
            确认本页预警
          </Button>
        )}
      </HStack>
      <ErrorText>{formError(list.error ?? settings.error ?? acknowledge.error)?.message}</ErrorText>
      {list.isPending ? (
        <Loading />
      ) : items.length ? (
        <Stack gap="4">
          <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
            <Grid
              display={{ base: 'none', lg: 'grid' }}
              templateColumns={moderationOuterColumns}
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
              <Text>用户</Text>
              <Grid templateColumns={moderationMetricColumns} columnGap={{ base: '3', xl: '5' }} minW="0">
                <Text>模型与渠道</Text>
                <Text>判定</Text>
                <Text textAlign="end">请求数</Text>
              </Grid>
              <Box />
            </Grid>
            <Box>
              {items.map((item) => {
                const alert = alertIds.includes(item.id);
                const channelText = item.executionChannel
                  ? `${item.entryChannel} → ${item.executionChannel}`
                  : item.entryChannel;
                return (
                  <Box
                    key={item.id}
                    as="article"
                    aria-label={`${item.user.username} ${item.requestedModel}`}
                    bg="bg.panel"
                    borderTopWidth="1px"
                    borderColor="border.muted"
                    _first={{ borderTopWidth: '0' }}
                    transition="background-color 0.15s ease"
                    css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                    _hover={{ bg: 'bg.subtle' }}
                  >
                    <Grid
                      templateColumns={moderationOuterColumns}
                      templateAreas={moderationOuterAreas}
                      columnGap={{ base: '3', xl: '5' }}
                      rowGap="2.5"
                      px={{ base: '3.5', xl: '4' }}
                      py="2.5"
                      alignItems="center"
                      cursor="pointer"
                      onClick={(event) => {
                        if (!isInteractiveTarget(event)) setSelected(item.id);
                      }}
                    >
                      <Stack gridArea="identity" gap="0.5" minW="0">
                        <NameAction
                          aria-haspopup="dialog"
                          alignSelf="start"
                          fontSize="sm"
                          fontWeight="600"
                          color={textColor}
                          onClick={() => setSelected(item.id)}
                        >
                          <Text as="span" truncate>
                            {item.user.username}
                          </Text>
                        </NameAction>
                        <Text fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums" truncate>
                          {localDateTime(item.lastSeenAt)}
                        </Text>
                      </Stack>

                      <Grid
                        gridArea="metrics"
                        templateColumns={moderationMetricColumns}
                        columnGap={{ base: '3', xl: '5' }}
                        rowGap="2"
                        alignItems="center"
                        minW="0"
                      >
                        <Stack gap="0.5" minW="0">
                          <ModelLabel
                            model={item.requestedModel}
                            size={14}
                            fontSize="sm"
                            fontWeight="500"
                            color={textColor}
                            css={{ '& > span': { truncate: true } }}
                          />
                          <Text fontSize="xs" color="fg.muted" truncate title={channelText}>
                            {channelText}
                          </Text>
                        </Stack>

                        <HStack gap="2.5" flexWrap="wrap" minW="0">
                          <VerdictBadge item={item} />
                          {item.category && item.category !== 'none' && (
                            <Text fontSize="xs" color="fg.muted">
                              {categoryLabels[item.category]}
                            </Text>
                          )}
                          {item.acknowledgedAt && (
                            <HStack as="span" gap="1" fontSize="xs" color="fg.subtle">
                              <Check size={12} aria-hidden="true" />
                              <Text as="span">已确认</Text>
                            </HStack>
                          )}
                        </HStack>

                        <HStack justify={{ base: 'start', lg: 'end' }} gap="1.5" minW="0">
                          <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                            请求数
                          </Text>
                          <Text fontSize="sm" fontWeight="500" color={textColor} fontVariantNumeric="tabular-nums">
                            {item.requestCount}
                          </Text>
                        </HStack>
                      </Grid>

                      <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }} gap="1">
                        <IconButton
                          size="sm"
                          variant="ghost"
                          aria-label="查看详情"
                          aria-haspopup="dialog"
                          onClick={() => setSelected(item.id)}
                        >
                          <Eye size={16} aria-hidden="true" />
                        </IconButton>
                        {alert && (
                          <IconButton
                            size="sm"
                            variant="ghost"
                            aria-label="确认预警"
                            disabled={acknowledge.isPending}
                            onClick={() => acknowledge.mutate({ ids: [item.id] })}
                          >
                            <CheckCheck size={16} aria-hidden="true" />
                          </IconButton>
                        )}
                      </HStack>
                    </Grid>
                  </Box>
                );
              })}
            </Box>
          </Box>
          <PageControls page={page} hasMore={list.data?.hasMore ?? false} pending={list.isFetching} onPage={setPage} />
        </Stack>
      ) : (
        <Text py="8" color="fg.muted" fontSize="sm">
          {filter === 'alerts' ? '暂无待确认的预警' : '暂无审计记录'}
        </Text>
      )}
    </Stack>
  );
}

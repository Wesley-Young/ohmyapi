import { Button, Field, HStack, Input, Stack } from '@chakra-ui/react';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { type ChannelType, channelTypeLabels } from '../lib/channels';
import { dateTimeInput, formError } from '../lib/format';
import { emptyRequestFilters, type RequestFilters, type RequestRange, requestRanges } from '../lib/request-filters';
import { trpc } from '../lib/trpc';
import { SelectCombobox } from './combobox';
import { FilterAutocomplete } from './filter-autocomplete';
import { ErrorText, PrimaryButton } from './ui';

const channelTypeShort = {
  api: 'API',
  subscription: '订阅',
  aggregate: '聚合',
} satisfies Record<ChannelType, string>;

const rangeOptions = Object.entries(requestRanges).map(([id, name]) => ({ id, name }));

export function RequestFilterBar({
  applied,
  platform,
  onChange,
}: {
  applied: RequestFilters;
  platform: boolean;
  onChange: (value: RequestFilters) => void;
}) {
  const [model, setModel] = useState(applied.model);
  const [start, setStart] = useState(applied.start);
  const [end, setEnd] = useState(applied.end);
  useEffect(() => setModel(applied.model), [applied.model]);
  useEffect(() => {
    setStart(applied.start);
    setEnd(applied.end);
  }, [applied.start, applied.end]);

  const own = useQuery(trpc.requestFilterOptions.queryOptions(undefined, { enabled: !platform, staleTime: 0 }));
  const all = useQuery(trpc.admin.requestFilterOptions.queryOptions(undefined, { enabled: platform, staleTime: 0 }));
  const userOptions = useMemo(
    () => (all.data?.users ?? []).map((u) => ({ id: u.id, name: u.name, recentCount: u.recentCount })),
    [all.data?.users],
  );
  const channelOptions = useMemo(
    () =>
      (all.data?.channels ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        meta: channelTypeLabels[c.type],
        keywords: [channelTypeLabels[c.type], channelTypeShort[c.type], c.type],
        recentCount: c.recentCount,
      })),
    [all.data?.channels],
  );
  const executionChannelOptions = useMemo(
    () =>
      (all.data?.executionChannels ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        meta: channelTypeLabels[c.type],
        keywords: [channelTypeLabels[c.type], channelTypeShort[c.type], c.type],
        recentCount: c.recentCount,
      })),
    [all.data?.executionChannels],
  );
  const apiKeyOptions = useMemo(() => own.data ?? [], [own.data]);
  const set = <K extends keyof RequestFilters>(key: K, value: RequestFilters[K]) =>
    onChange({ ...applied, [key]: value });
  const chips = [
    {
      key: 'range',
      label: '时间',
      value:
        applied.range === 'custom'
          ? `${applied.start} 至 ${applied.end}`
          : applied.range !== 'all'
            ? requestRanges[applied.range]
            : '',
    },
    { key: 'model', label: '模型', value: applied.model },
    ...(
      [
        ['userId', '用户', all.data?.users],
        ['channelId', '入口渠道', all.data?.channels],
        ['executionChannelId', '执行渠道', all.data?.executionChannels],
        ['apiKeyId', 'API Key', own.data],
      ] as const
    ).map(([key, label, options]) => ({
      key,
      label,
      value: applied[key] ? (options?.find((o) => o.id === applied[key])?.name ?? (options ? '已失效' : '…')) : '',
    })),
  ] as const;
  const active = chips.filter((chip) => chip.value);
  return (
    <Stack gap="3">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onChange({ ...applied, model: model.trim(), start, end });
        }}
      >
        <HStack
          align="end"
          gap="3"
          flexWrap="wrap"
          css={{ '& > [data-scope="field"], & > [data-scope="combobox"]': { flex: '1 1 145px', minWidth: 0 } }}
        >
          <SelectCombobox
            size="sm"
            label="时间范围"
            options={rangeOptions}
            value={applied.range}
            onChange={(v) => {
              const range = v as RequestRange;
              const today = dateTimeInput(new Date().toISOString()).slice(0, 10);
              onChange({
                ...applied,
                range,
                start: range === 'custom' ? today : '',
                end: range === 'custom' ? today : '',
              });
            }}
          />
          {applied.range === 'custom' && (
            <>
              <Field.Root>
                <Field.Label>开始日期</Field.Label>
                <Input
                  type="date"
                  size="sm"
                  required
                  max={end || undefined}
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </Field.Root>
              <Field.Root>
                <Field.Label>结束日期</Field.Label>
                <Input
                  type="date"
                  size="sm"
                  required
                  min={start || undefined}
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </Field.Root>
            </>
          )}
          <Field.Root>
            <Field.Label>模型</Field.Label>
            <Input
              type="search"
              size="sm"
              placeholder="输入模型名称"
              maxLength={256}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </Field.Root>
          {platform ? (
            <>
              <FilterAutocomplete
                label="用户"
                placeholder="搜索用户…"
                emptyText="没有匹配的用户"
                storageKey="ohmyapi:filter-recent:user"
                value={applied.userId}
                options={userOptions}
                loading={all.isPending}
                onChange={(v) => set('userId', v)}
              />
              <FilterAutocomplete
                label="入口渠道"
                placeholder="搜索入口渠道…"
                emptyText="没有匹配的入口渠道"
                storageKey="ohmyapi:filter-recent:channel"
                value={applied.channelId}
                options={channelOptions}
                loading={all.isPending}
                onChange={(v) => set('channelId', v)}
              />
              <FilterAutocomplete
                label="执行渠道"
                placeholder="搜索执行渠道…"
                emptyText="没有匹配的执行渠道"
                storageKey="ohmyapi:filter-recent:execution-channel"
                value={applied.executionChannelId}
                options={executionChannelOptions}
                loading={all.isPending}
                onChange={(v) => set('executionChannelId', v)}
              />
            </>
          ) : (
            <SelectCombobox
              size="sm"
              label="API Key"
              placeholder="全部"
              emptyText="没有匹配的 API Key"
              clearable
              loading={own.isPending}
              options={apiKeyOptions}
              value={applied.apiKeyId}
              onChange={(v) => set('apiKeyId', v)}
            />
          )}

          <HStack gap="1">
            <PrimaryButton type="submit" size="sm">
              查询
            </PrimaryButton>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => {
                setModel('');
                setStart('');
                setEnd('');
                onChange({ ...emptyRequestFilters, section: applied.section });
              }}
            >
              重置
            </Button>
          </HStack>
        </HStack>
      </form>
      <ErrorText>{formError(platform ? all.error : own.error)?.message}</ErrorText>
      {active.length > 0 && (
        <HStack flexWrap="wrap" gap="2">
          {active.map(({ key, label, value }) => (
            <Button
              key={key}
              size="xs"
              variant="subtle"
              maxW="full"
              whiteSpace="normal"
              h="auto"
              py="1"
              aria-label={`移除${label}筛选`}
              onClick={() =>
                onChange({
                  ...applied,
                  [key]: emptyRequestFilters[key],
                  ...(key === 'range' ? { start: '', end: '' } : {}),
                })
              }
            >
              {label}：{value}
              <X size={12} />
            </Button>
          ))}
        </HStack>
      )}
    </Stack>
  );
}

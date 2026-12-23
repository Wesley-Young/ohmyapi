import { Box, Button, Checkbox, Field, Grid, HStack, Input, Stack, Text } from '@chakra-ui/react';
import { Plus, X } from 'lucide-react';

import type { CatalogChannel } from '../lib/channels';
import { ChannelMultiplierField } from './channel-form-layout';
import { SelectCombobox } from './combobox';
import { IconButton } from './icon-button';
import { FormInput } from './ui';
import { ViewSwitch } from './view-switch';

export type ChannelPublishMode = 'none' | 'attach' | 'create';

export type AggregateAttachmentDraft = {
  channelId: string;
  priority: string;
  weight: string;
};

export type CreateAggregateDraft = {
  name: string;
  description: string;
  isPublic: boolean;
  pricingMode: 'passthrough' | 'unified';
  multiplier: string;
};

const attachmentColumns = { base: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) 5rem 5rem auto' };

/** 新建普通渠道时的聚合编排设置：不加入聚合、加入一个或多个已有聚合、或同时创建 1:1 对外聚合。 */
export function ChannelPublish({
  mode,
  onModeChange,
  aggregates,
  attachments,
  onAttachmentsChange,
  createAggregate,
  onCreateAggregateChange,
  upstreamName,
  existingChannelNames,
  disabled,
}: {
  mode: ChannelPublishMode;
  onModeChange: (mode: ChannelPublishMode) => void;
  aggregates: readonly CatalogChannel[];
  attachments: readonly AggregateAttachmentDraft[];
  onAttachmentsChange: (next: AggregateAttachmentDraft[]) => void;
  createAggregate: CreateAggregateDraft;
  onCreateAggregateChange: (next: CreateAggregateDraft) => void;
  upstreamName: string;
  existingChannelNames: ReadonlySet<string>;
  disabled: boolean;
}) {
  const modeItems: { value: ChannelPublishMode; label: string }[] = [
    { value: 'none', label: '不加入聚合' },
    ...(aggregates.length > 0 ? [{ value: 'attach' as const, label: '加入已有聚合' }] : []),
    { value: 'create', label: '同时创建聚合' },
  ];

  const selectedIds = new Set(attachments.map((item) => item.channelId).filter(Boolean));
  const remainingAggregates = aggregates.filter((channel) => !selectedIds.has(channel.id));

  const trimmedAggName = createAggregate.name.trim();
  const trimmedUpstreamName = upstreamName.trim();
  const aggNameError =
    mode !== 'create'
      ? undefined
      : trimmedAggName && trimmedAggName === trimmedUpstreamName
        ? '不能与上游渠道重名'
        : trimmedAggName && existingChannelNames.has(trimmedAggName)
          ? '聚合渠道名称已存在'
          : undefined;

  const updateAttachment = (index: number, patch: Partial<AggregateAttachmentDraft>) =>
    onAttachmentsChange(attachments.map((item, i) => (i === index ? { ...item, ...patch } : item)));

  const removeAttachment = (index: number) => {
    const next = attachments.filter((_, i) => i !== index);
    if (!next.length) {
      onAttachmentsChange([]);
      onModeChange('none');
      return;
    }
    onAttachmentsChange(next);
  };

  return (
    <Stack gap="3" borderWidth="1px" borderColor="border" borderRadius="lg" p="3.5">
      <Field.Root>
        <Field.Label>对外发布</Field.Label>
        <ViewSwitch
          label="对外发布方式"
          items={modeItems}
          value={mode}
          disabled={disabled}
          onChange={(next) => {
            if (next === 'attach' && !attachments.length && aggregates.length > 0) {
              onAttachmentsChange([{ channelId: aggregates[0].id, priority: '0', weight: '1' }]);
            }
            onModeChange(next);
          }}
        />
      </Field.Root>

      {mode === 'attach' && (
        <Stack gap="3">
          {attachments.map((item, index) => {
            const options = aggregates
              .filter((channel) => channel.id === item.channelId || !selectedIds.has(channel.id))
              .map((channel) => ({ id: channel.id, name: channel.name }));
            const missingTarget = !item.channelId;
            return (
              <Grid
                // biome-ignore lint/suspicious/noArrayIndexKey: 挂载草稿按顺序编辑，允许切换同一行的目标聚合
                key={index}
                gap="2.5"
                templateColumns={attachmentColumns}
                alignItems="end"
              >
                <Box minW="0" data-channel-error={missingTarget ? '请选择聚合渠道' : undefined}>
                  <SelectCombobox
                    size="sm"
                    label="聚合渠道"
                    labelFontSize="xs"
                    labelColor="fg.muted"
                    disabled={disabled}
                    required
                    value={item.channelId}
                    options={options}
                    onChange={(channelId) => updateAttachment(index, { channelId })}
                  />
                </Box>
                <Field.Root>
                  <Field.Label fontSize="xs" color="fg.muted">
                    优先级
                  </Field.Label>
                  <Input
                    size="sm"
                    type="number"
                    min={0}
                    max={1000}
                    required
                    value={item.priority}
                    onChange={(event) => updateAttachment(index, { priority: event.target.value })}
                  />
                </Field.Root>
                <Field.Root>
                  <Field.Label fontSize="xs" color="fg.muted">
                    权重
                  </Field.Label>
                  <Input
                    size="sm"
                    type="number"
                    min={1}
                    max={1000}
                    required
                    value={item.weight}
                    onChange={(event) => updateAttachment(index, { weight: event.target.value })}
                  />
                </Field.Root>
                <IconButton
                  type="button"
                  aria-label="移除目标聚合渠道"
                  size="sm"
                  variant="ghost"
                  color="fg.muted"
                  disabled={disabled}
                  onClick={() => removeAttachment(index)}
                >
                  <X size={14} aria-hidden="true" />
                </IconButton>
              </Grid>
            );
          })}
          {remainingAggregates.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              alignSelf="start"
              disabled={disabled}
              onClick={() =>
                onAttachmentsChange([
                  ...attachments,
                  { channelId: remainingAggregates[0].id, priority: '0', weight: '1' },
                ])
              }
            >
              <Plus size={14} aria-hidden="true" />
              添加聚合
            </Button>
          )}
          <Text fontSize="xs" color="fg.muted">
            上游渠道将自动设为非公开
          </Text>
        </Stack>
      )}

      {mode === 'create' && (
        <Stack gap="3">
          <FormInput
            label="聚合渠道名称"
            value={createAggregate.name}
            onChange={(event) => onCreateAggregateChange({ ...createAggregate, name: event.target.value })}
            required
            maxLength={128}
            error={aggNameError}
            data-channel-error={aggNameError}
          />
          <FormInput
            label="描述"
            value={createAggregate.description}
            onChange={(event) => onCreateAggregateChange({ ...createAggregate, description: event.target.value })}
            maxLength={500}
            placeholder="面向用户展示"
          />
          <HStack gap="4" flexWrap="wrap" align="center" justify="space-between">
            <Field.Root w="auto">
              <Field.Label fontSize="xs" color="fg.muted">
                计费模式
              </Field.Label>
              <ViewSwitch
                label="聚合计费模式"
                value={createAggregate.pricingMode}
                disabled={disabled}
                items={[
                  { value: 'passthrough', label: '透传倍率' },
                  { value: 'unified', label: '统一倍率' },
                ]}
                onChange={(pricingMode) => onCreateAggregateChange({ ...createAggregate, pricingMode })}
              />
            </Field.Root>
            <Checkbox.Root
              pt={{ base: '0', sm: '5' }}
              checked={createAggregate.isPublic}
              disabled={disabled}
              onCheckedChange={(event) =>
                onCreateAggregateChange({ ...createAggregate, isPublic: event.checked === true })
              }
            >
              <Checkbox.HiddenInput />
              <Checkbox.Control />
              <Checkbox.Label fontSize="sm">公开聚合渠道</Checkbox.Label>
            </Checkbox.Root>
          </HStack>
          {createAggregate.pricingMode === 'unified' && (
            <ChannelMultiplierField
              overall
              value={createAggregate.multiplier}
              onChange={(multiplier) => onCreateAggregateChange({ ...createAggregate, multiplier })}
            />
          )}
          <Text fontSize="xs" color="fg.muted">
            上游渠道将保持非公开
          </Text>
        </Stack>
      )}
    </Stack>
  );
}

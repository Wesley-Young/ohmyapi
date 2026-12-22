import { Box, Checkbox, Field, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { Check } from 'lucide-react';

import {
  type ChannelType,
  channelTypeLabels,
  type ResponsesRequestCompression,
  type ResponsesWebsocketMode,
  responsesRequestCompressionLabels,
  responsesWebsocketModeLabels,
} from '../lib/channels';
import { type Endpoint, endpointProtocolNames } from '../lib/endpoints';
import { subscriptionProviderLabels } from '../lib/subscription';
import { AggregateEndpointsList } from './channel-form-aggregate';
import { ChannelDisclosure, ChannelVisibility } from './channel-form-layout';
import type { CatalogChannelItem, ChannelTemplateChoice } from './channel-form-state';
import { ChannelIcon } from './channel-icon';
import { SelectCombobox } from './combobox';
import { FormInput } from './ui';
import { ViewSwitch } from './view-switch';

function EndpointFields({
  value,
  onChange,
  options,
}: {
  value: Endpoint[];
  onChange: (value: Endpoint[]) => void;
  options: readonly Endpoint[];
}) {
  return (
    <HStack gap="2" flexWrap="wrap">
      {options.map((endpoint) => (
        <Checkbox.Root
          key={endpoint}
          borderWidth="1px"
          borderColor="border"
          borderRadius="lg"
          px="3"
          py="2"
          checked={value.includes(endpoint)}
          onCheckedChange={(e) =>
            onChange(e.checked === true ? [...value, endpoint] : value.filter((item) => item !== endpoint))
          }
        >
          <Checkbox.HiddenInput data-channel-error={!value.length ? '请选择至少一个端点' : undefined} />
          <Checkbox.Control />
          <Checkbox.Label title={endpoint} fontSize="sm">
            {endpointProtocolNames[endpoint]}
          </Checkbox.Label>
        </Checkbox.Root>
      ))}
    </HStack>
  );
}

/** 从模板复制或快捷添加子渠道时的模板摘要与切换栏。 */
export function ChannelTemplateBanner({
  activeTemplate,
  availableCount,
  templateChoices,
  busy,
  onSelectTemplate,
}: {
  activeTemplate: CatalogChannelItem;
  availableCount: number;
  templateChoices: readonly ChannelTemplateChoice[];
  busy: boolean;
  onSelectTemplate: (choice: ChannelTemplateChoice) => void;
}) {
  return (
    <Stack gap="2.5" bg="bg.subtle" borderWidth="1px" borderColor="border" borderRadius="lg" px="3.5" py="3">
      <HStack gap="2" minW="0" flexWrap="wrap">
        <ChannelIcon channel={activeTemplate} ring="bg.subtle" />
        <Text fontSize="sm" fontWeight="500">
          {activeTemplate.subscription
            ? subscriptionProviderLabels[activeTemplate.subscription.provider]
            : channelTypeLabels[activeTemplate.type]}
        </Text>
        <Text fontSize="xs" color="fg.muted" minW="0">
          已复用「{activeTemplate.name}」的 {availableCount} 个模型、端点及运行配置
        </Text>
      </HStack>
      {templateChoices.length > 1 && (
        <HStack gap="2" align="center">
          <Text fontSize="xs" color="fg.muted" flexShrink="0">
            配置模板
          </Text>
          <SelectCombobox
            size="xs"
            maxW="240px"
            label="选择配置模板"
            hideLabel
            disabled={busy}
            value={activeTemplate.id}
            options={templateChoices.map(({ channel }) => ({
              id: channel.id,
              name: `${channel.name} (${channel.subscription ? subscriptionProviderLabels[channel.subscription.provider] : channelTypeLabels[channel.type]})`,
            }))}
            onChange={(nextId) => {
              const choice = templateChoices.find((item) => item.channel.id === nextId);
              if (choice) onSelectTemplate(choice);
            }}
          />
        </HStack>
      )}
    </Stack>
  );
}

/** 连续添加模式下的已添加提示条。 */
export function ChannelCreatedBanner({ createdNames }: { createdNames: readonly string[] }) {
  if (!createdNames.length) return null;
  return (
    <HStack
      gap="2"
      px="3.5"
      py="2.5"
      borderWidth="1px"
      borderColor="border"
      bg="bg.subtle"
      borderRadius="lg"
      fontSize="sm"
      role="status"
    >
      <Check size={15} aria-hidden="true" style={{ flexShrink: 0, color: 'var(--chakra-colors-green-600)' }} />
      <Text>
        已添加 {createdNames.length} 个渠道（最近：{createdNames[createdNames.length - 1]}），可继续添加下一个
      </Text>
    </HStack>
  );
}

/** 普通渠道共享的代理地址输入项。 */
export function ChannelProxyField({
  value,
  onChange,
  error,
  inheritedFromTemplate,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string;
  inheritedFromTemplate: boolean;
}) {
  return (
    <FormInput
      label="代理地址"
      type="url"
      autoComplete="off"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder="http://user:password@host:port"
      maxLength={4096}
      error={error}
      helper={
        inheritedFromTemplate
          ? '已沿用模板代理，如需独立代理请修改或留空直连。'
          : '支持 HTTP(S) 及用户名密码认证，留空直连。'
      }
    />
  );
}

/** 端点支持与 Responses 传输选项区块。 */
export function ChannelEndpointsSection({
  type,
  fromTemplate,
  selectedEndpoints,
  scopes,
  endpointOptions,
  onScopesChange,
  supportsResponsesWs,
  responsesWebsocketMode,
  onResponsesWebsocketModeChange,
  supportsResponsesCompression,
  responsesRequestCompression,
  onResponsesRequestCompressionChange,
  busy,
}: {
  type: ChannelType;
  fromTemplate: boolean;
  selectedEndpoints: readonly Endpoint[];
  scopes: Endpoint[];
  endpointOptions: readonly Endpoint[];
  onScopesChange: (next: Endpoint[]) => void;
  supportsResponsesWs: boolean;
  responsesWebsocketMode: ResponsesWebsocketMode;
  onResponsesWebsocketModeChange: (value: ResponsesWebsocketMode) => void;
  supportsResponsesCompression: boolean;
  responsesRequestCompression: ResponsesRequestCompression;
  onResponsesRequestCompressionChange: (value: ResponsesRequestCompression) => void;
  busy: boolean;
}) {
  return (
    <>
      <ChannelDisclosure
        title="支持端点"
        summary={
          type === 'aggregate' ? `从子渠道继承 ${selectedEndpoints.length} 项` : `已选 ${selectedEndpoints.length} 项`
        }
        defaultOpen={!fromTemplate}
      >
        {type === 'aggregate' ? (
          <AggregateEndpointsList endpoints={selectedEndpoints} />
        ) : (
          <EndpointFields value={scopes} onChange={onScopesChange} options={endpointOptions} />
        )}
      </ChannelDisclosure>
      {supportsResponsesWs && (
        <Field.Root>
          <Field.Label>Responses WebSocket</Field.Label>
          <ViewSwitch
            label="Responses WebSocket"
            items={(['off', 'passthrough'] as const).map((value) => ({
              value,
              label: responsesWebsocketModeLabels[value],
            }))}
            value={responsesWebsocketMode}
            disabled={busy}
            onChange={onResponsesWebsocketModeChange}
          />
        </Field.Root>
      )}
      {supportsResponsesCompression && (
        <Field.Root>
          <Field.Label>Responses 请求压缩</Field.Label>
          <ViewSwitch
            label="Responses 请求压缩"
            items={(['off', 'zstd'] as const).map((value) => ({
              value,
              label: responsesRequestCompressionLabels[value],
            }))}
            value={responsesRequestCompression}
            disabled={busy}
            onChange={onResponsesRequestCompressionChange}
          />
        </Field.Root>
      )}
    </>
  );
}

/** 运行参数、访问权限与内容审计区块。 */
export function ChannelPolicySection({
  type,
  timeout,
  onTimeoutChange,
  maximum,
  onMaximumChange,
  channelMaximum,
  onChannelMaximumChange,
  isPublic,
  onIsPublicChange,
  busy,
  auditSummary,
  samplePercent,
  onSamplePercentChange,
  samplePpm,
  dailyFloor,
  onDailyFloorChange,
  includeOutput,
  onIncludeOutputChange,
}: {
  type: ChannelType;
  timeout: string;
  onTimeoutChange: (value: string) => void;
  maximum: string;
  onMaximumChange: (value: string) => void;
  channelMaximum: string;
  onChannelMaximumChange: (value: string) => void;
  isPublic: boolean;
  onIsPublicChange: (value: boolean) => void;
  busy: boolean;
  auditSummary: string;
  samplePercent: string;
  onSamplePercentChange: (value: string) => void;
  samplePpm: number | undefined;
  dailyFloor: string;
  onDailyFloorChange: (value: string) => void;
  includeOutput: boolean;
  onIncludeOutputChange: (value: boolean) => void;
}) {
  return (
    <Stack gap="5">
      <Text as="h3" fontWeight="600">
        请求设置
      </Text>
      <Grid gap="4" templateColumns={{ base: 'minmax(0,1fr)', sm: 'repeat(2,minmax(0,1fr))' }}>
        <FormInput
          label="超时（毫秒）"
          value={timeout}
          type="number"
          min={100}
          max={600000}
          onChange={(e) => onTimeoutChange(e.target.value)}
          required
        />
        {type === 'subscription' && (
          <FormInput
            label="并发上限"
            type="number"
            value={maximum}
            onChange={(e) => onMaximumChange(e.target.value)}
            min={1}
            max={100}
            required
          />
        )}
        {type === 'api' && (
          <FormInput
            label="并发上限"
            type="number"
            value={channelMaximum}
            onChange={(e) => onChannelMaximumChange(e.target.value)}
            min={1}
            max={1000}
            placeholder="不限"
            helper="留空不限，最多 1000"
          />
        )}
      </Grid>

      <Box borderTopWidth="1px" pt="4">
        <ChannelVisibility isPublic={isPublic} onChange={onIsPublicChange} disabled={busy} />
      </Box>
      <ChannelDisclosure title="内容审计" summary={auditSummary}>
        <Stack gap="4">
          <FormInput
            label="抽样比例（%）"
            data-channel-error={samplePpm === undefined ? '请输入有效的抽样比例' : undefined}
            value={samplePercent}
            inputMode="decimal"
            onChange={(e) => onSamplePercentChange(e.target.value)}
            required
            error={samplePpm === undefined ? '请输入 0–100，最多四位小数' : undefined}
            helper="按 session 抽样送审，0 表示不按比例抽样"
          />
          <FormInput
            label="每用户每天保底"
            type="number"
            value={dailyFloor}
            onChange={(e) => onDailyFloorChange(e.target.value)}
            min={0}
            max={100}
            required
            helper="用户当天审计的 session 少于此数时，抽取其后续会话；0 表示不保底"
          />
          <Checkbox.Root checked={includeOutput} onCheckedChange={(e) => onIncludeOutputChange(e.checked === true)}>
            <Checkbox.HiddenInput />
            <Checkbox.Control />
            <Checkbox.Label>送审内容包含模型输出</Checkbox.Label>
          </Checkbox.Root>
        </Stack>
      </ChannelDisclosure>
    </Stack>
  );
}

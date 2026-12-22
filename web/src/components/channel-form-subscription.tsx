import { Field, HStack, Text } from '@chakra-ui/react';

import {
  isSubscriptionProvider,
  type SubscriptionCapabilities,
  type SubscriptionProvider,
  subscriptionProviderLabels,
} from '../lib/subscription';
import { ProviderIcon } from './brand-icon';
import type { CatalogChannelItem } from './channel-form-state';
import { SelectCombobox } from './combobox';
import { SubscriptionAccess, type SubscriptionAccessMode } from './subscription-access';
import { ErrorText } from './ui';
import { ViewSwitch } from './view-switch';

const subscriptionPlatforms = Object.keys(subscriptionProviderLabels)
  .filter(isSubscriptionProvider)
  .map((value) => ({
    value,
    label: (
      <HStack as="span" gap="1">
        <ProviderIcon provider={value} size={14} />
        {subscriptionProviderLabels[value]}
      </HStack>
    ),
  }));

/** 订阅渠道接入配置区块：账号/平台选择、模板复用、OAuth 或凭据接入。 */
export function SubscriptionChannelSection({
  initialSubscription,
  editing,
  fromTemplate,
  busy,
  provider,
  capabilities,
  onProviderChange,
  reusableTemplates,
  pickedTemplateId,
  pickedTemplate,
  availableCount,
  onPickTemplate,
  mode,
  onModeChange,
  credentials,
  onCredentialsChange,
  callback,
  onCallbackChange,
  oauthUrl,
  oauthPending,
  oauthError,
  onStartOAuth,
}: {
  initialSubscription?: CatalogChannelItem['subscription'];
  editing: boolean;
  fromTemplate: boolean;
  busy: boolean;
  provider: SubscriptionProvider;
  capabilities: SubscriptionCapabilities;
  onProviderChange: (provider: SubscriptionProvider) => void;
  reusableTemplates: readonly CatalogChannelItem[];
  pickedTemplateId: string;
  pickedTemplate?: CatalogChannelItem;
  availableCount: number;
  onPickTemplate: (id: string) => void;
  mode: SubscriptionAccessMode;
  onModeChange: (mode: SubscriptionAccessMode) => void;
  credentials: string;
  onCredentialsChange: (value: string) => void;
  callback: string;
  onCallbackChange: (value: string) => void;
  oauthUrl?: string;
  oauthPending: boolean;
  oauthError?: string;
  onStartOAuth: () => void;
}) {
  return (
    <>
      {initialSubscription ? (
        <Field.Root>
          <Field.Label>订阅账号</Field.Label>
          <HStack borderWidth="1px" borderRadius="lg" p="3" w="full">
            <ProviderIcon provider={provider} />
            <Text fontWeight="500">{subscriptionProviderLabels[provider]}</Text>
            {initialSubscription.email && (
              <Text fontSize="sm" overflowWrap="anywhere" minW="0" color="fg.muted">
                {initialSubscription.email}
              </Text>
            )}
          </HStack>
        </Field.Root>
      ) : !fromTemplate ? (
        <Field.Root
          css={{
            '& [data-scope=segment-group][data-part=root]': {
              display: { base: 'grid', sm: 'inline-flex' },
              gridTemplateColumns: 'repeat(2, auto)',
              borderRadius: { base: 'xl', sm: 'full' },
            },
            '& [data-scope=segment-group][data-part=item]': { px: { base: '2', sm: '4' } },
          }}
        >
          <Field.Label>订阅平台</Field.Label>
          <ViewSwitch
            label="订阅平台"
            items={subscriptionPlatforms}
            value={provider}
            disabled={editing || busy}
            onChange={onProviderChange}
          />
        </Field.Root>
      ) : null}
      {!editing && !fromTemplate && reusableTemplates.length > 0 && (
        <SelectCombobox
          label="复用已有配置（可选）"
          placeholder="不复用（使用默认配置）"
          clearable
          disabled={busy}
          value={pickedTemplateId}
          options={reusableTemplates.map((channel) => ({
            id: channel.id,
            name: channel.name,
            description: channel.subscription?.email ?? undefined,
          }))}
          helper={
            pickedTemplate
              ? `已预填「${pickedTemplate.name}」的 ${availableCount} 个模型、端点、代理及运行配置`
              : undefined
          }
          onChange={onPickTemplate}
        />
      )}
      <SubscriptionAccess
        provider={provider}
        capabilities={capabilities}
        editing={editing}
        busy={busy}
        mode={mode}
        onModeChange={onModeChange}
        credentials={credentials}
        onCredentialsChange={onCredentialsChange}
        callback={callback}
        onCallbackChange={onCallbackChange}
        oauthUrl={oauthUrl}
        oauthPending={oauthPending}
        onStartOAuth={onStartOAuth}
      />
      <ErrorText>{oauthError}</ErrorText>
    </>
  );
}

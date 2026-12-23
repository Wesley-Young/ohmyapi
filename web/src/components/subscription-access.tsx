import { Button, Field, Link, Stack, Text, Textarea } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { RefreshCw } from 'lucide-react';

import { formError, localDateTime } from '../lib/format';
import {
  type SubscriptionCapabilities,
  type SubscriptionProvider,
  subscriptionAccessHints,
  subscriptionApiKeyLabels,
  subscriptionProviderLabels,
} from '../lib/subscription';
import { brandColor } from '../lib/theme';
import { ProviderIcon } from './brand-icon';
import { OpenAIResetCredits } from './openai-reset-credits';
import { ErrorText, FormInput } from './ui';
import { ViewSwitch } from './view-switch';

type Channel = RouterOutputs['admin']['catalog']['list']['channels'][number];
export type SubscriptionAccessMode = 'oauth' | 'import';

const accessModes = [
  { value: 'oauth', label: 'OAuth 授权' },
  { value: 'import', label: '导入凭据' },
] as const satisfies readonly { value: SubscriptionAccessMode; label: string }[];

/** 已接入订阅账号的令牌状态、手动刷新与重置卡。 */
export function SubscriptionAccount({
  channel,
  subscription,
  capabilities,
  refreshing,
  refreshError,
  onRefresh,
  onResetCreditBusyChange,
}: {
  channel: Channel;
  subscription: NonNullable<Channel['subscription']>;
  capabilities: SubscriptionCapabilities;
  refreshing: boolean;
  refreshError: unknown;
  onRefresh: () => void;
  onResetCreditBusyChange: (busy: boolean) => void;
}) {
  if (!subscription.expiresAt) return null;
  return (
    <Stack gap="3">
      <Text fontSize="sm" color="fg.muted">
        令牌有效期至 {localDateTime(subscription.expiresAt)}，到期前自动刷新
      </Text>
      <Button
        type="button"
        variant="outline"
        size="sm"
        alignSelf="start"
        disabled={!channel.enabled}
        loading={refreshing}
        onClick={onRefresh}
      >
        <RefreshCw size={16} aria-hidden="true" />
        刷新令牌
      </Button>
      <ErrorText>{formError(refreshError)?.message}</ErrorText>
      {capabilities.supportsResetCredits && (
        <OpenAIResetCredits
          channelId={channel.id}
          channelName={channel.name}
          enabled={channel.enabled && !subscription.errorCode}
          onBusyChange={onResetCreditBusyChange}
        />
      )}
    </Stack>
  );
}

/** 订阅账号的接入方式：OAuth 授权回调或导入凭据。 */
export function SubscriptionAccess({
  provider,
  capabilities,
  editing,
  busy,
  mode,
  onModeChange,
  credentials,
  onCredentialsChange,
  callback,
  onCallbackChange,
  oauthUrl,
  oauthPending,
  onStartOAuth,
}: {
  provider: SubscriptionProvider;
  capabilities: SubscriptionCapabilities;
  editing: boolean;
  busy: boolean;
  mode: SubscriptionAccessMode;
  onModeChange: (mode: SubscriptionAccessMode) => void;
  credentials: string;
  onCredentialsChange: (value: string) => void;
  callback: string;
  onCallbackChange: (value: string) => void;
  oauthUrl?: string;
  oauthPending: boolean;
  onStartOAuth: () => void;
}) {
  if (capabilities.authKind === 'api_key')
    return (
      <FormInput
        label={subscriptionApiKeyLabels[provider] ?? 'API Key'}
        placeholder={editing ? '留空保持不变' : undefined}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        required={!editing}
        maxLength={4096}
        disabled={busy}
        value={credentials}
        onChange={(event) => onCredentialsChange(event.target.value)}
      />
    );
  const hints = subscriptionAccessHints[provider];
  return (
    <>
      <Field.Root>
        <Field.Label>接入方式</Field.Label>
        <ViewSwitch label="接入方式" items={accessModes} value={mode} disabled={busy} onChange={onModeChange} />
      </Field.Root>
      {mode === 'import' ? (
        <Field.Root>
          <Field.Label>账号凭据</Field.Label>
          <Textarea
            aria-label="账号凭据"
            placeholder={editing ? '留空保持不变' : undefined}
            value={credentials}
            onChange={(e) => onCredentialsChange(e.target.value)}
            rows={7}
            maxLength={60000}
            required={!editing}
            autoComplete="off"
            spellCheck={false}
          />
          {hints?.credentials && <Field.HelperText>{hints.credentials}</Field.HelperText>}
        </Field.Root>
      ) : (
        <Stack gap="3">
          <Button type="button" variant="outline" onClick={onStartOAuth} loading={oauthPending} disabled={busy}>
            <ProviderIcon provider={provider} />
            生成授权链接
          </Button>
          {oauthUrl && (
            <>
              <Link href={oauthUrl} target="_blank" rel="noreferrer" color={brandColor}>
                打开 {subscriptionProviderLabels[provider]} 授权页面
              </Link>
              <Text fontSize="sm" color="fg.muted">
                授权后将跳转到 {hints?.callback ?? '回调地址'}，即使无法访问，也请复制完整 URL 粘贴到下方。
              </Text>
            </>
          )}
          <FormInput
            label="授权回调地址"
            placeholder={editing ? '留空保持不变' : undefined}
            value={callback}
            onChange={(e) => onCallbackChange(e.target.value)}
            type="url"
            required={!editing || Boolean(oauthUrl)}
            autoComplete="off"
            maxLength={8192}
            spellCheck={false}
          />
        </Stack>
      )}
    </>
  );
}

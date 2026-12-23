import type { RouterOutputs } from '@ohmyapi/daemon/trpc';

/** 订阅平台，与后端定义保持一致。 */
export type SubscriptionProvider = NonNullable<
  RouterOutputs['admin']['catalog']['list']['channels'][number]['subscription']
>['provider'];

export type SubscriptionCapabilitiesMap = RouterOutputs['admin']['catalog']['list']['subscriptionCapabilities'];
export type SubscriptionCapabilities = SubscriptionCapabilitiesMap[SubscriptionProvider];

export const subscriptionProviderLabels = {
  openai: 'OpenAI',
  claude: 'Claude',
  zhipu: '智谱',
  antigravity: 'Antigravity',
} satisfies Record<SubscriptionProvider, string>;

/** 订阅授权的回调地址与凭据导入说明。 */
export const subscriptionAccessHints: Partial<Record<SubscriptionProvider, { callback: string; credentials: string }>> =
  {
    openai: { callback: 'localhost:1455/auth/callback', credentials: '粘贴 ~/.codex/auth.json 内容' },
    claude: {
      callback: 'localhost:54545/callback',
      credentials: '粘贴 CPA Claude 或 claudeAiOauth JSON',
    },
    antigravity: {
      callback: 'localhost:51121/oauth-callback',
      credentials: '粘贴 CPA Antigravity JSON（需含 refresh_token）',
    },
  };

/** 静态 API Key 订阅平台的输入标签。 */
export const subscriptionApiKeyLabels: Partial<Record<SubscriptionProvider, string>> = {
  zhipu: 'GLM Coding Plan API Key',
};

/** 周期用量详情中的平台补充说明。 */
export const subscriptionCycleNotes: Partial<Record<SubscriptionProvider, string>> = {
  antigravity: '5h/7d 额度仅统计 Gemini；Claude、GPT-OSS 等第三方模型不计入额度比例，但费用计入上方合计。',
};

export const isSubscriptionProvider = (value: string): value is SubscriptionProvider =>
  Object.hasOwn(subscriptionProviderLabels, value);

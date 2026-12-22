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
    openai: { callback: 'localhost:1455/auth/callback', credentials: '粘贴 ~/.codex/auth.json 文件内容' },
    claude: {
      callback: 'localhost:54545/callback',
      credentials: '粘贴 CPA Claude 凭据或 claudeAiOauth JSON；缺少账号 ID 时通过出站代理查询',
    },
    antigravity: {
      callback: 'localhost:51121/oauth-callback',
      credentials: '粘贴 CPA Antigravity 凭据 JSON（需要 refresh_token）；账号和项目通过出站代理查询',
    },
  };

/** 静态 API Key 订阅平台的输入标签。 */
export const subscriptionApiKeyLabels: Partial<Record<SubscriptionProvider, string>> = {
  zhipu: 'GLM Coding Plan API Key',
};

/** 周期用量详情中的平台补充说明。 */
export const subscriptionCycleNotes: Partial<Record<SubscriptionProvider, string>> = {
  antigravity:
    'Antigravity 的 5h 和 7d 额度为 Gemini 模型共用的额度池。Claude、GPT-OSS 等第三方模型使用另一个额度池，不计入已用比例，但其请求费用仍计入上方合计。',
};

export const isSubscriptionProvider = (value: string): value is SubscriptionProvider =>
  Object.hasOwn(subscriptionProviderLabels, value);

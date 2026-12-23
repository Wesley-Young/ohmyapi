import { Badge, type BadgeProps } from '@chakra-ui/react';
import { Crown } from 'lucide-react';

import type { SubscriptionProvider } from '../lib/subscription';
import { Tooltip } from './icon-button';

type Tier = 'free' | 'standard' | 'premium' | 'luxury' | 'flagship' | 'organization';

// 按月价对齐两家套餐：灰 → 蓝 → 紫 → 金 → 金色加强；按席位计费的组织套餐单独用青色。
// 金色自定义，避免与并发告警使用的 yellow 混淆。
const tierStyles: Record<Tier, BadgeProps> = {
  free: { colorPalette: 'gray' },
  standard: { colorPalette: 'blue' },
  premium: { colorPalette: 'purple' },
  luxury: { bg: { base: '#FBF3DB', _dark: 'rgba(245, 185, 66, 0.16)' }, color: { base: '#8A6A12', _dark: '#F5C754' } },
  flagship: { bgImage: 'linear-gradient(135deg, #FFF1B8, #FFD45C 55%, #F2B419)', color: '#4A3200', gap: '1' },
  organization: { colorPalette: 'teal' },
};

// OpenAI 套餐标识来自 Codex 协议（与 sub2api 的展示名称一致）。
const openAIPlans: Record<string, { label: string; tier: Tier }> = {
  free: { label: 'Free', tier: 'free' },
  go: { label: 'Go', tier: 'standard' },
  plus: { label: 'Plus', tier: 'standard' },
  prolite: { label: 'Pro 100', tier: 'premium' },
  pro: { label: 'Pro 200', tier: 'luxury' },
  chatgptpro: { label: 'Pro 200', tier: 'luxury' },
  promax: { label: 'Pro 500', tier: 'flagship' },
  team: { label: 'Business', tier: 'organization' },
  selfservebusinessusagebased: { label: 'Business', tier: 'organization' },
  selfservebusinessprolite: { label: 'Business Premium', tier: 'organization' },
  business: { label: 'Enterprise', tier: 'organization' },
  enterprise: { label: 'Enterprise', tier: 'organization' },
  ent26: { label: 'Enterprise', tier: 'organization' },
  enterprisecbpusagebased: { label: 'Enterprise', tier: 'organization' },
  enterprisecbpautomation: { label: 'Enterprise (Automation)', tier: 'organization' },
  edu: { label: 'Edu', tier: 'organization' },
  eduplus: { label: 'Edu Plus', tier: 'organization' },
  edupro: { label: 'Edu Pro', tier: 'organization' },
};

const claudePlans: Record<string, { label: string; tier: Tier }> = {
  free: { label: 'Free', tier: 'free' },
  pro: { label: 'Pro', tier: 'standard' },
  max: { label: 'Max', tier: 'premium' },
  ultra: { label: 'Ultra', tier: 'luxury' },
  max_5x: { label: 'Max', tier: 'premium' },
  max_20x: { label: 'Ultra', tier: 'luxury' },
  team: { label: 'Team', tier: 'organization' },
  enterprise: { label: 'Enterprise', tier: 'organization' },
};

// Antigravity 的套餐来自 loadCodeAssist 的 tier ID。
const antigravityPlans: Record<string, { label: string; tier: Tier }> = {
  'free-tier': { label: 'Free', tier: 'free' },
  'legacy-tier': { label: 'Legacy', tier: 'free' },
  'g1-pro-tier': { label: 'Pro', tier: 'standard' },
  'g1-ultra-tier': { label: 'Ultra', tier: 'luxury' },
  'standard-tier': { label: 'Standard', tier: 'organization' },
};

const zhipuPlans: Record<string, { label: string; tier: Tier }> = {
  lite: { label: 'Lite', tier: 'standard' },
  pro: { label: 'Pro', tier: 'premium' },
  max: { label: 'Max', tier: 'luxury' },
};

/** 识别不出的套餐原样显示为灰色。 */
function planInfo(provider: SubscriptionProvider, raw: string, tokenPlan: boolean): { label: string; tier: Tier } {
  if (provider === 'zhipu') {
    const normalized = raw.toLowerCase().replace(/[\s_-]+/g, '');
    const match = /^(v[23])?(lite|pro|max)(v[23])?$/.exec(normalized);
    if (!match) return { label: raw, tier: 'free' };
    const [, prefix, name, suffix] = match;
    const plan = zhipuPlans[name];
    const version = prefix ?? suffix;
    const v2 = version ? version === 'v2' : tokenPlan;
    return v2 ? { ...plan, label: `V2 ${plan.label}` } : plan;
  }
  if (provider === 'antigravity') return antigravityPlans[raw] ?? { label: raw, tier: 'free' };
  if (provider === 'openai') return openAIPlans[raw.replace(/[\s_-]+/g, '')] ?? { label: raw, tier: 'free' };
  const key = raw.replace(/^(?:default_)?claude_/, '');
  if (Object.hasOwn(claudePlans, key)) return claudePlans[key];
  const multiple = key.match(/^max_(\d+)x$/)?.[1];
  if (multiple) return { label: `Max ${multiple}x`, tier: Number(multiple) >= 20 ? 'luxury' : 'premium' };
  return { label: raw, tier: 'free' };
}

export function PlanBadge({
  provider,
  plan,
  tokenPlan = false,
}: {
  provider: SubscriptionProvider;
  plan: string;
  tokenPlan?: boolean;
}) {
  const { label, tier } = planInfo(provider, plan, tokenPlan);
  const badge = (
    <Badge flexShrink="0" {...tierStyles[tier]}>
      {tier === 'flagship' && <Crown size={12} strokeWidth={2} aria-hidden="true" focusable="false" />}
      {label}
    </Badge>
  );
  return plan !== label ? <Tooltip content={plan}>{badge}</Tooltip> : badge;
}

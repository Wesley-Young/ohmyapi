import { z } from 'zod';

import { readJson } from '../http.ts';
import type { PlanCache } from '../plan.ts';
import { QuotaCache } from '../quota-cache.ts';
import { claudeBaseUrl, fetchClaudePlan } from './client.ts';
import { claudeCodeVersion } from './request.ts';
import type { ClaudeTokens } from './tokens.ts';

const windowSchema = z.object({
  utilization: z.number().nonnegative(),
  resets_at: z.string().nullish(),
});
const usageSchema = z
  .object({ five_hour: windowSchema.nullish(), seven_day: windowSchema.nullish() })
  .refine((value) => value.five_hour !== undefined || value.seven_day !== undefined);

async function fetchQuota(tokens: ClaudeTokens, id: string, signal: AbortSignal, plans: PlanCache, force: boolean) {
  const { credentials, request } = await tokens.authorize(id);
  // 套餐需要单独查询 profile，只在未缓存或主动刷新时查询；失败时记为未知，不影响额度。
  const plan =
    force || !plans.has(id)
      ? fetchClaudePlan(credentials.accessToken, request, signal).then(
          (value) => {
            plans.set(id, value);
          },
          () => {
            plans.set(id, null);
          },
        )
      : undefined;
  const response = await request(`${claudeBaseUrl}/api/oauth/usage`, {
    headers: {
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json',
      authorization: `Bearer ${credentials.accessToken}`,
      'anthropic-beta': 'oauth-2025-04-20',
      'user-agent': `claude-code/${claudeCodeVersion}`,
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Claude 用量查询失败（HTTP ${response.status}）`);
  }
  const usage = usageSchema.parse(await readJson(response));
  const normalize = (window: z.infer<typeof windowSchema> | null | undefined) => {
    if (!window) return null;
    const resetMs = window.resets_at ? Date.parse(window.resets_at) : Number.NaN;
    return {
      // usage 接口已经返回百分比；响应头中的 utilization 才是 0–1 比例。
      usedPercent: window.utilization,
      resetsAt: Number.isFinite(resetMs) ? new Date(resetMs).toISOString() : null,
    };
  };
  await plan;
  return {
    fiveHour: normalize(usage.five_hour),
    sevenDay: normalize(usage.seven_day),
    fetchedAt: new Date().toISOString(),
    plan: plans.get(id) ?? null,
  };
}

export function createClaudeQuota(tokens: ClaudeTokens) {
  return new QuotaCache('获取 Claude 用量失败，请检查出站代理或账号凭据后重试', (id, { signal, plans, force }) =>
    fetchQuota(tokens, id, signal, plans, force),
  );
}

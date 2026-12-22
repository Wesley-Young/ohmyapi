import { z } from 'zod';

import type { OutboundFetch } from '../../outbound/index.ts';
import { readJson } from '../http.ts';
import { planValue } from '../plan.ts';
import { QuotaCache } from '../quota-cache.ts';

const numeric = z
  .union([z.number(), z.string().trim().min(1)])
  .transform(Number)
  .pipe(z.number());
const limitSchema = z.object({
  type: z.string(),
  unit: numeric.nullish(),
  percentage: numeric.pipe(z.number().min(0).max(100)).nullish(),
  nextResetTime: z.union([z.number(), z.string()]).nullish(),
});
const limitsSchema = z.array(limitSchema);
const upstreamEmail = z.string().trim().pipe(z.email().max(254)).nullable().catch(null);
const quotaData = z.union([
  z.object({ level: z.string().nullish(), email: upstreamEmail, limits: limitsSchema }),
  limitsSchema.transform((limits) => ({ level: null, email: null, limits })),
]);

function parseQuota(body: unknown) {
  if (Array.isArray(body)) return quotaData.parse(body);
  const envelope = z
    .object({ success: z.literal(true).optional(), email: upstreamEmail, data: z.unknown().optional() })
    .parse(body);
  const data = quotaData.parse(envelope.data ?? body);
  return { ...data, email: data.email ?? envelope.email };
}

function resetTime(value: z.infer<typeof limitSchema>['nextResetTime']) {
  if (!value) return null;
  const milliseconds = typeof value === 'number' || /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime()) && milliseconds > 0 ? date.toISOString() : null;
}

async function fetchQuota(
  loadAccount: (id: string) => Promise<{ apiKey: string; request: OutboundFetch }>,
  id: string,
  signal: AbortSignal,
) {
  const { apiKey, request } = await loadAccount(id);
  const response = await request('https://open.bigmodel.cn/api/monitor/usage/quota/limit', {
    headers: { authorization: apiKey, accept: 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`智谱额度查询失败（HTTP ${response.status}）`);
  }
  const data = parseQuota(await readJson(response));
  // V2 返回 TOKENS_LIMIT，V3 积分套餐返回 CREDIT_LIMIT。两版均以上游已用百分比展示。
  const windowFor = (unit: number) => {
    const matches = data.limits.filter((limit) => limit.unit === unit && limit.percentage != null);
    const limit =
      matches.find((item) => item.type === 'TOKENS_LIMIT') ?? matches.find((item) => item.type === 'CREDIT_LIMIT');
    return limit?.percentage == null
      ? null
      : { usedPercent: limit.percentage, resetsAt: resetTime(limit.nextResetTime) };
  };
  return {
    fiveHour: windowFor(3),
    sevenDay: windowFor(6),
    plan: planValue(data.level?.trim().replace(/\s+/g, '-')),
    // 两代套餐可返回相同的 level；周限使用 TOKENS_LIMIT 的个人套餐为 V2。
    tokenPlan:
      data.limits.some((limit) => limit.type === 'TOKENS_LIMIT' && limit.unit === 6) &&
      !data.limits.some((limit) => limit.type === 'CREDIT_LIMIT'),
    email: data.email,
    fetchedAt: new Date().toISOString(),
  };
}

export function createZhipuQuota(loadAccount: (id: string) => Promise<{ apiKey: string; request: OutboundFetch }>) {
  return new QuotaCache('获取智谱套餐额度失败，请检查 API Key 和出站代理', (id, { signal }) =>
    fetchQuota(loadAccount, id, signal),
  );
}

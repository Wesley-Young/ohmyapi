import { GatewayError } from '@ohmyapi/protocols';
import { and, eq, isNull } from 'drizzle-orm';

import type { Database } from '../database/client.ts';
import { type SubscriptionProvider, subscriptionAccounts } from '../database/schema/index.ts';
import type { SubscriptionDriverContext } from './driver.ts';

type AcquireSlotOptions = {
  id: string;
  provider: SubscriptionProvider;
  model?: string;
  unavailableMessage: string;
  rateLimitedMessage: string;
  reservation?: () => void;
};

/** 校验订阅账号启用、平台、错误与冷却状态，并占用并发名额（已预占时沿用）。 */
export async function acquireAccountSlot(ctx: SubscriptionDriverContext, options: AcquireSlotOptions) {
  const [row] = await ctx.db
    .select()
    .from(subscriptionAccounts)
    .where(and(eq(subscriptionAccounts.id, options.id), isNull(subscriptionAccounts.deletedAt)));
  if (ctx.isStopped() || !row?.enabled || row.provider !== options.provider || row.errorCode)
    throw new GatewayError(503, 'subscription_unavailable', options.unavailableMessage);
  const modelCooldown = options.model ? Date.parse(row.modelCooldowns[options.model] ?? '') : 0;
  if ((row.cooldownUntil?.getTime() ?? 0) > Date.now() || modelCooldown > Date.now())
    throw new GatewayError(429, 'subscription_rate_limited', options.rateLimitedMessage);
  const release = options.reservation ?? ctx.concurrency.acquire(options.id, row.maxConcurrent);
  return { row, release };
}

/** 占用订阅账号并发名额并加载可中断的凭据；中断或失败时释放并发名额。 */
export async function acquireAccountCredentials<T>(
  ctx: SubscriptionDriverContext,
  options: AcquireSlotOptions & { signal: AbortSignal; cancelledMessage?: string },
  load: () => Promise<T>,
): Promise<{ credentials: T; release: () => void }> {
  const { release } = await acquireAccountSlot(ctx, options);
  const cancelled = () =>
    new GatewayError(400, 'request_cancelled', options.cancelledMessage ?? 'Request cancelled before forwarding');
  let onAbort = () => {};
  try {
    if (options.signal.aborted) throw cancelled();
    const credentials = await Promise.race([
      load(),
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(cancelled());
        options.signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
    return { credentials, release };
  } catch (error) {
    release();
    throw error;
  } finally {
    options.signal.removeEventListener('abort', onAbort);
  }
}

/** 按上游 401/429 响应更新订阅账号错误码或冷却截止时间；仅在密文未变化时生效。 */
export async function reportCredentialStatus(
  db: Database,
  id: string,
  encrypted: string,
  status: number,
  headers: Headers,
  invalidCode: string,
) {
  if (status !== 401 && status !== 429) return;
  const raw = headers.get('retry-after');
  const seconds = raw && /^\d+$/.test(raw) ? Number(raw) : raw ? (Date.parse(raw) - Date.now()) / 1000 : 60;
  await db
    .update(subscriptionAccounts)
    .set(
      status === 401
        ? { errorCode: invalidCode }
        : {
            cooldownUntil: new Date(
              Date.now() + (Number.isFinite(seconds) ? Math.max(1, Math.min(seconds, 86400)) : 60) * 1000,
            ),
          },
    )
    .where(and(eq(subscriptionAccounts.id, id), eq(subscriptionAccounts.credentialEncrypted, encrypted)));
}

import { AppError } from '../../core/errors.ts';
import type { PlanCache, SubscriptionQuota } from './plan.ts';

/**
 * 订阅账号额度缓存：成功结果缓存 60 秒，失败结果缓存 15 秒；并发请求复用同一上游查询，
 * 主动刷新跳过已完成的缓存但仍复用正在进行的查询。
 */
export class QuotaCache {
  private readonly cache = new Map<string, { expiresAt: number; task: Promise<SubscriptionQuota> }>();
  readonly plans: PlanCache = new Map();
  private readonly abort = new AbortController();
  private readonly errorMessage: string;
  private readonly loader: (
    id: string,
    context: { signal: AbortSignal; plans: PlanCache; force: boolean },
  ) => Promise<SubscriptionQuota>;

  constructor(
    errorMessage: string,
    loader: (
      id: string,
      context: { signal: AbortSignal; plans: PlanCache; force: boolean },
    ) => Promise<SubscriptionQuota>,
  ) {
    this.errorMessage = errorMessage;
    this.loader = loader;
  }

  get(id: string, force = false): Promise<SubscriptionQuota> {
    const now = Date.now();
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(key);
    }
    const cached = this.cache.get(id);
    if (cached && (!force || cached.expiresAt === Number.POSITIVE_INFINITY)) return cached.task;
    const entry = {
      expiresAt: Number.POSITIVE_INFINITY,
      task: this.loader(id, { signal: this.abort.signal, plans: this.plans, force })
        .then((quota) => {
          entry.expiresAt = Date.now() + 60_000;
          return quota;
        })
        .catch(() => {
          entry.expiresAt = Date.now() + 15_000;
          throw new AppError('bad_gateway', this.errorMessage);
        }),
    };
    this.cache.set(id, entry);
    return entry.task;
  }

  invalidate(id: string) {
    this.cache.delete(id);
    this.plans.delete(id);
  }

  dispose() {
    this.abort.abort();
    this.cache.clear();
    this.plans.clear();
  }
}

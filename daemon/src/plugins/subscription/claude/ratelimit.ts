// 对齐 CPA bdfbde68 / helps/claude_ratelimit.go：
// 只使用被拒绝窗口的 reset，忽略 overage 计费边界和超过 7d+1h 的时间戳，每分钟限流优先采用短 Retry-After。
const maxRateLimitWindowMs = 7 * 86_400_000 + 3_600_000;
const perMinuteMessages = new Set([
  'this request would exceed the requests per minute rate limit. please try again later.',
  'this request would exceed the input tokens per minute rate limit. please try again later.',
  'this request would exceed the output tokens per minute rate limit. please try again later.',
]);
const quotaStatusSuffixes = ['status', '5h-status', '7d-status', '7d_oi-status', 'overage-status'] as const;

function parseTimestamp(value: string | null | undefined, now: number, relative = false) {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const numeric = Number(trimmed);
  const date = Number.isFinite(numeric) && numeric > 0 ? (relative ? now : 0) + numeric * 1000 : Date.parse(trimmed);
  return Number.isFinite(date) && date > now ? date : undefined;
}

function isExplicitPerMinuteError(errorBody: string) {
  if (!errorBody.trim()) return false;
  try {
    const parsed = JSON.parse(errorBody) as { error?: { type?: unknown; message?: unknown } };
    return (
      parsed?.error?.type === 'rate_limit_error' &&
      typeof parsed.error.message === 'string' &&
      perMinuteMessages.has(parsed.error.message.trim().toLowerCase())
    );
  } catch {
    return false;
  }
}

export function claudeRateLimit(headers: Headers, status: number, errorBody = '') {
  const get = (suffix: string) => headers.get(`anthropic-ratelimit-unified-${suffix}`)?.trim().toLowerCase();
  const has = (suffix: string) => headers.has(`anthropic-ratelimit-unified-${suffix}`);
  const unifiedStatus = get('status');
  const status5h = get('5h-status');
  const status7d = get('7d-status');
  const status7dOI = get('7d_oi-status');
  const shared = status5h === 'rejected' || status7d === 'rejected';
  const allowed = (value: string | undefined) => value === 'allowed' || value === 'allowed_warning';
  const healthyUtil = (window: string) => {
    const raw = get(`${window}-utilization`);
    if (!raw) return false;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 && value < 1;
  };
  const representativeClaim = get('representative-claim') ?? '';
  const overage =
    status7dOI === 'rejected' ||
    get('overage-status') === 'rejected' ||
    Boolean(get('overage-disabled-reason')) ||
    representativeClaim.includes('overage');
  const overageOnly =
    !shared &&
    overage &&
    ((allowed(status5h) && allowed(status7d)) ||
      (allowed(status7d) &&
        !status5h &&
        (healthyUtil('5h') || (unifiedStatus === 'rejected' && !has('5h-utilization')))) ||
      (allowed(status5h) && !status7d && healthyUtil('7d')) ||
      (unifiedStatus === 'rejected' &&
        !status5h &&
        !status7d &&
        representativeClaim.includes('overage') &&
        (!get('5h-utilization') || healthyUtil('5h')) &&
        (!get('7d-utilization') || healthyUtil('7d'))));
  const modelOnly = !(shared || (unifiedStatus === 'rejected' && !overageOnly));
  const error = errorBody.toLowerCase();
  if (
    modelOnly &&
    (error.includes('fast request rejected') ||
      (error.includes('fast') && (error.includes('usage credits') || error.includes('credits are required'))))
  )
    return;
  if (status !== 429 && !shared && unifiedStatus !== 'rejected') return;
  const now = Date.now();
  const deadlines: number[] = [];
  const reset = (value: string | null | undefined, relative = false) => {
    const date = parseTimestamp(value, now, relative);
    if (date !== undefined && date - now <= maxRateLimitWindowMs) deadlines.push(date);
  };
  const retryAfter = headers.get('retry-after');
  const hasQuotaStatus = quotaStatusSuffixes.some((suffix) => Boolean(get(suffix)));
  const retryAfterDate = parseTimestamp(retryAfter, now, true);
  // 明确的每分钟限流且无配额窗口状态时，忽略未分类的 unified-reset，避免把短 Retry-After 拉长成数小时冷却。
  const skipUnclassifiedUnifiedReset =
    !hasQuotaStatus &&
    retryAfterDate !== undefined &&
    retryAfterDate - now <= maxRateLimitWindowMs &&
    isExplicitPerMinuteError(errorBody);
  const unifiedResetIsOverageBoundary = (raw: string | undefined) => {
    if (!representativeClaim.includes('overage')) return false;
    const unifiedAt = parseTimestamp(raw, now);
    const overageAt = parseTimestamp(get('overage-reset'), now);
    return unifiedAt !== undefined && overageAt !== undefined && unifiedAt === overageAt;
  };
  if (!overageOnly) {
    reset(retryAfter, true);
    for (const window of ['5h', '7d', '7d_oi'])
      if (get(`${window}-status`) === 'rejected') reset(get(`${window}-reset`));
    if (
      !skipUnclassifiedUnifiedReset &&
      (shared ||
        unifiedStatus === 'rejected' ||
        status7dOI === 'rejected' ||
        (!unifiedStatus && !allowed(status5h) && !allowed(status7d)))
    ) {
      const unifiedReset = get('reset');
      if (!unifiedResetIsOverageBoundary(unifiedReset)) reset(unifiedReset);
    }
  }
  return {
    modelOnly,
    until: new Date(
      (deadlines.length ? Math.max(...deadlines) : now + 60_000) + (1 + Math.floor(Math.random() * 30)) * 1000,
    ),
  };
}

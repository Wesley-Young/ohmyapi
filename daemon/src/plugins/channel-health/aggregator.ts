import { sql } from 'drizzle-orm';

import type { ChannelHealthConfig } from '../../config.ts';
import type { Database, Transaction } from '../database/client.ts';
import type { ChannelHealthMetrics, ChannelType } from '../database/schema/index.ts';
import { type ChannelCacheQualityInput, roundRate } from './evaluator.ts';

export const bucketWidthMinutes = 5;
export const healthRanges = ['3h', '24h', '7d'] as const;
export type HealthRange = (typeof healthRanges)[number];

type Executor = Database | Transaction;

type RawMetricsRow = {
  channel_id: string;
  total_count: number;
  success_count: number;
  client_error_count: number;
  auth_error_count: number;
  rate_limit_count: number;
  model_not_found_count: number;
  timeout_count: number;
  upstream_error_count: number;
  other_error_count: number;
  failover_count: number;
  avg_duration_ms: number | null;
  p95_duration_ms: number | null;
  ttft_count: number;
  avg_ttft_ms: number | null;
  p50_ttft_ms: number | null;
  p95_ttft_ms: number | null;
  cache_sample_count: number;
  cache_read_tokens: string | number;
  cache_context_tokens: string | number;
};

export type TimelinePoint = {
  bucketStart: string;
  totalAttempts: number;
  effectiveAttempts: number;
  successCount: number;
  faultCount: number;
  clientErrorCount: number;
  authErrorCount: number;
  rateLimitCount: number;
  modelNotFoundCount: number;
  timeoutCount: number;
  upstreamErrorCount: number;
  otherErrorCount: number;
  failoverCount: number;
  availabilityRate: number | null;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  ttftCount: number;
  avgTtftMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  cacheSampleCount: number;
  cacheReadTokens: number;
  cacheContextTokens: number;
  cacheHitRate: number | null;
};

export type ModelHealthBreakdown = {
  model: string;
  totalAttempts: number;
  effectiveAttempts: number;
  successCount: number;
  faultCount: number;
  authErrorCount: number;
  rateLimitCount: number;
  modelNotFoundCount: number;
  timeoutCount: number;
  upstreamErrorCount: number;
  otherErrorCount: number;
  availabilityRate: number | null;
  avgDurationMs: number | null;
  ttftCount: number;
  avgTtftMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  cacheSampleCount: number;
  cacheReadTokens: number;
  cacheContextTokens: number;
  cacheHitRate: number | null;
};

export type RecentErrorSample = {
  id: string;
  requestId: string;
  channelId: string;
  channelName: string;
  channelType: ChannelType;
  model: string;
  httpStatus: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  noExecution: boolean | null;
  startedAt: string;
  durationMs: number | null;
};

/** 把单次尝试按互斥类别归类：成功 / 客户端自身错误 / 鉴权 / 限流 / 模型404 / 超时 / 上游故障 / 其他。 */
const classifiedCaseSql = sql`
  CASE
    WHEN ra.status = 'completed' THEN 'success'
    WHEN ra.error_code IN ('client_disconnected', 'request_cancelled', 'server_shutdown')
      OR (
        ra.http_status BETWEEN 400 AND 499
        AND ra.http_status NOT IN (401, 403, 404, 408, 429)
        AND coalesce(ra.error_code, '') NOT IN ('upstream_unreachable', 'upstream_timeout', 'upstream_idle_timeout')
      ) THEN 'client'
    WHEN ra.http_status IN (401, 403)
      OR ra.error_code IN ('subscription_api_key_invalid', 'subscription_reauthorization_required', 'subscription_refresh_uncertain')
      THEN 'auth'
    WHEN ra.http_status = 429
      OR ra.error_code IN ('channel_concurrency_exceeded', 'upstream_rate_limited')
      THEN 'rate_limit'
    WHEN ra.http_status = 404 THEN 'not_found'
    WHEN ra.http_status IN (408, 504)
      OR ra.error_code IN ('upstream_timeout', 'upstream_idle_timeout')
      THEN 'timeout'
    WHEN ra.http_status >= 500
      OR ra.http_status BETWEEN 300 AND 399
      OR ra.error_code IN ('upstream_unreachable', 'upstream_error', 'upstream_redirect', 'gateway_error', 'upstream_http_error')
      THEN 'upstream'
    ELSE 'other'
  END
`;

/**
 * 尝试级 TTFT：优先使用本次尝试从发往上游开始计量的 ttft_ms，避免 failover 前序尝试与网关前置耗时污染；
 * 对迁移前的历史记录仅在首次尝试（sequence = 1）时回退到请求级 r.ttft_ms。
 */
const attemptTtftSql = sql`
  CASE
    WHEN ra.status = 'completed' AND ra.ttft_ms IS NOT NULL
      THEN ra.ttft_ms::double precision
    WHEN ra.status = 'completed' AND ra.sequence = 1 AND r.ttft_ms IS NOT NULL
      THEN r.ttft_ms::double precision
    ELSE NULL
  END
`;

/**
 * 尝试级缓存统计：仅统计已完成、用量最终确认且存在输入上下文 token 的尝试，
 * 避免失败尝试重复关联同一请求用量，也排除未确认缓存用量的记录。
 */
const attemptCacheReadSql = sql`
  CASE
    WHEN ra.status = 'completed' AND r.usage_final IS TRUE AND ru.context_tokens > 0
      THEN ru.cache_read_tokens
    ELSE NULL
  END
`;

const attemptCacheContextSql = sql`
  CASE
    WHEN ra.status = 'completed' AND r.usage_final IS TRUE AND ru.context_tokens > 0
      THEN ru.context_tokens
    ELSE NULL
  END
`;

/** 将指定时间起点之后的叶子渠道尝试按 5 分钟分桶写入 channel_health_buckets（幂等 upsert）。 */
export async function rollupHealthBuckets(db: Executor, since: Date) {
  const bucketSince = floorToBucket(since);
  await db.execute(sql`
    WITH classified AS (
      SELECT
        ra.channel_id,
        date_bin('5 minutes', ra.started_at, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS bucket_start,
        ${classifiedCaseSql} AS category,
        (ra.status = 'failed' AND ra.no_execution IS TRUE) AS is_failover,
        CASE
          WHEN ra.status = 'completed' AND ra.finished_at IS NOT NULL
            THEN GREATEST(0, EXTRACT(EPOCH FROM (ra.finished_at - ra.started_at)) * 1000)::double precision
          ELSE NULL
        END AS duration_ms,
        ${attemptTtftSql} AS ttft_ms,
        ${attemptCacheReadSql} AS cache_read_tokens,
        ${attemptCacheContextSql} AS cache_context_tokens
      FROM request_attempts ra
      LEFT JOIN requests r ON r.id = ra.request_id
      LEFT JOIN request_usage ru ON ru.request_id = ra.request_id
      WHERE ra.started_at >= ${bucketSince}
        AND ra.status IN ('completed', 'failed', 'unknown')
    )
    INSERT INTO channel_health_buckets (
      channel_id,
      bucket_start,
      total_count,
      success_count,
      client_error_count,
      auth_error_count,
      rate_limit_count,
      model_not_found_count,
      timeout_count,
      upstream_error_count,
      other_error_count,
      failover_count,
      duration_sum_ms,
      duration_count,
      p95_duration_ms,
      ttft_sum_ms,
      ttft_count,
      p50_ttft_ms,
      p95_ttft_ms,
      cache_sample_count,
      cache_read_tokens,
      cache_context_tokens,
      updated_at
    )
    SELECT
      channel_id,
      bucket_start,
      count(*)::int AS total_count,
      count(*) FILTER (WHERE category = 'success')::int AS success_count,
      count(*) FILTER (WHERE category = 'client')::int AS client_error_count,
      count(*) FILTER (WHERE category = 'auth')::int AS auth_error_count,
      count(*) FILTER (WHERE category = 'rate_limit')::int AS rate_limit_count,
      count(*) FILTER (WHERE category = 'not_found')::int AS model_not_found_count,
      count(*) FILTER (WHERE category = 'timeout')::int AS timeout_count,
      count(*) FILTER (WHERE category = 'upstream')::int AS upstream_error_count,
      count(*) FILTER (WHERE category = 'other')::int AS other_error_count,
      count(*) FILTER (WHERE is_failover)::int AS failover_count,
      coalesce(round(sum(duration_ms))::bigint, 0) AS duration_sum_ms,
      count(duration_ms)::int AS duration_count,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms))::int AS p95_duration_ms,
      coalesce(round(sum(ttft_ms))::bigint, 0) AS ttft_sum_ms,
      count(ttft_ms)::int AS ttft_count,
      round(percentile_cont(0.50) WITHIN GROUP (ORDER BY ttft_ms))::int AS p50_ttft_ms,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms))::int AS p95_ttft_ms,
      count(cache_context_tokens)::int AS cache_sample_count,
      coalesce(sum(cache_read_tokens), 0)::bigint AS cache_read_tokens,
      coalesce(sum(cache_context_tokens), 0)::bigint AS cache_context_tokens,
      now()
    FROM classified
    GROUP BY channel_id, bucket_start
    ON CONFLICT (channel_id, bucket_start) DO UPDATE SET
      total_count = EXCLUDED.total_count,
      success_count = EXCLUDED.success_count,
      client_error_count = EXCLUDED.client_error_count,
      auth_error_count = EXCLUDED.auth_error_count,
      rate_limit_count = EXCLUDED.rate_limit_count,
      model_not_found_count = EXCLUDED.model_not_found_count,
      timeout_count = EXCLUDED.timeout_count,
      upstream_error_count = EXCLUDED.upstream_error_count,
      other_error_count = EXCLUDED.other_error_count,
      failover_count = EXCLUDED.failover_count,
      duration_sum_ms = EXCLUDED.duration_sum_ms,
      duration_count = EXCLUDED.duration_count,
      p95_duration_ms = EXCLUDED.p95_duration_ms,
      ttft_sum_ms = EXCLUDED.ttft_sum_ms,
      ttft_count = EXCLUDED.ttft_count,
      p50_ttft_ms = EXCLUDED.p50_ttft_ms,
      p95_ttft_ms = EXCLUDED.p95_ttft_ms,
      cache_sample_count = EXCLUDED.cache_sample_count,
      cache_read_tokens = EXCLUDED.cache_read_tokens,
      cache_context_tokens = EXCLUDED.cache_context_tokens,
      updated_at = now()
  `);
}

/** 精确查询最近窗口内各叶子渠道的可用性与延迟指标（直接命中 request_attempts_channel_time_idx）。 */
export async function queryWindowMetrics(
  db: Executor,
  since: Date,
  windowMinutes: number,
  channelIds?: readonly string[],
): Promise<Map<string, ChannelHealthMetrics>> {
  const channelFilter =
    channelIds && channelIds.length > 0
      ? sql`AND ra.channel_id IN (${sql.join(
          channelIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`
      : sql``;
  const result = await db.execute<RawMetricsRow>(sql`
    WITH classified AS (
      SELECT
        ra.channel_id,
        ${classifiedCaseSql} AS category,
        (ra.status = 'failed' AND ra.no_execution IS TRUE) AS is_failover,
        CASE
          WHEN ra.status = 'completed' AND ra.finished_at IS NOT NULL
            THEN GREATEST(0, EXTRACT(EPOCH FROM (ra.finished_at - ra.started_at)) * 1000)::double precision
          ELSE NULL
        END AS duration_ms,
        ${attemptTtftSql} AS ttft_ms,
        ${attemptCacheReadSql} AS cache_read_tokens,
        ${attemptCacheContextSql} AS cache_context_tokens
      FROM request_attempts ra
      LEFT JOIN requests r ON r.id = ra.request_id
      LEFT JOIN request_usage ru ON ru.request_id = ra.request_id
      WHERE ra.started_at >= ${since}
        AND ra.status IN ('completed', 'failed', 'unknown')
        ${channelFilter}
    )
    SELECT
      channel_id,
      count(*)::int AS total_count,
      count(*) FILTER (WHERE category = 'success')::int AS success_count,
      count(*) FILTER (WHERE category = 'client')::int AS client_error_count,
      count(*) FILTER (WHERE category = 'auth')::int AS auth_error_count,
      count(*) FILTER (WHERE category = 'rate_limit')::int AS rate_limit_count,
      count(*) FILTER (WHERE category = 'not_found')::int AS model_not_found_count,
      count(*) FILTER (WHERE category = 'timeout')::int AS timeout_count,
      count(*) FILTER (WHERE category = 'upstream')::int AS upstream_error_count,
      count(*) FILTER (WHERE category = 'other')::int AS other_error_count,
      count(*) FILTER (WHERE is_failover)::int AS failover_count,
      round(avg(duration_ms))::int AS avg_duration_ms,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms))::int AS p95_duration_ms,
      count(ttft_ms)::int AS ttft_count,
      round(avg(ttft_ms))::int AS avg_ttft_ms,
      round(percentile_cont(0.50) WITHIN GROUP (ORDER BY ttft_ms))::int AS p50_ttft_ms,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms))::int AS p95_ttft_ms,
      count(cache_context_tokens)::int AS cache_sample_count,
      coalesce(sum(cache_read_tokens), 0)::bigint AS cache_read_tokens,
      coalesce(sum(cache_context_tokens), 0)::bigint AS cache_context_tokens
    FROM classified
    GROUP BY channel_id
  `);

  const map = new Map<string, ChannelHealthMetrics>();
  for (const row of result.rows) {
    const faultCount =
      Number(row.auth_error_count) +
      Number(row.rate_limit_count) +
      Number(row.timeout_count) +
      Number(row.upstream_error_count) +
      Number(row.other_error_count);
    const successCount = Number(row.success_count);
    const effectiveAttempts = successCount + faultCount;
    const cacheReadTokens = Number(row.cache_read_tokens);
    const cacheContextTokens = Number(row.cache_context_tokens);
    map.set(row.channel_id, {
      windowMinutes,
      totalAttempts: Number(row.total_count),
      effectiveAttempts,
      successCount,
      faultCount,
      clientErrorCount: Number(row.client_error_count),
      authErrorCount: Number(row.auth_error_count),
      rateLimitCount: Number(row.rate_limit_count),
      modelNotFoundCount: Number(row.model_not_found_count),
      timeoutCount: Number(row.timeout_count),
      upstreamErrorCount: Number(row.upstream_error_count),
      otherErrorCount: Number(row.other_error_count),
      failoverCount: Number(row.failover_count),
      availabilityRate: effectiveAttempts > 0 ? roundRate(successCount / effectiveAttempts) : null,
      avgDurationMs: row.avg_duration_ms === null ? null : Number(row.avg_duration_ms),
      p95DurationMs: row.p95_duration_ms === null ? null : Number(row.p95_duration_ms),
      ttftCount: Number(row.ttft_count),
      avgTtftMs: row.avg_ttft_ms === null ? null : Number(row.avg_ttft_ms),
      p50TtftMs: row.p50_ttft_ms === null ? null : Number(row.p50_ttft_ms),
      p95TtftMs: row.p95_ttft_ms === null ? null : Number(row.p95_ttft_ms),
      cacheSampleCount: Number(row.cache_sample_count),
      cacheReadTokens,
      cacheContextTokens,
      cacheHitRate: cacheContextTokens > 0 ? roundRate(cacheReadTokens / cacheContextTokens) : null,
    });
  }
  return map;
}

/** 从 5 分钟汇总桶查询各叶子渠道在近期缓存窗口与历史基线窗口的缓存命中统计（基线排除近期窗口）。 */
export async function queryCacheQualitySamples(
  db: Executor,
  now: number,
  config: Pick<ChannelHealthConfig, 'cacheWindowMinutes' | 'cacheBaselineHours'>,
  channelIds?: readonly string[],
): Promise<Map<string, ChannelCacheQualityInput>> {
  if (channelIds && channelIds.length === 0) return new Map();
  const currentSince = floorToBucket(new Date(now - config.cacheWindowMinutes * 60_000));
  const baselineSince = floorToBucket(new Date(now - config.cacheBaselineHours * 3_600_000));
  const channelFilter =
    channelIds && channelIds.length > 0
      ? sql`AND channel_id IN (${sql.join(
          channelIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`
      : sql``;

  type CacheQualityRow = {
    channel_id: string;
    current_sample_count: number;
    current_read_tokens: string | number;
    current_context_tokens: string | number;
    baseline_sample_count: number;
    baseline_read_tokens: string | number;
    baseline_context_tokens: string | number;
  };

  const result = await db.execute<CacheQualityRow>(sql`
    SELECT
      channel_id,
      coalesce(sum(cache_sample_count) FILTER (WHERE bucket_start >= ${currentSince}), 0)::int AS current_sample_count,
      coalesce(sum(cache_read_tokens) FILTER (WHERE bucket_start >= ${currentSince}), 0)::bigint AS current_read_tokens,
      coalesce(sum(cache_context_tokens) FILTER (WHERE bucket_start >= ${currentSince}), 0)::bigint AS current_context_tokens,
      coalesce(sum(cache_sample_count) FILTER (WHERE bucket_start < ${currentSince}), 0)::int AS baseline_sample_count,
      coalesce(sum(cache_read_tokens) FILTER (WHERE bucket_start < ${currentSince}), 0)::bigint AS baseline_read_tokens,
      coalesce(sum(cache_context_tokens) FILTER (WHERE bucket_start < ${currentSince}), 0)::bigint AS baseline_context_tokens
    FROM channel_health_buckets
    WHERE bucket_start >= ${baselineSince}
      ${channelFilter}
    GROUP BY channel_id
  `);

  const map = new Map<string, ChannelCacheQualityInput>();
  for (const row of result.rows) {
    const currentRead = Number(row.current_read_tokens);
    const currentContext = Number(row.current_context_tokens);
    const baselineRead = Number(row.baseline_read_tokens);
    const baselineContext = Number(row.baseline_context_tokens);
    map.set(row.channel_id, {
      windowMinutes: config.cacheWindowMinutes,
      baselineHours: config.cacheBaselineHours,
      current: {
        sampleCount: Number(row.current_sample_count),
        readTokens: currentRead,
        contextTokens: currentContext,
        hitRate: currentContext > 0 ? roundRate(currentRead / currentContext) : null,
      },
      baseline: {
        sampleCount: Number(row.baseline_sample_count),
        readTokens: baselineRead,
        contextTokens: baselineContext,
        hitRate: baselineContext > 0 ? roundRate(baselineRead / baselineContext) : null,
      },
    });
  }
  return map;
}

export function rangeSpec(range: HealthRange) {
  if (range === '3h') return { minutes: 3 * 60, stepMinutes: 5, stepSql: sql`'5 minutes'::interval` };
  if (range === '7d') return { minutes: 7 * 24 * 60, stepMinutes: 3 * 60, stepSql: sql`'3 hours'::interval` };
  return { minutes: 24 * 60, stepMinutes: 15, stepSql: sql`'15 minutes'::interval` };
}

/** 查询指定渠道（或聚合渠道的所有子渠道）在时间范围内的趋势时间线。 */
export async function queryBucketTimeline(
  db: Executor,
  channelIds: readonly string[],
  range: HealthRange,
  now = Date.now(),
): Promise<{ points: TimelinePoint[]; summary: ChannelHealthMetrics }> {
  const spec = rangeSpec(range);
  const since = new Date(now - spec.minutes * 60_000);
  if (!channelIds.length) {
    return {
      points: [],
      summary: {
        windowMinutes: spec.minutes,
        totalAttempts: 0,
        effectiveAttempts: 0,
        successCount: 0,
        faultCount: 0,
        clientErrorCount: 0,
        authErrorCount: 0,
        rateLimitCount: 0,
        modelNotFoundCount: 0,
        timeoutCount: 0,
        upstreamErrorCount: 0,
        otherErrorCount: 0,
        failoverCount: 0,
        availabilityRate: null,
        avgDurationMs: null,
        p95DurationMs: null,
        ttftCount: 0,
        avgTtftMs: null,
        p50TtftMs: null,
        p95TtftMs: null,
        cacheSampleCount: 0,
        cacheReadTokens: 0,
        cacheContextTokens: 0,
        cacheHitRate: null,
      },
    };
  }

  type TimelineRow = {
    step_start: Date | string;
    total_count: number;
    success_count: number;
    client_error_count: number;
    auth_error_count: number;
    rate_limit_count: number;
    model_not_found_count: number;
    timeout_count: number;
    upstream_error_count: number;
    other_error_count: number;
    failover_count: number;
    duration_sum_ms: string | number;
    duration_count: number;
    p95_duration_ms: number | null;
    ttft_sum_ms: string | number;
    ttft_count: number;
    p50_ttft_ms: number | null;
    p50_ttft_count: number;
    p95_ttft_ms: number | null;
    cache_sample_count: number;
    cache_read_tokens: string | number;
    cache_context_tokens: string | number;
  };

  const result = await db.execute<TimelineRow>(sql`
    SELECT
      date_bin(${spec.stepSql}, bucket_start, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS step_start,
      sum(total_count)::int AS total_count,
      sum(success_count)::int AS success_count,
      sum(client_error_count)::int AS client_error_count,
      sum(auth_error_count)::int AS auth_error_count,
      sum(rate_limit_count)::int AS rate_limit_count,
      sum(model_not_found_count)::int AS model_not_found_count,
      sum(timeout_count)::int AS timeout_count,
      sum(upstream_error_count)::int AS upstream_error_count,
      sum(other_error_count)::int AS other_error_count,
      sum(failover_count)::int AS failover_count,
      sum(duration_sum_ms)::bigint AS duration_sum_ms,
      sum(duration_count)::int AS duration_count,
      max(p95_duration_ms)::int AS p95_duration_ms,
      sum(ttft_sum_ms)::bigint AS ttft_sum_ms,
      sum(ttft_count)::int AS ttft_count,
      round(
        sum(p50_ttft_ms::double precision * ttft_count) FILTER (WHERE p50_ttft_ms IS NOT NULL)
        / nullif(sum(ttft_count) FILTER (WHERE p50_ttft_ms IS NOT NULL), 0)
      )::int AS p50_ttft_ms,
      coalesce(sum(ttft_count) FILTER (WHERE p50_ttft_ms IS NOT NULL), 0)::int AS p50_ttft_count,
      max(p95_ttft_ms)::int AS p95_ttft_ms,
      sum(cache_sample_count)::int AS cache_sample_count,
      sum(cache_read_tokens)::bigint AS cache_read_tokens,
      sum(cache_context_tokens)::bigint AS cache_context_tokens
    FROM channel_health_buckets
    WHERE channel_id IN (${sql.join(
      channelIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
      AND bucket_start >= ${floorToStep(since, spec.stepMinutes)}
    GROUP BY step_start
    ORDER BY step_start ASC
  `);

  let totalAttempts = 0;
  let successCount = 0;
  let clientErrorCount = 0;
  let authErrorCount = 0;
  let rateLimitCount = 0;
  let modelNotFoundCount = 0;
  let timeoutCount = 0;
  let upstreamErrorCount = 0;
  let otherErrorCount = 0;
  let failoverCount = 0;
  let durationSum = 0;
  let durationCount = 0;
  let p95Duration: number | null = null;
  let ttftSum = 0;
  let ttftCount = 0;
  let p50TtftWeighted = 0;
  let p50TtftWeight = 0;
  let p95Ttft: number | null = null;
  let cacheSampleCount = 0;
  let cacheReadTokens = 0;
  let cacheContextTokens = 0;

  const byStart = new Map<number, TimelinePoint>();
  for (const row of result.rows) {
    const startMs = new Date(row.step_start).getTime();
    const s = Number(row.success_count);
    const auth = Number(row.auth_error_count);
    const rate = Number(row.rate_limit_count);
    const notFound = Number(row.model_not_found_count);
    const timeout = Number(row.timeout_count);
    const upstream = Number(row.upstream_error_count);
    const other = Number(row.other_error_count);
    const fault = auth + rate + timeout + upstream + other;
    const effective = s + fault;
    const dSum = Number(row.duration_sum_ms);
    const dCnt = Number(row.duration_count);
    const tSum = Number(row.ttft_sum_ms);
    const tCnt = Number(row.ttft_count);
    const p95D = row.p95_duration_ms === null ? null : Number(row.p95_duration_ms);
    const p50T = row.p50_ttft_ms === null ? null : Number(row.p50_ttft_ms);
    const p50Cnt = Number(row.p50_ttft_count);
    const p95T = row.p95_ttft_ms === null ? null : Number(row.p95_ttft_ms);
    const cSamples = Number(row.cache_sample_count);
    const cRead = Number(row.cache_read_tokens);
    const cContext = Number(row.cache_context_tokens);

    totalAttempts += Number(row.total_count);
    successCount += s;
    clientErrorCount += Number(row.client_error_count);
    authErrorCount += auth;
    rateLimitCount += rate;
    modelNotFoundCount += notFound;
    timeoutCount += timeout;
    upstreamErrorCount += upstream;
    otherErrorCount += other;
    failoverCount += Number(row.failover_count);
    durationSum += dSum;
    durationCount += dCnt;
    if (p95D !== null) p95Duration = p95Duration === null ? p95D : Math.max(p95Duration, p95D);
    ttftSum += tSum;
    ttftCount += tCnt;
    if (p50T !== null && p50Cnt > 0) {
      p50TtftWeighted += p50T * p50Cnt;
      p50TtftWeight += p50Cnt;
    }
    if (p95T !== null) p95Ttft = p95Ttft === null ? p95T : Math.max(p95Ttft, p95T);
    cacheSampleCount += cSamples;
    cacheReadTokens += cRead;
    cacheContextTokens += cContext;

    byStart.set(startMs, {
      bucketStart: new Date(startMs).toISOString(),
      totalAttempts: Number(row.total_count),
      effectiveAttempts: effective,
      successCount: s,
      faultCount: fault,
      clientErrorCount: Number(row.client_error_count),
      authErrorCount: auth,
      rateLimitCount: rate,
      modelNotFoundCount: notFound,
      timeoutCount: timeout,
      upstreamErrorCount: upstream,
      otherErrorCount: other,
      failoverCount: Number(row.failover_count),
      availabilityRate: effective > 0 ? roundRate(s / effective) : null,
      avgDurationMs: dCnt > 0 ? Math.round(dSum / dCnt) : null,
      p95DurationMs: p95D,
      ttftCount: tCnt,
      avgTtftMs: tCnt > 0 ? Math.round(tSum / tCnt) : null,
      p50TtftMs: p50T,
      p95TtftMs: p95T,
      cacheSampleCount: cSamples,
      cacheReadTokens: cRead,
      cacheContextTokens: cContext,
      cacheHitRate: cContext > 0 ? roundRate(cRead / cContext) : null,
    });
  }

  // 补齐空时间桶，让前端时间轴连续且均匀。
  const stepMs = spec.stepMinutes * 60_000;
  const endAligned = floorToStep(new Date(now), spec.stepMinutes).getTime();
  const count = Math.ceil(spec.minutes / spec.stepMinutes);
  const startAligned = endAligned - (count - 1) * stepMs;
  const points: TimelinePoint[] = [];
  for (let t = startAligned; t <= endAligned; t += stepMs) {
    points.push(
      byStart.get(t) ?? {
        bucketStart: new Date(t).toISOString(),
        totalAttempts: 0,
        effectiveAttempts: 0,
        successCount: 0,
        faultCount: 0,
        clientErrorCount: 0,
        authErrorCount: 0,
        rateLimitCount: 0,
        modelNotFoundCount: 0,
        timeoutCount: 0,
        upstreamErrorCount: 0,
        otherErrorCount: 0,
        failoverCount: 0,
        availabilityRate: null,
        avgDurationMs: null,
        p95DurationMs: null,
        ttftCount: 0,
        avgTtftMs: null,
        p50TtftMs: null,
        p95TtftMs: null,
        cacheSampleCount: 0,
        cacheReadTokens: 0,
        cacheContextTokens: 0,
        cacheHitRate: null,
      },
    );
  }

  const faultCount = authErrorCount + rateLimitCount + timeoutCount + upstreamErrorCount + otherErrorCount;
  const effectiveAttempts = successCount + faultCount;
  return {
    points,
    summary: {
      windowMinutes: spec.minutes,
      totalAttempts,
      effectiveAttempts,
      successCount,
      faultCount,
      clientErrorCount,
      authErrorCount,
      rateLimitCount,
      modelNotFoundCount,
      timeoutCount,
      upstreamErrorCount,
      otherErrorCount,
      failoverCount,
      availabilityRate: effectiveAttempts > 0 ? roundRate(successCount / effectiveAttempts) : null,
      avgDurationMs: durationCount > 0 ? Math.round(durationSum / durationCount) : null,
      p95DurationMs: p95Duration,
      ttftCount,
      avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
      p50TtftMs: p50TtftWeight > 0 ? Math.round(p50TtftWeighted / p50TtftWeight) : null,
      p95TtftMs: p95Ttft,
      cacheSampleCount,
      cacheReadTokens,
      cacheContextTokens,
      cacheHitRate: cacheContextTokens > 0 ? roundRate(cacheReadTokens / cacheContextTokens) : null,
    },
  };
}

/** 按模型汇总指定渠道在时间范围内的可用性，优先展示故障数最多的模型。 */
export async function queryModelBreakdown(
  db: Executor,
  channelIds: readonly string[],
  since: Date,
  limit = 15,
): Promise<ModelHealthBreakdown[]> {
  if (!channelIds.length) return [];
  type Row = {
    model: string;
    total_count: number;
    success_count: number;
    auth_error_count: number;
    rate_limit_count: number;
    model_not_found_count: number;
    timeout_count: number;
    upstream_error_count: number;
    other_error_count: number;
    avg_duration_ms: number | null;
    ttft_count: number;
    avg_ttft_ms: number | null;
    p50_ttft_ms: number | null;
    p95_ttft_ms: number | null;
    cache_sample_count: number;
    cache_read_tokens: string | number;
    cache_context_tokens: string | number;
  };
  const result = await db.execute<Row>(sql`
    WITH classified AS (
      SELECT
        coalesce(r.requested_model, ra.upstream_model, 'unknown') AS model,
        ${classifiedCaseSql} AS category,
        CASE
          WHEN ra.status = 'completed' AND ra.finished_at IS NOT NULL
            THEN GREATEST(0, EXTRACT(EPOCH FROM (ra.finished_at - ra.started_at)) * 1000)::double precision
          ELSE NULL
        END AS duration_ms,
        ${attemptTtftSql} AS ttft_ms,
        ${attemptCacheReadSql} AS cache_read_tokens,
        ${attemptCacheContextSql} AS cache_context_tokens
      FROM request_attempts ra
      LEFT JOIN requests r ON r.id = ra.request_id
      LEFT JOIN request_usage ru ON ru.request_id = ra.request_id
      WHERE ra.channel_id IN (${sql.join(
        channelIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        AND ra.started_at >= ${since}
        AND ra.status IN ('completed', 'failed', 'unknown')
    )
    SELECT
      model,
      count(*)::int AS total_count,
      count(*) FILTER (WHERE category = 'success')::int AS success_count,
      count(*) FILTER (WHERE category = 'auth')::int AS auth_error_count,
      count(*) FILTER (WHERE category = 'rate_limit')::int AS rate_limit_count,
      count(*) FILTER (WHERE category = 'not_found')::int AS model_not_found_count,
      count(*) FILTER (WHERE category = 'timeout')::int AS timeout_count,
      count(*) FILTER (WHERE category = 'upstream')::int AS upstream_error_count,
      count(*) FILTER (WHERE category = 'other')::int AS other_error_count,
      round(avg(duration_ms))::int AS avg_duration_ms,
      count(ttft_ms)::int AS ttft_count,
      round(avg(ttft_ms))::int AS avg_ttft_ms,
      round(percentile_cont(0.50) WITHIN GROUP (ORDER BY ttft_ms))::int AS p50_ttft_ms,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms))::int AS p95_ttft_ms,
      count(cache_context_tokens)::int AS cache_sample_count,
      coalesce(sum(cache_read_tokens), 0)::bigint AS cache_read_tokens,
      coalesce(sum(cache_context_tokens), 0)::bigint AS cache_context_tokens
    FROM classified
    GROUP BY model
    ORDER BY
      (count(*) FILTER (WHERE category IN ('auth', 'rate_limit', 'timeout', 'upstream', 'other', 'not_found'))) DESC,
      count(*) DESC,
      model ASC
    LIMIT ${limit}
  `);

  return result.rows.map((row) => {
    const successCount = Number(row.success_count);
    const authErrorCount = Number(row.auth_error_count);
    const rateLimitCount = Number(row.rate_limit_count);
    const modelNotFoundCount = Number(row.model_not_found_count);
    const timeoutCount = Number(row.timeout_count);
    const upstreamErrorCount = Number(row.upstream_error_count);
    const otherErrorCount = Number(row.other_error_count);
    const faultCount = authErrorCount + rateLimitCount + timeoutCount + upstreamErrorCount + otherErrorCount;
    const effectiveAttempts = successCount + faultCount;
    const cacheReadTokens = Number(row.cache_read_tokens);
    const cacheContextTokens = Number(row.cache_context_tokens);
    return {
      model: row.model,
      totalAttempts: Number(row.total_count),
      effectiveAttempts,
      successCount,
      faultCount,
      authErrorCount,
      rateLimitCount,
      modelNotFoundCount,
      timeoutCount,
      upstreamErrorCount,
      otherErrorCount,
      availabilityRate: effectiveAttempts > 0 ? roundRate(successCount / effectiveAttempts) : null,
      avgDurationMs: row.avg_duration_ms === null ? null : Number(row.avg_duration_ms),
      ttftCount: Number(row.ttft_count),
      avgTtftMs: row.avg_ttft_ms === null ? null : Number(row.avg_ttft_ms),
      p50TtftMs: row.p50_ttft_ms === null ? null : Number(row.p50_ttft_ms),
      p95TtftMs: row.p95_ttft_ms === null ? null : Number(row.p95_ttft_ms),
      cacheSampleCount: Number(row.cache_sample_count),
      cacheReadTokens,
      cacheContextTokens,
      cacheHitRate: cacheContextTokens > 0 ? roundRate(cacheReadTokens / cacheContextTokens) : null,
    };
  });
}

/** 查询近期非客户端导致的失败样本，用于故障定位；订阅渠道隐藏原始上游错误文本。 */
export async function queryRecentErrors(
  db: Executor,
  channelIds: readonly string[],
  since: Date,
  limit = 10,
): Promise<RecentErrorSample[]> {
  if (!channelIds.length) return [];
  type Row = {
    id: string;
    request_id: string;
    channel_id: string;
    channel_name: string;
    channel_type: ChannelType;
    model: string;
    http_status: number | null;
    error_code: string | null;
    error_message: string | null;
    no_execution: boolean | null;
    started_at: Date | string;
    duration_ms: number | null;
  };
  const result = await db.execute<Row>(sql`
    WITH classified AS (
      SELECT
        ra.id,
        ra.request_id,
        ra.channel_id,
        ra.channel_name,
        ra.channel_type,
        coalesce(r.requested_model, ra.upstream_model, 'unknown') AS model,
        ra.http_status,
        ra.error_code,
        ra.error_message,
        ra.no_execution,
        ra.started_at,
        CASE
          WHEN ra.finished_at IS NOT NULL
            THEN GREATEST(0, round(EXTRACT(EPOCH FROM (ra.finished_at - ra.started_at)) * 1000))::int
          ELSE NULL
        END AS duration_ms,
        ${classifiedCaseSql} AS category
      FROM request_attempts ra
      LEFT JOIN requests r ON r.id = ra.request_id
      WHERE ra.channel_id IN (${sql.join(
        channelIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        AND ra.started_at >= ${since}
        AND ra.status IN ('failed', 'unknown')
    )
    SELECT
      id,
      request_id,
      channel_id,
      channel_name,
      channel_type,
      model,
      http_status,
      error_code,
      error_message,
      no_execution,
      started_at,
      duration_ms
    FROM classified
    WHERE category NOT IN ('success', 'client')
    ORDER BY started_at DESC, id DESC
    LIMIT ${limit}
  `);

  return result.rows.map((row) => ({
    id: row.id,
    requestId: row.request_id,
    channelId: row.channel_id,
    channelName: row.channel_name,
    channelType: row.channel_type,
    model: row.model,
    httpStatus: row.http_status === null ? null : Number(row.http_status),
    errorCode: row.error_code,
    errorMessage: row.channel_type === 'subscription' ? null : (row.error_message?.slice(0, 300) ?? null),
    noExecution: row.no_execution,
    startedAt: new Date(row.started_at).toISOString(),
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
  }));
}

export function floorToBucket(date: Date) {
  return floorToStep(date, bucketWidthMinutes);
}

function floorToStep(date: Date, stepMinutes: number) {
  const stepMs = stepMinutes * 60_000;
  return new Date(Math.floor(date.getTime() / stepMs) * stepMs);
}

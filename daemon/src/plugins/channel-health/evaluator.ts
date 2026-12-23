import type { ChannelHealthConfig } from '../../config.ts';
import type {
  ChannelHealthDimension,
  ChannelHealthMetrics,
  ChannelHealthReason,
  ChannelHealthSource,
  ChannelHealthStatus,
  ChannelType,
} from '../database/schema/index.ts';
import type { ChannelBreakerState } from '../gateway/health.ts';

/** 质量校验维度评估结果（当前用于缓存命中率基线检测）。 */
export type QualityDimensionEvaluation = {
  status: ChannelHealthStatus;
  score: number | null;
  reasons: ChannelHealthReason[];
  extensions?: Record<string, unknown>;
};

export type CacheWindowStats = {
  sampleCount: number;
  readTokens: number;
  contextTokens: number;
  hitRate: number | null;
};

export type ChannelCacheQualityInput = {
  windowMinutes: number;
  baselineHours: number;
  current: CacheWindowStats;
  baseline: CacheWindowStats;
};

export type CacheQualityExtension = {
  windowMinutes: number;
  baselineHours: number;
  status: ChannelHealthStatus;
  score: number;
  penalty: number;
  currentRate: number;
  baselineRate: number;
  dropAbs: number;
  dropRatio: number;
  sampleCount: number;
  readTokens: number;
  contextTokens: number;
  baselineSampleCount: number;
  baselineReadTokens: number;
  baselineContextTokens: number;
};

export type LeafChannelInput = {
  channel: {
    id: string;
    name: string;
    type: ChannelType;
    enabled: boolean;
  };
  subscription: {
    errorCode: string | null;
    cooldownUntil: Date | null;
    modelCooldowns: Record<string, string>;
  } | null;
  breaker: ChannelBreakerState | null;
  metrics: ChannelHealthMetrics;
  quality?: QualityDimensionEvaluation | null;
  config: ChannelHealthConfig;
  now: number;
};

export type EvaluatedChannelHealth = {
  status: ChannelHealthStatus;
  score: number | null;
  availabilityStatus: ChannelHealthStatus;
  qualityStatus: ChannelHealthStatus | null;
  reasons: ChannelHealthReason[];
  metrics: ChannelHealthMetrics;
  primaryDimension: ChannelHealthDimension;
  primarySource: ChannelHealthSource;
  extensions: Record<string, unknown>;
};

export type AggregateMemberHealthInput = {
  channel: {
    id: string;
    name: string;
    enabled: boolean;
  };
  priority: number;
  weight: number;
  health: EvaluatedChannelHealth;
};

const statusSeverity: Record<ChannelHealthStatus, number> = {
  idle: 0,
  healthy: 1,
  degraded: 2,
  unhealthy: 3,
};

export function emptyMetrics(windowMinutes: number): ChannelHealthMetrics {
  return {
    windowMinutes,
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
  };
}

/** 兼容升级前持久化的健康指标快照，补齐新增的 TTFT 与缓存率统计字段。 */
export function normalizeMetrics(
  metrics: Omit<
    ChannelHealthMetrics,
    'ttftCount' | 'p50TtftMs' | 'cacheSampleCount' | 'cacheReadTokens' | 'cacheContextTokens' | 'cacheHitRate'
  > &
    Partial<
      Pick<
        ChannelHealthMetrics,
        'ttftCount' | 'p50TtftMs' | 'cacheSampleCount' | 'cacheReadTokens' | 'cacheContextTokens' | 'cacheHitRate'
      >
    >,
): ChannelHealthMetrics {
  const cacheReadTokens = metrics.cacheReadTokens ?? 0;
  const cacheContextTokens = metrics.cacheContextTokens ?? 0;
  return {
    ...metrics,
    ttftCount: metrics.ttftCount ?? 0,
    p50TtftMs: metrics.p50TtftMs ?? null,
    cacheSampleCount: metrics.cacheSampleCount ?? 0,
    cacheReadTokens,
    cacheContextTokens,
    cacheHitRate:
      metrics.cacheHitRate !== undefined
        ? metrics.cacheHitRate
        : cacheContextTokens > 0
          ? roundRate(cacheReadTokens / cacheContextTokens)
          : null,
  };
}

/** 合并多个子渠道的窗口指标（用于聚合渠道汇总展示）。 */
export function mergeMetrics(list: readonly ChannelHealthMetrics[], windowMinutes: number): ChannelHealthMetrics {
  if (!list.length) return emptyMetrics(windowMinutes);
  let totalAttempts = 0;
  let effectiveAttempts = 0;
  let successCount = 0;
  let faultCount = 0;
  let clientErrorCount = 0;
  let authErrorCount = 0;
  let rateLimitCount = 0;
  let modelNotFoundCount = 0;
  let timeoutCount = 0;
  let upstreamErrorCount = 0;
  let otherErrorCount = 0;
  let failoverCount = 0;
  let weightedDuration = 0;
  let durationWeight = 0;
  let maxP95Duration: number | null = null;
  let ttftCount = 0;
  let weightedTtft = 0;
  let ttftWeight = 0;
  let weightedP50Ttft = 0;
  let p50TtftWeight = 0;
  let maxP95Ttft: number | null = null;
  let cacheSampleCount = 0;
  let cacheReadTokens = 0;
  let cacheContextTokens = 0;

  for (const m of list) {
    totalAttempts += m.totalAttempts;
    effectiveAttempts += m.effectiveAttempts;
    successCount += m.successCount;
    faultCount += m.faultCount;
    clientErrorCount += m.clientErrorCount;
    authErrorCount += m.authErrorCount;
    rateLimitCount += m.rateLimitCount;
    modelNotFoundCount += m.modelNotFoundCount;
    timeoutCount += m.timeoutCount;
    upstreamErrorCount += m.upstreamErrorCount;
    otherErrorCount += m.otherErrorCount;
    failoverCount += m.failoverCount;
    if (m.avgDurationMs !== null && m.successCount > 0) {
      weightedDuration += m.avgDurationMs * m.successCount;
      durationWeight += m.successCount;
    }
    if (m.p95DurationMs !== null) {
      maxP95Duration = maxP95Duration === null ? m.p95DurationMs : Math.max(maxP95Duration, m.p95DurationMs);
    }
    ttftCount += m.ttftCount;
    const avgWeight = m.ttftCount > 0 ? m.ttftCount : m.avgTtftMs !== null ? m.successCount : 0;
    if (m.avgTtftMs !== null && avgWeight > 0) {
      weightedTtft += m.avgTtftMs * avgWeight;
      ttftWeight += avgWeight;
    }
    if (m.p50TtftMs !== null && m.ttftCount > 0) {
      weightedP50Ttft += m.p50TtftMs * m.ttftCount;
      p50TtftWeight += m.ttftCount;
    }
    if (m.p95TtftMs !== null) {
      maxP95Ttft = maxP95Ttft === null ? m.p95TtftMs : Math.max(maxP95Ttft, m.p95TtftMs);
    }
    cacheSampleCount += m.cacheSampleCount;
    cacheReadTokens += m.cacheReadTokens;
    cacheContextTokens += m.cacheContextTokens;
  }

  return {
    windowMinutes,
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
    avgDurationMs: durationWeight > 0 ? Math.round(weightedDuration / durationWeight) : null,
    p95DurationMs: maxP95Duration,
    ttftCount,
    avgTtftMs: ttftWeight > 0 ? Math.round(weightedTtft / ttftWeight) : null,
    p50TtftMs: p50TtftWeight > 0 ? Math.round(weightedP50Ttft / p50TtftWeight) : null,
    p95TtftMs: maxP95Ttft,
    cacheSampleCount,
    cacheReadTokens,
    cacheContextTokens,
    cacheHitRate: cacheContextTokens > 0 ? roundRate(cacheReadTokens / cacheContextTokens) : null,
  };
}

export function roundRate(value: number) {
  return Math.round(value * 10_000) / 10_000;
}

const minCacheAvgContextTokens = 1024;
const cacheMildDropRatio = 0.35;
const cacheMildDropAbs = 0.15;
const cacheDegradedDropRatio = 0.55;
const cacheDegradedDropAbs = 0.25;
const cacheRecoverDropRatio = 0.4;
const cacheRecoverDropAbs = 0.15;

function hasValidCacheSample(
  stats: CacheWindowStats,
  config: ChannelHealthConfig,
): stats is CacheWindowStats & { hitRate: number } {
  return (
    stats.hitRate !== null &&
    stats.sampleCount >= config.cacheMinSamples &&
    stats.contextTokens >= config.cacheMinContextTokens &&
    stats.contextTokens / stats.sampleCount >= minCacheAvgContextTokens
  );
}

function formatPercentText(rate: number) {
  const percent = rate * 100;
  if (percent >= 99.95) return '100';
  if (percent <= 0) return '0';
  return percent.toFixed(1);
}

/**
 * 基于渠道自身历史缓存率基线评估近期缓存质量：
 * 仅在历史与当前窗口均满足样本量、上下文规模与基线下限时生效，避免误伤短上下文或非缓存流量；
 * 缓存下跌最高将渠道置为 degraded（分值不低于 75），不触发 unhealthy，并带滞回阈值防止状态抖动。
 */
export function evaluateCacheQuality(input: {
  sample: ChannelCacheQualityInput | null;
  previousQualityStatus: ChannelHealthStatus | null;
  config: ChannelHealthConfig;
}): QualityDimensionEvaluation | null {
  const { sample, previousQualityStatus, config } = input;
  if (
    !sample ||
    !hasValidCacheSample(sample.baseline, config) ||
    sample.baseline.hitRate < config.cacheMinBaselineRate ||
    !hasValidCacheSample(sample.current, config)
  ) {
    return null;
  }

  const currentRate = sample.current.hitRate;
  const baselineRate = sample.baseline.hitRate;
  const dropAbs = roundRate(Math.max(0, baselineRate - currentRate));
  const dropRatio = baselineRate > 0 ? roundRate(Math.max(0, baselineRate - currentRate) / baselineRate) : 0;
  const wasDegraded = previousQualityStatus === 'degraded' || previousQualityStatus === 'unhealthy';
  const degraded = wasDegraded
    ? dropRatio >= cacheRecoverDropRatio && dropAbs >= cacheRecoverDropAbs
    : dropRatio >= cacheDegradedDropRatio && dropAbs >= cacheDegradedDropAbs;
  const mild = !degraded && dropRatio >= cacheMildDropRatio && dropAbs >= cacheMildDropAbs;

  let penalty = 0;
  if (degraded) {
    const ratioAbove = Math.max(0, Math.min(dropRatio, 1) - cacheDegradedDropRatio);
    penalty = Math.round(16 + (ratioAbove / (1 - cacheDegradedDropRatio)) * 9);
  } else if (mild) {
    const ratioAbove = Math.max(0, Math.min(dropRatio, cacheDegradedDropRatio) - cacheMildDropRatio);
    penalty = Math.round(5 + (ratioAbove / (cacheDegradedDropRatio - cacheMildDropRatio)) * 5);
  }

  const status: ChannelHealthStatus = degraded ? 'degraded' : 'healthy';
  const score = Math.max(75, Math.min(100, 100 - penalty));
  const reasons: ChannelHealthReason[] = [];

  if (degraded || mild) {
    const currentPct = formatPercentText(currentRate);
    const baselinePct = formatPercentText(baselineRate);
    const dropPct = Math.round(dropRatio * 100);
    reasons.push({
      code: 'cache_hit_rate_drop',
      severity: 'warning',
      dimension: 'quality',
      source: 'traffic',
      message: `近 ${sample.windowMinutes} 分钟缓存率 ${currentPct}%，较近 ${sample.baselineHours} 小时基线 ${baselinePct}% 下降 ${dropPct}%`,
      details: {
        windowMinutes: sample.windowMinutes,
        baselineHours: sample.baselineHours,
        currentRate,
        baselineRate,
        dropAbs,
        dropRatio,
        penalty,
        sampleCount: sample.current.sampleCount,
        contextTokens: sample.current.contextTokens,
        baselineSampleCount: sample.baseline.sampleCount,
        baselineContextTokens: sample.baseline.contextTokens,
      },
    });
  }

  const cacheExtension: CacheQualityExtension = {
    windowMinutes: sample.windowMinutes,
    baselineHours: sample.baselineHours,
    status,
    score,
    penalty,
    currentRate,
    baselineRate,
    dropAbs,
    dropRatio,
    sampleCount: sample.current.sampleCount,
    readTokens: sample.current.readTokens,
    contextTokens: sample.current.contextTokens,
    baselineSampleCount: sample.baseline.sampleCount,
    baselineReadTokens: sample.baseline.readTokens,
    baselineContextTokens: sample.baseline.contextTokens,
  };

  return {
    status,
    score,
    reasons,
    extensions: { cache: cacheExtension },
  };
}

/** 从持久化健康快照还原质量校验维度评估，供汇总视图在叠加实时熔断状态时复用。 */
export function restoreQualityEvaluation(
  persisted:
    | {
        qualityStatus: ChannelHealthStatus | null;
        reasons: readonly ChannelHealthReason[];
        extensions: Record<string, unknown>;
      }
    | undefined,
): QualityDimensionEvaluation | null {
  if (!persisted?.qualityStatus) return null;
  const cache = persisted.extensions.cache;
  const rawScore =
    cache && typeof cache === 'object' && 'score' in cache && typeof cache.score === 'number' ? cache.score : null;
  const score =
    rawScore !== null && Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : null;
  return {
    status: persisted.qualityStatus,
    score,
    reasons: persisted.reasons.filter((reason) => reason.dimension === 'quality'),
    extensions: persisted.extensions,
  };
}

function combineStatuses(availability: ChannelHealthStatus, quality: ChannelHealthStatus | null): ChannelHealthStatus {
  if (!quality) return availability;
  if (availability === 'idle' && quality === 'healthy') return 'idle';
  return statusSeverity[quality] > statusSeverity[availability] ? quality : availability;
}

function primaryDimensionOf(
  availabilityStatus: ChannelHealthStatus,
  qualityStatus: ChannelHealthStatus | null,
): ChannelHealthDimension {
  if (qualityStatus && statusSeverity[qualityStatus] > statusSeverity[availabilityStatus]) return 'quality';
  return 'availability';
}

function dominantFaultLabel(metrics: ChannelHealthMetrics): string | null {
  const buckets = [
    { count: metrics.authErrorCount, label: '鉴权失败' },
    { count: metrics.upstreamErrorCount, label: '上游 5xx/连接错误' },
    { count: metrics.timeoutCount, label: '上游超时' },
    { count: metrics.rateLimitCount, label: '上游限流 429' },
    { count: metrics.otherErrorCount, label: '未知/中断错误' },
  ].filter((entry) => entry.count > 0);
  if (!buckets.length) return null;
  buckets.sort((a, b) => b.count - a.count);
  return buckets[0].label;
}

function subscriptionErrorText(code: string) {
  if (code === 'subscription_api_key_invalid') return '订阅凭据无效，请更换 API Key';
  if (code === 'subscription_refresh_uncertain') return '订阅令牌刷新状态不明确，需重新导入凭据';
  return '订阅账号凭据失效，需要重新授权';
}

function primarySourceOf(reasons: readonly ChannelHealthReason[]): ChannelHealthSource {
  const severe = reasons.find((reason) => reason.severity === 'error');
  return severe?.source ?? reasons[0]?.source ?? 'traffic';
}

/** 评估叶子渠道（API / 订阅）的可用性与质量维度健康度。 */
export function evaluateLeafChannel(input: LeafChannelInput): EvaluatedChannelHealth {
  const { channel, subscription, breaker, metrics, quality, config, now } = input;
  const qualityStatus = quality?.status ?? null;
  const extensions = quality?.extensions ? { ...quality.extensions } : {};

  if (!channel.enabled) {
    return {
      status: 'idle',
      score: null,
      availabilityStatus: 'idle',
      qualityStatus: null,
      reasons: [],
      metrics,
      primaryDimension: 'availability',
      primarySource: 'traffic',
      extensions: {},
    };
  }

  const reasons: ChannelHealthReason[] = [];
  const availabilityDimension: ChannelHealthDimension = 'availability';

  if (channel.type === 'subscription' && subscription) {
    if (subscription.errorCode) {
      reasons.push({
        code: 'subscription_reauth_required',
        severity: 'error',
        dimension: availabilityDimension,
        source: 'subscription',
        message: subscriptionErrorText(subscription.errorCode),
        details: { errorCode: subscription.errorCode },
      });
    }
    if (subscription.cooldownUntil && subscription.cooldownUntil.getTime() > now) {
      reasons.push({
        code: 'subscription_cooldown',
        severity: 'warning',
        dimension: availabilityDimension,
        source: 'subscription',
        message: '订阅账号触发上游限流，正在冷却中',
        details: { cooldownUntil: subscription.cooldownUntil.toISOString() },
      });
    }
    const activeModels = Object.entries(subscription.modelCooldowns)
      .filter(([, until]) => Date.parse(until) > now)
      .map(([model, until]) => ({ model, until: new Date(until).toISOString() }))
      .sort((a, b) => a.model.localeCompare(b.model));
    if (activeModels.length > 0) {
      const names = activeModels.slice(0, 3).map((item) => item.model);
      const suffix = activeModels.length > 3 ? ` 等 ${activeModels.length} 个模型` : '';
      reasons.push({
        code: 'subscription_model_cooldown',
        severity: 'warning',
        dimension: availabilityDimension,
        source: 'subscription',
        message: `${names.join('、')}${suffix} 限流冷却中`,
        details: { models: activeModels },
      });
    }
  }

  if (breaker && (breaker.state === 'open' || breaker.state === 'half_open')) {
    const remainingSec = breaker.openUntil ? Math.max(0, Math.ceil((Date.parse(breaker.openUntil) - now) / 1000)) : 0;
    const isOpen = breaker.state === 'open';
    reasons.push({
      code: 'breaker_open',
      severity: isOpen ? 'error' : 'warning',
      dimension: availabilityDimension,
      source: 'breaker',
      message: isOpen
        ? `渠道已熔断（连续失败 ${breaker.failures} 次，剩余约 ${remainingSec}s）`
        : `渠道处于熔断试探期（连续失败 ${breaker.failures} 次，等待试探请求恢复）`,
      details: {
        state: breaker.state,
        failures: breaker.failures,
        openUntil: breaker.openUntil,
        lastErrorCode: breaker.lastErrorCode,
      },
    });
  }

  const faultRate = metrics.effectiveAttempts > 0 ? metrics.faultCount / metrics.effectiveAttempts : null;
  if (faultRate !== null && metrics.effectiveAttempts >= config.minSamples) {
    const percent = Math.round(faultRate * 100);
    const dominant = dominantFaultLabel(metrics);
    const detailText = dominant ? `，主要为${dominant}` : '';
    if (faultRate >= config.unhealthyErrorRate) {
      reasons.push({
        code: 'high_error_rate',
        severity: 'error',
        dimension: availabilityDimension,
        source: 'traffic',
        message: `近 ${metrics.windowMinutes} 分钟故障率 ${percent}%（${metrics.faultCount}/${metrics.effectiveAttempts}${detailText}）`,
        details: {
          faultRate: roundRate(faultRate),
          faultCount: metrics.faultCount,
          effectiveAttempts: metrics.effectiveAttempts,
        },
      });
    } else if (faultRate >= config.degradedErrorRate) {
      reasons.push({
        code: 'high_error_rate',
        severity: 'warning',
        dimension: availabilityDimension,
        source: 'traffic',
        message: `近 ${metrics.windowMinutes} 分钟故障率 ${percent}%（${metrics.faultCount}/${metrics.effectiveAttempts}${detailText}）`,
        details: {
          faultRate: roundRate(faultRate),
          faultCount: metrics.faultCount,
          effectiveAttempts: metrics.effectiveAttempts,
        },
      });
    }
  }

  const hasSubReauth = reasons.some((reason) => reason.code === 'subscription_reauth_required');
  if (!hasSubReauth && metrics.authErrorCount >= 2) {
    const severe = metrics.authErrorCount >= 3 || (metrics.successCount === 0 && metrics.authErrorCount >= 2);
    reasons.push({
      code: 'auth_errors',
      severity: severe ? 'error' : 'warning',
      dimension: availabilityDimension,
      source: 'traffic',
      message: `近 ${metrics.windowMinutes} 分钟出现 ${metrics.authErrorCount} 次上游鉴权失败（401/403）`,
      details: { authErrorCount: metrics.authErrorCount },
    });
  }

  if (
    metrics.modelNotFoundCount >= 3 &&
    (metrics.successCount === 0 ||
      (metrics.totalAttempts > 0 && metrics.modelNotFoundCount / metrics.totalAttempts >= 0.3))
  ) {
    reasons.push({
      code: 'model_not_found',
      severity: 'warning',
      dimension: availabilityDimension,
      source: 'traffic',
      message: `近 ${metrics.windowMinutes} 分钟出现 ${metrics.modelNotFoundCount} 次上游返回模型不存在（404）`,
      details: { modelNotFoundCount: metrics.modelNotFoundCount },
    });
  }

  if (quality?.reasons.length) reasons.push(...quality.reasons);

  const hasError = reasons.some((reason) => reason.dimension === 'availability' && reason.severity === 'error');
  const hasWarning = reasons.some((reason) => reason.dimension === 'availability' && reason.severity === 'warning');
  const availabilityStatus: ChannelHealthStatus = hasError
    ? 'unhealthy'
    : hasWarning
      ? 'degraded'
      : metrics.effectiveAttempts > 0
        ? 'healthy'
        : 'idle';

  const status = combineStatuses(availabilityStatus, qualityStatus);

  let score: number | null;
  if (status === 'idle') {
    score = null;
  } else {
    let value = metrics.availabilityRate !== null ? Math.round(metrics.availabilityRate * 100) : 100;
    if (hasSubReauth) value = 0;
    if (breaker?.state === 'open') value = Math.min(value, 25);
    else if (breaker?.state === 'half_open') value = Math.min(value, 60);
    if (reasons.some((reason) => reason.code === 'subscription_cooldown')) value = Math.min(value, 50);
    if (reasons.some((reason) => reason.code === 'subscription_model_cooldown')) value = Math.min(value, 75);
    if (reasons.some((reason) => reason.code === 'model_not_found')) value = Math.max(0, value - 10);
    if (quality?.score !== undefined && quality.score !== null) value = Math.min(value, quality.score);
    if (status === 'unhealthy') value = Math.min(value, 49);
    else if (status === 'degraded') value = Math.min(value, 84);
    score = Math.max(0, Math.min(100, Math.round(value)));
  }

  return {
    status,
    score,
    availabilityStatus,
    qualityStatus,
    reasons,
    metrics,
    primaryDimension: primaryDimensionOf(availabilityStatus, qualityStatus),
    primarySource: primarySourceOf(reasons),
    extensions,
  };
}

/** 评估聚合渠道的健康度：综合子渠道可用性、质量维度与流量指标。 */
export function evaluateAggregateChannel(input: {
  channel: { id: string; name: string; enabled: boolean };
  members: readonly AggregateMemberHealthInput[];
  windowMinutes: number;
}): EvaluatedChannelHealth {
  const { channel, members, windowMinutes } = input;
  const enabledMembers = members.filter((member) => member.channel.enabled);
  const metricsSource = enabledMembers.length ? enabledMembers : members;
  const metrics = mergeMetrics(
    metricsSource.map((member) => member.health.metrics),
    windowMinutes,
  );

  if (!channel.enabled || !members.length) {
    return {
      status: 'idle',
      score: null,
      availabilityStatus: 'idle',
      qualityStatus: null,
      reasons: [],
      metrics,
      primaryDimension: 'availability',
      primarySource: 'traffic',
      extensions: {},
    };
  }

  if (!enabledMembers.length) {
    const reason: ChannelHealthReason = {
      code: 'all_members_disabled',
      severity: 'error',
      dimension: 'availability',
      source: 'traffic',
      message: '全部子渠道均已停用',
      details: { totalMembers: members.length },
    };
    return {
      status: 'unhealthy',
      score: 0,
      availabilityStatus: 'unhealthy',
      qualityStatus: null,
      reasons: [reason],
      metrics,
      primaryDimension: 'availability',
      primarySource: 'traffic',
      extensions: {},
    };
  }

  const unhealthyMembers = enabledMembers.filter((member) => member.health.availabilityStatus === 'unhealthy');
  const degradedMembers = enabledMembers.filter((member) => member.health.availabilityStatus === 'degraded');
  const healthyMembers = enabledMembers.filter((member) => member.health.availabilityStatus === 'healthy');

  const reasons: ChannelHealthReason[] = [];
  let availabilityStatus: ChannelHealthStatus;

  if (unhealthyMembers.length === enabledMembers.length) {
    availabilityStatus = 'unhealthy';
    reasons.push({
      code: 'all_members_unhealthy',
      severity: 'error',
      dimension: 'availability',
      source: primarySourceOf(unhealthyMembers.flatMap((member) => member.health.reasons)),
      message: `全部 ${enabledMembers.length} 个启用子渠道异常`,
      details: {
        enabledMembers: enabledMembers.length,
        unhealthyMembers: unhealthyMembers.map((member) => ({ id: member.channel.id, name: member.channel.name })),
      },
    });
  } else if (unhealthyMembers.length > 0) {
    availabilityStatus = 'degraded';
    const names = unhealthyMembers.slice(0, 3).map((member) => member.channel.name);
    const suffix = unhealthyMembers.length > 3 ? ` 等 ${unhealthyMembers.length} 个` : '';
    reasons.push({
      code: 'member_unhealthy',
      severity: 'warning',
      dimension: 'availability',
      source: primarySourceOf(unhealthyMembers.flatMap((member) => member.health.reasons)),
      message: `${unhealthyMembers.length}/${enabledMembers.length} 个启用子渠道异常（${names.join('、')}${suffix}）`,
      details: {
        enabledMembers: enabledMembers.length,
        unhealthyMembers: unhealthyMembers.map((member) => ({ id: member.channel.id, name: member.channel.name })),
      },
    });
  } else if (degradedMembers.length > 0) {
    availabilityStatus = 'degraded';
    const names = degradedMembers.slice(0, 3).map((member) => member.channel.name);
    const suffix = degradedMembers.length > 3 ? ` 等 ${degradedMembers.length} 个` : '';
    reasons.push({
      code: 'member_degraded',
      severity: 'warning',
      dimension: 'availability',
      source: primarySourceOf(degradedMembers.flatMap((member) => member.health.reasons)),
      message: `${degradedMembers.length}/${enabledMembers.length} 个启用子渠道亚健康（${names.join('、')}${suffix}）`,
      details: {
        enabledMembers: enabledMembers.length,
        degradedMembers: degradedMembers.map((member) => ({ id: member.channel.id, name: member.channel.name })),
      },
    });
  } else if (healthyMembers.length > 0 || metrics.effectiveAttempts > 0) {
    availabilityStatus = 'healthy';
  } else {
    availabilityStatus = 'idle';
  }

  const qualityDegradedMembers = enabledMembers.filter(
    (member) => member.health.qualityStatus === 'degraded' || member.health.qualityStatus === 'unhealthy',
  );
  if (qualityDegradedMembers.length > 0) {
    const names = qualityDegradedMembers.slice(0, 3).map((member) => member.channel.name);
    const suffix = qualityDegradedMembers.length > 3 ? ` 等 ${qualityDegradedMembers.length} 个` : '';
    reasons.push({
      code: 'member_degraded',
      severity: 'warning',
      dimension: 'quality',
      source: primarySourceOf(
        qualityDegradedMembers.flatMap((member) =>
          member.health.reasons.filter((reason) => reason.dimension === 'quality'),
        ),
      ),
      message: `${qualityDegradedMembers.length}/${enabledMembers.length} 个启用子渠道缓存命中率显著下降（${names.join('、')}${suffix}）`,
      details: {
        enabledMembers: enabledMembers.length,
        qualityDegradedMembers: qualityDegradedMembers.map((member) => ({
          id: member.channel.id,
          name: member.channel.name,
        })),
      },
    });
  }

  const qualityMembers = enabledMembers
    .map((member) => member.health.qualityStatus)
    .filter((item): item is ChannelHealthStatus => item !== null);
  const qualityStatus = qualityMembers.length
    ? qualityMembers.reduce((worst, item) => (statusSeverity[item] > statusSeverity[worst] ? item : worst))
    : null;

  const status = combineStatuses(availabilityStatus, qualityStatus);

  let score: number | null;
  if (status === 'idle') {
    score = null;
  } else {
    const scored = enabledMembers.filter((member) => member.health.score !== null);
    let value: number;
    if (scored.length > 0) {
      const totalWeight = scored.reduce((sum, member) => sum + Math.max(1, member.weight), 0);
      value =
        scored.reduce((sum, member) => sum + (member.health.score ?? 0) * Math.max(1, member.weight), 0) / totalWeight;
    } else {
      value = status === 'unhealthy' ? 0 : status === 'degraded' ? 60 : 100;
    }
    if (status === 'unhealthy') value = Math.min(value, 49);
    else if (status === 'degraded') value = Math.min(value, 84);
    score = Math.max(0, Math.min(100, Math.round(value)));
  }

  return {
    status,
    score,
    availabilityStatus,
    qualityStatus,
    reasons,
    metrics,
    primaryDimension: primaryDimensionOf(availabilityStatus, qualityStatus),
    primarySource: primarySourceOf(reasons),
    extensions: {},
  };
}

/** 只有进入异常/亚健康、等级升降或从异常恢复时才记录审计事件，忽略正常的 idle ↔ healthy 切换。 */
export function shouldRecordTransition(previous: ChannelHealthStatus | null, current: ChannelHealthStatus): boolean {
  if (previous === null) return current === 'degraded' || current === 'unhealthy';
  if (previous === current) return false;
  if ((previous === 'idle' && current === 'healthy') || (previous === 'healthy' && current === 'idle')) return false;
  return true;
}

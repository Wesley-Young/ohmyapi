import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { channels } from './catalog.ts';
import { createdAt, id } from './common.ts';
import { users } from './identity.ts';

/** 渠道健康等级：healthy 正常，degraded 亚健康，unhealthy 异常，idle 窗口内无有效样本。 */
export const channelHealthStatuses = ['healthy', 'degraded', 'unhealthy', 'idle'] as const;
export type ChannelHealthStatus = (typeof channelHealthStatuses)[number];
export const channelHealthStatus = pgEnum('channel_health_status', channelHealthStatuses);

/** 审计维度：可用性与质量校验（如缓存命中率基线检测）。 */
export const channelHealthDimensions = ['availability', 'quality'] as const;
export type ChannelHealthDimension = (typeof channelHealthDimensions)[number];
export const channelHealthDimension = pgEnum('channel_health_dimension', channelHealthDimensions);

/** 信号来源：真实流量、内存熔断器、订阅账号状态；预留主动拨测来源。 */
export const channelHealthSources = ['traffic', 'breaker', 'subscription', 'probe'] as const;
export type ChannelHealthSource = (typeof channelHealthSources)[number];
export const channelHealthSource = pgEnum('channel_health_source', channelHealthSources);

/** 结构化健康原因代码，前端与公开 API 共享。 */
export const channelHealthReasonCodes = [
  'breaker_open',
  'subscription_reauth_required',
  'subscription_cooldown',
  'subscription_model_cooldown',
  'high_error_rate',
  'auth_errors',
  'rate_limited',
  'upstream_errors',
  'timeouts',
  'model_not_found',
  'cache_hit_rate_drop',
  'member_unhealthy',
  'member_degraded',
  'all_members_unhealthy',
  'all_members_disabled',
  'no_members',
] as const;
export type ChannelHealthReasonCode = (typeof channelHealthReasonCodes)[number];

export type ChannelHealthReason = {
  code: ChannelHealthReasonCode;
  severity: 'warning' | 'error';
  dimension: ChannelHealthDimension;
  source: ChannelHealthSource;
  message: string;
  details?: Record<string, unknown>;
};

export type ChannelHealthMetrics = {
  windowMinutes: number;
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

/** 叶子渠道按 5 分钟分桶的可用性与延迟汇总，用于趋势展示与历史回溯。 */
export const channelHealthBuckets = pgTable(
  'channel_health_buckets',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    bucketStart: timestamp('bucket_start', { withTimezone: true }).notNull(),
    totalCount: integer('total_count').default(0).notNull(),
    successCount: integer('success_count').default(0).notNull(),
    clientErrorCount: integer('client_error_count').default(0).notNull(),
    authErrorCount: integer('auth_error_count').default(0).notNull(),
    rateLimitCount: integer('rate_limit_count').default(0).notNull(),
    modelNotFoundCount: integer('model_not_found_count').default(0).notNull(),
    timeoutCount: integer('timeout_count').default(0).notNull(),
    upstreamErrorCount: integer('upstream_error_count').default(0).notNull(),
    otherErrorCount: integer('other_error_count').default(0).notNull(),
    failoverCount: integer('failover_count').default(0).notNull(),
    durationSumMs: bigint('duration_sum_ms', { mode: 'number' }).default(0).notNull(),
    durationCount: integer('duration_count').default(0).notNull(),
    p95DurationMs: integer('p95_duration_ms'),
    ttftSumMs: bigint('ttft_sum_ms', { mode: 'number' }).default(0).notNull(),
    ttftCount: integer('ttft_count').default(0).notNull(),
    p50TtftMs: integer('p50_ttft_ms'),
    p95TtftMs: integer('p95_ttft_ms'),
    cacheSampleCount: integer('cache_sample_count').default(0).notNull(),
    cacheReadTokens: bigint('cache_read_tokens', { mode: 'number' }).default(0).notNull(),
    cacheContextTokens: bigint('cache_context_tokens', { mode: 'number' }).default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.bucketStart] }),
    index('channel_health_buckets_time_idx').on(table.bucketStart),
    check(
      'channel_health_buckets_counts',
      sql`${table.totalCount} >= 0 and ${table.successCount} >= 0 and ${table.clientErrorCount} >= 0 and ${table.authErrorCount} >= 0 and ${table.rateLimitCount} >= 0 and ${table.modelNotFoundCount} >= 0 and ${table.timeoutCount} >= 0 and ${table.upstreamErrorCount} >= 0 and ${table.otherErrorCount} >= 0 and ${table.failoverCount} >= 0 and ${table.durationSumMs} >= 0 and ${table.durationCount} >= 0 and ${table.ttftSumMs} >= 0 and ${table.ttftCount} >= 0`,
    ),
    check(
      'channel_health_buckets_cache_counts',
      sql`${table.cacheSampleCount} >= 0 and ${table.cacheReadTokens} >= 0 and ${table.cacheContextTokens} >= 0 and ${table.cacheReadTokens} <= ${table.cacheContextTokens}`,
    ),
  ],
);

/** 渠道当前持久化的健康快照，用于多实例一致的状态跃迁检测与后续质量维度扩展。 */
export const channelHealthStates = pgTable(
  'channel_health_states',
  {
    channelId: uuid('channel_id')
      .primaryKey()
      .references(() => channels.id),
    status: channelHealthStatus('status').default('idle').notNull(),
    score: integer('score'),
    availabilityStatus: channelHealthStatus('availability_status').default('idle').notNull(),
    /** 预留给质量校验维度的健康等级，当前为 null。 */
    qualityStatus: channelHealthStatus('quality_status'),
    reasons: jsonb('reasons').$type<ChannelHealthReason[]>().default([]).notNull(),
    metrics: jsonb('metrics').$type<ChannelHealthMetrics>().notNull(),
    /** 预留扩展字段（如后续质量校验或主动拨测的摘要）。 */
    extensions: jsonb('extensions').$type<Record<string, unknown>>().default({}).notNull(),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).defaultNow().notNull(),
    statusChangedAt: timestamp('status_changed_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [check('channel_health_states_score', sql`${table.score} is null or ${table.score} between 0 and 100`)],
);

/** 渠道健康状态跃迁审计事件。只记录进入异常/亚健康、等级升降和恢复事件。 */
export const channelHealthEvents = pgTable(
  'channel_health_events',
  {
    id: id(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    dimension: channelHealthDimension('dimension').default('availability').notNull(),
    source: channelHealthSource('source').default('traffic').notNull(),
    previousStatus: channelHealthStatus('previous_status').notNull(),
    currentStatus: channelHealthStatus('current_status').notNull(),
    score: integer('score'),
    reasons: jsonb('reasons').$type<ChannelHealthReason[]>().default([]).notNull(),
    metrics: jsonb('metrics').$type<ChannelHealthMetrics>().notNull(),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgedBy: uuid('acknowledged_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (table) => [
    index('channel_health_events_channel_time_idx').on(table.channelId, table.createdAt),
    index('channel_health_events_alert_idx').on(table.currentStatus, table.acknowledgedAt, table.createdAt),
    index('channel_health_events_time_idx').on(table.createdAt),
    check('channel_health_events_score', sql`${table.score} is null or ${table.score} between 0 and 100`),
  ],
);

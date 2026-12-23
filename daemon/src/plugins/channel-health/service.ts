import { type Disposable, serviceToken } from '@fraqjs/kernel';
import { and, asc, count, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';

import type { ChannelHealthConfig } from '../../config.ts';
import { AppError } from '../../core/errors.ts';
import { type EventLogger, errorDetails, formatEvent } from '../../core/logging.ts';
import { createdCursor, decodeCursor, toCursorPage, toPage } from '../../core/pagination.ts';
import { recordAudit } from '../auth/audit.ts';
import type { AuthService, Principal } from '../auth/service.ts';
import type { Database } from '../database/client.ts';
import { createdBefore, createdPosition, paginate } from '../database/query.ts';
import {
  aggregateChannelMembers,
  type ChannelHealthDimension,
  type ChannelHealthMetrics,
  type ChannelHealthReason,
  type ChannelHealthStatus,
  type ChannelType,
  channelHealthBuckets,
  channelHealthEvents,
  channelHealthStates,
  channels,
  subscriptionAccounts,
} from '../database/schema/index.ts';
import type { ChannelBreakerState } from '../gateway/health.ts';
import {
  bucketWidthMinutes,
  type HealthRange,
  type ModelHealthBreakdown,
  queryBucketTimeline,
  queryCacheQualitySamples,
  queryModelBreakdown,
  queryRecentErrors,
  queryWindowMetrics,
  type RecentErrorSample,
  rangeSpec,
  rollupHealthBuckets,
  type TimelinePoint,
} from './aggregator.ts';
import {
  type AggregateMemberHealthInput,
  type EvaluatedChannelHealth,
  emptyMetrics,
  evaluateAggregateChannel,
  evaluateCacheQuality,
  evaluateLeafChannel,
  normalizeMetrics,
  type QualityDimensionEvaluation,
  restoreQualityEvaluation,
  shouldRecordTransition,
} from './evaluator.ts';
import type { ChannelHealthEventListInput } from './schemas.ts';

const alertStatuses: readonly ChannelHealthStatus[] = ['degraded', 'unhealthy'];
const purgeIntervalMs = 3_600_000;
const initialBackfillHours = 24;
const tickLockKey = 'ohmyapi_channel_health_tick';

const alertCondition = () =>
  and(inArray(channelHealthEvents.currentStatus, [...alertStatuses]), isNull(channelHealthEvents.acknowledgedAt));

export type ChannelHealthSummaryItem = {
  channelId: string;
  channelName: string;
  channelType: ChannelType;
  enabled: boolean;
  status: ChannelHealthStatus;
  score: number | null;
  availabilityStatus: ChannelHealthStatus;
  qualityStatus: ChannelHealthStatus | null;
  reasons: ChannelHealthReason[];
  metrics: ChannelHealthMetrics;
  breaker: ChannelBreakerState | null;
  extensions: Record<string, unknown>;
  evaluatedAt: string;
  statusChangedAt: string;
};

export type ChannelHealthEventItem = {
  id: string;
  channelId: string;
  channelName: string;
  channelType: ChannelType;
  dimension: ChannelHealthDimension;
  source: 'traffic' | 'breaker' | 'subscription' | 'probe';
  previousStatus: ChannelHealthStatus;
  currentStatus: ChannelHealthStatus;
  score: number | null;
  reasons: ChannelHealthReason[];
  metrics: ChannelHealthMetrics;
  acknowledgedAt: string | null;
  createdAt: string;
};

export type ChannelHealthDetail = {
  channel: ChannelHealthSummaryItem;
  range: HealthRange;
  rangeMetrics: ChannelHealthMetrics;
  timeline: TimelinePoint[];
  models: ModelHealthBreakdown[];
  members: Array<{
    channelId: string;
    channelName: string;
    channelType: ChannelType;
    enabled: boolean;
    priority: number;
    weight: number;
    status: ChannelHealthStatus;
    score: number | null;
    availabilityRate: number | null;
    effectiveAttempts: number;
    faultCount: number;
    p50TtftMs: number | null;
    p95TtftMs: number | null;
    cacheHitRate: number | null;
    reasons: ChannelHealthReason[];
  }>;
  recentErrors: RecentErrorSample[];
  recentEvents: ChannelHealthEventItem[];
};

type ChannelRow = {
  id: string;
  name: string;
  type: ChannelType;
  enabled: boolean;
  subscription: {
    errorCode: string | null;
    cooldownUntil: Date | null;
    modelCooldowns: Record<string, string>;
  } | null;
};

/**
 * 渠道健康度审计：定时按 5 分钟分桶汇总叶子渠道可用性与延迟指标，评估当前健康状态并记录状态跃迁审计事件。
 * 审计结果仅用于展示与预警，不直接修改路由或禁用渠道。多实例通过事务级咨询锁协同执行定时任务。
 */
export class ChannelHealthService implements Disposable {
  static readonly token = serviceToken<ChannelHealthService>('ohmyapi/channel-health');
  private readonly db: Database;
  private readonly auth: AuthService;
  private readonly breakers: () => Map<string, ChannelBreakerState>;
  private readonly config: ChannelHealthConfig;
  private readonly logger: EventLogger;
  private ticking?: Promise<void>;
  private purgedAt = 0;
  private stopped = false;

  constructor(deps: {
    db: Database;
    auth: AuthService;
    breakers: () => Map<string, ChannelBreakerState>;
    config: ChannelHealthConfig;
    logger: EventLogger;
  }) {
    this.db = deps.db;
    this.auth = deps.auth;
    this.breakers = deps.breakers;
    this.config = deps.config;
    this.logger = deps.logger;
  }

  async start() {
    await this.tick();
  }

  /** 定时汇总与状态跃迁检测；前一轮未结束时不重复执行。 */
  tick() {
    if (this.stopped) return;
    this.ticking ??= this.run().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  async dispose() {
    this.stopped = true;
    await this.ticking;
  }

  private async run() {
    try {
      const now = Date.now();
      const breakerMap = this.breakers();
      const transitions = await this.db.transaction(async (tx) => {
        const lock = await tx.execute<{ locked: boolean }>(
          sql`SELECT pg_try_advisory_xact_lock(hashtext(${tickLockKey})) AS locked`,
        );
        if (!lock.rows[0]?.locked) return [];

        // 首次运行且桶表为空时回填近 24 小时数据，常规运行只刷新最近两个 5 分钟分桶。
        const [existingBucket] = await tx
          .select({ bucketStart: channelHealthBuckets.bucketStart })
          .from(channelHealthBuckets)
          .limit(1);
        const rollupSince = existingBucket
          ? new Date(now - bucketWidthMinutes * 2 * 60_000)
          : new Date(now - initialBackfillHours * 3_600_000);
        await rollupHealthBuckets(tx, rollupSince);

        const windowSince = new Date(now - this.config.windowMinutes * 60_000);
        const [channelRows, memberRows, persistedRows, windowMetrics, cacheSamples] = await Promise.all([
          this.loadChannels(tx),
          tx.select().from(aggregateChannelMembers),
          tx.select().from(channelHealthStates),
          queryWindowMetrics(tx, windowSince, this.config.windowMinutes),
          queryCacheQualitySamples(tx, now, this.config),
        ]);

        const persistedById = new Map(persistedRows.map((row) => [row.channelId, row]));
        const qualityByChannel = new Map<string, QualityDimensionEvaluation | null>();
        for (const row of channelRows) {
          if (row.type === 'aggregate') continue;
          const prev = persistedById.get(row.id);
          qualityByChannel.set(
            row.id,
            evaluateCacheQuality({
              sample: cacheSamples.get(row.id) ?? null,
              previousQualityStatus: prev?.qualityStatus ?? null,
              config: this.config,
            }),
          );
        }
        const evaluated = this.evaluateAll(channelRows, memberRows, windowMetrics, qualityByChannel, breakerMap, now);
        const evaluatedAt = new Date(now);
        const changed: Array<{
          channelId: string;
          channelName: string;
          previous: ChannelHealthStatus;
          current: ChannelHealthStatus;
          result: EvaluatedChannelHealth;
        }> = [];

        for (const row of channelRows) {
          const result = evaluated.get(row.id);
          if (!result) continue;
          const prev = persistedById.get(row.id);
          const statusChanged = !prev || prev.status !== result.status;
          const statusChangedAt = statusChanged ? evaluatedAt : prev.statusChangedAt;

          await tx
            .insert(channelHealthStates)
            .values({
              channelId: row.id,
              status: result.status,
              score: result.score,
              availabilityStatus: result.availabilityStatus,
              qualityStatus: result.qualityStatus,
              reasons: result.reasons,
              metrics: result.metrics,
              extensions: result.extensions,
              evaluatedAt,
              statusChangedAt,
              updatedAt: evaluatedAt,
            })
            .onConflictDoUpdate({
              target: channelHealthStates.channelId,
              set: {
                status: result.status,
                score: result.score,
                availabilityStatus: result.availabilityStatus,
                qualityStatus: result.qualityStatus,
                reasons: result.reasons,
                metrics: result.metrics,
                extensions: result.extensions,
                evaluatedAt,
                statusChangedAt,
                updatedAt: evaluatedAt,
              },
            });

          if (shouldRecordTransition(prev?.status ?? null, result.status)) {
            const previousStatus = prev?.status ?? 'idle';
            const recoveredFromQuality =
              (result.status === 'healthy' || result.status === 'idle') &&
              (prev?.qualityStatus === 'degraded' || prev?.qualityStatus === 'unhealthy') &&
              prev?.availabilityStatus !== 'degraded' &&
              prev?.availabilityStatus !== 'unhealthy';
            const dimension: ChannelHealthDimension = recoveredFromQuality ? 'quality' : result.primaryDimension;
            await tx.insert(channelHealthEvents).values({
              channelId: row.id,
              dimension,
              source: result.primarySource,
              previousStatus,
              currentStatus: result.status,
              score: result.score,
              reasons: result.reasons,
              metrics: result.metrics,
            });
            changed.push({
              channelId: row.id,
              channelName: row.name,
              previous: previousStatus,
              current: result.status,
              result,
            });
          }
        }

        if (now - this.purgedAt >= purgeIntervalMs) {
          await this.purge(tx, now);
          this.purgedAt = now;
        }

        return changed;
      });

      for (const item of transitions) {
        const level = item.current === 'unhealthy' || item.current === 'degraded' ? 'warn' : 'info';
        this.logger[level](
          formatEvent('渠道健康状态变更', {
            channelId: item.channelId,
            channelName: item.channelName,
            previousStatus: item.previous,
            currentStatus: item.current,
            score: item.result.score,
            reasonCount: item.result.reasons.length,
          }),
        );
      }
    } catch (error) {
      this.logger.error(formatEvent('渠道健康度审计任务失败', errorDetails(error)));
    }
  }

  private async purge(executor: Pick<Database, 'delete'>, now: number) {
    const day = 86_400_000;
    const bucketBefore = new Date(now - this.config.bucketRetentionDays * day);
    const eventBefore = new Date(now - this.config.eventRetentionDays * day);
    await executor.delete(channelHealthBuckets).where(lt(channelHealthBuckets.bucketStart, bucketBefore));
    await executor
      .delete(channelHealthEvents)
      .where(
        and(
          lt(channelHealthEvents.createdAt, eventBefore),
          or(
            inArray(channelHealthEvents.currentStatus, ['healthy', 'idle']),
            sql`${channelHealthEvents.acknowledgedAt} is not null`,
          ),
        ),
      );
  }

  private async loadChannels(executor: Pick<Database, 'select'>): Promise<ChannelRow[]> {
    const rows = await executor
      .select({
        id: channels.id,
        name: channels.name,
        type: channels.type,
        enabled: channels.enabled,
        subscription: {
          errorCode: subscriptionAccounts.errorCode,
          cooldownUntil: subscriptionAccounts.cooldownUntil,
          modelCooldowns: subscriptionAccounts.modelCooldowns,
        },
      })
      .from(channels)
      .leftJoin(subscriptionAccounts, eq(channels.subscriptionAccountId, subscriptionAccounts.id))
      .where(isNull(channels.deletedAt))
      .orderBy(asc(channels.name), asc(channels.id));
    return rows;
  }

  private evaluateAll(
    channelRows: readonly ChannelRow[],
    memberRows: readonly (typeof aggregateChannelMembers.$inferSelect)[],
    metricsByChannel: ReadonlyMap<string, ChannelHealthMetrics>,
    qualityByChannel: ReadonlyMap<string, QualityDimensionEvaluation | null>,
    breakerMap: ReadonlyMap<string, ChannelBreakerState>,
    now: number,
  ) {
    const evaluated = new Map<string, EvaluatedChannelHealth>();
    const channelById = new Map(channelRows.map((row) => [row.id, row]));

    for (const row of channelRows) {
      if (row.type === 'aggregate') continue;
      evaluated.set(
        row.id,
        evaluateLeafChannel({
          channel: row,
          subscription: row.subscription,
          breaker: breakerMap.get(row.id) ?? null,
          metrics: metricsByChannel.get(row.id) ?? emptyMetrics(this.config.windowMinutes),
          quality: qualityByChannel.get(row.id) ?? null,
          config: this.config,
          now,
        }),
      );
    }

    for (const row of channelRows) {
      if (row.type !== 'aggregate') continue;
      const members: AggregateMemberHealthInput[] = [];
      for (const link of memberRows) {
        if (link.aggregateChannelId !== row.id) continue;
        const memberChannel = channelById.get(link.memberChannelId);
        const memberHealth = evaluated.get(link.memberChannelId);
        if (!memberChannel || !memberHealth) continue;
        members.push({
          channel: memberChannel,
          priority: link.priority,
          weight: link.weight,
          health: memberHealth,
        });
      }
      members.sort((a, b) => b.priority - a.priority || a.channel.name.localeCompare(b.channel.name));
      evaluated.set(
        row.id,
        evaluateAggregateChannel({
          channel: row,
          members,
          windowMinutes: this.config.windowMinutes,
        }),
      );
    }

    return evaluated;
  }

  /**
   * 全部未删除渠道的当前健康摘要：基于持久化指标快照并叠加当前进程内熔断态和最新订阅账号状态。
   */
  async summary(filters?: { status?: ChannelHealthStatus; type?: ChannelType }) {
    const now = Date.now();
    const breakerMap = this.breakers();
    const [channelRows, memberRows, persistedRows, unacknowledgedAlerts] = await Promise.all([
      this.loadChannels(this.db),
      this.db.select().from(aggregateChannelMembers),
      this.db.select().from(channelHealthStates),
      this.alertCount(),
    ]);

    const persistedById = new Map(persistedRows.map((row) => [row.channelId, row]));
    const metricsByChannel = new Map<string, ChannelHealthMetrics>();
    const qualityByChannel = new Map<string, QualityDimensionEvaluation | null>();
    let latestEvaluatedAt = 0;
    for (const row of persistedRows) {
      metricsByChannel.set(row.channelId, normalizeMetrics(row.metrics));
      qualityByChannel.set(row.channelId, restoreQualityEvaluation(row));
      const ts = row.evaluatedAt.getTime();
      if (ts > latestEvaluatedAt) latestEvaluatedAt = ts;
    }

    const evaluated = this.evaluateAll(channelRows, memberRows, metricsByChannel, qualityByChannel, breakerMap, now);
    const items: ChannelHealthSummaryItem[] = [];
    for (const row of channelRows) {
      if (filters?.type && row.type !== filters.type) continue;
      const current = evaluated.get(row.id);
      if (!current) continue;
      if (filters?.status && current.status !== filters.status) continue;
      const persisted = persistedById.get(row.id);
      const evaluatedIso = persisted ? persisted.evaluatedAt.toISOString() : new Date(now).toISOString();
      const changedIso =
        persisted && persisted.status === current.status
          ? persisted.statusChangedAt.toISOString()
          : new Date(now).toISOString();
      items.push({
        channelId: row.id,
        channelName: row.name,
        channelType: row.type,
        enabled: row.enabled,
        status: current.status,
        score: current.score,
        availabilityStatus: current.availabilityStatus,
        qualityStatus: current.qualityStatus,
        reasons: current.reasons,
        metrics: current.metrics,
        breaker: row.type === 'aggregate' ? null : (breakerMap.get(row.id) ?? null),
        extensions: current.extensions,
        evaluatedAt: evaluatedIso,
        statusChangedAt: changedIso,
      });
    }

    return {
      evaluatedAt: new Date(latestEvaluatedAt || now).toISOString(),
      windowMinutes: this.config.windowMinutes,
      unacknowledgedAlerts,
      items,
    };
  }

  /** 单个渠道的健康详情：含实时窗口评估、历史趋势、模型/子渠道拆解、近期错误样本和状态跃迁事件。 */
  async detail(channelId: string, range: HealthRange = '24h'): Promise<ChannelHealthDetail> {
    const now = Date.now();
    const breakerMap = this.breakers();
    const [target] = await this.db
      .select({
        id: channels.id,
        name: channels.name,
        type: channels.type,
        enabled: channels.enabled,
        subscription: {
          errorCode: subscriptionAccounts.errorCode,
          cooldownUntil: subscriptionAccounts.cooldownUntil,
          modelCooldowns: subscriptionAccounts.modelCooldowns,
        },
      })
      .from(channels)
      .leftJoin(subscriptionAccounts, eq(channels.subscriptionAccountId, subscriptionAccounts.id))
      .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));
    if (!target) throw new AppError('not_found', '渠道不存在');

    const memberLinks =
      target.type === 'aggregate'
        ? await this.db
            .select({
              memberChannelId: aggregateChannelMembers.memberChannelId,
              priority: aggregateChannelMembers.priority,
              weight: aggregateChannelMembers.weight,
              channel: {
                id: channels.id,
                name: channels.name,
                type: channels.type,
                enabled: channels.enabled,
              },
              subscription: {
                errorCode: subscriptionAccounts.errorCode,
                cooldownUntil: subscriptionAccounts.cooldownUntil,
                modelCooldowns: subscriptionAccounts.modelCooldowns,
              },
            })
            .from(aggregateChannelMembers)
            .innerJoin(channels, eq(channels.id, aggregateChannelMembers.memberChannelId))
            .leftJoin(subscriptionAccounts, eq(channels.subscriptionAccountId, subscriptionAccounts.id))
            .where(and(eq(aggregateChannelMembers.aggregateChannelId, target.id), isNull(channels.deletedAt)))
            .orderBy(desc(aggregateChannelMembers.priority), asc(channels.name))
        : [];

    const leafIds = target.type === 'aggregate' ? memberLinks.map((m) => m.channel.id) : [target.id];
    const stateIds = [...new Set([target.id, ...leafIds])];
    const windowSince = new Date(now - this.config.windowMinutes * 60_000);
    const rangeSince = new Date(now - rangeSpec(range).minutes * 60_000);

    const [windowMetrics, cacheSamples, timelineResult, models, recentErrors, persistedStates, recentEvents] =
      await Promise.all([
        leafIds.length
          ? queryWindowMetrics(this.db, windowSince, this.config.windowMinutes, leafIds)
          : Promise.resolve(new Map<string, ChannelHealthMetrics>()),
        queryCacheQualitySamples(this.db, now, this.config, leafIds),
        queryBucketTimeline(this.db, leafIds, range, now),
        queryModelBreakdown(this.db, leafIds, rangeSince),
        queryRecentErrors(this.db, leafIds, rangeSince),
        this.db.select().from(channelHealthStates).where(inArray(channelHealthStates.channelId, stateIds)),
        this.recentEventsForChannel(target.id, 20),
      ]);

    const persistedById = new Map(persistedStates.map((row) => [row.channelId, row]));
    const persistedState = persistedById.get(target.id);

    let evaluated: EvaluatedChannelHealth;
    const memberSummaries: ChannelHealthDetail['members'] = [];

    if (target.type === 'aggregate') {
      const evaluatedMembers: AggregateMemberHealthInput[] = memberLinks.map((link) => {
        const quality = evaluateCacheQuality({
          sample: cacheSamples.get(link.channel.id) ?? null,
          previousQualityStatus: persistedById.get(link.channel.id)?.qualityStatus ?? null,
          config: this.config,
        });
        const health = evaluateLeafChannel({
          channel: link.channel,
          subscription: link.subscription,
          breaker: breakerMap.get(link.channel.id) ?? null,
          metrics: windowMetrics.get(link.channel.id) ?? emptyMetrics(this.config.windowMinutes),
          quality,
          config: this.config,
          now,
        });
        memberSummaries.push({
          channelId: link.channel.id,
          channelName: link.channel.name,
          channelType: link.channel.type,
          enabled: link.channel.enabled,
          priority: link.priority,
          weight: link.weight,
          status: health.status,
          score: health.score,
          availabilityRate: health.metrics.availabilityRate,
          effectiveAttempts: health.metrics.effectiveAttempts,
          faultCount: health.metrics.faultCount,
          p50TtftMs: health.metrics.p50TtftMs,
          p95TtftMs: health.metrics.p95TtftMs,
          cacheHitRate: health.metrics.cacheHitRate,
          reasons: health.reasons,
        });
        return {
          channel: link.channel,
          priority: link.priority,
          weight: link.weight,
          health,
        };
      });
      evaluated = evaluateAggregateChannel({
        channel: target,
        members: evaluatedMembers,
        windowMinutes: this.config.windowMinutes,
      });
    } else {
      const quality = evaluateCacheQuality({
        sample: cacheSamples.get(target.id) ?? null,
        previousQualityStatus: persistedState?.qualityStatus ?? null,
        config: this.config,
      });
      evaluated = evaluateLeafChannel({
        channel: target,
        subscription: target.subscription,
        breaker: breakerMap.get(target.id) ?? null,
        metrics: windowMetrics.get(target.id) ?? emptyMetrics(this.config.windowMinutes),
        quality,
        config: this.config,
        now,
      });
    }

    const nowIso = new Date(now).toISOString();
    const channelSummary: ChannelHealthSummaryItem = {
      channelId: target.id,
      channelName: target.name,
      channelType: target.type,
      enabled: target.enabled,
      status: evaluated.status,
      score: evaluated.score,
      availabilityStatus: evaluated.availabilityStatus,
      qualityStatus: evaluated.qualityStatus,
      reasons: evaluated.reasons,
      metrics: evaluated.metrics,
      breaker: target.type === 'aggregate' ? null : (breakerMap.get(target.id) ?? null),
      extensions: evaluated.extensions,
      evaluatedAt: nowIso,
      statusChangedAt:
        persistedState && persistedState.status === evaluated.status
          ? persistedState.statusChangedAt.toISOString()
          : nowIso,
    };

    return {
      channel: channelSummary,
      range,
      rangeMetrics: timelineResult.summary,
      timeline: timelineResult.points,
      models,
      members: memberSummaries,
      recentErrors,
      recentEvents,
    };
  }

  private async recentEventsForChannel(channelId: string, limit: number): Promise<ChannelHealthEventItem[]> {
    const rows = await this.db
      .select({
        event: channelHealthEvents,
        channelName: channels.name,
        channelType: channels.type,
      })
      .from(channelHealthEvents)
      .innerJoin(channels, eq(channels.id, channelHealthEvents.channelId))
      .where(eq(channelHealthEvents.channelId, channelId))
      .orderBy(desc(channelHealthEvents.createdAt), desc(channelHealthEvents.id))
      .limit(limit);
    return rows.map(({ event, channelName, channelType }) => this.serializeEvent(event, channelName, channelType));
  }

  /** 未确认的异常/亚健康审计事件数量，用于导航角标轮询。 */
  async alertCount() {
    const [row] = await this.db
      .select({ value: count() })
      .from(channelHealthEvents)
      .innerJoin(channels, eq(channels.id, channelHealthEvents.channelId))
      .where(and(alertCondition(), isNull(channels.deletedAt)));
    return row?.value ?? 0;
  }

  /** 管理控制台使用的分页事件列表。 */
  async listEvents(input: ChannelHealthEventListInput) {
    const rows = await paginate(
      this.db
        .select({
          event: channelHealthEvents,
          channelName: channels.name,
          channelType: channels.type,
        })
        .from(channelHealthEvents)
        .innerJoin(channels, eq(channels.id, channelHealthEvents.channelId))
        .where(
          and(
            isNull(channels.deletedAt),
            input.filter === 'alerts' ? alertCondition() : undefined,
            input.channelId ? eq(channelHealthEvents.channelId, input.channelId) : undefined,
            input.dimension ? eq(channelHealthEvents.dimension, input.dimension) : undefined,
          ),
        )
        .orderBy(desc(channelHealthEvents.createdAt), desc(channelHealthEvents.id))
        .$dynamic(),
      input.page,
    );
    return toPage(
      rows.map(({ event, channelName, channelType }) => this.serializeEvent(event, channelName, channelType)),
    );
  }

  /** 公开 API 使用的游标分页事件列表。 */
  async pageEvents(input: {
    filter: 'alerts' | 'all';
    channelId?: string;
    dimension?: ChannelHealthDimension;
    cursor?: string;
    limit: number;
  }) {
    const after = input.cursor ? decodeCursor(input.cursor, createdCursor) : undefined;
    const rows = await this.db
      .select({
        event: channelHealthEvents,
        channelName: channels.name,
        channelType: channels.type,
        position: createdPosition(channelHealthEvents.createdAt),
      })
      .from(channelHealthEvents)
      .innerJoin(channels, eq(channels.id, channelHealthEvents.channelId))
      .where(
        and(
          isNull(channels.deletedAt),
          input.filter === 'alerts' ? alertCondition() : undefined,
          input.channelId ? eq(channelHealthEvents.channelId, input.channelId) : undefined,
          input.dimension ? eq(channelHealthEvents.dimension, input.dimension) : undefined,
          createdBefore(channelHealthEvents.createdAt, channelHealthEvents.id, after),
        ),
      )
      .orderBy(desc(channelHealthEvents.createdAt), desc(channelHealthEvents.id))
      .limit(input.limit + 1);
    const { items, nextCursor } = toCursorPage(rows, input.limit, (row) => ({
      createdAt: row.position,
      id: row.event.id,
    }));
    return {
      items: items.map(({ event, channelName, channelType }) => this.serializeEvent(event, channelName, channelType)),
      nextCursor,
    };
  }

  /** 确认未处理的异常事件，并写入管理审计日志。 */
  async acknowledge(principal: Principal, ids: string[]) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const rows = await tx
        .update(channelHealthEvents)
        .set({ acknowledgedAt: new Date(), acknowledgedBy: actor.id })
        .where(and(inArray(channelHealthEvents.id, ids), alertCondition()))
        .returning({ id: channelHealthEvents.id, channelId: channelHealthEvents.channelId });
      for (const row of rows) {
        await recordAudit(tx, {
          actorId: actor.id,
          action: 'channel_health.acknowledge',
          targetType: 'channel_health_event',
          targetId: row.id,
          metadata: { channelId: row.channelId },
        });
      }
      return { count: rows.length };
    });
  }

  private serializeEvent(
    event: typeof channelHealthEvents.$inferSelect,
    channelName: string,
    channelType: ChannelType,
  ): ChannelHealthEventItem {
    return {
      id: event.id,
      channelId: event.channelId,
      channelName,
      channelType,
      dimension: event.dimension,
      source: event.source,
      previousStatus: event.previousStatus,
      currentStatus: event.currentStatus,
      score: event.score,
      reasons: event.reasons,
      metrics: normalizeMetrics(event.metrics),
      acknowledgedAt: event.acknowledgedAt?.toISOString() ?? null,
      createdAt: event.createdAt.toISOString(),
    };
  }
}

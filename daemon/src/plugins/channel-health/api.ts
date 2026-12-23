import { createRoute, z } from '@hono/zod-openapi';

import { cursorLimitInput } from '../../core/pagination.ts';
import {
  type ApiAuth,
  adminErrors,
  channelIdParams,
  createApi,
  errorResponse,
  jsonResponse,
} from '../../openapi/common.ts';
import {
  channelHealthDimensions,
  channelHealthReasonCodes,
  channelHealthSources,
  channelHealthStatuses,
  channelTypes,
} from '../database/schema/index.ts';
import { healthRanges } from './aggregator.ts';
import type { ChannelHealthService } from './service.ts';

const healthStatusSchema = z.enum(channelHealthStatuses).meta({
  description: '`healthy` 正常；`degraded` 亚健康；`unhealthy` 异常；`idle` 窗口内无有效样本或已停用',
});

const healthDimensionSchema = z.enum(channelHealthDimensions).meta({
  description: '审计维度：`availability` 可用性；`quality` 质量校验（缓存命中率基线检测）',
});

const healthSourceSchema = z.enum(channelHealthSources).meta({
  description:
    '信号来源：`traffic` 真实流量；`breaker` 内存熔断器；`subscription` 订阅账号状态；`probe` 主动拨测（预留）',
});

const healthReasonSchema = z
  .object({
    code: z.enum(channelHealthReasonCodes).meta({ description: '结构化原因代码' }),
    severity: z.enum(['warning', 'error']).meta({ description: '严重级别' }),
    dimension: healthDimensionSchema,
    source: healthSourceSchema,
    message: z.string().meta({ description: '可读说明' }),
    details: z.record(z.string(), z.unknown()).optional().meta({ description: '附加指标或上下文' }),
  })
  .meta({ id: 'ChannelHealthReason' });

const healthMetricsSchema = z
  .object({
    windowMinutes: z.number().int().meta({ description: '统计时间窗口，分钟' }),
    totalAttempts: z.number().int().meta({ description: '已结束的尝试总数' }),
    effectiveAttempts: z
      .number()
      .int()
      .meta({ description: '计入可用率的有效尝试数（不含客户端自身 4xx 与模型 404）' }),
    successCount: z.number().int().meta({ description: '成功次数' }),
    faultCount: z.number().int().meta({ description: '计入渠道故障的失败次数' }),
    clientErrorCount: z.number().int().meta({ description: '客户端取消或请求参数错误次数' }),
    authErrorCount: z.number().int().meta({ description: '上游鉴权失败（401/403）次数' }),
    rateLimitCount: z.number().int().meta({ description: '上游限流（429）或并发上限次数' }),
    modelNotFoundCount: z.number().int().meta({ description: '上游返回模型不存在（404）次数' }),
    timeoutCount: z.number().int().meta({ description: '上游超时（408/504/流停滞）次数' }),
    upstreamErrorCount: z.number().int().meta({ description: '上游 5xx 或连接不可达次数' }),
    otherErrorCount: z.number().int().meta({ description: '其他未归类失败或未知状态次数' }),
    failoverCount: z.number().int().meta({ description: '未执行即失败并可切换其他成员的次数' }),
    availabilityRate: z.number().nullable().meta({ description: '可用率，0–1；无有效样本时为 null' }),
    avgDurationMs: z.number().int().nullable().meta({ description: '成功尝试的平均总耗时，毫秒' }),
    p95DurationMs: z.number().int().nullable().meta({ description: '成功尝试的 P95 总耗时，毫秒' }),
    ttftCount: z.number().int().meta({ description: '计入首字延迟统计的成功流式尝试数' }),
    avgTtftMs: z.number().int().nullable().meta({ description: '单次成功流式尝试的平均首字延迟，毫秒' }),
    p50TtftMs: z.number().int().nullable().meta({ description: '单次成功流式尝试的 P50 首字延迟，毫秒' }),
    p95TtftMs: z.number().int().nullable().meta({ description: '单次成功流式尝试的 P95 首字延迟，毫秒' }),
    cacheSampleCount: z.number().int().meta({ description: '计入缓存率统计的成功尝试数' }),
    cacheReadTokens: z.number().int().meta({ description: '命中缓存读取的输入 token 总数' }),
    cacheContextTokens: z.number().int().meta({ description: '计入缓存率统计的输入上下文 token 总数' }),
    cacheHitRate: z.number().nullable().meta({
      description: '缓存命中率，0–1（缓存读取 token / 上下文 token）；无有效样本时为 null',
    }),
  })
  .meta({ id: 'ChannelHealthMetrics' });

const breakerSchema = z
  .object({
    channelId: z.uuid(),
    state: z.enum(['closed', 'open', 'half_open']).meta({
      description: '`closed` 正常累积中；`open` 熔断冷却中；`half_open` 冷却结束等待试探恢复',
    }),
    failures: z.number().int().meta({ description: '当前连续失败次数' }),
    cooldownMs: z.number().int().meta({ description: '当前熔断冷却时长，毫秒' }),
    openUntil: z.iso.datetime().nullable().meta({ description: '熔断冷却结束时间' }),
    openedAt: z.iso.datetime().nullable().meta({ description: '进入熔断的时间' }),
    lastErrorCode: z.string().nullable().meta({ description: '最近一次触发熔断计数的错误码' }),
    lastFailureAt: z.iso.datetime().nullable().meta({ description: '最近一次失败时间' }),
  })
  .nullable()
  .meta({ id: 'ChannelBreakerState', description: '当前进程内的内存熔断器状态；无失败记录或聚合渠道为 null' });

const healthSummaryItemSchema = z
  .object({
    channelId: z.uuid(),
    channelName: z.string(),
    channelType: z.enum(channelTypes),
    enabled: z.boolean(),
    status: healthStatusSchema,
    score: z.number().int().nullable().meta({ description: '综合健康分，0–100；无有效样本时为 null' }),
    availabilityStatus: healthStatusSchema,
    qualityStatus: healthStatusSchema.nullable().meta({
      description: '质量校验维度状态（如缓存命中率基线检测）；样本不足或不适用时为 null',
    }),
    reasons: z.array(healthReasonSchema),
    metrics: healthMetricsSchema,
    breaker: breakerSchema,
    extensions: z
      .record(z.string(), z.unknown())
      .meta({ description: '质量校验维度的附加摘要（如缓存命中率基线对比）' }),
    evaluatedAt: z.iso.datetime(),
    statusChangedAt: z.iso.datetime(),
  })
  .meta({ id: 'ChannelHealthSummary' });

const healthEventSchema = z
  .object({
    id: z.uuid(),
    channelId: z.uuid(),
    channelName: z.string(),
    channelType: z.enum(channelTypes),
    dimension: healthDimensionSchema,
    source: healthSourceSchema,
    previousStatus: healthStatusSchema,
    currentStatus: healthStatusSchema,
    score: z.number().int().nullable(),
    reasons: z.array(healthReasonSchema),
    metrics: healthMetricsSchema,
    acknowledgedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'ChannelHealthEvent' });

const timelinePointSchema = z
  .object({
    bucketStart: z.iso.datetime(),
    totalAttempts: z.number().int(),
    effectiveAttempts: z.number().int(),
    successCount: z.number().int(),
    faultCount: z.number().int(),
    clientErrorCount: z.number().int(),
    authErrorCount: z.number().int(),
    rateLimitCount: z.number().int(),
    modelNotFoundCount: z.number().int(),
    timeoutCount: z.number().int(),
    upstreamErrorCount: z.number().int(),
    otherErrorCount: z.number().int(),
    failoverCount: z.number().int(),
    availabilityRate: z.number().nullable(),
    avgDurationMs: z.number().int().nullable(),
    p95DurationMs: z.number().int().nullable(),
    ttftCount: z.number().int(),
    avgTtftMs: z.number().int().nullable(),
    p50TtftMs: z.number().int().nullable(),
    p95TtftMs: z.number().int().nullable(),
    cacheSampleCount: z.number().int(),
    cacheReadTokens: z.number().int(),
    cacheContextTokens: z.number().int(),
    cacheHitRate: z.number().nullable(),
  })
  .meta({ id: 'ChannelHealthTimelinePoint' });

const modelBreakdownSchema = z
  .object({
    model: z.string(),
    totalAttempts: z.number().int(),
    effectiveAttempts: z.number().int(),
    successCount: z.number().int(),
    faultCount: z.number().int(),
    authErrorCount: z.number().int(),
    rateLimitCount: z.number().int(),
    modelNotFoundCount: z.number().int(),
    timeoutCount: z.number().int(),
    upstreamErrorCount: z.number().int(),
    otherErrorCount: z.number().int(),
    availabilityRate: z.number().nullable(),
    avgDurationMs: z.number().int().nullable(),
    ttftCount: z.number().int(),
    avgTtftMs: z.number().int().nullable(),
    p50TtftMs: z.number().int().nullable(),
    p95TtftMs: z.number().int().nullable(),
    cacheSampleCount: z.number().int(),
    cacheReadTokens: z.number().int(),
    cacheContextTokens: z.number().int(),
    cacheHitRate: z.number().nullable(),
  })
  .meta({ id: 'ChannelHealthModelBreakdown' });

const recentErrorSchema = z
  .object({
    id: z.uuid(),
    requestId: z.uuid(),
    channelId: z.uuid(),
    channelName: z.string(),
    channelType: z.enum(channelTypes),
    model: z.string(),
    httpStatus: z.number().int().nullable(),
    errorCode: z.string().nullable(),
    errorMessage: z.string().nullable().meta({ description: '订阅渠道始终为 null，避免暴露上游账号信息' }),
    noExecution: z.boolean().nullable(),
    startedAt: z.iso.datetime(),
    durationMs: z.number().int().nullable(),
  })
  .meta({ id: 'ChannelHealthErrorSample' });

const memberHealthSchema = z.object({
  channelId: z.uuid(),
  channelName: z.string(),
  channelType: z.enum(channelTypes),
  enabled: z.boolean(),
  priority: z.number().int(),
  weight: z.number().int(),
  status: healthStatusSchema,
  score: z.number().int().nullable(),
  availabilityRate: z.number().nullable(),
  effectiveAttempts: z.number().int(),
  faultCount: z.number().int(),
  p50TtftMs: z.number().int().nullable(),
  p95TtftMs: z.number().int().nullable(),
  cacheHitRate: z.number().nullable(),
  reasons: z.array(healthReasonSchema),
});

const healthDetailSchema = z
  .object({
    channel: healthSummaryItemSchema,
    range: z.enum(healthRanges),
    rangeMetrics: healthMetricsSchema,
    timeline: z.array(timelinePointSchema),
    models: z.array(modelBreakdownSchema),
    members: z.array(memberHealthSchema),
    recentErrors: z.array(recentErrorSchema),
    recentEvents: z.array(healthEventSchema),
  })
  .meta({ id: 'ChannelHealthDetail' });

const summaryQuery = z.object({
  status: z.enum(channelHealthStatuses, { error: '健康状态无效' }).optional().meta({
    description: '只返回该健康状态的渠道',
  }),
  type: z.enum(channelTypes, { error: '渠道类型无效' }).optional().meta({
    description: '只返回该类型的渠道',
  }),
});

const detailQuery = z.object({
  range: z.enum(healthRanges, { error: '时间范围需为 1h、24h 或 7d' }).default('24h').meta({
    description: '趋势与统计的时间范围，默认 `24h`',
  }),
});

const eventsQuery = z.object({
  filter: z.enum(['alerts', 'all'], { error: '筛选条件需为 alerts 或 all' }).default('all').meta({
    description: '`alerts` 仅返回未确认的亚健康或异常事件；`all` 返回全部状态跃迁事件',
  }),
  channelId: z.uuid('渠道标识无效').optional().meta({ description: '只返回该渠道的事件' }),
  dimension: z.enum(channelHealthDimensions, { error: '审计维度无效' }).optional().meta({
    description: '只返回该审计维度的事件',
  }),
  cursor: z.string().max(512).optional().meta({ description: '上一页响应中的 `nextCursor`' }),
  limit: cursorLimitInput.meta({ description: '每页条数，1–100', example: 20 }),
});

export function channelHealthApi(channelHealth: ChannelHealthService, auth: ApiAuth) {
  const read = auth.admin('channels:read');
  return createApi()
    .openapi(
      createRoute({
        method: 'get',
        path: '/admin/channels/health',
        tags: ['Channels'],
        summary: '渠道健康度汇总',
        description: '返回所有未删除渠道的当前可用性健康状态、窗口指标与内存熔断状态。需要权限 `channels:read`。',
        security: read.security,
        middleware: [read.middleware] as const,
        request: { query: summaryQuery },
        responses: {
          200: jsonResponse(
            z
              .object({
                evaluatedAt: z.iso.datetime(),
                windowMinutes: z.number().int(),
                unacknowledgedAlerts: z.number().int(),
                items: z.array(healthSummaryItemSchema),
              })
              .meta({ id: 'ChannelHealthSummaryResponse' }),
            '渠道健康度汇总',
          ),
          400: errorResponse('查询参数无效'),
          ...adminErrors,
        },
      }),
      async (c) => c.json(await channelHealth.summary(c.req.valid('query')), 200),
    )
    .openapi(
      createRoute({
        method: 'get',
        path: '/admin/channels/health/events',
        tags: ['Channels'],
        summary: '渠道健康审计事件列表',
        description: '按创建时间倒序返回渠道健康状态跃迁审计事件，使用游标分页。需要权限 `channels:read`。',
        security: read.security,
        middleware: [read.middleware] as const,
        request: { query: eventsQuery },
        responses: {
          200: jsonResponse(
            z
              .object({
                items: z.array(healthEventSchema),
                nextCursor: z.string().nullable().meta({ description: '下一页的游标；没有更多时为 null' }),
              })
              .meta({ id: 'ChannelHealthEventPage' }),
            '渠道健康审计事件列表',
          ),
          400: errorResponse('参数或游标无效'),
          ...adminErrors,
        },
      }),
      async (c) => c.json(await channelHealth.pageEvents(c.req.valid('query')), 200),
    )
    .openapi(
      createRoute({
        method: 'get',
        path: '/admin/channels/{channelId}/health',
        tags: ['Channels'],
        summary: '渠道健康度详情',
        description:
          '返回单个渠道的实时评估、时间线趋势、按模型或子渠道拆解、近期错误样本与状态变更记录。需要权限 `channels:read`。',
        security: read.security,
        middleware: [read.middleware] as const,
        request: { params: channelIdParams, query: detailQuery },
        responses: {
          200: jsonResponse(healthDetailSchema, '渠道健康度详情'),
          400: errorResponse('渠道标识或时间范围无效'),
          ...adminErrors,
          404: errorResponse('渠道不存在或已删除'),
        },
      }),
      async (c) => c.json(await channelHealth.detail(c.req.valid('param').channelId, c.req.valid('query').range), 200),
    );
}

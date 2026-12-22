import { createRoute, z } from '@hono/zod-openapi';

import { cursorLimitInput } from '../../core/pagination.ts';
import { type ApiAuth, createApi, errorResponse, jsonResponse, moneySchema } from '../../openapi/common.ts';
import type { StatsService } from './service.ts';

const countString = z.string().meta({ description: '非负整数，十进制字符串', example: '128' });

const usageStatsSchema = z
  .object({
    requestCount: countString.meta({ description: '请求数' }),
    tokens: countString.meta({ description: '总 token 数' }),
    chargedAmount: moneySchema.meta({ description: '已结算消费金额' }),
  })
  .meta({ id: 'UsageStats' });

const meUsageSchema = z
  .object({
    currency: z.string().meta({ description: '显示用的货币单位', example: 'USD' }),
    range: z.enum(['24h', '30d']).meta({ description: '按模型统计的时间窗口' }),
    summary: z.object({
      last24Hours: usageStatsSchema.meta({ description: '近 24 小时滚动窗口统计' }),
      last7DaysChargedAmount: moneySchema.meta({ description: '近 7 天已结算消费金额' }),
      last30DaysChargedAmount: moneySchema.meta({ description: '近 30 天已结算消费金额' }),
    }),
    trend: z
      .array(
        usageStatsSchema.extend({
          date: z.string().meta({ description: 'Asia/Shanghai 自然日，YYYY-MM-DD', example: '2026-10-15' }),
        }),
      )
      .meta({ description: '近 7 个自然日的每日用量趋势' }),
    models: z
      .array(
        usageStatsSchema.extend({
          modelId: z.uuid().nullable().meta({ description: '模型标识；未识别模型的请求为 null' }),
          name: z.string().nullable().meta({ description: '模型名称；未识别模型时为 null' }),
        }),
      )
      .meta({ description: '所选时间窗口内按模型汇总的用量，按消费金额降序' }),
  })
  .meta({ id: 'MeUsage' });

const spendingRankingQuery = z
  .object({
    from: z.iso.datetime({ offset: true }).meta({
      description: '起始时间（含），ISO 8601 带时区格式',
      example: '2026-12-01T00:00:00+08:00',
    }),
    until: z.iso.datetime({ offset: true }).optional().meta({
      description: '结束时间（不含），ISO 8601 带时区格式；留空时为当前时间，最大跨度 366 天',
      example: '2026-12-19T00:00:00+08:00',
    }),
    limit: cursorLimitInput.meta({ description: '返回前 N 名，1–100，默认 20', example: 20 }),
    role: z.enum(['user', 'admin'], { error: '角色需为 user 或 admin' }).optional().meta({
      description: '只统计该角色的用户，如传 user 排除管理员',
    }),
    groupId: z.uuid('用户组标识无效').optional().meta({
      description: '只统计该用户组内的当前成员',
    }),
  })
  .refine(({ from, until }) => !until || Date.parse(from) < Date.parse(until), '开始时间必须早于结束时间');

const spendingRankingEntrySchema = usageStatsSchema
  .extend({
    rank: z.number().int().positive().meta({ description: '排名，从 1 开始' }),
    userId: z.uuid(),
    username: z.string(),
    role: z.enum(['admin', 'user']),
    deleted: z.boolean().meta({ description: '该用户当前是否已删除' }),
  })
  .meta({ id: 'SpendingRankingEntry' });

const spendingRankingSchema = z
  .object({
    currency: z.string().meta({ description: '显示用的货币单位', example: 'USD' }),
    from: z.iso.datetime().meta({ description: '统计起始时间（含）' }),
    until: z.iso.datetime().meta({ description: '统计结束时间（不含）' }),
    total: usageStatsSchema
      .extend({
        userCount: z.number().int().meta({ description: '时间段内有消费的总用户数' }),
      })
      .meta({ description: '符合筛选条件的所有有消费用户的合计' }),
    items: z.array(spendingRankingEntrySchema).meta({ description: '按已结算消费金额降序排列的前 N 名' }),
  })
  .meta({ id: 'SpendingRanking' });

const keyUnauthorized = errorResponse('缺少 API Key，或 Key 无效、已过期');
const unauthorized = errorResponse('缺少管理令牌，或令牌无效、已过期');
const forbidden = errorResponse('令牌缺少所需权限');

export function statsApi(stats: StatsService, auth: ApiAuth) {
  const read = auth.admin('wallet:read');
  return createApi()
    .openapi(
      createRoute({
        method: 'get',
        path: '/me/usage',
        tags: ['Me'],
        summary: '当前用户的用量统计',
        description: '返回当前用户的滚动消费汇总、近 7 日每日趋势以及按模型分布的用量。',
        security: auth.apiKey.security,
        middleware: [auth.apiKey.middleware] as const,
        request: {
          query: z.object({
            range: z
              .enum(['24h', '30d'], { error: '时间范围需为 24h 或 30d' })
              .default('30d')
              .meta({ description: '按模型统计的时间窗口，24h 或 30d，默认 30d' }),
          }),
        },
        responses: {
          200: jsonResponse(meUsageSchema, '用量统计'),
          400: errorResponse('参数无效'),
          401: keyUnauthorized,
        },
      }),
      async (c) => {
        const userId = c.get('identity').user.id;
        const { range } = c.req.valid('query');
        const [summary, trend, models] = await Promise.all([
          stats.stats(userId),
          stats.trend(userId),
          stats.models(userId, range),
        ]);
        return c.json(
          {
            currency: stats.currency,
            range,
            summary: {
              last24Hours: {
                requestCount: summary.requestCount,
                tokens: summary.tokens,
                chargedAmount: summary.chargedAmount,
              },
              last7DaysChargedAmount: summary.last7DaysChargedAmount,
              last30DaysChargedAmount: summary.last30DaysChargedAmount,
            },
            trend: trend.map(({ date, requestCount, tokens, chargedAmount }) => ({
              date,
              requestCount,
              tokens,
              chargedAmount,
            })),
            models: models.map(({ modelId, name, requestCount, tokens, chargedAmount }) => ({
              modelId,
              name,
              requestCount,
              tokens,
              chargedAmount,
            })),
          },
          200,
        );
      },
    )
    .openapi(
      createRoute({
        method: 'get',
        path: '/admin/wallet/spending-ranking',
        tags: ['Wallet'],
        summary: '用户消费排行',
        description:
          '统计指定时间段 `[from, until)` 内各用户的已结算消费并按消费金额降序返回前 N 名；仅包含有消费的用户，最大时间跨度 366 天。需要权限 `wallet:read`。',
        security: read.security,
        middleware: [read.middleware] as const,
        request: { query: spendingRankingQuery },
        responses: {
          200: jsonResponse(spendingRankingSchema, '消费排行'),
          400: errorResponse('参数或时间范围无效'),
          401: unauthorized,
          403: forbidden,
          404: errorResponse('指定的用户组不存在'),
        },
      }),
      async (c) => {
        const result = await stats.spendingRanking(c.req.valid('query'));
        return c.json(
          {
            currency: result.currency,
            from: result.from,
            until: result.until,
            total: {
              userCount: result.total.userCount,
              requestCount: result.total.requestCount,
              tokens: result.total.tokens,
              chargedAmount: result.total.chargedAmount,
            },
            items: result.items.map((item) => ({
              rank: item.rank,
              userId: item.userId,
              username: item.username,
              role: item.role,
              deleted: item.deleted,
              requestCount: item.requestCount,
              tokens: item.tokens,
              chargedAmount: item.chargedAmount,
            })),
          },
          200,
        );
      },
    );
}

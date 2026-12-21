import { createRoute, z } from '@hono/zod-openapi';

import { cursorLimitInput } from '../../core/pagination.ts';
import {
  type ApiAuth,
  createApi,
  errorResponse,
  jsonBody,
  jsonResponse,
  moneySchema,
  userIdParams,
} from '../../openapi/common.ts';
import { ledgerKind } from '../database/schema/index.ts';
import { adjustmentAmount, adjustmentReason } from './schemas.ts';
import type { WalletService } from './service.ts';

const countString = z.string().meta({ description: '非负整数，十进制字符串', example: '128' });

const walletSchema = z
  .object({
    currency: z.string().meta({ description: '显示用的货币单位', example: 'USD' }),
    balance: moneySchema.meta({ description: '余额' }),
    reserved: moneySchema.meta({ description: '早期请求冻结的金额；请求在结算时按实际用量扣费' }),
    available: moneySchema.meta({ description: '余额减去冻结金额；不允许透支时需为正才能发起计费请求' }),
    allowOverdraft: z.boolean().meta({ description: '是否允许透支；为 true 时可用余额为零或负数仍可发起计费请求' }),
  })
  .meta({ id: 'Wallet' });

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

const ledgerBaseFields = {
  id: z.uuid(),
  kind: z.enum(ledgerKind.enumValues),
  balanceDelta: moneySchema.meta({ description: '余额变动，扣减为负数' }),
  reservedDelta: moneySchema.meta({ description: '冻结金额变动，释放为负数' }),
  balanceAfter: moneySchema.meta({ description: '变动后的余额' }),
  reservedAfter: moneySchema.meta({ description: '变动后的冻结金额' }),
  reason: z.string(),
  requestId: z.uuid().nullable().meta({ description: '关联的网关请求标识' }),
  createdAt: z.iso.datetime(),
};

const meLedgerEntrySchema = z.object(ledgerBaseFields).meta({ id: 'MeWalletLedgerEntry' });

const adminLedgerEntrySchema = z
  .object({
    ...ledgerBaseFields,
    actor: z
      .object({
        id: z.uuid(),
        username: z.string().nullable(),
      })
      .nullable()
      .meta({ description: '操作管理员；系统自动记账时为 null' }),
  })
  .meta({ id: 'AdminWalletLedgerEntry' });

const ledgerQuery = z.object({
  cursor: z.string().max(512).optional().meta({ description: '上一页响应中的 `nextCursor`' }),
  limit: cursorLimitInput.meta({ description: '每页条数，1–100', example: 20 }),
  filter: z
    .enum(['all', 'manual'], { error: '筛选条件需为 all 或 manual' })
    .default('all')
    .meta({ description: '流水来源筛选：all 返回全部，manual 仅返回非系统操作（含充值、余额调整与人工核对修正）' }),
});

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

const adjustmentSchema = z
  .object({
    id: z.uuid(),
    amount: moneySchema.meta({ description: '调整金额，扣减为负数' }),
    balanceAfter: moneySchema.meta({ description: '调整后的余额' }),
    reason: z.string(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'WalletAdjustment' });

const adjustmentHeaders = z.object({
  'idempotency-key': z
    .string({ error: '缺少 Idempotency-Key 请求头' })
    .regex(/^[A-Za-z0-9_.:-]{1,128}$/, 'Idempotency-Key 需为 1–128 位字母、数字或 _ . : -')
    .meta({
      description: '幂等键，如支付订单号。相同的键重复提交时返回首次的结果，参数不同时返回 409',
      example: 'order-20261015-0001',
    }),
});

const keyUnauthorized = errorResponse('缺少 API Key，或 Key 无效、已过期');
const unauthorized = errorResponse('缺少管理令牌，或令牌无效、已过期');
const forbidden = errorResponse('令牌缺少所需权限');

export function walletApi(wallet: WalletService, auth: ApiAuth) {
  const read = auth.admin('wallet:read');
  const write = auth.admin('wallet:write');
  return createApi()
    .openapi(
      createRoute({
        method: 'get',
        path: '/me/balance',
        tags: ['Me'],
        summary: '当前用户的余额',
        security: auth.apiKey.security,
        middleware: [auth.apiKey.middleware] as const,
        responses: {
          200: jsonResponse(walletSchema, '余额'),
          401: keyUnauthorized,
        },
      }),
      async (c) => c.json(await wallet.get(c.get('identity').user.id), 200),
    )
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
        const [balance, summary, trend, models] = await Promise.all([
          wallet.get(userId),
          wallet.stats(userId),
          wallet.trend(userId),
          wallet.models(userId, range),
        ]);
        return c.json(
          {
            currency: balance.currency,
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
        path: '/me/wallet/ledger',
        tags: ['Me'],
        summary: '当前用户的资金流水',
        description: '按创建时间倒序返回当前用户的钱包资金流水，使用游标分页。',
        security: auth.apiKey.security,
        middleware: [auth.apiKey.middleware] as const,
        request: { query: ledgerQuery },
        responses: {
          200: jsonResponse(
            z
              .object({
                currency: z.string().meta({ description: '显示用的货币单位', example: 'USD' }),
                items: z.array(meLedgerEntrySchema),
                nextCursor: z.string().nullable().meta({ description: '下一页的游标；没有更多时为 null' }),
              })
              .meta({ id: 'MeWalletLedgerPage' }),
            '资金流水列表',
          ),
          400: errorResponse('参数或游标无效'),
          401: keyUnauthorized,
        },
      }),
      async (c) => {
        const page = await wallet.ledgerPage(c.get('identity').user.id, c.req.valid('query'));
        return c.json(
          {
            currency: page.currency,
            items: page.items.map((item) => ({
              id: item.id,
              kind: item.kind,
              balanceDelta: item.amount,
              reservedDelta: item.reservedAmount,
              balanceAfter: item.balanceAfter,
              reservedAfter: item.reservedAfter,
              reason: item.reason,
              requestId: item.requestId,
              createdAt: item.createdAt,
            })),
            nextCursor: page.nextCursor,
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
        const result = await wallet.spendingRanking(c.req.valid('query'));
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
    )
    .openapi(
      createRoute({
        method: 'get',
        path: '/admin/users/{userId}/wallet',
        tags: ['Wallet'],
        summary: '用户余额',
        description: '需要权限 `wallet:read`。',
        security: read.security,
        middleware: [read.middleware] as const,
        request: { params: userIdParams },
        responses: {
          200: jsonResponse(walletSchema, '余额'),
          401: unauthorized,
          403: forbidden,
          404: errorResponse('用户不存在'),
        },
      }),
      async (c) => c.json(await wallet.get(c.req.valid('param').userId), 200),
    )
    .openapi(
      createRoute({
        method: 'get',
        path: '/admin/users/{userId}/wallet/ledger',
        tags: ['Wallet'],
        summary: '用户资金流水',
        description: '按创建时间倒序返回指定用户的资金流水，使用游标分页。需要权限 `wallet:read`。',
        security: read.security,
        middleware: [read.middleware] as const,
        request: { params: userIdParams, query: ledgerQuery },
        responses: {
          200: jsonResponse(
            z
              .object({
                currency: z.string().meta({ description: '显示用的货币单位', example: 'USD' }),
                items: z.array(adminLedgerEntrySchema),
                nextCursor: z.string().nullable().meta({ description: '下一页的游标；没有更多时为 null' }),
              })
              .meta({ id: 'AdminWalletLedgerPage' }),
            '资金流水列表',
          ),
          400: errorResponse('参数或游标无效'),
          401: unauthorized,
          403: forbidden,
          404: errorResponse('用户不存在'),
        },
      }),
      async (c) => {
        const page = await wallet.ledgerPage(c.req.valid('param').userId, c.req.valid('query'));
        return c.json(
          {
            currency: page.currency,
            items: page.items.map((item) => ({
              id: item.id,
              kind: item.kind,
              balanceDelta: item.amount,
              reservedDelta: item.reservedAmount,
              balanceAfter: item.balanceAfter,
              reservedAfter: item.reservedAfter,
              reason: item.reason,
              requestId: item.requestId,
              actor: item.actorId ? { id: item.actorId, username: item.actorName } : null,
              createdAt: item.createdAt,
            })),
            nextCursor: page.nextCursor,
          },
          200,
        );
      },
    )
    .openapi(
      createRoute({
        method: 'post',
        path: '/admin/users/{userId}/wallet/adjustments',
        tags: ['Wallet'],
        summary: '调整余额',
        description:
          '正数充值，负数扣减，不允许透支时扣减额以可用余额为上限。必须携带 `Idempotency-Key`。需要权限 `wallet:write`。',
        security: write.security,
        middleware: [write.middleware] as const,
        request: {
          params: userIdParams,
          headers: adjustmentHeaders,
          body: jsonBody(
            z
              .object({
                amount: adjustmentAmount.meta({ description: '金额，正数充值、负数扣减，最多六位小数', example: '10' }),
                reason: adjustmentReason.meta({ description: '原因，最多 300 个字符', example: '在线充值' }),
              })
              .meta({ id: 'AdjustWallet' }),
          ),
        },
        responses: {
          200: jsonResponse(adjustmentSchema, '余额调整记录；幂等重放时返回首次的记录'),
          400: errorResponse('参数无效，或扣减金额超过可用余额'),
          401: unauthorized,
          403: forbidden,
          404: errorResponse('用户不存在或已删除'),
          409: errorResponse('幂等键已用于参数不同的调整'),
        },
      }),
      async (c) => {
        const entry = await wallet.adjust(c.get('principal'), {
          userId: c.req.valid('param').userId,
          idempotencyKey: c.req.valid('header')['idempotency-key'],
          ...c.req.valid('json'),
        });
        return c.json(
          {
            id: entry.id,
            amount: entry.amount,
            balanceAfter: entry.balanceAfter,
            reason: entry.reason,
            createdAt: entry.createdAt,
          },
          200,
        );
      },
    );
}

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

const walletSchema = z
  .object({
    currency: z.string().meta({ description: '显示用的货币单位', example: 'USD' }),
    balance: moneySchema.meta({ description: '余额' }),
    reserved: moneySchema.meta({ description: '早期请求冻结的金额；请求在结算时按实际用量扣费' }),
    available: moneySchema.meta({ description: '余额减去冻结金额；不允许透支时需为正才能发起计费请求' }),
    allowOverdraft: z.boolean().meta({ description: '是否允许透支；为 true 时可用余额为零或负数仍可发起计费请求' }),
  })
  .meta({ id: 'Wallet' });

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

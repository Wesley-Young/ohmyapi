import { createRoute, z } from '@hono/zod-openapi';

import { cursorLimitInput } from '../../core/pagination.ts';
import {
  type ApiAuth,
  createApi,
  errorResponse,
  jsonResponse,
  moneySchema,
  requestIdParams,
} from '../../openapi/common.ts';
import type { BillingRecords } from '../billing/records.ts';
import { endpoints, ledgerKind, requestStatus, requestTransports } from '../database/schema/index.ts';
import type { RequestHistory } from './history.ts';

const countString = z.string().meta({ description: '非负整数，十进制字符串', example: '1024' });

const requestUsageSchema = z
  .object({
    inputTokens: countString,
    outputTokens: countString,
    cacheReadTokens: countString.nullable().meta({ description: '缓存读取 token 数；无法确认时为 null' }),
    cacheWriteTokens: countString,
    contextTokens: countString,
    generatedImages: countString,
    webSearchCalls: countString,
    webSearchPreviewCalls: countString,
  })
  .meta({ id: 'RequestUsage' });

const requestSummarySchema = z
  .object({
    id: z.uuid(),
    apiKeyId: z.uuid().nullable(),
    apiKeyName: z.string().nullable(),
    model: z.string().meta({ description: '请求的模型名称' }),
    endpoint: z.enum(endpoints),
    transport: z.enum(requestTransports),
    channelId: z.uuid().nullable(),
    channelName: z.string().nullable(),
    status: z.enum(requestStatus.enumValues),
    billingEnabled: z.boolean(),
    usageFinal: z.boolean().meta({ description: '用量是否已最终确认' }),
    reservedAmount: moneySchema.meta({ description: '预占金额' }),
    heldAmount: moneySchema.meta({ description: '当前仍冻结的金额' }),
    chargedAmount: moneySchema.nullable().meta({ description: '已结算扣费金额；未结算时为 null' }),
    quotedAmount: moneySchema.nullable().meta({ description: '按当前规则计算的费用参考值' }),
    streaming: z.boolean(),
    httpStatus: z.number().int().nullable(),
    reasoningEffort: z.string().nullable(),
    ttftMs: z.number().int().nullable().meta({ description: '流式首字延迟（毫秒）' }),
    outputTps: z.number().nullable().meta({ description: '输出速率（token/秒）' }),
    durationMs: z.number().int().nullable().meta({ description: '请求总耗时（毫秒）' }),
    errorCode: z.string().nullable(),
    upstreamRequestId: z.string().nullable(),
    usage: requestUsageSchema.nullable(),
    receivedAt: z.iso.datetime(),
  })
  .meta({ id: 'MeRequestSummary' });

const requestLedgerEntrySchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(ledgerKind.enumValues),
    balanceDelta: moneySchema,
    reservedDelta: moneySchema,
    balanceAfter: moneySchema,
    reservedAfter: moneySchema,
    reason: z.string(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'RequestLedgerEntry' });

const requestDetailSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(requestStatus.enumValues),
    model: z.string(),
    endpoint: z.enum(endpoints),
    transport: z.enum(requestTransports),
    channelId: z.uuid().nullable(),
    billingEnabled: z.boolean(),
    usageFinal: z.boolean(),
    reserved: moneySchema,
    held: moneySchema,
    charged: moneySchema.nullable(),
    currency: z.string(),
    errorCode: z.string().nullable(),
    errorMessage: z.string().nullable(),
    httpStatus: z.number().int().nullable(),
    upstreamRequestId: z.string().nullable(),
    upstreamServiceTier: z.string().nullable(),
    usage: requestUsageSchema.nullable(),
    receivedAt: z.iso.datetime(),
    durationMs: z.number().int().nullable(),
    ledger: z.array(requestLedgerEntrySchema).meta({ description: '该请求关联的资金流水，按时间升序' }),
  })
  .meta({ id: 'MeRequestDetail' });

const listRequestsQuery = z
  .object({
    keyOnly: z
      .enum(['true', 'false'], { error: 'keyOnly 需为 true 或 false' })
      .default('false')
      .meta({ description: '为 true 时只返回当前 API Key 发起的请求；默认 false 返回当前用户的全部请求' }),
    model: z.string().trim().max(128).optional().meta({ description: '按请求模型名包含筛选' }),
    from: z.iso.datetime({ offset: true }).optional().meta({ description: '起始时间（含），ISO 8601 格式' }),
    until: z.iso.datetime({ offset: true }).optional().meta({ description: '结束时间（不含），ISO 8601 格式' }),
    cursor: z.string().max(512).optional().meta({ description: '上一页响应中的 `nextCursor`' }),
    limit: cursorLimitInput.meta({ description: '每页条数，1–100', example: 20 }),
  })
  .refine(({ from, until }) => !from || !until || Date.parse(from) < Date.parse(until), '开始时间必须早于结束时间');

const keyUnauthorized = errorResponse('缺少 API Key，或 Key 无效、已过期');

export function gatewayApi(history: RequestHistory, billingRecords: BillingRecords, auth: ApiAuth) {
  return createApi()
    .openapi(
      createRoute({
        method: 'get',
        path: '/me/requests',
        tags: ['Me'],
        summary: '当前用户的请求列表',
        description: '按接收时间倒序返回当前用户的网关请求记录，支持按当前 API Key、模型和时间范围筛选，使用游标分页。',
        security: auth.apiKey.security,
        middleware: [auth.apiKey.middleware] as const,
        request: { query: listRequestsQuery },
        responses: {
          200: jsonResponse(
            z
              .object({
                currency: z.string().meta({ description: '显示用的货币单位', example: 'USD' }),
                items: z.array(requestSummarySchema),
                nextCursor: z.string().nullable().meta({ description: '下一页的游标；没有更多时为 null' }),
              })
              .meta({ id: 'MeRequestPage' }),
            '请求列表',
          ),
          400: errorResponse('参数或游标无效'),
          401: keyUnauthorized,
        },
      }),
      async (c) => {
        const identity = c.get('identity');
        const { keyOnly, model, from, until, cursor, limit } = c.req.valid('query');
        const page = await history.pageOwn(identity.user.id, {
          cursor,
          limit,
          apiKeyId: keyOnly === 'true' ? identity.key.id : undefined,
          model,
          from,
          until,
        });
        return c.json(page, 200);
      },
    )
    .openapi(
      createRoute({
        method: 'get',
        path: '/me/requests/{requestId}',
        tags: ['Me'],
        summary: '当前用户的请求详情',
        description: '返回当前用户单条网关请求的用量、费用与关联资金流水。',
        security: auth.apiKey.security,
        middleware: [auth.apiKey.middleware] as const,
        request: { params: requestIdParams },
        responses: {
          200: jsonResponse(requestDetailSchema, '请求详情'),
          400: errorResponse('请求标识无效'),
          401: keyUnauthorized,
          404: errorResponse('请求不存在'),
        },
      }),
      async (c) => {
        const detail = await billingRecords.detailForUser(c.get('identity').user.id, c.req.valid('param').requestId);
        return c.json(
          {
            id: detail.id,
            status: detail.status,
            model: detail.model,
            endpoint: detail.endpoint,
            transport: detail.transport,
            channelId: detail.channelId,
            billingEnabled: detail.billingEnabled,
            usageFinal: detail.usageFinal,
            reserved: detail.reserved,
            held: detail.held,
            charged: detail.charged,
            currency: detail.currency,
            errorCode: detail.errorCode,
            errorMessage: detail.errorMessage,
            httpStatus: detail.httpStatus,
            upstreamRequestId: detail.upstreamRequestId,
            upstreamServiceTier: detail.upstreamServiceTier,
            usage: detail.usage,
            receivedAt: detail.receivedAt,
            durationMs: detail.durationMs,
            ledger: detail.ledger.map((item) => ({
              id: item.id,
              kind: item.kind,
              balanceDelta: item.amount,
              reservedDelta: item.reservedAmount,
              balanceAfter: item.balanceAfter,
              reservedAfter: item.reservedAfter,
              reason: item.reason,
              createdAt: item.createdAt,
            })),
          },
          200,
        );
      },
    );
}

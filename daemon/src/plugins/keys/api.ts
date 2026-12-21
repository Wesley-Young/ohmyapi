import { createRoute, z } from '@hono/zod-openapi';

import { type ApiAuth, createApi, errorResponse, jsonResponse, moneySchema } from '../../openapi/common.ts';
import { endpoints, modelOutputKind, priceRuleKind, pricingModes } from '../database/schema/index.ts';
import type { PricingService } from '../pricing/service.ts';
import type { KeyService } from './service.ts';

const unitPrice = z.string().nullable().meta({ description: '单价，十进制字符串；null 表示不支持或未配置' });

const priceBreakdownSchema = z.object({
  inputPrice: unitPrice.meta({ description: '每百万输入 token 价格' }),
  outputPrice: unitPrice.meta({ description: '每百万输出 token 价格' }),
  cacheReadPrice: unitPrice.meta({ description: '每百万缓存读取 token 价格' }),
  cacheWritePrice: unitPrice.meta({ description: '每百万缓存写入 token 价格' }),
  imagePrice: unitPrice.meta({ description: '每张生成图片价格' }),
  webSearchPrice: unitPrice.meta({ description: '每千次搜索调用价格' }),
  webSearchPreviewPrice: unitPrice.meta({ description: '每千次搜索预览调用价格' }),
});

const modelPriceRuleSchema = priceBreakdownSchema
  .extend({
    id: z.uuid(),
    label: z.string(),
    kind: z.enum(priceRuleKind.enumValues),
    contextMin: z.string().nullable().meta({ description: '上下文下限（含），十进制整数字符串' }),
    contextMax: z.string().nullable().meta({ description: '上下文上限（不含），十进制整数字符串' }),
    weekdaysMask: z.number().int().nullable().meta({ description: '星期位掩码，bit 0 为周一、bit 6 为周日' }),
    startMinute: z.number().int().nullable().meta({ description: '生效开始分钟（0–1440，含）' }),
    endMinute: z.number().int().nullable().meta({ description: '生效结束分钟（0–1440，不含）' }),
    maximum: priceBreakdownSchema.meta({ description: '透传计费模式下按最高倍率计算的上限价格' }),
  })
  .meta({ id: 'ModelPriceRule' });

const meModelSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    outputKind: z.enum(modelOutputKind.enumValues),
    inputTokenLimit: z.number().int().nullable(),
    outputTokenLimit: z.number().int().nullable(),
    endpoints: z.array(z.enum(endpoints)).meta({ description: '当前渠道对该模型支持的端点' }),
    pricingMode: z.enum(pricingModes).meta({
      description: '`unified`：按入口渠道统一倍率计费；`passthrough`：按实际执行的子渠道倍率计费',
    }),
    multiplier: moneySchema.meta({ description: '生效倍率（透传模式为最低倍率）' }),
    maxMultiplier: moneySchema.meta({ description: '最高倍率（统一模式下与 multiplier 相同）' }),
    rules: z.array(modelPriceRuleSchema).meta({ description: '已按倍率换算后的计费规则' }),
  })
  .meta({ id: 'MeModel' });

const meSchema = z
  .object({
    user: z.object({
      id: z.uuid(),
      username: z.string(),
      role: z.enum(['admin', 'user']),
    }),
    key: z.object({
      id: z.uuid(),
      name: z.string(),
      createdAt: z.iso.datetime(),
      expiresAt: z.iso.datetime().nullable().meta({ description: '过期时间；null 表示长期有效' }),
      channel: z
        .object({
          id: z.uuid(),
          name: z.string(),
          description: z.string().nullable().meta({ description: '渠道描述；null 表示未填写' }),
        })
        .nullable()
        .meta({ description: '绑定的渠道；未绑定或渠道已删除时为 null' }),
    }),
  })
  .meta({ id: 'Me' });

const meModelsSchema = z
  .object({
    currency: z.string().meta({ description: '显示用的货币单位', example: 'USD' }),
    channel: z
      .object({
        id: z.uuid(),
        name: z.string(),
        description: z.string().nullable().meta({ description: '渠道描述；null 表示未填写' }),
        pricingMode: z.enum(pricingModes),
        multiplier: moneySchema.meta({ description: '渠道基础倍率' }),
      })
      .nullable()
      .meta({ description: '当前 API Key 绑定的可用渠道；未绑定或渠道不可用时为 null' }),
    models: z.array(meModelSchema).meta({ description: '当前 API Key 可调用且已配置价格的模型，按名称升序' }),
  })
  .meta({ id: 'MeModels' });

const keyUnauthorized = errorResponse('缺少 API Key，或 Key 无效、已过期');

export function keyApi(keys: KeyService, pricing: PricingService, auth: ApiAuth) {
  return createApi()
    .openapi(
      createRoute({
        method: 'get',
        path: '/me',
        tags: ['Me'],
        summary: '当前用户和 API Key',
        security: auth.apiKey.security,
        middleware: [auth.apiKey.middleware] as const,
        responses: {
          200: jsonResponse(meSchema, '当前 API Key 所属的用户及 Key 信息'),
          401: keyUnauthorized,
        },
      }),
      async (c) => c.json(await keys.describe(c.get('identity')), 200),
    )
    .openapi(
      createRoute({
        method: 'get',
        path: '/me/models',
        tags: ['Me'],
        summary: '当前 API Key 可用模型与价格',
        description: '返回当前 API Key 绑定渠道下可调用且已配置价格的模型、支持端点及换算后的计费规则。',
        security: auth.apiKey.security,
        middleware: [auth.apiKey.middleware] as const,
        responses: {
          200: jsonResponse(meModelsSchema, '可用模型与价格'),
          401: keyUnauthorized,
        },
      }),
      async (c) => {
        const { channel, offerings } = await keys.keyOfferings(c.get('identity'));
        if (!channel || !offerings.length) return c.json({ currency: pricing.currency, channel, models: [] }, 200);
        const plaza = await pricing.plaza(offerings);
        return c.json(
          {
            currency: plaza.currency,
            channel,
            models: plaza.models.map((model) => {
              const entry = model.channels[0];
              return {
                id: model.id,
                name: model.name,
                outputKind: model.outputKind,
                inputTokenLimit: model.inputTokenLimit,
                outputTokenLimit: model.outputTokenLimit,
                endpoints: entry.endpoints,
                pricingMode: entry.pricingMode,
                multiplier: entry.multiplier,
                maxMultiplier: entry.maxMultiplier,
                rules: entry.rules.map((rule) => ({
                  id: rule.id,
                  label: rule.label,
                  kind: rule.kind,
                  contextMin: rule.contextMin,
                  contextMax: rule.contextMax,
                  weekdaysMask: rule.weekdaysMask,
                  startMinute: rule.startMinute,
                  endMinute: rule.endMinute,
                  inputPrice: rule.inputPrice,
                  outputPrice: rule.outputPrice,
                  cacheReadPrice: rule.cacheReadPrice,
                  cacheWritePrice: rule.cacheWritePrice,
                  imagePrice: rule.imagePrice,
                  webSearchPrice: rule.webSearchPrice,
                  webSearchPreviewPrice: rule.webSearchPreviewPrice,
                  maximum: {
                    inputPrice: rule.maximum.inputPrice,
                    outputPrice: rule.maximum.outputPrice,
                    cacheReadPrice: rule.maximum.cacheReadPrice,
                    cacheWritePrice: rule.maximum.cacheWritePrice,
                    imagePrice: rule.maximum.imagePrice,
                    webSearchPrice: rule.maximum.webSearchPrice,
                    webSearchPreviewPrice: rule.maximum.webSearchPreviewPrice,
                  },
                })),
              };
            }),
          },
          200,
        );
      },
    );
}

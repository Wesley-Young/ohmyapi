import { z } from 'zod';

import { pageInput, searchInput } from '../../core/pagination.ts';
import {
  channelEndpointFor,
  channelTypes,
  endpoints,
  modelOutputKind,
  pricingModes,
  responsesRequestCompressions,
  responsesWebsocketModes,
} from '../database/schema/index.ts';
import { proxyUrlInput } from '../outbound/schemas.ts';
import { multiplierInput, ruleInput } from '../pricing/schemas.ts';
import { subscriptionInput } from '../subscription/schemas.ts';
import { userIdInput } from '../users/schemas.ts';

const name = z.string().trim().min(1).max(128);
const channelDescription = z
  .string()
  .trim()
  .max(500, '渠道描述最多 500 个字符')
  .refine((value) => !/[\r\n]/.test(value), '渠道描述不能包含换行')
  .transform((value) => (value.length ? value : null));
export const modelName = name.regex(/^[A-Za-z0-9][A-Za-z0-9_./:-]*$/, '模型名称格式无效');
const reasoningEffort = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9_-]{0,15}$/, '推理强度需为 1–16 个字符，仅支持小写字母、数字和 _ -');
const reasoningEffortRule = z
  .object({ from: reasoningEffort, to: reasoningEffort })
  .refine((rule) => rule.from !== rule.to, '映射前后的推理强度不能相同');
const aggregateAttachmentInput = z.object({
  channelId: z.uuid(),
  priority: z.number().int().min(0).max(1000).default(0),
  weight: z.number().int().min(1).max(1000).default(1),
});
export const channelInput = z.object({
  id: z.uuid().optional(),
  name,
  /** 面向用户的渠道说明；空字符串或 null 表示清空，未提交时沿用已有配置。 */
  description: channelDescription.nullable().optional(),
  type: z.enum(channelTypes).default('api'),
  pricingMode: z.enum(pricingModes).optional(),
  responsesWebsocketMode: z.enum(responsesWebsocketModes).optional(),
  responsesRequestCompression: z.enum(responsesRequestCompressions).optional(),
  baseUrl: z
    .url()
    .refine((value) => {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
    }, 'Base URL 需为无凭据、查询参数和片段的 HTTP(S) 地址')
    .optional(),
  proxyUrl: proxyUrlInput,
  subscription: subscriptionInput.optional(),
  credential: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[\x21-\x7e]+$/, '凭据不能包含空格或控制字符')
    .optional(),
  enabled: z.boolean(),
  isPublic: z.boolean().default(true),
  timeoutMs: z.number().int().min(100).max(600_000),
  /** API 渠道的并发上限；null 表示不限，未提交时沿用已有配置。 */
  maxConcurrent: z.number().int().min(1).max(1000).nullable().optional(),
  multiplier: multiplierInput.optional(),
  /** 内容审计的 session 抽样比例（百万分之一）、每用户每天的保底数和是否包含输出；未提交时沿用已有配置。 */
  moderation: z
    .object({
      samplePpm: z.number().int().min(0, '抽样比例需为 0–100%').max(1_000_000, '抽样比例需为 0–100%'),
      dailyFloor: z.number().int().min(0, '保底数量需为 0–100').max(100, '保底数量需为 0–100'),
      includeOutput: z.boolean(),
    })
    .optional(),
  availableModels: z
    .array(
      z.object({
        name: modelName,
        multiplier: multiplierInput.nullable(),
        /** 发往上游的模型名，null 或与模型名称相同表示不改写；未提交时沿用已有配置。 */
        upstreamModel: modelName.nullable().optional(),
        /** 转发前改写推理强度的规则，空数组表示不改写；未提交时沿用已有配置。 */
        reasoningEffortRules: z
          .array(reasoningEffortRule)
          .max(16, '每个模型最多配置 16 条推理强度映射')
          .refine((rules) => new Set(rules.map((rule) => rule.from)).size === rules.length, '映射前的推理强度不能重复')
          .optional(),
      }),
    )
    .max(1000, '每个渠道最多添加 1000 个模型')
    .refine((items) => new Set(items.map((item) => item.name)).size === items.length, '模型不能重复')
    .optional(),
  members: z
    .array(
      z.object({
        channelId: z.uuid(),
        priority: z.number().int().min(0).max(1000).default(0),
        weight: z.number().int().min(1).max(1000).default(1),
      }),
    )
    .max(100)
    .refine((items) => new Set(items.map((item) => item.channelId)).size === items.length, '子渠道不能重复')
    .default([]),
  endpoints: z
    .array(z.enum(endpoints))
    .max(endpoints.length)
    .refine((v) => new Set(v).size === v.length)
    .transform((paths) => [...new Set(paths.map(channelEndpointFor))])
    .default([]),
  /** 新建普通渠道时同时作为子渠道加入指定聚合渠道（单项兼容字段）。 */
  attachToAggregate: aggregateAttachmentInput.optional(),
  /** 新建普通渠道时同时作为子渠道加入多个聚合渠道。 */
  attachToAggregates: z
    .array(aggregateAttachmentInput)
    .max(50, '单次最多同时加入 50 个聚合渠道')
    .refine((items) => new Set(items.map((item) => item.channelId)).size === items.length, '目标聚合渠道不能重复')
    .optional(),
  /** 新建普通渠道时同时创建一个仅包含该渠道的 1:1 聚合渠道对外暴露。 */
  createAggregate: z
    .object({
      name,
      description: channelDescription.nullable().optional(),
      isPublic: z.boolean().default(true),
      pricingMode: z.enum(pricingModes).default('passthrough'),
      multiplier: multiplierInput.optional(),
    })
    .optional(),
});
export const fetchChannelModelsInput = channelInput
  .pick({ id: true, baseUrl: true, credential: true, proxyUrl: true })
  .required({ baseUrl: true });
export const modelInput = z.object({
  id: z.uuid().optional(),
  name: modelName,
  outputKind: z.enum(modelOutputKind.enumValues).optional(),
  enabled: z.boolean(),
  inputTokenLimit: z.number().int().min(1).default(1_000_000),
  outputTokenLimit: z.number().int().min(1).default(128_000),
});
export const importModelsInput = z.object({
  models: z
    .array(
      z.object({
        model: modelInput.omit({ id: true }),
        providerId: z.string().min(1).max(128),
        preset: z.enum(['none', 'gpt', 'deepseek']),
        rules: z.array(ruleInput).max(3),
      }),
    )
    .min(1, '至少选择一个模型')
    .max(100, '每次最多导入 100 个模型')
    .refine((rows) => new Set(rows.map((row) => row.model.name)).size === rows.length, '不能导入同名模型的多个来源'),
});

export const syncSubscriptionFields = [
  'models',
  'endpoints',
  'runtime',
  'multiplier',
  'moderation',
  'visibility',
  'proxy',
] as const;
export type SyncSubscriptionField = (typeof syncSubscriptionFields)[number];

export const syncSubscriptionChannelsInput = z
  .object({
    sourceChannelId: z.uuid(),
    targetChannelIds: z
      .array(z.uuid())
      .min(1, '请选择至少一个目标渠道')
      .max(100, '每次最多同步 100 个渠道')
      .refine((ids) => new Set(ids).size === ids.length, '目标渠道不能重复'),
    fields: z
      .array(z.enum(syncSubscriptionFields))
      .min(1, '请选择至少一项要同步的配置')
      .refine((items) => new Set(items).size === items.length, '同步项不能重复'),
  })
  .refine((data) => !data.targetChannelIds.includes(data.sourceChannelId), '目标渠道不能包含模板渠道本身');

export const channelIdInput = z.object({ channelId: z.uuid() });
export const setChannelEnabledInput = channelIdInput.extend({ enabled: z.boolean() });
export const modelIdInput = z.object({ modelId: z.uuid() });
export const channelGrantsInput = z.object({ channelId: z.uuid(), page: pageInput, search: searchInput });
export const setChannelGrantsInput = z.object({
  channelId: z.uuid(),
  grants: z
    .array(z.object({ userId: z.uuid(), granted: z.boolean() }))
    .min(1, '请选择要修改授权的用户')
    .max(1000, '每次最多修改 1000 个用户的授权')
    .refine((grants) => new Set(grants.map((grant) => grant.userId)).size === grants.length, '用户不能重复'),
});
export const setGrantsInput = userIdInput.extend({ channelIds: z.array(z.uuid()).max(100) });
export const setBlocksInput = setGrantsInput;

export type ChannelInput = z.infer<typeof channelInput>;
export type SyncSubscriptionChannelsInput = z.infer<typeof syncSubscriptionChannelsInput>;
export type FetchChannelModelsInput = z.infer<typeof fetchChannelModelsInput>;
export type ModelInput = z.infer<typeof modelInput>;
export type ImportModelsInput = z.infer<typeof importModelsInput>;

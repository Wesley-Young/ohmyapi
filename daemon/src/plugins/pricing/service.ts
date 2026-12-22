import { serviceToken } from '@fraqjs/kernel';
import { GatewayError } from '@ohmyapi/protocols';
import { and, type Column, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';

import { AppError } from '../../core/errors.ts';
import { formatMoney, parseMoney } from '../../core/money.ts';
import { recordAudit } from '../auth/audit.ts';
import type { AuthService, Principal } from '../auth/service.ts';
import type { Database, Transaction } from '../database/client.ts';
import { compareUserChannels } from '../database/query.ts';
import {
  channelModelPrices,
  channels,
  models,
  type PricingMode,
  priceRuleKind,
  priceRules,
  pricingModes,
} from '../database/schema/index.ts';
import type { KeyService } from '../keys/service.ts';
import {
  type ExpandedRule,
  expandRules,
  fastTokenMultiplier,
  type Quantities,
  quote,
  type Rule,
  validateRules,
} from './rules.ts';
import type { PreviewInput, PriceScope, SavePriceInput } from './schemas.ts';
import { applySearchDefaults, defaultSearchPrices } from './search-defaults.ts';

const serializeRule = (r: Rule) => ({
  id: r.id,
  label: r.label,
  kind: r.kind,
  contextMin: r.contextMin?.toString() ?? null,
  contextMax: r.contextMax?.toString() ?? null,
  weekdaysMask: r.weekdaysMask,
  startMinute: r.startMinute,
  endMinute: r.endMinute,
  inputPrice: r.inputPriceMicros === null ? null : formatMoney(r.inputPriceMicros),
  outputPrice: r.outputPriceMicros === null ? null : formatMoney(r.outputPriceMicros),
  cacheReadPrice: r.cacheReadPriceMicros === null ? null : formatMoney(r.cacheReadPriceMicros),
  cacheWritePrice: r.cacheWritePriceMicros === null ? null : formatMoney(r.cacheWritePriceMicros),
  imagePrice: r.imagePriceMicros === null ? null : formatMoney(r.imagePriceMicros),
  webSearchPrice: r.webSearchPriceMicros === null ? null : formatMoney(r.webSearchPriceMicros),
  webSearchPreviewPrice: r.webSearchPreviewPriceMicros === null ? null : formatMoney(r.webSearchPreviewPriceMicros),
});
const routingSnapshot = z.object({
  entryChannelId: z.uuid(),
  executionChannelId: z.uuid(),
  pricingChannelId: z.uuid(),
});
const snapshotMoney = z.string().regex(/^-?(0|[1-9]\d*)(\.\d{1,6})?$/);
const snapshotCount = z.string().regex(/^(0|[1-9]\d*)$/);
/**
 * 请求保存的规则快照，与规则编辑的输入校验分开：调整编辑限制后，已有请求仍按受理时的规则结算。
 * 快照来自已保存的规则，已满足互斥和区间约束。
 */
const snapshotRule = z.object({
  outputKind: z.enum(['text', 'image']).optional(),
  id: z.uuid(),
  label: z.string(),
  kind: z.enum(priceRuleKind.enumValues),
  contextMin: snapshotCount.nullable(),
  contextMax: snapshotCount.nullable(),
  weekdaysMask: z.number().int().nullable(),
  startMinute: z.number().int().nullable(),
  endMinute: z.number().int().nullable(),
  inputPrice: snapshotMoney.nullable(),
  outputPrice: snapshotMoney.nullable(),
  cacheReadPrice: snapshotMoney.nullable(),
  cacheWritePrice: snapshotMoney.nullable(),
  imagePrice: snapshotMoney.nullable().default(null),
  webSearchPrice: snapshotMoney.nullable().default(null),
  webSearchPreviewPrice: snapshotMoney.nullable().default(null),
});
const nullableMoney = (value: string | null) => (value === null ? null : parseMoney(value));
const snapshotInput = z.object({
  modelId: z.uuid(),
  rules: z.array(snapshotRule).min(1),
  multiplier: snapshotMoney,
  fastMultiplier: z.number().int().positive().optional(),
  fastRequested: z.boolean().optional(),
  multiplierSource: z.enum(['model', 'channel']),
  pricingMode: z.enum(pricingModes).default('unified'),
  routing: routingSnapshot.optional(),
  receivedAt: z.iso.datetime({ offset: true }),
});
export type LockedPrice = {
  modelId: string;
  rules: Rule[];
  multiplierMicros: bigint;
  fastMultiplier?: number;
  fastRequested?: boolean;
  multiplierSource: 'model' | 'channel';
  pricingMode: PricingMode;
  routing?: z.infer<typeof routingSnapshot>;
  receivedAt: Date;
};

// 用户账单展示实际倍率和计费模式，成员标识仅供管理员核对。
export function publicPricingSnapshot(value: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!value) return null;
  const { routing: _routing, ...visible } = value;
  if (visible.pricing && typeof visible.pricing === 'object' && !Array.isArray(visible.pricing))
    visible.pricing = publicPricingSnapshot(visible.pricing as Record<string, unknown>);
  return visible;
}

export class PricingService {
  static readonly token = serviceToken<PricingService>('ohmyapi/pricing');
  private readonly db: Database;
  private readonly auth: AuthService;
  readonly currency: string;
  constructor({ db, auth, currency }: { db: Database; auth: AuthService; currency: string }) {
    this.db = db;
    this.auth = auth;
    this.currency = currency;
  }

  async plaza(offerings: Awaited<ReturnType<KeyService['offerings']>>) {
    const modelIds = [...new Set(offerings.map((row) => row.modelId))];
    const rules = modelIds.length
      ? await this.db
          .select()
          .from(priceRules)
          .where(inArray(priceRules.modelId, modelIds))
          .orderBy(priceRules.createdAt, priceRules.id)
      : [];
    const scaledPrice = (price: bigint | null, multiplier: bigint) => {
      if (price === null) return null;
      const product = price * multiplier;
      const fraction = (product % 1_000_000_000_000n).toString().padStart(12, '0').replace(/0+$/, '');
      return `${product / 1_000_000_000_000n}${fraction ? `.${fraction}` : ''}`;
    };
    return {
      currency: this.currency,
      models: modelIds
        .filter((id) => rules.some((rule) => rule.modelId === id && rule.kind === 'default'))
        .map((id) => {
          const rows = offerings.filter((row) => row.modelId === id);
          const model = rows[0];
          const channelPrices = [...new Map(rows.map((row) => [row.channelId, row])).values()]
            .sort((a, b) =>
              a.multiplierMicros < b.multiplierMicros
                ? -1
                : a.multiplierMicros > b.multiplierMicros
                  ? 1
                  : a.maxMultiplierMicros < b.maxMultiplierMicros
                    ? -1
                    : a.maxMultiplierMicros > b.maxMultiplierMicros
                      ? 1
                      : compareUserChannels(
                          { id: a.channelId, name: a.channelName, isPublic: a.channelIsPublic },
                          { id: b.channelId, name: b.channelName, isPublic: b.channelIsPublic },
                        ),
            )
            .map((row) => ({
              id: row.channelId,
              name: row.channelName,
              description: row.channelDescription,
              isPublic: row.channelIsPublic,
              channelMultiplier: formatMoney(row.channelMultiplierMicros),
              multiplier: formatMoney(row.multiplierMicros),
              maxMultiplier: formatMoney(row.maxMultiplierMicros),
              pricingMode: row.pricingMode,
              endpoints: rows.filter((r) => r.channelId === row.channelId).map((r) => r.endpoint),
              rules: rules
                .filter((rule) => rule.modelId === id)
                .map((rule) => {
                  const effective = applySearchDefaults(rule, model.modelName);
                  return {
                    ...serializeRule(effective),
                    maximum: {
                      imagePrice: scaledPrice(rule.imagePriceMicros, row.maxMultiplierMicros),
                      inputPrice: scaledPrice(rule.inputPriceMicros, row.maxMultiplierMicros),
                      outputPrice: scaledPrice(rule.outputPriceMicros, row.maxMultiplierMicros),
                      cacheReadPrice: scaledPrice(rule.cacheReadPriceMicros, row.maxMultiplierMicros),
                      cacheWritePrice: scaledPrice(rule.cacheWritePriceMicros, row.maxMultiplierMicros),
                      webSearchPrice: scaledPrice(effective.webSearchPriceMicros, row.maxMultiplierMicros),
                      webSearchPreviewPrice: scaledPrice(
                        effective.webSearchPreviewPriceMicros,
                        row.maxMultiplierMicros,
                      ),
                    },
                    imagePrice: scaledPrice(rule.imagePriceMicros, row.multiplierMicros),
                    inputPrice: scaledPrice(rule.inputPriceMicros, row.multiplierMicros),
                    outputPrice: scaledPrice(rule.outputPriceMicros, row.multiplierMicros),
                    cacheReadPrice: scaledPrice(rule.cacheReadPriceMicros, row.multiplierMicros),
                    cacheWritePrice: scaledPrice(rule.cacheWritePriceMicros, row.multiplierMicros),
                    webSearchPrice: scaledPrice(effective.webSearchPriceMicros, row.multiplierMicros),
                    webSearchPreviewPrice: scaledPrice(effective.webSearchPreviewPriceMicros, row.multiplierMicros),
                  };
                }),
            }));
          return {
            id,
            outputKind: model.outputKind,
            name: model.modelName,
            inputTokenLimit: model.inputTokenLimit,
            outputTokenLimit: model.outputTokenLimit,
            lowestPriceVariable: channelPrices[0].pricingMode === 'passthrough',
            lowestPrice: channelPrices[0].rules.find((rule) => rule.kind === 'default') ?? null,
            channels: channelPrices,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async list(scope: PriceScope) {
    const [model] = await this.db
      .select({ id: models.id, name: models.name, outputKind: models.outputKind })
      .from(models)
      .where(and(eq(models.id, scope.modelId), isNull(models.deletedAt)));
    if (!model) throw new AppError('not_found', '模型不存在或已删除');
    const rules = await this.db
      .select()
      .from(priceRules)
      .where(eq(priceRules.modelId, scope.modelId))
      .orderBy(priceRules.createdAt, priceRules.id);
    const displayOrder = ['default', 'context', 'time', 'combined'];
    rules.sort(
      (a, b) =>
        displayOrder.indexOf(a.kind) - displayOrder.indexOf(b.kind) ||
        a.label.localeCompare(b.label, 'zh-CN') ||
        (a.weekdaysMask ?? 0) - (b.weekdaysMask ?? 0) ||
        (a.startMinute ?? 0) - (b.startMinute ?? 0),
    );
    return {
      currency: this.currency,
      outputKind: model.outputKind,
      searchDefaults: defaultSearchPrices(model.outputKind === 'text' ? model.name : ''),
      rules: rules.map(serializeRule),
    };
  }

  async save(principal: Principal, input: SavePriceInput) {
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [model] = await tx
        .select({ id: models.id, outputKind: models.outputKind })
        .from(models)
        .where(and(eq(models.id, input.modelId), isNull(models.deletedAt)))
        .for('update');
      if (!model) throw new AppError('not_found', '模型不存在');
      const expanded = expandRules(input.rules, model.outputKind);
      if (expanded.length > 200) throw new AppError('bad_request', '拆分跨午夜时段后最多 200 条规则');
      if (expanded.length) {
        try {
          validateRules(expanded);
        } catch (error) {
          throw new AppError('bad_request', (error as Error).message);
        }
      }
      await this.replaceRules(tx, input.modelId, expanded);
      await recordAudit(tx, {
        actorId: actor.id,
        action: 'price.save',
        targetType: 'model',
        targetId: input.modelId,
        metadata: { rules: input.rules },
      });
      return { success: true };
    });
  }

  /** 检查模型是否已配置任何价格规则。 */
  async hasRules(tx: Transaction, modelId: string): Promise<boolean> {
    const [rule] = await tx
      .select({ id: priceRules.id })
      .from(priceRules)
      .where(eq(priceRules.modelId, modelId))
      .limit(1);
    return Boolean(rule);
  }

  /** 返回用于 SQL 条件的“模型尚无任何价格规则”谓词。 */
  noRulesCondition(modelId: Column): SQL {
    return sql`not exists (select 1 from ${priceRules} where ${priceRules.modelId} = ${modelId})`;
  }

  /** 返回已配置默认价格规则的模型标识集合；传入 modelIds 时只检查这些模型。 */
  async pricedModelIds(options?: { tx?: Transaction; modelIds?: string[] }): Promise<Set<string>> {
    if (options?.modelIds && !options.modelIds.length) return new Set();
    const db = options?.tx ?? this.db;
    const rows = await db
      .select({ modelId: priceRules.modelId })
      .from(priceRules)
      .where(
        options?.modelIds
          ? and(inArray(priceRules.modelId, options.modelIds), eq(priceRules.kind, 'default'))
          : eq(priceRules.kind, 'default'),
      );
    return new Set(rows.map((row) => row.modelId));
  }

  /** 在事务内原子替换模型的完整价格规则集；调用方需已持有模型锁并完成规则校验。 */
  async replaceRules(tx: Transaction, modelId: string, rules: ExpandedRule[]) {
    // Replace the complete set atomically; requests read either the old or the new set.
    await tx.delete(priceRules).where(eq(priceRules.modelId, modelId));
    if (rules.length) await tx.insert(priceRules).values(rules.map((rule) => ({ ...rule, modelId })));
  }

  /** 网关请求的价格：倍率和价格规则互不依赖，并行读取。 */
  async lockRoute(
    modelId: string,
    at: Date,
    entryChannelId: string,
    executionChannelId: string,
  ): Promise<LockedPrice | null> {
    const [[selected], rules] = await Promise.all([
      this.db
        .select({
          price: {
            pricingChannelId: channelModelPrices.pricingChannelId,
            multiplierMicros: channelModelPrices.multiplierMicros,
            multiplierSource: channelModelPrices.multiplierSource,
          },
          mode: channels.pricingMode,
        })
        .from(channelModelPrices)
        .innerJoin(channels, eq(channels.id, channelModelPrices.channelId))
        .where(
          and(
            eq(channelModelPrices.channelId, entryChannelId),
            eq(channelModelPrices.modelId, modelId),
            or(
              and(eq(channels.pricingMode, 'unified'), eq(channelModelPrices.pricingChannelId, entryChannelId)),
              and(eq(channels.pricingMode, 'passthrough'), eq(channelModelPrices.pricingChannelId, executionChannelId)),
            ),
          ),
        ),
      this.rules(modelId),
    ]);
    if (!selected) throw new GatewayError(503, 'channel_unavailable', 'The selected channel price is unavailable');
    if (!rules.length) return null;
    return {
      modelId,
      rules,
      multiplierMicros: selected.price.multiplierMicros,
      multiplierSource: selected.price.multiplierSource,
      receivedAt: at,
      pricingMode: selected.mode,
      routing: { entryChannelId, executionChannelId, pricingChannelId: selected.price.pricingChannelId },
    };
  }

  async lock(
    modelId: string,
    at: Date,
    multiplierMicros: bigint,
    multiplierSource: 'model' | 'channel',
  ): Promise<LockedPrice | null> {
    const rules = await this.rules(modelId);
    if (!rules.length) return null;
    return { modelId, rules, multiplierMicros, multiplierSource, receivedAt: at, pricingMode: 'unified' };
  }

  /** 模型当前的价格规则，已应用搜索默认价；锁定实际采用的默认值，后续改价和模型改名均沿用请求快照。 */
  private async rules(modelId: string) {
    const rows = await this.db
      .select({ rule: priceRules, modelName: models.name })
      .from(priceRules)
      .innerJoin(models, eq(models.id, priceRules.modelId))
      .where(and(eq(priceRules.modelId, modelId), isNull(models.deletedAt)));
    const rules = rows.map((row) => applySearchDefaults(row.rule, row.modelName));
    if (rules.length) validateRules(rules);
    return rules;
  }

  snapshot(locked: LockedPrice) {
    return {
      modelId: locked.modelId,
      rules: locked.rules.map((rule) => ({ ...serializeRule(rule), outputKind: rule.outputKind })),
      multiplier: formatMoney(locked.multiplierMicros),
      fastMultiplier: locked.fastMultiplier,
      fastRequested: locked.fastRequested,
      multiplierSource: locked.multiplierSource,
      pricingMode: locked.pricingMode,
      routing: locked.routing,
      receivedAt: locked.receivedAt.toISOString(),
    };
  }

  restore(snapshot: unknown, receivedAt: Date): LockedPrice {
    const saved = snapshotInput.parse(snapshot);
    if (new Date(saved.receivedAt).getTime() !== receivedAt.getTime()) throw new Error('Price snapshot time mismatch');
    const rules: Rule[] = saved.rules.map((r) => ({
      outputKind: r.outputKind,
      id: r.id,
      label: r.label,
      kind: r.kind,
      contextMin: r.contextMin === null ? null : BigInt(r.contextMin),
      contextMax: r.contextMax === null ? null : BigInt(r.contextMax),
      weekdaysMask: r.weekdaysMask,
      startMinute: r.startMinute,
      endMinute: r.endMinute,
      inputPriceMicros: nullableMoney(r.inputPrice),
      outputPriceMicros: nullableMoney(r.outputPrice),
      cacheReadPriceMicros: nullableMoney(r.cacheReadPrice),
      cacheWritePriceMicros: nullableMoney(r.cacheWritePrice),
      imagePriceMicros: nullableMoney(r.imagePrice),
      webSearchPriceMicros: nullableMoney(r.webSearchPrice),
      webSearchPreviewPriceMicros: nullableMoney(r.webSearchPreviewPrice),
    }));
    return {
      modelId: saved.modelId,
      rules,
      receivedAt,
      multiplierMicros: parseMoney(saved.multiplier),
      fastMultiplier: saved.fastMultiplier,
      fastRequested: saved.fastRequested,
      multiplierSource: saved.multiplierSource,
      pricingMode: saved.pricingMode,
      routing: saved.routing,
    };
  }

  calculate(locked: LockedPrice, usage: Quantities, upstreamServiceTier?: string | null) {
    const fastMultiplier = fastTokenMultiplier(upstreamServiceTier, locked.fastMultiplier, locked.fastRequested);
    return {
      currency: this.currency,
      ...quote(locked.rules, locked.receivedAt, usage, locked.multiplierMicros, fastMultiplier),
      fastMultiplier,
      fastRequested: locked.fastRequested,
      multiplierSource: locked.multiplierSource,
      pricingMode: locked.pricingMode,
      routing: locked.routing,
      receivedAt: locked.receivedAt.toISOString(),
      billed: false,
    };
  }

  async preview(input: PreviewInput) {
    const at = new Date(input.at);
    let minimum = {
      multiplierMicros: parseMoney(input.multiplier ?? '1'),
      multiplierSource: 'channel' as 'channel' | 'model',
    };
    let maximum = minimum;
    let pricingMode: LockedPrice['pricingMode'] = 'unified';
    if (input.channelId) {
      const options = await this.db
        .select({
          price: {
            pricingChannelId: channelModelPrices.pricingChannelId,
            multiplierMicros: channelModelPrices.multiplierMicros,
            multiplierSource: channelModelPrices.multiplierSource,
          },
          mode: channels.pricingMode,
        })
        .from(channelModelPrices)
        .innerJoin(channels, eq(channels.id, channelModelPrices.channelId))
        .where(and(eq(channelModelPrices.channelId, input.channelId), eq(channelModelPrices.modelId, input.modelId)))
        .orderBy(channelModelPrices.multiplierMicros, channelModelPrices.pricingChannelId);
      if (!options.length) throw new AppError('bad_request', '渠道未提供此模型');
      minimum = options[0].price;
      maximum = options[options.length - 1].price;
      pricingMode = options[0].mode;
    }
    const locked = await this.lock(input.modelId, at, minimum.multiplierMicros, minimum.multiplierSource);
    if (!locked) throw new AppError('precondition_failed', '模型尚未配置价格');
    locked.pricingMode = pricingMode;
    const imageUsage = 'generatedImages' in input;
    if ((locked.rules[0].outputKind === 'image') !== imageUsage)
      throw new AppError('bad_request', '试算用量与模型类型不匹配');
    const usage = imageUsage
      ? { generatedImages: BigInt(input.generatedImages) }
      : {
          inputTokens: BigInt(input.inputTokens),
          outputTokens: BigInt(input.outputTokens),
          cacheReadTokens: BigInt(input.cacheReadTokens),
          cacheWriteTokens: BigInt(input.cacheWriteTokens),
          webSearchCalls: BigInt(input.webSearchCalls),
          webSearchPreviewCalls: BigInt(input.webSearchPreviewCalls),
          contextTokens: BigInt(input.inputTokens) + BigInt(input.cacheReadTokens) + BigInt(input.cacheWriteTokens),
        };
    if (usage.contextTokens !== undefined && usage.contextTokens > 9_223_372_036_854_775_807n)
      throw new AppError('bad_request', '上下文总量超出范围');
    try {
      return {
        ...this.calculate(locked, usage),
        maximum: this.calculate(
          { ...locked, multiplierMicros: maximum.multiplierMicros, multiplierSource: maximum.multiplierSource },
          usage,
        ),
      };
    } catch (error) {
      throw new AppError('bad_request', (error as Error).message);
    }
  }
}

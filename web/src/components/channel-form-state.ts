import type { RouterInputs, RouterOutputs } from '@ohmyapi/daemon/trpc';

import type {
  ChannelDefaultAggregate,
  ChannelType,
  ResponsesRequestCompression,
  ResponsesWebsocketMode,
} from '../lib/channels';
import type { Endpoint } from '../lib/endpoints';
import { ppmToPercent } from '../lib/moderation';
import type { SubscriptionCapabilities, SubscriptionProvider } from '../lib/subscription';
import { type ChannelModel, channelModel, channelModelsInput } from './channel-models';
import type { AggregateAttachmentDraft, ChannelPublishMode, CreateAggregateDraft } from './channel-publish';
import type { SubscriptionAccessMode } from './subscription-access';
import type { FetchedModels } from './upstream-import';

export type CatalogData = RouterOutputs['admin']['catalog']['list'];
export type CatalogChannelItem = CatalogData['channels'][number];
export type ChannelTemplateChoice = { channel: CatalogChannelItem; priority: number; weight: number };

export type ChannelFormProps = {
  initial?: CatalogChannelItem;
  /** 复用已有普通渠道（API 或订阅）的配置新建渠道。 */
  template?: CatalogChannelItem;
  /** 从聚合渠道快捷添加子渠道时指定来源聚合渠道。 */
  sourceAggregateId?: string;
  /** 复制或快捷添加时默认挂载的目标聚合渠道列表。 */
  defaultAggregates?: ChannelDefaultAggregate[];
  data: CatalogData;
  close: () => void;
  onSaved: (result: RouterOutputs['admin']['catalog']['saveChannel']) => void;
};

export type ChannelFormDraft = {
  name: string;
  description: string;
  type: ChannelType;
  pricingMode: CatalogChannelItem['pricingMode'];
  responsesWebsocketMode: ResponsesWebsocketMode;
  responsesRequestCompression: ResponsesRequestCompression;
  members: CatalogChannelItem['members'];
  maximum: string;
  channelMaximum: string;
  provider: SubscriptionProvider;
  mode: SubscriptionAccessMode;
  baseUrl: string;
  proxyUrl: string;
  timeout: string;
  enabled: boolean;
  isPublic: boolean;
  scopes: Endpoint[];
  multiplier: string;
  samplePercent: string;
  dailyFloor: string;
  includeOutput: boolean;
  available: ChannelModel[];
  publishMode: ChannelPublishMode;
  attachments: AggregateAttachmentDraft[];
  createAggregate: CreateAggregateDraft;
};

export function availableModelsFrom(
  channel: CatalogChannelItem | undefined,
  models: CatalogData['models'],
): ChannelModel[] {
  return (
    channel?.availableModels.flatMap((entry) => {
      const model = models.find((item) => item.id === entry.modelId);
      return model
        ? [
            {
              ...channelModel(model.name, entry.upstreamModel, entry.reasoningEffortRules),
              multiplier: entry.multiplier,
            },
          ]
        : [];
    }) ?? []
  );
}

/** 计算订阅平台对应的默认接入模式、端点与 Responses 传输选项。 */
export function subscriptionProviderDefaults(provider: SubscriptionProvider, data: CatalogData) {
  const caps = data.subscriptionCapabilities[provider];
  const scopes = data.subscriptionEndpoints[provider];
  const hasResponses = scopes.includes('/v1/responses');
  return {
    mode: (caps.authKind === 'api_key' ? 'import' : 'oauth') as SubscriptionAccessMode,
    scopes,
    responsesWebsocketMode: (caps.supportsResponsesWebSocket && hasResponses
      ? 'passthrough'
      : 'off') as ResponsesWebsocketMode,
    responsesRequestCompression: (caps.supportsResponsesCompression && hasResponses
      ? 'zstd'
      : 'off') as ResponsesRequestCompression,
  };
}

/** 构造新建/编辑/复用模板场景下的表单初始草稿。 */
export function createInitialChannelDraft({
  initial,
  template,
  source,
  initialAggregates,
  data,
}: {
  initial?: CatalogChannelItem;
  template?: CatalogChannelItem;
  source?: CatalogChannelItem;
  initialAggregates: readonly ChannelDefaultAggregate[];
  data: CatalogData;
}): ChannelFormDraft {
  const initialProvider: SubscriptionProvider = source?.subscription?.provider ?? 'openai';
  return {
    name: initial?.name ?? '',
    description: initial?.description ?? '',
    type: source?.type ?? 'api',
    pricingMode: initial?.pricingMode ?? 'passthrough',
    responsesWebsocketMode: source?.responsesWebsocketMode ?? 'off',
    responsesRequestCompression: source?.responsesRequestCompression ?? 'off',
    members: initial?.members ?? [],
    maximum: String(source?.subscription?.maxConcurrent ?? 5),
    channelMaximum: source?.maxConcurrent != null ? String(source.maxConcurrent) : '',
    provider: initialProvider,
    mode: data.subscriptionCapabilities[initialProvider].authKind === 'api_key' ? 'import' : 'oauth',
    baseUrl: source?.baseUrl ?? '',
    proxyUrl: source?.proxyUrl ?? '',
    timeout: String(source?.timeoutMs ?? 120000),
    enabled: initial?.enabled ?? true,
    isPublic: initial
      ? initial.isPublic
      : (source?.type ?? 'api') === 'aggregate'
        ? true
        : initialAggregates.length > 0
          ? false
          : (template?.isPublic ?? false),
    scopes: source?.endpoints ?? [],
    multiplier: source?.multiplier ?? '1',
    samplePercent: ppmToPercent(source?.moderation.samplePpm ?? 0),
    dailyFloor: String(source?.moderation.dailyFloor ?? 0),
    includeOutput: source?.moderation.includeOutput ?? false,
    available: availableModelsFrom(source, data.models),
    publishMode: !initial && initialAggregates.length > 0 ? 'attach' : 'none',
    attachments: initialAggregates.map((item) => ({
      channelId: item.id,
      priority: String(item.priority),
      weight: String(item.weight),
    })),
    createAggregate: {
      name: '',
      description: '',
      isPublic: true,
      pricingMode: 'passthrough',
      multiplier: '1',
    },
  };
}

/** 重置 API 渠道为默认配置。 */
export function resetApiDraft(draft: ChannelFormDraft): ChannelFormDraft {
  return {
    ...draft,
    baseUrl: '',
    channelMaximum: '',
    scopes: [],
    responsesWebsocketMode: 'off',
    responsesRequestCompression: 'off',
    timeout: '120000',
    proxyUrl: '',
    isPublic: false,
    multiplier: '1',
    samplePercent: '0',
    dailyFloor: '0',
    includeOutput: false,
    publishMode: 'none',
    attachments: [],
    available: [],
  };
}

/** 重置订阅渠道为指定平台的默认配置。 */
export function resetSubscriptionDraft(
  draft: ChannelFormDraft,
  nextProvider: SubscriptionProvider,
  data: CatalogData,
): ChannelFormDraft {
  const defaults = subscriptionProviderDefaults(nextProvider, data);
  return {
    ...draft,
    scopes: defaults.scopes,
    responsesWebsocketMode: defaults.responsesWebsocketMode,
    responsesRequestCompression: defaults.responsesRequestCompression,
    maximum: '5',
    timeout: '120000',
    proxyUrl: '',
    isPublic: false,
    multiplier: '1',
    samplePercent: '0',
    dailyFloor: '1',
    includeOutput: false,
    publishMode: 'none',
    attachments: [],
    available: [],
  };
}

/** 将模板渠道的配置覆盖到当前草稿。 */
export function applyChannelConfigToDraft(
  draft: ChannelFormDraft,
  next: CatalogChannelItem,
  models: CatalogData['models'],
): ChannelFormDraft {
  return {
    ...draft,
    baseUrl: next.baseUrl ?? '',
    channelMaximum: next.maxConcurrent != null ? String(next.maxConcurrent) : '',
    scopes: next.endpoints,
    responsesWebsocketMode: next.responsesWebsocketMode,
    responsesRequestCompression: next.responsesRequestCompression,
    maximum: String(next.subscription?.maxConcurrent ?? 5),
    timeout: String(next.timeoutMs),
    proxyUrl: next.proxyUrl ?? '',
    multiplier: next.multiplier,
    samplePercent: ppmToPercent(next.moderation.samplePpm),
    dailyFloor: String(next.moderation.dailyFloor),
    includeOutput: next.moderation.includeOutput,
    available: availableModelsFrom(next, models),
  };
}

/** 切换渠道类型时同步重置端点、默认审计与模板继承字段。 */
export function applyTypeChangeToDraft(
  draft: ChannelFormDraft,
  next: ChannelType,
  {
    data,
    hadPickedTemplate,
    isPublicTouched,
  }: { data: CatalogData; hadPickedTemplate: boolean; isPublicTouched: boolean },
): ChannelFormDraft {
  const subDefaults = subscriptionProviderDefaults(draft.provider, data);
  return {
    ...draft,
    publishMode: 'none',
    attachments: [],
    type: next,
    scopes: next === 'subscription' ? subDefaults.scopes : [],
    responsesWebsocketMode: next === 'subscription' ? subDefaults.responsesWebsocketMode : 'off',
    responsesRequestCompression: next === 'subscription' ? subDefaults.responsesRequestCompression : 'off',
    dailyFloor: next === 'subscription' ? '1' : '0',
    isPublic: isPublicTouched ? draft.isPublic : next === 'aggregate',
    ...(hadPickedTemplate
      ? {
          baseUrl: '',
          channelMaximum: '',
          maximum: '5',
          timeout: '120000',
          proxyUrl: '',
          multiplier: '1',
          samplePercent: '0',
          includeOutput: false,
        }
      : {}),
    available: [],
  };
}

/** 更新支持端点时同步 Responses WebSocket 与请求压缩开关。 */
export function applyScopesChangeToDraft(
  draft: ChannelFormDraft,
  nextScopes: Endpoint[],
  { initial, providerCaps }: { initial?: CatalogChannelItem; providerCaps: SubscriptionCapabilities },
): ChannelFormDraft {
  const hadResponses = draft.scopes.includes('/v1/responses');
  const hasResponses = nextScopes.includes('/v1/responses');
  let responsesWebsocketMode = draft.responsesWebsocketMode;
  let responsesRequestCompression = draft.responsesRequestCompression;
  if (!hasResponses) {
    responsesWebsocketMode = 'off';
    responsesRequestCompression = 'off';
  } else if (!hadResponses && !initial && draft.type === 'subscription') {
    if (providerCaps.supportsResponsesWebSocket) responsesWebsocketMode = 'passthrough';
    if (providerCaps.supportsResponsesCompression) responsesRequestCompression = 'zstd';
  }
  return {
    ...draft,
    scopes: nextScopes,
    responsesWebsocketMode,
    responsesRequestCompression,
  };
}

/** 构造提交到 `admin.catalog.saveChannel` 的完整请求载荷。 */
export function buildSaveChannelInput(
  draft: ChannelFormDraft,
  extras: {
    initial?: CatalogChannelItem;
    passthrough: boolean;
    supportsResponsesWs: boolean;
    supportsResponsesCompression: boolean;
    proxyInput: string | null;
    credential: string;
    credentials: string;
    callback: string;
    samplePpm: number | undefined;
    aggregateModels: ChannelModel[];
  },
): RouterInputs['admin']['catalog']['saveChannel'] {
  const {
    initial,
    passthrough,
    supportsResponsesWs,
    supportsResponsesCompression,
    proxyInput,
    credential,
    credentials,
    callback,
    samplePpm,
    aggregateModels,
  } = extras;
  const attachTargets =
    !initial && draft.type !== 'aggregate' && draft.publishMode === 'attach'
      ? draft.attachments
          .filter((item) => item.channelId)
          .map((item) => ({
            channelId: item.channelId,
            priority: Number(item.priority),
            weight: Number(item.weight),
          }))
      : [];
  return {
    id: initial?.id,
    name: draft.name,
    description: draft.description,
    type: draft.type,
    pricingMode: draft.type === 'aggregate' ? draft.pricingMode : 'unified',
    responsesWebsocketMode: supportsResponsesWs ? draft.responsesWebsocketMode : 'off',
    responsesRequestCompression: supportsResponsesCompression ? draft.responsesRequestCompression : 'off',
    baseUrl: draft.type === 'api' ? draft.baseUrl : undefined,
    proxyUrl: draft.type === 'aggregate' ? undefined : proxyInput,
    credential: draft.type === 'api' ? credential || undefined : undefined,
    subscription:
      draft.type === 'subscription'
        ? {
            provider: draft.provider,
            maxConcurrent: Number(draft.maximum),
            credentials: draft.mode === 'import' ? credentials || undefined : undefined,
            callbackUrl: draft.mode === 'oauth' ? callback || undefined : undefined,
          }
        : undefined,
    timeoutMs: Number(draft.timeout),
    maxConcurrent:
      draft.type === 'api' ? (draft.channelMaximum.trim() ? Number(draft.channelMaximum) : null) : undefined,
    enabled: draft.enabled,
    isPublic: draft.isPublic,
    endpoints: draft.type === 'aggregate' ? [] : draft.scopes,
    members: draft.type === 'aggregate' ? draft.members : [],
    attachToAggregates: attachTargets.length ? attachTargets : undefined,
    createAggregate:
      !initial && draft.type !== 'aggregate' && draft.publishMode === 'create'
        ? {
            name: draft.createAggregate.name.trim(),
            description: draft.createAggregate.description,
            isPublic: draft.createAggregate.isPublic,
            pricingMode: draft.createAggregate.pricingMode,
            multiplier: draft.createAggregate.pricingMode === 'unified' ? draft.createAggregate.multiplier : undefined,
          }
        : undefined,
    multiplier: passthrough ? undefined : draft.multiplier,
    moderation:
      samplePpm === undefined
        ? undefined
        : { samplePpm, dailyFloor: Number(draft.dailyFloor), includeOutput: draft.includeOutput },
    availableModels: passthrough
      ? undefined
      : draft.type === 'aggregate'
        ? aggregateModels.map(({ name: modelName, multiplier: modelMultiplier }) => ({
            name: modelName,
            multiplier: modelMultiplier,
          }))
        : channelModelsInput(draft.available),
  };
}

export function formatUpstreamFetchNotice(result: FetchedModels) {
  const extra = [
    result.ignored ? `忽略 ${result.ignored} 个无效条目` : '',
    result.unavailable ? `跳过 ${result.unavailable} 个不可选模型` : '',
  ]
    .filter(Boolean)
    .join('，');
  const summary = result.names.length ? `上游返回 ${result.names.length} 个模型，均已添加` : '上游未返回可用模型';
  return extra ? `${summary}（${extra}）` : summary;
}

export function formatAuditSummary(samplePercent: string, dailyFloor: string) {
  return (
    [Number(samplePercent) > 0 && `抽样 ${samplePercent}%`, Number(dailyFloor) > 0 && `每天保底 ${dailyFloor} 个会话`]
      .filter(Boolean)
      .join('，') || '未启用抽样'
  );
}

export function channelFormDialogTitle({
  fromTemplate,
  sourceAggregate,
  templateChoices,
}: {
  fromTemplate: boolean;
  sourceAggregate?: CatalogChannelItem;
  templateChoices: readonly ChannelTemplateChoice[];
}) {
  if (!fromTemplate) return undefined;
  if (!sourceAggregate) return '复制配置新建';
  const allTemplateSubscriptions =
    templateChoices.length > 0 && templateChoices.every(({ channel }) => Boolean(channel.subscription));
  return allTemplateSubscriptions
    ? `向「${sourceAggregate.name}」添加订阅号`
    : `向「${sourceAggregate.name}」添加子渠道`;
}

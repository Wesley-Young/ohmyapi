import { Box, Button, Checkbox, Field, Grid, HStack, Input, NativeSelect, Stack, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useMutation } from '@tanstack/react-query';
import { Check, KeyRound } from 'lucide-react';
import { useRef, useState } from 'react';

import { refreshCatalog } from '../lib/cache';
import {
  channelTypeLabels,
  type ResponsesRequestCompression,
  type ResponsesWebsocketMode,
  responsesRequestCompressionLabels,
  responsesWebsocketModeLabels,
} from '../lib/channels';
import { type Endpoint, endpointProtocolNames, endpoints } from '../lib/endpoints';
import { formError } from '../lib/format';
import { percentToPpm, ppmToPercent } from '../lib/moderation';
import { isSubscriptionProvider, type SubscriptionProvider, subscriptionProviderLabels } from '../lib/subscription';
import { trpc } from '../lib/trpc';
import { AggregateMembers, aggregateCapabilities } from './aggregate-members';
import { ProviderIcon } from './brand-icon';
import { ChannelDialog, ChannelDisclosure, ChannelMultiplierField, ChannelVisibility } from './channel-form-layout';
import {
  type ChannelModel,
  ChannelModels,
  channelModel,
  channelModelsInput,
  effectiveUpstream,
} from './channel-models';
import { SubscriptionAccess, type SubscriptionAccessMode, SubscriptionAccount } from './subscription-access';
import { ErrorText, FormInput } from './ui';
import { type FetchedModels, UpstreamImport } from './upstream-import';
import { ViewSwitch } from './view-switch';

type CatalogData = RouterOutputs['admin']['catalog']['list'];

const subscriptionPlatforms = Object.keys(subscriptionProviderLabels)
  .filter(isSubscriptionProvider)
  .map((value) => ({
    value,
    label: (
      <HStack as="span" gap="1">
        <ProviderIcon provider={value} size={14} />
        {subscriptionProviderLabels[value]}
      </HStack>
    ),
  }));

function EndpointFields({
  value,
  onChange,
  options,
}: {
  value: Endpoint[];
  onChange: (value: Endpoint[]) => void;
  options: readonly Endpoint[];
}) {
  return (
    <HStack gap="2" flexWrap="wrap">
      {options.map((endpoint) => (
        <Checkbox.Root
          key={endpoint}
          borderWidth="1px"
          borderColor="border"
          borderRadius="lg"
          px="3"
          py="2"
          checked={value.includes(endpoint)}
          onCheckedChange={(e) =>
            onChange(e.checked === true ? [...value, endpoint] : value.filter((item) => item !== endpoint))
          }
        >
          <Checkbox.HiddenInput data-channel-error={!value.length ? '请选择至少一个端点' : undefined} />
          <Checkbox.Control />
          <Checkbox.Label title={endpoint} fontSize="sm">
            {endpointProtocolNames[endpoint]}
          </Checkbox.Label>
        </Checkbox.Root>
      ))}
    </HStack>
  );
}

function availableModelsFrom(
  channel: CatalogData['channels'][number] | undefined,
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

export function ChannelForm({
  initial,
  template,
  defaultAggregate,
  data,
  close,
  onSaved,
}: {
  initial?: CatalogData['channels'][number];
  /** 复用已有订阅渠道的配置新建渠道。 */
  template?: CatalogData['channels'][number];
  /** 从聚合渠道快捷添加或从聚合内子渠道复制时，默认挂载到该聚合渠道。 */
  defaultAggregate?: { id: string; priority: number; weight: number };
  data: CatalogData;
  close: () => void;
  onSaved: (result: RouterOutputs['admin']['catalog']['saveChannel']) => void;
}) {
  const fromTemplate = !initial && Boolean(template?.subscription);
  const [activeTemplateId, setActiveTemplateId] = useState(template?.id ?? '');
  const [pickedTemplateId, setPickedTemplateId] = useState('');
  const entryTemplate = fromTemplate
    ? (data.channels.find((channel) => channel.id === activeTemplateId && Boolean(channel.subscription)) ?? template)
    : undefined;
  const source = initial ?? entryTemplate;
  const aggregates = data.channels.filter((channel) => channel.type === 'aggregate');
  const sourceAggregate = defaultAggregate
    ? aggregates.find((channel) => channel.id === defaultAggregate.id)
    : undefined;
  const templateChoices =
    fromTemplate && sourceAggregate
      ? sourceAggregate.members.flatMap((member) => {
          const channel = data.channels.find((item) => item.id === member.channelId && Boolean(item.subscription));
          return channel ? [{ channel, priority: member.priority, weight: member.weight }] : [];
        })
      : [];

  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState(source?.type ?? 'api');
  const [pricingMode, setPricingMode] = useState(initial?.pricingMode ?? 'unified');
  const [responsesWebsocketMode, setResponsesWebsocketMode] = useState<ResponsesWebsocketMode>(
    source?.responsesWebsocketMode ?? 'off',
  );
  const [responsesRequestCompression, setResponsesRequestCompression] = useState<ResponsesRequestCompression>(
    source?.responsesRequestCompression ?? 'off',
  );
  const passthrough = type === 'aggregate' && pricingMode === 'passthrough';
  const [members, setMembers] = useState<CatalogData['channels'][number]['members']>(initial?.members ?? []);
  const [maximum, setMaximum] = useState(String(source?.subscription?.maxConcurrent ?? 5));
  const [channelMaximum, setChannelMaximum] = useState(String(initial?.maxConcurrent ?? ''));
  const [provider, setProvider] = useState<SubscriptionProvider>(source?.subscription?.provider ?? 'openai');
  const [mode, setMode] = useState<SubscriptionAccessMode>(
    (source?.subscription?.provider ?? 'openai') === 'zhipu' ? 'import' : 'oauth',
  );
  const [credentials, setCredentials] = useState('');
  const [callback, setCallback] = useState('');
  const [resetCreditBusy, setResetCreditBusy] = useState(false);
  const startOAuth = useMutation(trpc.admin.catalog.startSubscriptionOAuth.mutationOptions());
  const renew = useMutation(
    trpc.admin.catalog.refreshSubscription.mutationOptions({
      onSuccess: refreshCatalog,
      onError: refreshCatalog,
    }),
  );
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [proxyUrl, setProxyUrl] = useState(source?.proxyUrl ?? '');
  const proxyInput = proxyUrl.trim() || null;
  const [replacingCredential, setReplacingCredential] = useState(false);
  const [credential, setCredential] = useState('');
  const [timeout, setTimeout] = useState(String(source?.timeoutMs ?? 120000));
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [isPublic, setIsPublic] = useState(
    initial ? initial.isPublic : defaultAggregate ? false : (template?.isPublic ?? true),
  );
  const [scopes, setScopes] = useState<Endpoint[]>(source?.endpoints ?? []);
  const [multiplier, setMultiplier] = useState(source?.multiplier ?? '1');
  const [samplePercent, setSamplePercent] = useState(ppmToPercent(source?.moderation.samplePpm ?? 0));
  const [dailyFloor, setDailyFloor] = useState(String(source?.moderation.dailyFloor ?? 0));
  const [includeOutput, setIncludeOutput] = useState(source?.moderation.includeOutput ?? false);
  const samplePpm = percentToPpm(samplePercent);
  const [available, setAvailable] = useState<ChannelModel[]>(() => availableModelsFrom(source, data.models));
  const [attachEnabled, setAttachEnabled] = useState(fromTemplate && Boolean(defaultAggregate));
  const [attachChannelId, setAttachChannelId] = useState(defaultAggregate?.id ?? aggregates[0]?.id ?? '');
  const [attachPriority, setAttachPriority] = useState(String(defaultAggregate?.priority ?? 0));
  const [attachWeight, setAttachWeight] = useState(String(defaultAggregate?.weight ?? 1));
  const [savingMode, setSavingMode] = useState<'save' | 'continue'>('save');
  const savingModeRef = useRef<'save' | 'continue'>('save');
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [createdNames, setCreatedNames] = useState<string[]>([]);
  const { aggregateEndpoints, aggregateModels } = aggregateCapabilities(members, data, available);
  const [fetchNotice, setFetchNotice] = useState<string>();
  // 最近一次拉取的结果：导入列表关闭后仍用于标记上游未返回的模型。
  const [fetched, setFetched] = useState<{ id: number; result: FetchedModels; open: boolean }>();
  const sameProviderTemplates =
    !initial && !fromTemplate && type === 'subscription'
      ? data.channels.filter(
          (channel) => channel.type === 'subscription' && channel.subscription?.provider === provider,
        )
      : [];
  const pickedTemplate = sameProviderTemplates.find((channel) => channel.id === pickedTemplateId);
  const activeTemplate = fromTemplate ? entryTemplate : pickedTemplate;
  const usingTemplate = Boolean(activeTemplate);

  const resetModels = () => {
    setAvailable([]);
    setFetched(undefined);
    setFetchNotice(undefined);
  };
  const resetSubscriptionDefaults = (nextProvider: SubscriptionProvider) => {
    const nextScopes = data.subscriptionEndpoints[nextProvider];
    setScopes(nextScopes);
    setResponsesWebsocketMode(
      nextProvider === 'openai' && nextScopes.includes('/v1/responses') ? 'passthrough' : 'off',
    );
    setResponsesRequestCompression(nextProvider === 'openai' && nextScopes.includes('/v1/responses') ? 'zstd' : 'off');
    setMaximum('5');
    setTimeout('120000');
    setProxyUrl('');
    setIsPublic(true);
    setMultiplier('1');
    setSamplePercent('0');
    setDailyFloor('1');
    setIncludeOutput(false);
    setAttachEnabled(false);
    resetModels();
  };
  const applyChannelConfig = (next: CatalogData['channels'][number]) => {
    setScopes(next.endpoints);
    setResponsesWebsocketMode(next.responsesWebsocketMode);
    setResponsesRequestCompression(next.responsesRequestCompression);
    setMaximum(String(next.subscription?.maxConcurrent ?? 5));
    setTimeout(String(next.timeoutMs));
    setProxyUrl(next.proxyUrl ?? '');
    setMultiplier(next.multiplier);
    setSamplePercent(ppmToPercent(next.moderation.samplePpm));
    setDailyFloor(String(next.moderation.dailyFloor));
    setIncludeOutput(next.moderation.includeOutput);
    setAvailable(availableModelsFrom(next, data.models));
    setFetched(undefined);
    setFetchNotice(undefined);
  };
  const applyTemplate = (choice: { channel: CatalogData['channels'][number]; priority: number; weight: number }) => {
    const next = choice.channel;
    const nextProvider = next.subscription?.provider ?? 'openai';
    setActiveTemplateId(next.id);
    setProvider(nextProvider);
    setMode(nextProvider === 'zhipu' ? 'import' : 'oauth');
    applyChannelConfig(next);
    setAttachPriority(String(choice.priority));
    setAttachWeight(String(choice.weight));
    setCredentials('');
    setCallback('');
    startOAuth.reset();
  };
  const pickTemplate = (nextId: string) => {
    setPickedTemplateId(nextId);
    if (!nextId) {
      resetSubscriptionDefaults(provider);
      return;
    }
    const next = sameProviderTemplates.find((channel) => channel.id === nextId);
    if (!next) return;
    applyChannelConfig(next);
    const parentAggregates = aggregates.filter((agg) => agg.members.some((member) => member.channelId === next.id));
    if (parentAggregates.length === 1) {
      const parent = parentAggregates[0];
      const member = parent.members.find((item) => item.channelId === next.id);
      setAttachEnabled(true);
      setAttachChannelId(parent.id);
      setAttachPriority(String(member?.priority ?? 0));
      setAttachWeight(String(member?.weight ?? 1));
      setIsPublic(false);
    } else {
      setAttachEnabled(false);
      setIsPublic(next.isPublic);
    }
  };
  const fetchOptions = {
    onMutate: () => {
      setFetchNotice(undefined);
    },
    onSuccess: (result: FetchedModels) => {
      const covered = new Set(available.map(effectiveUpstream));
      const freshCount = result.names.filter((item) => !covered.has(item)).length;
      if (freshCount > 0) {
        setFetched({ id: Date.now(), result, open: true });
        return;
      }
      setFetched({ id: Date.now(), result, open: false });
      const extra = [
        result.ignored ? `忽略 ${result.ignored} 个无效条目` : '',
        result.unavailable ? `跳过 ${result.unavailable} 个不可选模型` : '',
      ]
        .filter(Boolean)
        .join('，');
      const summary = result.names.length ? `上游返回 ${result.names.length} 个模型，均已添加` : '上游未返回可用模型';
      setFetchNotice(extra ? `${summary}（${extra}）` : summary);
    },
  };
  const fetchModels = useMutation(trpc.admin.catalog.fetchChannelModels.mutationOptions(fetchOptions));
  const fetchSubscriptionModels = useMutation(trpc.admin.catalog.fetchSubscriptionModels.mutationOptions(fetchOptions));
  const task = useMutation(
    trpc.admin.catalog.saveChannel.mutationOptions({
      onSuccess: async (result, variables) => {
        const continueAdding = savingModeRef.current === 'continue';
        setCredential('');
        setCredentials('');
        setCallback('');
        startOAuth.reset();
        await refreshCatalog();
        onSaved(result);
        if (continueAdding) {
          setName('');
          setCreatedNames((previous) => [...previous, variables.name]);
          requestAnimationFrame(() => nameInputRef.current?.focus());
          return;
        }
        close();
      },
    }),
  );
  const fetching = fetchModels.isPending || fetchSubscriptionModels.isPending;
  const busy = task.isPending || fetching || startOAuth.isPending || renew.isPending || resetCreditBusy;
  const selectedEndpoints = type === 'aggregate' ? aggregateEndpoints : scopes;
  const supportsResponsesWs =
    (type === 'api' || (type === 'subscription' && provider === 'openai')) && scopes.includes('/v1/responses');
  const supportsResponsesCompression = supportsResponsesWs;
  const auditSummary =
    [Number(samplePercent) > 0 && `抽样 ${samplePercent}%`, Number(dailyFloor) > 0 && `每天保底 ${dailyFloor} 个会话`]
      .filter(Boolean)
      .join('，') || '未启用抽样';
  const membersError = !members.length
    ? '请选择至少一个子渠道'
    : enabled && (!aggregateModels.length || !aggregateEndpoints.length)
      ? '请选择提供模型和端点的子渠道'
      : undefined;
  const submitChannel = (nextMode: 'save' | 'continue') => {
    savingModeRef.current = nextMode;
    setSavingMode(nextMode);
    task.mutate({
      id: initial?.id,
      name,
      type,
      pricingMode: type === 'aggregate' ? pricingMode : 'unified',
      responsesWebsocketMode: supportsResponsesWs ? responsesWebsocketMode : 'off',
      responsesRequestCompression: supportsResponsesCompression ? responsesRequestCompression : 'off',
      baseUrl: type === 'api' ? baseUrl : undefined,
      proxyUrl: type === 'aggregate' ? undefined : proxyInput,
      credential: type === 'api' ? credential || undefined : undefined,
      subscription:
        type === 'subscription'
          ? {
              provider,
              maxConcurrent: Number(maximum),
              credentials: mode === 'import' ? credentials || undefined : undefined,
              callbackUrl: mode === 'oauth' ? callback || undefined : undefined,
            }
          : undefined,
      timeoutMs: Number(timeout),
      maxConcurrent: type === 'api' ? (channelMaximum.trim() ? Number(channelMaximum) : null) : undefined,
      enabled,
      isPublic,
      endpoints: type === 'aggregate' ? [] : scopes,
      members: type === 'aggregate' ? members : [],
      attachToAggregate:
        usingTemplate && attachEnabled && attachChannelId
          ? {
              channelId: attachChannelId,
              priority: Number(attachPriority),
              weight: Number(attachWeight),
            }
          : undefined,
      multiplier: passthrough ? undefined : multiplier,
      moderation: samplePpm === undefined ? undefined : { samplePpm, dailyFloor: Number(dailyFloor), includeOutput },
      availableModels: passthrough
        ? undefined
        : type === 'aggregate'
          ? aggregateModels.map(({ name, multiplier }) => ({ name, multiplier }))
          : channelModelsInput(available),
    });
  };
  const proxyField = type !== 'aggregate' && (
    <FormInput
      label="代理地址"
      type="url"
      autoComplete="off"
      value={proxyUrl}
      onChange={(e) => setProxyUrl(e.target.value)}
      placeholder="http://user:password@host:port"
      maxLength={4096}
      error={formError(task.error ?? fetchModels.error ?? fetchSubscriptionModels.error)?.fields.proxyUrl?.[0]}
      helper={
        usingTemplate && activeTemplate?.proxyUrl
          ? '已沿用模板代理，如需独立代理请修改或留空直连。'
          : '支持 HTTP(S) 及用户名密码认证，留空直连。'
      }
    />
  );
  const dialogTitle = fromTemplate
    ? sourceAggregate
      ? `向「${sourceAggregate.name}」添加订阅号`
      : '复制配置新建'
    : undefined;
  return (
    <ChannelDialog
      creating={!initial}
      tabbed={Boolean(initial) || usingTemplate}
      title={dialogTitle}
      close={close}
      enabled={enabled}
      onEnabledChange={setEnabled}
      busy={busy}
      saving={task.isPending}
      savingMode={savingMode}
      error={formError(task.error)?.message}
      subview={
        fetched?.open
          ? {
              onBack: () => setFetched({ ...fetched, open: false }),
              content: (
                <UpstreamImport
                  key={fetched.id}
                  result={fetched.result}
                  rows={available}
                  models={data.models}
                  disabled={busy}
                  onAdd={(rows) => {
                    setAvailable([...available, ...rows]);
                    setFetched({ ...fetched, open: false });
                    setFetchNotice(`已加入 ${rows.length} 个模型`);
                  }}
                  onCancel={() => setFetched({ ...fetched, open: false })}
                />
              ),
            }
          : undefined
      }
      onSave={() => submitChannel('save')}
      onSaveAndContinue={usingTemplate ? () => submitChannel('continue') : undefined}
      panels={{
        access: (
          <Stack gap="5">
            {fromTemplate && activeTemplate && (
              <Stack gap="2.5" bg="bg.subtle" borderWidth="1px" borderColor="border" borderRadius="lg" px="3.5" py="3">
                <HStack gap="2" minW="0" flexWrap="wrap">
                  <ProviderIcon provider={provider} size={15} />
                  <Text fontSize="sm" fontWeight="500">
                    {subscriptionProviderLabels[provider]}
                  </Text>
                  <Text fontSize="xs" color="fg.muted" minW="0">
                    已复用「{activeTemplate.name}」的 {available.length} 个模型、端点及运行配置
                  </Text>
                </HStack>
                {templateChoices.length > 1 && (
                  <HStack gap="2" align="center">
                    <Text fontSize="xs" color="fg.muted" flexShrink="0">
                      配置模板
                    </Text>
                    <NativeSelect.Root size="xs" maxW="240px">
                      <NativeSelect.Field
                        aria-label="选择配置模板"
                        value={activeTemplate.id}
                        onChange={(event) => {
                          const choice = templateChoices.find((item) => item.channel.id === event.target.value);
                          if (choice) applyTemplate(choice);
                        }}
                      >
                        {templateChoices.map(({ channel }) => (
                          <option key={channel.id} value={channel.id}>
                            {channel.name}
                            {channel.subscription
                              ? ` (${subscriptionProviderLabels[channel.subscription.provider]})`
                              : ''}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                  </HStack>
                )}
              </Stack>
            )}
            {createdNames.length > 0 && (
              <HStack
                gap="2"
                px="3.5"
                py="2.5"
                borderWidth="1px"
                borderColor="border"
                bg="bg.subtle"
                borderRadius="lg"
                fontSize="sm"
                role="status"
              >
                <Check
                  size={15}
                  aria-hidden="true"
                  style={{ flexShrink: 0, color: 'var(--chakra-colors-green-600)' }}
                />
                <Text>
                  已添加 {createdNames.length} 个渠道（最近：{createdNames[createdNames.length - 1]}），可继续添加下一个
                </Text>
              </HStack>
            )}
            <Grid
              gap="4"
              templateColumns={
                !initial && !fromTemplate ? { base: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' } : undefined
              }
            >
              <FormInput
                ref={nameInputRef}
                label="渠道名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                autoFocus={fromTemplate}
                maxLength={128}
              />
              {!initial && !fromTemplate && (
                <Field.Root>
                  <Field.Label>渠道类型</Field.Label>
                  <ViewSwitch
                    label="渠道类型"
                    items={(['api', 'subscription', 'aggregate'] as const).map((value) => ({
                      value,
                      label: channelTypeLabels[value],
                    }))}
                    value={type}
                    disabled={busy}
                    onChange={(next) => {
                      const hadPickedTemplate = Boolean(pickedTemplateId);
                      setPickedTemplateId('');
                      setAttachEnabled(false);
                      setType(next);
                      const nextScopes = next === 'subscription' ? data.subscriptionEndpoints[provider] : [];
                      setScopes(nextScopes);
                      setResponsesWebsocketMode(
                        next === 'subscription' && provider === 'openai' && nextScopes.includes('/v1/responses')
                          ? 'passthrough'
                          : 'off',
                      );
                      setResponsesRequestCompression(
                        next === 'subscription' && provider === 'openai' && nextScopes.includes('/v1/responses')
                          ? 'zstd'
                          : 'off',
                      );
                      setDailyFloor(next === 'subscription' ? '1' : '0');
                      if (hadPickedTemplate) {
                        setMaximum('5');
                        setTimeout('120000');
                        setProxyUrl('');
                        setIsPublic(true);
                        setMultiplier('1');
                        setSamplePercent('0');
                        setIncludeOutput(false);
                      }
                      resetModels();
                    }}
                  />
                </Field.Root>
              )}
            </Grid>
            {type === 'aggregate' ? (
              <Box tabIndex={-1} data-channel-error={membersError}>
                <AggregateMembers value={members} onChange={setMembers} channels={data.channels} />
              </Box>
            ) : type === 'subscription' ? (
              <>
                {initial?.subscription ? (
                  <Field.Root>
                    <Field.Label>订阅账号</Field.Label>
                    <HStack borderWidth="1px" borderRadius="lg" p="3" w="full">
                      <ProviderIcon provider={provider} />
                      <Text fontWeight="500">{subscriptionProviderLabels[provider]}</Text>
                      {initial.subscription.email && (
                        <Text fontSize="sm" overflowWrap="anywhere" minW="0" color="fg.muted">
                          {initial.subscription.email}
                        </Text>
                      )}
                    </HStack>
                  </Field.Root>
                ) : !fromTemplate ? (
                  <Field.Root
                    css={{
                      '& [data-scope=segment-group][data-part=root]': {
                        display: { base: 'grid', sm: 'inline-flex' },
                        gridTemplateColumns: 'repeat(2, auto)',
                        borderRadius: { base: 'xl', sm: 'full' },
                      },
                      '& [data-scope=segment-group][data-part=item]': { px: { base: '2', sm: '4' } },
                    }}
                  >
                    <Field.Label>订阅平台</Field.Label>
                    <ViewSwitch
                      label="订阅平台"
                      items={subscriptionPlatforms}
                      value={provider}
                      disabled={!!initial || busy}
                      onChange={(next) => {
                        setProvider(next);
                        setMode(next === 'zhipu' ? 'import' : 'oauth');
                        setPickedTemplateId('');
                        startOAuth.reset();
                        setCredentials('');
                        setCallback('');
                        resetSubscriptionDefaults(next);
                      }}
                    />
                  </Field.Root>
                ) : null}
                {!initial && !fromTemplate && sameProviderTemplates.length > 0 && (
                  <Field.Root>
                    <Field.Label>复用已有配置（可选）</Field.Label>
                    <NativeSelect.Root disabled={busy}>
                      <NativeSelect.Field
                        aria-label="复用已有配置"
                        value={pickedTemplateId}
                        onChange={(event) => pickTemplate(event.target.value)}
                      >
                        <option value="">不复用（使用默认配置）</option>
                        {sameProviderTemplates.map((channel) => (
                          <option key={channel.id} value={channel.id}>
                            {channel.name}
                            {channel.subscription?.email ? `（${channel.subscription.email}）` : ''}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                    {pickedTemplate && (
                      <Field.HelperText>
                        已预填「{pickedTemplate.name}」的 {available.length} 个模型、端点、代理及运行配置
                      </Field.HelperText>
                    )}
                  </Field.Root>
                )}
                <SubscriptionAccess
                  provider={provider}
                  editing={Boolean(initial)}
                  busy={busy}
                  mode={mode}
                  onModeChange={setMode}
                  credentials={credentials}
                  onCredentialsChange={setCredentials}
                  callback={callback}
                  onCallbackChange={setCallback}
                  oauthUrl={startOAuth.data?.url}
                  oauthPending={startOAuth.isPending}
                  onStartOAuth={() => {
                    setCallback('');
                    startOAuth.reset();
                    startOAuth.mutate({ provider });
                  }}
                />

                <ErrorText>{formError(startOAuth.error)?.message}</ErrorText>
                {proxyField}
                {usingTemplate && aggregates.length > 0 && (
                  <Stack gap="3" borderWidth="1px" borderColor="border" borderRadius="lg" p="3.5">
                    <Checkbox.Root
                      checked={attachEnabled}
                      onCheckedChange={(event) => setAttachEnabled(event.checked === true)}
                    >
                      <Checkbox.HiddenInput />
                      <Checkbox.Control />
                      <Checkbox.Label fontSize="sm" fontWeight="500">
                        保存后自动加入聚合渠道
                      </Checkbox.Label>
                    </Checkbox.Root>
                    {attachEnabled && (
                      <Grid
                        gap="3"
                        templateColumns={{ base: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) 5.5rem 5.5rem' }}
                        alignItems="end"
                      >
                        <Field.Root>
                          <Field.Label fontSize="xs" color="fg.muted">
                            目标聚合渠道
                          </Field.Label>
                          <NativeSelect.Root size="sm">
                            <NativeSelect.Field
                              aria-label="目标聚合渠道"
                              value={attachChannelId}
                              onChange={(event) => setAttachChannelId(event.target.value)}
                            >
                              {aggregates.map((channel) => (
                                <option key={channel.id} value={channel.id}>
                                  {channel.name}
                                </option>
                              ))}
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        </Field.Root>
                        <Field.Root>
                          <Field.Label fontSize="xs" color="fg.muted">
                            优先级
                          </Field.Label>
                          <Input
                            size="sm"
                            type="number"
                            min={0}
                            max={1000}
                            required
                            value={attachPriority}
                            onChange={(event) => setAttachPriority(event.target.value)}
                          />
                        </Field.Root>
                        <Field.Root>
                          <Field.Label fontSize="xs" color="fg.muted">
                            权重
                          </Field.Label>
                          <Input
                            size="sm"
                            type="number"
                            min={1}
                            max={1000}
                            required
                            value={attachWeight}
                            onChange={(event) => setAttachWeight(event.target.value)}
                          />
                        </Field.Root>
                      </Grid>
                    )}
                  </Stack>
                )}
              </>
            ) : (
              <>
                <FormInput
                  label="Base URL"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  type="url"
                  required
                  helper="支持服务根地址或以 /v1、/v1beta 结尾的 SDK 地址"
                />

                {initial && (
                  <Field.Root>
                    <Field.Label>上游凭据</Field.Label>
                    <HStack w="full" borderWidth="1px" px="3" py="1" borderRadius="lg">
                      <KeyRound size={15} aria-hidden="true" />
                      <Text flex="1" fontSize="sm">
                        已配置凭据
                      </Text>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-expanded={replacingCredential}
                        onClick={() => {
                          setReplacingCredential(!replacingCredential);
                          setCredential('');
                        }}
                      >
                        {replacingCredential ? '取消更换' : '更换凭据'}
                      </Button>
                    </HStack>
                  </Field.Root>
                )}
                {(!initial || replacingCredential) && (
                  <FormInput
                    label={initial ? '新凭据' : '上游凭据'}
                    type="password"
                    autoComplete="new-password"
                    value={credential}
                    onChange={(e) => setCredential(e.target.value)}
                    required={!initial}
                    maxLength={4096}
                  />
                )}
                {proxyField}
              </>
            )}
            <ChannelDisclosure
              title="支持端点"
              summary={
                type === 'aggregate'
                  ? `从子渠道继承 ${selectedEndpoints.length} 项`
                  : `已选 ${selectedEndpoints.length} 项`
              }
              defaultOpen={!fromTemplate}
            >
              {type === 'aggregate' ? (
                <HStack columnGap="3.5" rowGap="1.5" flexWrap="wrap">
                  {selectedEndpoints.map((ep) => (
                    <Text key={ep} fontSize="sm" color="fg.muted" title={ep}>
                      {endpointProtocolNames[ep]}
                    </Text>
                  ))}
                  {!selectedEndpoints.length && (
                    <Text fontSize="sm" color="fg.muted">
                      请先选择提供端点的子渠道。
                    </Text>
                  )}
                </HStack>
              ) : (
                <EndpointFields
                  value={scopes}
                  onChange={(next) => {
                    const hadResponses = scopes.includes('/v1/responses');
                    const hasResponses = next.includes('/v1/responses');
                    setScopes(next);
                    if (!hasResponses) {
                      setResponsesWebsocketMode('off');
                      setResponsesRequestCompression('off');
                    } else if (!hadResponses && !initial && type === 'subscription' && provider === 'openai') {
                      setResponsesWebsocketMode('passthrough');
                      setResponsesRequestCompression('zstd');
                    }
                  }}
                  options={type === 'subscription' ? data.subscriptionEndpoints[provider] : endpoints}
                />
              )}
            </ChannelDisclosure>
            {supportsResponsesWs && (
              <Field.Root>
                <Field.Label>Responses WebSocket</Field.Label>
                <ViewSwitch
                  label="Responses WebSocket"
                  items={(['off', 'passthrough'] as const).map((value) => ({
                    value,
                    label: responsesWebsocketModeLabels[value],
                  }))}
                  value={responsesWebsocketMode}
                  disabled={busy}
                  onChange={setResponsesWebsocketMode}
                />
              </Field.Root>
            )}
            {supportsResponsesCompression && (
              <Field.Root>
                <Field.Label>Responses 请求压缩</Field.Label>
                <ViewSwitch
                  label="Responses 请求压缩"
                  items={(['off', 'zstd'] as const).map((value) => ({
                    value,
                    label: responsesRequestCompressionLabels[value],
                  }))}
                  value={responsesRequestCompression}
                  disabled={busy}
                  onChange={setResponsesRequestCompression}
                />
              </Field.Root>
            )}
          </Stack>
        ),
        models: (
          <Stack gap="5">
            {type === 'aggregate' && (
              <Field.Root>
                <Field.Label>计费模式</Field.Label>
                <ViewSwitch
                  label="计费模式"
                  value={pricingMode}
                  onChange={setPricingMode}
                  disabled={busy}
                  items={[
                    { value: 'unified', label: '统一倍率' },
                    { value: 'passthrough', label: '透传倍率' },
                  ]}
                />
                <Field.HelperText>
                  {passthrough ? '使用实际承接请求的子渠道倍率。' : '使用聚合渠道设置的倍率。'}
                </Field.HelperText>
              </Field.Root>
            )}
            {!passthrough && <ChannelMultiplierField overall value={multiplier} onChange={setMultiplier} />}
            <ChannelModels
              derived={type === 'aggregate'}
              editableMultipliers={!passthrough}
              value={type === 'aggregate' ? aggregateModels : available}
              onChange={setAvailable}
              models={data.models}
              disabled={busy}
              fetching={fetching}
              onFetch={
                type === 'subscription' && provider === 'zhipu'
                  ? undefined
                  : () =>
                      type === 'subscription'
                        ? fetchSubscriptionModels.mutate({
                            channelId: initial?.id,
                            provider,
                            proxyUrl: proxyInput,
                            credentials: mode === 'import' ? credentials || undefined : undefined,
                            callbackUrl: mode === 'oauth' ? callback || undefined : undefined,
                          })
                        : fetchModels.mutate({
                            id: initial?.id,
                            baseUrl,
                            credential: credential || undefined,
                            proxyUrl: proxyInput,
                          })
              }
              fetchError={formError(fetchModels.error ?? fetchSubscriptionModels.error)?.message}
              fetchNotice={fetchNotice}
              upstreamNames={fetched ? new Set(fetched.result.names) : undefined}
            />
          </Stack>
        ),
        policy: (
          <Stack gap="5">
            <Text as="h3" fontWeight="600">
              请求设置
            </Text>
            <Grid gap="4" templateColumns={{ base: 'minmax(0,1fr)', sm: 'repeat(2,minmax(0,1fr))' }}>
              <FormInput
                label="超时（毫秒）"
                value={timeout}
                type="number"
                min={100}
                max={600000}
                onChange={(e) => setTimeout(e.target.value)}
                required
              />
              {type === 'subscription' && (
                <FormInput
                  label="并发上限"
                  type="number"
                  value={maximum}
                  onChange={(e) => setMaximum(e.target.value)}
                  min={1}
                  max={100}
                  required
                />
              )}
              {type === 'api' && (
                <FormInput
                  label="并发上限"
                  type="number"
                  value={channelMaximum}
                  onChange={(e) => setChannelMaximum(e.target.value)}
                  min={1}
                  max={1000}
                  placeholder="不限"
                  helper="留空不限，最多 1000"
                />
              )}
            </Grid>

            <Box borderTopWidth="1px" pt="4">
              <ChannelVisibility isPublic={isPublic} onChange={setIsPublic} disabled={busy} />
            </Box>
            <ChannelDisclosure title="内容审计" summary={auditSummary}>
              <Stack gap="4">
                <FormInput
                  label="抽样比例（%）"
                  data-channel-error={samplePpm === undefined ? '请输入有效的抽样比例' : undefined}
                  value={samplePercent}
                  inputMode="decimal"
                  onChange={(e) => setSamplePercent(e.target.value)}
                  required
                  error={samplePpm === undefined ? '请输入 0–100，最多四位小数' : undefined}
                  helper="按 session 抽样送审，0 表示不按比例抽样"
                />
                <FormInput
                  label="每用户每天保底"
                  type="number"
                  value={dailyFloor}
                  onChange={(e) => setDailyFloor(e.target.value)}
                  min={0}
                  max={100}
                  required
                  helper="用户当天审计的 session 少于此数时，抽取其后续会话；0 表示不保底"
                />
                <Checkbox.Root checked={includeOutput} onCheckedChange={(e) => setIncludeOutput(e.checked === true)}>
                  <Checkbox.HiddenInput />
                  <Checkbox.Control />
                  <Checkbox.Label>送审内容包含模型输出</Checkbox.Label>
                </Checkbox.Root>
              </Stack>
            </ChannelDisclosure>
          </Stack>
        ),
        maintenance: initial?.subscription && provider !== 'zhipu' && (
          <SubscriptionAccount
            channel={initial}
            subscription={initial.subscription}
            refreshing={renew.isPending}
            refreshError={renew.error}
            onRefresh={() => renew.mutate({ channelId: initial.id })}
            onResetCreditBusyChange={setResetCreditBusy}
          />
        ),
      }}
    />
  );
}

import { Box, Field, Grid, Stack } from '@chakra-ui/react';
import { useMutation } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';

import { refreshCatalog } from '../lib/cache';
import { type ChannelType, channelTypeLabels } from '../lib/channels';
import { type Endpoint, endpoints } from '../lib/endpoints';
import { formError } from '../lib/format';
import { percentToPpm } from '../lib/moderation';
import type { SubscriptionProvider } from '../lib/subscription';
import { trpc } from '../lib/trpc';
import { aggregateCapabilities } from './aggregate-members';
import { AggregateChannelSection, AggregatePricingSection } from './channel-form-aggregate';
import { ApiChannelSection } from './channel-form-api';
import { ChannelDialog, ChannelMultiplierField } from './channel-form-layout';
import {
  ChannelCreatedBanner,
  ChannelEndpointsSection,
  ChannelPolicySection,
  ChannelProxyField,
  ChannelTemplateBanner,
} from './channel-form-sections';
import {
  applyChannelConfigToDraft,
  applyScopesChangeToDraft,
  applyTypeChangeToDraft,
  buildSaveChannelInput,
  type ChannelFormDraft,
  type ChannelFormProps,
  type ChannelTemplateChoice,
  channelFormDialogTitle,
  createInitialChannelDraft,
  formatAuditSummary,
  formatUpstreamFetchNotice,
  resetApiDraft,
  resetSubscriptionDraft,
} from './channel-form-state';
import { SubscriptionChannelSection } from './channel-form-subscription';
import { ChannelModels, effectiveUpstream } from './channel-models';
import { ChannelPublish } from './channel-publish';
import { SubscriptionAccount } from './subscription-access';
import { FormInput } from './ui';
import { type FetchedModels, UpstreamImport } from './upstream-import';
import { ViewSwitch } from './view-switch';

export function ChannelForm({
  initial,
  template,
  sourceAggregateId,
  defaultAggregates,
  data,
  close,
  onSaved,
}: ChannelFormProps) {
  const fromTemplate = !initial && Boolean(template && template.type !== 'aggregate');
  const [activeTemplateId, setActiveTemplateId] = useState(template?.id ?? '');
  const [pickedTemplateId, setPickedTemplateId] = useState('');
  const entryTemplate = fromTemplate
    ? (data.channels.find((channel) => channel.id === activeTemplateId && channel.type !== 'aggregate') ?? template)
    : undefined;
  const source = initial ?? entryTemplate;
  const aggregates = data.channels.filter((channel) => channel.type === 'aggregate');
  const sourceAggregate = sourceAggregateId
    ? aggregates.find((channel) => channel.id === sourceAggregateId)
    : undefined;
  const templateChoices: ChannelTemplateChoice[] =
    fromTemplate && sourceAggregate
      ? sourceAggregate.members.flatMap((member) => {
          const channel = data.channels.find((item) => item.id === member.channelId && item.type !== 'aggregate');
          return channel ? [{ channel, priority: member.priority, weight: member.weight }] : [];
        })
      : [];
  const initialAggregates = defaultAggregates ?? [];

  const [draft, setDraft] = useState<ChannelFormDraft>(() =>
    createInitialChannelDraft({ initial, template, source, initialAggregates, data }),
  );
  const patchDraft = (patch: Partial<ChannelFormDraft>) => setDraft((previous) => ({ ...previous, ...patch }));

  const [credentials, setCredentials] = useState('');
  const [callback, setCallback] = useState('');
  const [resetCreditBusy, setResetCreditBusy] = useState(false);
  const [replacingCredential, setReplacingCredential] = useState(false);
  const [credential, setCredential] = useState('');
  const isPublicTouchedRef = useRef(false);
  const [savingMode, setSavingMode] = useState<'save' | 'continue'>('save');
  const savingModeRef = useRef<'save' | 'continue'>('save');
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [createdNames, setCreatedNames] = useState<string[]>([]);
  const [fetchNotice, setFetchNotice] = useState<string>();
  // 最近一次拉取的结果：导入列表关闭后仍用于标记上游未返回的模型。
  const [fetched, setFetched] = useState<{ id: number; result: FetchedModels; open: boolean }>();

  const startOAuth = useMutation(trpc.admin.catalog.startSubscriptionOAuth.mutationOptions());
  const renew = useMutation(
    trpc.admin.catalog.refreshSubscription.mutationOptions({
      onSuccess: refreshCatalog,
      onError: refreshCatalog,
    }),
  );

  const providerCaps = data.subscriptionCapabilities[draft.provider];
  const passthrough = draft.type === 'aggregate' && draft.pricingMode === 'passthrough';
  const proxyInput = draft.proxyUrl.trim() || null;
  const samplePpm = percentToPpm(draft.samplePercent);
  const { aggregateEndpoints, aggregateModels } = aggregateCapabilities(draft.members, data, draft.available);
  const existingChannelNames = useMemo(() => new Set(data.channels.map((channel) => channel.name)), [data.channels]);
  const reusableTemplates =
    !initial && !fromTemplate
      ? draft.type === 'subscription'
        ? data.channels.filter(
            (channel) => channel.type === 'subscription' && channel.subscription?.provider === draft.provider,
          )
        : draft.type === 'api'
          ? data.channels.filter((channel) => channel.type === 'api')
          : []
      : [];
  const pickedTemplate = reusableTemplates.find((channel) => channel.id === pickedTemplateId);
  const activeTemplate = fromTemplate ? entryTemplate : pickedTemplate;
  const usingTemplate = Boolean(activeTemplate);

  const clearFetched = () => {
    setFetched(undefined);
    setFetchNotice(undefined);
  };

  const applyTemplate = (choice: ChannelTemplateChoice) => {
    const next = choice.channel;
    setActiveTemplateId(next.id);
    setDraft((previous) => {
      const updated = applyChannelConfigToDraft(previous, next, data.models);
      const nextProvider = next.type === 'subscription' ? (next.subscription?.provider ?? 'openai') : previous.provider;
      const nextMode =
        next.type === 'subscription'
          ? data.subscriptionCapabilities[nextProvider].authKind === 'api_key'
            ? 'import'
            : 'oauth'
          : previous.mode;
      const nextAttachments = sourceAggregate
        ? previous.attachments.map((item) =>
            item.channelId === sourceAggregate.id
              ? { ...item, priority: String(choice.priority), weight: String(choice.weight) }
              : item,
          )
        : previous.attachments;
      return {
        ...updated,
        type: next.type,
        provider: nextProvider,
        mode: nextMode,
        attachments: nextAttachments,
      };
    });
    clearFetched();
    setCredential('');
    setCredentials('');
    setCallback('');
    startOAuth.reset();
  };

  const pickTemplate = (nextId: string) => {
    setPickedTemplateId(nextId);
    if (!nextId) {
      isPublicTouchedRef.current = false;
      setDraft((previous) =>
        previous.type === 'subscription'
          ? resetSubscriptionDraft(previous, previous.provider, data)
          : resetApiDraft(previous),
      );
      clearFetched();
      return;
    }
    const next = reusableTemplates.find((channel) => channel.id === nextId);
    if (!next) return;
    const parentAttachments = aggregates.flatMap((agg) => {
      const member = agg.members.find((item) => item.channelId === next.id);
      return member ? [{ channelId: agg.id, priority: String(member.priority), weight: String(member.weight) }] : [];
    });
    setDraft((previous) => ({
      ...applyChannelConfigToDraft(previous, next, data.models),
      publishMode: parentAttachments.length > 0 ? 'attach' : 'none',
      attachments: parentAttachments,
      isPublic: parentAttachments.length > 0 ? false : next.isPublic,
    }));
    clearFetched();
  };

  const handleTypeChange = (next: ChannelType) => {
    const hadPickedTemplate = Boolean(pickedTemplateId);
    setPickedTemplateId('');
    setDraft((previous) =>
      applyTypeChangeToDraft(previous, next, {
        data,
        hadPickedTemplate,
        isPublicTouched: isPublicTouchedRef.current,
      }),
    );
    clearFetched();
  };

  const handleProviderChange = (next: SubscriptionProvider) => {
    setPickedTemplateId('');
    startOAuth.reset();
    setCredentials('');
    setCallback('');
    isPublicTouchedRef.current = false;
    setDraft((previous) => ({
      ...resetSubscriptionDraft(previous, next, data),
      provider: next,
      mode: data.subscriptionCapabilities[next].authKind === 'api_key' ? 'import' : 'oauth',
    }));
    clearFetched();
  };

  const handleScopesChange = (next: Endpoint[]) => {
    setDraft((previous) => applyScopesChangeToDraft(previous, next, { initial, providerCaps }));
  };

  const fetchOptions = {
    onMutate: () => {
      setFetchNotice(undefined);
    },
    onSuccess: (result: FetchedModels) => {
      const covered = new Set(draft.available.map(effectiveUpstream));
      const freshCount = result.names.filter((item) => !covered.has(item)).length;
      if (freshCount > 0) {
        setFetched({ id: Date.now(), result, open: true });
        return;
      }
      setFetched({ id: Date.now(), result, open: false });
      setFetchNotice(formatUpstreamFetchNotice(result));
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
          setDraft((previous) => ({
            ...previous,
            name: '',
            description: '',
            createAggregate:
              previous.publishMode === 'create'
                ? { ...previous.createAggregate, name: '', description: '' }
                : previous.createAggregate,
          }));
          const createdLabel = result.createdAggregate
            ? `${variables.name} → ${result.createdAggregate.name}`
            : variables.name;
          setCreatedNames((previous) => [...previous, createdLabel]);
          requestAnimationFrame(() => nameInputRef.current?.focus());
          return;
        }
        close();
      },
    }),
  );

  const fetching = fetchModels.isPending || fetchSubscriptionModels.isPending;
  const busy = task.isPending || fetching || startOAuth.isPending || renew.isPending || resetCreditBusy;
  const selectedEndpoints = draft.type === 'aggregate' ? aggregateEndpoints : draft.scopes;
  const supportsResponsesWs =
    (draft.type === 'api' || (draft.type === 'subscription' && providerCaps.supportsResponsesWebSocket)) &&
    draft.scopes.includes('/v1/responses');
  const supportsResponsesCompression =
    (draft.type === 'api' || (draft.type === 'subscription' && providerCaps.supportsResponsesCompression)) &&
    draft.scopes.includes('/v1/responses');
  const auditSummary = formatAuditSummary(draft.samplePercent, draft.dailyFloor);
  const membersError = !draft.members.length
    ? '请选择至少一个子渠道'
    : draft.enabled && (!aggregateModels.length || !aggregateEndpoints.length)
      ? '请选择提供模型和端点的子渠道'
      : undefined;
  const createAggregateModelsError =
    !initial && draft.type !== 'aggregate' && draft.publishMode === 'create' && draft.enabled && !draft.available.length
      ? '同时创建启用的聚合渠道时，请至少添加一个模型'
      : undefined;

  const submitChannel = (nextMode: 'save' | 'continue') => {
    savingModeRef.current = nextMode;
    setSavingMode(nextMode);
    task.mutate(
      buildSaveChannelInput(draft, {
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
      }),
    );
  };

  const dialogTitle = channelFormDialogTitle({ fromTemplate, sourceAggregate, templateChoices });

  return (
    <ChannelDialog
      creating={!initial}
      tabbed={Boolean(initial) || usingTemplate}
      title={dialogTitle}
      close={close}
      enabled={draft.enabled}
      onEnabledChange={(enabled) => patchDraft({ enabled })}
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
                  rows={draft.available}
                  models={data.models}
                  disabled={busy}
                  onAdd={(rows) => {
                    setDraft((previous) => ({ ...previous, available: [...previous.available, ...rows] }));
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
              <ChannelTemplateBanner
                activeTemplate={activeTemplate}
                availableCount={draft.available.length}
                templateChoices={templateChoices}
                busy={busy}
                onSelectTemplate={applyTemplate}
              />
            )}
            <ChannelCreatedBanner createdNames={createdNames} />
            <Grid
              gap="4"
              templateColumns={
                !initial && !fromTemplate ? { base: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' } : undefined
              }
            >
              <FormInput
                ref={nameInputRef}
                label="渠道名称"
                value={draft.name}
                onChange={(e) => patchDraft({ name: e.target.value })}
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
                    value={draft.type}
                    disabled={busy}
                    onChange={handleTypeChange}
                  />
                </Field.Root>
              )}
            </Grid>
            <FormInput
              label="渠道描述（可选）"
              value={draft.description}
              onChange={(e) => patchDraft({ description: e.target.value })}
              maxLength={500}
              placeholder="面向用户的简短说明"
              error={formError(task.error)?.fields.description?.[0]}
            />
            {draft.type === 'aggregate' ? (
              <AggregateChannelSection
                members={draft.members}
                onMembersChange={(members) => patchDraft({ members })}
                channels={data.channels}
                membersError={membersError}
              />
            ) : draft.type === 'subscription' ? (
              <SubscriptionChannelSection
                initialSubscription={initial?.subscription}
                editing={Boolean(initial)}
                fromTemplate={fromTemplate}
                busy={busy}
                provider={draft.provider}
                capabilities={providerCaps}
                onProviderChange={handleProviderChange}
                reusableTemplates={reusableTemplates}
                pickedTemplateId={pickedTemplateId}
                pickedTemplate={pickedTemplate}
                availableCount={draft.available.length}
                onPickTemplate={pickTemplate}
                mode={draft.mode}
                onModeChange={(mode) => patchDraft({ mode })}
                credentials={credentials}
                onCredentialsChange={setCredentials}
                callback={callback}
                onCallbackChange={setCallback}
                oauthUrl={startOAuth.data?.url}
                oauthPending={startOAuth.isPending}
                oauthError={formError(startOAuth.error)?.message}
                onStartOAuth={() => {
                  setCallback('');
                  startOAuth.reset();
                  startOAuth.mutate({ provider: draft.provider });
                }}
              />
            ) : (
              <ApiChannelSection
                editing={Boolean(initial)}
                fromTemplate={fromTemplate}
                busy={busy}
                reusableTemplates={reusableTemplates}
                pickedTemplateId={pickedTemplateId}
                pickedTemplate={pickedTemplate}
                availableCount={draft.available.length}
                onPickTemplate={pickTemplate}
                baseUrl={draft.baseUrl}
                onBaseUrlChange={(baseUrl) => patchDraft({ baseUrl })}
                replacingCredential={replacingCredential}
                onToggleReplaceCredential={() => {
                  setReplacingCredential(!replacingCredential);
                  setCredential('');
                }}
                credential={credential}
                onCredentialChange={setCredential}
              />
            )}
            {draft.type !== 'aggregate' && (
              <ChannelProxyField
                value={draft.proxyUrl}
                onChange={(proxyUrl) => patchDraft({ proxyUrl })}
                error={
                  formError(task.error ?? fetchModels.error ?? fetchSubscriptionModels.error)?.fields.proxyUrl?.[0]
                }
                inheritedFromTemplate={Boolean(usingTemplate && activeTemplate?.proxyUrl)}
              />
            )}
            {!initial && draft.type !== 'aggregate' && (
              <ChannelPublish
                mode={draft.publishMode}
                onModeChange={(next) =>
                  patchDraft({
                    publishMode: next,
                    ...(next === 'attach' || next === 'create' ? { isPublic: false } : {}),
                  })
                }
                aggregates={aggregates}
                attachments={draft.attachments}
                onAttachmentsChange={(attachments) => patchDraft({ attachments })}
                createAggregate={draft.createAggregate}
                onCreateAggregateChange={(createAggregate) => patchDraft({ createAggregate })}
                upstreamName={draft.name}
                existingChannelNames={existingChannelNames}
                disabled={busy}
              />
            )}
            <ChannelEndpointsSection
              type={draft.type}
              fromTemplate={fromTemplate}
              selectedEndpoints={selectedEndpoints}
              scopes={draft.scopes}
              endpointOptions={draft.type === 'subscription' ? data.subscriptionEndpoints[draft.provider] : endpoints}
              onScopesChange={handleScopesChange}
              supportsResponsesWs={supportsResponsesWs}
              responsesWebsocketMode={draft.responsesWebsocketMode}
              onResponsesWebsocketModeChange={(responsesWebsocketMode) => patchDraft({ responsesWebsocketMode })}
              supportsResponsesCompression={supportsResponsesCompression}
              responsesRequestCompression={draft.responsesRequestCompression}
              onResponsesRequestCompressionChange={(responsesRequestCompression) =>
                patchDraft({ responsesRequestCompression })
              }
              busy={busy}
            />
          </Stack>
        ),
        models: (
          <Stack gap="5">
            {draft.type === 'aggregate' && (
              <AggregatePricingSection
                pricingMode={draft.pricingMode}
                onPricingModeChange={(pricingMode) => patchDraft({ pricingMode })}
                passthrough={passthrough}
                disabled={busy}
              />
            )}
            {!passthrough && (
              <ChannelMultiplierField
                overall
                value={draft.multiplier}
                onChange={(multiplier) => patchDraft({ multiplier })}
              />
            )}
            <Box tabIndex={-1} data-channel-error={createAggregateModelsError}>
              <ChannelModels
                derived={draft.type === 'aggregate'}
                editableMultipliers={!passthrough}
                value={draft.type === 'aggregate' ? aggregateModels : draft.available}
                onChange={(available) => patchDraft({ available })}
                models={data.models}
                disabled={busy}
                fetching={fetching}
                onFetch={
                  draft.type === 'subscription' && !providerCaps.supportsModelFetch
                    ? undefined
                    : () =>
                        draft.type === 'subscription'
                          ? fetchSubscriptionModels.mutate({
                              channelId: initial?.id,
                              provider: draft.provider,
                              proxyUrl: proxyInput,
                              credentials: draft.mode === 'import' ? credentials || undefined : undefined,
                              callbackUrl: draft.mode === 'oauth' ? callback || undefined : undefined,
                            })
                          : fetchModels.mutate({
                              id: initial?.id,
                              baseUrl: draft.baseUrl,
                              credential: credential || undefined,
                              proxyUrl: proxyInput,
                            })
                }
                fetchError={formError(fetchModels.error ?? fetchSubscriptionModels.error)?.message}
                fetchNotice={fetchNotice}
                upstreamNames={fetched ? new Set(fetched.result.names) : undefined}
              />
            </Box>
          </Stack>
        ),
        policy: (
          <ChannelPolicySection
            type={draft.type}
            timeout={draft.timeout}
            onTimeoutChange={(timeout) => patchDraft({ timeout })}
            maximum={draft.maximum}
            onMaximumChange={(maximum) => patchDraft({ maximum })}
            channelMaximum={draft.channelMaximum}
            onChannelMaximumChange={(channelMaximum) => patchDraft({ channelMaximum })}
            isPublic={draft.isPublic}
            onIsPublicChange={(isPublic) => {
              isPublicTouchedRef.current = true;
              patchDraft({ isPublic });
            }}
            busy={busy}
            auditSummary={auditSummary}
            samplePercent={draft.samplePercent}
            onSamplePercentChange={(samplePercent) => patchDraft({ samplePercent })}
            samplePpm={samplePpm}
            dailyFloor={draft.dailyFloor}
            onDailyFloorChange={(dailyFloor) => patchDraft({ dailyFloor })}
            includeOutput={draft.includeOutput}
            onIncludeOutputChange={(includeOutput) => patchDraft({ includeOutput })}
          />
        ),
        maintenance: initial?.subscription && providerCaps.supportsTokenRefresh && (
          <SubscriptionAccount
            channel={initial}
            subscription={initial.subscription}
            capabilities={providerCaps}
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

import { Box, Button, Checkbox, Grid, Heading, HStack, Stack, Table, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BadgeCheck, ChevronRight } from 'lucide-react';
import { useState } from 'react';

import { refreshCatalog } from '../lib/cache';
import { formatCount, formError } from '../lib/format';
import {
  buildImportRules,
  convertPrices,
  fetchModelsDev,
  type ImportPreset,
  importPresets,
  type SourceModel,
  suggestedPreset,
} from '../lib/models-dev';
import { minuteText, outputKindLabels } from '../lib/pricing';
import { trpc } from '../lib/trpc';
import { ModelLabel } from './brand-icon';
import { SelectField } from './fields';
import { ErrorText, FormDialog, FormInput, Loading, PageControls, PrimaryButton } from './ui';

type Selection = { source: SourceModel; preset: ImportPreset; imagePrice?: string };
type Result = RouterOutputs['admin']['catalog']['importModels'];
const pageSize = 50;
const priceColumns = [
  ['inputPrice', '输入'],
  ['outputPrice', '输出'],
  ['cacheReadPrice', '缓存读'],
  ['cacheWritePrice', '缓存写'],
] as const;
const priceText = (price: string | null) =>
  price === null ? '—' : price.includes('.') ? price.replace(/0+$/, '').replace(/\.$/, '') : price;

export function ModelImport({
  existingModels,
  close,
  onImported,
}: {
  existingModels: Pick<RouterOutputs['admin']['catalog']['list']['models'][number], 'name' | 'priced'>[];
  close: () => void;
  onImported: (result: Result) => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [search, setSearch] = useState('');
  const [providerId, setProviderId] = useState('');
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<Selection[]>();
  const [rate, setRate] = useState('1');
  const source = useQuery({
    queryKey: ['models-dev', 'v2'],
    queryFn: ({ signal }) => fetchModelsDev(signal),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const wallet = useQuery(trpc.wallet.get.queryOptions());
  const task = useMutation(
    trpc.admin.catalog.importModels.mutationOptions({
      onSuccess: async (result) => {
        await refreshCatalog();
        onImported(result);
        close();
      },
    }),
  );
  const currency = wallet.data?.currency;
  const allModels = source.data ?? [];
  const providers = [
    ...new Map(
      allModels.map((model) => [model.providerId, { id: model.providerId, name: model.providerName }]),
    ).values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const term = search.trim().toLowerCase();
  const existing = new Set(existingModels.map((model) => model.name));
  const unpriced = new Set(existingModels.filter((model) => !model.priced).map((model) => model.name));
  const pricingRank = (name: string) => (unpriced.has(name) ? 0 : existing.has(name) ? 1 : 2);
  const rankedModels = [...allModels].sort(
    (a, b) =>
      pricingRank(a.name) - pricingRank(b.name) ||
      Number(b.official) - Number(a.official) ||
      a.name.localeCompare(b.name) ||
      a.providerName.localeCompare(b.providerName),
  );
  const defaultSources = new Map<string, SourceModel>();
  for (const model of rankedModels) {
    if (unpriced.has(model.name) && !defaultSources.has(model.name)) defaultSources.set(model.name, model);
  }
  const selected: Selection[] =
    selection ??
    [...defaultSources.values()].slice(0, 100).map((model) => ({
      source: model,
      preset: suggestedPreset(model),
    }));
  const filtered = rankedModels.filter(
    (model) =>
      (!providerId || model.providerId === providerId) &&
      `${model.name} ${model.displayName} ${model.providerName}`.toLowerCase().includes(term),
  );
  const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const selectedNames = new Set(selected.map((item) => item.source.name));
  const selectedKeys = new Set(selected.map((item) => item.source.key));

  let preview: { selection: Selection; rules: ReturnType<typeof buildImportRules> }[] = [];
  let previewError: string | undefined;
  if (step === 2) {
    try {
      preview = selected.map((selection) => {
        const prices =
          currency && currency !== 'USD'
            ? convertPrices(selection.source.prices, rate)
            : { ...selection.source.prices };
        if (selection.imagePrice !== undefined) prices.imagePrice = selection.imagePrice || null;
        return { selection, rules: buildImportRules(prices, selection.preset, selection.source.outputKind) };
      });
    } catch (error) {
      previewError = (error as Error).message;
    }
  }

  return (
    <FormDialog open title="从 models.dev 导入模型" onClose={close} busy={task.isPending} size="xl">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (task.isPending) return;
          if (step === 1) {
            if (selected.length) {
              setSelection(selected);
              setStep(2);
            }
            return;
          }
          if (!currency || previewError || !preview.length) return;
          task.mutate({
            models: preview.map(({ selection, rules }) => ({
              model: {
                name: selection.source.name,
                enabled: true,
                outputKind: selection.source.outputKind,
                inputTokenLimit: selection.source.inputTokenLimit ?? undefined,
                outputTokenLimit: selection.source.outputTokenLimit ?? undefined,
              },
              providerId: selection.source.providerId,
              preset: selection.preset,
              rules,
            })),
          });
        }}
      >
        <Stack gap="5" minW="0">
          <HStack gap="2.5" flexWrap="wrap" fontSize="xs">
            <HStack gap="1.5" color={step === 1 ? 'fg' : 'fg.muted'} fontWeight={step === 1 ? '600' : '400'}>
              <Box
                as="span"
                display="inline-flex"
                alignItems="center"
                justifyContent="center"
                boxSize="5"
                borderRadius="full"
                bg={step === 1 ? 'fg' : 'bg.muted'}
                color={step === 1 ? 'bg' : 'fg.muted'}
                fontVariantNumeric="tabular-nums"
              >
                1
              </Box>
              <Text as="span">选择模型</Text>
            </HStack>
            <Box as="span" color="fg.subtle" display="inline-flex" aria-hidden="true">
              <ChevronRight size={14} />
            </Box>
            <HStack gap="1.5" color={step === 2 ? 'fg' : 'fg.muted'} fontWeight={step === 2 ? '600' : '400'}>
              <Box
                as="span"
                display="inline-flex"
                alignItems="center"
                justifyContent="center"
                boxSize="5"
                borderRadius="full"
                bg={step === 2 ? 'fg' : 'bg.muted'}
                color={step === 2 ? 'bg' : 'fg.muted'}
                fontVariantNumeric="tabular-nums"
              >
                2
              </Box>
              <Text as="span">预览定价与预设</Text>
            </HStack>
            <Text color="fg.muted" ms="auto" fontVariantNumeric="tabular-nums">
              已选 {selected.length} / 100
            </Text>
          </HStack>
          {step === 1 ? (
            <>
              <Grid templateColumns={{ base: '1fr', sm: 'minmax(0, 1fr) minmax(0, 1fr)' }} gap="4">
                <FormInput
                  label="搜索模型"
                  value={search}
                  placeholder="模型名称或供应商"
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(0);
                  }}
                />
                <SelectField
                  label="供应商（留空显示全部）"
                  placeholder="全部供应商"
                  clearable
                  value={providerId}
                  options={providers}
                  onChange={(value) => {
                    setProviderId(value);
                    setPage(0);
                  }}
                />
              </Grid>
              <HStack justify="space-between" flexWrap="wrap" gap="2">
                <Text fontSize="xs" color="fg.muted">
                  每个模型可选择一个供应商，同名模型会更新配置。
                </Text>
                <HStack>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={!selected.length}
                    onClick={() => setSelection([])}
                  >
                    清空选择
                  </Button>
                </HStack>
              </HStack>
              {selection === undefined && defaultSources.size > 100 && (
                <Text fontSize="xs" color="fg.muted">
                  匹配 {defaultSources.size} 个未定价模型，本轮默认选中前 100 个。
                </Text>
              )}
              {source.isPending ? (
                <Loading />
              ) : source.error ? (
                <Stack align="start" gap="2">
                  <ErrorText>{source.error.message}</ErrorText>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={source.isFetching}
                    onClick={() => void source.refetch()}
                  >
                    重试
                  </Button>
                </Stack>
              ) : (
                <>
                  <Box maxH="380px" overflow="auto" borderWidth="1px" borderColor="border" borderRadius="lg">
                    <Table.Root size="sm" whiteSpace="nowrap" stickyHeader>
                      <Table.Header>
                        <Table.Row>
                          <Table.ColumnHeader>选择</Table.ColumnHeader>
                          <Table.ColumnHeader>模型</Table.ColumnHeader>
                          <Table.ColumnHeader>供应商</Table.ColumnHeader>
                        </Table.Row>
                      </Table.Header>
                      <Table.Body>
                        {visible.map((model) => {
                          const checked = selectedKeys.has(model.key);
                          const alreadyExists = existing.has(model.name);
                          const otherSource = selectedNames.has(model.name) && !checked;
                          return (
                            <Table.Row key={model.key}>
                              <Table.Cell>
                                <Checkbox.Root
                                  checked={checked}
                                  disabled={otherSource || (!checked && selected.length >= 100)}
                                  onCheckedChange={(event) => {
                                    setSelection((items) =>
                                      event.checked
                                        ? [...(items ?? selected), { source: model, preset: suggestedPreset(model) }]
                                        : (items ?? selected).filter((item) => item.source.key !== model.key),
                                    );
                                  }}
                                >
                                  <Checkbox.HiddenInput aria-label={`选择 ${model.providerName} 的 ${model.name}`} />
                                  <Checkbox.Control />
                                </Checkbox.Root>
                              </Table.Cell>
                              <Table.Cell>
                                <Stack gap="1">
                                  <Text fontSize="sm" fontWeight="500">
                                    <ModelLabel model={model.name} />
                                  </Text>
                                  {model.displayName !== model.name && (
                                    <Text fontSize="xs" color="fg.muted">
                                      {model.displayName}
                                    </Text>
                                  )}
                                  {(alreadyExists || otherSource) && (
                                    <HStack gap="2.5" flexWrap="wrap" fontSize="xs">
                                      {unpriced.has(model.name) && (
                                        <Text as="span" color="fg.warning" fontWeight="500">
                                          未定价
                                        </Text>
                                      )}
                                      {alreadyExists && (
                                        <Text as="span" color="fg.muted">
                                          已有模型
                                        </Text>
                                      )}
                                      {otherSource && (
                                        <Text as="span" color="fg.subtle">
                                          已选其他来源
                                        </Text>
                                      )}
                                    </HStack>
                                  )}
                                </Stack>
                              </Table.Cell>
                              <Table.Cell>
                                <Stack gap="0.5">
                                  <HStack gap="1.5">
                                    <Text fontSize="sm" fontWeight="500">
                                      {model.providerName}
                                    </Text>
                                    {model.official && (
                                      <HStack as="span" gap="0.5" fontSize="xs" color="green.fg">
                                        <BadgeCheck size={12} aria-hidden="true" />
                                        <Text as="span">官方</Text>
                                      </HStack>
                                    )}
                                  </HStack>
                                  <Text fontSize="xs" color="fg.muted">
                                    {outputKindLabels[model.outputKind]}
                                  </Text>
                                </Stack>
                              </Table.Cell>
                            </Table.Row>
                          );
                        })}
                      </Table.Body>
                    </Table.Root>
                    {!visible.length && (
                      <Text p="6" textAlign="center" fontSize="sm" color="fg.muted">
                        没有匹配的模型
                      </Text>
                    )}
                  </Box>
                  <HStack justify="space-between" flexWrap="wrap" gap="3">
                    <Text fontSize="sm" color="fg.muted">
                      共 {filtered.length} 个模型来源
                    </Text>
                    <PageControls page={page} hasMore={(page + 1) * pageSize < filtered.length} onPage={setPage} />
                  </HStack>
                </>
              )}
            </>
          ) : (
            <>
              <Stack gap="2" fontSize="sm" color="fg.muted">
                {selected.some((item) => item.source.outputKind === 'text') && (
                  <>
                    <Text>文本模型的基础价格按每百万 Token 计。缺失的缓存单价保留为空。</Text>
                    <Text>GPT 预设在上下文超过 272k 时，输出按 1.5 倍计价，输入和缓存按 2 倍计价。</Text>
                    <Text>DeepSeek 预设在上海时间工作日 09:00–12:00、14:00–18:00 按 2 倍计价。</Text>
                  </>
                )}
                {selected.some((item) => item.source.outputKind === 'image') && (
                  <Text>图像模型仅在来源明确按张计价时填入单价。</Text>
                )}
                {selected.some((item) => existing.has(item.source.name)) && (
                  <Text>导入会启用同名模型。下方有价格的模型将替换原定价规则。</Text>
                )}
              </Stack>
              <ErrorText>{formError(wallet.error)?.message}</ErrorText>
              {wallet.isPending && <Loading />}
              {currency && currency !== 'USD' && (
                <FormInput
                  label={`USD → ${currency} 换算系数`}
                  value={rate}
                  inputMode="decimal"
                  required
                  disabled={task.isPending}
                  onChange={(event) => setRate(event.target.value)}
                />
              )}
              <ErrorText>{previewError}</ErrorText>
              {selected.map((selection) => {
                const rules = preview.find((item) => item.selection === selection)?.rules;
                return (
                  <Box
                    key={selection.source.key}
                    borderWidth="1px"
                    borderColor="border"
                    borderRadius="lg"
                    p="4"
                    minW="0"
                  >
                    <Stack gap="4">
                      <Stack gap="2">
                        <Heading as="h3" fontSize="md" overflowWrap="anywhere">
                          <ModelLabel model={selection.source.name} />
                        </Heading>
                        <HStack
                          columnGap="4"
                          rowGap="1"
                          flexWrap="wrap"
                          fontSize="xs"
                          color="fg.muted"
                          fontVariantNumeric="tabular-nums"
                        >
                          <Text>{selection.source.providerName}</Text>
                          {existing.has(selection.source.name) && <Text>已有模型</Text>}
                          {selection.source.outputKind === 'text' && (
                            <>
                              <Text>输入容量 {formatCount(selection.source.inputTokenLimit)}</Text>
                              <Text>输出上限 {formatCount(selection.source.outputTokenLimit)}</Text>
                            </>
                          )}
                        </HStack>
                      </Stack>
                      {selection.source.outputKind === 'image' ? (
                        <FormInput
                          label={`每张单价（${currency ?? 'USD'}）`}
                          value={selection.imagePrice ?? rules?.[0]?.imagePrice ?? ''}
                          inputMode="decimal"
                          disabled={task.isPending}
                          helper="留空可只导入模型，已有定价会保留。"
                          onChange={(event) =>
                            setSelection(
                              selected.map((item) =>
                                item.source.key === selection.source.key
                                  ? { ...item, imagePrice: event.target.value }
                                  : item,
                              ),
                            )
                          }
                        />
                      ) : (
                        <Box>
                          <SelectField
                            label={`${selection.source.name} 规则定价预设`}
                            value={selection.preset}
                            disabled={task.isPending}
                            options={Object.entries(importPresets).map(([id, name]) => ({ id, name }))}
                            onChange={(value) => {
                              if (!value || task.isPending) return;
                              task.reset();
                              setSelection((items) =>
                                (items ?? selected).map((item) =>
                                  item.source.key === selection.source.key
                                    ? { ...item, preset: value as ImportPreset }
                                    : item,
                                ),
                              );
                            }}
                          />
                        </Box>
                      )}
                      {selection.source.outputKind === 'text' && rules && (
                        <Box overflowX="auto">
                          <Table.Root size="sm" whiteSpace="nowrap">
                            <Table.Caption textAlign="start" mt="2">
                              {currency ?? 'USD'} / 百万 Token
                            </Table.Caption>
                            <Table.Header>
                              <Table.Row>
                                <Table.ColumnHeader>条件</Table.ColumnHeader>
                                {priceColumns.map(([key, label]) => (
                                  <Table.ColumnHeader key={key}>{label}</Table.ColumnHeader>
                                ))}
                              </Table.Row>
                            </Table.Header>
                            <Table.Body>
                              {rules.map((rule) => (
                                <Table.Row key={rule.label}>
                                  <Table.Cell minW="160px">
                                    <Text fontSize="sm">
                                      {rule.kind === 'default' ? '默认价格（其余情况）' : rule.label}
                                    </Text>
                                    {rule.contextMin !== null && (
                                      <Text fontSize="xs" color="fg.muted" mt="0.5" fontVariantNumeric="tabular-nums">
                                        ≥ {formatCount(rule.contextMin)} Token
                                      </Text>
                                    )}
                                    {rule.startMinute !== null && rule.endMinute !== null && (
                                      <Text fontSize="xs" color="fg.muted" mt="0.5" fontVariantNumeric="tabular-nums">
                                        周一至周五 {minuteText(rule.startMinute)}–{minuteText(rule.endMinute)}
                                      </Text>
                                    )}
                                  </Table.Cell>
                                  {priceColumns.map(([key]) => (
                                    <Table.Cell key={key} fontVariantNumeric="tabular-nums">
                                      {priceText(rule[key])}
                                    </Table.Cell>
                                  ))}
                                </Table.Row>
                              ))}
                            </Table.Body>
                          </Table.Root>
                        </Box>
                      )}
                    </Stack>
                  </Box>
                );
              })}
            </>
          )}
          <ErrorText>{formError(task.error)?.message}</ErrorText>
          <HStack justify="end" gap="3" flexWrap="wrap">
            <Button
              type="button"
              variant="ghost"
              disabled={task.isPending}
              onClick={
                step === 1
                  ? close
                  : () => {
                      task.reset();
                      setStep(1);
                    }
              }
            >
              {step === 1 ? '取消' : '上一步'}
            </Button>
            <PrimaryButton
              type="submit"
              loading={task.isPending}
              disabled={!selected.length || (step === 2 && (!currency || Boolean(previewError)))}
            >
              {step === 1 ? '下一步' : `导入 ${selected.length} 个模型`}
            </PrimaryButton>
          </HStack>
        </Stack>
      </form>
    </FormDialog>
  );
}

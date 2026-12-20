import { Box, Combobox, createListCollection, HStack, Portal, Text } from '@chakra-ui/react';
import { Fragment, useEffect, useMemo, useState } from 'react';

import {
  type AutocompleteEntry,
  type AutocompleteOption,
  buildAutocompleteSuggestions,
  readRecentIds,
  recordRecentId,
  splitHighlightSegments,
} from '../lib/autocomplete';
import { brandColor } from '../lib/theme';

function HighlightedName({ name, ranges }: { name: string; ranges: AutocompleteEntry['ranges'] }) {
  const segments = splitHighlightSegments(name, ranges);
  return (
    <>
      {segments.map((segment) =>
        segment.matched ? (
          <Text as="mark" key={segment.start} bg="transparent" color={brandColor} fontWeight="600">
            {segment.text}
          </Text>
        ) : (
          <Fragment key={segment.start}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * 启发式筛选自动补全：
 * - 空输入聚焦时优先展示最近选择与近期活跃项，避免一次性铺开长列表；
 * - 输入关键词时按前缀、词边界、子串、关键词与模糊子序列排序并高亮命中字符。
 */
export function FilterAutocomplete({
  label,
  placeholder,
  emptyText,
  storageKey,
  value,
  options,
  loading,
  onChange,
}: {
  label: string;
  placeholder: string;
  emptyText: string;
  storageKey: string;
  value: string;
  options: readonly AutocompleteOption[];
  loading?: boolean;
  onChange: (value: string) => void;
}) {
  const selected = useMemo(() => options.find((option) => option.id === value), [options, value]);
  const [inputValue, setInputValue] = useState(() => selected?.name ?? '');
  const [isFiltering, setIsFiltering] = useState(false);
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecentIds(storageKey));

  useEffect(() => {
    setInputValue(value ? (selected?.name ?? '') : '');
    setIsFiltering(false);
  }, [value, selected?.name]);

  const effectiveQuery = isFiltering ? inputValue : '';
  const suggestions = useMemo(
    () =>
      buildAutocompleteSuggestions(options, {
        query: effectiveQuery,
        selectedId: value || undefined,
        recentIds,
      }),
    [options, effectiveQuery, value, recentIds],
  );

  const flatItems = useMemo(
    () => suggestions.groups.flatMap((group) => group.items.map((entry) => entry.item)),
    [suggestions.groups],
  );

  const collection = useMemo(
    () =>
      createListCollection({
        items: flatItems,
        itemToValue: (item) => item.id,
        itemToString: (item) => item.name,
      }),
    [flatItems],
  );

  const effectivePlaceholder = value && !selected ? (loading ? '加载中…' : '已失效') : placeholder;

  const renderEntry = ({ item, ranges }: AutocompleteEntry) => (
    <Combobox.Item key={item.id} item={item} borderRadius="lg" px="2" py="1.5" gap="2">
      <Combobox.ItemText minW="0" truncate>
        <HighlightedName name={item.name} ranges={ranges} />
      </Combobox.ItemText>
      <HStack gap="2" flexShrink="0">
        {item.meta && (
          <Text as="span" fontSize="xs" color="fg.muted">
            {item.meta}
          </Text>
        )}
        <Combobox.ItemIndicator color={brandColor} />
      </HStack>
    </Combobox.Item>
  );

  return (
    <Combobox.Root
      size="sm"
      minW="0"
      collection={collection}
      value={value ? [value] : []}
      inputValue={inputValue}
      openOnClick
      inputBehavior="autohighlight"
      selectionBehavior="replace"
      positioning={{ placement: 'bottom-start', strategy: 'fixed', gutter: 4, shift: 8 }}
      translations={{
        triggerLabel: `展开${label}列表`,
        clearTriggerLabel: `清空${label}筛选`,
      }}
      onInputValueChange={(details) => {
        if (details.reason === 'input-change') {
          setInputValue(details.inputValue);
          setIsFiltering(true);
        } else if (details.reason === 'clear-trigger') {
          setInputValue('');
          setIsFiltering(false);
        } else if (details.reason === 'item-select') {
          setInputValue(details.inputValue);
          setIsFiltering(false);
        } else if (details.reason === 'interact-outside') {
          setInputValue(selected?.name ?? '');
          setIsFiltering(false);
        }
      }}
      onValueChange={(details) => {
        const nextId = details.value[0] ?? '';
        if (nextId) setRecentIds(recordRecentId(storageKey, nextId));
        const nextItem = options.find((option) => option.id === nextId);
        setInputValue(nextItem?.name ?? '');
        setIsFiltering(false);
        if (nextId !== value) onChange(nextId);
      }}
      onOpenChange={(details) => {
        if (!details.open && details.reason !== 'item-select' && details.reason !== 'clear-trigger') {
          setInputValue(selected?.name ?? '');
          setIsFiltering(false);
        }
      }}
    >
      <Combobox.Label>{label}</Combobox.Label>
      <Combobox.Control>
        <Combobox.Input
          bg="bg.panel"
          placeholder={effectivePlaceholder}
          focusRingColor={brandColor}
          autoComplete="off"
          spellCheck={false}
        />
        <Combobox.IndicatorGroup>
          <Combobox.ClearTrigger />
          <Combobox.Trigger />
        </Combobox.IndicatorGroup>
      </Combobox.Control>
      <Portal>
        <Combobox.Positioner>
          <Combobox.Content
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border"
            borderRadius="xl"
            boxShadow="0 8px 24px rgba(0, 0, 0, 0.08)"
            p="1.5"
            minW="min(var(--reference-width), calc(100vw - 24px))"
            w="max-content"
            maxW="min(360px, calc(100vw - 24px))"
            maxH="min(320px, var(--available-height, 320px))"
            overflowY="auto"
          >
            {suggestions.groups.map((group) =>
              group.label ? (
                <Combobox.ItemGroup key={group.id}>
                  <Combobox.ItemGroupLabel fontSize="xs" fontWeight="500" color="fg.muted" px="2" py="1">
                    {group.label}
                  </Combobox.ItemGroupLabel>
                  {group.items.map(renderEntry)}
                </Combobox.ItemGroup>
              ) : (
                <Fragment key={group.id}>{group.items.map(renderEntry)}</Fragment>
              ),
            )}
            <Combobox.Empty fontSize="sm" color="fg.muted" px="2" py="3" textAlign="center">
              {loading ? '加载中…' : emptyText}
            </Combobox.Empty>
            {suggestions.hiddenCount > 0 && (
              <Box
                borderTopWidth="1px"
                borderColor="border.muted"
                mt="1"
                pt="1.5"
                px="2"
                pb="0.5"
                fontSize="xs"
                color="fg.muted"
              >
                {effectiveQuery.trim()
                  ? `已显示前 ${flatItems.length} 项（共匹配 ${suggestions.totalMatched} 项），继续输入以精确筛选`
                  : `共 ${options.length} 项，输入关键词可搜索全部`}
              </Box>
            )}
          </Combobox.Content>
        </Combobox.Positioner>
      </Portal>
    </Combobox.Root>
  );
}

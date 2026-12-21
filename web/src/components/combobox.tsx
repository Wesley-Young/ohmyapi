import { type BoxProps, Combobox, createListCollection, Field, Text } from '@chakra-ui/react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { brandColor } from '../lib/theme';

export type ComboboxOption = {
  id: string;
  name: string;
  description?: string;
  keywords?: readonly string[];
};

export type SelectComboboxProps = {
  label: string;
  value: string;
  options: readonly ComboboxOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  emptyText?: string;
  clearable?: boolean;
  disabled?: boolean;
  required?: boolean;
  invalid?: boolean;
  loading?: boolean;
  hideLabel?: boolean;
  size?: 'xs' | 'sm' | 'md';
  fontFamily?: 'mono';
  labelFontSize?: BoxProps['fontSize'];
  labelColor?: BoxProps['color'];
  maxW?: BoxProps['maxW'];
  helper?: ReactNode;
  error?: string;
};

/** 通用自绘下拉选择框：支持点击展开与输入筛选，弹层限高滚动并适配弹窗与窄屏。 */
export function SelectCombobox({
  label,
  value,
  options,
  onChange,
  placeholder = '请选择',
  emptyText = '没有匹配项',
  clearable = false,
  disabled,
  required,
  invalid,
  loading,
  hideLabel,
  size = 'md',
  fontFamily,
  labelFontSize,
  labelColor,
  maxW,
  helper,
  error,
}: SelectComboboxProps) {
  const selected = useMemo(() => options.find((option) => option.id === value), [options, value]);
  const [inputValue, setInputValue] = useState(() => selected?.name ?? '');
  const [isFiltering, setIsFiltering] = useState(false);

  useEffect(() => {
    setInputValue(value ? (selected?.name ?? '') : '');
    setIsFiltering(false);
  }, [value, selected?.name]);

  const effectiveQuery = isFiltering ? inputValue : '';
  const filteredOptions = useMemo(() => {
    const tokens = effectiveQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return options;
    return options.filter((option) => {
      const haystack = [option.name, option.description, ...(option.keywords ?? [])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [options, effectiveQuery]);

  const collection = useMemo(
    () =>
      createListCollection({
        items: [...filteredOptions],
        itemToValue: (item) => item.id,
        itemToString: (item) => item.name,
      }),
    [filteredOptions],
  );

  const isInvalid = Boolean(invalid || error);
  const effectivePlaceholder = value && !selected ? (loading ? '加载中…' : '已失效') : placeholder;
  const hasFieldWrapper = Boolean(helper || error || required);

  const combobox = (
    <Combobox.Root
      size={size}
      minW="0"
      maxW={hasFieldWrapper ? undefined : maxW}
      collection={collection}
      value={value ? [value] : []}
      inputValue={inputValue}
      disabled={disabled}
      required={required}
      invalid={isInvalid}
      openOnClick
      inputBehavior="autohighlight"
      selectionBehavior="replace"
      positioning={{ placement: 'bottom-start', strategy: 'fixed', gutter: 4, shift: 8 }}
      translations={{
        triggerLabel: `展开${label}列表`,
        clearTriggerLabel: `清空${label}`,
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
        if (!nextId && !clearable) {
          setInputValue(selected?.name ?? '');
          setIsFiltering(false);
          return;
        }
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
      <Combobox.Label srOnly={hideLabel} fontSize={labelFontSize} color={labelColor}>
        {label}
        {required && !hideLabel && <Field.RequiredIndicator />}
      </Combobox.Label>
      <Combobox.Control>
        <Combobox.Input
          bg="bg.panel"
          fontFamily={fontFamily}
          placeholder={effectivePlaceholder}
          focusRingColor={brandColor}
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => {
            if (!isFiltering && event.currentTarget.value) event.currentTarget.select();
          }}
        />
        <Combobox.IndicatorGroup>
          {clearable && <Combobox.ClearTrigger />}
          <Combobox.Trigger />
        </Combobox.IndicatorGroup>
      </Combobox.Control>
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
          maxW="min(max(var(--reference-width), 360px), calc(100vw - 24px))"
          maxH="min(320px, var(--available-height, 320px))"
          overflowY="auto"
        >
          {collection.items.map((item) => (
            <Combobox.Item key={item.id} item={item} borderRadius="lg" px="2" py="1.5" gap="2">
              <Combobox.ItemText minW="0" fontFamily={fontFamily} truncate>
                {item.name}
                {item.description && (
                  <Text as="span" display="block" fontSize="xs" fontFamily="body" color="fg.muted" truncate>
                    {item.description}
                  </Text>
                )}
              </Combobox.ItemText>
              <Combobox.ItemIndicator color={brandColor} flexShrink="0" />
            </Combobox.Item>
          ))}
          <Combobox.Empty fontSize="sm" color="fg.muted" px="2" py="3" textAlign="center">
            {loading ? '加载中…' : emptyText}
          </Combobox.Empty>
        </Combobox.Content>
      </Combobox.Positioner>
    </Combobox.Root>
  );

  if (!hasFieldWrapper) return combobox;

  return (
    <Field.Root required={required} invalid={isInvalid} disabled={disabled} maxW={maxW} minW="0">
      {combobox}
      {error && <Field.ErrorText>{error}</Field.ErrorText>}
      {helper && (
        <Field.HelperText color="fg.muted" whiteSpace="pre-line">
          {helper}
        </Field.HelperText>
      )}
    </Field.Root>
  );
}

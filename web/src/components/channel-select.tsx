import {
  Badge,
  Button,
  Combobox,
  createListCollection,
  HStack,
  Popover,
  Portal,
  Select,
  Spinner,
  Stack,
  Text,
} from '@chakra-ui/react';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useMemo, useRef, useState } from 'react';

import type { ModelVendor } from '../lib/model-brands';
import { brandColor, textColor } from '../lib/theme';
import { ChannelVendorIcon } from './brand-icon';

export type ChannelOption = {
  id: string;
  name: string;
  vendor?: ModelVendor;
  meta?: string;
  unavailable?: boolean;
  description?: string;
};

export function ChannelSelect({
  label,
  value,
  onChange,
  options,
  disabled,
  hideLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: ChannelOption[];
  disabled?: boolean;
  hideLabel?: boolean;
}) {
  const collection = useMemo(
    () =>
      createListCollection({
        items: options,
        itemToValue: (item) => item.id,
        itemToString: (item) => item.name,
      }),
    [options],
  );
  const selected = options.find((option) => option.id === value);
  return (
    <Select.Root
      collection={collection}
      value={value ? [value] : []}
      onValueChange={(e) => onChange(e.value[0] ?? '')}
      disabled={disabled}
      positioning={{ sameWidth: true, strategy: 'fixed' }}
    >
      <Select.HiddenSelect />
      <Select.Label srOnly={hideLabel}>{label}</Select.Label>
      <Select.Control>
        <Select.Trigger>
          <Select.ValueText placeholder="请选择">
            {selected && (
              <HStack gap="2" minW="0">
                <ChannelVendorIcon vendor={selected.vendor} />
                <Text truncate>{selected.name}</Text>
                {selected.unavailable ? (
                  <Badge flexShrink="0" colorPalette="gray">
                    不可用
                  </Badge>
                ) : (
                  selected.meta && (
                    <Text as="span" fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums" flexShrink="0">
                      {selected.meta}
                    </Text>
                  )
                )}
              </HStack>
            )}
          </Select.ValueText>
        </Select.Trigger>
        <Select.IndicatorGroup>
          <Select.Indicator />
        </Select.IndicatorGroup>
      </Select.Control>
      <Select.Positioner>
        <Select.Content maxH="min(320px, var(--available-height))" overflowY="auto">
          {collection.items.map((option) => (
            <Select.Item key={option.id} item={option} gap="3" py="2">
              <ChannelVendorIcon vendor={option.vendor} />
              <Stack gap="0" minW="0" flex="1">
                <Text truncate>{option.name}</Text>
                {option.description && (
                  <Text fontSize="xs" color="fg.muted" truncate>
                    {option.description}
                  </Text>
                )}
              </Stack>
              <HStack gap="2" flexShrink="0">
                {option.unavailable ? (
                  <Badge colorPalette="gray">不可用</Badge>
                ) : (
                  option.meta && (
                    <Text as="span" fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
                      {option.meta}
                    </Text>
                  )
                )}
                <Select.ItemIndicator />
              </HStack>
            </Select.Item>
          ))}
          {!options.length && (
            <Text px="2" py="1.5" fontSize="sm" color="fg.muted">
              暂无可用渠道
            </Text>
          )}
        </Select.Content>
      </Select.Positioner>
    </Select.Root>
  );
}

/** 表格行内可点击的渠道选择器：静态展示当前渠道，点击后弹出可搜索的 Combobox 列表。 */
export function ChannelCombobox({
  ariaLabel,
  value,
  displayName,
  displayVendor,
  options,
  badge,
  dimmed,
  disabled,
  loading,
  saving,
  onChange,
  onOpen,
}: {
  ariaLabel: string;
  value: string;
  displayName?: string;
  displayVendor?: ModelVendor;
  options: readonly ChannelOption[];
  badge?: ReactNode;
  dimmed?: boolean;
  disabled?: boolean;
  loading?: boolean;
  saving?: boolean;
  onChange: (channelId: string) => void;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const filteredOptions = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return options;
    return options.filter((option) => {
      const haystack = [option.name, option.description].filter(Boolean).join(' ').toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [options, query]);

  const collection = useMemo(
    () =>
      createListCollection({
        items: [...filteredOptions],
        itemToValue: (item) => item.id,
        itemToString: (item) => item.name,
      }),
    [filteredOptions],
  );

  const label = displayName ?? '未绑定';

  return (
    <Popover.Root
      open={open && !disabled && !saving}
      onOpenChange={({ open: next }) => {
        setOpen(next);
        if (next) {
          setQuery('');
          onOpen?.();
        }
      }}
      positioning={{ placement: 'bottom-start', strategy: 'fixed', gutter: 4, shift: 8 }}
      initialFocusEl={() => inputRef.current}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          h="auto"
          minH="7"
          minW="0"
          maxW="full"
          px="2"
          py="1"
          ms={{ base: '0', lg: '-2' }}
          gap="2"
          justifyContent="start"
          borderRadius="lg"
          fontWeight="400"
          color={displayName ? (dimmed ? 'fg.muted' : textColor) : 'fg.muted'}
          disabled={disabled || saving}
          aria-label={ariaLabel}
          title={displayName ?? '点击选择渠道'}
          _hover={{ bg: 'bg.muted' }}
          _open={{ bg: 'bg.muted' }}
          _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '2px' }}
        >
          {value && <ChannelVendorIcon vendor={displayVendor} />}
          <Text as="span" fontSize="sm" truncate>
            {label}
          </Text>
          {badge}
          {saving ? (
            <Spinner size="xs" color="fg.muted" flexShrink="0" />
          ) : (
            <ChevronDown size={14} aria-hidden="true" style={{ flexShrink: 0, opacity: 0.6 }} />
          )}
        </Button>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content
            w="min(320px, calc(100vw - 24px))"
            maxH="min(320px, var(--available-height, 320px))"
            display="flex"
            flexDirection="column"
            p="1.5"
            borderRadius="xl"
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border"
            boxShadow="0 8px 24px rgba(0, 0, 0, 0.08)"
            overflow="hidden"
          >
            <Combobox.Root
              open
              disableLayer
              size="sm"
              flex="1"
              minH="0"
              display="flex"
              flexDirection="column"
              gap="1.5"
              collection={collection}
              value={value ? [value] : []}
              inputValue={query}
              inputBehavior="autohighlight"
              selectionBehavior="clear"
              onInputValueChange={({ reason, inputValue }) => {
                if (reason === 'input-change' || reason === 'clear-trigger') setQuery(inputValue);
              }}
              onOpenChange={({ open: next }) => {
                if (!next) setOpen(false);
              }}
              onValueChange={({ value: next }) => {
                const nextId = next[0];
                setOpen(false);
                if (nextId && nextId !== value) onChange(nextId);
              }}
            >
              <Combobox.Control flexShrink="0">
                <Combobox.Input
                  ref={inputRef}
                  bg="bg.panel"
                  placeholder="搜索渠道…"
                  focusRingColor={brandColor}
                  autoComplete="off"
                  spellCheck={false}
                  borderRadius="lg"
                />
              </Combobox.Control>
              <Combobox.Content
                flex="1"
                minH="0"
                overflowY="auto"
                boxShadow="none"
                border="none"
                p="0"
                bg="transparent"
                animation="none"
              >
                {collection.items.map((option) => (
                  <Combobox.Item
                    key={option.id}
                    item={option}
                    borderRadius="lg"
                    px="2"
                    py="1.5"
                    gap="2.5"
                    onClick={() => {
                      if (option.id === value) setOpen(false);
                    }}
                  >
                    <ChannelVendorIcon vendor={option.vendor} />
                    <Stack gap="0" minW="0" flex="1">
                      <Combobox.ItemText minW="0" truncate>
                        {option.name}
                      </Combobox.ItemText>
                      {option.description && (
                        <Text fontSize="xs" color="fg.muted" truncate>
                          {option.description}
                        </Text>
                      )}
                    </Stack>
                    <HStack gap="2" flexShrink="0">
                      {option.meta && (
                        <Text as="span" fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
                          {option.meta}
                        </Text>
                      )}
                      <Combobox.ItemIndicator color={brandColor} />
                    </HStack>
                  </Combobox.Item>
                ))}
                <Combobox.Empty fontSize="sm" color="fg.muted" px="2" py="3" textAlign="center">
                  {loading ? '加载中…' : options.length ? '没有匹配的渠道' : '暂无可用渠道'}
                </Combobox.Empty>
              </Combobox.Content>
            </Combobox.Root>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

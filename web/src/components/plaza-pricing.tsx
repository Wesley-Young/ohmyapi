import { Accordion, Box, Flex, Grid, Heading, HStack, Stack, Table, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { Layers } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';

import {
  type Endpoint,
  type EndpointVendor,
  endpointProtocolNames,
  endpointProtocolShortNames,
  endpointVendors,
} from '../lib/endpoints';
import { compactCount, displayMoney, displayMultiplier, displayRange, formatCount } from '../lib/format';
import { minuteText } from '../lib/pricing';
import { brandColor, textColor } from '../lib/theme';
import { ModelLabel, ProtocolIcon } from './brand-icon';
import { Tooltip } from './icon-button';

type Model = RouterOutputs['modelPlaza']['models'][number];
type Rule = Model['channels'][number]['rules'][number];
const categories = [
  ['imagePrice', '图像 / 张'],
  ['inputPrice', '输入'],
  ['outputPrice', '输出'],
  ['cacheReadPrice', '缓存读取'],
  ['cacheWritePrice', '缓存写入'],
  ['webSearchPrice', '搜索 / 千次'],
  ['webSearchPreviewPrice', '预览搜索 / 千次'],
] as const;

function Price({
  value,
  maximum,
  symbol,
}: {
  value: string | null | undefined;
  maximum?: string | null;
  symbol: string;
}) {
  return (
    <Text as="span" fontFamily="mono" fontVariantNumeric="tabular-nums" color={value == null ? 'fg.subtle' : undefined}>
      {value == null ? '—' : `${symbol}${maximum == null ? displayMoney(value) : displayRange(value, maximum)}`}
    </Text>
  );
}

function PricePair({
  kind,
  rule,
  maximum,
  symbol,
}: {
  kind: 'tokens' | 'cache';
  rule?: Rule | null;
  maximum?: Rule['maximum'];
  symbol: string;
}) {
  const [first, second] =
    kind === 'tokens' ? (['inputPrice', 'outputPrice'] as const) : (['cacheReadPrice', 'cacheWritePrice'] as const);
  return (
    <HStack
      as="span"
      gap="2"
      fontSize="sm"
      flexWrap="wrap"
      rowGap="0"
      overflowWrap="anywhere"
      aria-label={kind === 'tokens' ? '输入 / 输出价格' : '缓存读取 / 缓存写入价格'}
    >
      <Price value={rule?.[first]} maximum={maximum?.[first]} symbol={symbol} />
      <Text as="span" color="fg.subtle" aria-hidden="true">
        /
      </Text>
      <Price value={rule?.[second]} maximum={maximum?.[second]} symbol={symbol} />
    </HStack>
  );
}

const priceColumns = {
  text: 'minmax(0, 1.2fr) repeat(2, minmax(0, 1fr)) 1rem',
  image: 'minmax(0, 1.2fr) minmax(0, 1fr) 1rem',
} satisfies Record<Model['outputKind'], string>;

export function PlazaPriceTables<T>({
  entries,
  outputKind,
  children,
}: {
  entries: T[];
  outputKind: (entry: T) => Model['outputKind'];
  children: (entry: T) => ReactNode;
}) {
  return (
    <Stack gap="6" minW="0">
      {(['text', 'image'] as const).map((kind) => {
        const rows = entries.filter((entry) => outputKind(entry) === kind);
        if (!rows.length) return null;
        const title = kind === 'text' ? '文本模型' : '图像模型';
        return (
          <Stack key={kind} as="section" aria-label={title} gap="2" minW="0">
            <Heading as="h2" size="sm">
              {title}
            </Heading>
            <Accordion.Root collapsible lazyMount unmountOnExit minW="0">
              <Grid
                hideBelow="md"
                templateColumns={priceColumns[kind]}
                gap="3"
                px="3"
                py="2"
                borderBottomWidth="1px"
                borderColor="border"
                fontSize="xs"
                fontWeight="500"
                color="fg.muted"
              >
                <Text>模型</Text>
                <Text>{kind === 'text' ? '输入 / 输出' : '每张单价'}</Text>
                {kind === 'text' && <Text>缓存读取 / 缓存写入</Text>}
              </Grid>
              {rows.map(children)}
            </Accordion.Root>
          </Stack>
        );
      })}
    </Stack>
  );
}

export function PlazaPriceRow({
  model,
  rule,
  maximum,
  symbol,
  dynamic,
  children,
}: {
  model: Model;
  rule: Rule | null | undefined;
  maximum?: Rule['maximum'];
  symbol: string;
  dynamic?: boolean;
  children: ReactNode;
}) {
  return (
    <Accordion.Item
      value={model.id}
      position="relative"
      borderBottomColor="border.muted"
      transition="border-color 0.15s ease"
      _first={{ borderTopWidth: { base: '1px', md: '0' }, borderTopColor: 'border.muted' }}
      _open={{ borderBottomColor: 'border' }}
      css={{
        '&[data-state="open"]::before': {
          content: '""',
          position: 'absolute',
          left: '0',
          top: '0',
          bottom: '0',
          width: '2px',
          backgroundColor: brandColor,
          zIndex: 1,
          pointerEvents: 'none',
        },
        '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
      }}
    >
      <Accordion.ItemTrigger
        display="grid"
        gridTemplateColumns={{ base: 'minmax(0, 1fr) 1rem', md: priceColumns[model.outputKind] }}
        gap="3"
        px="3"
        py="3"
        borderRadius="0"
        fontWeight="normal"
        cursor="pointer"
        transition="background-color 0.15s ease"
        _hover={{ bg: 'bg.subtle' }}
        _open={{ bg: 'bg.panel', _hover: { bg: 'bg.subtle' } }}
        _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '-2px' }}
        css={{
          '&[data-state="open"] [data-model-name]': { fontWeight: '600' },
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
        }}
      >
        <ModelLabel
          data-model-name=""
          model={model.name}
          size={14}
          fontSize="sm"
          fontWeight="500"
          color={textColor}
          gridColumn={{ base: '1', md: 'auto' }}
          overflowWrap="anywhere"
        />
        {model.outputKind === 'image' && (
          <HStack
            as="span"
            gridColumn={{ base: '1 / -1', md: 'auto' }}
            fontSize="sm"
            minW="0"
            flexWrap="wrap"
            overflowWrap="anywhere"
          >
            <Text as="span">
              <Price value={rule?.imagePrice} maximum={maximum?.imagePrice} symbol={symbol} /> / 张
            </Text>
            {dynamic && (
              <HStack as="span" gap="1" fontSize="xs" color="fg.muted">
                <Layers size={12} aria-hidden="true" />
                <Text as="span">动态计费</Text>
              </HStack>
            )}
          </HStack>
        )}
        {model.outputKind === 'text' &&
          (['tokens', 'cache'] as const).map((kind) => (
            <HStack key={kind} as="span" minW="0" alignItems="center" gridColumn={{ base: '1 / -1', md: 'auto' }}>
              <Text as="span" hideFrom="md" fontSize="xs" color="fg.muted">
                {kind === 'tokens' ? '输入 / 输出' : '缓存读取 / 缓存写入'}
              </Text>
              <PricePair kind={kind} rule={rule} maximum={maximum} symbol={symbol} />
              {dynamic && kind === 'tokens' && (
                <HStack as="span" gap="1" fontSize="xs" color="fg.muted">
                  <Layers size={12} aria-hidden="true" />
                  <Text as="span">动态计费</Text>
                </HStack>
              )}
            </HStack>
          ))}
        <Accordion.ItemIndicator
          gridColumn="-2"
          gridRow="1"
          color="fg.subtle"
          _open={{ color: brandColor }}
          css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
        />
      </Accordion.ItemTrigger>
      <Accordion.ItemContent
        borderRadius="0"
        bg="bg.subtle"
        borderTopWidth="1px"
        borderTopColor="border"
        boxShadow="inset 0 2px 4px -2px rgb(0 0 0 / 0.04)"
        css={{ '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }}
      >
        <Accordion.ItemBody px={{ base: '3.5', md: '5' }} py="4" minW="0">
          {children}
        </Accordion.ItemBody>
      </Accordion.ItemContent>
    </Accordion.Item>
  );
}

/** 按协议家族聚合端点，避免多个灰色 badge 重复罗列厂商名。 */
export function PlazaProtocols({ endpoints, size = 'sm' }: { endpoints: Endpoint[]; size?: 'xs' | 'sm' }) {
  const groups = new Map<EndpointVendor, Endpoint[]>();
  for (const endpoint of endpoints) {
    const vendor = endpointVendors[endpoint];
    const existing = groups.get(vendor);
    if (!existing) groups.set(vendor, [endpoint]);
    else if (!existing.includes(endpoint)) existing.push(endpoint);
  }
  if (!groups.size) return null;
  const iconSize = size === 'xs' ? 12 : 13;
  return (
    <HStack flexWrap="wrap" columnGap="4" rowGap="1.5">
      {[...groups.entries()].map(([vendor, items]) => (
        <HStack key={vendor} gap="1.5" align="center" fontSize={size === 'xs' ? 'xs' : 'sm'} color={textColor}>
          <ProtocolIcon vendor={vendor} size={iconSize} />
          <HStack as="span" gap="1" flexWrap="wrap" minW="0">
            {items.map((endpoint, index) => (
              <Fragment key={endpoint}>
                {index > 0 && (
                  <Text as="span" color="fg.subtle" aria-hidden="true">
                    /
                  </Text>
                )}
                <Tooltip content={`${endpointProtocolNames[endpoint]} (${endpoint})`}>
                  <Text
                    as="span"
                    tabIndex={0}
                    borderRadius="sm"
                    cursor="default"
                    _hover={{ color: brandColor }}
                    _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '2px' }}
                  >
                    {endpointProtocolShortNames[endpoint]}
                  </Text>
                </Tooltip>
              </Fragment>
            ))}
          </HStack>
        </HStack>
      ))}
    </HStack>
  );
}

/** 展开区顶部的模型元信息：上标签下数值的无边框轻量排版，替代逐个罗列的 chip。 */
export function PlazaModelMeta({
  multiplier,
  inputTokenLimit,
  outputTokenLimit,
  endpoints,
}: {
  multiplier?: { min: string; max?: string };
  inputTokenLimit?: number | null;
  outputTokenLimit?: number | null;
  endpoints?: Endpoint[];
}) {
  const hasLimits = inputTokenLimit != null && outputTokenLimit != null;
  if (!multiplier && !hasLimits && !endpoints?.length) return null;
  return (
    <Flex flexWrap="wrap" columnGap={{ base: '6', md: '8' }} rowGap="3" align="start">
      {multiplier && (
        <Stack gap="0.5">
          <Text fontSize="xs" color="fg.muted">
            倍率
          </Text>
          <Text fontSize="sm" fontFamily="mono" fontWeight="600" fontVariantNumeric="tabular-nums" color={textColor}>
            {displayMultiplier(multiplier.min, multiplier.max)}
          </Text>
        </Stack>
      )}
      {hasLimits && (
        <>
          <Stack gap="0.5">
            <Text fontSize="xs" color="fg.muted">
              输入上限
            </Text>
            <Tooltip content={`输入上限 ${formatCount(inputTokenLimit)} Token`}>
              <Text
                tabIndex={0}
                display="inline-flex"
                alignItems="baseline"
                gap="1"
                fontSize="sm"
                fontWeight="600"
                fontVariantNumeric="tabular-nums"
                color={textColor}
                borderRadius="sm"
                cursor="default"
                _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '2px' }}
              >
                {compactCount(inputTokenLimit)}
                <Text as="span" fontSize="xs" fontWeight="400" color="fg.muted">
                  Token
                </Text>
              </Text>
            </Tooltip>
          </Stack>
          <Stack gap="0.5">
            <Text fontSize="xs" color="fg.muted">
              输出上限
            </Text>
            <Tooltip content={`输出上限 ${formatCount(outputTokenLimit)} Token`}>
              <Text
                tabIndex={0}
                display="inline-flex"
                alignItems="baseline"
                gap="1"
                fontSize="sm"
                fontWeight="600"
                fontVariantNumeric="tabular-nums"
                color={textColor}
                borderRadius="sm"
                cursor="default"
                _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '2px' }}
              >
                {compactCount(outputTokenLimit)}
                <Text as="span" fontSize="xs" fontWeight="400" color="fg.muted">
                  Token
                </Text>
              </Text>
            </Tooltip>
          </Stack>
        </>
      )}
      {endpoints && endpoints.length > 0 && (
        <Stack gap="0.5">
          <Text fontSize="xs" color="fg.muted">
            支持协议
          </Text>
          <PlazaProtocols endpoints={endpoints} />
        </Stack>
      )}
    </Flex>
  );
}

function RuleConditions({ rule }: { rule: Rule }) {
  return (
    <Stack gap="1">
      <HStack flexWrap="wrap">
        <Text fontWeight="500" color={textColor}>
          {rule.label}
        </Text>
      </HStack>
      {rule.contextMin !== null && (
        <Text fontSize="xs" color="fg.muted">
          上下文 [{rule.contextMin}, {rule.contextMax ?? '∞'}) Token
        </Text>
      )}
      {rule.weekdaysMask !== null && (
        <Text fontSize="xs" color="fg.muted">
          {['一', '二', '三', '四', '五', '六', '日']
            .filter((_, i) => (rule.weekdaysMask ?? 0) & (1 << i))
            .map((day) => `周${day}`)
            .join('、')}{' '}
          {minuteText(rule.startMinute ?? 0)}–{minuteText(rule.endMinute ?? 0)}（上海时间）
        </Text>
      )}
    </Stack>
  );
}

export function PlazaRules({
  rules,
  symbol,
  outputKind,
  embedded = false,
}: {
  rules: Rule[];
  symbol: string;
  outputKind: Model['outputKind'];
  /** 已位于独立卡片容器内时设为 true，避免重复描边。 */
  embedded?: boolean;
}) {
  const visibleCategories = categories.filter(([key]) => (key === 'imagePrice') === (outputKind === 'image'));
  if (!rules.length) {
    return (
      <Text fontSize="sm" color="fg.muted" px={embedded ? '4' : undefined} py={embedded ? '3' : undefined}>
        尚未配置价格
      </Text>
    );
  }
  const table = (
    <Box overflowX="auto">
      <Table.Root size="sm" whiteSpace="nowrap">
        <Table.Header>
          <Table.Row bg="bg.subtle">
            <Table.ColumnHeader
              fontSize="xs"
              fontWeight="500"
              color="fg.muted"
              py="2"
              px="3.5"
              borderBottomColor="border.muted"
            >
              规则
            </Table.ColumnHeader>
            {visibleCategories.map(([key, label]) => (
              <Table.ColumnHeader
                key={key}
                fontSize="xs"
                fontWeight="500"
                color="fg.muted"
                py="2"
                px="3.5"
                borderBottomColor="border.muted"
              >
                {label}
              </Table.ColumnHeader>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rules.map((rule) => (
            <Table.Row key={rule.id} bg="bg.panel" _last={{ '& td': { borderBottomWidth: '0' } }}>
              <Table.Cell minW="180px" py="2.5" px="3.5" borderBottomColor="border.muted">
                <RuleConditions rule={rule} />
              </Table.Cell>
              {visibleCategories.map(([key]) => (
                <Table.Cell key={key} py="2.5" px="3.5" borderBottomColor="border.muted">
                  <Price value={rule[key]} maximum={rule.maximum[key]} symbol={symbol} />
                </Table.Cell>
              ))}
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Box>
  );
  if (embedded) return table;
  return (
    <Box bg="bg.panel" borderWidth="1px" borderColor="border" borderRadius="lg" overflow="hidden">
      {table}
    </Box>
  );
}

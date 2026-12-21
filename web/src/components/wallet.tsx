import { Box, Grid, Heading, HStack, Link, Stack, Table, Text } from '@chakra-ui/react';
import type { RouterInputs, RouterOutputs } from '@ohmyapi/daemon/trpc';
import { CreditCard } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router';

import { displayMoney, isZeroMoney, localDate } from '../lib/format';
import { brandColor } from '../lib/theme';
import { Panel } from './ui';
import { type ViewOption, ViewSwitch } from './view-switch';

type Output = RouterOutputs;
export type LedgerFilter = NonNullable<RouterInputs['admin']['wallet']['ledger']['filter']>;

const ledgerFilterLabels = {
  all: '全部',
  manual: '充值 / 人工',
} satisfies Record<LedgerFilter, string>;

const ledgerFilterItems: readonly ViewOption<LedgerFilter>[] = [
  { value: 'all', label: ledgerFilterLabels.all },
  { value: 'manual', label: ledgerFilterLabels.manual },
];

export function LedgerFilterSwitch({
  value,
  onChange,
  disabled,
}: {
  value: LedgerFilter;
  onChange: (value: LedgerFilter) => void;
  disabled?: boolean;
}) {
  return (
    <ViewSwitch label="筛选流水来源" items={ledgerFilterItems} value={value} onChange={onChange} disabled={disabled} />
  );
}

export function WalletSummary({
  wallet,
  availableAction,
}: {
  wallet: Output['wallet']['get'];
  availableAction?: ReactNode;
}) {
  // 冻结金额只来自早期请求的预占，为零时不展示。
  const cards = [
    {
      label: '可用余额',
      value: wallet.available,
      note: wallet.allowOverdraft ? (
        <HStack gap="1" fontSize="xs" color="fg.muted">
          <CreditCard size={12} aria-hidden="true" />
          <Text as="span">允许透支</Text>
        </HStack>
      ) : undefined,
      action: availableAction,
    },
    { label: '总余额', value: wallet.balance },
    ...(isZeroMoney(wallet.reserved) ? [] : [{ label: '冻结金额', value: wallet.reserved }]),
  ];
  return (
    <Grid templateColumns={{ base: '1fr', sm: `repeat(${cards.length}, 1fr)` }} gap="4">
      {cards.map(({ label, value, note, action }) => (
        <Panel key={label}>
          <Stack gap="3">
            <HStack justify="space-between" gap="2">
              <HStack gap="2" flexWrap="wrap">
                <Text fontSize="sm" color="fg.muted">
                  {label}
                </Text>
                {note}
              </HStack>
              {action}
            </HStack>
            <Heading
              fontSize="26px"
              fontWeight="600"
              letterSpacing="-0.03em"
              overflowWrap="anywhere"
              fontVariantNumeric="tabular-nums"
            >
              {displayMoney(value)}{' '}
              <Text as="span" fontSize="sm" fontWeight="400" color="fg.muted">
                {wallet.currency}
              </Text>
            </Heading>
          </Stack>
        </Panel>
      ))}
    </Grid>
  );
}
const kinds = {
  adjustment: '余额调整',
  reserve: '预占',
  settlement: '消费',
  release: '释放',
  correction: '修正',
} satisfies Record<Output['wallet']['ledger']['items'][number]['kind'], string>;

export function Ledger({ items, empty = '暂无流水' }: { items: Output['wallet']['ledger']['items']; empty?: string }) {
  const holds = items.some((item) => !isZeroMoney(item.reservedAmount));
  if (!items.length)
    return (
      <Text py="8" color="fg.muted" fontSize="sm">
        {empty}
      </Text>
    );
  return (
    <Box overflowX="auto">
      <Table.Root size="sm" whiteSpace="nowrap">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeader>时间</Table.ColumnHeader>
            <Table.ColumnHeader>类型</Table.ColumnHeader>
            <Table.ColumnHeader textAlign="end">余额变化</Table.ColumnHeader>
            {holds && <Table.ColumnHeader textAlign="end">冻结变化</Table.ColumnHeader>}
            <Table.ColumnHeader textAlign="end">余额</Table.ColumnHeader>
            <Table.ColumnHeader>原因</Table.ColumnHeader>
            <Table.ColumnHeader>操作人</Table.ColumnHeader>
            <Table.ColumnHeader>请求</Table.ColumnHeader>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {items.map((item) => (
            <Table.Row key={item.id}>
              <Table.Cell>{localDate(item.createdAt)}</Table.Cell>
              <Table.Cell>{kinds[item.kind]}</Table.Cell>
              <Table.Cell textAlign="end" fontVariantNumeric="tabular-nums">
                {displayMoney(item.amount)}
              </Table.Cell>
              {holds && (
                <Table.Cell textAlign="end" fontVariantNumeric="tabular-nums">
                  {displayMoney(item.reservedAmount)}
                </Table.Cell>
              )}
              <Table.Cell textAlign="end" fontVariantNumeric="tabular-nums">
                {displayMoney(item.balanceAfter)}
              </Table.Cell>
              <Table.Cell minW="150px" maxW="340px" whiteSpace="normal" overflowWrap="anywhere">
                {item.reason || '—'}
              </Table.Cell>
              <Table.Cell>{item.actorName ?? '系统'}</Table.Cell>
              <Table.Cell>
                {item.requestId && (
                  <Link asChild color={brandColor} fontSize="xs">
                    <RouterLink to={`/console/requests?request=${item.requestId}`}>
                      {item.requestId.slice(0, 8)}
                    </RouterLink>
                  </Link>
                )}
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Box>
  );
}

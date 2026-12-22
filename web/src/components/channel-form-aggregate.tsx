import { Box, Field, HStack, Text } from '@chakra-ui/react';

import { type Endpoint, endpointProtocolNames } from '../lib/endpoints';
import { AggregateMembers } from './aggregate-members';
import type { CatalogChannelItem } from './channel-form-state';
import { ViewSwitch } from './view-switch';

/** 聚合渠道子渠道编排区块，保留表单校验焦点定位标记。 */
export function AggregateChannelSection({
  members,
  onMembersChange,
  channels,
  membersError,
}: {
  members: CatalogChannelItem['members'];
  onMembersChange: (members: CatalogChannelItem['members']) => void;
  channels: CatalogChannelItem[];
  membersError?: string;
}) {
  return (
    <Box tabIndex={-1} data-channel-error={membersError}>
      <AggregateMembers value={members} onChange={onMembersChange} channels={channels} />
    </Box>
  );
}

/** 聚合渠道从子渠道继承的只读端点列表。 */
export function AggregateEndpointsList({ endpoints }: { endpoints: readonly Endpoint[] }) {
  return (
    <HStack columnGap="3.5" rowGap="1.5" flexWrap="wrap">
      {endpoints.map((ep) => (
        <Text key={ep} fontSize="sm" color="fg.muted" title={ep}>
          {endpointProtocolNames[ep]}
        </Text>
      ))}
      {!endpoints.length && (
        <Text fontSize="sm" color="fg.muted">
          请先选择提供端点的子渠道。
        </Text>
      )}
    </HStack>
  );
}

/** 聚合渠道计费模式选择区块（统一倍率 vs 透传倍率）。 */
export function AggregatePricingSection({
  pricingMode,
  onPricingModeChange,
  passthrough,
  disabled,
}: {
  pricingMode: CatalogChannelItem['pricingMode'];
  onPricingModeChange: (mode: CatalogChannelItem['pricingMode']) => void;
  passthrough: boolean;
  disabled: boolean;
}) {
  return (
    <Field.Root>
      <Field.Label>计费模式</Field.Label>
      <ViewSwitch
        label="计费模式"
        value={pricingMode}
        onChange={onPricingModeChange}
        disabled={disabled}
        items={[
          { value: 'unified', label: '统一倍率' },
          { value: 'passthrough', label: '透传倍率' },
        ]}
      />
      <Field.HelperText>{passthrough ? '使用实际承接请求的子渠道倍率。' : '使用聚合渠道设置的倍率。'}</Field.HelperText>
    </Field.Root>
  );
}

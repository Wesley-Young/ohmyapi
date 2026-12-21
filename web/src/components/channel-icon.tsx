import { Box } from '@chakra-ui/react';
import { Layers, Plug } from 'lucide-react';

import type { ChannelHealthSummary } from '../lib/channel-health';
import { type CatalogChannel, type ChannelStatus, channelStatus } from '../lib/channels';
import { ProviderIcon } from './brand-icon';

export function StatusDot({ color, ring }: { color: string; ring: string }) {
  return <Box boxSize="2.5" flexShrink="0" borderRadius="full" bg={color} borderWidth="2px" borderColor={ring} />;
}

/** 渠道类型图标（不含状态点），用于已有独立状态列的视图。 */
export function ChannelTypeIcon({ channel: c }: { channel: CatalogChannel }) {
  return (
    <Box color="fg.muted" display="flex" flexShrink="0" aria-hidden="true">
      {c.subscription ? (
        <ProviderIcon provider={c.subscription.provider} />
      ) : c.type === 'aggregate' ? (
        <Layers size={16} aria-hidden="true" />
      ) : (
        <Plug size={16} aria-hidden="true" />
      )}
    </Box>
  );
}

/** 渠道类型图标，右下角的状态点表示健康状态。 */
export function ChannelIcon({
  channel: c,
  health,
  ring = 'bg.panel',
  status: statusOverride,
}: {
  channel: CatalogChannel;
  health?: ChannelHealthSummary;
  ring?: string;
  status?: ChannelStatus;
}) {
  const status = statusOverride ?? channelStatus(c, health);
  return (
    <Box
      position="relative"
      color="fg.muted"
      display="flex"
      flexShrink="0"
      role="img"
      aria-label={status.label}
      title={status.label}
    >
      <ChannelTypeIcon channel={c} />
      <Box position="absolute" right="-3px" bottom="-3px">
        <StatusDot color={status.color} ring={ring} />
      </Box>
    </Box>
  );
}

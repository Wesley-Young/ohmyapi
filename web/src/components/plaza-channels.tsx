import { Box, Button, Flex, Grid, Heading, HStack, Stack, Text } from '@chakra-ui/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { useState } from 'react';

import { compareUserChannels } from '../lib/channels';
import { displayMultiplier } from '../lib/format';
import type { ModelVendor } from '../lib/model-brands';
import { textColor } from '../lib/theme';
import { ChannelVendorIcon } from './brand-icon';
import { ChannelSelect } from './channel-select';
import { PlazaModelMeta, PlazaPriceRow, PlazaPriceTables, PlazaRules } from './plaza-pricing';

type Model = RouterOutputs['modelPlaza']['models'][number];
type Offer = Model['channels'][number];
type Channel = Pick<Offer, 'id' | 'name' | 'description' | 'isPublic' | 'multiplier' | 'maxMultiplier'> & {
  entries: { model: Model; offer: Offer }[];
};

function groupByChannel(models: Model[]) {
  const channels = new Map<string, Channel>();
  for (const model of models) {
    for (const offer of model.channels) {
      const passthrough = offer.pricingMode === 'passthrough';
      let channel = channels.get(offer.id);
      if (!channel) {
        channel = {
          id: offer.id,
          name: offer.name,
          description: offer.description,
          isPublic: offer.isPublic,
          multiplier: passthrough ? offer.multiplier : offer.channelMultiplier,
          maxMultiplier: passthrough ? offer.maxMultiplier : offer.channelMultiplier,
          entries: [],
        };
        channels.set(offer.id, channel);
      } else if (passthrough) {
        if (Number(offer.multiplier) < Number(channel.multiplier)) channel.multiplier = offer.multiplier;
        if (Number(offer.maxMultiplier) > Number(channel.maxMultiplier)) channel.maxMultiplier = offer.maxMultiplier;
      }
      channel.entries.push({ model, offer });
    }
  }
  return [...channels.values()].sort(compareUserChannels);
}

function ChannelPrices({ channel, symbol }: { channel: Channel; symbol: string }) {
  return (
    <PlazaPriceTables entries={channel.entries} outputKind={({ model }) => model.outputKind}>
      {({ model, offer }) => {
        const rule = offer.rules.find((item) => item.kind === 'default');
        return (
          <PlazaPriceRow
            key={model.id}
            model={model}
            rule={rule}
            maximum={rule?.maximum}
            symbol={symbol}
            dynamic={offer.rules.some((item) => item.kind !== 'default')}
          >
            <Stack gap="4">
              <PlazaModelMeta
                multiplier={{ min: offer.multiplier, max: offer.maxMultiplier }}
                inputTokenLimit={model.outputKind === 'text' ? model.inputTokenLimit : undefined}
                outputTokenLimit={model.outputKind === 'text' ? model.outputTokenLimit : undefined}
                endpoints={offer.endpoints}
              />
              {offer.multiplier !== offer.maxMultiplier && (
                <Text fontSize="xs" color="fg.muted">
                  价格区间已包含渠道倍率，实际价格取决于本次请求的适用倍率。
                </Text>
              )}
              <PlazaRules outputKind={model.outputKind} rules={offer.rules} symbol={symbol} />
            </Stack>
          </PlazaPriceRow>
        );
      }}
    </PlazaPriceTables>
  );
}

export function PlazaChannels({
  models,
  symbol,
  vendors,
}: {
  models: Model[];
  symbol: string;
  vendors?: ReadonlyMap<string, ModelVendor | undefined>;
}) {
  const channels = groupByChannel(models);
  const [selectedId, setSelectedId] = useState<string>();
  const selected = channels.find((channel) => channel.id === selectedId) ?? channels[0];
  if (!selected)
    return (
      <Text color="fg.muted" fontSize="sm">
        暂无可用渠道。
      </Text>
    );
  return (
    <Grid
      templateColumns={{ base: 'minmax(0, 1fr)', lg: '240px minmax(0, 1fr)' }}
      gap={{ base: '5', md: '7' }}
      alignItems="start"
    >
      <Stack
        as="section"
        aria-label="渠道目录"
        gap="3"
        minW="0"
        borderWidth="1px"
        borderColor="border"
        borderRadius="xl"
        p="2"
      >
        <Heading as="h2" size="sm" px="3" pt="1">
          可用渠道{' '}
          <Text as="span" color="fg.muted" fontWeight="400">
            ({channels.length})
          </Text>
        </Heading>
        <Box hideFrom="lg">
          <ChannelSelect
            label="选择渠道"
            hideLabel
            value={selected.id}
            onChange={setSelectedId}
            options={channels.map((channel) => ({
              id: channel.id,
              name: channel.name,
              vendor: vendors?.get(channel.id),
              description: channel.description ?? undefined,
              meta: displayMultiplier(channel.multiplier, channel.maxMultiplier),
            }))}
          />
        </Box>
        <Stack hideBelow="lg" gap="1">
          {channels.map((channel) => (
            <Button
              key={channel.id}
              variant="ghost"
              size="sm"
              justifyContent="space-between"
              h="auto"
              minH="10"
              py="2"
              whiteSpace="normal"
              textAlign="start"
              aria-pressed={channel.id === selected.id}
              _pressed={{ bg: 'bg.muted' }}
              bg={channel.id === selected.id ? 'bg.muted' : undefined}
              onClick={() => setSelectedId(channel.id)}
            >
              <HStack as="span" minW="0" gap="2">
                <ChannelVendorIcon vendor={vendors?.get(channel.id)} />
                <Text as="span" overflowWrap="anywhere">
                  {channel.name}
                </Text>
              </HStack>
              <Text as="span" color="fg.muted" fontVariantNumeric="tabular-nums" textAlign="end">
                {displayMultiplier(channel.multiplier, channel.maxMultiplier)}
              </Text>
            </Button>
          ))}
        </Stack>
      </Stack>
      <Box minW="0" borderWidth="1px" borderColor="border" borderRadius="xl" p={{ base: '5', md: '6' }}>
        <Stack gap="5">
          <Stack gap="2" pb="4" borderBottomWidth="1px" borderColor="border.muted">
            <Flex align="center" justify="space-between" gap="3" flexWrap="wrap">
              <HStack gap="2" minW="0">
                <ChannelVendorIcon vendor={vendors?.get(selected.id)} />
                <Heading as="h2" fontSize="md" fontWeight="600" color={textColor} overflowWrap="anywhere">
                  {selected.name}
                </Heading>
              </HStack>
              <HStack gap="1.5" fontSize="xs">
                <Text as="span" color="fg.muted">
                  倍率
                </Text>
                <Text as="span" fontFamily="mono" fontWeight="600" fontVariantNumeric="tabular-nums" color={textColor}>
                  {displayMultiplier(selected.multiplier, selected.maxMultiplier)}
                </Text>
              </HStack>
            </Flex>
            {selected.description && (
              <Text fontSize="sm" color="fg.muted" overflowWrap="anywhere" lineHeight="1.6">
                {selected.description}
              </Text>
            )}
          </Stack>
          <ChannelPrices key={selected.id} channel={selected} symbol={symbol} />
        </Stack>
      </Box>
    </Grid>
  );
}

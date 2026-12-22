import { Box, Flex, Heading, HStack, Stack, Switch, Text } from '@chakra-ui/react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { ChannelVendorIcon } from '../components/brand-icon';
import { emptyModelFilter, ModelFilter } from '../components/model-filter';
import { PlazaChannels } from '../components/plaza-channels';
import {
  PlazaModelMeta,
  PlazaPriceRow,
  PlazaPriceTables,
  PlazaProtocols,
  PlazaRules,
} from '../components/plaza-pricing';
import { ErrorText, Loading, Title } from '../components/ui';
import { ViewSwitch } from '../components/view-switch';
import { useAuth } from '../lib/auth';
import { imageEndpointsOf } from '../lib/endpoints';
import { currencySymbol, displayMultiplier, formError } from '../lib/format';
import { channelVendors, filterModels, sortModelsByBrand } from '../lib/model-brands';
import { textColor } from '../lib/theme';
import { trpc } from '../lib/trpc';

const views = [
  { value: 'models', label: '按模型' },
  { value: 'channels', label: '按渠道' },
] as const;

export default function ModelPlaza() {
  const { data: user } = useAuth();
  const admin = user?.role === 'admin';
  const query = useQuery(trpc.modelPlaza.queryOptions());
  const vendors = useQuery(trpc.keys.channels.queryOptions(undefined, { select: channelVendors }));
  const [view, setView] = useState<(typeof views)[number]['value']>('models');
  const [publicOnly, setPublicOnly] = useState(false);
  const [filter, setFilter] = useState(emptyModelFilter);
  const all = useMemo(() => sortModelsByBrand(query.data?.models ?? []), [query.data]);
  const available = useMemo(() => {
    if (!admin || !publicOnly) return all;
    return all.flatMap((model) => {
      // 渠道已按倍率升序排列，首个公开渠道即公开售价的最低配置
      const channels = model.channels.filter((channel) => channel.isPublic);
      const [lowest] = channels;
      if (!lowest) return [];
      return [
        {
          ...model,
          channels,
          lowestPriceVariable: lowest.pricingMode === 'passthrough',
          lowestPrice: lowest.rules.find((rule) => rule.kind === 'default') ?? null,
        },
      ];
    });
  }, [all, admin, publicOnly]);
  const models = filterModels(available, filter);
  const symbol = currencySymbol(query.data?.currency ?? 'CNY');
  return (
    <Stack gap="7" minW="0">
      <Title action={<ViewSwitch label="浏览方式" items={views} value={view} onChange={setView} />}>模型广场</Title>
      <Text fontSize="sm" color="fg.muted">
        {view === 'models'
          ? '展示默认规则下的最低配置价格，已包含渠道倍率。实际价格以命中的计费规则和倍率为准。'
          : '展示所选渠道的默认价格，已包含渠道倍率。'}
      </Text>
      {(admin || all.length > 0) && (
        <Flex gap="4" direction={{ base: 'column', md: 'row' }}>
          {all.length > 0 && <ModelFilter models={all} value={filter} onChange={setFilter} flex="1" maxW="lg" />}
          {admin && (
            <Switch.Root
              size="sm"
              colorPalette="purple"
              checked={publicOnly}
              onCheckedChange={(e) => setPublicOnly(e.checked)}
              alignSelf={{ base: 'flex-start', md: 'center' }}
              flexShrink="0"
              ms={{ md: 'auto' }}
            >
              <Switch.HiddenInput />
              <Switch.Control />
              <Switch.Label>只展示公开渠道</Switch.Label>
            </Switch.Root>
          )}
        </Flex>
      )}
      <ErrorText>{formError(query.error)?.message}</ErrorText>
      {query.isPending ? (
        <Loading />
      ) : (
        query.data &&
        (models.length && view === 'channels' ? (
          <PlazaChannels models={models} symbol={symbol} vendors={vendors.data} />
        ) : models.length ? (
          <PlazaPriceTables entries={models} outputKind={(model) => model.outputKind}>
            {(model) => (
              <PlazaPriceRow
                key={model.id}
                model={model}
                rule={model.lowestPrice}
                symbol={symbol}
                dynamic={model.channels[0]?.rules.some((rule) => rule.kind !== 'default')}
              >
                <Stack gap="4">
                  {model.outputKind === 'text' && (
                    <PlazaModelMeta inputTokenLimit={model.inputTokenLimit} outputTokenLimit={model.outputTokenLimit} />
                  )}
                  <Stack gap="3">
                    {model.channels.map((channel) => (
                      <Box
                        key={channel.id}
                        bg="bg.panel"
                        borderWidth="1px"
                        borderColor="border"
                        borderRadius="lg"
                        overflow="hidden"
                      >
                        <Stack gap="1.5" px="4" py="2.5" borderBottomWidth="1px" borderColor="border.muted">
                          <Flex align="center" justify="space-between" gap="3" flexWrap="wrap">
                            <HStack gap="2" minW="0">
                              <ChannelVendorIcon vendor={vendors.data?.get(channel.id)} />
                              <Heading as="h3" fontSize="sm" fontWeight="600" color={textColor} overflowWrap="anywhere">
                                {channel.name}
                              </Heading>
                            </HStack>
                            <HStack gap="4" flexWrap="wrap" align="center">
                              {imageEndpointsOf(channel.endpoints).length > 0 && (
                                <PlazaProtocols endpoints={imageEndpointsOf(channel.endpoints)} size="xs" />
                              )}
                              <HStack gap="1.5" fontSize="xs">
                                <Text as="span" color="fg.muted">
                                  倍率
                                </Text>
                                <Text
                                  as="span"
                                  fontFamily="mono"
                                  fontWeight="600"
                                  fontVariantNumeric="tabular-nums"
                                  color={textColor}
                                >
                                  {displayMultiplier(channel.multiplier, channel.maxMultiplier)}
                                </Text>
                              </HStack>
                            </HStack>
                          </Flex>
                          {channel.description && (
                            <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere" lineHeight="1.55">
                              {channel.description}
                            </Text>
                          )}
                        </Stack>
                        {channel.multiplier !== channel.maxMultiplier && (
                          <Text
                            px="4"
                            py="2"
                            bg="bg.subtle"
                            borderBottomWidth="1px"
                            borderColor="border.muted"
                            fontSize="xs"
                            color="fg.muted"
                          >
                            价格区间已包含渠道倍率，实际价格取决于本次请求的适用倍率。
                          </Text>
                        )}
                        <PlazaRules outputKind={model.outputKind} rules={channel.rules} symbol={symbol} embedded />
                      </Box>
                    ))}
                  </Stack>
                </Stack>
              </PlazaPriceRow>
            )}
          </PlazaPriceTables>
        ) : (
          <Text py="8" color="fg.muted" fontSize="sm">
            {available.length
              ? '没有匹配的模型。'
              : admin && publicOnly
                ? '公开渠道暂无已定价的可用模型。'
                : '暂无已定价的可用模型。'}
          </Text>
        ))
      )}
    </Stack>
  );
}

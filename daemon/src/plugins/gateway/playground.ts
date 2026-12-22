import { type Endpoint, isGeminiPathModel } from '@ohmyapi/protocols';
import { and, eq, exists, inArray } from 'drizzle-orm';

import { formatMoney } from '../../core/money.ts';
import { channelOfferings } from '../catalog/offerings.ts';
import type { Database } from '../database/client.ts';
import { compareUserChannels } from '../database/query.ts';
import { effectiveChannelEndpoints, type ModelOutputKind, models, priceRules } from '../database/schema/index.ts';

const endpoints = [
  '/v1/responses',
  '/v1/messages',
  '/v1/chat/completions',
  '/v1beta/generateContent',
  '/v1/images',
] as const satisfies readonly Endpoint[];
type PlaygroundEndpoint = (typeof endpoints)[number];
export function isPlaygroundEndpoint(endpoint: Endpoint): endpoint is PlaygroundEndpoint {
  return endpoints.some((item) => item === endpoint);
}

type Model = {
  id: string;
  name: string;
  outputKind: ModelOutputKind;
  outputTokenLimit: number | null;
  endpoints: PlaygroundEndpoint[];
  minimum: bigint;
  maximum: bigint;
};

export async function playgroundOptions(db: Database, user: { id: string; role: string }) {
  const priced = db
    .select({ id: priceRules.id })
    .from(priceRules)
    .where(and(eq(priceRules.modelId, models.id), eq(priceRules.kind, 'default')));
  const rows = await channelOfferings(
    db,
    user,
    and(inArray(effectiveChannelEndpoints.endpoint, endpoints), exists(priced)),
  );
  const options = new Map<
    string,
    { id: string; name: string; description: string | null; isPublic: boolean; models: Map<string, Model> }
  >();
  for (const row of rows) {
    if (
      !isPlaygroundEndpoint(row.endpoint) ||
      (row.outputKind === 'text' && row.outputTokenLimit === null) ||
      (row.endpoint === '/v1beta/generateContent' && !isGeminiPathModel(row.modelName))
    )
      continue;
    let channel = options.get(row.channelId);
    if (!channel) {
      channel = {
        id: row.channelId,
        name: row.channelName,
        description: row.channelDescription,
        isPublic: row.channelIsPublic,
        models: new Map(),
      };
      options.set(row.channelId, channel);
    }
    let model = channel.models.get(row.modelId);
    if (!model) {
      model = {
        id: row.modelId,
        name: row.modelName,
        outputKind: row.outputKind,
        outputTokenLimit: row.outputTokenLimit,
        endpoints: [],
        minimum: row.multiplierMicros,
        maximum: row.maxMultiplierMicros,
      };
      channel.models.set(row.modelId, model);
    }
    model.endpoints.push(row.endpoint);
    if (row.multiplierMicros < model.minimum) model.minimum = row.multiplierMicros;
    if (row.maxMultiplierMicros > model.maximum) model.maximum = row.maxMultiplierMicros;
  }
  return Array.from(options.values())
    .sort(compareUserChannels)
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      description: channel.description,
      models: Array.from(channel.models.values(), (model) => ({
        ...model,
        endpoints: endpoints.filter((endpoint) => model.endpoints.includes(endpoint)),
        minimum: formatMoney(model.minimum),
        maximum: formatMoney(model.maximum),
      })),
    }));
}

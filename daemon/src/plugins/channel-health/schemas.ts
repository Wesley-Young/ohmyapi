import { z } from 'zod';

import { pageInput } from '../../core/pagination.ts';
import { channelHealthDimensions } from '../database/schema/index.ts';
import { healthRanges } from './aggregator.ts';

export const channelHealthDetailInput = z.object({
  channelId: z.uuid('渠道标识无效'),
  range: z.enum(healthRanges).default('24h'),
});

export const channelHealthEventListInput = z.object({
  /** alerts：未确认的亚健康/异常事件；all：全部状态跃迁事件。 */
  filter: z.enum(['alerts', 'all']).default('alerts'),
  channelId: z.uuid().optional(),
  dimension: z.enum(channelHealthDimensions).optional(),
  page: pageInput,
});

export const acknowledgeHealthEventsInput = z.object({
  ids: z
    .array(z.uuid())
    .min(1, '请选择要确认的异常事件')
    .max(100, '每次最多确认 100 条异常事件')
    .refine((ids) => new Set(ids).size === ids.length, '异常事件不能重复'),
});

export type ChannelHealthDetailInput = z.infer<typeof channelHealthDetailInput>;
export type ChannelHealthEventListInput = z.infer<typeof channelHealthEventListInput>;

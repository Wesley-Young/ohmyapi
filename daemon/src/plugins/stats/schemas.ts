import { z } from 'zod';

export const statsRangeInput = z.object({ range: z.enum(['24h', '30d']) });
export const trendRangeInput = z.object({ range: z.enum(['7d', '30d']) });

export type StatsRange = z.infer<typeof statsRangeInput>['range'];
export type TrendRange = z.infer<typeof trendRangeInput>['range'];

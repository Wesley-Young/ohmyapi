import { adminProcedure, protectedProcedure } from '../../trpc/procedures.ts';
import { statsRangeInput, trendRangeInput } from './schemas.ts';
import type { StatsService } from './service.ts';

export function statsRoutes(stats: StatsService) {
  return {
    /** 当前用户自己的用量统计。 */
    user: {
      stats: protectedProcedure.query(({ ctx }) => stats.stats(ctx.principal.user.id)),
      trend: protectedProcedure
        .input(trendRangeInput)
        .query(({ ctx, input }) => stats.trend(ctx.principal.user.id, input.range)),
      models: protectedProcedure
        .input(statsRangeInput)
        .query(({ ctx, input }) => stats.models(ctx.principal.user.id, input.range)),
    },
    /** 全站统计。 */
    platform: {
      stats: adminProcedure.query(() => stats.platformStats()),
      trend: adminProcedure.input(trendRangeInput).query(({ input }) => stats.trend(undefined, input.range)),
      reviewCount: adminProcedure.query(() => stats.reviewCount()),
      models: adminProcedure.input(statsRangeInput).query(({ input }) => stats.models(undefined, input.range)),
      userRanking: adminProcedure.input(statsRangeInput).query(({ input }) => stats.userRanking(input.range)),
      channelSpending: adminProcedure.query(() => stats.channelSpending()),
    },
  };
}

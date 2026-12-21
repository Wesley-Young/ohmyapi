import { adminProcedure } from '../../trpc/procedures.ts';
import { acknowledgeHealthEventsInput, channelHealthDetailInput, channelHealthEventListInput } from './schemas.ts';
import type { ChannelHealthService } from './service.ts';

export function channelHealthAdminRoutes(channelHealth: ChannelHealthService) {
  return {
    summary: adminProcedure.query(() => channelHealth.summary()),
    detail: adminProcedure
      .input(channelHealthDetailInput)
      .query(({ input }) => channelHealth.detail(input.channelId, input.range)),
    events: adminProcedure.input(channelHealthEventListInput).query(({ input }) => channelHealth.listEvents(input)),
    alertCount: adminProcedure.query(() => channelHealth.alertCount()),
    acknowledge: adminProcedure
      .input(acknowledgeHealthEventsInput)
      .mutation(({ ctx, input }) => channelHealth.acknowledge(ctx.principal, input.ids)),
  };
}

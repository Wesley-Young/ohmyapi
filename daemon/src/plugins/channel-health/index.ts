import { definePlugin } from '../../kernel.ts';
import { AuthService } from '../auth/service.ts';
import { DatabaseService } from '../database/index.ts';
import { GatewayService } from '../gateway/service.ts';
import { ChannelHealthService } from './service.ts';

export const ChannelHealthPlugin = definePlugin({
  name: 'ohmyapi-channel-health',
  inject: {
    database: DatabaseService,
    auth: AuthService,
    gateway: GatewayService,
  },
  provides: [ChannelHealthService],
  async apply(ctx) {
    const channelHealth = new ChannelHealthService({
      db: ctx.database.db,
      auth: ctx.auth,
      breakers: () => ctx.gateway.channelBreakers(),
      config: ctx.config.channelHealth,
      logger: ctx.logger,
    });
    ctx.provide(ChannelHealthService, channelHealth);
    await channelHealth.start();
    ctx.interval(ctx.config.channelHealth.tickIntervalMs, () => channelHealth.tick());
  },
});

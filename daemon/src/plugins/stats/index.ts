import { definePlugin } from '../../kernel.ts';
import { DatabaseService } from '../database/index.ts';
import { StatsService } from './service.ts';

export const StatsPlugin = definePlugin({
  name: 'ohmyapi-stats',
  inject: { database: DatabaseService },
  provides: [StatsService],
  apply(ctx) {
    ctx.provide(StatsService, new StatsService({ db: ctx.database.db, currency: ctx.config.currency }));
  },
});

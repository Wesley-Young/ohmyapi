import { createColoredLogHandler } from '@fraqjs/color-log';
import HonoPlugin from '@fraqjs/plugin-hono';

import type { AppConfig } from './config.ts';
import { GracefulHttpServer } from './core/http-server.ts';
import { AppContext } from './kernel.ts';
import { AuthPlugin } from './plugins/auth/index.ts';
import { BillingPlugin } from './plugins/billing/index.ts';
import { CatalogPlugin } from './plugins/catalog/index.ts';
import { ChannelHealthPlugin } from './plugins/channel-health/index.ts';
import { DatabasePlugin } from './plugins/database/index.ts';
import { GatewayPlugin } from './plugins/gateway/index.ts';
import { GatewayService } from './plugins/gateway/service.ts';
import { GroupsPlugin } from './plugins/groups/index.ts';
import { HttpPlugin } from './plugins/http/index.ts';
import { KeysPlugin } from './plugins/keys/index.ts';
import { ModerationPlugin } from './plugins/moderation/index.ts';
import { OutboundPlugin } from './plugins/outbound/index.ts';
import { PricingPlugin } from './plugins/pricing/index.ts';
import { StatsPlugin } from './plugins/stats/index.ts';
import { SubscriptionPlugin } from './plugins/subscription/index.ts';
import { UsersPlugin } from './plugins/users/index.ts';
import { CredentialVaultPlugin } from './plugins/vault/index.ts';
import { WalletPlugin } from './plugins/wallet/index.ts';

export function createApp(config: AppConfig) {
  const server = new GracefulHttpServer();
  const ctx = AppContext.create(config);
  ctx.logBus.on('log', createColoredLogHandler({ minLevel: config.logLevel }));
  ctx.install(DatabasePlugin);
  ctx.install(AuthPlugin);
  ctx.install(KeysPlugin);
  ctx.install(WalletPlugin);
  ctx.install(StatsPlugin);
  ctx.install(PricingPlugin);
  ctx.install(BillingPlugin);
  ctx.install(CredentialVaultPlugin);
  ctx.install(OutboundPlugin);
  ctx.install(SubscriptionPlugin);
  ctx.install(CatalogPlugin);
  ctx.install(GroupsPlugin);
  ctx.install(UsersPlugin);
  ctx.install(ModerationPlugin);
  ctx.install(GatewayPlugin);
  ctx.install(ChannelHealthPlugin);
  ctx.install(HonoPlugin, {
    host: config.server.host,
    port: config.server.port,
    serveOptions: { createServer: server.createServer },
  });
  ctx.install(HttpPlugin);
  server.onUpgrade((req, socket, head) => ctx.resolve(GatewayService).handleResponsesWebSocket(req, socket, head));
  return { ctx, server };
}

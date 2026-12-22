import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';

import { adminTokenRoutes, authRoutes } from '../plugins/auth/router.ts';
import type { AuthService } from '../plugins/auth/service.ts';
import type { AdminTokens } from '../plugins/auth/tokens.ts';
import type { BillingRecords } from '../plugins/billing/records.ts';
import type { BillingReview } from '../plugins/billing/review.ts';
import { billingRoutes } from '../plugins/billing/router.ts';
import type { ChannelGrants } from '../plugins/catalog/grants.ts';
import type { ModelCatalog } from '../plugins/catalog/models.ts';
import { catalogAdminRoutes } from '../plugins/catalog/router.ts';
import type { CatalogService } from '../plugins/catalog/service.ts';
import { channelHealthAdminRoutes } from '../plugins/channel-health/router.ts';
import type { ChannelHealthService } from '../plugins/channel-health/service.ts';
import type { RequestHistory } from '../plugins/gateway/history.ts';
import { playgroundRoutes, requestRoutes } from '../plugins/gateway/router.ts';
import type { GatewayService } from '../plugins/gateway/service.ts';
import { groupAdminRoutes } from '../plugins/groups/router.ts';
import type { GroupService } from '../plugins/groups/service.ts';
import { keyRoutes } from '../plugins/keys/router.ts';
import type { KeyService } from '../plugins/keys/service.ts';
import { moderationAdminRoutes } from '../plugins/moderation/router.ts';
import type { ModerationService } from '../plugins/moderation/service.ts';
import { pricingRoutes } from '../plugins/pricing/router.ts';
import type { PricingService } from '../plugins/pricing/service.ts';
import { statsRoutes } from '../plugins/stats/router.ts';
import type { StatsService } from '../plugins/stats/service.ts';
import { subscriptionAdminRoutes } from '../plugins/subscription/router.ts';
import type { SubscriptionService } from '../plugins/subscription/service.ts';
import { userAdminRoutes } from '../plugins/users/router.ts';
import type { UserService } from '../plugins/users/service.ts';
import { walletRoutes } from '../plugins/wallet/router.ts';
import type { WalletService } from '../plugins/wallet/service.ts';
import { publicProcedure, router } from './procedures.ts';

export interface RouterServices {
  gateway: GatewayService;
  startedAt: string;
  auth: AuthService;
  adminTokens: AdminTokens;
  users: UserService;
  groups: GroupService;
  keys: KeyService;
  wallet: WalletService;
  stats: StatsService;
  pricing: PricingService;
  billingRecords: BillingRecords;
  billingReview: BillingReview;
  catalog: CatalogService;
  modelCatalog: ModelCatalog;
  channelGrants: ChannelGrants;
  channelHealth: ChannelHealthService;
  subscription: SubscriptionService;
  requestHistory: RequestHistory;
  moderation: ModerationService;
}

/** 汇总各模块的路由；这里即是完整的 RPC 接口清单。 */
export function createAppRouter(services: RouterServices) {
  const wallet = walletRoutes(services.wallet);
  const stats = statsRoutes(services.stats);
  const pricing = pricingRoutes(services.pricing, services.keys);
  const billing = billingRoutes(services.billingRecords, services.billingReview);
  const requests = requestRoutes(services.requestHistory);
  return router({
    system: {
      status: publicProcedure.query(() => ({ name: 'ohmyapi', status: 'ok' as const, startedAt: services.startedAt })),
    },
    auth: authRoutes(services.auth),
    playground: playgroundRoutes(services.gateway),
    keys: keyRoutes(services.keys),
    modelPlaza: pricing.modelPlaza,
    wallet: {
      ...wallet.user,
      ...stats.user,
    },
    requests: requests.user,
    requestFilterOptions: requests.ownOptions,
    requestDetail: billing.requestDetail,
    admin: {
      ...stats.platform,
      billing: billing.admin,
      pricing: pricing.admin,
      catalog: {
        ...subscriptionAdminRoutes(services.subscription),
        ...catalogAdminRoutes(services.catalog, services.modelCatalog, services.channelGrants),
      },
      requests: requests.admin,
      requestFilterOptions: requests.platformOptions,
      users: userAdminRoutes(services.users),
      groups: groupAdminRoutes(services.groups),
      wallet: wallet.admin,
      tokens: adminTokenRoutes(services.adminTokens),
      moderation: moderationAdminRoutes(services.moderation),
      channelHealth: channelHealthAdminRoutes(services.channelHealth),
    },
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;
export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type RouterInputs = inferRouterInputs<AppRouter>;

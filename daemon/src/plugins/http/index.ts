import { HonoService } from '@fraqjs/plugin-hono';
import { protocols, supportsWebSocket } from '@ohmyapi/protocols';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import { serialize } from 'hono/utils/cookie';
import { z } from 'zod';

import { errorDetails, formatEvent } from '../../core/logging.ts';
import { definePlugin } from '../../kernel.ts';
import { createPublicApi } from '../../openapi/router.ts';
import { createAppRouter } from '../../trpc/router.ts';
import { AuthService } from '../auth/service.ts';
import { AdminTokens } from '../auth/tokens.ts';
import { BillingRecords } from '../billing/records.ts';
import { BillingReview } from '../billing/review.ts';
import { ChannelDirectory } from '../catalog/directory.ts';
import { ChannelGrants } from '../catalog/grants.ts';
import { ModelCatalog } from '../catalog/models.ts';
import { CatalogService } from '../catalog/service.ts';
import { ChannelHealthService } from '../channel-health/service.ts';
import { DatabaseService } from '../database/index.ts';
import { RequestHistory } from '../gateway/history.ts';
import { isPlaygroundEndpoint } from '../gateway/playground.ts';
import { GatewayService } from '../gateway/service.ts';
import { GroupService } from '../groups/service.ts';
import { KeyService } from '../keys/service.ts';
import { ModerationService } from '../moderation/service.ts';
import { PricingService } from '../pricing/service.ts';
import { StatsService } from '../stats/service.ts';
import { SubscriptionService } from '../subscription/service.ts';
import { UserService } from '../users/service.ts';
import { WalletService } from '../wallet/service.ts';
import { serveWeb } from './web.ts';

export const HttpPlugin = definePlugin({
  name: 'ohmyapi-http',
  inject: {
    hono: HonoService,
    database: DatabaseService,
    auth: AuthService,
    adminTokens: AdminTokens,
    catalog: CatalogService,
    modelCatalog: ModelCatalog,
    channelGrants: ChannelGrants,
    channelDirectory: ChannelDirectory,
    channelHealth: ChannelHealthService,
    gateway: GatewayService,
    requestHistory: RequestHistory,
    pricing: PricingService,
    billingRecords: BillingRecords,
    billingReview: BillingReview,
    keys: KeyService,
    subscription: SubscriptionService,
    users: UserService,
    groups: GroupService,
    wallet: WalletService,
    stats: StatsService,
    moderation: ModerationService,
  },
  apply(ctx) {
    const app = ctx.hono.app;
    const appRouter = createAppRouter({
      gateway: ctx.gateway,
      startedAt: new Date().toISOString(),
      auth: ctx.auth,
      adminTokens: ctx.adminTokens,
      users: ctx.users,
      groups: ctx.groups,
      keys: ctx.keys,
      wallet: ctx.wallet,
      stats: ctx.stats,
      pricing: ctx.pricing,
      billingRecords: ctx.billingRecords,
      billingReview: ctx.billingReview,
      catalog: ctx.catalog,
      modelCatalog: ctx.modelCatalog,
      channelGrants: ctx.channelGrants,
      channelHealth: ctx.channelHealth,
      subscription: ctx.subscription,
      requestHistory: ctx.requestHistory,
      moderation: ctx.moderation,
    });
    const sessionConfig = ctx.config.session;
    const cookieName: string = sessionConfig.secure ? '__Host-ohmyapi_session' : 'ohmyapi_session';
    const cookieOptions = { path: '/', httpOnly: true, sameSite: 'Strict' as const, secure: sessionConfig.secure };
    const requestInfos = new WeakMap<Request, { requestId: string; startedAt: number }>();
    const requestInfo = (req: Request) => {
      let info = requestInfos.get(req);
      if (!info) {
        info = { requestId: crypto.randomUUID(), startedAt: Date.now() };
        requestInfos.set(req, info);
      }
      return info;
    };
    let readiness: string | undefined;
    app.use('/api/*', async (c, next) => {
      c.header('x-request-id', requestInfo(c.req.raw).requestId);
      await next();
    });

    const rpcBodyLimit = bodyLimit({ maxSize: 64 * 1024 });
    const importBodyLimit = bodyLimit({ maxSize: 256 * 1024 });
    app.use('/api/trpc/*', (c, next) =>
      (['/api/trpc/admin.catalog.importModels', '/api/trpc/admin.catalog.saveChannel'].includes(c.req.path)
        ? importBodyLimit
        : rpcBodyLimit)(c, next),
    );
    const consoleRequest: MiddlewareHandler = async (c, next) => {
      c.header('Cache-Control', 'no-store');
      if (c.req.method === 'POST') {
        const origin = c.req.header('Origin');
        const allowedOrigins = sessionConfig.origins.length ? sessionConfig.origins : [new URL(c.req.url).origin];
        if (c.req.header('X-Ohmyapi-Request') !== '1' || (origin && !allowedOrigins.includes(origin)))
          return c.json({ error: 'Forbidden' }, 403);
      }
      await next();
    };
    app.use('/api/trpc/*', consoleRequest);
    app.use('/api/playground/*', consoleRequest);

    app.get('/api/health', (c) => c.json({ name: 'ohmyapi', status: 'ok' }));
    app.get('/api/ready', async (c) => {
      if (ctx.gateway.isDraining) {
        if (readiness !== 'draining') {
          ctx.logger.info(formatEvent('服务进入排水状态', { previousState: readiness ?? 'unknown' }));
          readiness = 'draining';
        }
        return c.json({ name: 'ohmyapi', status: 'draining' }, 503);
      }
      const dependency = 'database';
      try {
        await ctx.database.checkConnection();
        if (readiness !== 'ready') {
          ctx.logger.info(formatEvent('服务就绪', { previousState: readiness ?? 'unknown' }));
          readiness = 'ready';
        }
        return c.json({ name: 'ohmyapi', status: 'ready' });
      } catch (error) {
        const state = `${dependency}_unavailable`;
        if (readiness !== state) {
          ctx.logger.warn(
            formatEvent('服务未就绪', {
              dependency,
              previousState: readiness ?? 'unknown',
              ...errorDetails(error),
            }),
          );
          readiness = state;
        }
        return c.json({ name: 'ohmyapi', status: 'unavailable' }, 503);
      }
    });
    app.route(
      '/',
      createPublicApi(
        {
          keys: ctx.keys,
          pricing: ctx.pricing,
          requestHistory: ctx.requestHistory,
          billingRecords: ctx.billingRecords,
          adminTokens: ctx.adminTokens,
          users: ctx.users,
          groups: ctx.groups,
          wallet: ctx.wallet,
          stats: ctx.stats,
          channels: ctx.channelDirectory,
          channelHealth: ctx.channelHealth,
          subscription: ctx.subscription,
        },
        { logger: ctx.logger, requestId: (req: Request) => requestInfo(req).requestId },
      ),
    );
    app.all('/api/trpc/*', (c) =>
      fetchRequestHandler({
        endpoint: '/api/trpc',
        req: c.req.raw,
        router: appRouter,
        createContext: async ({ resHeaders }) => {
          const token = getCookie(c, cookieName);
          return {
            token,
            principal: await ctx.auth.resolve(token),
            setSession: (value: string, expiresAt: Date) =>
              resHeaders.append('Set-Cookie', serialize(cookieName, value, { ...cookieOptions, expires: expiresAt })),
            clearSession: () =>
              resHeaders.append('Set-Cookie', serialize(cookieName, '', { ...cookieOptions, maxAge: 0 })),
          };
        },
        responseMeta: () => ({ headers: { 'Cache-Control': 'no-store' } }),
        onError: ({ error, path }) => {
          if (error.code === 'INTERNAL_SERVER_ERROR') {
            const info = requestInfo(c.req.raw);
            ctx.logger.error(
              formatEvent('RPC 请求失败', {
                requestId: info.requestId,
                procedure: path && /^[a-zA-Z][a-zA-Z0-9_.]{0,127}$/.test(path) ? path : 'unknown',
                method: c.req.method,
                durationMs: Date.now() - info.startedAt,
                errorCode: error.code,
                ...errorDetails(error.cause ?? error),
              }),
            );
          }
        },
      }),
    );
    app.get('/v1/models', (c) => ctx.gateway.listModels(c.req.raw));
    app.all('/v1/models', () =>
      ctx.gateway.error('/v1/models', 405, 'method_not_allowed', 'Only GET is supported', crypto.randomUUID()),
    );
    for (const { endpoint, modelList } of protocols) {
      if (!modelList) continue;
      app.get(modelList.path, (c) => ctx.gateway.protocolModels(c.req.raw, endpoint));
      app.all(modelList.path, () =>
        ctx.gateway.error(endpoint, 405, 'method_not_allowed', 'Only GET is supported', crypto.randomUUID()),
      );
      // 单个模型与生成路由共享路径，GET 先于生成路由注册。
      app.get(`${modelList.path}/:model`, (c) => ctx.gateway.protocolModels(c.req.raw, endpoint, c.req.param('model')));
    }
    for (const { endpoint, routes } of protocols)
      for (const route of routes) {
        if (isPlaygroundEndpoint(endpoint)) {
          app.post(`/api/playground/:channelId${route}`, async (c) => {
            const principal = await ctx.auth.resolve(getCookie(c, cookieName));
            const id = requestInfo(c.req.raw).requestId;
            if (!principal) return ctx.gateway.error(endpoint, 401, 'unauthorized', '登录已失效，请重新登录', id);
            const channelId = z.uuid().safeParse(c.req.param('channelId'));
            if (!channelId.success) return ctx.gateway.error(endpoint, 400, 'invalid_channel', '渠道 ID 无效', id);
            return ctx.gateway.forward(c.req.raw, endpoint, c.req.param(), {
              user: { ...principal.user, maxConcurrent: principal.maxConcurrent },
              channelId: channelId.data,
            });
          });
        }
        app.post(route, (c) => ctx.gateway.forward(c.req.raw, endpoint, c.req.param()));
        const allowsWebSocket = supportsWebSocket(endpoint);
        if (allowsWebSocket) {
          app.get(route, () => {
            const response = ctx.gateway.error(
              endpoint,
              426,
              'upgrade_required',
              'WebSocket upgrade required (Upgrade: websocket)',
              crypto.randomUUID(),
            );
            response.headers.set('upgrade', 'websocket');
            return response;
          });
        }
        app.all(route, () =>
          ctx.gateway.error(
            endpoint,
            405,
            'method_not_allowed',
            allowsWebSocket ? 'Only POST or WebSocket GET is supported' : 'Only POST is supported',
            crypto.randomUUID(),
          ),
        );
      }
    if (ctx.config.serveWeb) serveWeb(app);
    app.notFound((c) => c.json({ error: 'Not found' }, 404));
    app.onError((error, c) => {
      const info = requestInfo(c.req.raw);
      c.header('x-request-id', info.requestId);
      ctx.logger.error(
        formatEvent('HTTP 请求失败', {
          requestId: info.requestId,
          route: c.req.routePath,
          method: c.req.method,
          durationMs: Date.now() - info.startedAt,
          ...errorDetails(error),
        }),
      );
      return c.json({ error: 'Internal server error' }, 500);
    });
  },
});

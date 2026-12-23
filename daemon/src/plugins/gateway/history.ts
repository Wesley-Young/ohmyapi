import { serviceToken } from '@fraqjs/kernel';
import { familyEndpoints } from '@ohmyapi/protocols';
import { and, asc, desc, eq, exists, gte, inArray, isNull, lt, notInArray } from 'drizzle-orm';

import { formatMoney } from '../../core/money.ts';
import { createdCursor, decodeCursor, toCursorPage, toPage } from '../../core/pagination.ts';
import { displayUsage } from '../billing/requests.ts';
import type { Database } from '../database/client.ts';
import { activeApiKey, activeUser, containsText, createdBefore, createdPosition, paginate } from '../database/query.ts';
import { apiKeys, channels, requestAttempts, requests, requestUsage, users } from '../database/schema/index.ts';
import { type PricingService, publicPricingSnapshot } from '../pricing/service.ts';
import type { OwnRequestFilters, PlatformRequestFilters } from './schemas.ts';

const decisionEndpoints = [familyEndpoints.systemone, familyEndpoints.decisions];

/** 请求记录列表：用户查看自己的请求，管理员查看全部或待核对的请求。 */
export class RequestHistory {
  static readonly token = serviceToken<RequestHistory>('ohmyapi/request-history');
  private readonly db: Database;
  private readonly pricing: PricingService;
  constructor(deps: { db: Database; pricing: PricingService }) {
    this.db = deps.db;
    this.pricing = deps.pricing;
  }

  /** 用户自己的请求，包含所用 API Key 的名称。 */
  listOwn(userId: string, filters: OwnRequestFilters) {
    return this.list(userId, filters);
  }

  /** 用户自己的请求游标分页，按接收时间倒序。 */
  async pageOwn(
    userId: string,
    filters: { cursor?: string; limit: number; apiKeyId?: string; model?: string; from?: string; until?: string },
  ) {
    const after = filters.cursor ? decodeCursor(filters.cursor, createdCursor) : undefined;
    const rows = await this.db
      .select({
        request: requests,
        usage: requestUsage,
        channelName: channels.name,
        apiKeyName: apiKeys.name,
        position: createdPosition(requests.receivedAt),
      })
      .from(requests)
      .leftJoin(channels, eq(requests.channelId, channels.id))
      .leftJoin(apiKeys, eq(requests.apiKeyId, apiKeys.id))
      .leftJoin(requestUsage, eq(requests.id, requestUsage.requestId))
      .where(
        and(
          eq(requests.userId, userId),
          filters.apiKeyId ? eq(requests.apiKeyId, filters.apiKeyId) : undefined,
          filters.from ? gte(requests.receivedAt, new Date(filters.from)) : undefined,
          filters.until ? lt(requests.receivedAt, new Date(filters.until)) : undefined,
          containsText(requests.requestedModel, filters.model ?? ''),
          createdBefore(requests.receivedAt, requests.id, after),
        ),
      )
      .orderBy(desc(requests.receivedAt), desc(requests.id))
      .limit(filters.limit + 1);
    const { items, nextCursor } = toCursorPage(rows, filters.limit, (row) => ({
      createdAt: row.position,
      id: row.request.id,
    }));
    return {
      currency: this.pricing.currency,
      items: items.map(({ request: r, usage: u, channelName, apiKeyName }) => ({
        id: r.id,
        apiKeyId: r.apiKeyId,
        apiKeyName,
        model: r.requestedModel,
        endpoint: r.endpoint,
        transport: r.transport,
        channelId: r.channelId,
        channelName,
        status: r.status,
        billingEnabled: r.billingEnabled,
        usageFinal: r.usageFinal,
        reservedAmount: formatMoney(r.reservedMicros),
        heldAmount: formatMoney(r.heldMicros),
        chargedAmount: r.chargedMicros === null ? null : formatMoney(r.chargedMicros),
        quotedAmount: r.quotedMicros === null ? null : formatMoney(r.quotedMicros),
        streaming: r.streaming,
        httpStatus: r.httpStatus,
        reasoningEffort: r.reasoningEffort,
        ttftMs: r.ttftMs,
        outputTps: r.outputTps,
        durationMs: r.finishedAt ? r.finishedAt.getTime() - r.receivedAt.getTime() : null,
        errorCode: r.errorCode,
        upstreamRequestId: r.upstreamRequestId,
        usage: u ? displayUsage(r, u) : null,
        receivedAt: r.receivedAt.toISOString(),
      })),
      nextCursor,
    };
  }

  /** 平台的全部请求；Key 名称由各用户自行设置，平台视图只展示所属用户。 */
  async listAll(filters: PlatformRequestFilters) {
    const { items, ...result } = await this.list(undefined, filters);
    return { ...result, items: items.map(({ apiKeyName: _, ...item }) => item) };
  }

  ownFilterOptions(userId: string) {
    return this.db
      .select({ id: apiKeys.id, name: apiKeys.name })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, userId), activeApiKey()))
      .orderBy(apiKeys.name, apiKeys.id);
  }

  async platformFilterOptions() {
    const [userOptions, channelOptions, recentRows, recentAttemptRows] = await Promise.all([
      this.db
        .select({ id: users.id, name: users.username })
        .from(users)
        .where(activeUser())
        .orderBy(users.username, users.id),
      this.db
        .select({ id: channels.id, name: channels.name, type: channels.type })
        .from(channels)
        .where(isNull(channels.deletedAt))
        .orderBy(channels.name, channels.id),
      this.db
        .select({ userId: requests.userId, channelId: requests.channelId })
        .from(requests)
        .orderBy(desc(requests.receivedAt), desc(requests.id))
        .limit(500),
      this.db
        .select({ channelId: requestAttempts.channelId })
        .from(requestAttempts)
        .orderBy(desc(requestAttempts.startedAt), desc(requestAttempts.id))
        .limit(500),
    ]);
    const userRecent = new Map<string, number>();
    const channelRecent = new Map<string, number>();
    const executionChannelRecent = new Map<string, number>();
    for (const row of recentRows) {
      userRecent.set(row.userId, (userRecent.get(row.userId) ?? 0) + 1);
      if (row.channelId) channelRecent.set(row.channelId, (channelRecent.get(row.channelId) ?? 0) + 1);
    }
    for (const row of recentAttemptRows) {
      executionChannelRecent.set(row.channelId, (executionChannelRecent.get(row.channelId) ?? 0) + 1);
    }
    return {
      users: userOptions.map((item) => ({ ...item, recentCount: userRecent.get(item.id) ?? 0 })),
      channels: channelOptions.map((item) => ({ ...item, recentCount: channelRecent.get(item.id) ?? 0 })),
      executionChannels: channelOptions
        .filter((item) => item.type !== 'aggregate')
        .map((item) => ({ ...item, recentCount: executionChannelRecent.get(item.id) ?? 0 })),
    };
  }

  private async list(ownerId: string | undefined, filters: OwnRequestFilters & Partial<PlatformRequestFilters>) {
    const { page, group, model, from, until, apiKeyId, channelId, executionChannelId, reviewOnly } = filters;
    const userId = ownerId ?? filters.userId;
    const routedToChannel =
      ownerId === undefined && executionChannelId
        ? this.db
            .select({ id: requestAttempts.id })
            .from(requestAttempts)
            .where(and(eq(requestAttempts.requestId, requests.id), eq(requestAttempts.channelId, executionChannelId)))
        : undefined;
    const rows = await paginate(
      this.db
        .select({
          request: requests,
          username: users.username,
          usage: requestUsage,
          channelName: channels.name,
          channelType: channels.type,
          apiKeyName: apiKeys.name,
        })
        .from(requests)
        .innerJoin(users, eq(requests.userId, users.id))
        .leftJoin(channels, eq(requests.channelId, channels.id))
        .leftJoin(apiKeys, eq(requests.apiKeyId, apiKeys.id))
        .leftJoin(requestUsage, eq(requests.id, requestUsage.requestId))
        .where(
          and(
            group === 'regular' ? notInArray(requests.endpoint, decisionEndpoints) : undefined,
            group === 'decisions' ? inArray(requests.endpoint, decisionEndpoints) : undefined,
            userId ? eq(requests.userId, userId) : undefined,
            apiKeyId ? eq(requests.apiKeyId, apiKeyId) : undefined,
            channelId ? eq(requests.channelId, channelId) : undefined,
            routedToChannel ? exists(routedToChannel) : undefined,
            from ? gte(requests.receivedAt, new Date(from)) : undefined,
            until ? lt(requests.receivedAt, new Date(until)) : undefined,
            containsText(requests.requestedModel, model ?? ''),
            reviewOnly ? and(eq(requests.status, 'needs_review'), eq(requests.billingEnabled, true)) : undefined,
          ),
        )
        .orderBy(desc(requests.receivedAt), desc(requests.id))
        .$dynamic(),
      page,
    );
    const { items: pageRows, hasMore } = toPage(rows);
    const attempts =
      ownerId === undefined && pageRows.length > 0
        ? await this.db
            .select({
              id: requestAttempts.id,
              requestId: requestAttempts.requestId,
              channelId: requestAttempts.channelId,
              channelName: requestAttempts.channelName,
            })
            .from(requestAttempts)
            .where(
              inArray(
                requestAttempts.requestId,
                pageRows.map(({ request }) => request.id),
              ),
            )
            .orderBy(asc(requestAttempts.sequence))
        : [];
    return {
      currency: this.pricing.currency,
      hasMore,
      items: pageRows.map(({ request: r, username, usage: u, channelName, channelType, apiKeyName }) => ({
        id: r.id,
        username,
        apiKeyId: r.apiKeyId,
        apiKeyName,
        reasoningEffort: r.reasoningEffort,
        ttftMs: r.ttftMs,
        outputTps: r.outputTps,
        model: r.requestedModel,
        endpoint: r.endpoint,
        transport: r.transport,
        channelId: r.channelId,
        channelName,
        channelType,
        executionChannels: attempts
          .filter((attempt) => attempt.requestId === r.id)
          .map(({ id, channelId, channelName }) => ({ id, channelId, channelName })),
        status: r.status,
        billingEnabled: r.billingEnabled,
        usageFinal: r.usageFinal,
        usageEstimate: r.usageEstimate,
        reservedAmount: formatMoney(r.reservedMicros),
        heldAmount: formatMoney(r.heldMicros),
        chargedAmount: r.chargedMicros === null ? null : formatMoney(r.chargedMicros),
        quotedAmount: r.quotedMicros === null ? null : formatMoney(r.quotedMicros),
        pricing: ownerId ? publicPricingSnapshot(r.pricingSnapshot) : r.pricingSnapshot,
        streaming: r.streaming,
        httpStatus: r.httpStatus,
        receivedAt: r.receivedAt.toISOString(),
        durationMs: r.finishedAt ? r.finishedAt.getTime() - r.receivedAt.getTime() : null,
        errorCode: r.errorCode,
        upstreamRequestId: r.upstreamRequestId,
        usage: u ? displayUsage(r, u) : null,
      })),
    };
  }
}

import { serviceToken } from '@fraqjs/kernel';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import { AppError } from '../../core/errors.ts';
import type { CredentialVault } from '../../core/vault.ts';
import { recordAudit } from '../auth/audit.ts';
import type { AuthService, Principal } from '../auth/service.ts';
import type { Database, Transaction } from '../database/client.ts';
import type { SubscriptionProvider } from '../database/schema/index.ts';
import { channels, subscriptionAccounts } from '../database/schema/index.ts';
import { channelProxy } from '../outbound/channel-proxy.ts';
import { estimateCycleUsage } from './cycle.ts';
import type { PreparedAccountCredentials } from './driver.ts';
import type { SubscriptionQuota } from './plan.ts';
import type { SubscriptionRuntime } from './runtime.ts';
import type {
  ConsumeResetCreditInput,
  CredentialInput,
  FetchSubscriptionModelsInput,
  SetCycleResetInput,
} from './schemas.ts';

/** 订阅账号管理：接入与授权、额度和重置卡查询、周期用量及拉取可用模型，具体平台逻辑由驱动提供。 */
export class SubscriptionService {
  static readonly token = serviceToken<SubscriptionService>('ohmyapi/subscription');

  private readonly db: Database;
  private readonly auth: AuthService;
  private readonly vault: CredentialVault;
  private readonly runtime: SubscriptionRuntime;
  constructor(deps: { db: Database; auth: AuthService; vault: CredentialVault; runtime: SubscriptionRuntime }) {
    this.db = deps.db;
    this.auth = deps.auth;
    this.vault = deps.vault;
    this.runtime = deps.runtime;
  }

  /** 定期清理过期的授权会话，并提前刷新即将过期的订阅令牌。 */
  async maintain() {
    for (const driver of this.runtime.allDrivers()) driver.maintain?.();
    await this.runtime.refreshExpiringTokens().catch(() => {});
  }

  /** 订阅账号当前正在执行的请求数，供管理页面展示。 */
  activeRequests(accountId: string) {
    return this.runtime.activeRequests(accountId);
  }

  accountEmail(encrypted: string, provider: SubscriptionProvider = 'openai'): string | null {
    try {
      const raw = JSON.parse(this.vault.decrypt(encrypted));
      return this.runtime.driver(provider).extractEmail(raw);
    } catch {
      return null;
    }
  }

  private invalidateAccount(id: string, provider?: SubscriptionProvider) {
    if (provider) this.runtime.driver(provider).invalidateAccount(id);
    else for (const driver of this.runtime.allDrivers()) driver.invalidateAccount(id);
  }

  consumeAuthorization(principal: Principal, callbackUrl: string, provider: SubscriptionProvider) {
    this.runtime.driver(provider).consumeOAuth?.(principal.user.id, callbackUrl);
  }

  async prepareCredentials(principal: Principal, input: CredentialInput, proxyUrl: string | null) {
    await this.auth.authorized(principal, { admin: true }, async () => {});
    return this.runtime.driver(input.provider).prepareCredentials(principal.user.id, input, proxyUrl);
  }

  async saveAccount(
    tx: Transaction,
    input: { id?: string; name: string; enabled: boolean; maxConcurrent: number; provider: SubscriptionProvider },
    credentials?: PreparedAccountCredentials,
  ) {
    const driver = this.runtime.driver(input.provider);
    const [existing] = input.id
      ? await tx
          .select()
          .from(subscriptionAccounts)
          .where(and(eq(subscriptionAccounts.id, input.id), isNull(subscriptionAccounts.deletedAt)))
          .for('update')
      : [];
    if (existing && existing.provider !== input.provider)
      throw new AppError('bad_request', '订阅平台不可更改，请新建渠道');
    if (input.id && !existing) throw new AppError('not_found', '订阅账号不存在');
    if (
      existing &&
      credentials?.verifyIdentity &&
      (existing.accountId !== credentials.accountId || existing.userId !== credentials.userId)
    )
      throw new AppError('bad_request', '新凭据属于其他账号，请新建订阅渠道');
    if (credentials) {
      if (existing && driver.mergeCredentials) {
        const raw = JSON.parse(this.vault.decrypt(existing.credentialEncrypted));
        credentials = driver.mergeCredentials(raw, credentials);
      }
      const [duplicate] = await tx
        .select({ id: subscriptionAccounts.id })
        .from(subscriptionAccounts)
        .where(
          and(
            eq(subscriptionAccounts.provider, input.provider),
            eq(subscriptionAccounts.accountId, credentials.accountId),
            eq(subscriptionAccounts.userId, credentials.userId),
            isNull(subscriptionAccounts.deletedAt),
          ),
        );
      if (duplicate && duplicate.id !== input.id)
        throw new AppError('conflict', '该订阅账号已存在，请编辑对应订阅渠道');
    }
    const values = {
      name: input.name,
      provider: input.provider,
      enabled: input.enabled,
      maxConcurrent: input.maxConcurrent,
    };
    const secret = credentials && {
      accountId: credentials.accountId,
      userId: credentials.userId,
      credentialEncrypted: this.vault.encrypt(JSON.stringify(credentials.payload)),
      expiresAt: credentials.expiresAt,
      errorCode: null,
      cooldownUntil: null,
      modelCooldowns: {},
    };
    let row: { id: string };
    if (existing) {
      [row] = await tx
        .update(subscriptionAccounts)
        .set({ ...values, ...secret })
        .where(eq(subscriptionAccounts.id, existing.id))
        .returning({ id: subscriptionAccounts.id });
    } else {
      if (!secret) throw new AppError('bad_request', driver.missingCredentialsMessage);
      const [created] = await tx
        .insert(subscriptionAccounts)
        .values({ ...values, ...secret })
        .onConflictDoNothing()
        .returning({ id: subscriptionAccounts.id });
      if (!created) throw new AppError('conflict', '该订阅账号已存在，请编辑对应订阅渠道');
      row = created;
    }
    this.invalidateAccount(row.id, input.provider);
    return row.id;
  }

  async setAccountEnabled(tx: Transaction, id: string, enabled: boolean) {
    const [account] = await tx
      .update(subscriptionAccounts)
      .set({ enabled })
      .where(and(eq(subscriptionAccounts.id, id), isNull(subscriptionAccounts.deletedAt)))
      .returning({ id: subscriptionAccounts.id, provider: subscriptionAccounts.provider });
    if (!account) throw new AppError('not_found', '订阅账号不存在');
    this.invalidateAccount(id, account.provider);
  }

  /** 在事务内锁定并校验源账号与目标账号属于同一订阅平台，供渠道配置批量同步使用。 */
  async lockSameProviderAccounts(tx: Transaction, sourceAccountId: string, targetAccountIds: string[]) {
    const accountIds = [sourceAccountId, ...targetAccountIds].sort();
    const accountRows = await tx
      .select({
        id: subscriptionAccounts.id,
        provider: subscriptionAccounts.provider,
        maxConcurrent: subscriptionAccounts.maxConcurrent,
      })
      .from(subscriptionAccounts)
      .where(and(inArray(subscriptionAccounts.id, accountIds), isNull(subscriptionAccounts.deletedAt)))
      .orderBy(subscriptionAccounts.id)
      .for('update');
    const accountById = new Map(accountRows.map((row) => [row.id, row]));
    const sourceAccount = accountById.get(sourceAccountId);
    if (!sourceAccount) throw new AppError('not_found', '模板渠道的订阅账号不存在');
    for (const targetId of targetAccountIds) {
      const account = accountById.get(targetId);
      if (!account) throw new AppError('not_found', '目标渠道的订阅账号不存在');
      if (account.provider !== sourceAccount.provider)
        throw new AppError('bad_request', '只能同步到同一订阅平台的渠道');
    }
    return sourceAccount;
  }

  /** 在事务内批量同步订阅账号并发上限。 */
  async updateAccountsConcurrency(tx: Transaction, accountIds: string[], maxConcurrent: number) {
    if (!accountIds.length) return;
    await tx
      .update(subscriptionAccounts)
      .set({ maxConcurrent })
      .where(and(inArray(subscriptionAccounts.id, accountIds), isNull(subscriptionAccounts.deletedAt)));
  }

  async removeAccount(tx: Transaction, id: string) {
    const [row] = await tx
      .select()
      .from(subscriptionAccounts)
      .where(and(eq(subscriptionAccounts.id, id), isNull(subscriptionAccounts.deletedAt)))
      .for('update');
    if (!row) throw new AppError('not_found', '订阅账号不存在');
    if (this.runtime.concurrency.active(id)) throw new AppError('conflict', '请等待该渠道请求结束后再删除');
    await tx
      .update(subscriptionAccounts)
      .set({ deletedAt: new Date(), enabled: false })
      .where(eq(subscriptionAccounts.id, id));
  }

  async startOAuth(principal: Principal, provider: SubscriptionProvider = 'openai') {
    const start = this.runtime.driver(provider).startOAuth;
    if (!start) throw new AppError('bad_request', '当前订阅平台不支持 OAuth 授权');
    return this.auth.authorized(principal, { admin: true }, async () => start(principal.user.id));
  }

  async refresh(principal: Principal, channelId: string) {
    const id = await this.accountForChannel(principal, channelId);
    const provider = await this.runtime.provider(id);
    const refreshToken = this.runtime.driver(provider).refreshToken;
    if (!refreshToken) throw new AppError('bad_request', '请在渠道接入设置中更换凭据');
    try {
      await refreshToken(id, true);
      this.invalidateAccount(id, provider);
    } catch {
      throw new AppError('bad_request', '刷新失败，请检查账号状态或重新授权');
    }
    return { success: true };
  }

  /** 按渠道查询完整订阅额度（含控制台展示用的邮箱与套餐形态字段）。 */
  async channelQuota(principal: Principal, channelId: string, force = false): Promise<SubscriptionQuota> {
    const { id, provider } = await this.enabledAccountForChannel(principal, channelId);
    return this.runtime.driver(provider).getQuota(id, force);
  }

  /** 按渠道的订阅平台查询公开 API 额度窗口；Antigravity 返回 Gemini 额度池的窗口。 */
  async quota(principal: Principal, channelId: string) {
    const { id, provider } = await this.enabledAccountForChannel(principal, channelId);
    const quota = await this.runtime.driver(provider).getQuota(id);
    return {
      provider,
      plan: quota.plan,
      fiveHour: quota.fiveHour,
      sevenDay: quota.sevenDay,
      fetchedAt: quota.fetchedAt,
    };
  }

  async listOpenAIResetCredits(principal: Principal, channelId: string) {
    const { id, provider } = await this.enabledAccountForChannel(principal, channelId);
    const resetCredits = this.runtime.driver(provider).resetCredits;
    if (!resetCredits) throw new AppError('bad_request', '当前订阅平台不支持重置卡');
    return resetCredits.list(id);
  }

  async consumeOpenAIResetCredit(principal: Principal, input: ConsumeResetCreditInput) {
    const { id, provider } = await this.enabledAccountForChannel(principal, input.channelId);
    const resetCredits = this.runtime.driver(provider).resetCredits;
    if (!resetCredits) throw new AppError('bad_request', '当前订阅平台不支持重置卡');
    try {
      const result = await resetCredits.consume(id, input.creditId, input.redeemRequestId);
      // 上游已完成的兑换不因本地状态更新失败而被报告为使用失败。
      const cooldownCleared =
        result.windowsReset > 0
          ? await this.db
              .update(subscriptionAccounts)
              .set({ cooldownUntil: null })
              .where(eq(subscriptionAccounts.id, id))
              .then(
                () => true,
                () => false,
              )
          : true;
      return { ...result, cooldownCleared };
    } finally {
      this.invalidateAccount(id, provider);
    }
  }

  /**
   * 当前 7d 周期的等效 API 费用估算。周期起点取上游 resetsAt − 7d；支持手动重置的平台
   * 由管理员填写，落在当前上游周期内时取较晚者。上游额度不可用时退回最近 7 天。
   */
  async cycleUsage(principal: Principal, channelId: string) {
    const id = await this.accountForChannel(principal, channelId);
    const [account] = await this.db
      .select({
        provider: subscriptionAccounts.provider,
        enabled: subscriptionAccounts.enabled,
        cycleResetAt: subscriptionAccounts.cycleResetAt,
      })
      .from(subscriptionAccounts)
      .where(and(eq(subscriptionAccounts.id, id), isNull(subscriptionAccounts.deletedAt)));
    if (!account?.enabled) throw new AppError('bad_request', '渠道未启用或已删除');
    const driver = this.runtime.driver(account.provider);
    // Antigravity 以 Gemini 额度池作为账号额度；第三方模型的额度池很少使用，不单独计算。
    const quota = await driver.getQuota(id).catch(() => null);
    const now = new Date();
    const week = 7 * 24 * 60 * 60 * 1000;
    const resetsAt = quota?.sevenDay?.resetsAt ? new Date(quota.sevenDay.resetsAt) : null;
    const upstream = resetsAt !== null && resetsAt.getTime() > now.getTime();
    let startsAt = new Date((upstream ? resetsAt.getTime() : now.getTime()) - week);
    let source: 'upstream' | 'manual' | 'rolling' = upstream ? 'upstream' : 'rolling';
    const manual = driver.capabilities.supportsManualCycleReset ? account.cycleResetAt : null;
    const manualActive = !!manual && manual.getTime() > startsAt.getTime() && manual.getTime() <= now.getTime();
    if (manual && manualActive) {
      startsAt = manual;
      source = 'manual';
    }
    const usage = await estimateCycleUsage(this.db, id, startsAt, now);
    const usedPercent = upstream ? (quota?.sevenDay?.usedPercent ?? null) : null;
    // 已用比例过低时取整误差会被放大，不推算整个周期的额度。
    const projectedAmount =
      usedPercent !== null && usedPercent >= 5 ? ((Number(usage.amount) * 100) / usedPercent).toFixed(6) : null;
    return {
      provider: account.provider,
      startsAt: startsAt.toISOString(),
      resetsAt: upstream ? resetsAt.toISOString() : null,
      source,
      manualResetAt: manual?.toISOString() ?? null,
      manualResetActive: manualActive,
      usedPercent,
      projectedAmount,
      ...usage,
    };
  }

  async setCycleReset(principal: Principal, input: SetCycleResetInput) {
    const id = await this.accountForChannel(principal, input.channelId);
    const resetAt = input.resetAt ? new Date(input.resetAt) : null;
    if (resetAt && resetAt.getTime() > Date.now() + 60_000)
      throw new AppError('bad_request', '重置时刻不能晚于当前时间');
    return this.auth.authorized(principal, { admin: true }, async (tx, actor) => {
      const [account] = await tx
        .select({ provider: subscriptionAccounts.provider, cycleResetAt: subscriptionAccounts.cycleResetAt })
        .from(subscriptionAccounts)
        .where(and(eq(subscriptionAccounts.id, id), isNull(subscriptionAccounts.deletedAt)))
        .for('update');
      if (!account || !this.runtime.driver(account.provider).capabilities.supportsManualCycleReset)
        throw new AppError('bad_request', '当前订阅平台不支持手动填写重置时刻');
      await tx.update(subscriptionAccounts).set({ cycleResetAt: resetAt }).where(eq(subscriptionAccounts.id, id));
      await recordAudit(tx, {
        actorId: actor.id,
        action: 'subscription.cycle_reset',
        targetType: 'subscription_account',
        targetId: id,
        metadata: {
          previous: account.cycleResetAt?.toISOString() ?? null,
          resetAt: resetAt?.toISOString() ?? null,
        },
      });
      return { success: true };
    });
  }

  async models(principal: Principal, input: FetchSubscriptionModelsInput) {
    const id = input.channelId ? await this.accountForChannel(principal, input.channelId) : undefined;
    const provider = id ? await this.runtime.provider(id) : input.provider;
    if (provider !== input.provider) throw new AppError('bad_request', '订阅平台与已保存渠道不匹配');
    const driver = this.runtime.driver(provider);
    if (!driver.fetchModels) throw new AppError('bad_request', '当前订阅平台不支持拉取模型，请手动添加');
    const proxyUrl = await channelProxy(this.auth, this.vault, principal, input.channelId, input.proxyUrl);
    const prepared = await driver.prepareCredentials(principal.user.id, input, proxyUrl);
    if (!prepared && !id) throw new AppError('bad_request', '请先导入凭据或完成 OAuth 授权，再拉取模型');
    if (prepared?.expiresAt && prepared.expiresAt.getTime() <= Date.now())
      throw new AppError('bad_request', '凭据已过期，请重新授权或导入新凭据');
    try {
      return await driver.fetchModels({ accountId: id, prepared, proxyUrl });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('bad_request', '获取订阅模型失败，请检查账号和出站代理，或手动添加模型');
    }
  }

  private async enabledAccountForChannel(principal: Principal, channelId: string) {
    const id = await this.accountForChannel(principal, channelId);
    const [account] = await this.db
      .select({ provider: subscriptionAccounts.provider, enabled: subscriptionAccounts.enabled })
      .from(subscriptionAccounts)
      .where(and(eq(subscriptionAccounts.id, id), isNull(subscriptionAccounts.deletedAt)));
    if (!account?.enabled) throw new AppError('bad_request', '订阅渠道未启用');
    return { id, provider: account.provider };
  }

  private async accountForChannel(principal: Principal, channelId: string) {
    return this.auth.authorized(principal, { admin: true }, async (tx) => {
      const [channel] = await tx
        .select({ accountId: channels.subscriptionAccountId })
        .from(channels)
        .where(and(eq(channels.id, channelId), eq(channels.type, 'subscription'), isNull(channels.deletedAt)));
      if (!channel?.accountId) throw new AppError('not_found', '订阅渠道不存在');
      return channel.accountId;
    });
  }
}

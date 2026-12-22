import type { GatewayRequest } from '@ohmyapi/protocols';
import type { RequestLifecycle, ResponseObserver } from '@ohmyapi/relay';

import type { CredentialVault } from '../../core/vault.ts';
import type { Database } from '../database/client.ts';
import type { channels, Endpoint, SubscriptionProvider } from '../database/schema/index.ts';
import type { OutboundHttp } from '../outbound/index.ts';
import type { SubscriptionConcurrency } from './concurrency.ts';
import type { SubscriptionQuota } from './plan.ts';
import type { SubscriptionProviderCapabilities } from './providers.ts';
import type { CredentialInput } from './schemas.ts';

export type SubscriptionNoExecution = 'redirect' | 'http_error' | 'error_event' | 'not_api_response';

export interface SubscriptionUsageObserver extends ResponseObserver {
  readonly failed: boolean;
  readonly errorMessage?: string;
}

export interface SubscriptionForwardConfig {
  readonly streamIdleTimeoutMs: number;
  readonly maxUsageEventBytes: number;
  readonly maxUsageBodyBytes: number;
}

export interface SubscriptionForwardOptions {
  upstream: Response;
  endpoint: Endpoint;
  streaming: boolean;
  lifecycle: RequestLifecycle;
  collector: SubscriptionUsageObserver;
  config: SubscriptionForwardConfig;
  onCheckpoint: () => Promise<void>;
  onFinish: (noExecution: SubscriptionNoExecution | undefined, errorCode?: string) => Promise<void>;
  onError: (error: unknown) => void;
  stopAtTerminal?: boolean;
  estimateOnDisconnect?: boolean;
}

export type SubscriptionForwardFn<T extends SubscriptionForwardOptions> = (options: T) => Promise<Response>;

export type SubscriptionForwardHandler = <T extends SubscriptionForwardOptions>(
  options: T,
  forward: SubscriptionForwardFn<T>,
) => Promise<Response>;

export type SubscriptionPrepareRequestOptions = {
  userId: string;
  channel: typeof channels.$inferSelect;
  gatewayRequest: GatewayRequest;
  foreignHistory: number;
  vault: CredentialVault;
  signal: AbortSignal;
  reservation?: () => void;
};

export type SubscriptionPreparedRequest = {
  billingRequest?: GatewayRequest;
  fastMultiplier?: number;
  fastRequested?: boolean;
  forwardResponse?: SubscriptionForwardHandler;
  url: string;
  headers: Headers;
  body: Buffer<ArrayBuffer>;
  release?: () => void;
  usesModelOutputLimit?: boolean;
  onResponse?: (response: Response) => Promise<void>;
};

export type SubscriptionPrepareWebSocketTurnOptions = {
  userId: string;
  channel: typeof channels.$inferSelect;
  gatewayRequest: GatewayRequest;
  foreignHistory: number;
  vault: CredentialVault;
  signal: AbortSignal;
  handshake: boolean;
  reservation?: () => void;
};

export type SubscriptionPreparedWebSocketTurn = {
  body: Record<string, unknown>;
  billingRequest?: GatewayRequest;
  fastMultiplier?: number;
  fastRequested?: boolean;
  release?: () => void;
  usesModelOutputLimit?: boolean;
  url?: string;
  headers?: Headers;
  onHandshakeResponse?: (status: number, headers: Headers) => Promise<void>;
};

export interface SubscriptionChannelAdapter {
  prepareRequest(
    options: SubscriptionPrepareRequestOptions,
  ): SubscriptionPreparedRequest | Promise<SubscriptionPreparedRequest>;
  prepareWebSocketTurn?(
    options: SubscriptionPrepareWebSocketTurnOptions,
  ): SubscriptionPreparedWebSocketTurn | Promise<SubscriptionPreparedWebSocketTurn>;
  forwardResponse?: SubscriptionForwardHandler;
}

export interface PreparedAccountCredentials {
  accountId: string;
  userId: string;
  expiresAt: Date | null;
  payload: Record<string, unknown>;
  /** 更新已有账号时是否校验 accountId/userId 一致（OAuth 账号不可替换为其他账号，静态 API Key 允许替换）。 */
  verifyIdentity: boolean;
}

export interface ResetCreditItem {
  id: string;
  expiresAt: string | null;
  supported: boolean;
  usable: boolean;
}

export interface ResetCreditsList {
  credits: ResetCreditItem[];
  availableCount: number;
}

export interface ConsumeResetCreditResult {
  windowsReset: number;
}

export interface SubscriptionDriverContext {
  readonly db: Database;
  readonly vault: CredentialVault;
  readonly outbound: OutboundHttp;
  readonly concurrency: SubscriptionConcurrency;
  isStopped(): boolean;
}

export interface SubscriptionDriver {
  readonly provider: SubscriptionProvider;
  readonly capabilities: SubscriptionProviderCapabilities;
  readonly adapter: SubscriptionChannelAdapter;
  readonly missingCredentialsMessage: string;

  /** 从已解密的凭据对象提取展示用邮箱；静态 API Key 等无邮箱平台返回 null。 */
  extractEmail(raw: unknown): string | null;

  startOAuth?(actorId: string): { url: string };
  consumeOAuth?(actorId: string, callbackUrl: string): void;
  prepareCredentials(
    actorId: string,
    input: CredentialInput,
    proxyUrl: string | null,
  ): Promise<PreparedAccountCredentials | undefined>;
  mergeCredentials?(existingRaw: unknown, next: PreparedAccountCredentials): PreparedAccountCredentials;

  refreshToken?(accountId: string, force?: boolean): Promise<void>;
  getQuota(accountId: string, force?: boolean): Promise<SubscriptionQuota>;
  fetchModels?(options: {
    accountId?: string;
    prepared?: PreparedAccountCredentials;
    proxyUrl: string | null;
  }): Promise<{ names: string[]; ignored: number }>;

  readonly resetCredits?: {
    list(accountId: string): Promise<ResetCreditsList>;
    consume(accountId: string, creditId: string, redeemRequestId: string): Promise<ConsumeResetCreditResult>;
  };

  maintain?(): void;
  invalidateAccount(accountId: string): void;
  dispose(): void | Promise<void>;
}

import { AppError } from '../../../core/errors.ts';
import type { OutboundFetch } from '../../outbound/index.ts';
import { authorizeScope, clientId, completeClaudeOAuthCredentials, exchangeClaudeCode, redirectUri } from './client.ts';
import type { ClaudeCredentials } from './credentials.ts';

import { createHash, randomBytes } from 'node:crypto';

function parseCallback(callbackUrl: string) {
  const url = new URL(callbackUrl);
  if (`${url.origin}${url.pathname}` !== redirectUri || url.username || url.password)
    throw new AppError('bad_request', '回调地址无效');
  const codes = url.searchParams.getAll('code');
  const states = url.searchParams.getAll('state');
  if (url.searchParams.has('error') || codes.length !== 1 || states.length > 1)
    throw new AppError('bad_request', '授权未完成');
  // CPA 兼容 code#state；查询参数和片段中的 state 必须指向同一次授权。
  const [code, codeState, ...extra] = codes[0].split('#');
  const candidates = [...states, codeState, decodeURIComponent(url.hash.slice(1))].filter(Boolean);
  const state = candidates[0] ?? '';
  if (!code || !state || extra.length || candidates.some((candidate) => candidate !== state))
    throw new AppError('bad_request', '授权回调不匹配');
  return { code, state };
}

export class ClaudeOAuth {
  private readonly abort = new AbortController();
  private readonly sessions = new Map<
    string,
    {
      actorId: string;
      verifier: string;
      expiresAt: number;
      code?: string;
      tokens?: ReturnType<typeof exchangeClaudeCode>;
      credentials?: Promise<ClaudeCredentials>;
    }
  >();

  prune() {
    for (const [state, entry] of this.sessions) if (entry.expiresAt <= Date.now()) this.sessions.delete(state);
  }

  start(actorId: string) {
    this.prune();
    if (this.sessions.size >= 500) throw new AppError('too_many_requests', '授权会话过多，请稍后重试');
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    this.sessions.set(state, { actorId, verifier, expiresAt: Date.now() + 30 * 60_000 });
    const url = new URL('https://claude.ai/oauth/authorize');
    url.search = new URLSearchParams({
      code: 'true',
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: authorizeScope,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state,
    }).toString();
    return { url: url.toString() };
  }

  async complete(actorId: string, callbackUrl: string, request: OutboundFetch) {
    const { code, state } = parseCallback(callbackUrl);
    const entry = this.sessions.get(state);
    if (!entry || entry.actorId !== actorId || entry.expiresAt <= Date.now())
      throw new AppError('bad_request', '授权会话无效或已过期');
    if (entry.code && entry.code !== code) throw new AppError('bad_request', '授权回调不匹配');
    entry.code = code;
    // 授权码只兑换一次；网络结果不确定时要求重新授权，避免重放已消费的授权码。
    entry.tokens ??= exchangeClaudeCode(code, state, entry.verifier, request, this.abort.signal).catch(() => {
      this.sessions.delete(state);
      throw new AppError('bad_request', 'Claude 授权码兑换失败');
    });
    entry.credentials ??= entry.tokens
      .then((tokens) => completeClaudeOAuthCredentials(tokens, request, this.abort.signal))
      .catch((error) => {
        entry.credentials = undefined;
        if (error instanceof AppError) throw error;
        throw new AppError('bad_request', 'Claude 账户信息获取失败');
      });
    return entry.credentials;
  }

  consume(actorId: string, callbackUrl: string) {
    const { state } = parseCallback(callbackUrl);
    if (this.sessions.get(state)?.actorId === actorId) this.sessions.delete(state);
  }

  dispose() {
    this.abort.abort();
    this.sessions.clear();
  }
}

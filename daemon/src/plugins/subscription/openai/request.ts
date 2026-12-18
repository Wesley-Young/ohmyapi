import { GatewayError } from '@ohmyapi/protocols';

import type { Endpoint } from '../../database/schema/index.ts';
import { providerSupports } from '../providers.ts';

import { createHash } from 'node:crypto';

const removedResponseFields = [
  'max_output_tokens',
  'max_completion_tokens',
  'temperature',
  'top_p',
  'frequency_penalty',
  'presence_penalty',
  'metadata',
  'user',
  'prompt_cache_retention',
  'safety_identifier',
  'stream_options',
  'truncation',
] as const;

function ensureWebSearchToolForHistory(body: Record<string, unknown>, input: Record<string, unknown>[]) {
  const itemType = (item: Record<string, unknown>) => (typeof item.type === 'string' ? item.type.trim() : '');
  if (!input.some((item) => itemType(item) === 'web_search_call')) return;
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const additionalTools = input
    .filter((item) => itemType(item) === 'additional_tools')
    .flatMap((item) => (Array.isArray(item.tools) ? item.tools : []));
  const declaredTools = [...tools, ...additionalTools];
  if (
    declaredTools.some(
      (tool) =>
        tool &&
        typeof tool === 'object' &&
        !Array.isArray(tool) &&
        typeof tool.type === 'string' &&
        tool.type.trim().startsWith('web_search'),
    )
  )
    return;

  // 回放搜索历史时，上游要求声明搜索工具，否则会报 response protection is unavailable。
  body.tools = [...tools, { type: 'web_search', external_web_access: false }];
  const choice = body.tool_choice;
  if (
    declaredTools.length === 0 &&
    (choice == null || (typeof choice === 'string' && ['', 'auto', 'none'].includes(choice.trim().toLowerCase())))
  )
    body.tool_choice = 'none';
}

function isStandaloneFunctionCallOutput(item: Record<string, unknown>) {
  if (item.type !== 'function_call_output') return false;
  if (item.call_id != null && (typeof item.call_id !== 'string' || item.call_id.trim() !== '')) return false;
  return (
    (typeof item.name === 'string' && item.name.trim() !== '') ||
    (typeof item.id === 'string' && item.id.startsWith('fco_'))
  );
}

export function prepareBody(parsed: Record<string, unknown>, endpoint: Endpoint, options?: { websocket?: boolean }) {
  if (!providerSupports('openai', endpoint))
    throw new GatewayError(
      400,
      'subscription_endpoint_unsupported',
      'OpenAI subscriptions support Responses and compact only',
    );
  if (options?.websocket && endpoint !== '/v1/responses')
    throw new GatewayError(400, 'subscription_endpoint_unsupported', 'Responses WebSocket only supports /v1/responses');
  const body = structuredClone(parsed);
  if (body.service_tier == null) delete body.service_tier;
  else {
    const tier = typeof body.service_tier === 'string' ? body.service_tier.trim().toLowerCase() : '';
    if (!['auto', 'default', 'scale', 'flex', 'fast', 'priority'].includes(tier))
      throw new GatewayError(
        400,
        'invalid_request',
        'service_tier must be auto, default, scale, flex, fast or priority',
      );
    body.service_tier = tier === 'fast' ? 'priority' : tier;
  }
  if (typeof body.input === 'string') body.input = [{ role: 'user', content: body.input }];
  if (!Array.isArray(body.input)) throw new GatewayError(400, 'invalid_request', 'input must be a string or an array');
  for (const item of body.input) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new GatewayError(400, 'invalid_request', 'Each input item must be an object');
    if (item.type === 'item_reference')
      throw new GatewayError(
        400,
        'unsupported_billing_mode',
        'Send full input items instead of stored item references',
      );
    if (['function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output'].includes(item.type)) {
      if (isStandaloneFunctionCallOutput(item)) {
        // Codex 独立注入的外部上下文（如 ExternalMessage / fco_*）本身不带 call_id，
        // 不能把 item.id 提升为 call_id，否则上游会因找不到对应 function_call 返回 400。
        delete item.call_id;
      } else if (
        options?.websocket &&
        typeof item.call_id === 'string' &&
        item.call_id.length > 0 &&
        item.call_id.length <= 64
      ) {
        // WebSocket 增量续链（previous_response_id）时，上游连接内保存的是原始 call_id（如 call_*），
        // 必须原样保留以与上一轮的 function_call / custom_tool_call 配对。
      } else {
        const id = item.call_id ?? item.id;
        if (typeof id !== 'string' || !id) throw new GatewayError(400, 'invalid_request', 'Tool calls require call_id');
        const prefix = item.type.startsWith('custom_') ? 'ctc_' : 'fc_';
        const normalized = id.startsWith(prefix) ? id : `${prefix}${id.replace(/^call_/, '')}`;
        item.call_id =
          normalized.length <= 64
            ? normalized
            : `${prefix}${createHash('sha256').update(id).digest('hex').slice(0, 60)}`;
      }
    }
    // store=false 的多轮请求保留完整内容和加密上下文，移除会触发服务端查找的 ID。
    delete item.id;
    if (item.type === 'reasoning') {
      delete item.call_id;
      item.summary ??= [];
    }
  }
  if (body.instructions != null && typeof body.instructions !== 'string')
    throw new GatewayError(400, 'invalid_request', 'instructions must be a string');
  if (endpoint === '/v1/responses/compact') {
    if (body.stream === true || body.tools != null)
      throw new GatewayError(400, 'invalid_request', 'compact does not accept streaming or tools');
    const allowed = new Set(['model', 'input', 'instructions', 'service_tier']);
    for (const key of Object.keys(body)) if (!allowed.has(key)) delete body[key];
    return body;
  }
  body.store = false;
  if (options?.websocket) delete body.stream;
  else body.stream = true;
  for (const field of removedResponseFields) delete body[field];
  const instructions: string[] = [];
  for (const item of body.input as Record<string, unknown>[]) {
    if (!item || typeof item !== 'object' || item.role !== 'system') continue;
    if (typeof item.content === 'string') instructions.push(item.content);
    else if (Array.isArray(item.content))
      for (const block of item.content) if (typeof block?.text === 'string') instructions.push(block.text);
    item.role = 'developer';
  }
  body.instructions = [...instructions, body.instructions ?? ''].filter(Boolean).join('\n\n');
  if (body.include != null && (!Array.isArray(body.include) || body.include.some((value) => typeof value !== 'string')))
    throw new GatewayError(400, 'invalid_request', 'include must be an array of strings');
  body.include = [...new Set([...((body.include as string[] | undefined) ?? []), 'reasoning.encrypted_content'])];
  ensureWebSearchToolForHistory(body, body.input as Record<string, unknown>[]);
  return body;
}

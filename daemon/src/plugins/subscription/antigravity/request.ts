import { GatewayError } from '@ohmyapi/protocols';

import { createHash, randomUUID } from 'node:crypto';

type Data = Record<string, unknown>;
const object = (value: unknown): Data | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : undefined;

function isClaudeTarget(model: string) {
  const name = model.trim().toLowerCase().split('/').at(-1) ?? '';
  return (
    name.includes('claude') ||
    name.startsWith('fable-') ||
    name.startsWith('opus-') ||
    name.startsWith('sonnet-') ||
    name.startsWith('haiku-')
  );
}

function isThoughtOnlyModelTurn(value: unknown) {
  const content = object(value);
  const role = String(content?.role ?? '');
  if (role !== 'model' && role !== 'assistant') return false;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  if (!parts.length) return false;
  return parts.every((item) => {
    const part = object(item);
    return part?.thought === true && part.functionCall === undefined && part.functionResponse === undefined;
  });
}

/** 递归移除 Gemini/Antigravity 不支持的 schema 关键字 discriminator，保留 properties 中同名字段。 */
function stripUnsupportedSchemaKeywords(node: unknown, inMap = false): void {
  if (Array.isArray(node)) {
    for (const item of node) stripUnsupportedSchemaKeywords(item, false);
    return;
  }
  const record = object(node);
  if (!record) return;
  if (!inMap) delete record.discriminator;
  for (const [key, child] of Object.entries(record)) {
    if (inMap) {
      stripUnsupportedSchemaKeywords(child, false);
    } else if (key === 'properties' || key === '$defs' || key === 'definitions' || key === 'patternProperties') {
      stripUnsupportedSchemaKeywords(child, true);
    } else {
      stripUnsupportedSchemaKeywords(child, false);
    }
  }
}

/**
 * 将 Gemini generateContent 请求包装为 v1internal 请求。请求体已统一为 lowerCamelCase 写法。
 * 会话 ID 取首条用户内容的摘要，与官方客户端一样在同一对话内保持稳定。
 */
export function antigravityRequest(model: string, body: Data, projectId: string) {
  const request = structuredClone(body);
  delete request.model;
  delete request.stream;
  // v1internal 不接受 Gemini 的 safetySettings；明确拒绝，避免静默丢弃客户端的安全设置。
  if (request.safetySettings !== undefined)
    throw new GatewayError(400, 'invalid_request', 'safetySettings are not supported by Antigravity channels');
  const contents = Array.isArray(request.contents) ? request.contents : [];
  // 对齐 CPA a27183143：非 Claude 目标丢弃尾部仅含 thought 的 model 轮次，至少保留一条。
  if (!isClaudeTarget(model)) {
    while (contents.length > 1 && isThoughtOnlyModelTurn(contents.at(-1))) contents.pop();
  }
  const firstUser = contents.find((content) => object(content)?.role !== 'model');
  const digest = createHash('sha256')
    .update(JSON.stringify(firstUser ?? {}))
    .digest();
  request.sessionId = `-${digest.readBigUInt64BE() & 0x7fffffffffffffffn}`;
  const generation = object(request.generationConfig);
  if (generation) {
    if (generation.responseJsonSchema !== undefined && generation.responseSchema === undefined) {
      generation.responseSchema = generation.responseJsonSchema;
      delete generation.responseJsonSchema;
    }
    if (generation.responseSchema !== undefined) stripUnsupportedSchemaKeywords(generation.responseSchema);
    // 对齐 CPA normalizeAntigravityV1InternalThinkingLevelDoc：ProtoJSON 枚举要求大写或整数。
    const thinking = object(generation.thinkingConfig);
    if (thinking && typeof thinking.thinkingLevel === 'string') {
      const trimmed = thinking.thinkingLevel.trim();
      if (/^\d+$/.test(trimmed)) thinking.thinkingLevel = Number(trimmed);
      else if (trimmed) thinking.thinkingLevel = trimmed.toUpperCase();
    }
  }
  // 上游按 parametersJsonSchema 接受完整的 JSON Schema。
  for (const tool of Array.isArray(request.tools) ? request.tools : []) {
    const declarations = object(tool)?.functionDeclarations;
    if (!Array.isArray(declarations)) continue;
    for (const item of declarations) {
      const declaration = object(item);
      if (declaration && declaration.parameters !== undefined && declaration.parametersJsonSchema === undefined) {
        declaration.parametersJsonSchema = declaration.parameters;
        delete declaration.parameters;
      }
      if (declaration?.parametersJsonSchema !== undefined)
        stripUnsupportedSchemaKeywords(declaration.parametersJsonSchema);
    }
  }
  // 对齐 CPA antigravity_payload_order.go 的 agent 外层字段顺序。
  return {
    project: projectId,
    requestId: `agent-${randomUUID()}`,
    request,
    model,
    userAgent: 'antigravity',
    requestType: 'agent',
  };
}

/** countTokens 只发送模型和内容；客户端可以直接给出 contents，或放在 generateContentRequest 中。 */
export function antigravityCountTokensRequest(model: string, body: Data) {
  const contents = body.contents ?? object(body.generateContentRequest)?.contents;
  if (!Array.isArray(contents)) throw new GatewayError(400, 'invalid_request', 'contents must be an array');
  return { request: { model: `models/${model}`, contents } };
}

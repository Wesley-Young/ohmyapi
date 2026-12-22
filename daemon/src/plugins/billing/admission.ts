import { GatewayError, type GatewayRequest, isImageEndpoint } from '@ohmyapi/protocols';

import type { Endpoint } from '../database/schema/index.ts';
import { matchRule, ruleTimeMatcher } from '../pricing/rules.ts';
import type { LockedPrice } from '../pricing/service.ts';
import { type SearchRequest, searchRequest } from './search.ts';

/**
 * 图像按张结算，按零上下文选取规则。搜索请求在上游返回前还无法确定上下文，检查所有可能命中的规则。
 */
export function assertRequestPriced(price: LockedPrice, search: SearchRequest, endpoint: Endpoint) {
  const image = isImageEndpoint(endpoint);
  if ((price.rules[0]?.outputKind === 'image') !== image)
    throw new GatewayError(400, 'model_endpoint_mismatch', 'The model output type does not support this endpoint');
  if (image && matchRule(price.rules, price.receivedAt, 0n)?.imagePriceMicros == null)
    throw new GatewayError(503, 'image_price_missing', 'Configure the per-image price before generating images');
  if (!search.kind) return;
  const matchesTime = ruleTimeMatcher(price.receivedAt);
  const missing = price.rules.some(
    (r) =>
      matchesTime(r) &&
      (search.kind === 'webSearchPreview' ? r.webSearchPreviewPriceMicros : r.webSearchPriceMicros) === null,
  );
  if (missing)
    throw new GatewayError(503, 'search_price_missing', 'Configure the web search price before using search');
}

export function validateBillableRequest(
  request: GatewayRequest,
  outputLimit: number | null,
  options?: { allowPreviousResponseId?: boolean },
): { outputLimit: number | undefined; search: SearchRequest } {
  // 同步生图已由协议校验 prompt 与 n，准入时按张匹配单价。
  if (request.operation === 'image') return { outputLimit: undefined, search: searchRequest(request) };
  if (outputLimit === null) throw new GatewayError(400, 'invalid_output_limit', 'Text models require an output limit');

  const { fields, required, minimum: suppliedMinimum, suppliedFields, value } = request.facts.outputLimit;
  const defaultOutput = !required && suppliedFields.length === 0;
  if (!defaultOutput && suppliedFields.length !== 1)
    throw new GatewayError(400, 'output_limit_required', `Provide exactly one output limit: ${fields.join(' or ')}`);
  // 缺省上限只记录在价格快照中，上游请求保留缺省值或 null。
  const output = defaultOutput ? outputLimit : value;
  const minimum = defaultOutput ? 1 : suppliedMinimum;
  if (typeof output !== 'number' || !Number.isSafeInteger(output) || output < minimum || output > outputLimit)
    throw new GatewayError(
      400,
      'invalid_output_limit',
      `Output limit must be an integer between ${minimum} and ${outputLimit}`,
    );

  const search = searchRequest(request);

  const { capabilities } = request.facts;
  const { continuity } = capabilities;
  if (!options?.allowPreviousResponseId && continuity.hasPreviousResponseId)
    throw new GatewayError(400, 'unsupported_billing_mode', 'previous_response_id is not supported for billing');
  if (continuity.blockedFields.length > 0)
    throw new GatewayError(
      400,
      'unsupported_billing_mode',
      `${continuity.blockedFields[0]} is not supported for billing`,
    );
  if (
    options?.allowPreviousResponseId &&
    continuity.hasPreviousResponseId &&
    (typeof continuity.previousResponseId !== 'string' ||
      continuity.previousResponseId.trim().length === 0 ||
      continuity.previousResponseId.length > 256)
  )
    throw new GatewayError(400, 'invalid_request', 'previous_response_id must be a non-empty string');

  const { outputModalities } = capabilities;
  if (
    outputModalities !== undefined &&
    (!Array.isArray(outputModalities) || outputModalities.some((modality) => modality !== 'text'))
  )
    throw new GatewayError(400, 'unsupported_billing_mode', 'Only text modalities are supported');
  if (capabilities.toolsNotArray) throw new GatewayError(400, 'invalid_request', 'tools must be an array');
  if (capabilities.hasUnsupportedTool)
    throw new GatewayError(
      400,
      'unsupported_billing_mode',
      'Only client tools and web search tools are supported for billing',
    );
  if (capabilities.hasMessageAudio)
    throw new GatewayError(400, 'unsupported_billing_mode', 'Audio messages are not supported for billing');
  if (capabilities.mismatchedImageType)
    throw new GatewayError(
      400,
      'invalid_request',
      `Use ${capabilities.mismatchedImageType.expected} for image inputs on ${request.endpoint}`,
    );
  if (capabilities.hasUnsupportedContent)
    throw new GatewayError(
      400,
      'unsupported_billing_mode',
      'Audio, video and hosted tools are not supported for billing',
    );
  return { outputLimit: output, search };
}

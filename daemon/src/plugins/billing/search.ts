import { GatewayError, type GatewayRequest, type SearchKind } from '@ohmyapi/protocols';

import { maxSearchCalls } from '../pricing/rules.ts';

export type SearchRequest = {
  kind?: SearchKind;
  implicit: boolean;
  estimatedCalls: number;
};

function callLimit(value: unknown, name: string) {
  if (value == null) return 1;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maxSearchCalls)
    throw new GatewayError(400, 'invalid_search_limit', `${name} must be an integer between 1 and ${maxSearchCalls}`);
  return value;
}

export function searchRequest(request: GatewayRequest): SearchRequest {
  const { search } = request.facts;
  if (search.vendorEnableSearch)
    throw new GatewayError(400, 'unsupported_billing_mode', 'Vendor enable_search billing is not supported');
  if (search.webSearchOptions === 'unsupported')
    throw new GatewayError(400, 'invalid_request', 'web_search_options is only supported for Chat Completions');
  if (search.webSearchOptions === 'invalid')
    throw new GatewayError(400, 'invalid_request', 'web_search_options must be an object');
  if (search.implicitKind) return { kind: search.implicitKind, implicit: true, estimatedCalls: 1 };

  if (search.toolKinds.length > 1)
    throw new GatewayError(400, 'invalid_request', 'Use one web search tool variant per request');
  const kind = search.toolKinds[0];
  let estimatedCalls = search.perToolLimits
    ? search.perToolLimits.reduce((sum, entry) => sum + callLimit(entry.value, entry.field), 0)
    : search.searchToolCount;
  if (kind && search.requestLimit) estimatedCalls = callLimit(search.requestLimit.value, search.requestLimit.field);
  if (estimatedCalls > maxSearchCalls)
    throw new GatewayError(400, 'invalid_search_limit', `Combined search limits must not exceed ${maxSearchCalls}`);
  return { kind, implicit: false, estimatedCalls };
}

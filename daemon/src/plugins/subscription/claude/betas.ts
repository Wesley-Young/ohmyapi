import {
  hasPerTurnEffort,
  hasPerTurnTiming,
  isHaiku,
  isHaiku55,
  isLegacy,
  isSonnet5,
  progressDisplay,
} from './models.ts';
import { type Data, object, objects } from './tools.ts';

// 对齐 CPA bdfbde68 / claudeCodeCLIBetas，CC 2.1.351。
const claudeTokenCountingBeta = 'token-counting-2024-11-01';
const claudeFastModeBeta = 'fast-mode-2026-02-01';
const claudeOAuthBeta = 'oauth-2025-04-20';
const claudeCodeBeta = 'claude-code-20250219';
const claudeContext1MBeta = 'context-1m-2025-08-07';
const claudeMidConvSystemBeta = 'mid-conversation-system-2026-04-07';
const claudePerTurnControlBeta = 'per-turn-control-2026-07-01';
const claudePerTurnTimingBeta = 'timing-2026-09-09';
const claudeMidConvToolChangesBeta = 'mid-conversation-tool-changes-2026-07-01';
const claudeInlineToolsBeta = 'inline-tools-2026-09-15';
const claudeMidConvSystemClearAtBeta = 'mid-conversation-system-clear-at-2026-08-21';
const claudeDangerousToolUseBeta = 'dangerous-tool-use-2026-09-03';
const claudeAdvisorToolBeta = 'advisor-tool-2026-03-01';
const claudeToolProvenanceBeta = 'tool-provenance-2026-10-26';
const claudeThinkingTokenCountBeta = 'thinking-token-count-2026-05-13';
const claudeAdvancedToolUseBeta = 'advanced-tool-use-2025-11-20';
const claudeEffortBeta = 'effort-2025-11-24';
const claudeServerSideFallbackBeta = 'server-side-fallback-2026-06-01';
const claudeFallbackCreditBeta = 'fallback-credit-2026-06-01';
const claudeStructuredOutputsBeta = 'structured-outputs-2025-12-15';
const claudeThinkingDisplayUpdatesBeta = 'thinking-display-updates-2026-08-18';
const claudeThinkingBindingBeta = 'thinking-binding-controls-2026-08-01';
const claudeThinkingResumptionBeta = 'thinking-resumption-2026-07-17';
const claudeExtendedCacheTTLBeta = 'extended-cache-ttl-2025-04-11';
const claudePromptCachingEvictBeta = 'prompt-caching-evict-2026-05-12';
const claudeCacheDiagnosisBeta = 'cache-diagnosis-2026-04-07';
const claudeRedactThinkingBeta = 'redact-thinking-2026-02-12';
const claudeAFKModeBeta = 'afk-mode-2026-01-31';
const claudeMessageThreadsBeta = 'message-threads-2026-08-12';
const constants = [
  'interleaved-thinking-2025-05-14',
  claudeRedactThinkingBeta,
  'context-management-2025-06-27',
  'prompt-caching-scope-2026-01-05',
];
const managed = new Set([
  ...constants,
  claudeTokenCountingBeta,
  claudeFastModeBeta,
  claudeOAuthBeta,
  claudeCodeBeta,
  claudeContext1MBeta,
  claudeMidConvSystemBeta,
  claudePerTurnControlBeta,
  claudePerTurnTimingBeta,
  claudeMidConvToolChangesBeta,
  claudeInlineToolsBeta,
  claudeMidConvSystemClearAtBeta,
  claudeDangerousToolUseBeta,
  claudeAdvisorToolBeta,
  claudeToolProvenanceBeta,
  claudeThinkingTokenCountBeta,
  claudeAdvancedToolUseBeta,
  claudeEffortBeta,
  claudeServerSideFallbackBeta,
  claudeFallbackCreditBeta,
  claudeStructuredOutputsBeta,
  claudeThinkingDisplayUpdatesBeta,
  claudeThinkingBindingBeta,
  claudeThinkingResumptionBeta,
  claudeExtendedCacheTTLBeta,
  claudePromptCachingEvictBeta,
  claudeCacheDiagnosisBeta,
  claudeRedactThinkingBeta,
  claudeAFKModeBeta,
  claudeMessageThreadsBeta,
]);

function has1hCacheTTL(body: Data) {
  const blocks = [
    ...objects(body.tools),
    ...objects(body.system),
    ...objects(body.messages).flatMap((m) => objects(m.content)),
  ];
  return blocks.some((block) => object(block.cache_control)?.ttl === '1h');
}

export function claudeBetas(body: Data, requested: string[], explicitCache = false) {
  const wants = new Set(requested);
  const betas: string[] = [];
  const add = (beta: string, condition: boolean) => {
    if (condition) betas.push(beta);
  };
  const model = String(body.model);
  const thinking = object(body.thinking);
  const output = object(body.output_config);
  const messages = objects(body.messages);
  const tools = objects(body.tools);
  const claudeCodeAfterScope = isHaiku55(model);
  // Haiku 5.5 将 claude-code-20250219 放在 prompt-caching-scope 之后。
  add(claudeCodeBeta, !claudeCodeAfterScope);
  betas.push(claudeOAuthBeta);
  add(claudeContext1MBeta, wants.has(claudeContext1MBeta));
  betas.push(
    ...constants.filter(
      (beta) =>
        beta !== claudeRedactThinkingBeta || !(typeof thinking?.display === 'string' && thinking.display.trim()),
    ),
  );
  add(claudeCodeBeta, claudeCodeAfterScope);
  const legacy = isLegacy(model);
  const includePerTurnControl = wants.has(claudePerTurnControlBeta) || hasPerTurnEffort(model);
  const includePerTurnTiming =
    wants.has(claudePerTurnTimingBeta) ||
    (hasPerTurnTiming(model) &&
      (output?.timing !== undefined || messages.some((m) => object(m.output_config)?.timing !== undefined)));
  if (!legacy) {
    // CC 2.1.351 仅在调用方显式请求时才发送 mid-conversation-system。
    add(claudeMidConvSystemBeta, wants.has(claudeMidConvSystemBeta));
    add(claudePerTurnControlBeta, includePerTurnControl);
    add(claudePerTurnTimingBeta, includePerTurnTiming);
    add(claudeMidConvToolChangesBeta, !isSonnet5(model));
    add(
      claudeInlineToolsBeta,
      wants.has(claudeInlineToolsBeta) ||
        messages.some((m) => objects(m.content).some((b) => b.type === 'tool_addition' && object(b.tool)?.definition)),
    );
  } else {
    add(claudePerTurnControlBeta, includePerTurnControl);
    add(claudePerTurnTimingBeta, includePerTurnTiming);
  }
  add(
    claudeAdvisorToolBeta,
    wants.has(claudeAdvisorToolBeta) || tools.some((t) => String(t.type).startsWith('advisor_')),
  );
  betas.push(claudeToolProvenanceBeta, claudeThinkingTokenCountBeta);
  add(
    claudeAdvancedToolUseBeta,
    wants.has(claudeAdvancedToolUseBeta) ||
      tools.some(
        (t) =>
          String(t.type).startsWith('tool_search_tool_') ||
          t.defer_loading === true ||
          t.input_examples !== undefined ||
          t.allowed_callers !== undefined,
      ),
  );
  add(
    claudeMidConvSystemClearAtBeta,
    !legacy &&
      (wants.has(claudeMidConvSystemClearAtBeta) ||
        progressDisplay(model) ||
        messages.some((m) => m.clear_at !== undefined)),
  );
  add(claudeEffortBeta, (!isHaiku(model) || isHaiku55(model)) && thinking?.type !== 'disabled');
  add(claudeDangerousToolUseBeta, wants.has(claudeDangerousToolUseBeta) || body.safeguards !== undefined);
  add(claudeServerSideFallbackBeta, wants.has(claudeServerSideFallbackBeta) || body.fallbacks !== undefined);
  add(
    claudeFallbackCreditBeta,
    wants.has(claudeFallbackCreditBeta) || body.fallbacks !== undefined || body.fallback_credit_token !== undefined,
  );
  add(claudeStructuredOutputsBeta, wants.has(claudeStructuredOutputsBeta) || output?.format !== undefined);
  add(
    claudeThinkingBindingBeta,
    wants.has(claudeThinkingBindingBeta) ||
      thinking?.block_binding !== undefined ||
      (progressDisplay(model) && thinking?.type !== 'disabled'),
  );
  add(
    claudeThinkingDisplayUpdatesBeta,
    thinking?.type !== 'disabled' && (wants.has(claudeThinkingDisplayUpdatesBeta) || thinking?.display === 'updates'),
  );
  add(claudeThinkingResumptionBeta, wants.has(claudeThinkingResumptionBeta));
  add(claudeFastModeBeta, wants.has(claudeFastModeBeta) || body.speed === 'fast');
  add(claudeAFKModeBeta, wants.has(claudeAFKModeBeta));
  add(claudeExtendedCacheTTLBeta, has1hCacheTTL(body) || (!explicitCache && wants.has(claudeExtendedCacheTTLBeta)));
  add(
    claudePromptCachingEvictBeta,
    wants.has(claudePromptCachingEvictBeta) || JSON.stringify(body).includes('"evict_on_complete"'),
  );
  add(claudeCacheDiagnosisBeta, !!object(body.diagnostics));
  add(claudeMessageThreadsBeta, wants.has(claudeMessageThreadsBeta) || !!object(body.thread));
  // CPA 保留未知 beta，已管理的 beta 只能由模型能力和最终请求体决定。
  for (const beta of requested) if (!managed.has(beta) && !betas.includes(beta)) betas.push(beta);
  return betas.join(',');
}

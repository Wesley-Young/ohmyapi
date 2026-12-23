import { type ApiProtocol, type OutputSink, protocolFor, type UsageReader } from '@ohmyapi/protocols';
import type { ResponseObserver } from '@ohmyapi/relay';

import { safeErrorMessage } from '../../core/logging.ts';
import { reportedCacheReadTokens } from '../billing/cache-usage.ts';
import { tokenEstimateMethod } from '../billing/estimation.ts';
import type { SearchRequest } from '../billing/search.ts';
import type { Endpoint, Usage, UsageEstimate } from '../database/schema/index.ts';
import { SearchUsageCollector } from './search-usage.ts';
import { StreamUsageEstimate } from './usage-estimate.ts';

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : undefined;
const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : undefined;
// Keep numeric usage metadata only. Discard text, arrays and unbounded provider extensions.
function usageNumbers(raw: ObjectValue, depth = 0): ObjectValue {
  const result: ObjectValue = {};
  for (const [key, value] of Object.entries(raw).slice(0, 100)) {
    if (key.length > 128) continue;
    if (count(value) !== undefined) result[key] = value;
    else if (depth < 2) {
      const nested = object(value);
      if (nested) result[key] = usageNumbers(nested, depth + 1);
    }
  }
  return result;
}

/** 仅保留用量元数据和脱敏后的错误消息；字段结构由端点协议解析。 */
export class UsageCollector implements ResponseObserver {
  usage?: Usage;
  upstreamId?: string;
  observeServiceTier = false;
  upstreamServiceTier?: string;
  upstreamErrorCode?: string;
  errorMessage?: string;
  complete = false;
  finalUsage = false;
  unknownCosts = false;
  failed = false;
  invalid = false;
  observationIncomplete = false;
  /** 上游报告过用量对象，包括无法解析的用量。 */
  usageSeen = false;
  usageEstimate?: UsageEstimate;
  readonly estimate = new StreamUsageEstimate();
  /** 收到的事件数和最后一个事件的顶层字段，上游没有报告用量时用于诊断。 */
  private events = 0;
  private lastEventKeys: string[] = [];
  /** 内容审计抽中且需要输出时，另行收集生成内容。 */
  output?: OutputSink;
  private reportedUsage: ObjectValue = {};
  private reportedOutput?: bigint;
  private firstOutputUsage?: Pick<Usage, 'outputTokens' | 'rawUsage'>;
  private malformedUsage = false;
  private readonly search = new SearchUsageCollector();
  private readonly endpoint: Endpoint;
  private readonly protocol: ApiProtocol;
  private readonly reader: UsageReader;
  constructor(endpoint: Endpoint) {
    this.endpoint = endpoint;
    this.protocol = protocolFor(endpoint);
    this.reader = this.protocol.createUsageReader();
  }

  configureSearch(request: SearchRequest) {
    this.search.configure(request);
  }

  /** 按请求体配置协议需要关注的用量项，例如 Messages 的压缩轮次。 */
  configureRequest(body: ObjectValue) {
    this.reader.configure?.(body);
  }

  private appendErrorMessage(message: string | undefined) {
    if (!message) return;
    if (!this.errorMessage) this.errorMessage = message;
    else if (!this.errorMessage.includes(message))
      this.errorMessage = `${this.errorMessage}\n${message}`.slice(0, 4096);
  }

  malformed(error: unknown) {
    this.invalid = true;
    this.malformedUsage = true;
    this.appendErrorMessage(
      this.protocol.outputKind === 'image' ? 'Invalid image response JSON' : safeErrorMessage(error),
    );
  }

  truncated() {
    this.observationIncomplete = true;
  }

  get searchIncomplete() {
    return this.search.incomplete;
  }

  /** 响应中出现过搜索调用或结果。 */
  get searchObserved() {
    return this.search.observed;
  }

  estimateDisconnected() {
    if (
      this.usageEstimate ||
      (this.finalUsage && !this.searchIncomplete) ||
      this.invalid ||
      this.malformedUsage ||
      this.unknownCosts ||
      this.observationIncomplete ||
      this.failed ||
      this.reader.blocksDisconnectEstimate?.() ||
      !this.estimate.started
    )
      return;
    const raw = this.reportedUsage;
    const { inputKey, outputKey } = this.reader;
    const reportedInput = count(raw[inputKey]);
    // 输入和缓存命中以上游报告为准，缺少报告时交给人工核对。
    if (reportedInput === undefined || reportedCacheReadTokens(this.endpoint, raw) === null) return;
    const tail = this.estimate.output.count();
    const output = (this.reportedOutput ?? 0n) + tail;
    if (output > BigInt(Number.MAX_SAFE_INTEGER)) return;
    const searchSource = this.search.estimate(this.protocol.responseFeatures);
    this.normalize({
      ...raw,
      [inputKey]: Number(reportedInput),
      [outputKey]: Number(output),
    });
    if (!this.usage || this.invalid || this.unknownCosts) return;
    // 合成用量用于计价，rawUsage 仍只保存真实的上游报告。
    this.usage.rawUsage = usageNumbers(raw);
    this.finalUsage = false;
    this.usageEstimate = {
      method: tokenEstimateMethod,
      reason: 'client_disconnected',
      inputSource: 'upstream',
      outputSource:
        this.reportedOutput === undefined
          ? 'observed_estimate'
          : tail > 0n
            ? 'upstream_with_observed_tail'
            : 'upstream',
      reportedOutputTokens: this.reportedOutput?.toString() ?? null,
      observedTailTokens: tail.toString(),
      searchSource,
    };
  }

  private syncSearchUsage() {
    this.invalid ||= this.search.invalid;
    this.unknownCosts ||= this.search.unknownCosts;
    if (this.usage) {
      this.usage.webSearchCalls = this.search.webSearchCalls;
      this.usage.webSearchPreviewCalls = this.search.webSearchPreviewCalls;
    }
  }

  event(value: unknown) {
    const data = object(value);
    if (!data) return;
    this.events++;
    this.lastEventKeys = Object.keys(data).slice(0, 10);
    const { reader } = this;
    const firstContent = this.estimate.observe(this.protocol, data);
    if (this.output) this.protocol.observeOutput(data, this.output);
    const envelope = reader.envelope(data);
    const failed = Boolean(data.error || data.type === 'error' || reader.failed?.(data, envelope));
    if (failed) this.failed = true;
    else if (data.type !== 'ping' && data.type !== 'keepalive') this.estimate.markFirstResponse();
    const upstreamError = data.error ?? envelope.error;
    const errorObject = object(upstreamError);
    const errorCode =
      errorObject?.code ?? (['error', 'response.error'].includes(String(data.type)) ? data.code : undefined);
    if (typeof errorCode === 'string' && errorCode.trim() && !this.upstreamErrorCode)
      this.upstreamErrorCode = errorCode.trim().slice(0, 128);
    const message =
      typeof upstreamError === 'string'
        ? upstreamError
        : (errorObject?.message ??
          (['error', 'response.error'].includes(String(data.type)) ? data.message : undefined));
    if (typeof message === 'string') this.appendErrorMessage(safeErrorMessage(message));
    if (reader.terminal(data, envelope)) {
      this.complete = true;
      // Responses 的开始事件可能回显请求档位，结算只采信终止响应。
      if (this.observeServiceTier) {
        const tier = typeof envelope.service_tier === 'string' ? envelope.service_tier.trim().toLowerCase() : '';
        if (/^[a-z][a-z0-9_-]{0,31}$/.test(tier)) this.upstreamServiceTier = tier;
      }
    }
    const final = this.complete || reader.reportsFinalUsage?.(data) === true;
    const upstreamId = reader.upstreamId ? reader.upstreamId(envelope) : envelope.id;
    if (typeof upstreamId === 'string') this.upstreamId = upstreamId.slice(0, 256);
    const usage = object(reader.usage ? reader.usage(envelope) : envelope.usage);
    if (usage) {
      this.usageSeen = true;
      const reportedInput = count(usage[reader.inputKey]);
      const reportedOutput = count(usage[reader.outputKey]);
      if (reportedInput !== undefined || reportedOutput !== undefined) this.estimate.started = true;
      if (reportedOutput !== undefined) {
        if (this.reportedOutput !== undefined && reportedOutput < this.reportedOutput) this.malformedUsage = true;
        this.reportedOutput = reportedOutput;
        this.estimate.output.reset();
      }
    }
    this.search.observe(this.protocol.responseFeatures, data, envelope, usage, final);
    this.syncSearchUsage();
    if (usage) {
      const outputTokens = this.normalize(reader.merge(this.reportedUsage, usage));
      // 仅采信首个内容事件自身携带的输出用量，跳过开始事件和尾部的用量报告。
      if (
        firstContent &&
        outputTokens !== undefined &&
        (usage[reader.outputKey] != null || this.protocol.reasoningTokens(usage) != null)
      ) {
        this.firstOutputUsage = { outputTokens, rawUsage: this.reportedUsage };
      }
    }
    if (this.usage && !this.invalid && reader.finalizes(data, final, usage !== undefined)) this.finalUsage = true;
  }

  /** 首块之后的流式输出量。首块缺少有效计数时按一个 Token 估算。 */
  tokensAfterFirst(usage: Usage) {
    const streamedTokens = ({ outputTokens, rawUsage }: Pick<Usage, 'outputTokens' | 'rawUsage'>) => {
      const reasoning = this.estimate.reasoningStreamed ? 0 : this.protocol.reasoningTokens(rawUsage);
      return Math.max(0, Number(outputTokens) - (typeof reasoning === 'number' && reasoning > 0 ? reasoning : 0));
    };
    const first = this.firstOutputUsage ? streamedTokens(this.firstOutputUsage) : 0;
    return Math.max(0, streamedTokens(usage) - Math.max(1, first));
  }

  /** 上游响应的结构摘要：事件数、是否收到结束事件和最后一个事件的顶层字段，不含内容。 */
  diagnostics() {
    const keys = this.lastEventKeys.map((key) => key.slice(0, 64)).join(', ');
    return `上游响应诊断：事件 ${this.events} 个，${this.complete ? '已收到' : '未收到'}结束事件${
      this.events ? `，最后一个事件的字段：${keys || '无'}` : ''
    }`;
  }

  /** SSE 正常读到结尾；以 [DONE] 为完成标志的协议缺少 [DONE] 时，结尾同样表示不会再有用量。 */
  streamEnded() {
    this.done();
  }

  /** 收到 [DONE] 或非流式响应结束；只有以此为完成标志的协议生效。 */
  done() {
    if (!this.reader.completesOnDone) return;
    this.complete = true;
    if (this.usage && !this.invalid) this.finalUsage = true;
  }

  private normalize(raw: ObjectValue) {
    this.reportedUsage = usageNumbers(raw);
    const normalized = this.reader.normalize(raw);
    if (normalized.unknownCosts) this.unknownCosts = true;
    if (!normalized.valid) return this.rejectUsage();
    const { input, output, read, write, image, inputIncludesCache } = normalized;
    if (
      input !== undefined &&
      (image > (inputIncludesCache ? input : input + read + write) || (inputIncludesCache && input < read + write))
    )
      return this.rejectUsage();
    this.invalid = this.search.invalid;
    if (input === undefined || output === undefined) {
      this.usage = undefined;
      return output;
    }
    this.usage = {
      generatedImages: normalized.generatedImages ?? 0n,
      inputTokens: inputIncludesCache ? input - read - write : input,
      outputTokens: output,
      cacheReadTokens: read,
      cacheWriteTokens: write,
      contextTokens: inputIncludesCache ? input : input + read + write,
      webSearchCalls: this.search.webSearchCalls,
      webSearchPreviewCalls: this.search.webSearchPreviewCalls,
      rawUsage: normalized.extraRaw ? { ...usageNumbers(raw), ...normalized.extraRaw } : usageNumbers(raw),
    };
    return output;
  }

  private rejectUsage() {
    this.invalid = true;
    this.malformedUsage = true;
    this.usage = undefined;
  }
}

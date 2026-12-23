import { isImageEndpoint } from '@ohmyapi/protocols';
import { eq } from 'drizzle-orm';

import type { GatewayConfig } from '../../config.ts';
import { requestErrorMessage } from '../../core/errors.ts';
import { type EventLogger, errorDetails, formatEvent, type LogFields } from '../../core/logging.ts';
import type { BillingSummary } from '../billing/requests.ts';
import type { BillingService } from '../billing/service.ts';
import type { Database } from '../database/client.ts';
import type { Endpoint } from '../database/schema/index.ts';
import { requestAttempts } from '../database/schema/index.ts';
import { UsageCollector } from './usage.ts';

type Options = {
  id: string;
  receivedAt: Date;
  endpoint: Endpoint;
  config: GatewayConfig;
  billing: BillingService;
  db: Database;
  logger: EventLogger;
  sampleLog: (key: string) => boolean;
};

export class ForwardBillingSession {
  readonly collector: UsageCollector;
  readonly bodyStats = { bytes: 0 };
  userId?: string;
  channelId?: string;
  executionChannelId?: string;
  attemptId?: string;
  /** 已开始的尝试数，换成员时递增。 */
  attempts = 0;
  modelName?: string;
  /** 执行渠道映射后的上游模型名，未映射时为 undefined。 */
  upstreamModel?: string;
  streaming?: boolean;
  httpStatus?: number;
  upstreamStatus?: number;
  upstreamTimeoutMs?: number;
  failureDetails: LogFields = {};
  dispatched = false;
  /** 发送阶段失败且请求没有送达上游，见 dispatch.ts。 */
  notSent = false;
  recorded = false;
  /** 上游没有执行或明确不收费，见 NoExecution。 */
  safeRejection = false;
  /** 不计费的辅助操作，没有用量也视为正常完成。 */
  unbilled = false;
  private finalCheckpoint = false;
  private blockedCheckpoint = false;
  private readonly receivedMonotonic = performance.now();
  private attemptDispatchedAt?: number;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.collector = new UsageCollector(options.endpoint);
  }

  /** 标记当前尝试已发出上游请求，并记录单调时钟起点用于尝试级 TTFT 计量。 */
  markDispatched() {
    this.dispatched = true;
    this.attemptDispatchedAt = performance.now();
  }

  summary(errorCode?: string): BillingSummary {
    const { collector, httpStatus, dispatched, safeRejection } = this;
    const code =
      errorCode ??
      (this.unbilled
        ? undefined
        : collector.observationIncomplete
          ? 'usage_observation_limit'
          : collector.unknownCosts
            ? 'unsupported_usage'
            : collector.failed
              ? 'upstream_error'
              : collector.invalid
                ? 'invalid_usage'
                : !collector.usage
                  ? 'usage_missing'
                  : collector.searchIncomplete || !collector.finalUsage
                    ? 'usage_not_final'
                    : undefined);
    const failureMessage = [this.failureDetails.errorMessage, this.failureDetails.causeMessage]
      .filter((value) => typeof value === 'string' && value)
      .join('\n');
    return {
      ...this.timing(),
      usage: collector.usage,
      usageFinal:
        collector.finalUsage &&
        !collector.invalid &&
        !collector.unknownCosts &&
        !collector.observationIncomplete &&
        !collector.searchIncomplete,
      usageEstimate: collector.usageEstimate,
      blockSettlement:
        collector.invalid ||
        collector.unknownCosts ||
        collector.observationIncomplete ||
        (collector.searchIncomplete && !collector.usageEstimate),
      httpStatus,
      upstreamRequestId: collector.upstreamId,
      upstreamServiceTier: collector.upstreamServiceTier,
      noExecution: !dispatched || this.notSent || safeRejection,
      noUsageReported:
        !isImageEndpoint(this.options.endpoint) &&
        !collector.usageSeen &&
        !collector.searchObserved &&
        !collector.unknownCosts &&
        !collector.invalid &&
        !collector.observationIncomplete,
      errorCode: code,
      errorMessage:
        [
          requestErrorMessage(code),
          failureMessage,
          collector.errorMessage,
          code === 'usage_missing' ? collector.diagnostics() : undefined,
        ]
          .filter(Boolean)
          .join('\n')
          .slice(0, 4096) || undefined,
    };
  }

  /** 请求级 TTFT 从网关收到请求算到首个有效流式事件，流式 TPS 按首末内容块之间的输出量和耗时计算。 */
  private timing(): { ttftMs?: number; outputTps?: number } {
    const { collector, streaming } = this;
    const { firstResponseAt, firstOutputAt, lastOutputAt } = collector.estimate;
    const statusOk = this.httpStatus !== undefined && this.httpStatus >= 200 && this.httpStatus < 300;
    const ttftMs =
      streaming && statusOk && firstResponseAt !== undefined
        ? Math.max(0, Math.round(firstResponseAt - this.receivedMonotonic))
        : undefined;
    const usage = collector.usage;
    if (!usage || !this.dispatched) return { ttftMs };
    let windowMs: number;
    let tokens: number;
    if (streaming) {
      if (firstOutputAt === undefined || lastOutputAt === undefined) return { ttftMs };
      windowMs = lastOutputAt - firstOutputAt;
      tokens = collector.tokensAfterFirst(usage);
    } else {
      windowMs = performance.now() - this.receivedMonotonic;
      tokens = Number(usage.outputTokens);
    }
    // 内容被缓冲后一次性到达时窗口过短，速度没有意义。
    if (windowMs < 100 || !Number.isFinite(tokens)) return { ttftMs };
    return { ttftMs, outputTps: (tokens / windowMs) * 1000 };
  }

  /** 尝试级 TTFT 从本次尝试发往上游算到首个有效流式事件，排除网关前置耗时与前序 failover 重试。 */
  private attemptTtftMs(): number | undefined {
    const { firstResponseAt } = this.collector.estimate;
    const statusOk = this.httpStatus !== undefined && this.httpStatus >= 200 && this.httpStatus < 300;
    if (!this.streaming || !statusOk || firstResponseAt === undefined || this.attemptDispatchedAt === undefined)
      return undefined;
    return Math.max(0, Math.round(firstResponseAt - this.attemptDispatchedAt));
  }

  // 最终用量与阻止结算分别保存，后续异常仍能覆盖已有的最终用量状态。
  async checkpoint() {
    const { id, billing, logger } = this.options;
    if (!this.finalCheckpoint && this.summary().usageFinal) {
      this.finalCheckpoint = true;
      try {
        await billing.checkpoint(id, this.summary());
      } catch (error) {
        logger.error(formatEvent('最终用量保存失败', { requestId: id, ...errorDetails(error) }));
      }
    }
    if (!this.blockedCheckpoint && this.summary().blockSettlement) {
      this.blockedCheckpoint = true;
      try {
        await billing.checkpoint(id, this.summary());
      } catch (error) {
        logger.error(formatEvent('用量校验状态保存失败', { requestId: id, ...errorDetails(error) }));
      }
    }
  }

  /**
   * 结束一次确认上游未执行的尝试，换下一个成员前调用：保存这次尝试的结果，清空尝试级的状态，
   * 请求的结果以最后一次尝试为准。
   */
  async abandonAttempt(failure: { errorCode: string; errorMessage: string }) {
    const { id, db, logger } = this.options;
    if (this.attemptId) {
      try {
        await db
          .update(requestAttempts)
          .set({
            status: 'failed',
            noExecution: true,
            finishedAt: new Date(),
            httpStatus: this.upstreamStatus,
            errorCode: failure.errorCode,
            errorMessage: failure.errorMessage.slice(0, 4096),
          })
          .where(eq(requestAttempts.id, this.attemptId));
      } catch (error) {
        logger.error(
          formatEvent('上游尝试记录保存失败', { requestId: id, attemptId: this.attemptId, ...errorDetails(error) }),
        );
      }
    }
    this.attemptId = undefined;
    this.executionChannelId = undefined;
    this.upstreamModel = undefined;
    this.httpStatus = undefined;
    this.upstreamStatus = undefined;
    this.dispatched = false;
    this.attemptDispatchedAt = undefined;
    this.notSent = false;
    this.failureDetails = {};
  }

  async finish(result: BillingSummary) {
    const { id, billing, logger } = this.options;
    if (this.attemptId) {
      try {
        await this.options.db
          .update(requestAttempts)
          .set({
            status: result.errorCode ? (result.noExecution || result.usageFinal ? 'failed' : 'unknown') : 'completed',
            noExecution: result.noExecution,
            finishedAt: new Date(),
            ttftMs: this.attemptTtftMs(),
            httpStatus: this.upstreamStatus,
            upstreamRequestId: result.upstreamRequestId,
            errorCode: result.errorCode,
            errorMessage: result.errorMessage,
          })
          .where(eq(requestAttempts.id, this.attemptId));
      } catch (error) {
        logger.error(
          formatEvent('上游尝试记录保存失败', { requestId: id, attemptId: this.attemptId, ...errorDetails(error) }),
        );
      }
    }
    try {
      if (this.recorded) await billing.finish(id, result);
    } catch {
      // billing.finish 已记录失败原因并安排重试或人工核对。
    }
  }

  log(result: BillingSummary) {
    const { id, receivedAt, endpoint, config, logger, sampleLog } = this.options;
    const {
      userId,
      channelId,
      modelName,
      streaming,
      dispatched,
      recorded,
      httpStatus,
      upstreamStatus,
      bodyStats,
      upstreamTimeoutMs,
      failureDetails,
    } = this;
    const code = result.errorCode;
    const request = {
      requestId: id,
      endpoint,
      channelId,
      model: modelName,
      httpStatus,
      durationMs: Date.now() - receivedAt.getTime(),
      attempts: this.attempts > 1 ? this.attempts : undefined,
    };
    if (!code && (httpStatus ?? 0) < 400) {
      logger.debug(
        formatEvent('网关请求结束', {
          ...request,
          executionChannelId: this.executionChannelId !== channelId ? this.executionChannelId : undefined,
        }),
      );
      return;
    }
    const routineRejection =
      !dispatched &&
      httpStatus !== undefined &&
      httpStatus < 500 &&
      !['request_too_large', 'body_timeout', 'body_idle_timeout'].includes(code ?? '');
    if (!routineRejection || sampleLog(code ?? 'rejected')) {
      const level =
        code === 'client_disconnected' || code === 'request_cancelled' || code === 'server_shutdown'
          ? 'debug'
          : (httpStatus ?? 0) >= 500
            ? 'error'
            : 'warn';
      logger[level](
        formatEvent('网关请求结束', {
          ...request,
          userId,
          executionChannelId: this.executionChannelId,
          attemptId: this.attemptId,
          upstreamModel: this.upstreamModel,
          streaming,
          dispatched,
          recorded,
          unbilled: this.unbilled || undefined,
          upstreamStatus,
          upstreamRequestId: result.upstreamRequestId,
          bodyBytes: bodyStats.bytes,
          errorCode: code,
          usageFinal: result.usageFinal,
          usageEstimate: result.usageEstimate,
          blockSettlement: result.blockSettlement,
          usageDiagnostics: code === 'usage_missing' ? this.collector.diagnostics() : undefined,
          maxBodyBytes: code === 'request_too_large' ? config.maxBodyBytes : undefined,
          timeoutMs:
            code === 'body_timeout'
              ? config.bodyTimeoutMs
              : code === 'body_idle_timeout'
                ? config.bodyIdleTimeoutMs
                : code === 'upstream_timeout'
                  ? upstreamTimeoutMs
                  : code === 'upstream_idle_timeout'
                    ? config.streamIdleTimeoutMs
                    : undefined,
          ...failureDetails,
        }),
      );
    }
  }
}

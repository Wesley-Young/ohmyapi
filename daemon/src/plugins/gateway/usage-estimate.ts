import type { ApiProtocol, OutputSink } from '@ohmyapi/protocols';

import { OutputTokenEstimate } from '../billing/estimation.ts';

/** 只在内存中观察已生成内容，持久化时保留计数和来源。 */
export class StreamUsageEstimate implements OutputSink {
  started = false;
  readonly output = new OutputTokenEstimate();
  /** 首个有效流式响应事件的单调时钟到达时刻（ms），用于 TTFT 与流式 TPS 计量。 */
  firstResponseAt?: number;
  private eventAt = 0;
  hasOutput = false;

  start() {
    this.started = true;
  }

  /** 记录首个有效流式响应事件的到达时刻，后续事件不覆盖。 */
  markFirstResponse() {
    this.firstResponseAt ??= this.eventAt;
  }

  append(value: unknown) {
    if (typeof value === 'string' && value.length) this.hasOutput = true;
    this.output.append(value);
  }

  observe(protocol: ApiProtocol, data: Record<string, unknown>) {
    this.eventAt = performance.now();
    protocol.observeOutput(data, this);
  }
}

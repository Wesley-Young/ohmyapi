import type { ResponseObserver } from './types.ts';

const CR = 0x0d;
const LF = 0x0a;

/**
 * 有界的增量 SSE 解析：按事件把 data 交给观察者，`[DONE]` 表示完成，其余按 JSON 解析。
 * 单个事件超过 maxEventBytes 时跳过该事件并报告 truncated。只读取字节，不改动转发给客户端的内容。
 */
export class SseObserver {
  private decoder = new TextDecoder();
  private line = '';
  private lineLength = 0;
  private data: string[] = [];
  private size = 0;
  private skip = false;
  private previousCR = false;
  private readonly observer: ResponseObserver;
  private readonly maxEventBytes: number;
  private readonly onEvent?: (value: unknown) => void;
  constructor(observer: ResponseObserver, maxEventBytes: number, onEvent?: (value: unknown) => void) {
    this.onEvent = onEvent;
    this.observer = observer;
    this.maxEventBytes = maxEventBytes;
  }

  /**
   * 消费一块上游字节。传入 stop 时，每完成一个完整 SSE 事件后检查一次；
   * 返回 true 时立即停止解析，并返回本块中已消费（含该事件结尾空行）的字节数。
   */
  push(chunk: Uint8Array, stop?: () => boolean): number {
    let offset = 0;
    while (offset < chunk.byteLength) {
      if (this.previousCR) {
        this.previousCR = false;
        if (chunk[offset] === LF) {
          offset++;
          continue;
        }
      }
      let end = offset;
      while (end < chunk.byteLength && chunk[end] !== CR && chunk[end] !== LF) end++;
      const bytes = end - offset;
      this.lineLength += bytes;
      if (!this.skip && bytes > 0) {
        this.size += bytes;
        if (this.size > this.maxEventBytes) {
          this.skip = true;
          this.line = '';
          this.data = [];
          this.decoder.decode();
          this.observer.truncated();
        } else this.line += this.decoder.decode(chunk.subarray(offset, end), { stream: true });
      }
      if (end === chunk.byteLength) return chunk.byteLength;
      if (!this.skip && this.lineLength > 0) this.line += this.decoder.decode();
      if (chunk[end] === CR && end + 1 < chunk.byteLength && chunk[end + 1] === LF) {
        offset = end + 2;
      } else {
        this.previousCR = chunk[end] === CR;
        offset = end + 1;
      }
      if (this.endLine() && stop?.()) return offset;
    }
    return chunk.byteLength;
  }

  finish(interrupted = false) {
    // 断连或提前停止时末尾可能只有半个事件，只用此前已完整解析的事件。
    if (interrupted) {
      this.line = '';
      this.lineLength = 0;
      this.data = [];
      this.size = 0;
      this.skip = false;
      this.previousCR = false;
      this.decoder.decode();
      return;
    }
    if (!this.skip) {
      const tail = this.decoder.decode();
      if (tail) {
        this.lineLength += tail.length;
        this.line += tail;
      }
    } else this.decoder.decode();
    if (this.lineLength) this.endLine();
    this.event();
  }

  private endLine(): boolean {
    if (!this.lineLength) {
      this.event();
      return true;
    }
    if (!this.skip && this.line.startsWith('data:')) this.data.push(this.line.slice(5).replace(/^ /, ''));
    this.line = '';
    this.lineLength = 0;
    return false;
  }

  private event() {
    if (!this.skip && this.data.length) {
      const raw = this.data.join('\n');
      if (raw === '[DONE]') this.observer.done();
      else {
        try {
          const value: unknown = JSON.parse(raw);
          this.observer.event(value);
          this.onEvent?.(value);
        } catch (error) {
          this.observer.malformed(error);
        }
      }
    }
    this.data = [];
    this.size = 0;
    this.skip = false;
  }
}

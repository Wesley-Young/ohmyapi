import { randomUUID } from 'node:crypto';

export class RequestLifecycle {
  readonly id = randomUUID();
  readonly receivedAt = new Date();
  readonly abort = new AbortController();
  readonly done: Promise<void>;
  releaseCapacity?: () => void;
  releaseUpstream?: () => void;
  private completeRequest: () => void = () => {};
  private timer?: ReturnType<typeof setTimeout>;
  private drainTimer?: ReturnType<typeof setTimeout>;
  private drainTimeoutMs?: number;
  private onDisconnect?: () => void;
  clientDisconnected = false;
  private finalization?: Promise<void>;
  private stopResponse?: () => Promise<void>;
  private readonly req: Pick<Request, 'signal'>;
  private readonly onComplete: () => void;
  private readonly disconnect = () => this.disconnectClient();
  private readonly onAbort = () => {
    void this.stopResponse?.();
  };

  constructor(req: Pick<Request, 'signal'>, onComplete: () => void) {
    this.req = req;
    this.onComplete = onComplete;
    this.done = new Promise<void>((resolve) => {
      this.completeRequest = resolve;
    });
    req.signal.addEventListener('abort', this.disconnect, { once: true });
  }

  syncClientAbort() {
    if (this.req.signal.aborted) this.disconnect();
  }

  retainUpstreamOnDisconnect(timeoutMs: number) {
    this.drainTimeoutMs = timeoutMs;
  }

  disconnectClient() {
    if (this.finalization || this.clientDisconnected) return;
    this.clientDisconnected = true;
    if (!this.drainTimeoutMs) {
      this.abort.abort('client_disconnected');
      return;
    }
    // 独立于空闲计时器，持续输出也不能无限延长断连后的收尾。
    this.drainTimer = setTimeout(() => this.abort.abort('client_disconnected'), this.drainTimeoutMs);
    // 后台读取只占用上游资源，客户端重试时不再计入用户并发。
    this.releaseUserCapacity();
    this.onDisconnect?.();
  }

  private releaseUserCapacity() {
    const release = this.releaseCapacity;
    this.releaseCapacity = undefined;
    release?.();
  }

  watchClientDisconnect(handler: () => void) {
    this.onDisconnect = handler;
    if (this.clientDisconnected) handler();
  }

  // 总超时限制整体读取时长；停滞超时在每次收到数据时重置，尽早释放卡住的连接。
  async withBodyTimeout<T>(
    timeoutMs: number,
    idleTimeoutMs: number,
    read: (progress: () => void) => Promise<T>,
  ): Promise<T> {
    const timer = setTimeout(() => this.abort.abort('body_timeout'), timeoutMs);
    const idleTimer = setTimeout(() => this.abort.abort('body_idle_timeout'), idleTimeoutMs);
    try {
      return await read(() => idleTimer.refresh());
    } finally {
      clearTimeout(timer);
      clearTimeout(idleTimer);
    }
  }

  setTimeout(reason: 'upstream_timeout' | 'upstream_idle_timeout', timeoutMs: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.abort.abort(reason), timeoutMs);
  }

  watchResponse(stop: () => Promise<void>) {
    this.stopResponse = stop;
    this.abort.signal.addEventListener('abort', this.onAbort, { once: true });
    if (this.abort.signal.aborted) this.onAbort();
  }

  // 返回 Response 后仍保留资源，直到响应读取和计费收尾完成。
  finish(settle: () => Promise<void>, log: () => void): Promise<void> {
    if (this.finalization) return this.finalization;
    if (this.timer) clearTimeout(this.timer);
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.onDisconnect = undefined;
    this.req.signal.removeEventListener('abort', this.disconnect);
    this.abort.signal.removeEventListener('abort', this.onAbort);
    this.finalization = (async () => {
      try {
        await settle();
      } finally {
        this.releaseUserCapacity();
        this.releaseUpstream?.();
        this.onComplete();
        this.completeRequest();
        log();
      }
    })();
    return this.finalization;
  }
}

import { GatewayError } from '@ohmyapi/protocols';

export interface ManagedWebSocketSession {
  readonly id: string;
  readonly done: Promise<void>;
  /** 停止接受新轮次：空闲会话立即关闭，进行中的会话在本轮完成后关闭。 */
  drain(reason: string): void;
  /** 立即中断进行中的轮次并关闭连接。 */
  forceClose(code: number, reason: string): void;
}

/** 跟踪活跃的 Responses WebSocket 连接：按用户限流、按渠道主动踢下线，并配合网关停机。 */
export class ResponsesWebSocketRegistry {
  private readonly sessions = new Set<ManagedWebSocketSession>();
  private readonly byUser = new Map<string, number>();
  private readonly byChannel = new Map<string, Set<ManagedWebSocketSession>>();
  private readonly sessionChannels = new Map<ManagedWebSocketSession, string>();

  get activeConnections() {
    return this.sessions.size;
  }

  /** 为用户占用一个 WebSocket 连接名额，返回可重复调用的释放函数。 */
  acquireUserSlot(userId: string, maxConnections: number): () => void {
    const current = this.byUser.get(userId) ?? 0;
    if (current >= maxConnections)
      throw new GatewayError(
        429,
        'ws_connection_limit_exceeded',
        'Too many open WebSocket connections for this user, please retry later',
      );
    this.byUser.set(userId, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.byUser.get(userId) ?? 1) - 1;
      if (next <= 0) this.byUser.delete(userId);
      else this.byUser.set(userId, next);
    };
  }

  register(session: ManagedWebSocketSession) {
    this.sessions.add(session);
  }

  unregister(session: ManagedWebSocketSession) {
    this.sessions.delete(session);
    this.unbindChannel(session);
  }

  bindChannel(session: ManagedWebSocketSession, channelId: string) {
    const previous = this.sessionChannels.get(session);
    if (previous === channelId) return;
    if (previous) this.unbindChannel(session);
    this.sessionChannels.set(session, channelId);
    let set = this.byChannel.get(channelId);
    if (!set) {
      set = new Set();
      this.byChannel.set(channelId, set);
    }
    set.add(session);
  }

  private unbindChannel(session: ManagedWebSocketSession) {
    const channelId = this.sessionChannels.get(session);
    if (!channelId) return;
    this.sessionChannels.delete(session);
    const set = this.byChannel.get(channelId);
    if (!set) return;
    set.delete(session);
    if (set.size === 0) this.byChannel.delete(channelId);
  }

  /** 渠道停用、删除或关键连接配置变更时主动关闭绑定到该渠道的长连接。 */
  closeChannel(channelId: string, reason: string) {
    const targets = [...(this.byChannel.get(channelId) ?? [])];
    for (const session of targets) session.forceClose(1008, reason);
    return targets.length;
  }

  /** 通知空闲连接立即退出、进行中的连接在当前轮次结算完毕后关闭，不阻塞等待。 */
  beginDrain(reason = 'server shutting down') {
    for (const session of [...this.sessions]) session.drain(reason);
  }

  /** 优雅停机：通知空闲连接立即退出、进行中的连接在当前轮次结算完毕后关闭。 */
  async drain(reason = 'server shutting down') {
    this.beginDrain(reason);
    while (this.sessions.size > 0) await Promise.allSettled([...this.sessions].map((session) => session.done));
  }

  /** 强制停机：立即中断全部会话并等待收尾完成。 */
  async dispose(reason = 'server shutting down') {
    const current = [...this.sessions];
    for (const session of current) session.forceClose(1001, reason);
    await Promise.allSettled(current.map((session) => session.done));
  }
}

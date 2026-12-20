import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerOptions,
  type ServerResponse,
} from 'node:http';
import type { Duplex } from 'node:stream';

export type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;

/**
 * 可平滑关闭的 Node HTTP 服务器，通过 `createServer` 交给 `@hono/node-server` 使用。
 * 关闭时停止监听，拒绝已有连接上的新请求与升级，等待进行中的响应结束；连接在响应结束后关闭，不再复用。
 */
export class GracefulHttpServer {
  private server?: Server;
  private readonly active = new Set<ServerResponse>();
  private readonly upgradeHandlers: UpgradeHandler[] = [];
  private draining = false;
  private closing?: Promise<void>;

  onUpgrade(handler: UpgradeHandler) {
    this.upgradeHandlers.push(handler);
  }

  readonly createServer = ((options: ServerOptions, listener: RequestListener) => {
    const server = createServer(options, (req, res) => {
      if (this.closing) {
        res.writeHead(503, { 'content-type': 'application/json', connection: 'close', 'retry-after': '5' });
        res.end(JSON.stringify({ error: 'Service unavailable' }));
        return;
      }
      if (this.draining) res.setHeader('connection', 'close');
      this.active.add(res);
      res.once('close', () => {
        this.active.delete(res);
        // keep-alive 连接在响应结束后才变为空闲，排水或关闭期间及时释放。
        if (this.draining || this.closing) setImmediate(() => server.closeIdleConnections());
      });
      listener(req, res);
    });
    server.on('upgrade', (req, socket, head) => {
      if (this.closing) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 5\r\n\r\n');
        socket.destroy();
        return;
      }
      for (const handler of this.upgradeHandlers) {
        if (handler(req, socket, head) === true) return;
      }
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });
    this.server = server;
    return server;
  }) as typeof createServer;

  get activeRequests() {
    return this.active.size;
  }

  /** 进入排水宽限期：不中断已有连接上到达的请求，但关闭空闲连接并标记后续响应不再复用连接。 */
  beginDrain() {
    if (this.draining || this.closing) return;
    this.draining = true;
    const server = this.server;
    if (!server?.listening) return;
    for (const res of this.active) if (!res.headersSent) res.setHeader('connection', 'close');
    server.closeIdleConnections();
  }

  /** 停止接受新请求，并在所有连接结束后完成。 */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    const server = this.server;
    if (!server?.listening) return Promise.resolve();
    this.draining = true;
    this.closing = new Promise<void>((resolve) => {
      for (const res of this.active) if (!res.headersSent) res.setHeader('connection', 'close');
      server.close(() => resolve());
      server.closeIdleConnections();
    });
    return this.closing;
  }

  /** 立即断开所有连接，用于放弃等待。 */
  terminate() {
    this.server?.close();
    this.server?.closeAllConnections();
  }
}

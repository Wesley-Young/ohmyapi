import WebSocket from 'ws';

import http, { type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';

export type OpenWebSocketOptions = {
  headers: Headers;
  proxyUrl?: string | null;
  signal: AbortSignal;
  maxPayload: number;
};

export type OutboundWebSocket = {
  socket: WebSocket;
  responseHeaders: Headers;
};

/** 上游在 WebSocket 握手阶段返回了非 101 的 HTTP 状态。 */
export class WebSocketHandshakeError extends Error {
  override readonly name = 'WebSocketHandshakeError';
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
  constructor(status: number, headers: Headers, body: string) {
    super(`WebSocket handshake failed (HTTP ${status})`);
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

export function nodeHeadersToWeb(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

function openConnectTunnel(
  proxy: URL,
  secureTarget: boolean,
  options: http.ClientRequestArgs & { host?: string; port?: number | string; servername?: string },
  callback: (error: Error | null, socket?: Duplex) => void,
): Duplex {
  const targetHost = String(options.host ?? options.hostname ?? '');
  const targetPort = Number(options.port || (secureTarget ? 443 : 80));
  const authority = targetHost.includes(':') ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;
  const proxyHeaders: Record<string, string> = { host: authority };
  if (proxy.username || proxy.password) {
    const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    proxyHeaders['proxy-authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`;
  }
  const requester = proxy.protocol === 'https:' ? https : http;
  const req = requester.request({
    host: proxy.hostname,
    port: proxy.port ? Number(proxy.port) : proxy.protocol === 'https:' ? 443 : 80,
    method: 'CONNECT',
    path: authority,
    headers: proxyHeaders,
  });
  let settled = false;
  const fail = (error: Error) => {
    if (settled) return;
    settled = true;
    callback(error);
  };
  req.once('error', fail);
  req.once('connect', (res, socket, head) => {
    if (settled) {
      socket.destroy();
      return;
    }
    if (res.statusCode !== 200) {
      socket.destroy();
      fail(new Error(`Proxy CONNECT failed (HTTP ${res.statusCode ?? 0})`));
      return;
    }
    if (head.length) socket.unshift(head);
    settled = true;
    if (!secureTarget) {
      callback(null, socket);
      return;
    }
    const tlsSocket = tls.connect({
      socket,
      servername: options.servername ?? targetHost,
    });
    callback(null, tlsSocket);
  });
  req.end();
  // http(s).Agent 允许通过 callback 异步交出底层连接。
  return undefined as unknown as Duplex;
}

class PlainConnectProxyAgent extends http.Agent {
  private readonly proxy: URL;
  constructor(proxy: URL) {
    super({ keepAlive: false });
    this.proxy = proxy;
  }

  override createConnection(
    options: http.ClientRequestArgs & { host?: string; port?: number | string; servername?: string },
    callback: (error: Error | null, socket?: Duplex) => void,
  ): Duplex {
    return openConnectTunnel(this.proxy, false, options, callback);
  }
}

class SecureConnectProxyAgent extends https.Agent {
  private readonly proxy: URL;
  constructor(proxy: URL) {
    super({ keepAlive: false });
    this.proxy = proxy;
  }

  override createConnection(
    options: http.ClientRequestArgs & { host?: string; port?: number | string; servername?: string },
    callback: (error: Error | null, socket?: Duplex) => void,
  ): Duplex {
    return openConnectTunnel(this.proxy, true, options, callback);
  }
}

export function openOutboundWebSocket(url: string, options: OpenWebSocketOptions): Promise<OutboundWebSocket> {
  const { headers, proxyUrl, signal, maxPayload } = options;
  if (signal.aborted) return Promise.reject(new Error(String(signal.reason ?? 'Aborted')));
  const target = new URL(url);
  const agent = proxyUrl
    ? target.protocol === 'wss:'
      ? new SecureConnectProxyAgent(new URL(proxyUrl))
      : new PlainConnectProxyAgent(new URL(proxyUrl))
    : undefined;
  const plainHeaders: Record<string, string> = {};
  for (const [key, value] of headers) plainHeaders[key] = value;

  return new Promise<OutboundWebSocket>((resolve, reject) => {
    const socket = new WebSocket(url, {
      headers: plainHeaders,
      agent,
      maxPayload,
      followRedirects: false,
      autoPong: true,
    });
    let responseHeaders = new Headers();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      socket.removeListener('upgrade', onUpgrade);
      socket.removeListener('open', onOpen);
      socket.removeListener('unexpected-response', onUnexpected);
      socket.removeListener('error', onError);
      fn();
    };
    const onAbort = () => {
      finish(() => {
        socket.terminate();
        reject(new Error(String(signal.reason ?? 'Aborted')));
      });
    };
    const onUpgrade = (res: http.IncomingMessage) => {
      responseHeaders = nodeHeadersToWeb(res.headers);
    };
    const onOpen = () => {
      finish(() => resolve({ socket, responseHeaders }));
    };
    const onUnexpected = (_req: http.ClientRequest, res: http.IncomingMessage) => {
      const status = res.statusCode ?? 502;
      const respHeaders = nodeHeadersToWeb(res.headers);
      const chunks: Buffer[] = [];
      let total = 0;
      const limit = 2048;
      res.on('data', (chunk: Buffer) => {
        if (total >= limit) return;
        const slice = chunk.subarray(0, limit - total);
        chunks.push(slice);
        total += slice.byteLength;
      });
      const complete = () => {
        finish(() => {
          socket.terminate();
          reject(new WebSocketHandshakeError(status, respHeaders, Buffer.concat(chunks).toString('utf8')));
        });
      };
      res.once('end', complete);
      res.once('error', complete);
    };
    const onError = (error: Error) => {
      finish(() => {
        socket.terminate();
        reject(error);
      });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    socket.once('upgrade', onUpgrade);
    socket.once('open', onOpen);
    socket.once('unexpected-response', onUnexpected);
    socket.once('error', onError);
  });
}

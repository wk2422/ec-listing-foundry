import net from 'node:net';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';

import type { FetchLike } from './http.js';
import type { ProxyConfig } from './types.js';

/** 解析代理地址：支持 http://user:pass@host:port 或 host:port。 */
export function parseProxyUrl(raw: string): ProxyConfig {
  const url = /^[a-z]+:\/\//i.test(raw) ? new URL(raw) : new URL(`http://${raw}`);
  const host = url.hostname;
  const port = url.port ? Number(url.port) : 80;
  const auth =
    url.username || url.password
      ? { username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) }
      : undefined;
  return { host, port, ...(auth ? { auth } : {}) };
}

/** 通过 HTTP CONNECT 建立到目标主机的隧道，返回未做 TLS 的裸 socket。 */
export function establishTunnel(proxy: ProxyConfig, targetHost: string, targetPort: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxy.port, proxy.host);
    const authLine = proxy.auth
      ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.auth.username}:${proxy.auth.password}`).toString('base64')}\r\n`
      : '';
    socket.setNoDelay(true);
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${authLine}\r\n`);
    });

    let buffer = '';
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('latin1');
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      socket.removeListener('data', onData);
      const statusLine = buffer.slice(0, buffer.indexOf('\r\n'));
      if (!/ 200 /.test(statusLine)) {
        socket.destroy();
        reject(new Error(`代理隧道建立失败：${statusLine.trim()}`));
        return;
      }
      const rest = buffer.slice(headerEnd + 4);
      if (rest.length) socket.unshift(Buffer.from(rest, 'latin1'));
      socket.removeListener('error', reject);
      resolve(socket);
    };
    socket.on('data', onData);
  });
}

/** 返回一个走 HTTP 代理的 fetch 实现（HTTPS 目标经 CONNECT 隧道，HTTP 目标直连）。 */
export function createProxyFetch(proxy: ProxyConfig): FetchLike {
  return (url, init) =>
    new Promise((resolve, reject) => {
      const u = new URL(url);
      const method = (init?.method as string | undefined) ?? 'GET';
      const headers = (init?.headers as Record<string, string> | undefined) ?? {};
      const body = init?.body as string | Buffer | undefined;
      const isHttps = u.protocol === 'https:';

      const options: RequestOptions = {
        hostname: u.hostname,
        port: u.port ? Number(u.port) : isHttps ? 443 : 80,
        path: u.pathname + u.search,
        method,
        headers,
      };

      const handler = (res: {
        statusCode?: number;
        headers: Record<string, string | string[] | undefined>;
        on(event: string, cb: (...args: never[]) => void): unknown;
      }): void => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: unknown) => chunks.push(chunk as Buffer));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
            status: res.statusCode ?? 0,
            text: async () => buf.toString('utf8'),
            json: async () => JSON.parse(buf.toString('utf8')),
            arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
            headers: { get: (name: string) => (res.headers[name.toLowerCase()] as string | undefined) ?? null },
          });
        });
      };

      if (isHttps) {
        const createConnection = (opts: { hostname?: string; host?: string; port?: number }, cb: (err: Error | null, socket?: net.Socket) => void): void => {
          const host = opts.hostname ?? opts.host ?? u.hostname;
          const port = opts.port ?? 443;
          establishTunnel(proxy, host, port).then(
            (socket) => {
              cb(null, socket);
            },
            (err: Error) => {
              cb(err);
            },
          );
        };
        (options as { createConnection?: unknown }).createConnection = createConnection as unknown;
        const req = httpsRequest(options, handler);
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      } else {
        const req = httpRequest(options, handler);
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      }
    });
}

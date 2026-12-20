import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

export interface SystemProxyConfig {
  readonly enabled: boolean;
  readonly httpProxy?: string;
  readonly httpsProxy?: string;
  readonly bypassList: readonly string[];
}

export interface ControlPlaneFetchOptions {
  readonly electronNetFetch?: typeof fetch;
  readonly fallbackFetch?: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly connectTimeoutMs?: number;
  readonly osProxyCacheTtlMs?: number;
  readonly allowLoopbackProxy?: boolean;
  readonly tlsRejectUnauthorized?: boolean;
  readonly readOsSystemProxy?: () => Promise<SystemProxyConfig | null>;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 8_000;
const DEFAULT_OS_PROXY_CACHE_TTL_MS = 30_000;
const DEFAULT_OS_PROXY_CMD_TIMEOUT_MS = 800;

let happyEyeballsConfigured = false;

function ensureNodeHappyEyeballs(): void {
  if (happyEyeballsConfigured) return;
  happyEyeballsConfigured = true;
  try {
    net.setDefaultAutoSelectFamily?.(true);
    net.setDefaultAutoSelectFamilyAttemptTimeout?.(300);
  // gate-degrade: 旧版 Node 或受限运行时不支持全局 Happy Eyeballs 调整时保持默认栈
  } catch {
    // ignore unsupported runtime option
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1';
}

function makeConnectError(message: string, code: string): TypeError {
  const cause = Object.assign(new Error(message), { code });
  return new TypeError('fetch failed', { cause });
}

export function normalizeProxyUrl(raw: string | undefined): URL | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  // gate-degrade: 非法代理 URL 视为不可用并安全回退直连
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed;
}

export function parseWindowsRegProxyOutput(stdout: string): SystemProxyConfig {
  const enableMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(stdout);
  const enabled = enableMatch ? Number.parseInt(enableMatch[1], 16) !== 0 : false;
  const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout);
  const rawServer = serverMatch ? serverMatch[1].trim() : '';
  const overrideMatch = /ProxyOverride\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout);
  const bypassList = overrideMatch
    ? overrideMatch[1]
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.toLowerCase() !== '<local>')
    : [];

  let httpProxy: string | undefined;
  let httpsProxy: string | undefined;
  if (rawServer) {
    if (rawServer.includes('=')) {
      for (const part of rawServer.split(';')) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        const key = part.slice(0, eq).trim().toLowerCase();
        const val = part.slice(eq + 1).trim();
        if (!val) continue;
        if (key === 'http') httpProxy = val;
        else if (key === 'https') httpsProxy = val;
      }
    } else {
      httpProxy = rawServer;
      httpsProxy = rawServer;
    }
  }
  return {
    enabled: Boolean(enabled && (httpProxy || httpsProxy)),
    ...(httpProxy ? { httpProxy } : {}),
    ...(httpsProxy ? { httpsProxy } : {}),
    bypassList,
  };
}

export function parseMacScutilProxyOutput(stdout: string): SystemProxyConfig {
  const readVal = (key: string): string => {
    const match = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm').exec(stdout);
    return match ? match[1].trim() : '';
  };
  const httpEnabled = readVal('HTTPEnable') === '1';
  const httpHost = readVal('HTTPProxy');
  const httpPort = readVal('HTTPPort');
  const httpsEnabled = readVal('HTTPSEnable') === '1';
  const httpsHost = readVal('HTTPSProxy');
  const httpsPort = readVal('HTTPSPort');

  const httpProxy = httpEnabled && httpHost ? (httpPort ? `${httpHost}:${httpPort}` : httpHost) : undefined;
  const httpsProxy = httpsEnabled && httpsHost ? (httpsPort ? `${httpsHost}:${httpsPort}` : httpsHost) : undefined;

  const bypassList: string[] = [];
  const exBlock = /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/m.exec(stdout);
  if (exBlock) {
    for (const line of exBlock[1].split(/\r?\n/)) {
      const item = /^\s*\d+\s*:\s*(.+)$/.exec(line);
      if (item && item[1].trim()) bypassList.push(item[1].trim());
    }
  }
  return {
    enabled: Boolean(httpProxy || httpsProxy),
    ...(httpProxy ? { httpProxy } : {}),
    ...(httpsProxy ? { httpsProxy } : {}),
    bypassList,
  };
}

function matchesBypassPattern(hostname: string, targetPort: string, rawPattern: string): boolean {
  const pattern = rawPattern.trim().toLowerCase();
  if (!pattern) return false;
  if (pattern === '*') return true;
  let hostPattern = pattern;
  let portPattern = '';
  const colonIdx = pattern.lastIndexOf(':');
  if (colonIdx > 0 && !pattern.endsWith(']') && /^\d+$/.test(pattern.slice(colonIdx + 1))) {
    hostPattern = pattern.slice(0, colonIdx);
    portPattern = pattern.slice(colonIdx + 1);
  }
  if (portPattern && portPattern !== targetPort) return false;
  if (hostPattern.startsWith('*.')) {
    const suffix = hostPattern.slice(1);
    return hostname.endsWith(suffix) || hostname === hostPattern.slice(2);
  }
  if (hostPattern.startsWith('.')) {
    return hostname.endsWith(hostPattern) || hostname === hostPattern.slice(1);
  }
  return hostname === hostPattern;
}

export function shouldBypassControlPlaneProxy(
  target: URL,
  noProxyRaw?: string,
  extraBypass: readonly string[] = [],
  allowLoopbackProxy = false,
): boolean {
  const hostname = target.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!allowLoopbackProxy && isLoopbackHost(hostname)) return true;
  const targetPort = target.port || (target.protocol === 'https:' ? '443' : '80');
  const entries = [
    ...(noProxyRaw ? noProxyRaw.split(',') : []),
    ...extraBypass,
  ];
  return entries.some((entry) => matchesBypassPattern(hostname, targetPort, entry));
}

function execText(cmd: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        cmd,
        [...args],
        { timeout: DEFAULT_OS_PROXY_CMD_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
        (err, stdout) => {
          resolve(err ? null : stdout);
        },
      );
    // gate-degrade: 系统代理命令不可执行时返回 null 并回退直连
    } catch {
      resolve(null);
    }
  });
}

async function readDefaultOsSystemProxy(platform: NodeJS.Platform): Promise<SystemProxyConfig | null> {
  if (platform === 'win32') {
    const out = await execText('reg', [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    ]);
    return out ? parseWindowsRegProxyOutput(out) : null;
  }
  if (platform === 'darwin') {
    const out = await execText('scutil', ['--proxy']);
    return out ? parseMacScutilProxyOutput(out) : null;
  }
  return null;
}

function toNodeHeaders(rawHeaders: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders) return out;
  new Headers(rawHeaders).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function buildProxyAuthHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined;
  const user = decodeURIComponent(proxyUrl.username);
  const pass = decodeURIComponent(proxyUrl.password);
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

function createAbortError(signal?: AbortSignal | null): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function readBodyBuffer(body: BodyInit | null | undefined): Buffer | undefined {
  if (body === null || body === undefined) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  return undefined;
}

function responseFromIncoming(res: http.IncomingMessage, chunks: readonly Buffer[]): Response {
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }
  const status = res.statusCode ?? 502;
  const noBody = status === 204 || status === 205 || status === 304;
  return new Response(noBody ? null : new Uint8Array(Buffer.concat(chunks)), {
    status,
    statusText: res.statusMessage ?? '',
    headers,
  });
}

function openConnectTunnel(
  targetUrl: URL,
  proxyUrl: URL,
  connectTimeoutMs: number,
  tlsRejectUnauthorized: boolean,
  signal?: AbortSignal | null,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError(signal));
      return;
    }
    const targetPort = Number(targetUrl.port || '443');
    const proxyPort = Number(proxyUrl.port || (proxyUrl.protocol === 'https:' ? '443' : '80'));
    const headers: Record<string, string> = { host: `${targetUrl.hostname}:${targetPort}` };
    const proxyAuth = buildProxyAuthHeader(proxyUrl);
    if (proxyAuth) headers['proxy-authorization'] = proxyAuth;

    let settled = false;
    let tlsSocket: tls.TLSSocket | undefined;
    let rawSocket: net.Socket | undefined;
    const reqModule = proxyUrl.protocol === 'https:' ? https : http;
    const connectReq = reqModule.request({
      hostname: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${targetPort}`,
      headers,
      agent: false,
    });

    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      connectReq.destroy();
      tlsSocket?.destroy();
      rawSocket?.destroy();
      reject(err);
    };
    const onAbort = (): void => fail(createAbortError(signal));
    const timer = setTimeout(() => {
      fail(makeConnectError(`Control plane connect timeout after ${connectTimeoutMs}ms`, 'UND_ERR_CONNECT_TIMEOUT'));
    }, connectTimeoutMs);
    (timer as { unref?: () => void }).unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });

    connectReq.on('error', (err) => {
      const code = (err as { code?: string }).code;
      fail(makeConnectError(err.message, code === 'ETIMEDOUT' ? 'UND_ERR_CONNECT_TIMEOUT' : code || 'UND_ERR_CONNECT'));
    });

    connectReq.on('connect', (res, socket, head) => {
      rawSocket = socket;
      if (res.statusCode !== 200) {
        fail(makeConnectError(`Proxy CONNECT failed (${res.statusCode ?? 0})`, 'UND_ERR_CONNECT'));
        return;
      }
      if (head.length > 0) socket.unshift(head);
      const tlsOpts: tls.ConnectionOptions = {
        socket,
        ALPNProtocols: ['http/1.1'],
        rejectUnauthorized: tlsRejectUnauthorized,
        ...(net.isIP(targetUrl.hostname) === 0 ? { servername: targetUrl.hostname } : {}),
      };
      tlsSocket = tls.connect(tlsOpts);
      tlsSocket.once('secureConnect', () => {
        if (settled) {
          tlsSocket?.destroy();
          return;
        }
        settled = true;
        cleanup();
        resolve(tlsSocket!);
      });
      tlsSocket.once('error', (err) => {
        fail(makeConnectError(err.message, 'ERR_TLS_HANDSHAKE_TIMEOUT'));
      });
    });

    connectReq.end();
  });
}

async function fetchViaHttpProxy(
  targetUrl: URL,
  init: RequestInit | undefined,
  proxyUrl: URL,
  connectTimeoutMs: number,
  tlsRejectUnauthorized: boolean,
): Promise<Response> {
  const signal = init?.signal;
  if (signal?.aborted) throw createAbortError(signal);
  const method = (init?.method || 'GET').toUpperCase();
  const headers = toNodeHeaders(init?.headers);
  const bodyBuf = readBodyBuffer(init?.body);
  if (bodyBuf && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
    headers['content-length'] = String(bodyBuf.byteLength);
  }
  const isHttps = targetUrl.protocol === 'https:';
  const tunnel = isHttps
    ? await openConnectTunnel(targetUrl, proxyUrl, connectTimeoutMs, tlsRejectUnauthorized, signal)
    : undefined;

  return new Promise((resolve, reject) => {
    let settled = false;
    const proxyPort = Number(proxyUrl.port || (proxyUrl.protocol === 'https:' ? '443' : '80'));
    const proxyAuth = !isHttps ? buildProxyAuthHeader(proxyUrl) : undefined;
    if (proxyAuth) headers['proxy-authorization'] = proxyAuth;
    headers['host'] = targetUrl.host;

    const req = isHttps
      ? http.request({
          hostname: targetUrl.hostname,
          port: Number(targetUrl.port || '443'),
          method,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          headers,
          agent: undefined,
          createConnection: () => tunnel!,
        })
      : (proxyUrl.protocol === 'https:' ? https : http).request({
          hostname: proxyUrl.hostname,
          port: proxyPort,
          method,
          path: targetUrl.toString(),
          headers,
          agent: false,
        });

    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      req.destroy();
      tunnel?.destroy();
      reject(err);
    };
    const onAbort = (): void => fail(createAbortError(signal));
    const timer = isHttps
      ? undefined
      : setTimeout(() => {
          fail(makeConnectError(`Control plane proxy connect timeout after ${connectTimeoutMs}ms`, 'UND_ERR_CONNECT_TIMEOUT'));
        }, connectTimeoutMs);
    (timer as { unref?: () => void } | undefined)?.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => {
      const code = (err as { code?: string }).code;
      fail(makeConnectError(err.message, code === 'ETIMEDOUT' ? 'UND_ERR_CONNECT_TIMEOUT' : code || 'UND_ERR_SOCKET'));
    });

    req.on('response', (res) => {
      clearTimeout(timer);
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', (err) => fail(makeConnectError(err.message, 'UND_ERR_SOCKET')));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(responseFromIncoming(res, chunks));
      });
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function resolveRequestUrl(input: RequestInfo | URL): URL | null {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  try {
    return new URL(raw);
  // gate-degrade: 非标准 URL 交给底层 fetch 处理
  } catch {
    return null;
  }
}

export function createControlPlaneFetch(options?: ControlPlaneFetchOptions): typeof fetch {
  ensureNodeHappyEyeballs();
  const fallbackFetch: typeof fetch = options?.fallbackFetch ?? ((input, init) => globalThis.fetch(input, init));
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const connectTimeoutMs = options?.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const cacheTtlMs = options?.osProxyCacheTtlMs ?? DEFAULT_OS_PROXY_CACHE_TTL_MS;
  const allowLoopbackProxy = Boolean(options?.allowLoopbackProxy);
  const tlsRejectUnauthorized = options?.tlsRejectUnauthorized ?? true;
  const readOsProxy = options?.readOsSystemProxy ?? (() => readDefaultOsSystemProxy(platform));

  let cachedOsProxy: { value: SystemProxyConfig | null; expiresAtMs: number } | null = null;
  const getOsProxy = async (): Promise<SystemProxyConfig | null> => {
    const now = Date.now();
    if (cachedOsProxy && now < cachedOsProxy.expiresAtMs) return cachedOsProxy.value;
    const value = await readOsProxy();
    cachedOsProxy = { value, expiresAtMs: now + cacheTtlMs };
    return value;
  };

  return async (input, init) => {
    const targetUrl = resolveRequestUrl(input);
    if (!targetUrl || (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:')) {
      return fallbackFetch(input, init);
    }
    if (!allowLoopbackProxy && isLoopbackHost(targetUrl.hostname)) {
      return fallbackFetch(input, init);
    }
    if (options?.electronNetFetch) {
      return options.electronNetFetch(input, init);
    }

    const noProxyRaw = env.NO_PROXY ?? env.no_proxy;
    const envProxyRaw =
      env.FLUX_CONTROL_PLANE_PROXY ||
      (targetUrl.protocol === 'https:' ? env.HTTPS_PROXY || env.https_proxy : '') ||
      env.HTTP_PROXY ||
      env.http_proxy ||
      env.ALL_PROXY ||
      env.all_proxy;

    let proxyUrl = normalizeProxyUrl(envProxyRaw);
    let extraBypass: readonly string[] = [];
    if (!proxyUrl && env.FLUX_DISABLE_SYSTEM_PROXY !== '1') {
      const osProxy = await getOsProxy();
      if (osProxy?.enabled) {
        const chosen = targetUrl.protocol === 'https:' ? osProxy.httpsProxy || osProxy.httpProxy : osProxy.httpProxy || osProxy.httpsProxy;
        proxyUrl = normalizeProxyUrl(chosen);
        extraBypass = osProxy.bypassList;
      }
    }

    if (!proxyUrl || shouldBypassControlPlaneProxy(targetUrl, noProxyRaw, extraBypass, allowLoopbackProxy)) {
      return fallbackFetch(input, init);
    }
    return fetchViaHttpProxy(targetUrl, init, proxyUrl, connectTimeoutMs, tlsRejectUnauthorized);
  };
}

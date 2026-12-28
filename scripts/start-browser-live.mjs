#!/usr/bin/env node
/**
 * Hermes Flux Desktop — 浏览器直跑开发服务器 (Browser Live Runner)
 * 
 * 【设计意图 (Why)】
 *   日常开发与视觉验收完全不需要打包为 exe！
 *   通过本脚本，前端桌面壳可直接在 Chrome / Edge 等标准浏览器中 100% 运行，
 *   并直连真实 Hermes 网关，修改源码后只需刷新浏览器即可即时验证。
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { attachGatewayWsProxy } from './lib/ws-proxy.mjs';
import { classifyConnectionError, isRelaySyntheticUrl } from '@hermes-flux/core';
import { createRelayBrowserBridge } from './lib/relay-browser-bridge.mjs';
import { buildStoreZip } from './lib/zip-store.mjs';
import {
  assessDistFreshness,
  collectArtifactFingerprint,
  describePortOccupant,
  formatOccupiedReport,
  formatStaleReport,
  readGitBranch,
} from './lib/live-preflight.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// 开源项目不内置默认网关：地址只能来自 deployments 配置环境变量 FLUX_GATEWAY_URL 或用户在连接面板填写，凭据绝不落盘
const GW_BASE = (process.env.FLUX_GATEWAY_URL || '').replace(/\/+$/, '');
const PORT = Number(process.env.PORT) || 9120;
const SUPPRESS_TELEMETRY_PROMPT = process.env.FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT === '1';
const RAW_CP_URL = (process.env.FLUX_RELAY_CONTROL_PLANE_URL || '').trim().replace(/\/+$/, '');
const LOOPBACK_TELEMETRY_ENDPOINT = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}$/i.test(RAW_CP_URL)
  ? RAW_CP_URL
  : '';

const cookieByOrigin = new Map();
const cookieCredHashByOrigin = new Map();
const RELAY_IDENTITY_PERSIST_PREFIX = 'relay:client-identity:';
const IS_BROWSER_LIVE_E2E_ENV =
  Boolean(process.env.CI) ||
  Boolean(LOOPBACK_TELEMETRY_ENDPOINT) ||
  Object.keys(process.env).some((k) => k.startsWith('FLUX_E2E_')) ||
  process.env.FLUX_BROWSER_LIVE_PERSIST_IDENTITY === '0' ||
  (process.env.FLUX_NO_OPEN_BROWSER === '1' &&
    PORT !== 9120 &&
    process.env.FLUX_BROWSER_LIVE_PERSIST_IDENTITY !== '1');
const BROWSER_LIVE_IDENTITY_FILE = path.join(os.homedir(), '.hermes-flux', `browser-live-identity-${PORT}.json`);

function createBrowserLiveSecretStore() {
  const backing = new Map();
  if (!IS_BROWSER_LIVE_E2E_ENV && fs.existsSync(BROWSER_LIVE_IDENTITY_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(BROWSER_LIVE_IDENTITY_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (k.startsWith(RELAY_IDENTITY_PERSIST_PREFIX) && typeof v === 'string') {
            backing.set(k, v);
          }
        }
      }
    } catch {
      // ignore corrupted browser-live identity file
    }
  }
  const persistIdentities = () => {
    if (IS_BROWSER_LIVE_E2E_ENV) return;
    try {
      const snapshot = {};
      for (const [k, v] of backing.entries()) {
        if (k.startsWith(RELAY_IDENTITY_PERSIST_PREFIX)) snapshot[k] = v;
      }
      const dir = path.dirname(BROWSER_LIVE_IDENTITY_FILE);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${BROWSER_LIVE_IDENTITY_FILE}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, BROWSER_LIVE_IDENTITY_FILE);
    } catch {
      // non-fatal persistence failure in dev runner
    }
  };
  return {
    has: (k) => backing.has(k),
    get: (k) => backing.get(k),
    keys: () => backing.keys(),
    set(k, v) {
      backing.set(k, v);
      if (String(k).startsWith(RELAY_IDENTITY_PERSIST_PREFIX)) persistIdentities();
      return this;
    },
    delete(k) {
      const res = backing.delete(k);
      if (res && String(k).startsWith(RELAY_IDENTITY_PERSIST_PREFIX)) persistIdentities();
      return res;
    },
    clear() {
      backing.clear();
      if (!IS_BROWSER_LIVE_E2E_ENV) persistIdentities();
    },
  };
}

const secretStore = createBrowserLiveSecretStore();
const SECRET_CSRF_TOKEN = crypto.randomBytes(32).toString('hex');
const PREVIEW_RESET_TOKEN =
  IS_BROWSER_LIVE_E2E_ENV && process.env.FLUX_PREVIEW_ALLOW_STATE_RESET === '1'
    ? String(process.env.FLUX_PREVIEW_RESET_TOKEN || '').trim()
    : '';
const relayLive = createRelayBrowserBridge({ secretStore });
let lastKnownBaseUrl = '';

function getUrlOrigin(rawUrl) {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return '';
  }
}

function computeCredHash(username, password) {
  return crypto.createHash('sha256').update(`${username || ''}\0${password || ''}`).digest('hex');
}

function getOriginCookie(targetUrl) {
  const origin = getUrlOrigin(targetUrl);
  return origin ? (cookieByOrigin.get(origin) || '') : '';
}

function getOriginCredHash(targetUrl) {
  const origin = getUrlOrigin(targetUrl);
  return origin ? (cookieCredHashByOrigin.get(origin) || '') : '';
}

function setOriginCookie(targetUrl, cookie, credHash = '') {
  const origin = getUrlOrigin(targetUrl);
  if (!origin) return;
  if (cookie) {
    cookieByOrigin.set(origin, cookie);
    if (credHash) cookieCredHashByOrigin.set(origin, credHash);
    else cookieCredHashByOrigin.delete(origin);
  } else {
    cookieByOrigin.delete(origin);
    cookieCredHashByOrigin.delete(origin);
  }
}

function clearOriginCookie(targetUrl) {
  const origin = getUrlOrigin(targetUrl);
  if (origin) {
    cookieByOrigin.delete(origin);
    cookieCredHashByOrigin.delete(origin);
  }
}

process.on('uncaughtException', (err) => {
  console.error('[Browser Live UncaughtException]', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Browser Live UnhandledRejection]', reason);
});

/**
 * 【设计意图 (Why)】浏览器直跑模式下，凭据由用户在连接面板输入并经 PAL 桥透传到 /__gw/auth，
 *   服务端必须复刻桌面主进程 ipc.ts:167-216 的认证链路，而非依赖环境变量预登录。
 * 【防范的历史坑 (Pitfall)】旧实现用空密码预登录导致 /auth/password-login 返回 401，
 *   sessionCookie 为空，/api/auth/ws-ticket 返回 401 no_cookie；且 ticket 为空时仍返回
 *   ok:true，把鉴权失败伪装成成功，使前端拼出不带 ticket 的 WS URL 被网关拒绝握手。
 * 【约束与规则 (Rules)】登录 → 提取 Set-Cookie → 带 Cookie 换 ticket 三步必须全部成功；
 *   任一步失败都显式返回 ok:false，ticket 缺失等同失败，绝不降级为空字符串（Failure Is Not Empty）。
 */
function normalizeGatewayUrl(rawUrl) {
  let base = (rawUrl || '').trim();
  if (!base) return '';
  if (base.startsWith('ws://')) base = base.replace('ws://', 'http://');
  if (base.startsWith('wss://')) base = base.replace('wss://', 'https://');
  if (!base.startsWith('http://') && !base.startsWith('https://')) {
    const isLoopback = /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base) || base.startsWith('127.0.0.1:') || base.startsWith('localhost:');
    base = isLoopback ? `http://${base}` : `https://${base}`;
  }
  return base.replace(/\/+$/, '');
}

async function authenticateWithCredentials(baseUrl, username, password, opts = {}) {
  const base = normalizeGatewayUrl(baseUrl);
  if (!base) throw new Error('未配置网关地址，请先在连接面板填写');
  await relayLive.ensureRelayTunnelForUrl(base);

  // 1. 先探测 /api/status：判断是否免密或者服务是否正常
  let statusData = {};
  let statusErr = null;
  let statusOk = false;
  const probeTimeoutMs = Number(opts?.timeoutMs) > 0 ? Number(opts.timeoutMs) : 1200;
  try {
    const statusRes = await relayLive.fetchImpl(`${base}/api/status`, {
      headers: { Accept: 'application/json' },
      ...(opts?.probeOnly ? { signal: AbortSignal.timeout(probeTimeoutMs) } : {}),
    });
    if (statusRes.ok) {
      statusOk = true;
      statusData = await statusRes.json().catch(() => ({}));
    } else if (statusRes.status === 401 || statusRes.status === 403) {
      statusErr = new Error(`服务返回异常 HTTP ${statusRes.status}`);
    } else if (opts?.probeOnly || statusRes.status >= 500) {
      statusErr = new Error(`HTTP ${statusRes.status}`);
    }
  } catch (err) {
    statusErr = err;
  }
  const version = typeof statusData?.version === 'string' && statusData.version.trim()
    ? statusData.version.trim()
    : undefined;
  const installId = typeof statusData?.install_id === 'string' && statusData.install_id.trim()
    ? statusData.install_id.trim()
    : undefined;

  const authRequired = Boolean(statusData?.auth_required);
  if (opts?.probeOnly) {
    if (!statusOk) {
      throw statusErr || new Error(`Probe failed (${base})`);
    }
    const hasReusableSession = Boolean(getOriginCookie(base));
    if (opts?.failFastOnMissingCredentials && authRequired && !hasReusableSession) {
      return {
        ok: false,
        authError: true,
        authRequired: true,
        hasReusableSession: false,
        ticket: null,
        version,
        installId,
        message: '该网关开启了安全拦截，必须输入用户名与密码',
      };
    }
    return { ticket: null, version, installId, authRequired, hasReusableSession };
  }

  // 免密网关判定：如果不需要认证，且用户没有输入密码，清理对应 Origin 旧凭据后直接放行无需 Basic Auth
  if (statusData && statusData.auth_required === false && !password) {
    clearOriginCookie(base);
    return { ticket: null, version, installId };
  }

  // 按目标网关 Origin + 凭据摘要复用会话 Cookie 换取 ticket，避免页面 reload 或重连重复登录触发网关 429 限流
  const existingCookie = getOriginCookie(base);
  const existingCredHash = getOriginCredHash(base);
  const currentCredHash = password ? computeCredHash(username, password) : '';
  const canReuseCookie = Boolean(
    existingCookie && (!password || (existingCredHash && existingCredHash === currentCredHash)),
  );
  if (canReuseCookie) {
    try {
      const ticketRes = await relayLive.fetchImpl(`${base}/api/auth/ws-ticket`, {
        method: 'POST',
        headers: { Accept: 'application/json', Cookie: existingCookie, Origin: base },
      });
      if (ticketRes.ok) {
        const ticketData = await ticketRes.json().catch(() => ({}));
        if (ticketData?.ticket) return { ticket: ticketData.ticket, version, installId };
      } else if (ticketRes.status === 401) {
        clearOriginCookie(base);
      }
    } catch {
      // 网络异常保留既有 cookie，继续走下方的凭据或登录流程
    }
  }

  // 若无密码且网关需要认证（或有已持久化用户名），禁止向登录接口发送空密码
  if (!password) {
    if (statusErr) {
      throw new Error(`无法连接到网关 (${base}): ${statusErr.message || String(statusErr)}`);
    }
    if (statusData.auth_required || username) {
      throw new Error('该网关开启了安全拦截，必须输入用户名与密码');
    }
    return { ticket: null, version, installId };
  }

  const loginRes = await relayLive.fetchImpl(`${base}/auth/password-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: base },
    body: JSON.stringify({ username, password, provider: 'basic' }),
  });
  if (loginRes.status === 401) {
    throw new Error('认证失败: 用户名或密码错误 (HTTP 401)');
  }
  if (!loginRes.ok) {
    throw new Error(`登录接口异常 HTTP ${loginRes.status}`);
  }

  // 仅取每条 Set-Cookie 的 name=value 段，剥离 Path/Expires/HttpOnly 等属性后拼成请求头并按 Origin 隔离落表
  const setCookies = typeof loginRes.headers.getSetCookie === 'function'
    ? loginRes.headers.getSetCookie()
    : [loginRes.headers.get('set-cookie') || ''];
  const nextCookie = setCookies.map((c) => c.split(';')[0].trim()).filter(Boolean).join('; ');
  if (!nextCookie && !isRelaySyntheticUrl(base)) {
    throw new Error('登录成功但网关未下发会话 Cookie，无法换取 WS ticket');
  }
  if (nextCookie) {
    setOriginCookie(base, nextCookie, currentCredHash);
  }

  const ticketRes = await relayLive.fetchImpl(`${base}/api/auth/ws-ticket`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      ...(nextCookie ? { Cookie: nextCookie } : {}),
      Origin: base,
    },
  });
  if (ticketRes.status === 401) {
    clearOriginCookie(base);
  }
  if (!ticketRes.ok) {
    throw new Error(`获取 WebSocket 凭证失败 HTTP ${ticketRes.status}`);
  }
  const ticketData = await ticketRes.json().catch(() => ({}));
  if (typeof ticketData.ticket !== 'string' || !ticketData.ticket) {
    clearOriginCookie(base);
    throw new Error('网关未返回有效的 WebSocket ticket');
  }
  return { ticket: ticketData.ticket, version, installId };
}

async function httpProxy(cookie, { baseUrl, path: p = '', method = 'GET', params, headers: extraHeaders, body, ticket } = {}) {
  const b = normalizeGatewayUrl(baseUrl);
  if (!b) throw new Error('未配置网关地址');

  const safePath = (p || '').trim();
  let fullUrl = safePath ? `${b}${safePath.startsWith('/') ? '' : '/'}${safePath}` : b;
  if (params && typeof params === 'object') {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (typeof v !== 'undefined' && v !== null) q.append(k, String(v));
    }
    const qs = q.toString();
    if (qs) fullUrl += (fullUrl.includes('?') ? '&' : '?') + qs;
  }

  // REST 降级通道与桌面主进程 ipc.ts 对齐，注入 Origin、同源 Cookie 与 X-WS-Ticket
  const effectiveCookie = typeof cookie === 'string' && cookie ? cookie : getOriginCookie(b);
  const headers = {
    Accept: 'application/json',
    Origin: b,
    ...(effectiveCookie ? { Cookie: effectiveCookie } : {}),
  };
  if (ticket) headers['X-WS-Ticket'] = ticket;
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (k.toLowerCase() === 'x-hermes-flux-enroll' && typeof v === 'string' && v.trim() === '1') {
        headers['X-Hermes-Flux-Enroll'] = '1';
      }
    }
  }

  const fetchOptions = {
    method,
    headers,
  };
  if (body && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    fetchOptions.body = JSON.stringify(body);
  }

  const res = await relayLive.fetchImpl(fullUrl, fetchOptions);
  if (!res.ok) {
    let detail = res.statusText || '';
    try {
      const errText = await res.text();
      if (errText) {
        try {
          const parsedErr = JSON.parse(errText);
          const msg = parsedErr?.detail || parsedErr?.message || parsedErr?.error;
          if (typeof msg === 'string' && msg.trim()) {
            detail = msg.trim();
          } else {
            detail = errText.slice(0, 300);
          }
        } catch {
          detail = errText.slice(0, 300);
        }
      }
    } catch {
      // ignore error body parse failures
    }
    throw new Error(detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`);
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    return await res.json();
  }
  const { detectPreviewBinaryMimeFromRequestPath } = await getCoreModule();
  const rawMime = contentType.split(';')[0].trim();
  const isMediaType =
    rawMime.startsWith('image/') ||
    rawMime.startsWith('video/') ||
    rawMime.startsWith('audio/') ||
    rawMime.startsWith('font/') ||
    rawMime.startsWith('application/font-') ||
    rawMime === 'application/vnd.ms-fontobject' ||
    rawMime === 'application/wasm';
  const detectedExtMime = detectPreviewBinaryMimeFromRequestPath(safePath);
  if (isMediaType || (detectedExtMime !== null && !rawMime.includes('text/html'))) {
    const arrayBuffer = await res.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString('base64');
    const mime = isMediaType ? rawMime : detectedExtMime;
    return `data:${mime};base64,${base64}`;
  }
  return await res.text();
}

function readBody(req) {
  return new Promise((resolve) => {
    let buf = '';
    req.on('data', (d) => { buf += d; });
    req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch { resolve({}); } });
  });
}

function isLoopbackOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(origin).trim());
}

function isExactLocalHost(req) {
  const host = String(req.headers.host || '').trim();
  return new RegExp(`^(127\\.0\\.0\\.1|localhost):${PORT}$`, 'i').test(host);
}

function isExactLocalOrigin(req, { requireOrigin = false } = {}) {
  if (!isExactLocalHost(req)) return false;
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && String(fetchSite).trim().toLowerCase() !== 'same-origin') {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) return !requireOrigin;
  return new RegExp(`^http://(127\\.0\\.0\\.1|localhost):${PORT}$`, 'i').test(String(origin).trim());
}

function isAuthorizedSecretRequest(req) {
  if (req.method !== 'POST') return false;
  if (!isExactLocalOrigin(req, { requireOrigin: true })) return false;
  return req.headers['x-flux-secret-token'] === SECRET_CSRF_TOKEN;
}

function isAuthorizedRelayRequest(req) {
  if (req.method !== 'GET' && req.method !== 'POST') return false;
  if (!isExactLocalOrigin(req, { requireOrigin: req.method === 'POST' })) return false;
  return req.headers['x-flux-secret-token'] === SECRET_CSRF_TOKEN;
}

function isEnvSecretFile(name) {
  const lower = String(name || '').trim().toLowerCase();
  return lower === '.env' || (lower.startsWith('.env.') && lower !== '.env.example');
}

function isEnvSecretPath(targetPath) {
  const segments = String(targetPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean);
  return segments.some((seg) => isEnvSecretFile(seg));
}

let ROOT_REAL = ROOT;
try {
  ROOT_REAL = fs.realpathSync(ROOT);
} catch {}

function isWithinDir(baseDir, candidate) {
  const rel = path.relative(baseDir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveInsideRoot(rawPath, options = {}) {
  const { followTargetSymlink = true } = options;
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (trimmed.includes('\0')) return null;
  const resolved = !trimmed
    ? ROOT
    : path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(ROOT, trimmed);
  if (!isWithinDir(ROOT, resolved)) return null;
  const relLex = path.relative(ROOT, resolved);
  if (relLex && isEnvSecretPath(relLex)) return null;
  try {
    if (fs.existsSync(resolved)) {
      if (!followTargetSymlink) {
        const lstat = fs.lstatSync(resolved);
        const parentReal = fs.realpathSync(path.dirname(resolved));
        if (!isWithinDir(ROOT_REAL, parentReal)) return null;
        const relParent = path.relative(ROOT_REAL, parentReal);
        if (relParent && isEnvSecretPath(relParent)) return null;
        if (lstat.isSymbolicLink()) return resolved;
      }
      const real = fs.realpathSync(resolved);
      if (!isWithinDir(ROOT_REAL, real)) return null;
      const relReal = path.relative(ROOT_REAL, real);
      if (relReal && isEnvSecretPath(relReal)) return null;
      return real;
    }
    let probe = path.dirname(resolved);
    while (probe && probe !== path.dirname(probe) && !fs.existsSync(probe)) {
      probe = path.dirname(probe);
    }
    if (probe && fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (!isWithinDir(ROOT_REAL, realProbe)) return null;
    }
  } catch {
    return null;
  }
  return resolved;
}

let cachedCoreMod = null;
async function getCoreModule() {
  if (!cachedCoreMod) {
    cachedCoreMod = await import('@hermes-flux/core');
  }
  return cachedCoreMod;
}

let cachedPreviewProtocolMod = null;
async function getPreviewProtocolModule() {
  if (!cachedPreviewProtocolMod) {
    cachedPreviewProtocolMod = await import('../packages/desktop/dist/main/previewProtocol.mjs');
  }
  return cachedPreviewProtocolMod;
}

let cachedWorkspaceFsMod = null;
async function getWorkspaceFsModule() {
  if (!cachedWorkspaceFsMod) {
    cachedWorkspaceFsMod = await import('../packages/desktop/dist/main/workspaceFs.mjs');
  }
  return cachedWorkspaceFsMod;
}

async function getListWorkspaceDirectory() {
  const mod = await getWorkspaceFsModule();
  return mod.listWorkspaceDirectory;
}

/**
 * 执行启动自检。
 *
 * 【设计意图 (Why)】把「端口是否被别的 worktree 占着」「dist 是否落后源码」两个
 *   最易伪装成「功能没生效」的假象，在启动瞬间显式暴露，而不是等开发者肉眼比对界面。
 *
 * 【约束与规则 (Rules)】
 *   - 端口空闲 ⇒ ok:true；
 *   - 端口被占用 ⇒ 一律 ok:false，由退出码区分「产物一致(2)」与「产物不同(1)」；
 *   - 本仓 dist 缺失 ⇒ ok:false，退出码 3（必须先 build）；
 *   - 产物陈旧 ⇒ 仅打印告警，仍允许启动。
 */
async function runPreflight({ localFingerprint }) {
  if (localFingerprint.missing.length > 0) {
    console.error(`\n✖ 本仓 dist 缺失，无法启动：${localFingerprint.missing.join(', ')}`);
    console.error('  请先执行：npm run build\n');
    return { ok: false, exitCode: 3 };
  }

  const occupant = await describePortOccupant({ port: PORT, local: localFingerprint });
  if (occupant.occupied) {
    console.error(formatOccupiedReport({ port: PORT, local: localFingerprint, occupant }));
    return { ok: false, exitCode: occupant.sameBytes ? 2 : 1 };
  }

  const freshness = assessDistFreshness(ROOT);
  if (freshness.stale) {
    console.warn(formatStaleReport(freshness));
  }

  return { ok: true, exitCode: 0 };
}

async function start() {
  /**
   * 本仓产物指纹与分支名：启动时算一次。
   * 【设计意图 (Why)】既用于端口占用时的归属比对，也通过 /__live/identity 暴露给
   *   后续实例，使下一次启动能直接知道「占着端口的是哪个仓库、哪条分支」。
   * 【约束与规则 (Rules)】只算一次并常驻内存：dist 变化必须重启进程，避免身份声明与实际字节漂移。
   */
  const localFingerprint = collectArtifactFingerprint(ROOT);
  const branch = readGitBranch(ROOT);
  let previewController = null;
  async function ensurePreviewController() {
    if (!previewController) {
      const { createPreviewProtocolController } = await getPreviewProtocolModule();
      previewController = createPreviewProtocolController({
        getGatewayAuth: (targetOrigin) => {
          const origin = getUrlOrigin(targetOrigin || lastKnownBaseUrl || GW_BASE);
          return { cookies: origin ? (cookieByOrigin.get(origin) || '') : '', origin };
        },
        getFallbackCwd: () => ROOT,
        fetchImpl: relayLive.fetchImpl,
        resolveLocalFile: (rawPath) =>
          !rawPath || isEnvSecretPath(rawPath) ? null : resolveInsideRoot(rawPath),
      });
    }
    return previewController;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const sendJson = (obj, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };

    // 0. 实例身份自述：供后续启动的自检比对「占端口的到底是谁」
    if (url.pathname === '/__live/identity') {
      return sendJson({
        root: ROOT,
        branch,
        port: PORT,
        pid: process.pid,
        files: localFingerprint.files,
        missing: localFingerprint.missing,
        combined: localFingerprint.combined,
      });
    }

    // 0b. 服务端代理最新中继插件 manifest（规避线上重复 CORS 头与浏览器缓存）
    if (url.pathname === '/__live/relay-plugin-latest') {
      if (!isExactLocalOrigin(req, { requireOrigin: false })) return sendJson({ error: 'Forbidden origin' }, 403);
      try {
        const upstream = await fetch('https://www.hermesflux.com/releases/relay/latest/latest.json', {
          method: 'GET',
          cache: 'no-store',
          signal: AbortSignal.timeout(4000),
        });
        if (!upstream.ok) return sendJson({ error: `HTTP ${upstream.status}` }, 502);
        const raw = await upstream.json();
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        return res.end(
          JSON.stringify({
            version: typeof raw?.version === 'string' ? raw.version : null,
            tag: typeof raw?.tag === 'string' ? raw.tag : null,
          }),
        );
      } catch (err) {
        return sendJson({ error: err instanceof Error ? err.message : String(err) }, 502);
      }
    }

    // 1. 网关认证换票据接口：凭据来自连接面板，原样透传，不做环境变量预登录
    if (url.pathname === '/__gw/auth') {
      if (!isExactLocalOrigin(req, { requireOrigin: false })) return sendJson({ error: 'Forbidden origin' }, 403);
      const startAt = Date.now();
      try {
        const body = await readBody(req);
        const authResult = await authenticateWithCredentials(
          body.url || body.baseUrl || GW_BASE,
          typeof body.username === 'string' ? body.username : '',
          typeof body.password === 'string' ? body.password : '',
          {
            probeOnly: Boolean(body?.probeOnly),
            failFastOnMissingCredentials: Boolean(body?.failFastOnMissingCredentials),
            ...(Number(body?.timeoutMs) > 0 ? { timeoutMs: Number(body.timeoutMs) } : {}),
          },
        );
        if (authResult?.ok === false) {
          return sendJson({
            ok: false,
            authError: Boolean(authResult.authError),
            ...(authResult.authRequired !== undefined ? { authRequired: authResult.authRequired } : {}),
            ...(authResult.hasReusableSession !== undefined ? { hasReusableSession: authResult.hasReusableSession } : {}),
            latency: Date.now() - startAt,
            ...(authResult.version ? { version: authResult.version } : {}),
            ...(authResult.installId ? { installId: authResult.installId } : {}),
            message: authResult.message || '认证失败',
          });
        }
        return sendJson({
          ok: true,
          ticket: authResult.ticket,
          latency: Date.now() - startAt,
          ...(authResult.version ? { version: authResult.version } : {}),
          ...(authResult.installId ? { installId: authResult.installId } : {}),
          ...(authResult.authRequired !== undefined ? { authRequired: authResult.authRequired } : {}),
          ...(authResult.hasReusableSession !== undefined ? { hasReusableSession: authResult.hasReusableSession } : {}),
          message: `认证就绪 · Gateway ${body.url || body.baseUrl || GW_BASE || '未配置'}`,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const isAuthOrConfig = classifyConnectionError(msg) === 'auth' || /40[13]|安全拦截|用户名|密码|认证失败|Cookie|ticket|请先填写网关地址/i.test(msg);
        return sendJson({ ok: false, ...(isAuthOrConfig ? { authError: true } : {}), message: msg, latency: Date.now() - startAt });
      }
    }

    // 1a. 云端中继账号与 E2EE 隧道管理
    if (url.pathname.startsWith('/__relay/')) {
      if (!isAuthorizedRelayRequest(req)) return sendJson({ error: 'Forbidden' }, 403);
      const body = req.method === 'POST' ? await readBody(req) : {};
      const handled = await relayLive.handleHttpRoute(url.pathname, body, sendJson);
      if (handled) return;
    }

    // 1b. 清理指定网关 Origin Cookie
    if (url.pathname === '/__gw/clear-cookie') {
      if (!isAuthorizedSecretRequest(req)) return sendJson({ error: 'Forbidden' }, 403);
      const body = await readBody(req);
      const targetUrl = normalizeGatewayUrl(body?.url || body?.origin || '');
      if (targetUrl) clearOriginCookie(targetUrl);
      return sendJson({ ok: true });
    }

    // 1b-preview. 仅限隔离 E2E/UI 预览模式使用的跨场景状态重置接口（需进程级随机令牌校验）
    if (url.pathname === '/__live/reset-state' && req.method === 'POST') {
      const headerToken = String(req.headers['x-flux-preview-reset-token'] || '').trim();
      if (!PREVIEW_RESET_TOKEN || !headerToken || headerToken !== PREVIEW_RESET_TOKEN) {
        return sendJson({ error: 'Forbidden' }, 403);
      }
      cookieByOrigin.clear();
      cookieCredHashByOrigin.clear();
      secretStore.clear();
      lastKnownBaseUrl = '';
      await relayLive.reset();
      return sendJson({ ok: true });
    }

    // 1c. 浏览器直跑内存密钥库接口（严格同源 + Host + Sec-Fetch-Site + 启动期 CSRF Token 校验）
    const isReservedRelaySecretKey = (k) => typeof k === 'string' && k.trim().toLowerCase().startsWith('relay:');
    if (url.pathname === '/__secret/set') {
      if (!isAuthorizedSecretRequest(req)) return sendJson({ error: 'Forbidden' }, 403);
      const body = await readBody(req);
      const key = typeof body?.key === 'string' ? body.key.trim() : '';
      if (!key) return sendJson({ ok: false });
      if (isReservedRelaySecretKey(key)) return sendJson({ error: 'Forbidden' }, 403);
      secretStore.set(key, String(body?.value ?? ''));
      return sendJson({ ok: true });
    }

    if (url.pathname === '/__secret/get') {
      if (!isAuthorizedSecretRequest(req)) return sendJson({ error: 'Forbidden' }, 403);
      const body = await readBody(req);
      const key = typeof body?.key === 'string' ? body.key.trim() : '';
      if (!key) return sendJson({ value: null });
      if (isReservedRelaySecretKey(key)) return sendJson({ error: 'Forbidden' }, 403);
      return sendJson({ value: secretStore.has(key) ? secretStore.get(key) : null });
    }

    if (url.pathname === '/__secret/delete') {
      if (!isAuthorizedSecretRequest(req)) return sendJson({ error: 'Forbidden' }, 403);
      const body = await readBody(req);
      const key = typeof body?.key === 'string' ? body.key.trim() : '';
      if (!key) return sendJson({ ok: false });
      if (isReservedRelaySecretKey(key)) return sendJson({ error: 'Forbidden' }, 403);
      return sendJson({ ok: secretStore.delete(key) });
    }

    if (url.pathname === '/__secret/has') {
      if (!isAuthorizedSecretRequest(req)) return sendJson({ error: 'Forbidden' }, 403);
      const body = await readBody(req);
      const key = typeof body?.key === 'string' ? body.key.trim() : '';
      if (!key) return sendJson({ has: false });
      if (isReservedRelaySecretKey(key)) return sendJson({ error: 'Forbidden' }, 403);
      return sendJson({ has: secretStore.has(key) });
    }

    if (url.pathname === '/__secret/list') {
      if (!isAuthorizedSecretRequest(req)) return sendJson({ error: 'Forbidden' }, 403);
      return sendJson({ keys: Array.from(secretStore.keys()).filter((k) => !isReservedRelaySecretKey(k)) });
    }

    // 2. 网关 REST 代理
    if (url.pathname === '/__gw/proxy') {
      if (!isExactLocalOrigin(req, { requireOrigin: false })) return sendJson({ error: 'Forbidden origin' }, 403);
      let body;
      try {
        body = await readBody(req);
        const targetBase = body?.baseUrl || lastKnownBaseUrl || GW_BASE;
        if (body?.baseUrl) lastKnownBaseUrl = body.baseUrl;
        const result = await httpProxy(getOriginCookie(targetBase), {
          baseUrl: targetBase,
          path: body.path,
          method: body.method,
          params: body.params,
          ...(body.headers ? { headers: body.headers } : {}),
          body: body.body,
          ticket: body.ticket,
        });
        return sendJson(result ?? null);
      } catch (err) {
        console.error('[Browser Live Proxy Error]', err.message, body?.path);
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: String(err) }));
      }
    }

    // 2b. 本地工作区目录列举接口（仅限回环 Origin 且严格锁定在 ROOT 之内，屏蔽 .env 凭据）
    if (url.pathname === '/__fs/list-directory') {
      if (!isLoopbackOrigin(req)) return sendJson({ error: 'Forbidden origin' }, 403);
      if (req.method !== 'POST') return sendJson({ error: 'Method not allowed' }, 405);
      const body = await readBody(req);
      const targetDir = body?.dirPath ? resolveInsideRoot(body.dirPath) : ROOT;
      if (!targetDir) return sendJson(null);
      try {
        const listWorkspaceDirectory = await getListWorkspaceDirectory();
        const entries = listWorkspaceDirectory(targetDir, { cwd: ROOT });
        if (!Array.isArray(entries)) return sendJson(null);
        return sendJson(entries.filter((entry) => !isEnvSecretFile(entry?.name)));
      } catch (err) {
        console.warn('[Browser Live FS] list-directory failed:', err);
        return sendJson(null);
      }
    }

    if (url.pathname === '/__fs/create-directory') {
      if (!isLoopbackOrigin(req)) return sendJson({ error: 'Forbidden origin' }, 403);
      if (req.method !== 'POST') return sendJson({ error: 'Method not allowed' }, 405);
      const body = await readBody(req);
      const parentDir = body?.parentDir ? resolveInsideRoot(body.parentDir) : null;
      if (!parentDir) return sendJson({ ok: false, error: 'PATH_OUTSIDE_ROOT' });
      const folderName = typeof body?.folderName === 'string' ? body.folderName.trim() : '';
      const candidateTarget = folderName ? resolveInsideRoot(path.join(parentDir, folderName)) : null;
      if (!candidateTarget) return sendJson({ ok: false, error: 'PATH_OUTSIDE_ROOT' });
      try {
        const { createWorkspaceDirectory } = await getWorkspaceFsModule();
        const res = createWorkspaceDirectory(parentDir, folderName, { cwd: ROOT });
        if (res?.ok && res.path && !resolveInsideRoot(res.path)) {
          return sendJson({ ok: false, error: 'PATH_OUTSIDE_ROOT' });
        }
        return sendJson(res);
      } catch (err) {
        console.warn('[Browser Live FS] create-directory failed:', err);
        return sendJson({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (url.pathname === '/__fs/rename-directory') {
      if (!isLoopbackOrigin(req)) return sendJson({ error: 'Forbidden origin' }, 403);
      if (req.method !== 'POST') return sendJson({ error: 'Method not allowed' }, 405);
      const body = await readBody(req);
      const dirPath = body?.dirPath ? resolveInsideRoot(body.dirPath, { followTargetSymlink: false }) : null;
      if (!dirPath) return sendJson({ ok: false, error: 'PATH_OUTSIDE_ROOT' });
      if (path.resolve(dirPath) === path.resolve(ROOT_REAL)) {
        return sendJson({ ok: false, error: 'PROTECTED_ROOT_DIRECTORY' });
      }
      const newName = typeof body?.newName === 'string' ? body.newName.trim() : '';
      const candidateTarget = newName ? resolveInsideRoot(path.join(path.dirname(dirPath), newName)) : null;
      if (!candidateTarget) return sendJson({ ok: false, error: 'PATH_OUTSIDE_ROOT' });
      try {
        const { renameWorkspaceDirectory } = await getWorkspaceFsModule();
        const res = renameWorkspaceDirectory(dirPath, newName, { cwd: ROOT });
        if (res?.ok && res.path && !resolveInsideRoot(res.path)) {
          return sendJson({ ok: false, error: 'PATH_OUTSIDE_ROOT' });
        }
        return sendJson(res);
      } catch (err) {
        console.warn('[Browser Live FS] rename-directory failed:', err);
        return sendJson({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }

    // 2c. 本地工作区文件读取接口（仅限 ROOT 内 <=5MB 文件，屏蔽 .env*）
    if (url.pathname === '/__fs/read-file') {
      if (!isLoopbackOrigin(req)) return sendJson({ error: 'Forbidden origin' }, 403);
      if (req.method !== 'POST') return sendJson({ error: 'Method not allowed' }, 405);
      const body = await readBody(req);
      const filePath = typeof body?.filePath === 'string' ? body.filePath : '';
      const resolved = filePath && !isEnvSecretPath(filePath) ? resolveInsideRoot(filePath) : null;
      if (!resolved || isEnvSecretPath(path.relative(ROOT_REAL, resolved))) {
        return sendJson({ content: null });
      }
      try {
        if (!fs.existsSync(resolved)) return sendJson({ content: null });
        const st = fs.statSync(resolved);
        if (!st.isFile() || st.size > 5 * 1024 * 1024) return sendJson({ content: null });
        const { detectPreviewBinaryMimeFromRequestPath } = await getCoreModule();
        const binaryMime = detectPreviewBinaryMimeFromRequestPath(resolved);
        if (binaryMime) {
          const b64 = fs.readFileSync(resolved).toString('base64');
          return sendJson({ content: `data:${binaryMime};base64,${b64}` });
        }
        return sendJson({ content: fs.readFileSync(resolved, 'utf8') });
      } catch (err) {
        console.warn('[Browser Live FS] read-file failed:', err);
        return sendJson({ content: null });
      }
    }

    // 2c-1. 浏览器直跑富文档预览会话注册/注销与受控资源网关 (/ __preview/*)
    if (url.pathname === '/__preview/register') {
      if (!isLoopbackOrigin(req)) return sendJson({ error: 'Forbidden origin' }, 403);
      if (req.method !== 'POST') return sendJson({ error: 'Method not allowed' }, 405);
      const body = await readBody(req);
      const controller = await ensurePreviewController();
      const reg = controller.registerSession(body || {});
      if (!reg) return sendJson({ error: 'Invalid preview registration' }, 400);
      const entryUrlObj = new URL(reg.entryUrl);
      return sendJson({
        token: reg.token,
        entryUrl: `/__preview/${reg.token}${entryUrlObj.pathname}`,
      });
    }

    if (url.pathname === '/__preview/revoke') {
      if (!isLoopbackOrigin(req)) return sendJson({ error: 'Forbidden origin' }, 403);
      if (req.method !== 'POST') return sendJson({ error: 'Method not allowed' }, 405);
      const body = await readBody(req);
      const controller = await ensurePreviewController();
      controller.revokeSession(typeof body?.token === 'string' ? body.token : '');
      return sendJson({ ok: true });
    }

    if (url.pathname.startsWith('/__preview/')) {
      const rawOrigin = req.headers.origin;
      if (rawOrigin && rawOrigin !== 'null' && !isLoopbackOrigin(req)) {
        return sendJson({ error: 'Forbidden origin' }, 403);
      }
      const match = url.pathname.match(/^\/__preview\/([a-f0-9]+)(\/.*)$/);
      if (!match) return sendJson({ error: 'Not found' }, 404);
      const [, token, subPath] = match;
      const controller = await ensurePreviewController();
      const protoHeaders = new Headers();
      if (req.headers.range) protoHeaders.set('range', String(req.headers.range));
      if (req.headers.accept) protoHeaders.set('accept', String(req.headers.accept));
      const synthReq = new Request(`hermes-preview://${token}.preview${subPath}${url.search}`, {
        method: req.method,
        headers: protoHeaders,
      });
      const protoRes = await controller.handleProtocolRequest(synthReq);
      const outHeaders = Object.fromEntries(protoRes.headers.entries());
      outHeaders['Vary'] = 'Origin';
      res.writeHead(protoRes.status, outHeaders);
      if (req.method === 'HEAD' || !protoRes.body) {
        return res.end();
      }
      const nodeStream = Readable.fromWeb(protoRes.body);
      nodeStream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      nodeStream.pipe(res);
      return;
    }

    // 2d. 本地工作区大文件 / 二进制文件流式下载（支持 HEAD 探测与 GET 附件下载，严格锁定在 ROOT 内且屏蔽 .env*）
    if (url.pathname === '/__fs/download') {
      if (!isLoopbackOrigin(req)) return sendJson({ error: 'Forbidden origin' }, 403);
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson({ error: 'Method not allowed' }, 405);
      const filePath = url.searchParams.get('path') || '';
      const resolved = filePath && !isEnvSecretPath(filePath) ? resolveInsideRoot(filePath) : null;
      if (!resolved || isEnvSecretPath(path.relative(ROOT_REAL, resolved)) || !fs.existsSync(resolved)) {
        return sendJson({ error: 'Not found' }, 404);
      }
      try {
        const st = fs.statSync(resolved);
        if (!st.isFile()) return sendJson({ error: 'Not a file' }, 404);
        const fileName = path.basename(resolved);
        const safeAscii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(st.size),
          'Content-Disposition': `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        });
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(resolved).pipe(res);
        return;
      } catch (err) {
        console.warn('[Browser Live FS] download failed:', err);
        return sendJson({ error: 'Download failed' }, 500);
      }
    }

    // 2e. 远程网关文件流式附件下载（携带已登录会话 Cookie，支持 /api/fs/download 在 404 时回退 /api/files/download）
    if (url.pathname === '/__gw/download') {
      if (!isLoopbackOrigin(req)) return sendJson({ error: 'Forbidden origin' }, 403);
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson({ error: 'Method not allowed' }, 405);
      const filePath = url.searchParams.get('path') || '';
      const base = normalizeGatewayUrl(url.searchParams.get('baseUrl') || lastKnownBaseUrl || GW_BASE);
      const profile = url.searchParams.get('profile') || '';
      const sessionId = url.searchParams.get('session_id') || '';
      if (!base || !filePath) {
        return sendJson({ error: 'Missing gateway baseUrl or path' }, 400);
      }
      try {
        await relayLive.ensureRelayTunnelForUrl(base);
        const qPrimary = new URLSearchParams({ path: filePath });
        if (profile) qPrimary.set('profile', profile);
        if (sessionId) qPrimary.set('session_id', sessionId);
        const cookie = getOriginCookie(base);
        const upstreamHeaders = {
          Origin: base,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(req.headers.range ? { Range: String(req.headers.range) } : {}),
        };
        const upstreamMethod = req.method === 'HEAD' ? 'HEAD' : 'GET';
        let dlRes = await relayLive.fetchImpl(`${base}/api/fs/download?${qPrimary.toString()}`, {
          method: upstreamMethod,
          headers: upstreamHeaders,
        });
        if (dlRes.status === 404) {
          await dlRes.body?.cancel?.();
          dlRes = await relayLive.fetchImpl(`${base}/api/files/download?path=${encodeURIComponent(filePath)}`, {
            method: upstreamMethod,
            headers: upstreamHeaders,
          });
        }
        if (!dlRes.ok && dlRes.status !== 206) {
          await dlRes.body?.cancel?.();
          return sendJson({ error: `HTTP ${dlRes.status}` }, dlRes.status);
        }
        const fileName = path.basename(filePath.replace(/\\/g, '/')) || 'download';
        const safeAscii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
        const outStatus = dlRes.status === 206 ? 206 : 200;
        const outHeaders = {
          'Content-Type': dlRes.headers.get('content-type') || 'application/octet-stream',
          'Content-Disposition':
            dlRes.headers.get('content-disposition') ||
            `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        };
        const contentLen = dlRes.headers.get('content-length');
        if (contentLen) outHeaders['Content-Length'] = contentLen;
        const contentRange = dlRes.headers.get('content-range');
        if (contentRange) outHeaders['Content-Range'] = contentRange;
        const acceptRanges = dlRes.headers.get('accept-ranges');
        if (acceptRanges || outStatus === 206) outHeaders['Accept-Ranges'] = acceptRanges || 'bytes';
        res.writeHead(outStatus, outHeaders);
        if (req.method === 'HEAD' || !dlRes.body) return res.end();
        Readable.fromWeb(dlRes.body).pipe(res);
        return;
      } catch (err) {
        console.error('[Browser Live GW Download Error]', err);
        return sendJson({ error: String(err) }, 502);
      }
    }

    // 2f. 批量打包下载（本地文件 / 远程网关流 / Data URL / 纯文本 -> 单一 ZIP 附件）
    if (url.pathname === '/__gw/download-batch') {
      if (!isAuthorizedSecretRequest(req)) return sendJson({ error: 'Forbidden' }, 403);
      const body = await readBody(req);
      const items = Array.isArray(body?.items) ? body.items : [];
      if (items.length === 0) {
        return sendJson({ error: '没有可下载的文件', savedCount: 0, failedCount: 0 }, 400);
      }

      const entries = [];
      const errors = [];
      for (const item of items) {
        const rawName = String(item?.fileName || 'download');
        const sourcePath = typeof item?.sourcePath === 'string' ? item.sourcePath.trim() : '';
        const content = typeof item?.content === 'string' ? item.content : '';
        const remoteTarget =
          (typeof item?.remoteUrl === 'string' && item.remoteUrl.trim()) ||
          (content.startsWith('http://') || content.startsWith('https://') ? content : '');

        try {
          if (sourcePath) {
            const resolved = !isEnvSecretPath(sourcePath) ? resolveInsideRoot(sourcePath) : null;
            if (resolved && !isEnvSecretPath(path.relative(ROOT_REAL, resolved)) && fs.existsSync(resolved)) {
              const st = fs.statSync(resolved);
              if (st.isFile()) {
                entries.push({ name: rawName || path.basename(resolved), data: fs.readFileSync(resolved) });
                continue;
              }
            }
            if (!remoteTarget && !content) {
              errors.push(`${rawName}: 无法读取本地源文件`);
              continue;
            }
          }

          if (remoteTarget) {
            const parsedRemote = new URL(remoteTarget);
            if (parsedRemote.protocol !== 'http:' && parsedRemote.protocol !== 'https:') {
              errors.push(`${rawName}: 非法远程下载地址`);
              continue;
            }
            await relayLive.ensureRelayTunnelForUrl(parsedRemote.origin);
            const cookie = getOriginCookie(parsedRemote.origin);
            const upstreamHeaders = {
              Origin: parsedRemote.origin,
              ...(cookie ? { Cookie: cookie } : {}),
            };
            let dlRes = await relayLive.fetchImpl(remoteTarget, { headers: upstreamHeaders, redirect: 'manual' });
            if (dlRes.status === 404 && parsedRemote.pathname.endsWith('/api/fs/download')) {
              await dlRes.body?.cancel?.();
              const pathParam = parsedRemote.searchParams.get('path') || '';
              const fallbackUrl = `${parsedRemote.origin}/api/files/download?path=${encodeURIComponent(pathParam)}`;
              dlRes = await relayLive.fetchImpl(fallbackUrl, { headers: upstreamHeaders, redirect: 'manual' });
            }
            if (dlRes.status >= 300 && dlRes.status < 400) {
              await dlRes.body?.cancel?.();
              errors.push(`${rawName}: 重定向被安全拦截 (HTTP ${dlRes.status})`);
              continue;
            }
            if (!dlRes.ok) {
              await dlRes.body?.cancel?.();
              errors.push(`${rawName}: HTTP ${dlRes.status}`);
              continue;
            }
            const arrayBuffer = await dlRes.arrayBuffer();
            entries.push({ name: rawName, data: Buffer.from(arrayBuffer) });
            continue;
          }

          if (content.startsWith('data:')) {
            const commaIdx = content.indexOf(',');
            const b64 = commaIdx >= 0 ? content.slice(commaIdx + 1) : content;
            entries.push({ name: rawName, data: Buffer.from(b64, 'base64') });
          } else if (item?.isBase64) {
            entries.push({ name: rawName, data: Buffer.from(content, 'base64') });
          } else {
            entries.push({ name: rawName, data: Buffer.from(content, 'utf8') });
          }
        } catch (err) {
          errors.push(`${rawName}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (entries.length === 0) {
        return sendJson(
          { error: errors[0] || '批量下载失败', savedCount: 0, failedCount: items.length, errors },
          502,
        );
      }

      const zipBuf = buildStoreZip(entries);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(zipBuf.length),
        'Content-Disposition': 'attachment; filename="hermes-deliverables.zip"',
        'X-Batch-Saved-Count': String(entries.length),
        'X-Batch-Failed-Count': String(errors.length),
      });
      res.end(zipBuf);
      return;
    }

    // 3. 页面入口
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      });
      const t = Date.now();
      res.end(`<!DOCTYPE html>
<html lang="zh-CN" data-theme="obsidian-gold">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="flux-secret-token" content="${SECRET_CSRF_TOKEN}">
  <title>Hermes Flux — 桌面壳浏览器直跑模式</title>
  <link rel="icon" type="image/svg+xml" href="/icons/brand/hermes-flux-icon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="/icons/brand/favicon-32.png">
  <script src="/packages/desktop/dist/renderer/initialTheme.js?v=${t}"></script>
  <link rel="stylesheet" href="/packages/desktop/dist/renderer/styles.css?v=${t}">
  <link rel="stylesheet" href="/packages/desktop/dist/renderer/conversation.css?v=${t}">
  <link rel="stylesheet" href="/packages/desktop/dist/renderer/status-pod.css?v=${t}">
  <link rel="stylesheet" href="/packages/desktop/dist/renderer/mobile-shell.css?v=${t}">
  <link rel="stylesheet" href="/packages/desktop/dist/renderer/tailwind.css?v=${t}">
</head>
<body>
  <div id="flux-app-root"></div>
  <script src="/inject.js?v=${t}"></script>
  <script type="module" src="/packages/desktop/dist/renderer/index.js?v=${t}"></script>
</body>
</html>`);
      return;
    }

    // 4. 桌面桥注入
    if (url.pathname === '/inject.js') {
      if (!isExactLocalHost(req)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      const fetchSite = req.headers['sec-fetch-site'];
      if (fetchSite && String(fetchSite).trim().toLowerCase() !== 'same-origin') {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      });
      res.end(`(() => {
        const metaToken = document.querySelector('meta[name="flux-secret-token"]');
        const secretToken = metaToken ? (metaToken.getAttribute('content') || '') : '';
        if (metaToken && metaToken.parentNode) metaToken.parentNode.removeChild(metaToken);
        const secretHeaders = () => ({
          'Content-Type': 'application/json',
          'X-Flux-Secret-Token': secretToken,
        });
        const relayPost = async (pathname, payload) => {
          const r = await fetch(pathname, {
            method: 'POST',
            headers: secretHeaders(),
            body: JSON.stringify(payload || {}),
          });
          return await r.json();
        };
        window.hermesDesktop = {
          getSystemInfo: async () => ({ platform: 'windows', arch: 'x64' }),
          isMaximized: async () => false,
          onWindowStateChange: () => () => {},
          getDefaultGatewayConfig: async () => {
            const regRaw = localStorage.getItem('hermes_flux_gateways_v1');
            if (regRaw !== null) {
              try {
                const list = JSON.parse(regRaw);
                const first = Array.isArray(list) ? list.find((g) => g && g.enabled !== false && typeof g.url === 'string' && g.url.trim()) : null;
                return {
                  url: first ? first.url.trim() : '',
                  key: '',
                  profile: localStorage.getItem('hermes_flux_profile') || 'default',
                };
              // gate-degrade: 注册表解析失败时按未配置返回空串，避免复活默认网关
              } catch {
                return {
                  url: '',
                  key: '',
                  profile: localStorage.getItem('hermes_flux_profile') || 'default',
                };
              }
            }
            return {
              url: localStorage.getItem('hermes_flux_gateway_url') || ${JSON.stringify(GW_BASE)},
              key: '',
              profile: localStorage.getItem('hermes_flux_profile') || 'default',
            };
          },
          authenticateGateway: async (options) => {
            const r = await fetch('/__gw/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options || {}) });
            return await r.json();
          },
          httpProxy: async (options) => {
            const r = await fetch('/__gw/proxy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options || {}) });
            if (!r.ok) {
              const errData = await r.json().catch(() => null);
              throw new Error(errData && errData.error ? errData.error : 'HTTP ' + r.status);
            }
            return await r.json();
          },
          fetchRelayPluginLatestManifest: async () => {
            const r = await fetch('/__live/relay-plugin-latest', { method: 'GET', cache: 'no-store' });
            if (!r.ok) return null;
            const raw = await r.json();
            return {
              version: raw && typeof raw.version === 'string' ? raw.version : null,
              tag: raw && typeof raw.tag === 'string' ? raw.tag : null,
            };
          },
          proxyWebSocketUrl: (wsUrl) => {
            const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
            return proto + '//' + location.host + '/__gw/ws?target=' + encodeURIComponent(wsUrl);
          },
          appendLog: () => {},
          getLogDir: async () => null,
          listDirectory: async (dirPath) => {
            const r = await fetch('/__fs/list-directory', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ dirPath }),
            });
            if (!r.ok) return null;
            return await r.json();
          },
          createDirectory: async (parentDir, folderName) => {
            const r = await fetch('/__fs/create-directory', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ parentDir, folderName }),
            });
            if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
            return await r.json();
          },
          renameDirectory: async (dirPath, newName) => {
            const r = await fetch('/__fs/rename-directory', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ dirPath, newName }),
            });
            if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
            return await r.json();
          },
          readFile: async (filePath) => {
            const r = await fetch('/__fs/read-file', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ filePath }),
            });
            if (!r.ok) return null;
            const data = await r.json();
            return data && typeof data.content === 'string' ? data.content : null;
          },
          registerPreviewSession: async (options) => {
            const r = await fetch('/__preview/register', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(options || {}),
            });
            if (!r.ok) return null;
            const data = await r.json();
            return data && typeof data.entryUrl === 'string' ? data : null;
          },
          revokePreviewSession: async (token) => {
            if (!token) return;
            await fetch('/__preview/revoke', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token }),
            }).catch(() => {});
          },
          saveFile: async ({ fileName, content, isBase64, sourcePath, remoteUrl } = {}) => {
            const triggerHrefDownload = (href, name) => {
              const a = document.createElement('a');
              a.href = href;
              a.download = name || 'download';
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
            };
            if (sourcePath) {
              const probeUrl = '/__fs/download?path=' + encodeURIComponent(sourcePath);
              try {
                const headRes = await fetch(probeUrl, { method: 'HEAD' });
                if (headRes.ok) {
                  triggerHrefDownload(probeUrl, fileName);
                  return { success: true };
                }
              } catch {}
              if (!remoteUrl && !content) {
                return { success: false, error: '无法读取本地源文件' };
              }
            }
            if (remoteUrl) {
              try {
                const u = new URL(remoteUrl);
                if (u.pathname.startsWith('/api/')) {
                  const q = new URLSearchParams(u.search);
                  q.set('baseUrl', u.origin);
                  triggerHrefDownload('/__gw/download?' + q.toString(), fileName);
                  return { success: true };
                }
              } catch {}
              triggerHrefDownload(remoteUrl, fileName);
              return { success: true };
            }
            if (typeof content === 'string' && content.startsWith('data:')) {
              triggerHrefDownload(content, fileName);
              return { success: true };
            }
            if (typeof content === 'string' && isBase64) {
              triggerHrefDownload('data:application/octet-stream;base64,' + content, fileName);
              return { success: true };
            }
            const blob = new Blob([content || ''], { type: 'application/octet-stream' });
            const blobUrl = URL.createObjectURL(blob);
            triggerHrefDownload(blobUrl, fileName);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
            return { success: true };
          },
          saveFilesBatch: async ({ items, title } = {}) => {
            const list = Array.isArray(items) ? items : [];
            if (list.length === 0) {
              return { success: false, savedCount: 0, failedCount: 0, error: '没有可下载的文件' };
            }
            try {
              const r = await fetch('/__gw/download-batch', {
                method: 'POST',
                headers: secretHeaders(),
                body: JSON.stringify({ items: list, title }),
              });
              if (!r.ok) {
                const errData = await r.json().catch(() => null);
                return {
                  success: false,
                  savedCount: 0,
                  failedCount: list.length,
                  error: (errData && errData.error) || ('HTTP ' + r.status),
                };
              }
              const savedCount = Number(r.headers.get('X-Batch-Saved-Count') || list.length);
              const failedCount = Number(r.headers.get('X-Batch-Failed-Count') || 0);
              const blob = await r.blob();
              const blobUrl = URL.createObjectURL(blob);
              const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
              const a = document.createElement('a');
              a.href = blobUrl;
              a.download = 'hermes-deliverables-' + stamp + '.zip';
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
              return { success: savedCount > 0, savedCount, failedCount };
            } catch (err) {
              return {
                success: false,
                savedCount: 0,
                failedCount: list.length,
                error: err instanceof Error ? err.message : String(err),
              };
            }
          },
          clipboardWrite: async (t) => {
            try { await navigator.clipboard.writeText(t); return true; } catch { return false; }
          },
          clipboardRead: async () => {
            try { return await navigator.clipboard.readText(); } catch { return ''; }
          },
          setGatewaySecret: async (key, value) => {
            const r = await fetch('/__secret/set', {
              method: 'POST',
              headers: secretHeaders(),
              body: JSON.stringify({ key, value }),
            });
            if (!r.ok) return false;
            const data = await r.json().catch(() => null);
            return Boolean(data && data.ok);
          },
          getGatewaySecret: async (key) => {
            const r = await fetch('/__secret/get', {
              method: 'POST',
              headers: secretHeaders(),
              body: JSON.stringify({ key }),
            });
            if (!r.ok) return null;
            const data = await r.json().catch(() => null);
            return data && typeof data.value === 'string' ? data.value : null;
          },
          deleteGatewaySecret: async (key) => {
            const r = await fetch('/__secret/delete', {
              method: 'POST',
              headers: secretHeaders(),
              body: JSON.stringify({ key }),
            });
            if (!r.ok) return false;
            const data = await r.json().catch(() => null);
            return Boolean(data && data.ok);
          },
          hasGatewaySecret: async (key) => {
            const r = await fetch('/__secret/has', {
              method: 'POST',
              headers: secretHeaders(),
              body: JSON.stringify({ key }),
            });
            if (!r.ok) return false;
            const data = await r.json().catch(() => null);
            return Boolean(data && data.has);
          },
          listGatewaySecretKeys: async () => {
            const r = await fetch('/__secret/list', {
              method: 'POST',
              headers: secretHeaders(),
              body: JSON.stringify({}),
            });
            if (!r.ok) return [];
            const data = await r.json().catch(() => null);
            return Array.isArray(data && data.keys) ? data.keys : [];
          },
          clearGatewayCookie: async (originOrUrl) => {
            const r = await fetch('/__gw/clear-cookie', {
              method: 'POST',
              headers: secretHeaders(),
              body: JSON.stringify({ url: originOrUrl, origin: originOrUrl }),
            });
            if (!r.ok) return false;
            const data = await r.json().catch(() => null);
            return Boolean(data && data.ok);
          },
          relayGetAccountStatus: async () => {
            const r = await fetch('/__relay/status', {
              headers: { 'X-Flux-Secret-Token': secretToken },
            });
            return await r.json();
          },
          relayLogin: (input) => relayPost('/__relay/login', input),
          relayRequestOtp: (input) => relayPost('/__relay/otp-request', input),
          relayVerifyOtp: (input) => relayPost('/__relay/otp-verify', input),
          relayCreatePreAuthKey: (input) => relayPost('/__relay/pre-auth-key', input),
          relayRenameInstance: (input) => relayPost('/__relay/rename-instance', input),
          relayUpdateInstanceRoutes: (input) => relayPost('/__relay/update-instance-routes', input),
          relayUpsertDirectInstance: (input) => relayPost('/__relay/upsert-direct-instance', input),
          relayUnbindInstance: (input) => relayPost('/__relay/unbind-instance', input),
          relayRevokeDevice: (input) => relayPost('/__relay/revoke-device', input),
          relayDisconnectSession: (input) => relayPost('/__relay/disconnect-session', input),
          relayUpdateGatewayAccess: (input) => relayPost('/__relay/update-gateway-access', input),
          relayReauthorizeDevice: async () => relayPost('/__relay/reauthorize-device', {}),
          relayLogout: async () => relayPost('/__relay/logout', {}),
          relayRefreshInstances: async () => relayPost('/__relay/refresh', {}),
          relayConnectInstance: async (input) => relayPost('/__relay/connect', input),
          relayDisconnectInstance: async (instanceId) => {
            const data = await relayPost('/__relay/disconnect', { instanceId });
            return Boolean(data && data.ok);
          },
        };
        window.__hermesSuppressTelemetryPrompt = ${JSON.stringify(SUPPRESS_TELEMETRY_PROMPT)};
        ${LOOPBACK_TELEMETRY_ENDPOINT ? `window.__HERMES_TELEMETRY_ENDPOINT__ = ${JSON.stringify(LOOPBACK_TELEMETRY_ENDPOINT)};` : ''}
        try {
          const bootParams = new URLSearchParams(location.search);
          if (bootParams.get('reset') === '1') {
            localStorage.clear();
            sessionStorage.clear();
            bootParams.delete('reset');
            const nextSearch = bootParams.toString();
            const nextUrl = location.pathname + (nextSearch ? '?' + nextSearch : '') + location.hash;
            history.replaceState(null, '', nextUrl);
          }
          // 网关地址与用户名只能由用户在连接面板填写，首次启动不注入任何默认值
          if (!localStorage.getItem('hermes_flux_profile')) {
            localStorage.setItem('hermes_flux_profile', 'default');
          }
          // 默认进入随窗口大小弹性自适应模式
          const oldW = localStorage.getItem('hermes_flux_rail_w_left');
          if (oldW === '264' || oldW === '296') {
            localStorage.removeItem('hermes_flux_rail_w_left');
          }
        } catch (e) {}
      })();`);
      return;
    }

    // 5. 静态资源伺服（禁止访问 .env* 机密及根目录外路径，含 symlink realpath 越界防护，一律 404）
    const reqPath = url.pathname.replace(/^\/+/, '');
    if (isEnvSecretPath(reqPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    // 【规则】浏览器直跑模式的入口页面在 `/`，但真实桌面产物在 `packages/desktop/dist/renderer/`。
    // 组件里 `<img src="icons/lobe/...">` 与 favicon `icons/brand/...` 按文档基准解析时会请求 `/icons/...`，
    // 必须映射到渲染产物目录，否则彩色厂商图标与品牌 favicon 在浏览器直跑下 404 破图。
    let fullPath = reqPath ? resolveInsideRoot(reqPath) : null;
    const iconSubdir = reqPath.startsWith('icons/lobe/')
      ? 'lobe'
      : reqPath.startsWith('icons/brand/')
        ? 'brand'
        : null;
    if ((!fullPath || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) && iconSubdir) {
      const iconsBaseLex = path.resolve(ROOT_REAL, 'packages', 'desktop', 'dist', 'renderer', 'icons', iconSubdir);
      const iconsBase = fs.existsSync(iconsBaseLex) ? fs.realpathSync(iconsBaseLex) : iconsBaseLex;
      const fallback = resolveInsideRoot(path.join('packages', 'desktop', 'dist', 'renderer', reqPath));
      if (fallback && isWithinDir(iconsBase, fallback)) {
        fullPath = fallback;
      }
    }
    if (!fullPath || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const mimeMap = {
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.json': 'application/json; charset=utf-8',
      '.woff2': 'font/woff2',
      // 【规则】厂商图标是 SVG，必须给出正确 MIME：Chromium 对 `application/octet-stream`
      // 的 <img>/mask 一律拒绝解码，表现为「图标全丢但不报错」，极难定位。
      '.svg': 'image/svg+xml',
    };
    res.writeHead(200, {
      'Content-Type': mimeMap[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
    });
    fs.createReadStream(fullPath).pipe(res);
  });

  attachGatewayWsProxy(
    server,
    (upstreamOrigin) => getOriginCookie(upstreamOrigin),
    undefined,
    (req, sock, rawTarget) => relayLive.handleWsUpgrade(req, sock, rawTarget),
  );

  /**
   * 启动自检（Preflight）：端口占用与产物新鲜度。
   *
   * 【设计意图 (Why)】本仓多 worktree 并行，每个 worktree 各有一份 dist。端口先到先得，
   *   任何残留进程都会让浏览器显示【别的分支的界面】，且完全正常（HTTP 200、无报错），
   *   历史上已据此误判「提示词导航器优化没生效」。因此启动前必须验证「被服务字节的归属」。
   *
   * 【约束与规则 (Rules)】
   *   1. 端口被占用一律不启动，避免双实例静默抢端口；
   *   2. 判定依据只能是产物字节指纹，禁止用进程名 / HTTP 200 / 监听状态；
   *   3. 占用者产物与本仓一致时给出「可复用」结论并退出码 2，产物不同则退出码 1；
   *   4. 产物落后于源码只告警不阻断（增量构建可合法保留旧时间戳）。
   */
  const preflight = await runPreflight({ localFingerprint });
  if (!preflight.ok) {
    process.exitCode = preflight.exitCode;
    return;
  }

  server.listen(PORT, '127.0.0.1', () => {
    const liveUrl = `http://127.0.0.1:${PORT}/`;
    console.log(`\n======================================================`);
    console.log(`🚀 Hermes Flux Desktop 桌面壳浏览器直跑服务已就绪！`);
    console.log(`👉 地址: ${liveUrl}`);
    console.log(`📦 仓库: ${ROOT}`);
    if (branch) console.log(`🌿 分支: ${branch}`);
    console.log(`🔑 产物指纹: ${localFingerprint.combined.slice(0, 12)}…`);
    console.log(`⚡ 无需打包 exe，浏览器刷新即可预览最新代码改动！`);
    console.log(`======================================================\n`);

    // 自动打开浏览器；CI / 自动化探针通过 FLUX_NO_OPEN_BROWSER 关闭，避免拉起真实窗口
    if (!process.env.FLUX_NO_OPEN_BROWSER) {
      if (process.platform === 'win32') {
        spawn('cmd.exe', ['/c', 'start', liveUrl], { stdio: 'ignore', detached: true }).unref();
      } else if (process.platform === 'darwin') {
        spawn('open', [liveUrl], { stdio: 'ignore', detached: true }).unref();
      }
    }
  });
}

start().catch(console.error);

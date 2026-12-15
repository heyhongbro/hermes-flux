/**
 * 跨平台 Blink CDP 浏览器统一探测与启动器。
 *
 * 【优先级】
 *   1. process.env.FLUX_CDP_BROWSER_BIN
 *   2. Playwright Chromium（动态 import '@playwright/test' 的 chromium.executablePath()）
 *   3. Linux 常见路径 (/usr/bin/chromium, /usr/bin/chromium-browser, /usr/bin/google-chrome, /usr/bin/microsoft-edge)
 *   4. macOS 常见路径 (/Applications/Google Chrome.app/..., /Applications/Microsoft Edge.app/...)
 *   5. Windows Edge / Chrome 常见路径
 *
 * 【CI 红线】
 *   当 process.env.CI === 'true' 且找不到可用浏览器或缺失构建产物时，必须直接抛错阻断，
 *   禁止通过 t.skip() 制造假绿；仅允许在非 CI 本地缺环境时显式跳过并打印原因。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const LINUX_CANDIDATES = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/microsoft-edge',
];

const MACOS_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

function getWindowsCandidates() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    candidates.push(
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  }
  return candidates;
}

export function isCiEnvironment() {
  return process.env.CI === 'true';
}

export async function resolveCdpBrowserExecutable() {
  const envBin = process.env.FLUX_CDP_BROWSER_BIN?.trim();
  if (envBin) {
    if (fs.existsSync(envBin)) {
      return { executablePath: envBin, source: 'FLUX_CDP_BROWSER_BIN' };
    }
    throw new Error(`FLUX_CDP_BROWSER_BIN 指定的浏览器路径不存在: ${envBin}`);
  }

  try {
    const playwright = await import('@playwright/test');
    const pwPath = playwright?.chromium?.executablePath?.();
    if (pwPath && fs.existsSync(pwPath)) {
      return { executablePath: pwPath, source: 'playwright-chromium' };
    }
  // gate-degrade: Playwright 未安装或尚未下载 Chromium 时继续回退到系统浏览器路径
  } catch {}

  let osCandidates = [];
  if (process.platform === 'linux') {
    osCandidates = LINUX_CANDIDATES;
  } else if (process.platform === 'darwin') {
    osCandidates = MACOS_CANDIDATES;
  } else if (process.platform === 'win32') {
    osCandidates = getWindowsCandidates();
  }

  for (const candidate of osCandidates) {
    if (fs.existsSync(candidate)) {
      return { executablePath: candidate, source: `system-${process.platform}` };
    }
  }

  return null;
}

export async function ensureCdpTestPrerequisites(t, options = {}) {
  const { rootDir = process.cwd(), requiredArtifacts = [] } = options;
  const resolved = await resolveCdpBrowserExecutable();

  if (!resolved) {
    const reason = '未找到可用的 Chromium/Edge/Chrome 可执行文件（已检查 FLUX_CDP_BROWSER_BIN、Playwright Chromium 与系统常见路径）';
    if (isCiEnvironment()) {
      throw new Error(`[cdp-browser-launcher] CI=true 红线阻断: ${reason}`);
    }
    console.warn(`[cdp-browser-launcher] 非 CI 本地环境跳过: ${reason}`);
    t.skip(reason);
    return null;
  }

  const missing = requiredArtifacts.filter((rel) => !fs.existsSync(path.resolve(rootDir, rel)));
  if (missing.length > 0) {
    const reason = `构建产物缺失 (${missing.join(', ')})，请先执行 npm run build && npm run build:mobile:assets`;
    if (isCiEnvironment()) {
      throw new Error(`[cdp-browser-launcher] CI=true 红线阻断: ${reason}`);
    }
    console.warn(`[cdp-browser-launcher] 非 CI 本地环境跳过: ${reason}`);
    t.skip(reason);
    return null;
  }

  return resolved;
}

export function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(port);
      });
    });
  });
}

export function buildCdpLaunchArgs({
  cdpPort,
  userDataDir,
  url,
  windowSize,
  extraArgs = [],
}) {
  const args = [
    `--remote-debugging-port=${cdpPort}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-sandbox',
    `--user-data-dir=${userDataDir}`,
  ];

  if (process.platform === 'linux') {
    for (const flag of ['--disable-setuid-sandbox', '--disable-dev-shm-usage']) {
      if (!extraArgs.includes(flag)) args.push(flag);
    }
  }

  if (windowSize) {
    args.push(`--window-size=${windowSize}`);
  }

  args.push(...extraArgs);

  if (url) {
    args.push(url);
  }

  return args;
}

export async function closeCdpBrowser({ ws = null, proc = null, userDataDir = '' } = {}) {
  try {
    if (ws && ws.readyState === WebSocket.OPEN) {
      await new Promise((resolve) => {
        const id = 999999;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          try { ws.removeEventListener('message', onMessage); } catch {}
          resolve();
        };
        const onMessage = (evt) => {
          try {
            const data = JSON.parse(String(evt.data));
            if (data.id === id) finish();
          } catch {}
        };
        ws.addEventListener('message', onMessage);
        ws.send(JSON.stringify({ id, method: 'Browser.close' }));
        setTimeout(finish, 450);
      });
      ws.close();
    }
  // gate-degrade: 收尾阶段关闭 CDP WebSocket 失败不应覆盖测试主体结果
  } catch {}

  if (proc && proc.exitCode === null && !proc.killed) {
    try {
      proc.kill('SIGTERM');
    // gate-degrade: 进程可能已自行退出
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
    if (proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGKILL');
      // gate-degrade: 强制结束残留浏览器子进程
      } catch {}
    }
  }

  if (userDataDir) {
    for (let i = 0; i < 3; i += 1) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
}

export async function launchCdpBrowser(options = {}) {
  const {
    executablePath: explicitPath,
    url,
    windowSize,
    extraArgs = [],
    userDataDirPrefix = 'flux-cdp',
    cdpPort: explicitPort,
    stdio = 'ignore',
  } = options;

  let executablePath = explicitPath;
  if (!executablePath) {
    const resolved = await resolveCdpBrowserExecutable();
    if (!resolved) {
      throw new Error('未找到可用的 Chromium/Edge/Chrome 可执行文件');
    }
    executablePath = resolved.executablePath;
  }

  const cdpPort = explicitPort || (await allocateFreePort());
  const userDataDir = path.resolve(
    os.tmpdir(),
    `${userDataDirPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  );

  const args = buildCdpLaunchArgs({
    cdpPort,
    userDataDir,
    url,
    windowSize,
    extraArgs,
  });

  const proc = spawn(executablePath, args, { stdio });

  return {
    executablePath,
    cdpPort,
    userDataDir,
    proc,
    close: (ws = null) => closeCdpBrowser({ ws, proc, userDataDir }),
  };
}

export async function waitForCdpTarget({
  cdpPort,
  predicate = null,
  timeoutMs = 15000,
  intervalMs = 200,
}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const match = targets.find(
          (target) =>
            target.type === 'page' &&
            Boolean(target.webSocketDebuggerUrl) &&
            (!predicate || predicate(target)),
        );
        if (match) return match;
      }
    // gate-degrade: 浏览器冷启动期调试端口尚未监听，轮询重试为预期行为
    } catch {}
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`等待 CDP page target 超时 (${timeoutMs}ms, port=${cdpPort})`);
}

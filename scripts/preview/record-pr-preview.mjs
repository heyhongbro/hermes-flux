#!/usr/bin/env node
/**
 * PR UI 预览自动录制器 (Screenshots + Video + Secret Scan)
 *
 * 【设计意图 (Why)】
 *   对 UI / 样式 / 布局 / i18n / Relay / 移动端改动 PR，自动拉起隔离的
 *   `seeded-preview-harness` + `start-browser-live.mjs`，用 Playwright Chromium
 *   与光标叠加层录制桌面端 (1280x800) 与移动端 (390x844) 双语预览截图与视频，
 *   并在产物落盘前执行严格 Secret/PII 扫描。
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CURSOR_OVERLAY_SCRIPT } from './cursor-overlay.mjs';
import { startSeededPreviewHarness } from './seeded-preview-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

const SCENE_CATALOG = {
  onboarding: {
    id: 'onboarding',
    title: 'Onboarding Flow (Desktop)',
    flow: 'onboarding',
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    locales: ['zh-CN', 'en-US'],
  },
  chat: {
    id: 'chat',
    title: 'Chat Workspace, Markdown & Deliverables (Desktop)',
    flow: 'chat',
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    locales: ['zh-CN', 'en-US'],
  },
  inspector: {
    id: 'inspector',
    title: 'Right Inspector: Automation, Artifacts & Status (Desktop)',
    flow: 'inspector',
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    locales: ['zh-CN', 'en-US'],
  },
  settings: {
    id: 'settings',
    title: 'Settings & Gateway Configuration (Desktop)',
    flow: 'settings',
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    locales: ['zh-CN', 'en-US'],
  },
  relay: {
    id: 'relay',
    title: 'Cloud Relay & Multi-Gateway Status (Desktop)',
    flow: 'relay',
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    locales: ['zh-CN', 'en-US'],
  },
  i18n: {
    id: 'i18n',
    title: 'Localization & Bilingual UI (zh-CN / en-US)',
    flow: 'chat',
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    locales: ['zh-CN', 'en-US'],
  },
  mobile: {
    id: 'mobile',
    title: 'Mobile Workspace & Settings (390x844)',
    flow: 'mobile',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    locales: ['zh-CN', 'en-US'],
  },
  'mobile-automation': {
    id: 'mobile-automation',
    title: 'Mobile Automation & Sheets (390x844)',
    flow: 'mobile-automation',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    locales: ['zh-CN', 'en-US'],
  },
};

const SCENE_ORDER = ['onboarding', 'chat', 'inspector', 'settings', 'relay', 'i18n', 'mobile', 'mobile-automation'];

const SCENE_PATH_RULES = [
  { id: 'onboarding', re: /(?:^|\/)onboard/i },
  { id: 'inspector', re: /(?:^|\/)(?:automation|inspector|artifacts|status|right-?inspector)/i },
  { id: 'settings', re: /(?:^|\/)(?:settings|theme|skin|appearance|tokens)/i },
  { id: 'mobile', re: /(?:^|\/)(?:mobile|packages\/mobile)/i },
  { id: 'mobile-automation', re: /(?:^|\/)mobile\/.*(?:automation|sheet|inspector)|(?:^|\/)mobileautomation/i },
  { id: 'relay', re: /(?:^|\/)(?:relay|noise|yamux|tunnel)/i },
  { id: 'i18n', re: /(?:^|\/)(?:i18n|locale|messages\/)/i },
  { id: 'chat', re: /(?:^|\/)(?:conversation|markdown|inputdock|deliverable|leftrail|rail|inspection|statuspod|statusbar)/i },
];

const SECRET_PATTERNS = [
  { label: 'openai-or-api-sk-key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { label: 'github-pat', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g },
  { label: 'github-fine-grained-pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { label: 'brevo-api-key', re: /\bxkeysib-[A-Za-z0-9-]{20,}\b/g },
  { label: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { label: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { label: 'npm-token', re: /\bnpm_[A-Za-z0-9]{20,}\b/g },
  { label: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  { label: 'private-key-pem', re: /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----/g },
];

/**
 * 根据 PR 变更文件列表确定性选择预览场景（去重并保持固定顺序）。
 *
 * @param {readonly string[]} changedFiles
 * @returns {Array<{
 *   id: string,
 *   title: string,
 *   flow: string,
 *   viewport: { width: number, height: number },
 *   isMobile: boolean,
 *   locales: string[]
 * }>}
 */
export function selectPreviewScenes(changedFiles = []) {
  const matched = new Set();
  if (Array.isArray(changedFiles)) {
    for (const raw of changedFiles) {
      const normalized = String(raw || '').replace(/\\/g, '/').trim();
      if (!normalized) continue;
      for (const rule of SCENE_PATH_RULES) {
        if (rule.re.test(normalized)) {
          matched.add(rule.id);
        }
      }
    }
  }

  if (matched.size === 0) {
    matched.add('chat');
  }

  return SCENE_ORDER.filter((id) => matched.has(id)).map((id) => ({
    ...SCENE_CATALOG[id],
    viewport: { ...SCENE_CATALOG[id].viewport },
    locales: [...SCENE_CATALOG[id].locales],
  }));
}

function redactMatch(raw) {
  const s = String(raw || '');
  if (s.length <= 12) return `${s.slice(0, 4)}***`;
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

/**
 * 扫描捕获的 DOM 文本、控制台输出与 URL 中是否意外泄露凭据或私钥。
 *
 * @param {string} text
 * @returns {{ ok: boolean, findings: Array<{ pattern: string, matchPreview: string }> }}
 */
export function scanTextForSecrets(text) {
  const input = String(text || '');
  const findings = [];
  if (!input) {
    return { ok: true, findings };
  }
  for (const { label, re } of SECRET_PATTERNS) {
    const matcher = new RegExp(re.source, re.flags);
    let m;
    while ((m = matcher.exec(input)) !== null) {
      findings.push({
        pattern: label,
        matchPreview: redactMatch(m[0]),
      });
      if (m.index === matcher.lastIndex) matcher.lastIndex += 1;
    }
  }
  return { ok: findings.length === 0, findings };
}

function parseCliArgs(argv) {
  const opts = {
    outDir: '.preview-out',
    baseRef: '',
    maxBytes: DEFAULT_MAX_BYTES,
    scenes: [],
    noVideo: false,
  };
  for (const arg of argv) {
    if (arg.startsWith('--out=')) {
      opts.outDir = arg.slice('--out='.length).trim() || opts.outDir;
    } else if (arg.startsWith('--base=')) {
      opts.baseRef = arg.slice('--base='.length).trim();
    } else if (arg.startsWith('--max-bytes=')) {
      const n = Number(arg.slice('--max-bytes='.length));
      if (Number.isFinite(n) && n > 0) opts.maxBytes = Math.floor(n);
    } else if (arg.startsWith('--scenes=')) {
      const raw = arg.slice('--scenes='.length).trim();
      if (raw) {
        for (const id of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
          if (!SCENE_CATALOG[id]) {
            throw new Error(`Unknown preview scene "${id}". Available: ${Object.keys(SCENE_CATALOG).join(', ')}`);
          }
          if (!opts.scenes.includes(id)) opts.scenes.push(id);
        }
      }
    } else if (arg === '--no-video') {
      opts.noVideo = true;
    }
  }
  return opts;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
    srv.on('error', reject);
  });
}

function resolveChangedFiles(baseRefInput) {
  const rawBase = (baseRefInput || process.env.GITHUB_BASE_REF || '').trim();
  const candidates = rawBase
    ? [rawBase.startsWith('origin/') ? `${rawBase}...HEAD` : `origin/${rawBase}...HEAD`, `${rawBase}...HEAD`]
    : ['HEAD~1..HEAD'];

  for (const range of candidates) {
    try {
      const out = execFileSync('git', ['diff', '--name-only', range], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const files = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (files.length > 0) return files;
    // gate-degrade: 若指定 git diff 基准不存在，继续尝试备选基准或回退默认场景
    } catch {
      // try next candidate
    }
  }
  return [];
}

function resolveHeadSha() {
  const envSha = (process.env.PR_HEAD_SHA || process.env.GITHUB_SHA || '').trim();
  if (envSha) return envSha;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  // gate-degrade: 无 git 上下文时使用确定性占位 SHA 标识本地预览输出
  } catch {
    return 'local-preview';
  }
}

function hasFfmpegOnPath() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  // gate-degrade: PATH 上未安装 ffmpeg 时降级跳过视频转码并保留静态截图
  } catch {
    return false;
  }
}

async function startBrowserLiveServer(controlPlaneUrl) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'start-browser-live.mjs')], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(port),
      FLUX_NO_OPEN_BROWSER: '1',
      FLUX_GATEWAY_URL: '',
      FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT: '1',
      ...(controlPlaneUrl ? { FLUX_RELAY_CONTROL_PLANE_URL: controlPlaneUrl } : {}),
    },
  });

  let stderrBuf = '';
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`start-browser-live exited early (${child.exitCode}): ${stderrBuf}`);
    }
    try {
      const res = await fetch(baseUrl);
      if (res.ok) {
        ready = true;
        break;
      }
    // gate-degrade: 轮询等待本地预览服务端口就绪期间忽略连接拒绝错误
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  if (!ready) {
    try {
      child.kill('SIGKILL');
    // gate-degrade: 超时强制终止子进程失败时继续抛超时错误
    } catch {
      // already exited
    }
    throw new Error(`Timed out waiting for start-browser-live on ${baseUrl}: ${stderrBuf}`);
  }

  return {
    baseUrl,
    port,
    close: async () => {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          // gate-degrade: SIGKILL 兜底时子进程可能已退出
          } catch {
            // already exited
          }
          resolve(undefined);
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve(undefined);
        });
      });
    },
  };
}

async function smoothClick(page, locator) {
  await locator.waitFor({ state: 'visible', timeout: 15_000 });
  const box = await locator.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
  }
  await locator.click();
}

async function smoothFill(page, locator, value) {
  await smoothClick(page, locator);
  await locator.fill(value);
}

async function connectDirectInUi(page, liveUrl, harness, { mobile = false } = {}) {
  const qs = mobile ? '?shell=mobile&reset=1' : '?reset=1';
  await page.goto(`${liveUrl}/${qs}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'visible', timeout: 15_000 });
  if (mobile) {
    await smoothClick(page, page.getByTestId('onboard-mobile-tab-direct'));
    await page.getByTestId('onboard-mobile-direct-screen').waitFor({ state: 'visible', timeout: 10_000 });
  } else {
    await smoothClick(page, page.getByTestId('onboard-direct'));
    await page.getByTestId('onboard-direct-screen').waitFor({ state: 'visible', timeout: 10_000 });
  }
  await smoothFill(page, page.getByTestId('onboard-direct-host'), harness.gatewayUrl);
  await smoothFill(page, page.getByTestId('onboard-direct-user'), harness.username);
  await smoothFill(page, page.getByTestId('onboard-direct-pass'), harness.password);
  await smoothClick(page, page.getByTestId('onboard-connect-btn'));
  await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'detached', timeout: 15_000 });
}

async function openSeededRichSession(page) {
  const firstItem = page.locator('.session-item').first();
  await firstItem.waitFor({ state: 'visible', timeout: 15_000 });
  await smoothClick(page, firstItem);
  await page.locator('#conversation-stream').waitFor({ state: 'visible', timeout: 15_000 });
}

async function applyUiLocale(page, langCode) {
  const shortLang = langCode.startsWith('en') ? 'en' : 'zh';
  await page.evaluate((val) => {
    localStorage.setItem('hermes_flux_lang', val);
  }, shortLang);
  await page.reload({ waitUntil: 'domcontentloaded' });
}

async function waitForStableLayout(page, testId, minWidth = 240) {
  await page.waitForFunction(
    ({ id, minW }) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (!(el instanceof HTMLElement)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < minW || r.height <= 0) return false;
      const pod = document.getElementById('flux-inspector-pod');
      if (pod && pod.classList.contains('inspector-collapsed')) return false;
      if (typeof pod?.getAnimations === 'function') {
        const running = pod.getAnimations().some((anim) => anim.playState === 'running');
        if (running) return false;
      }
      return true;
    },
    { id: testId, minW: minWidth },
    { timeout: 15_000, polling: 60 },
  );
}

async function navigateSceneState(page, scene, liveUrl, harness, options = {}) {
  const { initialConnect = true } = options;
  if (scene.flow === 'onboarding') {
    if (initialConnect) {
      await page.goto(`${liveUrl}/?reset=1`, { waitUntil: 'domcontentloaded' });
    }
    await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('onboard-cloud-entry-btn'));
    await page.getByTestId('onboard-cloud-auth').waitFor({ state: 'visible', timeout: 10_000 });
    return;
  }

  if (scene.flow === 'mobile') {
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness, { mobile: true });
    }
    await page.getByTestId('mobile-settings-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await page
      .waitForFunction(() => document.querySelectorAll('.conn-pill').length === 0, null, { timeout: 5_000 })
      .catch((err) => {
        // gate-degrade: 若胶囊已提前退场或不存在则忽略等待超时
        if (err && !/Timeout/i.test(String(err.message || err))) {
          console.warn('[preview] conn-pill detach warning:', err?.message || String(err));
        }
      });
    await waitForStableLayout(page, 'mobile-settings-trigger', 36);
    await assertSceneGeometry(page, scene, options.locale || 'zh-CN');
    if (options.outDir && options.locale) {
      const homeShot = `mobile-home-${options.locale}.png`;
      await page.screenshot({ path: path.join(options.outDir, homeShot), fullPage: false });
      options.extraFiles?.push(homeShot);
    }

    const nonGroupEntity = page
      .locator('.m-entity-row[data-kind="session"], .m-entity-row[data-kind="bot"]')
      .first();
    const targetEntity = (await nonGroupEntity.count()) > 0 ? nonGroupEntity : page.locator('.m-entity-row').first();
    await smoothClick(page, targetEntity);
    await smoothClick(page, page.getByTestId('mobile-stage-open-inspector'));
    await page.getByTestId('mobile-inspector-pane').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(
      () => {
        const firstTab = document.querySelector('[data-testid="mobile-inspector-pane"] [role="tab"]');
        if (!firstTab) return false;
        const label = (firstTab.textContent || '').trim();
        const isSelected = firstTab.getAttribute('aria-selected') === 'true';
        const pane = document.querySelector('[data-testid="mobile-subagents-pane"]');
        if (!isSelected || !/(?:子代理|Agents)/i.test(label) || !pane) return false;
        const r = pane.getBoundingClientRect();
        return r.width > 100 && r.left >= -1 && r.right <= window.innerWidth + 1;
      },
      null,
      { timeout: 15_000 },
    );
    await waitForStableLayout(page, 'mobile-inspector-pane', 36);
    await assertSceneGeometry(page, scene, options.locale || 'zh-CN');
    if (options.outDir && options.locale) {
      const subagentsShot = `mobile-subagents-${options.locale}.png`;
      await page.screenshot({ path: path.join(options.outDir, subagentsShot), fullPage: false });
      options.extraFiles?.push(subagentsShot);
    }

    await page.goto(`${liveUrl}/?shell=mobile`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('mobile-settings-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-settings-trigger'));
    await smoothClick(page, page.getByTestId('mobile-settings-row-gateway'));
    await page.getByTestId('mobile-settings-gateway').waitFor({ state: 'visible', timeout: 10_000 });
    return;
  }

  if (scene.flow === 'mobile-automation') {
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness, { mobile: true });
    }
    await page.getByTestId('mobile-hub-menu-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-hub-menu-trigger'));
    await smoothClick(page, page.getByTestId('mobile-hub-menu-automation'));
    await page.getByTestId('mobile-automation-screen').waitFor({ state: 'visible', timeout: 15_000 });
    await page.locator('[data-testid^="cron-job-card-"]').first().waitFor({ state: 'visible', timeout: 15_000 });
    // 等待连接同步完成胶囊淡出，避免截图抓拍到瞬态浮层遮挡页签
    await page
      .waitForFunction(() => document.querySelectorAll('.conn-pill').length === 0, null, { timeout: 5_000 })
      .catch((err) => {
        // gate-degrade: 若胶囊已提前退场或不存在则忽略等待超时
        if (err && !/Timeout/i.test(String(err.message || err))) {
          console.warn('[preview] conn-pill detach warning:', err?.message || String(err));
        }
      });
    return;
  }

  if (scene.flow === 'inspector') {
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness);
    }
    if (!initialConnect && (await page.locator('.session-item').count()) > 1) {
      await smoothClick(page, page.locator('.session-item').nth(1));
    }
    await openSeededRichSession(page);
    await page.getByTestId('turn-deliverables').waitFor({ state: 'visible', timeout: 8_000 }).catch((err) => {
      // gate-degrade: 兜底等待交付物渲染，不阻塞后续多态验收
      console.warn('[preview] turn-deliverables wait warning:', err?.message || String(err));
    });
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--rail-w-right', '380px');
    });
    const artifactsTab = page.locator('#flux-inspector-rail button[data-tab="artifacts"]');
    await smoothClick(page, artifactsTab);
    await page.getByTestId('desktop-artifacts-pane').waitFor({ state: 'visible', timeout: 15_000 });
    await waitForStableLayout(page, 'desktop-artifacts-pane', 260);
    await assertSceneGeometry(page, scene, options.locale || 'zh-CN');
    if (options.outDir && options.locale) {
      const artShot = `inspector-artifacts-${options.locale}.png`;
      await page.screenshot({ path: path.join(options.outDir, artShot), fullPage: false });
      options.extraFiles?.push(artShot);
    }

    const statusBtn = page.locator('#toggle-inspector-btn');
    await smoothClick(page, statusBtn);
    await page.getByTestId('session-status-panel').waitFor({ state: 'visible', timeout: 15_000 });
    await waitForStableLayout(page, 'session-status-panel', 240);
    await assertSceneGeometry(page, scene, options.locale || 'zh-CN');
    if (options.outDir && options.locale) {
      const statusShot = `inspector-status-${options.locale}.png`;
      await page.screenshot({ path: path.join(options.outDir, statusShot), fullPage: false });
      options.extraFiles?.push(statusShot);
    }

    await smoothClick(page, page.getByTestId('desktop-automation-rail-btn'));
    await page.getByTestId('automation-dashboard').waitFor({ state: 'visible', timeout: 15_000 });
    await page.locator('[data-testid^="cron-job-card-"]').first().waitFor({ state: 'visible', timeout: 15_000 });
    await waitForStableLayout(page, 'automation-dashboard', 340);
    await assertSceneGeometry(page, scene, options.locale || 'zh-CN');
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--rail-w-right', '450px');
    });
    await waitForStableLayout(page, 'automation-dashboard', 420);
    return;
  }

  if (scene.flow === 'relay') {
    if (initialConnect) {
      await page.goto(`${liveUrl}/?reset=1`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'visible', timeout: 15_000 });
      await smoothClick(page, page.getByTestId('onboard-cloud-entry-btn'));
      await smoothClick(page, page.getByTestId('onboard-toggle-auth-mode'));
      await smoothFill(page, page.getByTestId('onboard-cloud-email-input'), harness.cloudEmail);
      await smoothFill(page, page.getByTestId('onboard-cloud-password-input'), harness.cloudPassword);
      await smoothClick(page, page.getByTestId('onboard-cloud-login-btn'));
      await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'detached', timeout: 15_000 });
    }
    await smoothClick(page, page.locator('#rail-open-settings-btn'));
    const dialog = page.getByTestId('settings-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothClick(page, dialog.locator('[data-settings-section="gateway"]'));
    await page.getByTestId('gateway-settings-panel').waitFor({ state: 'visible', timeout: 10_000 });

    const relayGwId = `relay_${harness.onlineRelayInstanceId || 'inst_preview_online'}`;
    const activeRouteBadge = page.getByTestId(`gateway-active-route-${relayGwId}`);
    const reauthBtn = page.getByTestId(`gateway-reauth-btn-${relayGwId}`);
    if (initialConnect) {
      await activeRouteBadge.or(reauthBtn).first().waitFor({ state: 'visible', timeout: 15_000 });
      if (await reauthBtn.isVisible()) {
        await smoothClick(page, reauthBtn);
        await smoothFill(page, page.getByTestId(`gateway-reauth-username-${relayGwId}`), harness.username);
        await smoothFill(page, page.getByTestId(`gateway-reauth-password-${relayGwId}`), harness.password);
        await smoothClick(page, page.getByTestId(`gateway-reauth-submit-${relayGwId}`));
        await page.getByTestId('gateway-reauth-dialog').waitFor({ state: 'detached', timeout: 15_000 });
      }
    }
    await page.getByTestId('gateway-cloud-signedin-card').waitFor({ state: 'visible', timeout: 15_000 });
    await activeRouteBadge.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      (id) => {
        const badge = document.querySelector(`[data-testid="gateway-active-route-${id}"]`);
        const row = document.querySelector(`[data-testid="gateway-item-${id}"]`);
        const badgeText = badge?.textContent || '';
        const rowText = row?.textContent || '';
        return /(?:中继|Relay)/i.test(badgeText) && /(?:已连接|Connected)/i.test(rowText);
      },
      relayGwId,
      { timeout: 15_000 },
    );
    return;
  }

  if (scene.flow === 'settings') {
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness);
    }
    await smoothClick(page, page.locator('#rail-open-settings-btn'));
    const dialog = page.getByTestId('settings-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothClick(page, dialog.locator('[data-settings-section="gateway"]'));
    await page.getByTestId('gateway-settings-panel').waitFor({ state: 'visible', timeout: 10_000 });
    return;
  }

  // Default: chat / i18n workspace
  if (initialConnect) {
    await connectDirectInUi(page, liveUrl, harness);
  }
  await openSeededRichSession(page);
}

function transcodeWithFfmpeg({ webmPath, mp4Path, gifPath, maxBytes }) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      webmPath,
      '-t',
      '25',
      '-an',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-crf',
      '28',
      '-movflags',
      '+faststart',
      mp4Path,
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] },
  );

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      webmPath,
      '-t',
      '12',
      '-vf',
      'fps=8,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=96[p];[s1][p]paletteuse=dither=bayer',
      gifPath,
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] },
  );

  for (const filePath of [mp4Path, gifPath]) {
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > maxBytes) {
      console.warn(`[preview] artifact ${path.basename(filePath)} exceeds max-bytes (${maxBytes}); removing oversized file.`);
      fs.rmSync(filePath, { force: true });
    }
  }
}

async function assertSceneLocalization(page, scene, locale, harness) {
  const snap = await page.evaluate(() => ({
    bodyText: document.body?.innerText || '',
    dockPlaceholder: document.querySelector('#dock-prompt-input')?.getAttribute('placeholder') || '',
    settingsText: document.querySelector('[data-testid="settings-dialog"]')?.textContent || '',
    leftRailText: document.querySelector('[data-testid="react-left-rail"]')?.textContent || '',
  }));

  if (snap.bodyText.trim().length < 20) {
    throw new Error(`[preview] Blank/empty DOM detected in scene "${scene.id}" (${locale}).`);
  }

  const isZh = locale.startsWith('zh');
  if (scene.flow === 'onboarding') {
    const expectedHeading = isZh ? '登录或注册 Hermes Flux Cloud' : 'Sign in or Register for Hermes Flux Cloud';
    const expectedBadge = isZh ? '端到端加密' : 'End-to-End Encrypted';
    if (!snap.bodyText.includes(expectedHeading) || !snap.bodyText.includes(expectedBadge)) {
      throw new Error(`[preview] Localization DOM assertion failed for scene "${scene.id}" (${locale}): expected "${expectedHeading}" & "${expectedBadge}".`);
    }
    return;
  }

  if (scene.flow === 'chat') {
    const expectedPlaceholder = isZh ? '规划、构建或提问' : 'Plan, build, or ask';
    const expectedRail = isZh ? '普通会话' : 'Sessions';
    if (!snap.dockPlaceholder.includes(expectedPlaceholder) || !snap.leftRailText.includes(expectedRail)) {
      throw new Error(
        `[preview] Localization DOM assertion failed for scene "${scene.id}" (${locale}): placeholder="${snap.dockPlaceholder}", rail="${snap.leftRailText.slice(0, 120)}".`,
      );
    }
    return;
  }

  if (scene.flow === 'settings') {
    const expectedManage = isZh ? '管理' : 'Manage';
    const expectedSection = isZh ? '网关' : 'Gateway';
    if (!snap.settingsText.includes(expectedManage) || !snap.settingsText.includes(expectedSection)) {
      throw new Error(`[preview] Localization DOM assertion failed for scene "${scene.id}" (${locale}).`);
    }
    return;
  }

  if (scene.flow === 'relay') {
    const relayGwId = `relay_${harness.onlineRelayInstanceId || 'inst_preview_online'}`;
    const expectedConn = isZh ? '已连接' : 'Connected';
    const expectedSummary = isZh ? '已同步' : 'synced Gateways';
    const expectedManage = isZh ? '管理' : 'Manage';
    const badgeText = await page.getByTestId(`gateway-active-route-${relayGwId}`).textContent();
    if (
      !snap.settingsText.includes(expectedConn) ||
      !snap.settingsText.includes(expectedSummary) ||
      !snap.settingsText.includes(expectedManage) ||
      !/(?:中继|Relay)/i.test(String(badgeText || ''))
    ) {
      throw new Error(
        `[preview] Relay/localization DOM assertion failed for scene "${scene.id}" (${locale}): badge="${badgeText}", settings="${snap.settingsText.slice(0, 200)}".`,
      );
    }
    return;
  }

  if (scene.flow === 'mobile') {
    const expectedTitle = isZh ? '网关连接' : 'Gateway Connection';
    const expectedCloud = isZh ? '云端账号' : 'Cloud Account';
    if (!snap.bodyText.includes(expectedTitle) || !snap.bodyText.includes(expectedCloud)) {
      throw new Error(`[preview] Localization DOM assertion failed for scene "${scene.id}" (${locale}).`);
    }
    return;
  }

  if (scene.flow === 'mobile-automation') {
    const expectedTab = isZh ? '定时任务' : 'Scheduled Jobs';
    const expectedBlueprints = isZh ? '蓝图' : 'Blueprints';
    if (!snap.bodyText.includes(expectedTab) || !snap.bodyText.includes(expectedBlueprints)) {
      throw new Error(`[preview] Localization DOM assertion failed for scene "${scene.id}" (${locale}).`);
    }
    return;
  }

  if (scene.flow === 'inspector') {
    const expectedHeading = isZh ? '定时任务与蓝图' : 'Schedules & Blueprints';
    if (!snap.bodyText.includes(expectedHeading)) {
      throw new Error(`[preview] Localization DOM assertion failed for scene "${scene.id}" (${locale}).`);
    }
  }
}

/**
 * 评估桌面端右侧栏（双栏头 40px+36px、348px 窄栏不溢出）与移动端 44px 触控热区几何合规性。
 *
 * @param {{
 *   inspectorShells?: Array<{
 *     testId?: string,
 *     headerMode?: string,
 *     scrollWidth: number,
 *     clientWidth: number,
 *     right: number,
 *     headerHeight: number,
 *     utilityHeight: number | null,
 *     overflowingHeaderChildren?: Array<{ label: string, right: number }>,
 *   }>,
 *   mobileTouchTargets?: Array<{
 *     label: string,
 *     effectiveWidth: number,
 *     effectiveHeight: number,
 *   }>,
 * }} metrics
 * @param {{ isMobile?: boolean, minTouchPx?: number }} [opts]
 * @returns {{ ok: boolean, violations: string[] }}
 */
export function evaluateSceneGeometry(metrics, opts = {}) {
  const violations = [];
  const shells = Array.isArray(metrics?.inspectorShells) ? metrics.inspectorShells : [];

  for (const shell of shells) {
    const label = shell.testId || 'unknown';
    if (shell.scrollWidth > shell.clientWidth + 1) {
      violations.push(
        `RightInspectorShell "${label}" overflows horizontally (scrollWidth=${shell.scrollWidth} > clientWidth=${shell.clientWidth}).`,
      );
    }
    if ((shell.headerMode || 'default') === 'default') {
      if (shell.headerHeight > 44) {
        violations.push(
          `RightInspectorShell "${label}" header height ${Math.round(shell.headerHeight)}px exceeds 40px budget.`,
        );
      }
      if (shell.utilityHeight !== null && shell.utilityHeight !== undefined && shell.utilityHeight > 40) {
        violations.push(
          `RightInspectorShell "${label}" utilityBar height ${Math.round(shell.utilityHeight)}px exceeds 36px budget.`,
        );
      }
      const totalChrome = (shell.headerHeight || 0) + (shell.utilityHeight || 0);
      if (totalChrome > 80) {
        violations.push(
          `RightInspectorShell "${label}" combined top chrome ${Math.round(totalChrome)}px exceeds 80px budget.`,
        );
      }
      for (const child of shell.overflowingHeaderChildren || []) {
        violations.push(
          `RightInspectorShell "${label}" header child "${child.label}" clips past right edge (${Math.round(child.right)} > ${Math.round(shell.right)}).`,
        );
      }
    }
  }

  if (opts.isMobile) {
    const minTouchPx = opts.minTouchPx ?? 44;
    const controls = Array.isArray(metrics?.mobileTouchTargets) ? metrics.mobileTouchTargets : [];
    for (const ctrl of controls) {
      if (ctrl.effectiveWidth < minTouchPx - 0.5 || ctrl.effectiveHeight < minTouchPx - 0.5) {
        violations.push(
          `Mobile control "${ctrl.label}" hit target ${Math.round(ctrl.effectiveWidth)}x${Math.round(ctrl.effectiveHeight)}px is below ${minTouchPx}px minimum.`,
        );
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

async function collectSceneGeometryMetrics(page, scene) {
  return page.evaluate((isMobile) => {
    const isVisible = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const inspectorShells = [];
    for (const shell of document.querySelectorAll('[data-pattern="right-inspector-shell"]')) {
      if (!isVisible(shell)) continue;
      const rect = shell.getBoundingClientRect();
      const headerMode = shell.getAttribute('data-header-mode') || 'default';
      const headerEl = shell.querySelector(':scope > header');
      const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 0;
      const directDivs = [...shell.children].filter((child) => child.tagName === 'DIV');
      const utilityEl =
        headerMode === 'default' && directDivs.length >= 2 && directDivs[0].classList.contains('h-9')
          ? directDivs[0]
          : null;
      const utilityHeight = utilityEl ? utilityEl.getBoundingClientRect().height : null;

      const overflowingHeaderChildren = [];
      if (headerEl) {
        for (const child of headerEl.querySelectorAll('button, [role="button"], h1, input')) {
          if (!isVisible(child)) continue;
          const cr = child.getBoundingClientRect();
          if (cr.right > rect.right + 2) {
            overflowingHeaderChildren.push({
              label: child.getAttribute('data-testid') || child.textContent?.trim() || child.tagName,
              right: cr.right,
            });
          }
        }
      }

      inspectorShells.push({
        testId: shell.getAttribute('data-testid') || '',
        headerMode,
        scrollWidth: shell.scrollWidth,
        clientWidth: shell.clientWidth,
        right: rect.right,
        headerHeight,
        utilityHeight,
        overflowingHeaderChildren,
      });
    }

    const mobileTouchTargets = [];
    if (isMobile) {
      const roots = document.querySelectorAll(
        '[data-testid="mobile-automation-screen"], [data-testid="mobile-inspector-pane"], [data-slot="dialog-content"]',
      );
      const seen = new Set();
      for (const root of roots) {
        if (!isVisible(root)) continue;
        const candidates = root.querySelectorAll(
          'button, [role="switch"], [role="tab"], input:not([type="hidden"])',
        );
        for (const el of candidates) {
          if (seen.has(el) || !isVisible(el)) continue;
          seen.add(el);
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          // 跳过摘要区纯文本内联链接（非 tab、无边框、无垂直内边距且无 aria-label）
          if (
            el.tagName === 'BUTTON' &&
            el.getAttribute('role') !== 'tab' &&
            !el.getAttribute('aria-label') &&
            style.borderTopWidth === '0px' &&
            style.paddingTop === '0px' &&
            style.paddingBottom === '0px'
          ) {
            continue;
          }
          // 若是 <input> 包在可见输入容器（如 .h-11）内，测外层交互容器与自身的最大值
          let effectiveWidth = rect.width;
          let effectiveHeight = rect.height;
          if (el.tagName === 'INPUT' && el.parentElement) {
            const pr = el.parentElement.getBoundingClientRect();
            effectiveWidth = Math.max(effectiveWidth, pr.width);
            effectiveHeight = Math.max(effectiveHeight, pr.height);
          }
          // 计入 ::after 触控光环（如 Switch density="mobile" 的 after:-inset-4）
          const afterStyle = window.getComputedStyle(el, '::after');
          if (
            afterStyle &&
            afterStyle.content !== 'none' &&
            afterStyle.display !== 'none' &&
            afterStyle.pointerEvents !== 'none' &&
            afterStyle.position === 'absolute'
          ) {
            const aw = Number.parseFloat(afterStyle.width);
            const ah = Number.parseFloat(afterStyle.height);
            if (Number.isFinite(aw) && aw > 0) effectiveWidth = Math.max(effectiveWidth, aw);
            if (Number.isFinite(ah) && ah > 0) effectiveHeight = Math.max(effectiveHeight, ah);
          }
          mobileTouchTargets.push({
            label:
              el.getAttribute('data-testid') ||
              el.getAttribute('aria-label') ||
              el.textContent?.trim() ||
              el.tagName,
            effectiveWidth,
            effectiveHeight,
          });
        }
      }
    }

    return { inspectorShells, mobileTouchTargets };
  }, Boolean(scene.isMobile));
}

async function assertSceneGeometry(page, scene, locale) {
  const metrics = await collectSceneGeometryMetrics(page, scene);
  const result = evaluateSceneGeometry(metrics, { isMobile: scene.isMobile });
  if (!result.ok) {
    throw new Error(
      `[preview] DOM geometry assertion failed for scene "${scene.id}" (${locale}):\n- ${result.violations.join('\n- ')}`,
    );
  }
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  const outDir = path.resolve(REPO_ROOT, opts.outDir);
  const tmpVideoDir = path.join(outDir, '.tmp-video');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(tmpVideoDir, { recursive: true });

  const changedFiles = opts.scenes.length > 0 ? [] : resolveChangedFiles(opts.baseRef);
  const scenes = opts.scenes.length > 0
    ? opts.scenes.map((id) => ({
        ...SCENE_CATALOG[id],
        viewport: { ...SCENE_CATALOG[id].viewport },
        locales: [...SCENE_CATALOG[id].locales],
      }))
    : selectPreviewScenes(changedFiles);
  const sha = resolveHeadSha();
  const ffmpegAvailable = hasFfmpegOnPath();
  const requireVideo = !opts.noVideo;
  const isCi = String(process.env.CI || '').toLowerCase() === 'true' || process.env.CI === '1';
  if (isCi && requireVideo && !ffmpegAvailable) {
    throw new Error('[preview] CI=true requires ffmpeg on PATH when video recording is enabled, but ffmpeg was not found.');
  }

  const { chromium } = await import('@playwright/test');
  let harness = null;
  let browser = null;

  const capturedLogs = [];
  const capturedUrls = [];
  const manifestScenes = [];
  const generatedFiles = [];
  let secretLeakDetected = false;

  try {
    harness = await startSeededPreviewHarness();
    browser = await chromium.launch({ headless: true });

    for (let idx = 0; idx < scenes.length; idx += 1) {
      const scene = scenes[idx];
      console.log(`[preview] Recording scene ${idx + 1}/${scenes.length}: ${scene.id} (${scene.viewport.width}x${scene.viewport.height})`);
      const live = await startBrowserLiveServer(harness.controlPlaneUrl);
      const context = await browser.newContext({
        viewport: scene.viewport,
        isMobile: scene.isMobile,
        locale: 'zh-CN',
        recordVideo: {
          dir: tmpVideoDir,
          size: scene.viewport,
        },
      });
      await context.addInitScript(CURSOR_OVERLAY_SCRIPT);

      const page = await context.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      page.on('console', (msg) => {
        const text = msg.text();
        capturedLogs.push(text);
        if (msg.type() === 'error') {
          consoleErrors.push(text);
        }
      });
      page.on('pageerror', (err) => {
        pageErrors.push(err?.message || String(err));
      });
      page.on('framenavigated', (frame) => {
        capturedUrls.push(frame.url());
      });

      const screenshots = {};
      const domSnapshots = [];
      let contextClosed = false;

      try {
        try {
          await navigateSceneState(page, scene, live.baseUrl, harness, {
            initialConnect: true,
            locale: 'zh-CN',
            outDir,
            extraFiles: generatedFiles,
          });
          await assertSceneLocalization(page, scene, 'zh-CN', harness);
          await assertSceneGeometry(page, scene, 'zh-CN');
        } catch (err) {
          const diagUrl = page.url();
          let diagBody = '';
          try {
            diagBody = await page.evaluate(() => (document.body?.innerText || '').slice(0, 300));
          // gate-degrade: 诊断信息读取失败时忽略，直接抛出原始定位异常
          } catch (evalErr) {
            console.warn('[preview] diagnostic body read warning:', evalErr?.message || String(evalErr));
          }
          console.error(`[preview] Scene "${scene.id}" navigation failed at url=${diagUrl} pageErrors=${JSON.stringify(pageErrors)} consoleErrors=${JSON.stringify(consoleErrors)} body=${JSON.stringify(diagBody)}`);
          throw err;
        }
        const zhName = `${scene.id}-zh-CN.png`;
        await page.screenshot({ path: path.join(outDir, zhName), fullPage: false });
        screenshots['zh-CN'] = zhName;
        generatedFiles.push(zhName);
        domSnapshots.push(await page.evaluate(() => document.body?.innerText || ''));

        await applyUiLocale(page, 'en-US');
        try {
          await navigateSceneState(page, scene, live.baseUrl, harness, {
            initialConnect: false,
            locale: 'en-US',
            outDir,
            extraFiles: generatedFiles,
          });
          await assertSceneLocalization(page, scene, 'en-US', harness);
          await assertSceneGeometry(page, scene, 'en-US');
        } catch (err) {
          const diagUrl = page.url();
          let diagBody = '';
          try {
            diagBody = await page.evaluate(() => {
              const pod = document.getElementById('flux-inspector-pod');
              const pane = document.querySelector('[data-testid="desktop-artifacts-pane"]');
              return JSON.stringify({
                podClass: pod?.className,
                podMode: pod?.getAttribute('data-pod-mode'),
                podTab: pod?.getAttribute('data-inspector-tab'),
                paneRect: pane ? pane.getBoundingClientRect() : null,
                text: (document.body?.innerText || '').slice(0, 200),
              });
            });
          // gate-degrade: 诊断信息读取失败时忽略，直接抛出原始定位异常
          } catch (evalErr) {
            console.warn('[preview] diagnostic body read warning:', evalErr?.message || String(evalErr));
          }
          console.error(`[preview] Scene "${scene.id}" (en-US) failed at url=${diagUrl} diag=${diagBody}`);
          throw err;
        }
        const enName = `${scene.id}-en-US.png`;
        await page.screenshot({ path: path.join(outDir, enName), fullPage: false });
        screenshots['en-US'] = enName;
        generatedFiles.push(enName);
        domSnapshots.push(await page.evaluate(() => document.body?.innerText || ''));

        if (pageErrors.length > 0 || consoleErrors.length > 0) {
          throw new Error(
            `[preview] Runtime JS/console errors detected in scene "${scene.id}": pageErrors=${JSON.stringify(pageErrors)} consoleErrors=${JSON.stringify(consoleErrors)}`,
          );
        }

        const scanCorpus = [...domSnapshots, ...capturedLogs, ...capturedUrls].join('\n');
        const scan = scanTextForSecrets(scanCorpus);
        if (!scan.ok) {
          secretLeakDetected = true;
          console.error(`[preview] SECRET SCAN FAILED in scene "${scene.id}": ${JSON.stringify(scan.findings)}`);
          await context.close();
          contextClosed = true;
          break;
        }

        const videoHandle = page.video();
        await context.close();
        contextClosed = true;
        const rawWebmPath = videoHandle ? await videoHandle.path() : null;

        let mp4Name = null;
        let gifName = null;
        if (rawWebmPath && fs.existsSync(rawWebmPath)) {
          if (ffmpegAvailable) {
            mp4Name = `${scene.id}.mp4`;
            gifName = `${scene.id}.gif`;
            const mp4Path = path.join(outDir, mp4Name);
            const gifPath = path.join(outDir, gifName);
            transcodeWithFfmpeg({
              webmPath: rawWebmPath,
              mp4Path,
              gifPath,
              maxBytes: opts.maxBytes,
            });
            if (fs.existsSync(mp4Path)) generatedFiles.push(mp4Name);
            else mp4Name = null;
            if (fs.existsSync(gifPath)) generatedFiles.push(gifName);
            else gifName = null;
          }
          fs.rmSync(rawWebmPath, { force: true });
        }

        manifestScenes.push({
          id: scene.id,
          title: scene.title,
          viewport: scene.viewport,
          screenshots,
          video: mp4Name,
          gif: gifName,
        });
      } finally {
        if (!contextClosed) {
          await context.close().catch((closeErr) => console.warn('[preview] context close warning:', closeErr));
        }
        await live.close().catch((liveErr) => console.warn('[preview] browser-live close warning:', liveErr));
      }
    }

    if (secretLeakDetected) {
      fs.rmSync(outDir, { recursive: true, force: true });
      process.exitCode = 1;
      return;
    }

    const manifest = {
      sha,
      generatedAt: new Date().toISOString(),
      changedFiles,
      scenes: manifestScenes,
      files: generatedFiles,
      skippedReason: ffmpegAvailable ? null : 'ffmpeg not available on PATH; video transcoding skipped',
    };
    fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`[preview] Recorded ${manifestScenes.length} scene(s) -> ${outDir}`);
  } catch (err) {
    fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    throw err;
  } finally {
    await browser?.close().catch((err) => console.warn('[preview] browser close warning:', err));
    await harness?.close().catch((err) => console.warn('[preview] harness close warning:', err));
    try {
      fs.rmSync(tmpVideoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    // gate-degrade: Windows 偶发短暂文件锁时降级保留清理告警，不覆盖主异常或阻塞退出
    } catch (err) {
      console.warn('[preview] tmpVideoDir cleanup warning:', err?.message || String(err));
    }
  }
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  if (!fs.existsSync(entry)) return false;
  return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
}

if (isMainEntry()) {
  runCli().catch((err) => {
    console.error('[preview] Fatal recording error:', err);
    process.exitCode = 1;
  });
}

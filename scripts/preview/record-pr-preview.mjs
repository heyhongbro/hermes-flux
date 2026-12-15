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
};

const SCENE_ORDER = ['onboarding', 'chat', 'settings', 'relay', 'i18n', 'mobile'];

const SCENE_PATH_RULES = [
  { id: 'onboarding', re: /(?:^|\/)onboard/i },
  { id: 'settings', re: /(?:^|\/)(?:settings|theme|skin|appearance|tokens)/i },
  { id: 'mobile', re: /(?:^|\/)(?:mobile|packages\/mobile)/i },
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
  }
  await smoothFill(page, page.getByTestId('onboard-direct-host'), harness.gatewayUrl.replace(/^https?:\/\//, ''));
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

async function navigateSceneState(page, scene, liveUrl, harness, { initialConnect = true } = {}) {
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
    await smoothClick(page, page.getByTestId('mobile-settings-trigger'));
    await smoothClick(page, page.getByTestId('mobile-settings-row-gateway'));
    await page.getByTestId('mobile-settings-gateway').waitFor({ state: 'visible', timeout: 10_000 });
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
    const expectedCloud = isZh ? '云服务' : 'Hermes Flux Cloud';
    if (!snap.bodyText.includes(expectedTitle) || !snap.bodyText.includes(expectedCloud)) {
      throw new Error(`[preview] Localization DOM assertion failed for scene "${scene.id}" (${locale}).`);
    }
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
          await navigateSceneState(page, scene, live.baseUrl, harness, { initialConnect: true });
          await assertSceneLocalization(page, scene, 'zh-CN', harness);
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
        await navigateSceneState(page, scene, live.baseUrl, harness, { initialConnect: false });
        await assertSceneLocalization(page, scene, 'en-US', harness);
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

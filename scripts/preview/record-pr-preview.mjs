#!/usr/bin/env node
/**
 * PR UI 预览自动录制器 (Modular Scenes + L1-L4 Shots + Review Packet + Secret Scan)
 *
 * 【设计意图 (Why)】
 *   共享 `scene-map.mjs` 路由表与 `scenes/*.mjs` 场景模块，在单次运行内仅启动 1 个
 *   `seeded-preview-harness` + 1 个 `start-browser-live`，通过冻结时钟与逐张强校验
 *   产出平铺命名 `<scene>-<shot>-<locale>.png`、`manifest.json` 与 `.preview-out/review-packet.json`。
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CURSOR_OVERLAY_SCRIPT } from './cursor-overlay.mjs';
import { PREVIEW_FIXED_NOW_MS, startSeededPreviewHarness } from './seeded-preview-harness.mjs';
import {
  SCENE_ORDER,
  SHARED_UI_CANARY_SCENES,
  classifyPreviewPath,
  normalizeRepoPath,
  resolvePreviewRouting,
} from './scene-map.mjs';
import {
  applyUiLocale,
  buildBrowserFrozenClockScript,
  captureVerifiedShot,
  evaluateSceneGeometry,
} from './scene-helpers.mjs';
import onboardingScene from './scenes/onboarding.mjs';
import chatScene from './scenes/chat.mjs';
import inspectorScene from './scenes/inspector.mjs';
import settingsScene from './scenes/settings.mjs';
import relayScene from './scenes/relay.mjs';
import mobileScenes from './scenes/mobile.mjs';
import kanbanScenes from './scenes/kanban.mjs';

export { PREVIEW_FIXED_NOW_MS, evaluateSceneGeometry };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_PRIMARY_SCENES = 2;

const ALL_SCENE_MODULES = [
  onboardingScene,
  chatScene,
  inspectorScene,
  settingsScene,
  relayScene,
  mobileScenes,
  kanbanScenes,
];

export const SCENE_CATALOG = Object.fromEntries(
  ALL_SCENE_MODULES.flatMap((mod) => (Array.isArray(mod) ? mod : [mod])).map((scene) => [scene.id, scene]),
);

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

function cloneSceneMeta(id, extra = {}) {
  const s = SCENE_CATALOG[id];
  if (!s) return null;
  return {
    ...s,
    viewport: { ...s.viewport },
    locales: [...s.locales],
    ...extra,
  };
}

/**
 * 解析 `git diff --numstat` 输出，返回 `Map<posixPath, changedLineCount>`。
 */
export function parseGitNumstat(numstatText) {
  const map = new Map();
  for (const rawLine of String(numstatText || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('\t');
    if (parts.length < 3) continue;
    const added = parts[0] === '-' ? 1 : Number(parts[0]) || 0;
    const deleted = parts[1] === '-' ? 1 : Number(parts[1]) || 0;
    const file = normalizeRepoPath(parts.slice(2).join('\t'));
    if (file) map.set(file, (map.get(file) || 0) + added + deleted);
  }
  return map;
}

/**
 * 根据变更文件与改动行数，确定性选择预览场景并区分 primary（主改动域）与 collateral（连带改动域）。
 * 不再保留静默 `matched.size === 0 -> chat` 回退，无视觉改动时返回空数组。
 */
export function selectPreviewScenes(changedFiles = [], { numstatMap = null } = {}) {
  const routing = resolvePreviewRouting(changedFiles);
  if (routing.sceneIds.length === 0) return [];

  const lineCounts = new Map();
  for (const id of routing.sceneIds) lineCounts.set(id, 0);

  for (const raw of Array.isArray(changedFiles) ? changedFiles : []) {
    const file = normalizeRepoPath(raw);
    if (!file) continue;
    const info = classifyPreviewPath(file);
    if (info.scenes.length === 0) continue;
    const weight = numstatMap instanceof Map ? (numstatMap.get(file) ?? 1) : 1;
    // Direct visual files count full weight; sharedUi/infra count baseline weight 1
    const effectiveWeight = info.bucket === 'visual' ? Math.max(1, weight) : 1;
    for (const id of info.scenes) {
      lineCounts.set(id, (lineCounts.get(id) || 0) + effectiveWeight);
    }
  }

  const maxLines = Math.max(1, ...lineCounts.values());
  const rankedByLines = [...routing.sceneIds].sort((a, b) => {
    const diff = (lineCounts.get(b) || 0) - (lineCounts.get(a) || 0);
    if (diff !== 0) return diff;
    return SCENE_ORDER.indexOf(a) - SCENE_ORDER.indexOf(b);
  });

  const primarySet = new Set();
  for (const id of rankedByLines) {
    const lines = lineCounts.get(id) || 0;
    if (primarySet.size === 0 || (lines >= maxLines * 0.25 && primarySet.size < 3)) {
      primarySet.add(id);
    }
  }

  return SCENE_ORDER.filter((id) => routing.sceneIds.includes(id))
    .map((id) =>
      cloneSceneMeta(id, {
        role: primarySet.has(id) ? 'primary' : 'collateral',
        changedLines: lineCounts.get(id) || 0,
      }),
    )
    .filter(Boolean);
}

function redactMatch(raw) {
  const s = String(raw || '');
  if (s.length <= 12) return `${s.slice(0, 4)}***`;
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

/**
 * 扫描捕获的 DOM 文本、控制台输出与 URL 中是否意外泄露凭据或私钥。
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

export function parseCliArgs(argv) {
  const changed = argv.includes('--changed');
  const hasExplicitVideo = argv.includes('--video');
  const hasExplicitNoVideo = argv.includes('--no-video');
  const opts = {
    outDir: '.preview-out',
    baseRef: '',
    maxBytes: DEFAULT_MAX_BYTES,
    scenes: [],
    changed,
    noVideo: hasExplicitNoVideo || (changed && !hasExplicitVideo),
    noBuild: argv.includes('--no-build') || !changed,
    noGallery: argv.includes('--no-gallery'),
    skipGate: argv.includes('--skip-gate'),
    softGeometry: argv.includes('--soft-geometry'),
    designFiles: [],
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
    } else if (arg.startsWith('--design=')) {
      const raw = arg.slice('--design='.length).trim();
      if (raw) {
        for (const item of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
          const ext = path.extname(item).toLowerCase();
          if (ext !== '.html' && ext !== '.htm') {
            throw new Error(`--design only accepts .html/.htm files, got "${item}"`);
          }
          opts.designFiles.push(item);
        }
      }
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

function runGitSafe(args) {
  try {
    return execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  // gate-degrade: git diff 基准缺失时允许回退备选 ref
  } catch {
    return null;
  }
}

function resolveDiffState({ baseRefInput, threeSource }) {
  const rawBase = (baseRefInput || process.env.GITHUB_BASE_REF || '').trim();
  const candidates = rawBase
    ? [rawBase.startsWith('origin/') ? rawBase : `origin/${rawBase}`, rawBase]
    : ['origin/main', 'main', 'HEAD~1'];

  let baseCommit = '';
  for (const ref of candidates) {
    const mb = runGitSafe(['merge-base', 'HEAD', ref]);
    if (mb && mb.trim()) {
      baseCommit = mb.trim();
      break;
    }
    const rev = runGitSafe(['rev-parse', '--verify', ref]);
    if (rev && rev.trim()) {
      baseCommit = rev.trim();
      break;
    }
  }
  if (!baseCommit) baseCommit = 'HEAD';

  const diffRange = threeSource ? [baseCommit] : [`${baseCommit}...HEAD`];
  const nameOut = runGitSafe(['diff', '--name-only', ...diffRange]) || '';
  const numstatOut = runGitSafe(['diff', '--numstat', ...diffRange]) || '';
  const numstatMap = parseGitNumstat(numstatOut);
  const fileSet = new Set(nameOut.split(/\r?\n/).map(normalizeRepoPath).filter(Boolean));

  if (threeSource) {
    const untrackedOut = runGitSafe(['ls-files', '--others', '--exclude-standard']) || '';
    for (const rel of untrackedOut.split(/\r?\n/).map(normalizeRepoPath).filter(Boolean)) {
      fileSet.add(rel);
      const abs = path.join(REPO_ROOT, rel);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
        numstatMap.set(rel, lines);
      }
    }
  }

  return { baseCommit, changedFiles: [...fileSet].sort(), numstatMap };
}

function extractDiffHints(changedFiles, baseCommit, threeSource) {
  const testIds = new Set();
  const tabsAndStates = new Set();
  const components = changedFiles.filter((f) => f.startsWith('packages/ui/src/components-react/'));
  const diffRange = threeSource ? [baseCommit] : [`${baseCommit}...HEAD`];
  const diffText = runGitSafe(['diff', '--unified=0', '--no-color', ...diffRange, '--', 'packages/ui/src/']) || '';

  for (const line of diffText.split(/\r?\n/)) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    for (const m of line.matchAll(/\bdata-testid\s*=\s*["']([^"'{}]+)["']/g)) {
      testIds.add(m[1]);
    }
    for (const m of line.matchAll(/\b(?:data-tab|data-settings-section|data-preview-view|role)\s*=\s*["']([^"'{}]+)["']/g)) {
      tabsAndStates.add(m[1]);
    }
  }

  return {
    changedComponents: components.slice(0, 40),
    addedTestIds: [...testIds].slice(0, 40),
    touchedStatesOrTabs: [...tabsAndStates].slice(0, 30),
  };
}

function resolveHeadSha() {
  const envSha = (process.env.PR_HEAD_SHA || process.env.GITHUB_SHA || '').trim();
  if (envSha) return envSha;
  const out = runGitSafe(['rev-parse', 'HEAD']);
  return out ? out.trim() : 'local-preview';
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

function runNpmStep(label, args) {
  console.log(`[preview] ${label}: npm ${args.join(' ')}`);
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const res = spawnSync(npmCmd, args, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    throw new Error(`[preview] Step "${label}" failed with exit code ${res.status ?? 1}.`);
  }
}

async function renderDesignRefsToPng(browser, designFiles, outDir) {
  const rendered = [];
  for (let i = 0; i < designFiles.length; i += 1) {
    const absPath = path.resolve(REPO_ROOT, designFiles[i]);
    if (!fs.existsSync(absPath)) {
      throw new Error(`[preview] --design file not found: ${absPath}`);
    }
    const stem = path.basename(absPath, path.extname(absPath)).replace(/[^A-Za-z0-9_-]+/g, '-');
    const outName = `design-ref-${i + 1}-${stem}.png`;
    const outPath = path.join(outDir, outName);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await ctx.newPage();
      await page.goto(pathToFileURL(absPath).href, { waitUntil: 'load', timeout: 30_000 });
      await page.screenshot({ path: outPath, fullPage: true, animations: 'disabled' });
      rendered.push({ source: designFiles[i], file: outName });
      console.log(`[preview] Rendered design reference -> ${outName}`);
    } finally {
      await ctx.close();
    }
  }
  return rendered;
}

export async function startBrowserLiveServer(controlPlaneUrl) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const resetToken = crypto.randomBytes(16).toString('hex');
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'start-browser-live.mjs')], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(port),
      FLUX_NO_OPEN_BROWSER: '1',
      FLUX_GATEWAY_URL: '',
      FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT: '1',
      FLUX_PREVIEW_ALLOW_STATE_RESET: '1',
      FLUX_PREVIEW_RESET_TOKEN: resetToken,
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
    resetState: async () => {
      const res = await fetch(`${baseUrl}/__live/reset-state`, {
        method: 'POST',
        headers: { 'X-Flux-Preview-Reset-Token': resetToken },
      });
      if (!res.ok) {
        throw new Error(`Failed to reset browser-live state: HTTP ${res.status}`);
      }
    },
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

export function buildReviewPacket({
  sha,
  outDir,
  changedFiles,
  diffHints,
  scenes,
  designRefs = [],
  fluxGalleryRan = false,
  softGeometry = false,
  geometryViolations = [],
}) {
  return {
    sha,
    generatedAt: new Date(PREVIEW_FIXED_NOW_MS).toISOString(),
    outDir,
    changedFiles,
    primaryScenes: scenes.filter((s) => s.role === 'primary').map((s) => s.id),
    collateralScenes: scenes.filter((s) => s.role !== 'primary').map((s) => s.id),
    fluxGalleryRan,
    softGeometry: Boolean(softGeometry),
    geometryViolations,
    designRefs,
    diffHints,
    scenes: scenes.map((s) => ({
      id: s.id,
      title: s.title,
      role: s.role,
      viewport: s.viewport,
      shots: s.shots,
    })),
  };
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  const isCi = String(process.env.CI || '').toLowerCase() === 'true' || process.env.CI === '1';

  // Local 4-in-1 step 1: coverage gate first
  if (opts.changed && !opts.skipGate) {
    const gateArgs = [path.join(REPO_ROOT, 'scripts/gates/verify-ui-preview-coverage.mjs')];
    if (opts.baseRef) gateArgs.push(`--base=${opts.baseRef}`);
    const gateRes = spawnSync(
      process.execPath,
      gateArgs,
      { cwd: REPO_ROOT, stdio: 'inherit' },
    );
    if (gateRes.status !== 0) {
      process.exitCode = gateRes.status ?? 1;
      return;
    }
  }

  const diffState = resolveDiffState({ baseRefInput: opts.baseRef, threeSource: opts.changed });
  const { changedFiles } = diffState;
  const routing = resolvePreviewRouting(changedFiles);

  let selectedScenes = opts.scenes.length > 0
    ? opts.scenes.map((id) => cloneSceneMeta(id, { role: 'primary', changedLines: 0 })).filter(Boolean)
    : selectPreviewScenes(changedFiles, { numstatMap: diffState.numstatMap });

  const isForcedTrigger =
    process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' ||
    String(process.env.FORCE_UI_PREVIEW || '').toLowerCase() === 'true';
  if (selectedScenes.length === 0 && isForcedTrigger) {
    selectedScenes = SHARED_UI_CANARY_SCENES.map((id) => cloneSceneMeta(id, { role: 'primary', changedLines: 0 })).filter(Boolean);
  }

  // Filter out scenes whose UI doesn't exist on this branch (e.g., kanban on main)
  const scenes = [];
  for (const scene of selectedScenes) {
    if (typeof scene.isAvailable === 'function' && !scene.isAvailable(REPO_ROOT)) {
      console.log(`[preview] Skipping unavailable scene "${scene.id}" (UI not present on current branch).`);
      continue;
    }
    scenes.push(scene);
  }

  const outDir = path.resolve(REPO_ROOT, opts.outDir);
  const tmpVideoDir = path.join(outDir, '.tmp-video');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(tmpVideoDir, { recursive: true });

  const sha = resolveHeadSha();
  if (scenes.length === 0 && opts.designFiles.length === 0) {
    const emptyManifest = {
      sha,
      generatedAt: new Date(PREVIEW_FIXED_NOW_MS).toISOString(),
      changedFiles,
      scenes: [],
      files: [],
      skippedReason: 'No visual UI changes detected; skipped screenshot recording.',
    };
    fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(emptyManifest, null, 2)}\n`, 'utf8');
    fs.rmSync(tmpVideoDir, { recursive: true, force: true });
    console.log('[preview] No visual UI scenes matched diff; wrote empty manifest.');
    return;
  }

  // Local 4-in-1 step 2: build ui & desktop unless --no-build
  if (!opts.noBuild) {
    runNpmStep('Build @hermes-flux/ui', ['run', 'build:ui']);
    runNpmStep('Build @hermes-flux/desktop', ['run', 'build:desktop']);
  }

  // Local sharedUi bonus: run verify:flux-gallery (CI already runs it in ci-gates-and-unit.yml)
  let fluxGalleryRan = false;
  if (opts.changed && !isCi && !opts.noGallery && routing.triggersFluxGallery && opts.scenes.length === 0) {
    runNpmStep('Verify Flux DS2 Gallery (sharedUi)', ['run', 'verify:flux-gallery']);
    fluxGalleryRan = true;
  }

  const ffmpegAvailable = hasFfmpegOnPath();
  const requireVideo = !opts.noVideo;
  if (isCi && requireVideo && !ffmpegAvailable) {
    throw new Error('[preview] CI=true requires ffmpeg on PATH when video recording is enabled, but ffmpeg was not found.');
  }

  // Video only recorded for Top 1-2 primary scenes
  const videoSceneIds = new Set(
    requireVideo
      ? scenes.filter((s) => s.role === 'primary').slice(0, MAX_VIDEO_PRIMARY_SCENES).map((s) => s.id)
      : [],
  );

  const { chromium } = await import('@playwright/test');
  let harness = null;
  let live = null;
  let browser = null;

  const capturedLogs = [];
  const capturedUrls = [];
  const manifestScenes = [];
  const generatedFiles = [];
  const geometryViolations = [];
  let designRefs = [];
  let secretLeakDetected = false;

  try {
    browser = await chromium.launch({ headless: true });

    if (opts.designFiles.length > 0) {
      designRefs = await renderDesignRefsToPng(browser, opts.designFiles, outDir);
      for (const d of designRefs) generatedFiles.push(d.file);
    }

    if (scenes.length > 0) {
      harness = await startSeededPreviewHarness({ fixedNowMs: PREVIEW_FIXED_NOW_MS });
      live = await startBrowserLiveServer(harness.controlPlaneUrl);
    }

    const frozenClockScript = buildBrowserFrozenClockScript(PREVIEW_FIXED_NOW_MS);

    for (let idx = 0; idx < scenes.length; idx += 1) {
      const scene = scenes[idx];
      const recordThisVideo = videoSceneIds.has(scene.id);
      await live.resetState();
      harness.resetState?.();
      console.log(
        `[preview] Recording scene ${idx + 1}/${scenes.length}: ${scene.id} [${scene.role}] (${scene.viewport.width}x${scene.viewport.height}, video=${recordThisVideo})`,
      );

      const context = await browser.newContext({
        viewport: scene.viewport,
        isMobile: scene.isMobile,
        locale: 'zh-CN',
        ...(recordThisVideo ? { recordVideo: { dir: tmpVideoDir, size: scene.viewport } } : {}),
      });
      await context.addInitScript(frozenClockScript);
      await context.addInitScript(CURSOR_OVERLAY_SCRIPT);

      const page = await context.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      page.on('console', (msg) => {
        const text = msg.text();
        capturedLogs.push(text);
        if (msg.type() === 'error') consoleErrors.push(text);
      });
      page.on('pageerror', (err) => {
        pageErrors.push(err?.message || String(err));
      });
      page.on('framenavigated', (frame) => {
        capturedUrls.push(frame.url());
      });

      const shots = [];
      const domSnapshots = [];
      let contextClosed = false;

      try {
        for (let locIdx = 0; locIdx < scene.locales.length; locIdx += 1) {
          const locale = scene.locales[locIdx];
          if (locIdx > 0) {
            await applyUiLocale(page, locale);
          }
          const runCtx = {
            page,
            scene,
            liveUrl: live.baseUrl,
            harness,
            initialConnect: locIdx === 0,
            locale,
            outDir,
            shots,
            generatedFiles,
            domSnapshots,
            pageErrors,
            consoleErrors,
            capture: (shotSpec) =>
              captureVerifiedShot(
                {
                  page,
                  scene,
                  locale,
                  outDir,
                  shots,
                  generatedFiles,
                  domSnapshots,
                  pageErrors,
                  consoleErrors,
                  softGeometry: opts.softGeometry,
                  geometryViolations,
                },
                shotSpec,
              ),
          };
          try {
            await scene.run(runCtx);
          } catch (err) {
            const diagUrl = page.url();
            let diagBody = '';
            try {
              diagBody = await page.evaluate(() => (document.body?.innerText || '').slice(0, 300));
            // gate-degrade: 诊断信息读取失败时忽略，直接抛出原始定位异常
            } catch {
              // ignore
            }
            console.error(
              `[preview] Scene "${scene.id}" (${locale}) failed at url=${diagUrl} pageErrors=${JSON.stringify(pageErrors)} consoleErrors=${JSON.stringify(consoleErrors)} body=${JSON.stringify(diagBody)}`,
            );
            throw err;
          }
        }

        if (shots.length === 0) {
          throw new Error(`[preview] Scene "${scene.id}" produced 0 screenshots.`);
        }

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

        const videoHandle = recordThisVideo ? page.video() : null;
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
            transcodeWithFfmpeg({ webmPath: rawWebmPath, mp4Path, gifPath, maxBytes: opts.maxBytes });
            if (fs.existsSync(mp4Path)) generatedFiles.push(mp4Name);
            else mp4Name = null;
            if (fs.existsSync(gifPath)) generatedFiles.push(gifName);
            else gifName = null;
          }
          fs.rmSync(rawWebmPath, { force: true });
        }

        const screenshots = {};
        for (const s of shots) {
          if (s.level === 'L1' || !screenshots[s.locale]) {
            screenshots[s.locale] = s.file;
          }
        }

        manifestScenes.push({
          id: scene.id,
          title: scene.title,
          role: scene.role || 'primary',
          changedLines: scene.changedLines || 0,
          viewport: scene.viewport,
          isMobile: scene.isMobile,
          shots,
          screenshots,
          video: mp4Name,
          gif: gifName,
        });
      } finally {
        if (!contextClosed) {
          await context.close().catch((closeErr) => console.warn('[preview] context close warning:', closeErr));
        }
      }
    }

    if (secretLeakDetected) {
      fs.rmSync(outDir, { recursive: true, force: true });
      process.exitCode = 1;
      return;
    }

    const diffHints = extractDiffHints(changedFiles, diffState.baseCommit, opts.changed);
    const reviewPacket = buildReviewPacket({
      sha,
      outDir: opts.outDir,
      changedFiles,
      diffHints,
      scenes: manifestScenes,
      designRefs,
      fluxGalleryRan,
      softGeometry: opts.softGeometry,
      geometryViolations,
    });

    const manifest = {
      sha,
      generatedAt: new Date(PREVIEW_FIXED_NOW_MS).toISOString(),
      changedFiles,
      scenes: manifestScenes,
      designRefs,
      softGeometry: Boolean(opts.softGeometry),
      geometryViolations,
      files: [...new Set(generatedFiles)],
      skippedReason: requireVideo && !ffmpegAvailable ? 'ffmpeg not available on PATH; video transcoding skipped' : null,
    };

    fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(outDir, 'review-packet.json'), `${JSON.stringify(reviewPacket, null, 2)}\n`, 'utf8');
    console.log(
      `[preview] Recorded ${manifestScenes.length} scene(s), ${manifest.files.length} file(s) -> ${outDir}`,
    );
  } catch (err) {
    fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    throw err;
  } finally {
    await live?.close().catch((err) => console.warn('[preview] browser-live close warning:', err));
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

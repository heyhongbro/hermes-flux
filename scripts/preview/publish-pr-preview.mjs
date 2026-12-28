#!/usr/bin/env node
/**
 * PR UI 预览产物发布器（Cloudflare R2 SigV4 上传 + Sticky PR Comment）
 *
 * 【设计意图 (Why)】
 *   将 `record-pr-preview.mjs` 产出的截图/视频上传至 Cloudflare R2（无外部 npm 依赖，
 *   纯 `node:crypto` AWS SigV4），并在 PR 上创建/更新幂等 Sticky Comment；
 *   若仓库未配置 R2 凭据，则优雅跳过上传并改用 GitHub Actions Artifact 回退链接。
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');

export const STICKY_MARKER_BEGIN = '<!-- hermes-ui-preview:begin -->';
export const STICKY_MARKER_END = '<!-- hermes-ui-preview:end -->';

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function encodeRfc3986Segment(seg) {
  return encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeCanonicalPath(rawPath) {
  return rawPath
    .split('/')
    .map((part) => encodeRfc3986Segment(part))
    .join('/');
}

function formatAmzDate(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  const amzDate = d.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

/**
 * 纯 `node:crypto` AWS SigV4 PUT 请求签名器（适配 Cloudflare R2 S3 API）。
 *
 * @param {{
 *   endpoint: string,
 *   bucket: string,
 *   key: string,
 *   body: Buffer | Uint8Array | string,
 *   contentType?: string,
 *   cacheControl?: string,
 *   robotsTag?: string,
 *   accessKeyId: string,
 *   secretAccessKey: string,
 *   region?: string,
 *   now?: Date | string | number,
 * }} params
 */
export function signR2PutRequest(params) {
  const {
    endpoint,
    bucket,
    key,
    body,
    contentType = 'application/octet-stream',
    cacheControl = 'public, max-age=604800, immutable',
    robotsTag = 'noindex, nofollow',
    accessKeyId,
    secretAccessKey,
    region = 'auto',
    now = new Date(),
  } = params;

  const cleanEndpoint = String(endpoint || '').trim().replace(/\/+$/, '');
  const cleanBucket = String(bucket || '').trim().replace(/^\/+|\/+$/g, '');
  const cleanKey = String(key || '').trim().replace(/^\/+/, '');
  const parsedEndpoint = new URL(cleanEndpoint);

  const basePath = parsedEndpoint.pathname.replace(/\/+$/, '');
  const rawObjectPath = `${basePath}/${cleanBucket}/${cleanKey}`;
  const canonicalUri = encodeCanonicalPath(rawObjectPath);
  const url = `${parsedEndpoint.origin}${canonicalUri}`;

  const payloadBuf = Buffer.isBuffer(body)
    ? body
    : body instanceof Uint8Array
      ? Buffer.from(body)
      : Buffer.from(String(body ?? ''), 'utf8');
  const payloadHash = sha256Hex(payloadBuf);
  const { amzDate, dateStamp } = formatAmzDate(now);
  const service = 's3';

  const headerMap = new Map([
    ['cache-control', String(cacheControl)],
    ['content-type', String(contentType)],
    ['host', parsedEndpoint.host],
    ['x-amz-content-sha256', payloadHash],
    ['x-amz-date', amzDate],
    ['x-robots-tag', String(robotsTag)],
  ]);

  const sortedNames = [...headerMap.keys()].sort();
  const canonicalHeaders = sortedNames.map((name) => `${name}:${headerMap.get(name).trim()}\n`).join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalRequest = [
    'PUT',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers = {
    Authorization: authorization,
    'Cache-Control': headerMap.get('cache-control'),
    'Content-Type': headerMap.get('content-type'),
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    'X-Robots-Tag': headerMap.get('x-robots-tag'),
  };

  return {
    url,
    method: 'PUT',
    headers,
    authorization,
    dateStamp,
    amzDate,
    signedHeaders,
    canonicalRequest,
    stringToSign,
    signature,
  };
}

function joinUrl(base, rel) {
  return `${String(base || '').replace(/\/+$/, '')}/${String(rel || '').replace(/^\/+/, '')}`;
}

const MAX_INLINE_COMMENT_IMAGES = 6;

function normalizeSceneShots(scene) {
  if (Array.isArray(scene?.shots) && scene.shots.length > 0) {
    return scene.shots
      .filter((s) => s && typeof s.file === 'string' && s.file.trim())
      .map((s) => ({
        id: String(s.id || s.file),
        label: String(s.label || s.id || s.file),
        level: String(s.level || 'L1'),
        locale: String(s.locale || 'zh-CN'),
        file: String(s.file),
      }));
  }
  return Object.entries(scene?.screenshots || {})
    .filter(([, fileName]) => typeof fileName === 'string' && fileName.trim())
    .map(([locale, fileName]) => ({
      id: locale,
      label: locale,
      level: 'L1',
      locale,
      file: fileName,
    }));
}

/**
 * 构建幂等 Sticky PR Comment Markdown（禁止使用 `<video>` 标签）。
 * 顶部展示 UI 覆盖矩阵表，主改动域置顶展开（内嵌图硬上限 <= 6 张保底 <65KB），连带改动域折叠进 <details>。
 */
export function buildStickyCommentMarkdown({
  sha,
  runUrl,
  scenes = [],
  assetsBaseUrl = '',
  playerUrl = '',
  skippedUploadReason = '',
}) {
  const shortSha = String(sha || 'unknown').slice(0, 7);
  const lines = [
    STICKY_MARKER_BEGIN,
    `### UI Preview (\`${shortSha}\`)`,
    '',
  ];

  const normalizedScenes = scenes.map((s) => ({
    ...s,
    role: s.role === 'collateral' ? 'collateral' : 'primary',
    resolvedShots: normalizeSceneShots(s),
  }));

  if (normalizedScenes.length > 0) {
    lines.push('| Scene | Role | Viewport | Shots | Media |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const s of normalizedScenes) {
      const vp = s.viewport ? `${s.viewport.width}x${s.viewport.height}` : '-';
      const shotCount = `${s.resolvedShots.length} PNG`;
      const mediaTags = [
        ...s.resolvedShots.map((sh) => `\`${sh.file}\``),
        ...(s.gif ? [`\`${s.gif}\``] : []),
        ...(s.video ? [`\`${s.video}\``] : []),
      ];
      const mediaSummary = mediaTags.length <= 3
        ? mediaTags.join(', ')
        : `${mediaTags.slice(0, 3).join(', ')} (+${mediaTags.length - 3})`;
      lines.push(`| **${s.title}** | \`${s.role}\` | \`${vp}\` | ${shotCount} | ${mediaSummary || '-'} |`);
    }
    lines.push('');
  }

  const hasRemoteAssets = Boolean(assetsBaseUrl && !skippedUploadReason);
  if (!hasRemoteAssets) {
    const reason = skippedUploadReason || 'Cloudflare R2 credentials are not configured for this repository.';
    lines.push(`> Preview media upload skipped: ${reason}`);
    if (runUrl) {
      lines.push(`> Download rendered PNG/MP4/GIF artifacts from the [GitHub Actions Run](${runUrl}).`);
    }
    lines.push('');
    lines.push(STICKY_MARKER_END);
    return lines.join('\n');
  }

  const primaryScenes = normalizedScenes.filter((s) => s.role === 'primary');
  const collateralScenes = normalizedScenes.filter((s) => s.role === 'collateral');
  let inlineImagesUsed = 0;
  let omittedImagesCount = 0;

  const renderSceneBody = (scene, targetLines) => {
    const vp = scene.viewport ? ` \`${scene.viewport.width}x${scene.viewport.height}\`` : '';
    targetLines.push(`#### ${scene.title}${vp}`);
    targetLines.push('');

    const shots = scene.resolvedShots;
    const videoTargetUrl = scene.video ? (playerUrl || joinUrl(assetsBaseUrl, scene.video)) : '';
    let skipFirstShot = false;

    if (scene.gif && scene.video) {
      if (inlineImagesUsed < MAX_INLINE_COMMENT_IMAGES) {
        inlineImagesUsed += 1;
        const gifUrl = joinUrl(assetsBaseUrl, scene.gif);
        targetLines.push(`[![${scene.title} walkthrough](${gifUrl})](${videoTargetUrl})`);
        targetLines.push('');
      } else {
        omittedImagesCount += 1;
      }
      targetLines.push(playerUrl ? `[Watch full MP4 in Player](${playerUrl})` : `[Watch full MP4](${videoTargetUrl})`);
      targetLines.push('');
    } else if (scene.video) {
      const posterFile = shots[0]?.file;
      if (playerUrl && posterFile) {
        if (inlineImagesUsed < MAX_INLINE_COMMENT_IMAGES) {
          inlineImagesUsed += 1;
          skipFirstShot = true;
          const posterUrl = joinUrl(assetsBaseUrl, posterFile);
          targetLines.push(`[![${scene.title} preview](${posterUrl})](${playerUrl})`);
          targetLines.push('');
        } else {
          omittedImagesCount += 1;
        }
      }
      targetLines.push(playerUrl ? `[Watch full MP4 in Player](${playerUrl})` : `[Watch full MP4](${videoTargetUrl})`);
      targetLines.push('');
    }

    for (let i = 0; i < shots.length; i += 1) {
      if (i === 0 && skipFirstShot) continue;
      const shot = shots[i];
      const imgUrl = joinUrl(assetsBaseUrl, shot.file);
      const caption = shot.label && shot.label !== shot.locale
        ? `${shot.level} · ${shot.label} (${shot.locale})`
        : shot.locale;
      if (inlineImagesUsed < MAX_INLINE_COMMENT_IMAGES) {
        inlineImagesUsed += 1;
        targetLines.push(`**${caption}**`);
        targetLines.push(`![${scene.title} (${shot.locale})](${imgUrl})`);
        targetLines.push('');
      } else {
        omittedImagesCount += 1;
        targetLines.push(`- [${caption}: \`${shot.file}\`](${playerUrl || imgUrl})`);
      }
    }
    if (omittedImagesCount > 0 && targetLines[targetLines.length - 1] !== '') {
      targetLines.push('');
    }
  };

  for (const scene of primaryScenes) {
    renderSceneBody(scene, lines);
  }

  if (collateralScenes.length > 0) {
    lines.push(`<details><summary>Collateral UI scenes (${collateralScenes.length})</summary>`);
    lines.push('');
    for (const scene of collateralScenes) {
      renderSceneBody(scene, lines);
    }
    lines.push('</details>');
    lines.push('');
  }

  if (omittedImagesCount > 0) {
    lines.push(
      `> Showing ${inlineImagesUsed} inline preview image(s) (comment budget <= ${MAX_INLINE_COMMENT_IMAGES}); ${omittedImagesCount} additional shot(s) available in the Interactive Preview Player.`,
    );
    lines.push('');
  }

  if (playerUrl) {
    lines.push(`[Open Interactive Preview Player](${playerUrl})`);
  }
  if (runUrl) {
    lines.push(`[Workflow Run & Artifacts](${runUrl})`);
  }
  lines.push(STICKY_MARKER_END);
  return lines.join('\n');
}

/**
 * 在 PR 上创建或更新带 `<!-- hermes-ui-preview:begin -->` 标记的 Sticky Comment。
 *
 * @param {{
 *   apiFetch: typeof fetch,
 *   owner: string,
 *   repo: string,
 *   prNumber: number | string,
 *   body: string,
 *   token?: string,
 * }} opts
 */
export async function upsertStickyComment({ apiFetch, owner, repo, prNumber, body, token }) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const listUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${prNumber}/comments?per_page=100`;
  const listRes = await apiFetch(listUrl, { method: 'GET', headers });
  if (!listRes.ok) {
    throw new Error(`Failed to list PR comments: HTTP ${listRes.status}`);
  }
  const comments = await listRes.json();
  const existing = Array.isArray(comments)
    ? comments.find((c) => typeof c?.body === 'string' && c.body.includes(STICKY_MARKER_BEGIN))
    : null;

  if (existing && existing.id) {
    const patchUrl = `https://api.github.com/repos/${owner}/${repo}/issues/comments/${existing.id}`;
    const patchRes = await apiFetch(patchUrl, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ body }),
    });
    if (!patchRes.ok) {
      throw new Error(`Failed to update sticky PR comment ${existing.id}: HTTP ${patchRes.status}`);
    }
    return { action: 'updated', commentId: existing.id };
  }

  const createUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${prNumber}/comments`;
  const createRes = await apiFetch(createUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ body }),
  });
  if (!createRes.ok) {
    throw new Error(`Failed to create sticky PR comment: HTTP ${createRes.status}`);
  }
  const created = await createRes.json().catch(() => ({}));
  return { action: 'created', commentId: created?.id ?? null };
}

function mimeForFile(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.json') return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function readR2Config(env) {
  const endpoint = (env.CLOUDFLARE_R2_ENDPOINT || '').trim();
  const bucket = (env.CLOUDFLARE_R2_BUCKET || '').trim();
  const accessKeyId = (env.CLOUDFLARE_R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (env.CLOUDFLARE_R2_SECRET_ACCESS_KEY || '').trim();
  const publicBaseUrl = (env.CLOUDFLARE_R2_PUBLIC_BASE_URL || '').trim();
  const configured = Boolean(endpoint && bucket && accessKeyId && secretAccessKey && publicBaseUrl);
  return { configured, endpoint, bucket, accessKeyId, secretAccessKey, publicBaseUrl };
}

const ALLOWED_MEDIA_EXTS = new Set(['.png', '.gif', '.mp4', '.json']);
const DEFAULT_UI_PREVIEWS_BRANCH = 'ui-previews';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function defaultGitExec(args, cwd) {
  const nullHooksPath = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const safeEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
  );
  safeEnv.GIT_TERMINAL_PROMPT = '0';
  safeEnv.GIT_NO_REPLACE_OBJECTS = '1';
  return execFileSync(
    'git',
    ['-c', `core.hooksPath=${nullHooksPath}`, '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: safeEnv },
  ).trim();
}

/**
 * 解析当前可用的 UI 预览发布后端：
 * 1. 若配置完整 R2 凭据，优先走 `r2`（兼容既有配置）；
 * 2. 否则若具备 `GITHUB_TOKEN` 与 `GITHUB_REPOSITORY`（且未禁用），自动走 `ui-previews` 孤儿分支（GitHub Pages）；
 * 3. 否则返回 `skip`。
 */
export function resolvePreviewBackend(env = process.env) {
  const r2 = readR2Config(env);
  if (r2.configured) {
    return { mode: 'r2', r2 };
  }
  const branch = String(env.UI_PREVIEWS_BRANCH || DEFAULT_UI_PREVIEWS_BRANCH).trim() || DEFAULT_UI_PREVIEWS_BRANCH;
  const disabled = String(env.UI_PREVIEWS_DISABLE_BRANCH || '').trim() === '1';
  const token = String(env.GITHUB_TOKEN || '').trim();
  const repoFull = String(env.GITHUB_REPOSITORY || '').trim();
  const [owner, repo] = repoFull.split('/');
  if (!disabled && token && owner && repo) {
    const pagesBaseUrl = String(env.UI_PREVIEWS_PAGES_BASE_URL || `https://${owner.toLowerCase()}.github.io/${repo}`).trim().replace(/\/+$/, '');
    return { mode: 'gh-pages', branch, pagesBaseUrl, token, repoFull, owner, repo };
  }
  return {
    mode: 'skip',
    reason: 'Neither Cloudflare R2 credentials nor GITHUB_TOKEN/GITHUB_REPOSITORY are configured; skipped remote upload.',
  };
}

/**
 * 计算 `ui-previews` 分支上应被清理的过期预览目录（已关闭 PR/Issue + 当前即将覆盖的目标目录）。
 */
export function pruneClosedPreviewDirs(existingDirNames = [], {
  openPrNumbers = new Set(),
  openIssueNumbers = new Set(),
  currentDirName = '',
} = {}) {
  const toDelete = [];
  for (const name of existingDirNames) {
    if (!name) continue;
    if (currentDirName && name === currentDirName) {
      toDelete.push(name);
      continue;
    }
    const match = /^(pr|issue)-(\d+)$/.exec(name);
    if (!match) continue;
    const kind = match[1];
    const num = Number(match[2]);
    if (kind === 'pr' && !openPrNumbers.has(num)) {
      toDelete.push(name);
    } else if (kind === 'issue' && !openIssueNumbers.has(num)) {
      toDelete.push(name);
    }
  }
  return toDelete;
}

/**
 * 生成自适应浅/深色主题的 UI 预览播放页 HTML（仅嵌入经转义的元数据与媒体文件名）。
 */
export function buildPlayerHtml({
  targetType = 'pr',
  targetNumber,
  prNumber,
  sha = 'local',
  repoFull = '',
  scenes = [],
  summary = '',
}) {
  const num = targetNumber ?? prNumber ?? '';
  const isIssue = targetType === 'issue';
  const label = isIssue ? `Issue #${num}` : `PR #${num}`;
  const backUrl = repoFull && num
    ? `https://github.com/${repoFull}/${isIssue ? 'issues' : 'pull'}/${num}`
    : '';
  const shortSha = String(sha || 'unknown').slice(0, 7);

  const sections = scenes.map((scene) => {
    const title = escapeHtml(scene.title || scene.id || 'Scene');
    const roleTag = scene.role === 'collateral' ? ' · collateral' : '';
    const vp = scene.viewport ? ` · ${escapeHtml(scene.viewport.width)}×${escapeHtml(scene.viewport.height)}` : '';
    const shots = normalizeSceneShots(scene);
    const poster = shots[0]?.file ? escapeHtml(shots[0].file) : '';
    const videoBlock = scene.video
      ? `<figure><video src="${escapeHtml(scene.video)}" controls autoplay muted playsinline${poster ? ` poster="${poster}"` : ''}></video><figcaption>${title}${vp} — video walkthrough (Space to pause)</figcaption></figure>`
      : '';
    const shotBlocks = shots
      .map((shot) => {
        const caption = shot.label && shot.label !== shot.locale
          ? `${title} · ${escapeHtml(shot.level)} · ${escapeHtml(shot.label)} (${escapeHtml(shot.locale)})`
          : `${title} · ${escapeHtml(shot.locale)}`;
        return `<figure><img src="${escapeHtml(shot.file)}" alt="${title} (${escapeHtml(shot.locale)})"><figcaption>${caption}</figcaption></figure>`;
      })
      .join('\n');
    return `<section><h2>${title}<span class="vp">${vp}${roleTag}</span></h2>${videoBlock}${shotBlocks}</section>`;
  }).join('\n');

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(label)} UI Preview · ${escapeHtml(shortSha)}</title>`,
    '<style>',
    ':root{color-scheme:light dark;--bg:#f6f6f7;--fg:#1d1d1f;--muted:#6e6e73;--card:#fff;--line:#e5e5ea}',
    '@media (prefers-color-scheme:dark){:root{--bg:#111113;--fg:#f2f2f4;--muted:#9a9aa0;--card:#1c1c1f;--line:#2c2c30}}',
    'body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Noto Sans CJK SC",sans-serif}',
    'main{max-width:1120px;margin:0 auto;padding:28px 16px 64px}',
    'h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 12px}.vp{color:var(--muted);font-weight:400}',
    '.meta{color:var(--muted);font-size:13px;margin:0 0 20px}',
    'video,img{display:block;max-width:100%;height:auto;border-radius:10px;border:1px solid var(--line);background:var(--card)}',
    'figure{margin:0 0 24px}figcaption{color:var(--muted);font-size:13px;margin-top:6px}a{color:inherit}',
    '</style>',
    '</head>',
    '<body>',
    `<main><h1>${escapeHtml(label)} UI Preview</h1>`,
    `<p class="meta">revision ${escapeHtml(shortSha)}${backUrl ? ` · <a href="${escapeHtml(backUrl)}">Back to ${escapeHtml(label)}</a>` : ''}${summary ? ` · ${escapeHtml(summary)}` : ''}</p>`,
    sections || '<p class="meta">No scenes recorded.</p>',
    '</main>',
    '</body>',
    '</html>',
  ].join('\n');
}

/**
 * 将允许的静态媒体文件（PNG/GIF/MP4/JSON）与受信任播放页单提交推送至 `ui-previews` 孤儿分支，
 * 避免历史二进制滚雪球；并发推送竞争时自动重试最多 6 次。
 */
export async function publishToUiPreviewsBranch({
  outDir,
  targetType = 'pr',
  targetNumber,
  sha,
  repoFull,
  token,
  branch = DEFAULT_UI_PREVIEWS_BRANCH,
  pagesBaseUrl = '',
  manifest = {},
  openPrNumbers = new Set(),
  openIssueNumbers = new Set(),
  gitExec = defaultGitExec,
}) {
  const shortSha = String(sha || 'local').slice(0, 7);
  const safeKind = targetType === 'issue' ? 'issue' : 'pr';
  const currentDirName = `${safeKind}-${targetNumber || 'dispatch'}`;
  const relDir = `${currentDirName}/${shortSha}`;
  const [owner, repo] = String(repoFull || '').split('/');
  const resolvedPagesBase = (pagesBaseUrl || `https://${(owner || '').toLowerCase()}.github.io/${repo || ''}`).replace(/\/+$/, '');
  const remote = `https://x-access-token:${token}@github.com/${repoFull}.git`;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-previews-'));
  try {
    gitExec(['init', '-q'], workDir);
    gitExec(['config', 'user.name', 'github-actions[bot]'], workDir);
    gitExec(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'], workDir);

    const allowedFiles = (Array.isArray(manifest.files) ? manifest.files : fs.readdirSync(outDir))
      .filter((f) => typeof f === 'string' && !f.includes('..') && !path.isAbsolute(f))
      .filter((f) => ALLOWED_MEDIA_EXTS.has(path.extname(f).toLowerCase()));

    for (let attempt = 0; attempt < 6; attempt += 1) {
      let baseSha = '';
      try {
        gitExec(['fetch', '-q', '--depth=1', remote, branch], workDir);
        baseSha = gitExec(['rev-parse', 'FETCH_HEAD'], workDir);
        gitExec(['checkout', '-q', '-f', '--detach', 'FETCH_HEAD'], workDir);
      } catch {
        // First publish when branch does not exist yet
        baseSha = '';
      }

      const entries = fs.readdirSync(workDir).filter((name) => name !== '.git');
      for (const stale of pruneClosedPreviewDirs(entries, { openPrNumbers, openIssueNumbers, currentDirName })) {
        fs.rmSync(path.join(workDir, stale), { recursive: true, force: true });
      }

      const destDir = path.join(workDir, currentDirName, shortSha);
      fs.mkdirSync(destDir, { recursive: true });
      for (const fileName of allowedFiles) {
        const srcPath = path.join(outDir, fileName);
        if (!fs.existsSync(srcPath)) continue;
        const dstPath = path.join(destDir, path.basename(fileName));
        fs.copyFileSync(srcPath, dstPath);
      }

      const playerHtml = buildPlayerHtml({
        targetType: safeKind,
        targetNumber,
        sha,
        repoFull,
        scenes: Array.isArray(manifest.scenes) ? manifest.scenes : [],
      });
      fs.writeFileSync(path.join(destDir, 'index.html'), playerHtml, 'utf8');
      fs.writeFileSync(path.join(workDir, '.nojekyll'), '', 'utf8');
      fs.writeFileSync(
        path.join(workDir, 'index.html'),
        `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escapeHtml(repoFull)} UI Previews</title><p>Automated screenshots and recordings for <a href="https://github.com/${escapeHtml(repoFull)}/pulls">${escapeHtml(repoFull)}</a>.</p></html>\n`,
        'utf8',
      );

      gitExec(['checkout', '-q', '--orphan', `tmp-${attempt}`], workDir);
      gitExec(['add', '-A'], workDir);
      gitExec(['commit', '-q', '-m', `ui preview for ${currentDirName} at ${shortSha}`], workDir);

      try {
        const pushArgs = baseSha
          ? ['push', '-q', `--force-with-lease=refs/heads/${branch}:${baseSha}`, remote, `HEAD:refs/heads/${branch}`]
          : ['push', '-q', remote, `HEAD:refs/heads/${branch}`];
        gitExec(pushArgs, workDir);
        const assetsBaseUrl = joinUrl(resolvedPagesBase, relDir);
        const playerUrl = joinUrl(assetsBaseUrl, 'index.html');
        return { assetsBaseUrl, playerUrl, fileCount: allowedFiles.length };
      } catch (err) {
        if (attempt === 5) throw err;
        await new Promise((r) => setTimeout(r, 1500 + Math.floor(Math.random() * 2500)));
      }
    }
    throw new Error('Exhausted retries pushing ui-previews branch');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function fetchOpenNumberSet(apiFetch, url, token) {
  const res = await apiFetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) return new Set();
  const data = await res.json().catch(() => []);
  if (!Array.isArray(data)) return new Set();
  return new Set(data.map((item) => Number(item?.number)).filter((n) => Number.isFinite(n) && n > 0));
}

async function runCli() {
  let outDir = '.preview-out';
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--out=')) outDir = arg.slice('--out='.length).trim() || outDir;
  }

  const absOutDir = path.resolve(REPO_ROOT, outDir);
  const manifestPath = path.join(absOutDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.log(`[publish-preview] No manifest found at ${manifestPath}; skipping publish.`);
    return;
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const sha = String(manifest.sha || process.env.PR_HEAD_SHA || process.env.GITHUB_SHA || 'local');
  const prNumber = String(process.env.PR_NUMBER || '').trim();
  const runUrl = String(process.env.GITHUB_RUN_URL || '').trim();
  const githubToken = String(process.env.GITHUB_TOKEN || '').trim();
  const repoFull = String(process.env.GITHUB_REPOSITORY || '').trim();
  const [owner, repo] = repoFull.split('/');

  const backend = resolvePreviewBackend(process.env);
  let assetsBaseUrl = '';
  let playerUrl = '';
  let skippedUploadReason = '';

  if (backend.mode === 'r2') {
    const r2 = backend.r2;
    const keyPrefix = `pr-${prNumber || 'dispatch'}/${sha}`;
    const files = Array.isArray(manifest.files) ? manifest.files : [];
    for (const fileName of files) {
      const filePath = path.join(absOutDir, fileName);
      if (!fs.existsSync(filePath)) continue;
      const body = fs.readFileSync(filePath);
      const signed = signR2PutRequest({
        endpoint: r2.endpoint,
        bucket: r2.bucket,
        key: `${keyPrefix}/${fileName}`,
        body,
        contentType: mimeForFile(fileName),
        cacheControl: 'public, max-age=604800, immutable',
        robotsTag: 'noindex, nofollow',
        accessKeyId: r2.accessKeyId,
        secretAccessKey: r2.secretAccessKey,
      });
      const res = await fetch(signed.url, {
        method: signed.method,
        headers: signed.headers,
        body,
      });
      if (!res.ok) {
        throw new Error(`R2 PUT failed for ${fileName}: HTTP ${res.status}`);
      }
    }
    assetsBaseUrl = joinUrl(r2.publicBaseUrl, keyPrefix);
    console.log(`[publish-preview] Uploaded ${files.length} asset(s) to R2 ${assetsBaseUrl}`);
  } else if (backend.mode === 'gh-pages') {
    const openPrNumbers = await fetchOpenNumberSet(
      fetch,
      `https://api.github.com/repos/${backend.repoFull}/pulls?state=open&per_page=100`,
      backend.token,
    );
    const openIssueNumbers = await fetchOpenNumberSet(
      fetch,
      `https://api.github.com/repos/${backend.repoFull}/issues?state=open&per_page=100`,
      backend.token,
    );
    const published = await publishToUiPreviewsBranch({
      outDir: absOutDir,
      targetType: 'pr',
      targetNumber: prNumber || 'dispatch',
      sha,
      repoFull: backend.repoFull,
      token: backend.token,
      branch: backend.branch,
      pagesBaseUrl: backend.pagesBaseUrl,
      manifest,
      openPrNumbers,
      openIssueNumbers,
    });
    assetsBaseUrl = published.assetsBaseUrl;
    playerUrl = published.playerUrl;
    console.log(`[publish-preview] Published ${published.fileCount} asset(s) to ${backend.branch} -> ${playerUrl}`);
  } else {
    skippedUploadReason = backend.reason;
    console.log(`[publish-preview] ${skippedUploadReason}`);
  }

  const body = buildStickyCommentMarkdown({
    sha,
    runUrl,
    scenes: Array.isArray(manifest.scenes) ? manifest.scenes : [],
    assetsBaseUrl,
    playerUrl,
    skippedUploadReason,
  });

  if (githubToken && prNumber && owner && repo) {
    const result = await upsertStickyComment({
      apiFetch: fetch,
      owner,
      repo,
      prNumber,
      body,
      token: githubToken,
    });
    console.log(`[publish-preview] Sticky comment ${result.action} on ${owner}/${repo}#${prNumber}`);
  } else {
    console.log('[publish-preview] GITHUB_TOKEN or PR_NUMBER missing; skipped PR comment.');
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
    console.error('[publish-preview] Fatal publish error:', err);
    process.exitCode = 1;
  });
}

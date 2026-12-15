#!/usr/bin/env node
/**
 * PR UI 预览产物发布器（Cloudflare R2 SigV4 上传 + Sticky PR Comment）
 *
 * 【设计意图 (Why)】
 *   将 `record-pr-preview.mjs` 产出的截图/视频上传至 Cloudflare R2（无外部 npm 依赖，
 *   纯 `node:crypto` AWS SigV4），并在 PR 上创建/更新幂等 Sticky Comment；
 *   若仓库未配置 R2 凭据，则优雅跳过上传并改用 GitHub Actions Artifact 回退链接。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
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

/**
 * 构建幂等 Sticky PR Comment Markdown（禁止使用 `<video>` 标签）。
 *
 * @param {{
 *   sha: string,
 *   runUrl: string,
 *   scenes?: Array<{
 *     id: string,
 *     title: string,
 *     viewport?: { width: number, height: number },
 *     screenshots?: Record<string, string>,
 *     video?: string | null,
 *     gif?: string | null,
 *   }>,
 *   assetsBaseUrl?: string,
 *   skippedUploadReason?: string,
 * }} opts
 */
export function buildStickyCommentMarkdown({
  sha,
  runUrl,
  scenes = [],
  assetsBaseUrl = '',
  skippedUploadReason = '',
}) {
  const shortSha = String(sha || 'unknown').slice(0, 7);
  const lines = [
    STICKY_MARKER_BEGIN,
    `### UI Preview (\`${shortSha}\`)`,
    '',
  ];

  const hasRemoteAssets = Boolean(assetsBaseUrl && !skippedUploadReason);
  if (!hasRemoteAssets) {
    const reason = skippedUploadReason || 'Cloudflare R2 credentials are not configured for this repository.';
    lines.push(`> Preview media upload skipped: ${reason}`);
    if (runUrl) {
      lines.push(`> Download rendered PNG/MP4/GIF artifacts from the [GitHub Actions Run](${runUrl}).`);
    }
    lines.push('');
    if (scenes.length > 0) {
      lines.push('| Scene | Viewport | Artifacts |');
      lines.push('| :--- | :--- | :--- |');
      for (const s of scenes) {
        const vp = s.viewport ? `${s.viewport.width}x${s.viewport.height}` : '-';
        const fileList = [
          ...Object.values(s.screenshots || {}),
          ...(s.gif ? [s.gif] : []),
          ...(s.video ? [s.video] : []),
        ]
          .filter(Boolean)
          .map((f) => `\`${f}\``)
          .join(', ');
        lines.push(`| **${s.title}** | \`${vp}\` | ${fileList || '-'} |`);
      }
      lines.push('');
    }
    lines.push(STICKY_MARKER_END);
    return lines.join('\n');
  }

  for (const scene of scenes) {
    const vp = scene.viewport ? ` \`${scene.viewport.width}x${scene.viewport.height}\`` : '';
    lines.push(`#### ${scene.title}${vp}`);
    lines.push('');

    if (scene.gif && scene.video) {
      const gifUrl = joinUrl(assetsBaseUrl, scene.gif);
      const mp4Url = joinUrl(assetsBaseUrl, scene.video);
      lines.push(`[![${scene.title} walkthrough](${gifUrl})](${mp4Url})`);
      lines.push('');
      lines.push(`[Watch full MP4](${mp4Url})`);
      lines.push('');
    } else if (scene.video) {
      const mp4Url = joinUrl(assetsBaseUrl, scene.video);
      lines.push(`[Watch full MP4](${mp4Url})`);
      lines.push('');
    }

    const shots = Object.entries(scene.screenshots || {});
    if (shots.length > 0) {
      for (const [locale, fileName] of shots) {
        const imgUrl = joinUrl(assetsBaseUrl, fileName);
        lines.push(`**${locale}**`);
        lines.push(`![${scene.title} (${locale})](${imgUrl})`);
        lines.push('');
      }
    }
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

  const r2 = readR2Config(process.env);
  let assetsBaseUrl = '';
  let skippedUploadReason = '';

  if (!r2.configured) {
    skippedUploadReason = 'Cloudflare R2 secrets are not configured; skipped remote upload.';
    console.log(`[publish-preview] ${skippedUploadReason}`);
  } else {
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
    console.log(`[publish-preview] Uploaded ${files.length} asset(s) to ${assetsBaseUrl}`);
  }

  const body = buildStickyCommentMarkdown({
    sha,
    runUrl,
    scenes: Array.isArray(manifest.scenes) ? manifest.scenes : [],
    assetsBaseUrl,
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

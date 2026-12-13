#!/usr/bin/env node
/**
 * 原子化发布 GitHub Release 并同步触发官网 Cloudflare Pages 构建。
 *
 * 【执行流程】
 *   1. 拉取上一版 `manifest.json` 与 `altstore-source.json`（首次发布允许不存在）；
 *   2. 生成 `manifest.json`、`altstore-source.json`、`SHA256SUMS.txt` 与重写后的 `latest*.yml`；
 *   3. 先建 Draft Release -> 上传全量二进制与元数据 -> 校验远端资产数量 -> 一次性公开；
 *   4. 轮询确认 GitHub `releases/latest` 已指向当前 tag；
 *   5. 触发 `WEBSITE_DEPLOY_HOOK` 重建 `hermes-flux-site`。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_RELEASE_REPO,
  collectStagingFiles,
  generateReleaseOutputs,
  isPrereleaseTag,
  verifyRepoVersionAlignment,
} from './release-manifests.mjs';
import { triggerCloudflareDeployHook } from './trigger-site-deploy.mjs';

function runGh(args) {
  const res = spawnSync('gh', args, { encoding: 'utf8' });
  if (res.error || res.status !== 0) {
    const detail = (res.stderr || res.stdout || res.error?.message || '').trim();
    throw new Error(`gh ${args.join(' ')} failed: ${detail}`);
  }
  return res.stdout.trim();
}

async function fetchPreviousJson(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
    // gate-degrade: 首次发布或旧版元数据缺失时按空历史继续生成
  } catch {
    return null;
  }
}

async function waitForLatestTag(repo, expectedTag, maxAttempts = 10) {
  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  for (let i = 1; i <= maxAttempts; i += 1) {
    try {
      const res = await fetch(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}),
        },
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.tag_name === expectedTag) return true;
      }
      // gate-degrade: GitHub API 边缘缓存未刷新时短暂退避重试
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return false;
}

async function main() {
  const tag = String(process.env.GITHUB_REF_NAME || process.argv[2] || '').trim();
  const repo = String(process.env.GITHUB_REPOSITORY || DEFAULT_RELEASE_REPO).trim();
  const stagingDir = path.resolve(process.env.RELEASE_STAGING_DIR || 'dist-release/staging');
  const outDir = path.resolve(process.env.RELEASE_META_DIR || 'dist-release/meta');
  const updateOrigin = String(process.env.FLUX_UPDATE_ORIGIN || 'https://www.hermesflux.com').trim();
  const minSupportedVersion = String(process.env.FLUX_MIN_SUPPORTED_VERSION || '0.1.0').trim();
  const notesFile = String(process.env.RELEASE_NOTES_FILE || '').trim();

  const aligned = verifyRepoVersionAlignment({ tag });
  const latestBase = `https://github.com/${repo}/releases/latest/download`;
  const [previousManifest, previousAltStoreSource] = await Promise.all([
    fetchPreviousJson(`${latestBase}/manifest.json`),
    fetchPreviousJson(`${latestBase}/altstore-source.json`),
  ]);

  let notesMarkdown = notesFile && fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : '';
  if (!notesMarkdown) {
    const genRes = spawnSync(
      'gh',
      ['api', `repos/${repo}/releases/generate-notes`, '-f', `tag_name=${aligned.tag}`, '--jq', '.body'],
      { encoding: 'utf8' },
    );
    if (genRes.status === 0 && typeof genRes.stdout === 'string' && genRes.stdout.trim()) {
      notesMarkdown = genRes.stdout.trim();
    }
  }
  const generated = generateReleaseOutputs({
    stagingDir,
    outDir,
    version: aligned.version,
    repo,
    minSupportedVersion,
    updateOrigin,
    notesMarkdown,
    previousManifest,
    previousAltStoreSource,
  });

  // 合并二进制文件（不含未重写的 yml）与生成的元数据文件到统一上传列表
  const uploadFiles = [];
  for (const entry of collectStagingFiles(stagingDir)) {
    if (!/^latest.*\.yml$/i.test(entry.name)) {
      uploadFiles.push(entry.filePath);
    }
  }
  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (entry.isFile()) {
      uploadFiles.push(path.join(outDir, entry.name));
    }
  }

  // 检查 Release 是否已存在，不存在则先建 Draft
  const viewRes = spawnSync('gh', ['release', 'view', aligned.tag, '--repo', repo], { encoding: 'utf8' });
  if (viewRes.status !== 0) {
    runGh([
      'release',
      'create',
      aligned.tag,
      '--repo',
      repo,
      '--title',
      `Hermes Flux ${aligned.tag}`,
      '--draft',
      '--generate-notes',
    ]);
  }

  runGh(['release', 'upload', aligned.tag, ...uploadFiles, '--repo', repo, '--clobber']);

  const assetsRaw = runGh(['release', 'view', aligned.tag, '--repo', repo, '--json', 'assets']);
  const assetsJson = JSON.parse(assetsRaw);
  const uploadedCount = Array.isArray(assetsJson?.assets) ? assetsJson.assets.length : 0;
  if (uploadedCount < uploadFiles.length) {
    throw new Error(`Uploaded asset count mismatch: expected >= ${uploadFiles.length}, got ${uploadedCount}`);
  }

  const prerelease = isPrereleaseTag(aligned.tag);
  if (prerelease) {
    runGh(['release', 'edit', aligned.tag, '--repo', repo, '--draft=false', '--prerelease', '--latest=false']);
    console.log(
      `✔ Published pre-release ${aligned.tag} (${generated.artifactCount} artifacts). Skipped latest/site sync.`,
    );
    return;
  }

  runGh(['release', 'edit', aligned.tag, '--repo', repo, '--draft=false']);
  const propagated = await waitForLatestTag(repo, aligned.tag);
  if (!propagated) {
    console.warn(`! Warning: GitHub releases/latest did not reflect ${aligned.tag} within timeout`);
  }

  const hookResult = await triggerCloudflareDeployHook();
  console.log(
    `✔ Published ${aligned.tag} (${generated.artifactCount} artifacts). Site hook: ${
      hookResult.skipped ? 'skipped' : `HTTP ${hookResult.status}`
    }`,
  );
}

main().catch((err) => {
  console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

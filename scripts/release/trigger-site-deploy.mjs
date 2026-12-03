#!/usr/bin/env node
/**
 * 触发 Cloudflare Pages Deploy Hook，通知独立私库 `hermes-flux-site` 重建并同步最新 Release。
 */

import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 调用 Cloudflare Pages Deploy Hook（带受限重试，未配置时优雅跳过）。 */
export async function triggerCloudflareDeployHook({
  hookUrl = process.env.WEBSITE_DEPLOY_HOOK || '',
  fetchImpl = fetch,
  maxAttempts = 3,
  retryDelayMs = 1500,
} = {}) {
  const trimmed = String(hookUrl || '').trim();
  if (!trimmed) {
    return { triggered: false, skipped: true, reason: 'WEBSITE_DEPLOY_HOOK not configured' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
    // gate-degrade: 非法 Hook URL 直接报错阻断
  } catch {
    throw new Error('WEBSITE_DEPLOY_HOOK is not a valid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('WEBSITE_DEPLOY_HOOK must use https://');
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchImpl(trimmed, { method: 'POST' });
      if (res.ok) {
        return { triggered: true, skipped: false, status: res.status, attempts: attempt };
      }
      lastError = new Error(`Deploy Hook returned HTTP ${res.status}`);
      // gate-degrade: 网络或瞬时 5xx 失败时按上限重试
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
    if (attempt < maxAttempts && retryDelayMs > 0) {
      await sleep(retryDelayMs);
    }
  }

  throw lastError ?? new Error('Failed to trigger Cloudflare Deploy Hook');
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  if (!fs.existsSync(entry)) return false;
  return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
}

if (isMainEntry()) {
  triggerCloudflareDeployHook()
    .then((res) => {
      if (res.skipped) {
        console.log(`ℹ Skip website deploy hook: ${res.reason}`);
      } else {
        console.log(`✔ Triggered Cloudflare Pages deploy hook (HTTP ${res.status})`);
      }
    })
    .catch((err) => {
      console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}

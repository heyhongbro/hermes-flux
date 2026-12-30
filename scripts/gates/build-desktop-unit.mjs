#!/usr/bin/env node
/**
 * 桌面单测模块定向极速构建器（Desktop Unit-Module Builder for Stryker）
 *
 * 【设计意图 (Why)】
 *   Stryker 变异测试在隔离沙箱 `.stryker-tmp/sandbox-*` 中只链接仓库根 `node_modules`，
 *   不复制 `packages/ui/node_modules`（`@tailwindcss/cli` 所在目录），且 `dist/**` 被忽略。
 *   桌面单测只导入 esbuild 编译出的单个 `.mjs` 模块，无需重新编译 core/ui、Tailwind CSS
 *   与全量渲染 bundle。本脚本按传入的相对源码路径，仅构建目标 `.mjs`（~80ms），
 *   让桌面领域变异测试可在 Stryker 沙箱中稳定、快速运行。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 若直接以 `npm run build` 作为桌面领域 `buildCommand`，在 Stryker 沙箱中会因找不到
 *      `packages/ui/node_modules/@tailwindcss/cli` 而全军覆没；
 *   2. 必须与 `packages/desktop/scripts/build.mjs` 保持一致的 esbuild 参数
 *      （`platform: 'node'`, `target: 'node20'`, `format: 'esm'`,
 *      `external: ['@hermes-flux/core', '@hermes-flux/ui']`），严禁把 React CJS 依赖打入 ESM。
 *
 * 【约束与规则 (Rules)】
 *   支持 `src/.../*.ts`（编译为 ESM `dist/.../*.mjs`）以及显式映射
 *   `src/.../*.ts=dist/.../*.cjs|js`（用于 `dist/main/ipc.cjs`、`dist/main/index.js`、
 *   `dist/preload/index.js` 等 CJS 产物），与正式构建产物路径严格一致。
 */

import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const DESKTOP_ROOT = path.resolve(HERE, '../../packages/desktop');

function resolveMobileBuildDefines() {
  const pkgPath = path.join(REPO_ROOT, 'package.json');
  const rawPkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : {};
  const version = String(rawPkg.version || '0.1.0').trim().replace(/^v/, '');
  const gitRes = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const sha = (gitRes.stdout || '').trim();
  const buildId = gitRes.status === 0 && /^[0-9a-f]{4,16}$/i.test(sha) ? sha : 'dev';
  return {
    __HERMES_APP_VERSION__: JSON.stringify(version),
    __HERMES_BUILD_ID__: JSON.stringify(buildId),
  };
}

async function buildMobileBridge() {
  const entryPoint = path.join(REPO_ROOT, 'packages/mobile/src/capacitor-bridge.ts');
  const outMjs = path.join(REPO_ROOT, 'packages/mobile/dist/capacitor-bridge.mjs');
  const outJs = path.join(REPO_ROOT, 'packages/mobile/dist/capacitor-bridge.js');
  if (!fs.existsSync(entryPoint)) {
    throw new Error(`[build-desktop-unit] 源文件不存在: ${entryPoint}`);
  }
  fs.mkdirSync(path.dirname(outMjs), { recursive: true });
  const define = resolveMobileBuildDefines();
  await Promise.all([
    esbuild.build({
      entryPoints: [entryPoint],
      outfile: outMjs,
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'esm',
      external: ['@capacitor/*'],
      sourcemap: true,
      define,
    }),
    esbuild.build({
      entryPoints: [entryPoint],
      outfile: outJs,
      bundle: true,
      platform: 'browser',
      target: 'es2022',
      format: 'iife',
      minify: false,
      sourcemap: true,
      nodePaths: [path.join(REPO_ROOT, 'packages/mobile/node_modules'), path.join(REPO_ROOT, 'node_modules')],
      define,
    }),
  ]);
}

async function main() {
  const targets = process.argv.slice(2).filter(Boolean);
  if (targets.length === 0) {
    console.error('[build-desktop-unit] 请提供至少一个相对 packages/desktop 的 src/*.ts 路径');
    process.exit(1);
  }

  for (const rawArg of targets) {
    if (rawArg === '--mobile-bridge') {
      await buildMobileBridge();
      continue;
    }
    const eqIndex = rawArg.indexOf('=');
    const relSrc = eqIndex >= 0 ? rawArg.slice(0, eqIndex) : rawArg;
    const explicitOut = eqIndex >= 0 ? rawArg.slice(eqIndex + 1) : null;
    const normalized = relSrc.replaceAll('\\', '/');
    if (!normalized.startsWith('src/') || !normalized.endsWith('.ts')) {
      throw new Error(`[build-desktop-unit] 非法路径 "${rawArg}"，源码必须形如 src/.../*.ts`);
    }
    const entryPoint = path.join(DESKTOP_ROOT, normalized);
    if (!fs.existsSync(entryPoint)) {
      throw new Error(`[build-desktop-unit] 源文件不存在: ${entryPoint}`);
    }
    const relOut = explicitOut
      ? explicitOut.replaceAll('\\', '/')
      : normalized.replace(/^src\//, 'dist/').replace(/\.ts$/, '.mjs');
    if (!relOut.startsWith('dist/') || !/\.(?:mjs|cjs|js)$/.test(relOut)) {
      throw new Error(`[build-desktop-unit] 非法输出路径 "${rawArg}"，产物必须形如 dist/.../*.{mjs,cjs,js}`);
    }
    const isCjs = relOut.endsWith('.cjs') || relOut.endsWith('.js');
    const outFile = path.join(DESKTOP_ROOT, relOut);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });

    await esbuild.build({
      entryPoints: [entryPoint],
      outfile: outFile,
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: isCjs ? 'cjs' : 'esm',
      external: isCjs ? ['electron'] : ['@hermes-flux/core', '@hermes-flux/ui'],
      sourcemap: true,
    });
  }
}

main().catch((err) => {
  console.error('[build-desktop-unit] Build failed:', err);
  process.exit(1);
});

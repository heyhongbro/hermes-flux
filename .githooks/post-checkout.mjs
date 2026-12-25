#!/usr/bin/env node
/**
 * post-checkout 钩子：linked worktree 自动通过 NTFS 硬链接共享 node_modules。
 *
 * 设计意图 (Why):
 *   1. npm 仅缓存下载包而不共享解压副本，每个 worktree 独立 `npm ci` 会重复占用
 *      0.35–0.7 GB（含 Electron 二进制），且反复拉慢 Agent 创建工作树的速度；
 *   2. Windows Git 2.45.2 的 `git worktree remove --force` 会穿透 NTFS Junction
 *      误删主仓目标文件，因此本钩子严禁将第三方依赖 Junction 指向主仓，而是采用
 *      **按盘符隔离的硬链接 Store**：
 *      - 同盘（如都在 D:）：直接将主仓 `node_modules` 硬链接到 worktree（0 MB 额外空间）；
 *      - 跨盘（如主仓 D:、worktree C:）：在 worktree 所在盘符的用户缓存目录按
 *        `package-lock.json` SHA-256 维护唯一一份快照，后续所有 worktree 全部硬链接
 *        复用该快照（每个新 worktree 0 MB 额外空间）；
 *      - workspace 包（如 `@hermes-flux/*`）仍通过 Junction/Symlink 指向当前 worktree
 *        自己的 `packages/*`（位于 worktree 内部，删除时绝不影响主仓或缓存 Store）；
 *   3. 当 `package-lock.json` 与主仓不一致时自动跳过并提示按需执行 `npm ci`；
 *      任何异常均回滚半成品并退出 0，绝不阻断 Git 操作。
 *
 * 可通过环境变量 `HERMES_SKIP_WORKTREE_DEPS=1` 临时禁用。
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const C = {
  reset: '\u001b[0m',
  dim: '\u001b[2m',
  yellow: '\u001b[33m',
  green: '\u001b[32m',
};

const STORE_DIR_NAME = 'hermes-flux-worktree-deps';
const NPM_TEMP_DIR_RE = /^\..+-[A-Za-z0-9]{8}$/;
const STALE_TMP_MS = 10 * 60 * 1000;
const LINK_CONCURRENCY = 64;

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function existsLstat(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    // gate-degrade: lstat fails when path does not exist
    return false;
  }
}

function safeRealpath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    // gate-degrade: fallback to normalized absolute path if target cannot be realpath'd
    return path.resolve(targetPath);
  }
}

function findMainRoot(worktreeRoot, gitCommonDirReal) {
  if (path.basename(gitCommonDirReal) === '.git') {
    return path.dirname(gitCommonDirReal);
  }
  const listOut = git(worktreeRoot, ['worktree', 'list', '--porcelain']);
  for (const line of listOut.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      return path.resolve(line.slice('worktree '.length).trim());
    }
  }
  return null;
}

function discoverWorkspaces(worktreeRoot) {
  const pkgMap = new Map();
  const rootManifestPath = path.join(worktreeRoot, 'package.json');
  if (!fs.existsSync(rootManifestPath)) {
    return pkgMap;
  }

  let rootManifest;
  try {
    rootManifest = JSON.parse(fs.readFileSync(rootManifestPath, 'utf8'));
  } catch (err) {
    console.warn(`${C.yellow}[post-checkout] 无法解析 package.json：${err.message}${C.reset}`);
    return pkgMap;
  }

  const patterns = Array.isArray(rootManifest.workspaces)
    ? rootManifest.workspaces
    : Array.isArray(rootManifest.workspaces?.packages)
      ? rootManifest.workspaces.packages
      : [];

  const registerDir = (wsDir) => {
    const wsManifestPath = path.join(wsDir, 'package.json');
    if (!fs.existsSync(wsManifestPath)) return;
    let wsManifest;
    try {
      wsManifest = JSON.parse(fs.readFileSync(wsManifestPath, 'utf8'));
    } catch {
      // gate-degrade: skip unreadable workspace manifest
      return;
    }
    if (typeof wsManifest.name !== 'string' || wsManifest.name.length === 0) return;
    pkgMap.set(wsManifest.name, wsDir);
  };

  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || pattern.length === 0) continue;
    const normalized = pattern.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normalized.endsWith('/*')) {
      const parentDir = path.join(worktreeRoot, normalized.slice(0, -2));
      if (!fs.existsSync(parentDir)) continue;
      for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          registerDir(path.join(parentDir, entry.name));
        }
      }
    } else {
      const directDir = path.join(worktreeRoot, normalized);
      if (fs.existsSync(directDir) && fs.statSync(directDir).isDirectory()) {
        registerDir(directDir);
      }
    }
  }

  return pkgMap;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function volumeRoot(p) {
  return path.parse(path.resolve(p)).root.toLowerCase();
}

function resolveStoreParent(worktreeRoot) {
  const wtVol = volumeRoot(worktreeRoot);
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData && volumeRoot(localAppData) === wtVol) {
    return path.join(localAppData, STORE_DIR_NAME);
  }
  return path.join(path.parse(path.resolve(worktreeRoot)).root, `.${STORE_DIR_NAME}`);
}

function shouldSkipEntry(relPosix, name, isRoot, workspaceNames) {
  if (isRoot && name.startsWith('.') && name !== '.bin') return true;
  if (NPM_TEMP_DIR_RE.test(name)) return true;
  if (workspaceNames.has(relPosix)) return true;
  return false;
}

async function runPool(items, concurrency, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      await worker(items[current]);
    }
  });
  await Promise.all(runners);
}

async function collectTree(srcRoot, workspaceNames) {
  const dirs = [];
  const files = [];
  const symlinks = [];

  const walk = async (srcDir, relBase, isRoot) => {
    const entries = await fs.promises.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      const relPosix = relBase ? `${relBase}/${name}` : name;
      if (shouldSkipEntry(relPosix, name, isRoot, workspaceNames)) continue;

      const srcPath = path.join(srcDir, name);
      if (entry.isSymbolicLink()) {
        symlinks.push({ srcPath, relPosix });
      } else if (entry.isDirectory()) {
        dirs.push(relPosix);
        await walk(srcPath, relPosix, false);
      } else if (entry.isFile()) {
        files.push({ srcPath, relPosix });
      }
    }
  };

  await walk(srcRoot, '', true);
  return { dirs, files, symlinks };
}

async function populateTree(srcRoot, destRoot, workspaceNames, mode) {
  const { dirs, files, symlinks } = await collectTree(srcRoot, workspaceNames);

  await fs.promises.mkdir(destRoot, { recursive: true });
  for (const relPosix of dirs) {
    await fs.promises.mkdir(path.join(destRoot, ...relPosix.split('/')), { recursive: true });
  }

  await runPool(files, LINK_CONCURRENCY, async ({ srcPath, relPosix }) => {
    const destPath = path.join(destRoot, ...relPosix.split('/'));
    if (mode === 'link') {
      await fs.promises.link(srcPath, destPath);
    } else {
      await fs.promises.copyFile(srcPath, destPath);
    }
  });

  for (const { srcPath, relPosix } of symlinks) {
    const destPath = path.join(destRoot, ...relPosix.split('/'));
    const target = await fs.promises.readlink(srcPath);
    const stat = await fs.promises.stat(srcPath).catch(() => null);
    const linkType = process.platform === 'win32'
      ? (stat?.isDirectory() ? 'junction' : 'file')
      : undefined;
    await fs.promises.symlink(target, destPath, linkType);
  }

  return files.length;
}

function pruneStaleStores(storeParent, activeHash) {
  if (!fs.existsSync(storeParent)) return;
  const now = Date.now();
  for (const entry of fs.readdirSync(storeParent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === activeHash) continue;
    const full = path.join(storeParent, entry.name);
    if (entry.name.includes('.tmp.')) {
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs < STALE_TMP_MS) continue;
      } catch {
        // gate-degrade: skip entry if stat fails during concurrent cleanup
        continue;
      }
    }
    try {
      fs.rmSync(full, { recursive: true, force: true });
    } catch (err) {
      console.warn(`${C.yellow}[post-checkout] 清理旧依赖缓存 ${entry.name} 失败：${err.message}${C.reset}`);
    }
  }
}

async function ensureCrossVolumeStore(mainNodeModules, storeParent, lockHash16, workspaceNames) {
  const storeDir = path.join(storeParent, lockHash16);
  if (fs.existsSync(path.join(storeDir, '.bin'))) {
    return { storeDir, seeded: false };
  }

  fs.mkdirSync(storeParent, { recursive: true });
  const tmpDir = path.join(storeParent, `${lockHash16}.tmp.${process.pid}.${Date.now()}`);
  try {
    await populateTree(mainNodeModules, tmpDir, workspaceNames, 'copy');
    try {
      fs.renameSync(tmpDir, storeDir);
    } catch (err) {
      if (err && (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'ENOTEMPTY') && fs.existsSync(storeDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        return { storeDir, seeded: false };
      }
      throw err;
    }
    pruneStaleStores(storeParent, lockHash16);
    return { storeDir, seeded: true };
  } catch (err) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (rmErr) {
      console.warn(`${C.yellow}[post-checkout] 清理临时缓存失败：${rmErr.message}${C.reset}`);
    }
    throw err;
  }
}

function isNonEmptyDir(dirPath) {
  try {
    return fs.readdirSync(dirPath).length > 0;
  } catch {
    // gate-degrade: directory missing or unreadable
    return false;
  }
}

async function main() {
  if (process.env.HERMES_SKIP_WORKTREE_DEPS === '1') return;

  const [, , branchFlag] = process.argv.slice(2);
  if (branchFlag === '0') return;

  const worktreeRoot = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  const gitDirRaw = git(worktreeRoot, ['rev-parse', '--git-dir']);
  const gitCommonDirRaw = git(worktreeRoot, ['rev-parse', '--git-common-dir']);

  const gitDirReal = safeRealpath(path.resolve(worktreeRoot, gitDirRaw));
  const gitCommonDirReal = safeRealpath(path.resolve(worktreeRoot, gitCommonDirRaw));
  if (gitDirReal === gitCommonDirReal) return;

  const worktreeNodeModules = path.join(worktreeRoot, 'node_modules');
  if (existsLstat(worktreeNodeModules)) return;

  const mainRoot = findMainRoot(worktreeRoot, gitCommonDirReal);
  if (!mainRoot) return;

  const mainNodeModules = path.join(mainRoot, 'node_modules');
  if (!fs.existsSync(mainNodeModules) || !isNonEmptyDir(path.join(mainNodeModules, '.bin'))) {
    console.log(`${C.dim}[post-checkout] 主仓 node_modules 不完整或缺少 .bin，跳过自动共享${C.reset}`);
    return;
  }

  const mainLockPath = path.join(mainRoot, 'package-lock.json');
  const wtLockPath = path.join(worktreeRoot, 'package-lock.json');
  if (!fs.existsSync(mainLockPath) || !fs.existsSync(wtLockPath)) {
    console.log(`${C.yellow}[post-checkout] 缺少 package-lock.json，跳过自动共享 node_modules，请按需运行 npm ci${C.reset}`);
    return;
  }
  const mainLockHash = sha256(fs.readFileSync(mainLockPath));
  const wtLockHash = sha256(fs.readFileSync(wtLockPath));
  if (mainLockHash !== wtLockHash) {
    console.log(`${C.yellow}[post-checkout] package-lock.json 与主仓不一致，跳过自动共享 node_modules，请按需运行 npm ci${C.reset}`);
    return;
  }

  const startedAt = Date.now();
  const lockHash16 = mainLockHash.slice(0, 16);
  const pkgMap = discoverWorkspaces(worktreeRoot);
  const workspaceNames = new Set(pkgMap.keys());
  const sameVolume = volumeRoot(worktreeRoot) === volumeRoot(mainRoot);

  let sourceDir = mainNodeModules;
  let modeLabel = '同盘硬链接';

  try {
    if (!sameVolume) {
      const storeParent = resolveStoreParent(worktreeRoot);
      const wtVolLabel = path.parse(path.resolve(worktreeRoot)).root.replace(/\\$/, '');
      const { storeDir, seeded } = await ensureCrossVolumeStore(
        mainNodeModules,
        storeParent,
        lockHash16,
        workspaceNames
      );
      sourceDir = storeDir;
      modeLabel = seeded ? `${wtVolLabel}缓存硬链接(首次构建)` : `${wtVolLabel}缓存硬链接(复用缓存)`;
    }

    const fileCount = await populateTree(sourceDir, worktreeNodeModules, workspaceNames, 'link');

    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    for (const [pkgName, wsDir] of pkgMap) {
      const wtPkgPath = path.join(worktreeNodeModules, ...pkgName.split('/'));
      fs.mkdirSync(path.dirname(wtPkgPath), { recursive: true });
      fs.symlinkSync(wsDir, wtPkgPath, linkType);
    }

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `${C.green}[post-checkout] 已共享主仓依赖 [${modeLabel}]（${fileCount} 个硬链接文件 + ${pkgMap.size} 个本地 workspace 链接，${elapsedSec}s）${C.reset}`
    );
  } catch (err) {
    try {
      fs.rmSync(worktreeNodeModules, { recursive: true, force: true });
    } catch (rmErr) {
      console.warn(`${C.yellow}[post-checkout] 清理半成品 node_modules 失败：${rmErr.message}${C.reset}`);
    }
    console.warn(`${C.yellow}[post-checkout] 自动共享 node_modules 失败，已回滚：${err.message}${C.reset}`);
  }
}

main().catch((err) => {
  console.warn(`${C.yellow}[post-checkout] 钩子异常已忽略：${err.message}${C.reset}`);
});

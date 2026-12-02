/**
 * 预览入口文档路径消解与根作用域判定 (packages/core/src/fs/previewDocumentPath.ts)
 *
 * 【设计意图 (Why)】
 *   网关、工具输出或 Markdown 链接常将文档简写为 `/index.html`、`C:/index.html`、`~/a.png` 或 `./a.png`；
 *   若直接把 `/index.html` 当作绝对路径传给预览协议，文档基准目录会退化为根 `/`（全盘越权且相对图片 404）。
 *   本模块作为纯路径消解单一真值源，在进入文件读取与协议注册前完成确定性消解：
 *   1. 已知绝对路径集合 (`knownAbsolutePaths`) 唯一后缀匹配永远优先于 `cwd` 拼接；
 *   2. 多义或无可靠基准路径时显式返回 `unresolved`，绝不猜测或降级放行；
 *   3. 严格拦截系统敏感目录与 `..` 越界穿越。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / Node `fs` 依赖，保持 `@hermes-flux/core` 纯净跨端；
 *   - 严禁返回未受作用域约束的根路径作为可预览入口。
 */

import { normalizeWorkspacePath } from './fileTreeService.js';
import {
  hasPreviewEnvSecretSegment,
  isPathWithinScope,
  isPreviewSystemSensitivePath,
  resolveDocumentDir,
  resolveEffectivePreviewScopeRoot,
} from './previewResourceResolver.js';

export interface ResolveDocumentPreviewWorkspaceRootInput {
  docPath: string;
  sessionWorkspaceRoot?: string;
  projectRoots?: readonly string[];
  profileDefaultCwd?: string;
}

const PREVIEW_CONTAINER_DIR_NAMES = new Set([
  'projects',
  'project',
  'workspaces',
  'workspace',
  'repos',
  'repo',
  'profiles',
  'bots',
  'skills',
  'sites',
  'apps',
]);

export type PreviewDocPathResolution =
  | { kind: 'url'; url: string }
  | { kind: 'absolute'; path: string }
  | { kind: 'resolved'; path: string; via: 'knownAbs' | 'cwd' | 'workspace' }
  | { kind: 'unresolved'; raw: string; reason: string; candidates?: string[] };

export interface ResolvePreviewDocumentPathOptions {
  cwd?: string;
  workspaceRoot?: string;
  knownAbsolutePaths?: readonly string[];
  homeDir?: string;
}

export type KnownAbsolutePathMatch =
  | { kind: 'unique'; path: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'none' };

const PROTOCOL_URL_RE = /^(?:https?:\/\/|data:|blob:|hermes-[a-z0-9-]+:\/\/)/i;
const WINDOWS_DRIVE_ABS_RE = /^[A-Za-z]:\//;
const WINDOWS_DRIVE_SINGLE_SEG_RE = /^[A-Za-z]:\/[^/]*$/;

const POSIX_WHITELIST_ROOTS = new Set([
  '/opt',
  '/home',
  '/Users',
  '/tmp',
  '/var',
  '/srv',
  '/data',
  '/mnt',
  '/Volumes',
  '/workspace',
  '/workspaces',
  '/projects',
  '/app',
  '/ext',
  '/out',
  '/repo',
  '/ws',
  '/ws-root',
]);

function normalizeDriveCase(p: string): string {
  return WINDOWS_DRIVE_ABS_RE.test(p) ? `${p[0].toLowerCase()}${p.slice(1)}` : p;
}

function isAbsolutePosixOrDrive(p: string): boolean {
  return p.startsWith('/') || WINDOWS_DRIVE_ABS_RE.test(p);
}

function hasWhitelistedPosixRoot(posixPath: string): boolean {
  const firstSeg = posixPath.split('/').filter(Boolean)[0];
  if (!firstSeg) return false;
  return POSIX_WHITELIST_ROOTS.has(`/${firstSeg}`);
}

/**
 * 判断规范化后的目录是否退化为文件系统根 (`/` 或 `C:/`)。
 */
export function isRootScopeDir(dir: string): boolean {
  const norm = normalizeWorkspacePath(dir);
  return norm === '/' || /^[A-Za-z]:\/$/.test(norm);
}

/**
 * 判断预览入口文档是否落入未受工作区覆盖的根作用域。
 */
export function isRootScopePreviewEntry(entryPath: string, workspaceRoot?: string): boolean {
  const clean = (entryPath || '').split(/[?#]/)[0].trim();
  if (!clean || clean.includes('\0')) return false;
  const normEntry = normalizeWorkspacePath(clean);
  if (!normEntry) return false;
  const docDir = resolveDocumentDir(normEntry);
  if (!isRootScopeDir(docDir)) return false;

  const rawWs = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : '';
  if (rawWs && !rawWs.includes('\0') && !hasPreviewEnvSecretSegment(rawWs)) {
    const normWs = normalizeWorkspacePath(rawWs).replace(/\/+$/, '');
    if (normWs && !isPreviewSystemSensitivePath(normWs) && isPathWithinScope(normWs, normEntry)) {
      return false;
    }
  }
  return true;
}

/**
 * 在已知绝对路径集合中执行唯一文件名/相对后缀匹配；多义时返回 `ambiguous`，绝不猜测。
 */
export function matchUniqueKnownAbsolutePath(
  candidateSuffix: string,
  knownAbsolutePaths: readonly string[] = [],
): KnownAbsolutePathMatch {
  const cleaned = String(candidateSuffix || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || hasPreviewEnvSecretSegment(cleaned)) {
    return { kind: 'none' };
  }
  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '..' || seg === '.')) {
    return { kind: 'none' };
  }
  const needle = segments.join('/');
  const cmpNeedle = normalizeDriveCase(needle);

  const uniqueKnown: string[] = [];
  const seenCompare = new Set<string>();
  for (const rawKnown of knownAbsolutePaths) {
    if (typeof rawKnown !== 'string') continue;
    const normKnown = normalizeWorkspacePath(rawKnown.split(/[?#]/)[0]);
    if (!normKnown || !isAbsolutePosixOrDrive(normKnown)) continue;
    if (isRootScopeDir(resolveDocumentDir(normKnown))) continue;
    if (isPreviewSystemSensitivePath(normKnown) || hasPreviewEnvSecretSegment(normKnown)) continue;
    const cmpKey = normalizeDriveCase(normKnown);
    if (seenCompare.has(cmpKey)) continue;
    seenCompare.add(cmpKey);
    uniqueKnown.push(normKnown);
  }

  const hits: string[] = [];
  for (const known of uniqueKnown) {
    const cmpKnown = normalizeDriveCase(known);
    if (cmpKnown === cmpNeedle || cmpKnown.endsWith(`/${cmpNeedle}`)) {
      hits.push(known);
    }
  }

  if (hits.length === 1) return { kind: 'unique', path: hits[0] };
  if (hits.length > 1) return { kind: 'ambiguous', candidates: hits.slice(0, 10) };
  return { kind: 'none' };
}

function normalizeValidBaseDir(rawBase: string | undefined): string {
  if (typeof rawBase !== 'string') return '';
  const trimmed = rawBase.trim();
  if (!trimmed || trimmed.includes('\0') || hasPreviewEnvSecretSegment(trimmed)) return '';
  const norm = normalizeWorkspacePath(trimmed).replace(/\/+$/, '');
  if (!norm || !isAbsolutePosixOrDrive(norm)) return '';
  if (isRootScopeDir(norm) || isPreviewSystemSensitivePath(norm)) return '';
  return norm;
}

function joinUnderBoundedBase(
  baseDir: string,
  relPath: string,
  boundaryDir: string,
): string | null {
  const relClean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!relClean) return null;
  const joined = normalizeWorkspacePath(`${baseDir}/${relClean}`);
  if (!joined || hasPreviewEnvSecretSegment(joined) || isPreviewSystemSensitivePath(joined)) {
    return null;
  }
  if (!isPathWithinScope(boundaryDir, joined)) {
    return null;
  }
  return joined;
}

function resolveCandidateStep5(
  raw: string,
  needleForKnownAndBase: string,
  options: ResolvePreviewDocumentPathOptions,
  allowBaseFallback: boolean,
): PreviewDocPathResolution {
  const knownPaths = options.knownAbsolutePaths ?? [];
  if (knownPaths.length > 0) {
    const knownMatch = matchUniqueKnownAbsolutePath(needleForKnownAndBase, knownPaths);
    if (knownMatch.kind === 'unique') {
      return { kind: 'resolved', path: knownMatch.path, via: 'knownAbs' };
    }
    if (knownMatch.kind === 'ambiguous') {
      return { kind: 'unresolved', raw, reason: 'ambiguous_known_path', candidates: knownMatch.candidates };
    }
  }

  if (!allowBaseFallback) {
    return { kind: 'unresolved', raw, reason: 'missing_home_dir' };
  }

  const normWs = normalizeValidBaseDir(options.workspaceRoot);
  const normCwd = normalizeValidBaseDir(options.cwd);

  if (normCwd) {
    const cwdBoundary = normWs && isPathWithinScope(normWs, normCwd) ? normWs : normCwd;
    const joinedCwd = joinUnderBoundedBase(normCwd, needleForKnownAndBase, cwdBoundary);
    if (joinedCwd) {
      return { kind: 'resolved', path: joinedCwd, via: 'cwd' };
    }
    return { kind: 'unresolved', raw, reason: 'path_escapes_scope' };
  }

  if (normWs) {
    const joinedWs = joinUnderBoundedBase(normWs, needleForKnownAndBase, normWs);
    if (joinedWs) {
      return { kind: 'resolved', path: joinedWs, via: 'workspace' };
    }
    return { kind: 'unresolved', raw, reason: 'path_escapes_scope' };
  }

  return { kind: 'unresolved', raw, reason: 'missing_base' };
}

/**
 * 按固定优先级消解预览入口文档路径：
 *   协议 URL → `~/` → Windows 盘符绝对路径 → POSIX 绝对路径 → knownAbs 唯一匹配 → `cwd` → `workspaceRoot` → `unresolved`。
 */
export function resolvePreviewDocumentPath(
  rawPath: string,
  options: ResolvePreviewDocumentPathOptions = {},
): PreviewDocPathResolution {
  const raw = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!raw || raw.includes('\0') || hasPreviewEnvSecretSegment(raw)) {
    return { kind: 'unresolved', raw: typeof rawPath === 'string' ? rawPath : '', reason: 'empty_or_invalid' };
  }

  // 1. 协议 URL（http/https/data/blob/hermes-*）原样直通
  if (PROTOCOL_URL_RE.test(raw)) {
    return { kind: 'url', url: raw };
  }

  // 2. 波浪线路径 ~/x：仅在提供显式 homeDir 时展开，否则只允许 knownAbs 唯一命中
  const slashNormalizedRaw = raw.replace(/\\/g, '/');
  if (slashNormalizedRaw === '~' || slashNormalizedRaw.startsWith('~/')) {
    const relAfterTilde = slashNormalizedRaw.slice(2).replace(/^\/+/, '');
    if (!relAfterTilde) {
      return { kind: 'unresolved', raw, reason: 'empty_home_target' };
    }
    const normHome = normalizeValidBaseDir(options.homeDir);
    if (normHome) {
      const joinedHome = joinUnderBoundedBase(normHome, relAfterTilde, normHome);
      if (joinedHome) {
        return { kind: 'resolved', path: joinedHome, via: 'cwd' };
      }
      return { kind: 'unresolved', raw, reason: 'path_escapes_scope' };
    }
    return resolveCandidateStep5(raw, relAfterTilde, options, false);
  }

  const norm = normalizeWorkspacePath(raw);
  if (!norm) {
    return { kind: 'unresolved', raw, reason: 'empty_or_invalid' };
  }

  // 3. Windows 盘符绝对路径：C:/a/b 直接放行；盘符根单段 C:/index.html 转第 5 步消解
  if (WINDOWS_DRIVE_ABS_RE.test(norm)) {
    if (isPreviewSystemSensitivePath(norm)) {
      return { kind: 'unresolved', raw, reason: 'sensitive_path' };
    }
    if (WINDOWS_DRIVE_SINGLE_SEG_RE.test(norm)) {
      const singleName = norm.replace(/^[A-Za-z]:\//, '');
      if (!singleName) {
        return { kind: 'unresolved', raw, reason: 'root_path' };
      }
      return resolveCandidateStep5(raw, singleName, options, true);
    }
    return { kind: 'absolute', path: norm };
  }

  // 4. POSIX 绝对路径
  if (norm.startsWith('/')) {
    if (norm === '/') {
      return { kind: 'unresolved', raw, reason: 'root_path' };
    }
    if (isPreviewSystemSensitivePath(norm)) {
      return { kind: 'unresolved', raw, reason: 'sensitive_path' };
    }
    const segments = norm.split('/').filter(Boolean);
    const normWsRaw = typeof options.workspaceRoot === 'string' ? normalizeWorkspacePath(options.workspaceRoot).replace(/\/+$/, '') : '';
    if (segments.length >= 2) {
      if (
        (normWsRaw === '/' || (normWsRaw && !isPreviewSystemSensitivePath(normWsRaw) && isPathWithinScope(normWsRaw, norm))) ||
        hasWhitelistedPosixRoot(norm)
      ) {
        return { kind: 'absolute', path: norm };
      }
    }
    return resolveCandidateStep5(raw, norm.slice(1), options, true);
  }

  // 5. 相对路径（./a、a、../a）走共用消解链
  return resolveCandidateStep5(raw, norm, options, true);
}

function resolvePathInherentContainerRoot(normDocDir: string): string {
  if (!normDocDir) return '';
  const winMatch = /^([A-Za-z]:\/)(.*)$/.exec(normDocDir);
  const isWin = Boolean(winMatch);
  const prefix = winMatch ? winMatch[1] : normDocDir.startsWith('/') ? '/' : '';
  if (!prefix) return '';
  const rest = winMatch ? winMatch[2] : normDocDir.slice(1);
  const segments = rest.split('/').filter(Boolean);
  const minContainerIdx = isWin ? 0 : 1;
  for (let idx = minContainerIdx; idx + 1 < segments.length; idx += 1) {
    if (!PREVIEW_CONTAINER_DIR_NAMES.has(segments[idx].toLowerCase())) continue;
    const candidate = `${prefix}${segments.slice(0, idx + 2).join('/')}`;
    const valid = normalizeValidBaseDir(candidate);
    if (valid && isPathWithinScope(valid, normDocDir)) {
      return valid;
    }
  }
  return '';
}

/**
 * 为已消解为物理绝对路径的预览文档确定有效工作区根作用域（严格按 P1 -> P2 -> 容器感知 P4 -> P4b 路径自含容器顺序，不做 P3 父目录外推）：
 *   P1: `sessionWorkspaceRoot` 包含文档目录；
 *   P2: `projectRoots` 中包含文档目录的最长（最具体）项目根目录；
 *   P4: `profileDefaultCwd`（`/api/fs/default-cwd?profile=...`）包含文档目录时按容器规则收敛；
 *   P4b: 文档路径自身包含已知容器目录（如 `<prefix>/profiles/<bot>`、`<prefix>/skills/<skill>`）时收敛到该容器成员根；
 *   其余回落 Mode B（锁定到文档自身目录；根作用域入口返回空串）。
 */
export function resolveDocumentPreviewWorkspaceRoot(
  input: ResolveDocumentPreviewWorkspaceRootInput,
): string {
  const cleanDoc = (typeof input.docPath === 'string' ? input.docPath : '').split(/[?#]/)[0].trim();
  if (!cleanDoc || cleanDoc.includes('\0') || hasPreviewEnvSecretSegment(cleanDoc)) {
    return '';
  }
  const normDoc = normalizeWorkspacePath(cleanDoc);
  if (!normDoc) return '';
  if (!isAbsolutePosixOrDrive(normDoc)) {
    return resolveEffectivePreviewScopeRoot(normDoc, input.sessionWorkspaceRoot);
  }
  const rawDocDir = resolveDocumentDir(normDoc);
  if (!rawDocDir || isRootScopeDir(rawDocDir)) {
    return '';
  }
  const normDocDir = normalizeWorkspacePath(rawDocDir).replace(/\/+$/, '');
  const normalizeContainingRoot = (rawBase: string | undefined): string => {
    const normRoot = normalizeValidBaseDir(rawBase);
    if (!normRoot || !normDocDir) return '';
    return isPathWithinScope(normRoot, normDocDir) ? normRoot : '';
  };

  // P1: 会话/工作区根直接包含文档
  const p1Root = normalizeContainingRoot(input.sessionWorkspaceRoot);
  if (p1Root) return p1Root;

  // P2: 归属项目根中最具体（最长）包含文档的目录
  let p2Root = '';
  for (const rawProject of input.projectRoots ?? []) {
    const candidate = normalizeContainingRoot(rawProject);
    if (candidate && candidate.length > p2Root.length) {
      p2Root = candidate;
    }
  }
  if (p2Root) return p2Root;

  // P4: profile 默认根（如 /opt/data）容器感知收敛（如 /opt/data/projects/mp-langchao）
  const p4Base = normalizeContainingRoot(input.profileDefaultCwd);
  if (p4Base) {
    const cmpBase = normalizeDriveCase(p4Base);
    const cmpDocDir = normalizeDriveCase(normDocDir);
    if (cmpDocDir.length > cmpBase.length && cmpDocDir.startsWith(`${cmpBase}/`)) {
      const relDir = normDocDir.slice(p4Base.length + 1);
      const relSegs = relDir.split('/').filter(Boolean);
      if (relSegs.length >= 2) {
        const depth = PREVIEW_CONTAINER_DIR_NAMES.has(relSegs[0].toLowerCase()) ? 2 : 1;
        if (relSegs.length >= depth) {
          return `${p4Base}/${relSegs.slice(0, depth).join('/')}`;
        }
      }
    }
    return p4Base;
  }

  // P4b: 路径自含已知容器根收敛（无需等待 /api/fs/default-cwd）
  const p4bRoot = resolvePathInherentContainerRoot(normDocDir);
  if (p4bRoot) return p4bRoot;

  return resolveEffectivePreviewScopeRoot(normDoc, input.sessionWorkspaceRoot);
}

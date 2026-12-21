import type { SaveFileItemOptions } from '@hermes-flux/core';

/**
 * 移动端 Capacitor 桥纯函数工具（软键盘高度计算、文件下载解析与导出文件名清理）。
 */

/**
 * 软键盘 CSS 避让高度求解输入。
 */
export interface KeyboardInsetResolutionInput {
  isNativeAndroid: boolean;
  reportedKeyboardHeight: number;
  baselineViewportHeight: number;
  currentViewportHeight: number;
  phase: 'willShow' | 'didShow';
}

/**
 * 根据宿主平台与原生视口收缩情况，计算前端应当注入的 `--keyboard-height` 像素值。
 *
 * 【设计意图 (Why)】
 *   Android 与 iOS 在 Capacitor 8 下的软键盘避让物理机制完全不同：
 *   1. iOS 配置了 `KeyboardResize.None`，WebView 尺寸在键盘弹出时保持不变，必须由 JS 注入
 *      `--keyboard-height` 将底部输入舱与抽屉整体上抬；
 *   2. Android 在 `adjustResize` 下，Capacitor 8 内置核心插件 `SystemBars` 会直接修改
 *      `decorView` 底部 padding（`imeInsets.bottom`）收缩整个 WebView。此时若再叠加非零
 *      `--keyboard-height`，输入舱会被双重叠加的键盘高度顶到屏幕最顶端。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 不可在 Android 上用 `reportedKeyboardHeight - actualShrink` 作为差值补偿：WebView < 140
 *      在三键导航栏机型上 `imeHeight` 含导航栏（~48px），`actualShrink` 不含导航栏，相减会
 *      多出 ~48px 悬空缝隙；只要原生视口已产生真实收缩（`actualShrink >= 32`）即应锁死为 0；
 *   2. Android 上 `keyboardWillShow` 往往先于布局收缩触发，必须返回 0 防止 1 帧跳顶闪烁，
 *      仅在 `didShow` 阶段发现 WebView 纹丝未动（老旧 ROM 失效）才回退注入 `reported`。
 *
 * 【约束与规则 (Rules)】
 *   - 任意非有限数或 `<= 0` 的高度一律收敛为 `0`；
 *   - `actualShrink >= 32` 或 `reported < 80`（浮动小键盘/快捷栏）在 Android 下恒返回 `0`。
 */
export function resolveCssKeyboardHeight(input: KeyboardInsetResolutionInput): number {
  const reported = Number.isFinite(input.reportedKeyboardHeight)
    ? Math.max(0, Math.round(input.reportedKeyboardHeight))
    : 0;
  if (reported === 0) return 0;
  if (!input.isNativeAndroid) return reported;
  if (input.phase === 'willShow') return 0;

  const hasValidViewport =
    Number.isFinite(input.baselineViewportHeight) &&
    input.baselineViewportHeight > 0 &&
    Number.isFinite(input.currentViewportHeight) &&
    input.currentViewportHeight > 0;
  if (!hasValidViewport) return 0;

  const actualShrink = input.baselineViewportHeight - input.currentViewportHeight;
  if (actualShrink >= 32 || reported < 80) {
    return 0;
  }
  return reported;
}

/**
 * 移动浏览器（无原生 Keyboard 插件时）通过 `window.visualViewport` 推算键盘遮挡高度。
 *
 * 【设计意图 (Why)】
 *   Mobile Web / PWA（尤其是 iOS Safari）不会收缩 `window.innerHeight`，仅缩小 `visualViewport.height`；
 *   Android Chrome 则已直接收缩 `innerHeight`，差值为 0。统一通过该函数兼容移动浏览器。
 *
 * 【防范的历史坑 (Pitfall)】
 *   移动浏览器地址栏收起/展开会造成 10~56px 的 `visualViewport` 高度微颤，若直接注入会触发输入舱抖动。
 *
 * 【约束与规则 (Rules)】
 *   - 仅当遮挡量 `>= 60px` 时才判定为软键盘弹起；低于阈值或非有限值一律返回 `0`。
 */
export function resolveVisualViewportKeyboardHeight(
  innerHeight: number,
  viewportHeight: number,
  viewportOffsetTop: number,
): number {
  if (
    !Number.isFinite(innerHeight) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(viewportOffsetTop)
  ) {
    return 0;
  }
  const occluded = Math.round(innerHeight - viewportHeight - viewportOffsetTop);
  return occluded >= 60 ? occluded : 0;
}

/** 清理文件名中的非法路径字符，保留中英文与扩展名。 */
export function sanitizeSaveFileName(rawName: string): string {
  const base = (rawName || '').split(/[\\/]/).pop()?.trim() || '';
  const cleaned = base.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '');
  return cleaned || 'download.txt';
}

/** 为批量导出/分享生成不重名的安全文件名列表。 */
export function dedupeBatchFileNames(rawNames: readonly string[]): string[] {
  const used = new Set<string>();
  return rawNames.map((rawName) => {
    const safe = sanitizeSaveFileName(rawName);
    const dotIdx = safe.lastIndexOf('.');
    const stem = dotIdx > 0 ? safe.slice(0, dotIdx) : safe;
    const ext = dotIdx > 0 ? safe.slice(dotIdx) : '';
    let candidate = safe;
    let seq = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${stem}-${seq}${ext}`;
      seq += 1;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export interface MobileFileWriteResolveDeps {
  readonly isRelayUrl: (rawUrl?: string) => boolean;
  readonly ensureRelayConnected: (urlOrOrigin: string) => Promise<{ ok: boolean; error?: string }>;
  readonly fetchWithTimeout: (url: string, init: RequestInit, timeoutMs: number) => Promise<Response>;
  readonly readLocalFileBase64: (path: string) => Promise<string>;
  readonly openExternal: (url: string) => Promise<void>;
  readonly describeError: (err: unknown, fallback: string) => string;
}

/**
 * 解析移动端文件保存/分享的数据源（支持 Relay 隧道鉴权下载、本地文件、blob:/data: URL），
 * 严禁在 Relay 虚拟域名失败时回退外跳系统浏览器。
 */
export async function resolveMobileFileWriteDataHelper(
  options: SaveFileItemOptions,
  allowExternalFallback: boolean,
  deps: MobileFileWriteResolveDeps,
): Promise<{ writeData: string; isRawBase64: boolean; externalRedirect?: string; error?: string }> {
  let writeData = options.content || '';
  let isRawBase64 = Boolean(options.isBase64);

  if (options.remoteUrl) {
    let isSafeHttp = false;
    try {
      const parsedUrl = new URL(options.remoteUrl);
      isSafeHttp = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
    // gate-degrade: 非法 URL 语法按不安全协议直接拒绝
    } catch {
      isSafeHttp = false;
    }
    if (!isSafeHttp) {
      return { writeData: '', isRawBase64: false, error: 'Unsupported download URL protocol' };
    }
    const isRelayRemote = deps.isRelayUrl(options.remoteUrl);
    try {
      if (isRelayRemote) {
        const relayCheck = await deps.ensureRelayConnected(options.remoteUrl);
        if (!relayCheck.ok) {
          throw new Error(relayCheck.error || 'Relay tunnel connect failed');
        }
      }
      const fetchDownloadTarget = (targetUrl: string): Promise<Response> =>
        deps.isRelayUrl(targetUrl) ? deps.fetchWithTimeout(targetUrl, {}, 60_000) : fetch(targetUrl);
      let resp = await fetchDownloadTarget(options.remoteUrl);
      if (resp.status === 404) {
        const parsedUrl = new URL(options.remoteUrl);
        if (parsedUrl.pathname.endsWith('/api/fs/download')) {
          const pathParam = parsedUrl.searchParams.get('path') || '';
          const fallbackUrl = `${parsedUrl.origin}/api/files/download?path=${encodeURIComponent(pathParam)}`;
          resp = await fetchDownloadTarget(fallbackUrl);
        }
      }
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const buf = new Uint8Array(await resp.arrayBuffer());
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < buf.length; i += chunkSize) {
        binary += String.fromCharCode(...buf.subarray(i, i + chunkSize));
      }
      writeData = btoa(binary);
      isRawBase64 = true;
    } catch (fetchErr) {
      if (allowExternalFallback && !isRelayRemote) {
        // gate-degrade: 远端二进制拉取受鉴权/跨域阻断时回落外部浏览器下载页（严禁外跳 *.relay.hermes.internal）
        console.warn('[Mobile PAL] 远端下载流读取失败，转交外部浏览器下载:', deps.describeError(fetchErr, 'unknown'));
        await deps.openExternal(options.remoteUrl);
        return { writeData: '', isRawBase64: false, externalRedirect: options.remoteUrl };
      }
      return { writeData: '', isRawBase64: false, error: deps.describeError(fetchErr, 'Download failed') };
    }
  } else if (!writeData && options.sourcePath) {
    writeData = await deps.readLocalFileBase64(options.sourcePath);
    isRawBase64 = true;
  } else if (writeData.startsWith('blob:')) {
    const resp = await fetch(writeData);
    const blob = await resp.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    const commaIdx = dataUrl.indexOf(',');
    writeData = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    isRawBase64 = true;
  } else if (writeData.startsWith('data:')) {
    const commaIdx = writeData.indexOf(',');
    writeData = commaIdx >= 0 ? writeData.slice(commaIdx + 1) : writeData;
    isRawBase64 = true;
  }

  return { writeData, isRawBase64 };
}

/**
 * 从任意 JSON 值中安全取值，绝不把外部输入当作已知类型。
 */
export function readJsonObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** 读取响应里的字符串字段；非字符串一律视为缺失。 */
export function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const v = record[key];
  return typeof v === 'string' ? v : undefined;
}

/** 从 unknown 异常里取人类可读原因。 */
export function describeError(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message || fallback;
  if (typeof err === 'string' && err.length > 0) return err;
  const candidate = readJsonObject(err).message;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : fallback;
}

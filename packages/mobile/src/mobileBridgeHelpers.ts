/**
 * 移动端 Capacitor 桥纯函数工具（软键盘高度计算与导出文件名清理）。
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

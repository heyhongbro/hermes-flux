/**
 * 消息复制按钮原地绿色对号微反馈辅助模块
 *
 * 【设计意图 (Why)】
 *   桌面端（事件委托 -> executeCopy）与移动端/只读流（onCopyMessage 回调）共用同一套
 *   DOM 微反馈逻辑，避免在消息页脚热路径引入 React state/hook，并防止快速连点竞态。
 */

export interface CopyFeedbackButton {
  innerHTML: string;
  getAttribute?: (name: string) => string | null;
  setAttribute?: (name: string, value: string) => void;
  removeAttribute?: (name: string) => void;
}

interface CopyFeedbackState {
  originalHtml: string;
  originalTooltip: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const CHECK_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-check" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

const copyButtonStates = new WeakMap<object, CopyFeedbackState>();

/**
 * 将复制按钮原地切换为绿色对号并保持指定时长后恢复，支持连续点击去抖。
 */
export function flashCopyButtonSuccess(
  btn: CopyFeedbackButton,
  copiedLabel: string,
  durationMs = 1500,
): void {
  let state = copyButtonStates.get(btn);
  if (!state) {
    state = {
      originalHtml: btn.innerHTML,
      originalTooltip: btn.getAttribute?.('data-tooltip') ?? null,
      timer: null,
    };
    copyButtonStates.set(btn, state);
  }

  if (state.timer !== null) {
    clearTimeout(state.timer);
  }

  btn.setAttribute?.('data-copied', 'true');
  if (copiedLabel) {
    btn.setAttribute?.('data-tooltip', copiedLabel);
  }
  btn.innerHTML = CHECK_ICON_SVG;

  state.timer = setTimeout(() => {
    btn.innerHTML = state.originalHtml;
    if (state.originalTooltip !== null) {
      btn.setAttribute?.('data-tooltip', state.originalTooltip);
    } else {
      btn.removeAttribute?.('data-tooltip');
    }
    btn.removeAttribute?.('data-copied');
    state.timer = null;
  }, durationMs);
}

/**
 * Playwright 视觉预览光标叠加层 (Cursor Overlay)
 *
 * 【设计意图 (Why)】
 *   Headless Chromium 录屏默认不渲染 OS 鼠标指针，导致 PR 预览视频里看不到
 *   点击位置与拖拽轨迹。本脚本通过非侵入式固定叠加层（pointer-events: none）
 *   在页面上绘制平滑追踪指针、微弱尾迹与点击涟漪动画。
 */

export const CURSOR_OVERLAY_SCRIPT = `(() => {
  if (typeof window === 'undefined' || window.__hermesCursorOverlayInstalled) {
    return;
  }
  window.__hermesCursorOverlayInstalled = true;

  const OVERLAY_ID = 'hermes-preview-cursor-overlay';
  const STYLE_ID = 'hermes-preview-cursor-style';

  let mounted = false;
  let rootEl = null;
  let cursorEl = null;
  let trailEl = null;
  let targetX = -100;
  let targetY = -100;
  let trailX = -100;
  let trailY = -100;
  let hasMoved = false;
  let rafId = 0;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = \`
      #\${OVERLAY_ID} {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483647;
        overflow: hidden;
      }
      #\${OVERLAY_ID} .hpc-trail {
        position: fixed;
        top: 0;
        left: 0;
        width: 10px;
        height: 10px;
        margin-left: -5px;
        margin-top: -5px;
        border-radius: 9999px;
        background: rgba(212, 175, 55, 0.35);
        box-shadow: 0 0 8px rgba(212, 175, 55, 0.4);
        opacity: 0;
        will-change: transform, opacity;
      }
      #\${OVERLAY_ID} .hpc-cursor {
        position: fixed;
        top: 0;
        left: 0;
        width: 24px;
        height: 24px;
        opacity: 0;
        transition: opacity 120ms ease, scale 90ms ease;
        transform-origin: 3px 3px;
        filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.45));
        will-change: transform, opacity;
      }
      #\${OVERLAY_ID} .hpc-cursor.is-pressed {
        scale: 0.88;
      }
      #\${OVERLAY_ID} .hpc-ripple {
        position: fixed;
        top: 0;
        left: 0;
        width: 28px;
        height: 28px;
        margin-left: -14px;
        margin-top: -14px;
        border-radius: 9999px;
        border: 2px solid rgba(212, 175, 55, 0.9);
        background: rgba(212, 175, 55, 0.16);
        animation: hpc-ripple-burst 420ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
        will-change: transform, opacity;
      }
      @keyframes hpc-ripple-burst {
        0% {
          transform: translate3d(var(--rx), var(--ry), 0) scale(0.35);
          opacity: 0.95;
        }
        100% {
          transform: translate3d(var(--rx), var(--ry), 0) scale(1.65);
          opacity: 0;
        }
      }
    \`;
    (document.head || document.documentElement).appendChild(style);
  }

  function tick() {
    rafId = 0;
    if (!cursorEl || !trailEl || !hasMoved) return;
    trailX += (targetX - trailX) * 0.28;
    trailY += (targetY - trailY) * 0.28;
    cursorEl.style.transform = \`translate3d(\${targetX}px, \${targetY}px, 0)\`;
    trailEl.style.transform = \`translate3d(\${trailX}px, \${trailY}px, 0)\`;
    if (Math.abs(targetX - trailX) > 0.35 || Math.abs(targetY - trailY) > 0.35) {
      rafId = window.requestAnimationFrame(tick);
    }
  }

  function scheduleTick() {
    if (!rafId && mounted) {
      rafId = window.requestAnimationFrame(tick);
    }
  }

  function spawnRipple(x, y) {
    if (!rootEl) return;
    const ripple = document.createElement('div');
    ripple.className = 'hpc-ripple';
    ripple.style.setProperty('--rx', \`\${x}px\`);
    ripple.style.setProperty('--ry', \`\${y}px\`);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
    rootEl.appendChild(ripple);
    window.setTimeout(() => {
      if (ripple.parentNode) ripple.remove();
    }, 520);
  }

  function mount() {
    if (mounted) return;
    const host = document.body || document.documentElement;
    if (!host) return;
    ensureStyles();
    if (document.getElementById(OVERLAY_ID)) {
      mounted = true;
      return;
    }
    rootEl = document.createElement('div');
    rootEl.id = OVERLAY_ID;
    rootEl.setAttribute('aria-hidden', 'true');

    trailEl = document.createElement('div');
    trailEl.className = 'hpc-trail';

    cursorEl = document.createElement('div');
    cursorEl.className = 'hpc-cursor';
    cursorEl.innerHTML =
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M4.5 3.2L19.2 11.4L12.1 13.5L9.4 20.3L4.5 3.2Z" fill="#FFFFFF" stroke="#111318" stroke-width="1.6" stroke-linejoin="round"/>' +
      '</svg>';

    rootEl.appendChild(trailEl);
    rootEl.appendChild(cursorEl);
    host.appendChild(rootEl);
    mounted = true;

    if (hasMoved) {
      cursorEl.style.opacity = '1';
      trailEl.style.opacity = '1';
      scheduleTick();
    }
  }

  function updatePosition(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (!hasMoved) {
      hasMoved = true;
      trailX = x;
      trailY = y;
    }
    targetX = x;
    targetY = y;
    if (!mounted) mount();
    if (cursorEl && trailEl) {
      cursorEl.style.opacity = '1';
      trailEl.style.opacity = '1';
      scheduleTick();
    }
  }

  window.addEventListener(
    'mousemove',
    (ev) => {
      updatePosition(ev.clientX, ev.clientY);
    },
    { passive: true, capture: true },
  );

  window.addEventListener(
    'mousedown',
    (ev) => {
      updatePosition(ev.clientX, ev.clientY);
      if (cursorEl) cursorEl.classList.add('is-pressed');
      spawnRipple(ev.clientX, ev.clientY);
    },
    { passive: true, capture: true },
  );

  window.addEventListener(
    'mouseup',
    () => {
      if (cursorEl) cursorEl.classList.remove('is-pressed');
    },
    { passive: true, capture: true },
  );

  window.addEventListener(
    'click',
    (ev) => {
      if (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
        updatePosition(ev.clientX, ev.clientY);
      }
    },
    { passive: true, capture: true },
  );

  if (document.body) {
    mount();
  } else {
    window.addEventListener('DOMContentLoaded', mount, { once: true });
  }
})();`;

/**
 * 为 Playwright Page 挂载视觉预览光标叠加层。
 * 同时注册 initScript（覆盖后续导航/重载）与当前文档注入（若页面已加载）。
 *
 * @param {import('@playwright/test').Page} page
 */
export async function attachCursorOverlay(page) {
  await page.addInitScript(CURSOR_OVERLAY_SCRIPT);
  const currentUrl = typeof page.url === 'function' ? page.url() : '';
  if (currentUrl && currentUrl !== 'about:blank') {
    try {
      await page.evaluate(CURSOR_OVERLAY_SCRIPT);
    // gate-degrade: 页面尚未就绪或处于导航切换期时由已注册的 addInitScript 在文档加载后挂载
    } catch {
      // handled by addInitScript on next navigation
    }
  }
}

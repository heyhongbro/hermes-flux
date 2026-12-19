export type FloatingToastTone = 'success' | 'info' | 'warning' | 'error';

const TONE_ICONS: Record<FloatingToastTone, string> = {
  success: '✓',
  info: 'i',
  warning: '!',
  error: '×',
};

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function showFloatingToast(
  message: string,
  durationMs = 2200,
  tone: FloatingToastTone = 'success',
): void {
  if (typeof document === 'undefined' || !document.body) return;
  let toastEl = document.getElementById('flux-floating-toast');
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.id = 'flux-floating-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    toastEl.className = 'flux-floating-toast';
    const iconSpan = document.createElement('span');
    iconSpan.className = 'flux-floating-toast__icon';
    iconSpan.setAttribute('aria-hidden', 'true');
    const textSpan = document.createElement('span');
    textSpan.className = 'flux-floating-toast__text';
    toastEl.append(iconSpan, textSpan);
    document.body.appendChild(toastEl);
  }
  const iconEl = toastEl.querySelector('.flux-floating-toast__icon');
  const textEl = toastEl.querySelector('.flux-floating-toast__text');
  if (iconEl) iconEl.textContent = TONE_ICONS[tone] ?? TONE_ICONS.success;
  if (textEl) textEl.textContent = message;
  toastEl.dataset.tone = tone;
  toastEl.dataset.visible = 'true';
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  toastTimer = setTimeout(() => {
    toastTimer = null;
    const current = document.getElementById('flux-floating-toast');
    if (current) {
      current.dataset.visible = 'false';
    }
  }, Math.max(0, durationMs));
}

export function resetFloatingToastForTest(): void {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (typeof document !== 'undefined') {
    document.getElementById('flux-floating-toast')?.remove();
  }
}

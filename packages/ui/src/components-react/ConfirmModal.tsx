import * as React from 'react';
import { AlertTriangle, Info, X } from 'lucide-react';
import { t } from '../i18n/index.js';
import { Button } from './primitives/Button.js';
import { Input } from './primitives/Input.js';

export interface ConfirmModalProps {
  density?: 'desktop' | 'mobile';
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDanger?: boolean;
  inputPlaceholder?: string;
  inputDefaultValue?: string;
  inputLabel?: string;
  onConfirm?: (inputValue?: string) => void;
  onCancel?: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Flux 2.0 React 二次确认 / 单行输入弹窗。
 * 保持 `#flux-confirm-modal-overlay` 等既有 ID 与 `P-029` 顶层焦点/Esc 让位契约。
 */
export function ConfirmModal({
  density = 'desktop',
  isOpen,
  title,
  message,
  confirmLabel,
  cancelLabel,
  isDanger = false,
  inputPlaceholder,
  inputDefaultValue,
  inputLabel,
  onConfirm,
  onCancel,
}: ConfirmModalProps): React.ReactElement | null {
  const hasInput =
    inputPlaceholder !== undefined ||
    inputDefaultValue !== undefined ||
    inputLabel !== undefined;
  const [inputVal, setInputVal] = React.useState(inputDefaultValue ?? '');
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setInputVal(inputDefaultValue ?? '');
    }
  }, [isOpen, inputDefaultValue, title, message]);

  React.useEffect(() => {
    if (!isOpen) return;
    const card = cardRef.current;
    if (!card || typeof document === 'undefined') return;
    const focusable = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (focusable.length === 0) return;
    if (card.contains(document.activeElement)) return;
    const inputEl = inputRef.current;
    const cancelEl = card.querySelector<HTMLElement>('#btn-confirm-modal-cancel');
    const target = inputEl || cancelEl || focusable[0];
    target.focus({ preventScroll: true });
    if (inputEl && target === inputEl && inputEl.value.length > 0 && typeof inputEl.select === 'function') {
      inputEl.select();
    }
  }, [isOpen, hasInput, title, message]);

  if (!isOpen) return null;

  const displayTitle = title || t('common.confirm');
  const confirmText = confirmLabel || (isDanger ? t('ctx.delete') : t('common.confirm'));
  const cancelText = cancelLabel || t('common.cancel');

  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'Tab') return;
    const card = cardRef.current;
    if (!card || typeof document === 'undefined') return;
    const focusable = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !card.contains(active)) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else if (active === last || !card.contains(active)) {
      e.preventDefault();
      first.focus({ preventScroll: true });
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    const isComposing = e.nativeEvent?.isComposing || e.keyCode === 229;
    if (e.key === 'Enter') {
      e.stopPropagation();
      if (!isComposing) {
        e.preventDefault();
        onConfirm?.(inputVal);
      }
    }
  };

  return (
    <div
      id="flux-confirm-modal-overlay"
      data-flux-island=""
      role="presentation"
      className="flux-confirm-modal-overlay pointer-events-auto fixed inset-0 flex items-center justify-center bg-backdrop p-4"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onCancel?.();
      }}
    >
      <div
        ref={cardRef}
        id="flux-confirm-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="flux-confirm-modal-title"
        aria-describedby="flux-confirm-modal-desc"
        className="flux-confirm-modal-card flex w-full select-none flex-col overflow-hidden rounded-window border border-border-subtle bg-popover shadow-window"
        onKeyDown={handleCardKeyDown}
      >
        <div className="flex items-center justify-between gap-2 px-6 pt-5">
          <div
            id="flux-confirm-modal-title"
            className="flex min-w-0 items-center gap-2 text-section font-semibold text-foreground"
          >
            {isDanger ? (
              <AlertTriangle size={16} className="shrink-0 text-destructive" aria-hidden="true" />
            ) : (
              <Info size={16} className="shrink-0 text-primary" aria-hidden="true" />
            )}
            <span className="truncate">{displayTitle}</span>
          </div>
          <Button
            id="btn-confirm-modal-close"
            type="button"
            density={density}
            variant="ghost"
            size="icon-sm"
            aria-label={cancelText}
            onClick={(e) => {
              e.stopPropagation();
              onCancel?.();
            }}
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </div>

        <div
          id="flux-confirm-modal-desc"
          className={`break-words px-6 pt-3 text-body leading-relaxed text-secondary-foreground ${hasInput ? 'pb-3' : 'pb-5'}`}
        >
          {message}
        </div>

        {hasInput ? (
          <div className="px-6 pb-5">
            <Input
              ref={inputRef}
              id="flux-confirm-modal-input"
              density={density}
              type="text"
              value={inputVal}
              placeholder={inputPlaceholder}
              aria-label={inputLabel ?? displayTitle}
              onChange={(e) => setInputVal(e.target.value)}
              onKeyDown={handleInputKeyDown}
            />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2 px-6 pb-5">
          <Button
            id="btn-confirm-modal-cancel"
            size="action"
            type="button"
            density={density}
            variant="ghost"
            onClick={(e) => {
              e.stopPropagation();
              onCancel?.();
            }}
          >
            {cancelText}
          </Button>
          <Button
            id="btn-confirm-modal-ok"
            size="action"
            type="button"
            density={density}
            variant={isDanger ? 'destructive' : 'default'}
            onClick={(e) => {
              e.stopPropagation();
              onConfirm?.(hasInput ? inputVal : undefined);
            }}
          >
            {confirmText}
          </Button>
        </div>
      </div>
    </div>
  );
}

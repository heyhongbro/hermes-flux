import * as React from 'react';
import { Check, ChevronDown, Globe, X } from 'lucide-react';
import type { VariantProps } from 'class-variance-authority';
import {
  SUPPORTED_LANGUAGES,
  getLanguageEndonym,
  t,
  type AppLang,
  type SupportedLanguageMeta,
} from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { selectTriggerVariants } from '../patterns/selectTrigger.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';

export interface LanguagePickerProps extends VariantProps<typeof selectTriggerVariants> {
  id?: string;
  'data-testid'?: string;
  value: AppLang;
  onChange: (lang: AppLang) => void;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
  className?: string;
  /** Keep nested dialogs inside desktop `.flux-settings` CSS scope when false. */
  dialogPortal?: boolean;
  /** Optional custom trigger body (used by MobileOnboardingScreen ghost trigger). */
  renderValue?: (value: AppLang, current: SupportedLanguageMeta | null) => React.ReactNode;
}

/**
 * Unified 17-language picker:
 * - Desktop: wide centered Dialog displaying all 17 endonyms in a 3-column grid (zero hidden scrollbar).
 * - Mobile: tall scrollable bottom drawer Sheet (`62dvh`) that auto-scrolls the active language into view.
 */
export function LanguagePicker({
  id,
  'data-testid': dataTestId,
  value,
  onChange,
  ariaLabel,
  title,
  disabled = false,
  variant,
  size,
  density = 'desktop',
  fit,
  touchHalo,
  className,
  dialogPortal = true,
  renderValue,
}: LanguagePickerProps): React.ReactElement {
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const selectedBtnRef = React.useRef<HTMLButtonElement>(null);
  const [open, setOpen] = React.useState(false);

  const isMobile = density === 'mobile';
  const current = SUPPORTED_LANGUAGES.find((item) => item.id === value) ?? null;
  const triggerVariant = variant ?? 'field';
  const iconSizeClass = isMobile || size === 'default' || !size ? 'size-4' : 'size-3';
  const headingText = title ?? ariaLabel;

  React.useEffect(() => {
    if (!open || !isMobile) return;
    const node = selectedBtnRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }, [open, isMobile, value]);

  const handleSelect = (next: AppLang): void => {
    if (next !== value) onChange(next);
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        id={id}
        data-atom="select"
        data-variant={triggerVariant}
        data-testid={dataTestId}
        aria-label={ariaLabel}
        ref={triggerRef}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={cn('group', selectTriggerVariants({ variant, size, density, fit, touchHalo }), className)}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
          {renderValue ? (
            renderValue(value, current)
          ) : (
            <>
              <Globe size={isMobile ? 16 : 14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-foreground">
                {current?.endonym ?? getLanguageEndonym(value)}
              </span>
            </>
          )}
        </span>
        <ChevronDown aria-hidden="true" className={cn('shrink-0 text-muted-foreground', iconSizeClass)} />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        {isMobile ? (
          <DialogContent
            mobileSheet
            portal={dialogPortal}
            data-testid="language-picker-dialog"
            className="gap-3 p-0"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              triggerRef.current?.focus({ preventScroll: true });
            }}
          >
            <div className="flex items-center justify-between gap-2 px-4">
              <div className="flex min-w-0 items-center gap-2">
                <DialogTitle className="truncate text-section font-semibold text-foreground">
                  {headingText}
                </DialogTitle>
                <span className="shrink-0 rounded-inner bg-secondary px-2 py-0 text-micro font-code text-muted-foreground">
                  {SUPPORTED_LANGUAGES.length}
                </span>
              </div>
              <button
                type="button"
                aria-label={t('titlebar.close')}
                onClick={() => setOpen(false)}
                className="flex size-8 shrink-0 items-center justify-center rounded-inner text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <DialogDescription className="sr-only">{headingText}</DialogDescription>
            <div className="flux-language-sheet-list mx-4 mb-4 flex min-w-0 flex-col gap-1">
              {SUPPORTED_LANGUAGES.map((item) => {
                const selected = item.id === value;
                return (
                  <button
                    key={item.id}
                    ref={selected ? selectedBtnRef : undefined}
                    type="button"
                    data-card-option="true"
                    data-lang-option={item.id}
                    aria-pressed={selected}
                    onClick={() => handleSelect(item.id)}
                    className={cn(
                      'flex min-h-11 w-full shrink-0 cursor-pointer items-center gap-2 rounded-card border px-3 py-2 text-start text-body transition-colors',
                      selected
                        ? 'border-border-strong bg-card-active font-medium text-foreground'
                        : 'border-transparent bg-transparent text-foreground hover:bg-card-hover',
                    )}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="min-w-0 truncate">{item.endonym}</span>
                      <span className="shrink-0 font-code text-micro text-muted-foreground">{item.bcp47}</span>
                    </span>
                    {selected ? <Check aria-hidden="true" className="size-4 shrink-0 text-info" strokeWidth={2.5} /> : null}
                  </button>
                );
              })}
            </div>
          </DialogContent>
        ) : (
          <DialogContent
            portal={dialogPortal}
            data-testid="language-picker-dialog"
            className="max-w-2xl gap-4 p-6"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              triggerRef.current?.focus({ preventScroll: true });
            }}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <Globe size={18} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                <DialogTitle className="truncate text-section font-semibold text-foreground">
                  {headingText}
                </DialogTitle>
                <span className="shrink-0 rounded-inner bg-secondary px-2 py-0 text-micro font-code text-muted-foreground">
                  {SUPPORTED_LANGUAGES.length}
                </span>
              </div>
              <button
                type="button"
                aria-label={t('titlebar.close')}
                onClick={() => setOpen(false)}
                className="flex size-8 shrink-0 items-center justify-center rounded-inner text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <DialogDescription className="sr-only">{headingText}</DialogDescription>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {SUPPORTED_LANGUAGES.map((item) => {
                const selected = item.id === value;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-card-option="true"
                    data-lang-option={item.id}
                    aria-pressed={selected}
                    onClick={() => handleSelect(item.id)}
                    className={cn(
                      'flex min-h-12 w-full cursor-pointer items-center gap-2 rounded-card border px-3 py-2 text-start transition-colors',
                      selected
                        ? 'border-border-strong bg-card-active font-medium text-foreground'
                        : 'border-border-subtle bg-card text-foreground hover:border-border-strong hover:bg-card-hover',
                    )}
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-0">
                      <span className="truncate text-body">{item.endonym}</span>
                      <span className="truncate font-code text-micro text-muted-foreground">{item.bcp47}</span>
                    </span>
                    {selected ? <Check aria-hidden="true" className="size-3 shrink-0 text-primary" strokeWidth={2.5} /> : null}
                  </button>
                );
              })}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

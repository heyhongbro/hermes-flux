import * as React from 'react';
import { Search, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';

export interface SearchFieldProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly ariaLabel?: string;
  readonly density?: 'desktop' | 'mobile';
  readonly disabled?: boolean;
  readonly className?: string;
  readonly inputRef?: React.Ref<HTMLInputElement>;
  readonly inputDataAttrs?: Readonly<Record<string, string | undefined>>;
}

/**
 * 共享搜索框（DS 2.0 模式）：左侧放大镜图标 + primitives/Input + 有词时右侧清除按钮。
 */
export function SearchField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  density = 'desktop',
  disabled = false,
  className,
  inputRef,
  inputDataAttrs,
}: SearchFieldProps): React.ReactElement {
  const isMobile = density === 'mobile';
  return (
    <div className={cn('flux-bot-find', className)}>
      <Search size={isMobile ? 18 : 15} aria-hidden="true" />
      <Input
        ref={inputRef}
        size="sm"
        density={density}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={
          isMobile
            ? value && !disabled
              ? 'pl-9 pr-11'
              : 'pl-9 pr-3'
            : value && !disabled
              ? 'pl-8 pr-8'
              : 'pl-8 pr-3'
        }
        {...inputDataAttrs}
      />
      {value && !disabled ? (
        <Button
          type="button"
          density={density}
          variant="ghost"
          size="icon-sm"
          aria-label={t('bot.clearSearch')}
          title={t('bot.clearSearch')}
          onClick={() => onChange('')}
        >
          <X size={isMobile ? 20 : 16} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

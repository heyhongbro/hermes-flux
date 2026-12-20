import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { X } from 'lucide-react';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { t } from '../../i18n/index.js';

/** Static hosts delegate events by ID. Keep their controls identical to mounted React views. */
export function renderConfirmClose(label: string): string {
  return renderToStaticMarkup(
    <Button id="btn-confirm-modal-close" type="button" density="mobile" variant="ghost" size="icon" aria-label={label}>
      <X size={16} aria-hidden />
    </Button>,
  );
}

export function renderConfirmActions(cancel: string, confirm: string, danger?: boolean): string {
  return renderToStaticMarkup(<>
    <Button id="btn-confirm-modal-cancel" type="button" density="mobile" variant="ghost">{cancel}</Button>
    <Button id="btn-confirm-modal-ok" type="button" density="mobile" variant={danger ? 'destructive' : 'default'}>{confirm}</Button>
  </>);
}

export function renderConfirmInput(label: string, value?: string, placeholder?: string): string {
  return renderToStaticMarkup(
    <Input id="flux-confirm-modal-input" density="mobile" type="text" defaultValue={value ?? ''} placeholder={placeholder} aria-label={label} />,
  );
}

export function renderInspectorSearch(query: string): string {
  const label = t('inspector.searchPlaceholder');
  return renderToStaticMarkup(
    <Input id="inspector-search-input" className="min-w-0 flex-1" size="sm" type="text" defaultValue={query} placeholder={label} aria-label={label} />,
  );
}

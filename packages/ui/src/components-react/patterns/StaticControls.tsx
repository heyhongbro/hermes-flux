import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Input } from '../primitives/Input.js';
import { t } from '../../i18n/index.js';

/** Static hosts delegate events by ID. Keep their controls identical to mounted React views. */
export function renderInspectorSearch(query: string): string {
  const label = t('inspector.searchPlaceholder');
  return renderToStaticMarkup(
    <Input id="inspector-search-input" className="min-w-0 flex-1" size="sm" type="text" defaultValue={query} placeholder={label} aria-label={label} />,
  );
}

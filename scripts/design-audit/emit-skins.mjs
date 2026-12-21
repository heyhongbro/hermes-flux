/** Emit first-paint CSS directly from the same Flux 2.0 roles used by React. */
import fs from 'node:fs';
import path from 'node:path';
import { BADGE_LANGS, BADGE_PALETTES, SKINS, SLOT_IDS } from '../../packages/ui/src/tokens/skins.ts';

const file = path.resolve(import.meta.dirname, '../../packages/desktop/src/renderer/styles.css');
const start = '/* ═══ AUTO-GENERATED SKIN TABLE — 唯一真值源 packages/ui/src/tokens/skins.ts — 手改无效 ═══ */';
const end = '/* ═══ END AUTO-GENERATED SKIN TABLE ═══ */';
const css = fs.readFileSync(file, 'utf8');
const from = css.indexOf(start);
const to = css.indexOf(end);
if (from < 0 || to < from || from !== css.lastIndexOf(start) || to !== css.lastIndexOf(end)) {
  throw new Error('Expected one marked theme table in styles.css');
}
const lines = [start];
for (const [id, { slots }] of Object.entries(SKINS)) {
  lines.push(`[data-theme="${id}"] {`);
  for (const name of SLOT_IDS) {
    if (!slots[name]) throw new Error(`Missing ${id}.${name}`);
    if (name !== 'badge-palette') lines.push(`  ${name}: ${slots[name]};`);
  }
  const palette = BADGE_PALETTES[slots['badge-palette']];
  for (const lang of BADGE_LANGS) {
    for (const part of ['bg', 'text', 'border']) {
      const value = palette?.[lang]?.[part];
      if (!value) throw new Error(`Missing ${id}.${lang}.${part}`);
      lines.push(`  --badge-${lang}-${part}: ${value};`);
    }
  }
  lines.push('}');
}
lines.push(end);
const next = css.slice(0, from) + lines.join(css.includes('\r\n') ? '\r\n' : '\n') + css.slice(to + end.length);
const mode = (process.argv[2] ?? 'emit').replace(/^--/, '');
if (mode === 'check') {
  if (next !== css) throw new Error('Flux theme drift. Run node scripts/design-audit/emit-skins.mjs');
} else if (mode === 'emit') {
  if (next !== css) fs.writeFileSync(file, next);
} else throw new Error('Expected emit or check');

import { FONT_SIZE_SCALE_OPTIONS, type FontSizeScale } from './fonts.js';
import { resolveSkinId, SKINS, type SlotId } from './skins.js';

export type FluxAppearance = 'dark' | 'light';
export type FluxDensity = 'desktop' | 'mobile';

export const FLUX_THEMES = {
  dark: SKINS['obsidian-gold'].slots,
  light: SKINS['jade-white'].slots,
} as const satisfies Record<FluxAppearance, Record<SlotId, string>>;

function scaleMobilePx(basePx: number, factor: number): string {
  return `${Math.max(10, Math.round(basePx * factor))}px`;
}

export function fluxMetrics(density: FluxDensity, sizeScale: FontSizeScale = 'medium') {
  const mobile = density === 'mobile';
  const factor = mobile ? FONT_SIZE_SCALE_OPTIONS[sizeScale] ?? 1 : 1;
  return {
    '--flux-hit': mobile ? '44px' : '32px', '--flux-unit': '4px',
    '--fs-body': mobile ? scaleMobilePx(14, factor) : '13px',
    '--fs-aux': mobile ? scaleMobilePx(12, factor) : '12px',
    '--fs-caption': mobile ? scaleMobilePx(11, factor) : '11px',
    '--fs-micro': mobile ? scaleMobilePx(10, factor) : '10px',
    '--fs-section': mobile ? scaleMobilePx(15, factor) : '14px',
    '--fs-title': mobile ? scaleMobilePx(17, factor) : '16px',
    '--fs-hero': mobile ? scaleMobilePx(20, factor) : '20px',
    '--radius-inner': '4px', '--radius-card': '6px',
    '--radius-panel': '8px', '--radius-window': '12px',
    '--duration-fast': '120ms', '--duration-normal': '180ms',
  } as const;
}

export function fluxAppearance(theme: string | undefined): FluxAppearance {
  const skin = resolveSkinId(theme);
  return SKINS[skin].variant;
}

/** Shared by application roots, independent dialogs, and explicit theme previews. */
export function fluxSurface(theme: string | undefined, density: FluxDensity, sizeScale: FontSizeScale = 'medium') {
  const variant = fluxAppearance(theme);
  const { 'badge-palette': palette, ...colors } = FLUX_THEMES[variant];
  return { ...colors, ...fluxMetrics(density, sizeScale), colorScheme: variant };
}

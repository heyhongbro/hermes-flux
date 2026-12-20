import { resolveSkinId, SKINS, type SlotId } from './skins.js';

export type FluxAppearance = 'dark' | 'light';
export type FluxDensity = 'desktop' | 'mobile';

export const FLUX_THEMES = {
  dark: SKINS['obsidian-gold'].slots,
  light: SKINS['jade-white'].slots,
} as const satisfies Record<FluxAppearance, Record<SlotId, string>>;

export function fluxMetrics(density: FluxDensity) {
  const mobile = density === 'mobile';
  return {
    '--flux-hit': mobile ? '44px' : '32px', '--flux-unit': '4px',
    '--fs-body': mobile ? '15px' : '13px', '--fs-aux': mobile ? '13px' : '12px',
    '--fs-caption': mobile ? '12px' : '11px', '--fs-micro': mobile ? '11px' : '10px',
    '--fs-section': mobile ? '16px' : '14px', '--fs-title': mobile ? '18px' : '16px',
    '--fs-hero': '20px', '--radius-inner': '4px', '--radius-card': '6px',
    '--radius-panel': '8px', '--radius-window': '12px',
    '--duration-fast': '120ms', '--duration-normal': '180ms',
  } as const;
}

export function fluxAppearance(theme: string | undefined): FluxAppearance {
  const skin = resolveSkinId(theme);
  return SKINS[skin].variant;
}

/** Shared by application roots, independent dialogs, and explicit theme previews. */
export function fluxSurface(theme: string | undefined, density: FluxDensity) {
  const variant = fluxAppearance(theme);
  const { 'badge-palette': palette, ...colors } = FLUX_THEMES[variant];
  return { ...colors, ...fluxMetrics(density), colorScheme: variant };
}

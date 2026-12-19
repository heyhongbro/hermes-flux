import { SKIN_ALIASES, resolveSkinId, SKINS, type SlotId } from './skins.js';

export type FluxAppearance = 'dark' | 'light';
export type FluxDensity = 'desktop' | 'mobile';

/** Application roles. Preserve existing syntax and language palettes without registering new persisted skin IDs. */
export const FLUX_THEMES = {
  dark: {
    ...SKINS['obsidian-gold'].slots,
    '--background': '#0f1012', '--sidebar': '#131418', '--panel': '#16171b',
    '--card': '#191a1e', '--card-hover': '#202126', '--card-active': '#282a37',
    '--popover': '#25262c', '--input': '#141519', '--code': '#111216',
    '--foreground': '#f3f3f5', '--secondary-foreground': '#cbccd3', '--muted-foreground': '#a1a3ae',
    '--primary': '#eeeef2', '--primary-foreground': '#16171b', '--ring': '#adb4ff',
    '--primary-subtle': '#262836', '--primary-border': '#595c86', '--info': '#adb4ff',
    '--success': '#6ec9ae', '--warning': '#f3bb74', '--destructive': '#ff938b',
    '--border': '#38393f', '--border-strong': '#51525f', '--border-subtle': '#292a30',
    '--theme-thumb-color': '#191a1e', '--chat-user-message-bg': '#25262d',
  },
  light: {
    ...SKINS['jade-white'].slots,
    '--background': '#f2f3f5', '--sidebar': '#fafafc', '--panel': '#f6f7fa',
    '--card': '#ffffff', '--card-hover': '#f5f5f8', '--card-active': '#eaeaf5',
    '--popover': '#ffffff', '--input': '#fafafc', '--code': '#f6f7fa',
    '--foreground': '#18191f', '--secondary-foreground': '#393b46', '--muted-foreground': '#626470',
    '--primary': '#272832', '--primary-foreground': '#ffffff', '--ring': '#5956c2',
    '--primary-hover': '#363742', '--primary-dim': '#50515d', '--primary-glow': 'rgba(39,40,50,0.12)',
    '--primary-subtle': '#eeeefd', '--primary-border': '#bdbce6', '--info': '#5956c2',
    '--success': '#117059', '--warning': '#925310', '--destructive': '#b63832',
    '--border': '#dcdde4', '--border-strong': '#b7b9c6', '--border-subtle': '#e9eaef',
    '--theme-thumb-color': '#ffffff', '--chat-user-message-bg': '#eeeef4',
  },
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
  return SKINS[SKIN_ALIASES[skin] ?? skin].variant;
}

/** Shared by application roots, independent dialogs, and explicit theme previews. */
export function fluxSurface(theme: string | undefined, density: FluxDensity) {
  const variant = fluxAppearance(theme);
  const { 'badge-palette': palette, ...colors } = FLUX_THEMES[variant];
  return { ...colors, ...fluxMetrics(density), colorScheme: variant };
}

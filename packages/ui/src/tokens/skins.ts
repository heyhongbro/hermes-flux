/** Flux 2.0 color roles for the renderer, portals and first paint. */
export const SLOT_IDS = ['--background', '--card', '--card-hover', '--card-active', '--popover', '--sidebar', '--panel', '--input', '--code', '--backdrop', '--secondary', '--muted', '--foreground', '--secondary-foreground', '--muted-foreground', '--faint', '--primary', '--primary-hover', '--primary-dim', '--primary-glow', '--primary-subtle', '--primary-border', '--primary-foreground', '--ring', '--success', '--success-glow', '--warning', '--info', '--destructive', '--border', '--border-subtle', '--border-strong', '--shadow-window', '--shadow-card', '--shadow-dock', '--hl-comment', '--hl-string', '--hl-keyword', '--hl-number', '--hl-type', '--specular-line', '--theme-thumb-color', '--chat-user-message-bg', 'badge-palette'] as const;
export type SlotId = (typeof SLOT_IDS)[number];
export const BADGE_LANGS = ['ts', 'js', 'py', 'html', 'css'] as const;
export type BadgeLang = (typeof BADGE_LANGS)[number];
export type BadgePalette = { [lang in BadgeLang]: { bg: string; text: string; border: string } };
export const BADGE_PALETTES: Record<string, BadgePalette> = {
  "palette-1": {
    "ts": {
      "bg": "rgba(59, 130, 246, 0.16)",
      "text": "#60A5FA",
      "border": "rgba(59, 130, 246, 0.35)"
    },
    "js": {
      "bg": "rgba(245, 158, 11, 0.16)",
      "text": "#FBBF24",
      "border": "rgba(245, 158, 11, 0.35)"
    },
    "py": {
      "bg": "rgba(56, 189, 248, 0.16)",
      "text": "#38BDF8",
      "border": "rgba(56, 189, 248, 0.35)"
    },
    "html": {
      "bg": "rgba(249, 115, 22, 0.16)",
      "text": "#FB923C",
      "border": "rgba(249, 115, 22, 0.35)"
    },
    "css": {
      "bg": "rgba(168, 85, 247, 0.16)",
      "text": "#C084FC",
      "border": "rgba(168, 85, 247, 0.35)"
    }
  },
  "palette-2": {
    "ts": {
      "bg": "rgba(37, 99, 235, 0.08)",
      "text": "#1D4ED8",
      "border": "rgba(37, 99, 235, 0.24)"
    },
    "js": {
      "bg": "rgba(217, 119, 6, 0.08)",
      "text": "#B45309",
      "border": "rgba(217, 119, 6, 0.24)"
    },
    "py": {
      "bg": "rgba(2, 132, 199, 0.08)",
      "text": "#0369A1",
      "border": "rgba(2, 132, 199, 0.24)"
    },
    "html": {
      "bg": "rgba(234, 88, 12, 0.08)",
      "text": "#C2410C",
      "border": "rgba(234, 88, 12, 0.24)"
    },
    "css": {
      "bg": "rgba(147, 51, 234, 0.08)",
      "text": "#7E22CE",
      "border": "rgba(147, 51, 234, 0.24)"
    }
  }
};

export interface SkinDefinition {
  label: string;
  variant: 'dark' | 'light';
  slots: Record<SlotId, string>;
}

export const SKINS = {
  "obsidian-gold": {
    "label": "Dark",
    "variant": "dark",
    "slots": {
      "--background": "#0f1012",
      "--card": "#191a1e",
      "--card-hover": "#202126",
      "--card-active": "#282a37",
      "--popover": "#25262c",
      "--sidebar": "#131418",
      "--panel": "#16171b",
      "--input": "#141519",
      "--code": "#111216",
      "--backdrop": "rgba(20, 21, 28, 0.90)",
      "--secondary": "#16171D",
      "--muted": "#1B1C23",
      "--foreground": "#f3f3f5",
      "--secondary-foreground": "#cbccd3",
      "--muted-foreground": "#a1a3ae",
      "--faint": "#3E4148",
      "--primary": "#eeeef2",
      "--primary-hover": "#E5E7EB",
      "--primary-dim": "#9CA3AF",
      "--primary-glow": "rgba(255, 255, 255, 0.12)",
      "--primary-subtle": "#262836",
      "--primary-border": "#595c86",
      "--primary-foreground": "#16171b",
      "--ring": "#adb4ff",
      "--success": "#6ec9ae",
      "--success-glow": "rgba(16, 185, 129, 0.20)",
      "--warning": "#f3bb74",
      "--info": "#adb4ff",
      "--destructive": "#ff938b",
      "--border": "#38393f",
      "--border-subtle": "#292a30",
      "--border-strong": "#51525f",
      "--shadow-window": "0 8px 32px rgba(0, 0, 0, 0.45)",
      "--shadow-card": "0 1px 3px rgba(0, 0, 0, 0.25)",
      "--shadow-dock": "0 6px 24px rgba(0, 0, 0, 0.35)",
      "--hl-comment": "#636773",
      "--hl-string": "#E5E7EB",
      "--hl-keyword": "#FFFFFF",
      "--hl-number": "#D1D5DB",
      "--specular-line": "inset 0 1px 0 0 rgba(255, 255, 255, 0.05)",
      "--theme-thumb-color": "#191a1e",
      "--hl-type": "#A78BFA",
      "--chat-user-message-bg": "#25262d",
      "badge-palette": "palette-1"
    }
  },
  "jade-white": {
    "label": "Light",
    "variant": "light",
    "slots": {
      "--background": "#f2f3f5",
      "--card": "#ffffff",
      "--card-hover": "#f5f5f8",
      "--card-active": "#eaeaf5",
      "--popover": "#ffffff",
      "--sidebar": "#fafafc",
      "--panel": "#f6f7fa",
      "--input": "#fafafc",
      "--code": "#f6f7fa",
      "--backdrop": "rgba(248, 249, 250, 0.85)",
      "--secondary": "#F1F3F6",
      "--muted": "#FFFFFF",
      "--foreground": "#18191f",
      "--secondary-foreground": "#393b46",
      "--muted-foreground": "#626470",
      "--faint": "#D1D5DB",
      "--primary": "#272832",
      "--primary-hover": "#363742",
      "--primary-dim": "#50515d",
      "--primary-glow": "rgba(39,40,50,0.12)",
      "--primary-subtle": "#eeeefd",
      "--primary-border": "#bdbce6",
      "--primary-foreground": "#ffffff",
      "--ring": "#5956c2",
      "--success": "#117059",
      "--success-glow": "rgba(16, 185, 129, 0.25)",
      "--warning": "#925310",
      "--info": "#5956c2",
      "--destructive": "#b63832",
      "--border": "#dcdde4",
      "--border-subtle": "#e9eaef",
      "--border-strong": "#b7b9c6",
      "--shadow-window": "0 12px 36px rgba(0, 0, 0, 0.10)",
      "--shadow-card": "0 1px 3px rgba(0, 0, 0, 0.05)",
      "--shadow-dock": "0 8px 24px rgba(0, 0, 0, 0.08)",
      "--hl-comment": "#6E7781",
      "--hl-string": "#0A3069",
      "--hl-keyword": "#CF222E",
      "--hl-number": "#8250DF",
      "--specular-line": "inset 0 1px 0 0 rgba(255, 255, 255, 0.90)",
      "--theme-thumb-color": "#ffffff",
      "--hl-type": "#8250DF",
      "--chat-user-message-bg": "#eeeef4",
      "badge-palette": "palette-2"
    }
  }
} as const satisfies Record<string, SkinDefinition>;

export type SkinId = keyof typeof SKINS;
export const SKIN_IDS: readonly SkinId[] = Object.freeze(Object.keys(SKINS) as SkinId[]);

/** Read old preferences at the storage boundary. Never expose them as selectable themes. */
const savedThemes: Readonly<Record<string, SkinId>> = {
  'suet-jade': 'jade-white',
  'warm-paper': 'jade-white',
  'ayu-light': 'jade-white',
  'ayu-dark': 'obsidian-gold',
};

export function resolveSkinId(savedTheme: string | null | undefined): SkinId {
  if (savedTheme && Object.hasOwn(savedThemes, savedTheme)) return savedThemes[savedTheme];
  return SKIN_IDS.find(id => id === savedTheme) ?? 'obsidian-gold';
}

export function getToggleTheme(currentTheme: string): SkinId {
  return SKINS[resolveSkinId(currentTheme)].variant === 'light' ? 'obsidian-gold' : 'jade-white';
}

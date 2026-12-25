import type { AppLang } from '@hermes-flux/core';

export type ThemeMode = import('./skins.js').SkinId;

export interface UIState {
  theme: ThemeMode;
  lang: AppLang;
  leftRailCollapsed: boolean;
  inspectorCollapsed: boolean;
  activeInspectorTab: 'artifacts' | 'automation' | 'browser' | 'git' | 'profile';
  selectedModel: string;
  reasoningLevel: 'default' | 'none' | 'minimal' | 'low' | 'high' | 'xhigh' | 'max' | 'medium';
  /** 网关 `approvals.mode` 三态；与 InputDockProps 同源，禁止再出现 auto/ask/sandbox 别名。 */
  approvalMode: 'manual' | 'smart' | 'off';
}

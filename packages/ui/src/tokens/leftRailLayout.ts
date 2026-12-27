/**
 * 左侧栏分组布局常量、分组折叠状态持久化与根节点属性写入（Tokens 层）。
 *
 * 【设计意图 (Why)】
 *   桌面端统一采用单栏分组列表（Grouped：BOT / 群聊 / 普通会话），不再提供双轨分栏。
 *   将布局标识、根节点 `data-left-rail-layout` 写入以及分组折叠态持久化收敛在零 DOM/React
 *   依赖的 tokens 层，确保顶栏几何对齐、CSS 选择器与左轨状态初始化消费同一份真值。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 隐私模式或无权限下访问 localStorage 会抛 SecurityError，读写必须降级为默认值而不阻塞界面；
 *   2. 分组折叠状态持久化若被篡改为非布尔值或损坏 JSON，必须优雅回落到全展开。
 *
 * 【约束与规则 (Rules)】
 *   1. 存储键统一使用 hermes_flux_* 前缀；
 *   2. 左侧栏布局模式恒定收敛为 'grouped'；
 *   3. 本文件严格零 React / DOM 运行时依赖，可在 Node 单测中直接验证。
 */

export const LEFT_RAIL_LAYOUTS = ['grouped'] as const;

export type LeftRailLayoutMode = (typeof LEFT_RAIL_LAYOUTS)[number];

export const DEFAULT_LEFT_RAIL_LAYOUT: LeftRailLayoutMode = 'grouped';

export const GROUPED_RAIL_SECTIONS_STORAGE_KEY = 'hermes_flux_grouped_rail_sections';

export interface GroupedRailSectionsState {
  bots: boolean;
  groups: boolean;
  sessions: boolean;
}

export const DEFAULT_GROUPED_RAIL_SECTIONS: GroupedRailSectionsState = Object.freeze({
  bots: true,
  groups: true,
  sessions: true,
});

/** 应用左侧栏布局属性所需的最小 DOM 根接口（不依赖完整 HTMLElement）。 */
export type LeftRailLayoutRootTarget = {
  getAttribute?(name: string): string | null;
  setAttribute(name: string, value: string): void;
};

/**
 * 将任意输入收敛为分组左侧栏布局档位（恒定返回 `'grouped'`）。
 */
export function resolveLeftRailLayout(_value?: string | null): LeftRailLayoutMode {
  return DEFAULT_LEFT_RAIL_LAYOUT;
}

/** 将左侧栏布局模式同步到根节点 `data-left-rail-layout`，供桌面顶栏与 CSS 几何选择器消费。 */
export function applyLeftRailLayout(
  _mode?: LeftRailLayoutMode | string | null,
  root: LeftRailLayoutRootTarget | null = typeof document === 'undefined' ? null : document.documentElement,
): LeftRailLayoutMode {
  if (!root) return DEFAULT_LEFT_RAIL_LAYOUT;
  if (typeof root.getAttribute !== 'function' || root.getAttribute('data-left-rail-layout') !== DEFAULT_LEFT_RAIL_LAYOUT) {
    root.setAttribute('data-left-rail-layout', DEFAULT_LEFT_RAIL_LAYOUT);
  }
  return DEFAULT_LEFT_RAIL_LAYOUT;
}

/** 从 localStorage 读取分组模式各区块展开状态；仅接受明确布尔值，异常时默认全展开。 */
export function loadGroupedRailSections(): GroupedRailSectionsState {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_GROUPED_RAIL_SECTIONS };
    const raw = localStorage.getItem(GROUPED_RAIL_SECTIONS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_GROUPED_RAIL_SECTIONS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_GROUPED_RAIL_SECTIONS };
    const record = parsed as Record<string, unknown>;
    return {
      bots: typeof record.bots === 'boolean' ? record.bots : true,
      groups: typeof record.groups === 'boolean' ? record.groups : true,
      sessions: typeof record.sessions === 'boolean' ? record.sessions : true,
    };
  // gate-degrade: 分组折叠缓存损坏或被策略禁用时安全回落全展开，不得阻断启动
  } catch {
    return { ...DEFAULT_GROUPED_RAIL_SECTIONS };
  }
}

/** 将分组模式各区块展开状态写入 localStorage。 */
export function saveGroupedRailSections(sections: GroupedRailSectionsState): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        GROUPED_RAIL_SECTIONS_STORAGE_KEY,
        JSON.stringify({
          bots: Boolean(sections.bots),
          groups: Boolean(sections.groups),
          sessions: Boolean(sections.sessions),
        }),
      );
    }
  // gate-degrade: 折叠状态落盘失败可降级，内存态仍实时响应
  } catch {
    // 写入失败不影响当前渲染
  }
}

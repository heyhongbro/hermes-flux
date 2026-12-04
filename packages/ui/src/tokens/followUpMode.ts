/**
 * 追问处理行为（Follow-up Behavior Mode）的唯一真值表与本地偏好。
 *
 * 设计意图(Why)：
 *   当 Agent 正在运行中用户继续发送消息时，存在两种明确的产品语义：
 *   - `steer`（默认）：实时引导当前回合（调用 `session.steer` 注入）；
 *   - `queue`：排队入列（放入当前会话待发送队列，等待本轮结束后按 FIFO 发出）。
 *   将枚举、默认值、校验与持久化集中在 tokens 层，确保设置页、输入舱与控制器共用单一真值源。
 *
 * 约束与规则(Rules)：
 *   1. 存储键统一使用 hermes_flux_* 前缀，与其它外观/交互偏好保持一致；
 *   2. 非法、空值一律收敛为 DEFAULT_FOLLOW_UP_MODE（'steer'）；
 *   3. 本文件零 React 依赖，可被单测在 Node 环境直接导入验证。
 */

export const FOLLOW_UP_MODES = ['steer', 'queue'] as const;

export type FollowUpMode = (typeof FOLLOW_UP_MODES)[number];

export const DEFAULT_FOLLOW_UP_MODE: FollowUpMode = 'steer';

export const FOLLOW_UP_MODE_STORAGE_KEY = 'hermes_flux_follow_up_mode';

const FOLLOW_UP_MODE_SET = new Set<string>(FOLLOW_UP_MODES);

/**
 * 把任意输入收敛为合法的追问处理模式；未知或空值一律回落到 `'steer'`。
 */
export function resolveFollowUpMode(value: string | null | undefined): FollowUpMode {
  return typeof value === 'string' && FOLLOW_UP_MODE_SET.has(value)
    ? (value as FollowUpMode)
    : DEFAULT_FOLLOW_UP_MODE;
}

export function loadFollowUpMode(): FollowUpMode {
  let raw: string | null = null;
  try {
    raw = typeof localStorage === 'undefined'
      ? null
      : localStorage.getItem(FOLLOW_UP_MODE_STORAGE_KEY);
  // gate-degrade: 隐私模式下读取 localStorage 会抛错，缺失偏好回落默认值
  } catch {
    raw = null;
  }
  return resolveFollowUpMode(raw);
}

export function saveFollowUpMode(mode: FollowUpMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(FOLLOW_UP_MODE_STORAGE_KEY, resolveFollowUpMode(mode));
    }
  // gate-degrade: 写入失败时偏好只在本次会话生效，不阻断界面
  } catch {
    // 写入失败不影响当前渲染
  }
}

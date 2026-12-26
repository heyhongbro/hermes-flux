/**
 * 工具行与工具区
 *
 * 设计意图(Why)：
 *   工具是执行轨迹的主体。分类、目标、状态、耗时、输出必须同屏可读，
 *   只读工具聚合为一行 chips，写操作逐条可见。所有行统一由 StreamRow 渲染。
 *
 * 防范的历史坑(Pitfall)：
 *   旧模板用 tool-duration-badge 在 running 时按 data-start-time 本地累加；
 *   React 化后若只读 durationMs，运行中的命令会一直不显示时间，用户无法判断是否卡死。
 *
 * 约束与规则(Rules)：
 *   1. 分类只做展示映射，分类结果由宿主给出的 name 决定，不在组件内解析正文；
 *   2. 状态色只用语义变量（--success / --destructive / --primary）；
 *   3. 保留 #msg-tools-<id> 锚点，工具补丁通道仍然有效；
 *   4. 运行中计时由共享秒脉冲驱动，complete 后以 durationMs 冻结。
 */

import * as React from 'react';
import { CircleAlert } from 'lucide-react';
import { classifyToolName } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { extractToolTarget } from '../../lib/text.js';
import { hasToolOutput, normalizeToolOutput } from '../../lib/toolOutput.js';
import type { ConversationToolVM } from './types.js';
import { StreamRow, TraceCount, type StreamRowKind } from './StreamRow.js';
import { FileTypeIcon } from './FileTypeIcon.js';
import { ToolOutput } from './ToolOutput.js';
import { useNow } from './useNow.js';

interface ToolPresentation {
  kind: StreamRowKind;
  label: string;
  readOnly: boolean;
}

/**
 * 工具名 → 展示分类。
 *
 * 【设计意图 (Why)】判定本身已下沉到 `core` 的 `classifyToolName`（单一真值源），
 *   本函数只把「类别」映射成「标签文案 + 展示形态」。这样同一次工具调用在
 *   轨迹胶囊与在场指示器上永远得到同一个类别，不会出现「这里写读取、那里写搜索」。
 *
 * 【防范的历史坑 (Pitfall)】本函数曾自带一套 `includes` 链，与在场指示器各判一次，
 *   实测 14 个真实工具名里 4 个不一致（`skill_run` / `write_skill` /
 *   `search_read_index` / `delegate_task`）。
 *
 * 【约束与规则 (Rules)】本函数禁止再写关键字判定，只允许查表映射。
 */
export function classifyTool(name: string): ToolPresentation {
  const { kind, readOnly } = classifyToolName(name);
  switch (kind) {
    case 'command':
      return { kind: 'command', label: t('tool.shell'), readOnly };
    case 'skill':
      return { kind: 'skill', label: t('tool.generic'), readOnly };
    case 'write':
      return { kind: 'write', label: t('tool.write'), readOnly };
    case 'edit':
      return { kind: 'edit', label: t('tool.edit'), readOnly };
    case 'read':
      return { kind: 'read', label: t('tool.read'), readOnly };
    case 'search':
      return { kind: 'search', label: t('tool.search'), readOnly };
    case 'agent':
      return { kind: 'agent', label: t('tool.agent'), readOnly };
    case 'browser':
      return { kind: 'browser', label: 'Browser', readOnly };
    default:
      return { kind: 'other', label: name || t('tool.generic'), readOnly };
  }
}

/**
 * 工具目标：统一走深度提取，兼容信封 args / JSON 字符串 / 纯文本。
 * 【设计意图 (Why)】不在此处做 60 字符硬截断，改由 CSS `text-overflow: ellipsis` 随列宽自然截断，
 *   避免宽屏下命令被提前截断、右侧大片留白（对标 OpenChamber ToolPart.tsx）。
 */
function shortTarget(args: string): string {
  const target = extractToolTarget(args);
  if (!target) return '';
  const firstLine = target.split('\n')[0].trim();
  return firstLine.length > 240 ? `${firstLine.slice(0, 240)}…` : firstLine;
}

function fileName(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || path;
}

/** 拆出目录前缀与文件名，用于路径双色分层渲染（目录柔暗、文件名高亮） */
function renderSplitPath(path: string): React.ReactElement {
  const normalized = path.replace(/\\/g, '/');
  const slashIdx = normalized.lastIndexOf('/');
  if (slashIdx < 0) {
    return <span className="conv-row__path-file">{path}</span>;
  }
  const dir = normalized.slice(0, slashIdx + 1);
  const file = normalized.slice(slashIdx + 1);
  return (
    <span className="conv-row__path">
      <span className="conv-row__path-dir">{dir}</span>
      <span className="conv-row__path-file">{file}</span>
    </span>
  );
}

/** 提取 Write / Edit 工具的增删行数，对标 OpenChamber +N / -M 统计徽章 */
function extractDiffCounts(
  kind: StreamRowKind,
  args: string,
  view: ReturnType<typeof normalizeToolOutput>
): { added: number; removed: number } | null {
  if (view.kind === 'diff' && view.diff) {
    let added = 0;
    let removed = 0;
    for (const line of view.diff.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) added++;
      else if (line.startsWith('-') && !line.startsWith('---')) removed++;
    }
    if (added > 0 || removed > 0) return { added, removed };
  }
  if (kind !== 'write' && kind !== 'edit') return null;
  try {
    const trimmed = args.trim();
    if (!trimmed.startsWith('{')) return null;
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (kind === 'write') {
      const content = parsed.content ?? parsed.code ?? parsed.text;
      if (typeof content === 'string' && content.length > 0) {
        return { added: content.split('\n').length, removed: 0 };
      }
    }
    if (kind === 'edit') {
      const oldStr = parsed.old_string ?? parsed.oldText ?? parsed.old;
      const newStr = parsed.new_string ?? parsed.newText ?? parsed.new;
      const removed = typeof oldStr === 'string' && oldStr.length > 0 ? oldStr.split('\n').length : 0;
      const added = typeof newStr === 'string' && newStr.length > 0 ? newStr.split('\n').length : 0;
      if (added > 0 || removed > 0) return { added, removed };
    }
  // gate-degrade: 工具 args 非 JSON 时跳过统计，属于可选视觉增强
  } catch {}
  return null;
}

export interface ToolCapsuleProps {
  tool: ConversationToolVM;
  /** 共享秒脉冲；running 时用于实时累加耗时 */
  now?: number;
  /** 是否允许在胶囊外挂出交互动作（只读子 Agent 详情流内禁用） */
  actionEnabled?: boolean;
  onOpenSubagent?: (subagentId: string) => void;
}

export function ToolCapsule({ tool, now, actionEnabled = true, onOpenSubagent }: ToolCapsuleProps): React.ReactElement {
  const presentation = classifyTool(tool.name);
  const target = shortTarget(tool.args);
  // 输出在渲染前统一归一化：信封 JSON 必须拆成正文，绝不原样展示协议
  const view = React.useMemo(() => normalizeToolOutput(tool.output), [tool.output]);
  const liveMs =
    tool.durationMs ??
    (tool.status === 'running' && tool.startedAt ? Math.max(0, (now ?? Date.now()) - tool.startedAt) : undefined);
  const duration = liveMs !== undefined ? `${(liveMs / 1000).toFixed(1)}s` : '';

  // 文件类工具：左侧直接显示文件类型图标，替代通用的工具形状图标；路径采用双色分层
  const isFileTool = Boolean(target) && ['read', 'write', 'edit'].includes(presentation.kind);
  const targetNode: React.ReactNode = isFileTool
    ? renderSplitPath(target)
    : target || undefined;
  const failedExit = view.exitCode !== undefined && view.exitCode !== 0;

  const diffCounts = React.useMemo(
    () => extractDiffCounts(presentation.kind, tool.args, view),
    [presentation.kind, tool.args, view]
  );

  const meta = duration || failedExit || tool.riskInfo ? (
    <>
      {duration ? <span>{duration}</span> : null}
      {failedExit ? <span className="conv-row__exit">{t('flux.exitCode', { code: String(view.exitCode) })}</span> : null}
      {tool.riskInfo ? (
        <span className="conv-row__risk" data-risk-level={tool.riskInfo.risk}>
          {t('interactive.toolRisk.badge', { risk: tool.riskInfo.risk })}
        </span>
      ) : null}
    </>
  ) : undefined;

  const trailing = diffCounts ? (
    <span className="conv-row__diff-stats">
      {diffCounts.added > 0 ? <span className="conv-row__diff-add">+{diffCounts.added}</span> : null}
      {diffCounts.added > 0 && diffCounts.removed > 0 ? <span className="conv-row__diff-sep">/</span> : null}
      {diffCounts.removed > 0 ? <span className="conv-row__diff-del">-{diffCounts.removed}</span> : null}
    </span>
  ) : undefined;

  const delegationAction =
    actionEnabled && tool.name === 'delegate_task' && tool.subagentId ? (
      <button
        type="button"
        className="conv-row__subagent-link"
        data-open-subagent={tool.subagentId}
        onClick={
          onOpenSubagent
            ? (event) => {
                event.stopPropagation();
                onOpenSubagent(tool.subagentId!);
              }
            : undefined
        }
      >
        {t('statusPod.viewExecutionStream')} →
      </button>
    ) : undefined;

  return (
    <StreamRow
      disclosureId={'call:' + tool.id}
      kind={presentation.kind}
      label={presentation.label}
      target={targetNode}
      meta={meta}
      trailing={trailing}
      status={tool.status}
      expandable={hasToolOutput(view) || Boolean(tool.riskInfo)}
      title={target}
      iconOverride={isFileTool ? <FileTypeIcon filePath={target} /> : undefined}
      action={delegationAction}
    >
      <ToolOutput view={view} riskInfo={tool.riskInfo} />
    </StreamRow>
  );
}

export interface ToolSectionProps {
  messageId: string;
  tools: ConversationToolVM[];
  /**
   * 当前行是否处于流式生成态（默认 false）。
   * 【设计意图 (Why)】流式期间 `#msg-tools-<id>` 由宿主 `toolPatchQueue` 直写 `innerHTML`，
   *   流式态挂载空壳（`key="streaming"`）保证单一 DOM 所有者；收口态切换 `key="settled"`
   *   让 React 在单次 commit 中原子替换外壳并挂载 `<ToolBlocks>`，杜绝 `toolsChildren: 2` 重复节点。
   */
  isStreaming?: boolean;
  readOnly?: boolean;
  actionEnabled?: boolean;
  onOpenSubagent?: (subagentId: string) => void;
}

function ReadGroup({
  tools,
  now,
  actionEnabled = true,
  onOpenSubagent,
}: {
  tools: ConversationToolVM[];
  now?: number;
  actionEnabled?: boolean;
  onOpenSubagent?: (subagentId: string) => void;
}): React.ReactElement {
  return (
    <StreamRow
      disclosureId={'group:' + tools[0].id}
      kind="read"
      label={t('tool.readGroup', { count: String(tools.length) })}
      target={
        <span className="conv-row__chips">
          {tools.map((tool) => (
            <span key={tool.id} className="conv-row__chip">
              {fileName(shortTarget(tool.args))}
            </span>
          ))}
        </span>
      }
      expandable
    >
      <div className="conv-row__group">
        {tools.map((tool) => (
          <ToolCapsule key={tool.id} tool={tool} now={now} actionEnabled={actionEnabled} onOpenSubagent={onOpenSubagent} />
        ))}
      </div>
    </StreamRow>
  );
}

/**
 * 工具区块内容（不含 #msg-tools 外壳）。
 *
 * 【设计意图 (Why)】
 *   React 全量渲染与流式补丁通道必须产出同一份结构，否则流式期间一套样式、
 *   收敛后又变成另一套，用户会看到明显的形态跳变。
 *   把内容抽成独立组件后，两条通道都渲染 ToolBlocks。
 */
export function ToolBlocks({
  tools,
  actionEnabled = true,
  onOpenSubagent,
}: {
  tools: ConversationToolVM[];
  actionEnabled?: boolean;
  onOpenSubagent?: (subagentId: string) => void;
}): React.ReactElement {
  // 只有存在未完成的运行项时才启用秒脉冲，完成态不空转定时器
  const now = useNow(tools.some((tool) => tool.status === 'running' && tool.durationMs === undefined));

  const blocks: React.ReactNode[] = [];
  let index = 0;
  while (index < tools.length) {
    const tool = tools[index];
    if (classifyTool(tool.name).readOnly) {
      let end = index;
      while (end < tools.length && classifyTool(tools[end].name).readOnly) end++;
      const group = tools.slice(index, end);
      blocks.push(
        group.length === 1 ? (
          <ToolCapsule key={group[0].id} tool={group[0]} now={now} actionEnabled={actionEnabled} onOpenSubagent={onOpenSubagent} />
        ) : (
          <ReadGroup key={`read-${group[0].id}`} tools={group} now={now} actionEnabled={actionEnabled} onOpenSubagent={onOpenSubagent} />
        )
      );
      index = end;
    } else {
      blocks.push(<ToolCapsule key={tool.id} tool={tool} now={now} actionEnabled={actionEnabled} onOpenSubagent={onOpenSubagent} />);
      index++;
    }
  }

  // 单工具直通：多包一层折叠会让「一个命令」变成两次点击
  if (tools.length <= 1) {
    return <>{blocks}</>;
  }

  const runningCount = tools.filter((tool) => tool.status === 'running').length;
  const hasRunning = runningCount > 0;
  const completedCount = tools.filter((tool) => tool.status === 'completed').length;
  const failedCount = tools.filter((tool) => tool.status === 'failed').length;
  // 【设计意图 (Why)】打包卡片收起时用户仍需要知道"现在到底在跑什么命令"，
  // 只给"N 个工具执行中"等于让用户盲等。
  const runningTool = tools.find((tool) => tool.status === 'running');
  const runningTarget = runningTool ? shortTarget(runningTool.args) : '';
  const statusSummary = hasRunning
    ? t(failedCount ? 'tool.executingWithFailed' : 'tool.executingSummary', {
        failed: failedCount,
        running: String(runningCount),
        total: String(tools.length),
        completed: String(completedCount),
      })
    : failedCount > 0
    ? t('tool.completedWithFailed', { completed: String(completedCount), failed: String(failedCount) })
    : t('tool.completedAll');

  // Multiple packages can share a turn at settlement. Appending calls must keep
  // each package's identity and never drive the reader's native open state.
  const packageId = 'package:' + tools[0].id;
  return (
    <details
      className="conv-package"
      data-tool-id={packageId}
      data-status={hasRunning ? 'running' : failedCount ? 'failed' : 'completed'}
    >
      <summary className="conv-package__summary">
          <span className="conv-package__icon">
            {hasRunning ? (
              <svg
                className="conv-package__spinner"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
            ) : failedCount ? (
              <CircleAlert aria-hidden="true" size={16} />
            ) : (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 11 12 14 22 4" />
                <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
              </svg>
            )}
          </span>
          <svg
            className="conv-package__expand"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
          <span className="conv-package__title">{t('tool.packageTitle')} <TraceCount count={tools.length} /></span>
          {runningTarget ? (
            <span className="conv-package__cmd" title={runningTarget}>
              {runningTarget}
            </span>
          ) : null}
          <span className="conv-package__status">{statusSummary}</span>
        </summary>
        <div className="conv-package__body">{blocks}</div>
      </details>
  );
}

/**
 * 工具区块外壳：#msg-tools-<id> 锚点必须留在这一层。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 流式补丁通道直写该容器的 innerHTML，锚点若是 details 会把 summary 一起冲掉；
 *   2. 若流式态与收口态复用同一 DOM 节点 key，React 结束流式提交 <ToolBlocks> 时会把新子树
 *      追加到 toolPatchQueue 残留的 DOM 节点旁（实测 toolsChildren === 2）或触发 removeChild 失配。
 * 【约束与规则 (Rules)】
 *   外壳只负责定位与流式/收口态所有权交接，不承载任何内容逻辑；内容一律走 ToolBlocks。
 */
export function ToolSection({
  messageId,
  tools,
  isStreaming = false,
  readOnly = false,
  actionEnabled,
  onOpenSubagent,
}: ToolSectionProps): React.ReactElement | null {
  const effectiveActionEnabled = actionEnabled ?? !readOnly;
  if (readOnly) {
    if (tools.length === 0) return null;
    return (
      <div className="conv-tools">
        <ToolBlocks tools={tools} actionEnabled={effectiveActionEnabled} onOpenSubagent={onOpenSubagent} />
      </div>
    );
  }
  if (isStreaming) {
    return <div key="streaming" className="conv-tools" id={`msg-tools-${messageId}`} />;
  }
  return (
    <div key="settled" className="conv-tools" id={`msg-tools-${messageId}`}>
      <ToolBlocks tools={tools} actionEnabled={effectiveActionEnabled} onOpenSubagent={onOpenSubagent} />
    </div>
  );
}

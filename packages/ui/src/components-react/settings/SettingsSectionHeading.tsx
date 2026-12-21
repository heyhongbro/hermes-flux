import * as React from 'react';
import type { FluxDensity } from '../../tokens/flux.js';

/**
 * 设置分区标题（唯一实现）。
 *
 * 【设计意图 (Why)】
 *   设置页每个分区都是「标题 + 一句解释」。标题与解释若横排对撞，中文解释一长就会把
 *   标题挤成省略号——用户看到的第一件事变成读不完整的句子。这里固定为上下结构：
 *   标题独占一行，解释在下一行可换行。
 *
 * 【约束与规则 (Rules)】
 *   1. 标题字阶 `text-section`（14px/600），解释字阶 `text-caption`（11px/500）；
 *      【为什么用 14px】扁平排版下用 14px/600 与 13px 行标签拉开字重层级，
 *      16px 会显得压过正文；
 *   2. 解释允许换行，不 `truncate`，不做单行椭圆；
 *   3. `meta` 是可选计数徽标，钉在标题右侧，不参与宽度竞争；
 *   4. 本组件不承担分区留白：上方 24px 由父级 `gap-6`、下方 16px 由 `SettingSection` 的
 *      `gap-4` 提供，禁止在这里再叠 margin 造成双份间距。
 */
export function SettingsSectionHeading({
  title,
  hint,
  meta,
  action,
  density,
  compact = false,
}: {
  title: string;
  hint?: string;
  meta?: React.ReactNode;
  density?: FluxDensity;
  compact?: boolean;
  action?: React.ReactNode;
}): React.ReactElement {
  if (compact) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-body font-semibold text-foreground">{title}</h3>
            {meta}
          </div>
          {hint && <p className="text-aux text-muted-foreground">{hint}</p>}
        </div>
        {action}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className={density === 'mobile' ? 'text-aux font-medium text-muted-foreground' : 'text-section font-semibold text-foreground'}>{title}</h3>
          {meta ? <span className="flex shrink-0 items-center gap-2 text-caption text-muted-foreground">{meta}</span> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {hint ? <p className="text-caption text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

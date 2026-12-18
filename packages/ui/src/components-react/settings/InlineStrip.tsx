import * as React from 'react';
import { Surface } from '../primitives/Surface.js';

/**
 * 行内条：贴在某个列表行内部的浅底说明 + 控件区。
 *
 * 【设计意图 (Why)】
 *   「在行内就地做一件事」的形态在本页有两处真实消费：绑定确认条与订阅登录面板。
 *   它们的内距、圆角、底色与标题/提示的层级关系必须同源，否则同一页会漂出
 *   px-2 / px-3 / p-3 三种横向内距与两套标题字阶。提供商读取失败提示是多行告警列表，
 *   形态不同，仍由调用方自行渲染。
 *
 * 【防范的历史坑 (Pitfall)】
 *   确认条第一版在被删掉的密钥输入块原位重写了一遍容器类串，于是同一个文件里出现
 *   两份 `flex flex-col gap-2 rounded-panel border border-border-subtle bg-panel`。
 *   改为无边框纯哑光派生表面 `surface-raised` 后，5 套皮肤下均与外层卡片拉开层次而无盒中盒线。
 *
 * 【约束与规则 (Rules)】
 *   1. 横向内距统一 12px（`px-3`）、纵向 12px（`py-3`），与 4px 栅格同族；
 *   2. 标题用 `text-aux` + `font-medium`，提示用 `text-caption` + `text-muted-foreground`；
 *      【为什么不用 text-body】本条的标题与 11px 提示、28px 按钮同处一行密集区，
 *      13px 标题会把整条视觉重心压到和行标题同级，用户读起来像"弹了一个大框"；
 *   3. `role="group"` 必须有名字：`title`+`titleId` 成对，或退到 `label`，
 *      三者都不给就是无名分组，读屏只会念"组"；
 *   4. `busy` 只映射到 `aria-busy`，不禁用任何控件——禁用是控件自己的语义。
 */
type InlineStripHeading =
  | { title: string; titleId: string; label?: never }
  | { title?: never; titleId?: never; label: string };

export function InlineStrip({
  id,
  hint,
  busy = false,
  surface = 'raised',
  testId,
  dataStatus,
  children,
  ...heading
}: InlineStripHeading & {
  id?: string;
  hint?: string;
  busy?: boolean;
  /** 默认 `raised`；若嵌在 `<Surface level="raised">` 内部，传入 `nested` 回退至 `bg-popover`；移动端 L1 全屏页传入 `card`。 */
  surface?: 'raised' | 'nested' | 'card';
  testId?: string;
  dataStatus?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const title = heading.title;
  const titleId = heading.titleId;
  const label = heading.label;
  const body = (
    <>
      {title || hint ? (
        <div className="flex flex-col gap-1">
          {title ? (
            <span id={titleId} className="text-aux font-medium text-foreground">
              {title}
            </span>
          ) : null}
          {hint ? (
            <span
              className="text-caption text-muted-foreground"
              /*
               * 【规则】提交阶段的进度文案必须可被读屏宣告，否则"点了没反应"对键盘与读屏用户
               *   就是字面事实：按钮全禁用、没有任何文本变化。
               */
              role="status"
              aria-live="polite"
            >
              {hint}
            </span>
          ) : null}
        </div>
      ) : null}
      {children}
    </>
  );

  if (surface === 'card') {
    return (
      <Surface
        id={id}
        data-testid={testId}
        data-login-status={dataStatus}
        role="group"
        aria-labelledby={titleId}
        aria-label={titleId ? undefined : label}
        aria-busy={busy || undefined}
        level="card"
        padding="normal"
        bordered
        specular
        className="flex flex-col gap-2"
      >
        {body}
      </Surface>
    );
  }

  return (
    <div
      id={id}
      data-testid={testId}
      data-login-status={dataStatus}
      role="group"
      aria-labelledby={titleId}
      aria-label={titleId ? undefined : label}
      aria-busy={busy || undefined}
      className={`flex flex-col gap-2 rounded-panel ${surface === 'nested' ? 'bg-popover' : 'surface-raised'} px-3 py-3`}
    >
      {body}
    </div>
  );
}

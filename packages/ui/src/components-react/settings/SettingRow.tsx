import type { FluxDensity } from '../../tokens/flux.js';
import * as React from 'react';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';
import { cn } from '../../lib/utils.js';

/**
 * 设置项行骨架（唯一实现）。
 *
 * 【设计意图 (Why)】
 *   设置页有两种真实形态：横向行（左标签 + 右控件）与纵向字段（标签压在控件上方）。
 *   形态不同，但内距、字阶、标签与提示的关系必须同源，否则每个面板都会漂出一套
 *   自己认为"看起来差不多"的间距，最终同一页里出现三种 8px / 6px / 10px 的跳动。
 *   本文件是这两种形态的唯一落点，其他面板禁止手写 `<label className="flex ...">`。
 *
 * 【防范的历史坑 (Pitfall)】
 *   历史实现里 `SettingRow` 寄生在 SettingsModal 内部且未导出，于是新面板只能复制一份
 *   `<label flex flex-col gap-1>` —— 两份骨架的 border、py、gap 全部不一致，属设计系统
 *   第 4 条点名的同构复制。
 *
 * 【约束与规则 (Rules)】
 *   1. 只用语义 Token 与 4px 网格整数档，不写色值、不写小数间距；
 *   2. 横向行与纵向字段的标签统一用 `text-body`（13px），
 *      纵向字段靠 `text-muted-foreground` 与控件值保持主次，避免标签与按钮同档导致信息阶梯塌平；
 *   3. 控件区永远 `shrink-0`（横向）或 `w-full`（纵向），不参与文字换行竞争；
 *   4. 扁平排版（用户裁决 2026-12-01）：分区与行都不画底色/边框/分隔线，
 *      层次由 `SettingsSectionHeading` 的字阶与分区留白承担；
 *      默认行使用 `py-3`，2.0 桌面行由 SettingGroup 统一分配间距，避免首尾重复留白。
 */

/** 横向行：左标签右控件。用于开关、选择器、行内动作。 */
export function SettingRow({
  label,
  hint,
  htmlFor,
  onLabelActivate,
  disabled = false,
  density,
  anchorId,
  children,
}: {
  label: string;
  hint?: React.ReactNode;
  htmlFor?: string;
  /**
   * 控件不是原生表单元素（如 Radix Switch 渲染为 button）时的整行激活回调。
   * 【为什么需要】`label[for]` 只对 labelable 元素生效，对 `button[role=switch]` 无效，
   *   不给回调时点标签没有任何反应，热区只剩行尾那个 32px 的开关。
   */
  onLabelActivate?: () => void;
  /** 禁用状态：同步禁用可点击标签按钮，避免锁定态下仍可聚焦/误触发。 */
  disabled?: boolean;
  density?: FluxDensity;
  /** 检索跳转锚点；设置中心按此定位并做一次性高亮。 */
  anchorId?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const mobile = density === 'mobile';
  const body = (
    <>
      <div className="min-w-0">
        {onLabelActivate ? (
          <button
            type="button"
            disabled={disabled}
            onClick={onLabelActivate}
            className={cn(
              'inline-flex items-center text-left text-body text-foreground disabled:cursor-not-allowed disabled:opacity-60',
              mobile ? (hint ? 'min-h-7 w-full' : 'min-h-11 w-full') : 'min-h-7',
            )}
          >
            {label}
          </button>
        ) : (
          <label htmlFor={htmlFor} className="block text-body text-foreground">
            {label}
          </label>
        )}
        {hint ? <p className={cn('mt-1 text-muted-foreground', density ? 'text-aux' : 'text-caption')}>{hint}</p> : null}
      </div>
      <div className={cn('flex shrink-0 items-center gap-2', mobile && hint && 'pt-1')}>{children}</div>
    </>
  );
  if (!density) {
    return <div data-settings-anchor={anchorId} className="flex items-start justify-between gap-6 py-3">{body}</div>;
  }
  return (
    <div data-settings-anchor={anchorId} className={cn(
      'flex justify-between gap-6',
      mobile && 'min-h-14 px-4 py-2',
      mobile && hint ? 'items-start' : 'items-center',
    )}>{body}</div>
  );
}

/** 纵向字段：标签在上，控件撑满。用于表单输入。 */
export function SettingField({
  label,
  meta,
  htmlFor,
  anchorId,
  className,
  children,
}: {
  label: string;
  /** 标题右侧附属信息（如已选数量计数）。 */
  meta?: React.ReactNode;
  htmlFor?: string;
  /** 检索跳转锚点；设置中心按此定位并做一次性高亮。 */
  anchorId?: string;
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className={cn('flex flex-col gap-2', className)} data-settings-anchor={anchorId}>
      {meta !== undefined ? (
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={htmlFor} className="text-body text-muted-foreground">
            {label}
          </label>
          {meta}
        </div>
      ) : (
        <label htmlFor={htmlFor} className="text-body text-muted-foreground">
          {label}
        </label>
      )}
      {children}
    </div>
  );
}

/** 设置大区容器：分区只靠 24px 留白与标题字阶分开，不画底色、边框与分隔线。 */
export function SettingSection({
  className,
  anchorId,
  children,
}: {
  className?: string;
  /** 检索跳转锚点；设置中心按此定位并做一次性高亮。 */
  anchorId?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <section
      data-settings-anchor={anchorId}
      className={cn('flex flex-col gap-4', className)}
    >
      {children}
    </section>
  );
}

/**
 * 内嵌分组容器（扁平）。
 *
 * 【设计意图】分组语义仍然存在（一组相关设置项），但不再用托盘/卡片表达：
 *   零底色、零边框、零内距，行与分区标题左缘严格对齐；
 *   标题层级由 `SettingsSectionHeading` 控制，分区间距由外层布局统一分配。
 * 【防范的历史坑】历史实现给托盘加 `px-4`，行文字比分区标题内缩 16px，
 *   扁平化后这种缩进会被读成"没对齐"，所以内距一并收掉。
 */
export function SettingInset({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className={cn('flex flex-col', className)}>
      {children}
    </div>
  );
}

export function settingsStack(density: FluxDensity): string {
  return density === 'mobile' ? 'flex flex-col gap-6 px-2 pt-2' : 'flex flex-col gap-6 tall:gap-8 taller:gap-10';
}

export function settingSectionGap(density: FluxDensity): string {
  return density === 'desktop' ? 'gap-3 tall:gap-4' : 'gap-2';
}

export function settingRowsGap(density: FluxDensity): string | undefined {
  return density === 'desktop' ? 'gap-4 tall:gap-5 taller:gap-6' : undefined;
}

/** 2.0 偏好分组。桌面让行与行之间产生留白，移动端沿用行内触控高度。 */
export function SettingGroup({ title, density, children }: {
  title: string;
  density: FluxDensity;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <SettingSection className={settingSectionGap(density)}>
      <SettingsSectionHeading density={density} title={title} />
      <SettingInset
        className={
          density === 'mobile'
            ? 'divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card'
            : settingRowsGap(density)
        }
      >
        {children}
      </SettingInset>
    </SettingSection>
  );
}

/** 双栏字段网格：用于并排表单输入。 */
export function SettingTwoColumn({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return <div className={cn('grid grid-cols-1 gap-4 sm:grid-cols-2', className)}>{children}</div>;
}

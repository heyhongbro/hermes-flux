import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils.js';

const badgeVariants = cva('inline-flex items-center gap-1 rounded-full px-2 text-caption font-medium transition-colors', {
  /**
   * 设计意图 (Why)：
   *   徽标是"状态标注"，不是主要操作。default 用实心主色（bg-primary）会让一处行尾标签
   *   比对侧的主按钮还抢眼，直接违反"强调色控制在 5% 以内"；规范给徽标的强调形态是
   *   「主色微透底 + 主色描边 + 前景文字」，这里照此实现。
   * 约束与规则 (Rules)：
   *   实心主色只保留给真正的操作按钮；徽标禁止出现 bg-primary。
   */
  variants: {
    variant: {
      default: 'border-primary-border bg-primary-subtle text-foreground',
      secondary: 'border-transparent bg-secondary text-secondary-foreground',
      outline: 'border-border text-foreground',
      destructive: 'badge-tint-destructive',
      warning: 'badge-tint-warning',
      info: 'badge-tint-cloud',
      success: 'surface-success-pill',
    },
    size: {
      default: 'border py-1',
      status: 'py-badge leading-badge',
    },
  },
  defaultVariants: { variant: 'default', size: 'default' },
});

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}
export function Badge({ className, variant, size, ...props }: BadgeProps): React.ReactElement {
  return <span className={cn(badgeVariants({ variant, size }), className)} {...props} />;
}

import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils.js';

/**
 * 场景与尺寸见 docs/design-system/buttons.md。常规操作使用 action，
 * outline 在两端均使用 card 底色，避免继承页面或工具栏的背景色。
 */
const buttonVariants = cva('box-border inline-flex items-center justify-center gap-2 rounded-card border border-transparent text-body font-medium tracking-wide transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50', {
  variants: {
    variant: {
      default: 'btn-tint-primary',
      secondary: 'bg-secondary text-secondary-foreground border-border-subtle hover:bg-card-hover active:bg-card-active',
      outline: 'border-border bg-card text-foreground hover:bg-card-hover active:bg-card-active',
      ghost: 'bg-transparent text-foreground hover:bg-card-hover active:bg-card-active',
      destructive: 'btn-tint-destructive',
      link: 'bg-transparent text-info hover:bg-card-hover active:bg-card-active',
      'ghost-destructive': 'bg-transparent text-destructive hover:bg-card-hover active:bg-card-active',
    },
    /*
     * 【设计意图 (Why)】xs 档服务"贴在密集行内的确认动作"（行内确认条、行内表单），
     *   这类场景的按钮与 11~12px 的说明文字同排，用 sm 的 32px 高度 + 13px 字号会把
     *   一整条说明压成三行大字，用户的评价是"按钮太大、字体太大、太丑"。
     * 【约束与规则 (Rules)】xs 是桌面端下限：h-7 = 28px，恰好等于审查规范的
     *   桌面触控热区下限 28px，禁止再往下开档；移动端使用 density="mobile"（min-h-11 = 44px）。
     */
    size: {
      default: 'h-9 px-4 py-2',
      action: 'h-8 px-3',
      sm: 'h-8 px-3',
      xs: 'h-7 px-2 text-aux',
      lg: 'h-10 px-6',
      icon: 'size-9',
      'icon-sm': 'size-8',
      'icon-xs': 'size-7',
    },
    density: {
      desktop: '',
      mobile: 'min-h-11 min-w-11',
    },
  },
  compoundVariants: [
    {
      density: 'mobile',
      size: 'action',
      className: 'h-auto px-4 py-2 text-action',
    },
    {
      density: 'mobile',
      size: 'sm',
      className: 'relative h-8 min-h-8 min-w-8 px-3 text-aux after:absolute after:-inset-y-2 after:inset-x-0 after:content-[""]',
    },
    {
      density: 'mobile',
      size: 'xs',
      className: 'relative h-7 min-h-7 min-w-7 px-2 text-aux after:absolute after:-inset-y-2 after:inset-x-0 after:content-[""]',
    },
    {
      density: 'mobile',
      size: 'icon-sm',
      className: 'relative size-8 min-h-8 min-w-8 after:absolute after:-inset-2 after:content-[""]',
    },
    {
      density: 'mobile',
      size: 'icon-xs',
      className: 'relative size-7 min-h-7 min-w-7 after:absolute after:-inset-2 after:content-[""]',
    },
  ],
  defaultVariants: { variant: 'default', size: 'default', density: 'desktop' },
});

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> { asChild?: boolean }

export function Button({ className, variant, size, density, asChild = false, ...props }: ButtonProps): React.ReactElement {
  const Component = asChild ? Slot : 'button';
  return (
    <Component
      className={cn(buttonVariants({ variant, size, density }), className)}
      data-variant={variant ?? 'default'}
      data-action-size={size === 'action' ? 'true' : undefined}
      data-density={density ?? 'desktop'}
      {...props}
    />
  );
}

export { buttonVariants };

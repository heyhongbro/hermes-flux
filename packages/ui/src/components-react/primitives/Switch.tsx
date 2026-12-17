import * as React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils.js';

/**
 * Switch — 全站唯一开关原语（Desktop 与 Mobile 共用同一套皮肤语义与胶囊几何）。
 *
 * 约束与规则(Rules)：
 *   1. `data-atom="switch"` 锁定原语身份，禁止外部 CSS 或业务 className 覆写开关轨道/滑块色值；
 *   2. 浅/深双极皮肤统一使用高对比中性真值（`bg-foreground` 轨道 + `bg-background` 滑块），与浅色 `btn-tint-primary` 保持协调；
 *   3. `density="mobile"` 通过 `after:absolute after:-inset-4` 扩出 `>= 44px`（64×48px，因 Root 含 border-2 致 padding-box 高 16px）触控热区，不拉伸 36×20 胶囊视觉。
 */
const switchVariants = cva(
  'peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent bg-card-active ring-1 ring-inset ring-border transition-colors hover:ring-border-strong data-[state=checked]:bg-foreground data-[state=checked]:ring-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      density: {
        desktop: '',
        mobile: 'relative after:absolute after:-inset-4 after:content-[""]',
      },
    },
    defaultVariants: {
      density: 'desktop',
    },
  },
);

export interface SwitchProps
  extends React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>,
    VariantProps<typeof switchVariants> {}

export const Switch = React.forwardRef<React.ElementRef<typeof SwitchPrimitive.Root>, SwitchProps>(
  ({ className, density, ...props }, ref) => (
    <SwitchPrimitive.Root
      ref={ref}
      data-atom="switch"
      data-density={density ?? 'desktop'}
      className={cn(switchVariants({ density }), className)}
      {...props}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block size-4 rounded-full bg-muted-foreground shadow-card ring-0 transition-transform data-[state=checked]:translate-x-4 data-[state=checked]:bg-background data-[state=unchecked]:translate-x-0" />
    </SwitchPrimitive.Root>
  ),
);
Switch.displayName = SwitchPrimitive.Root.displayName;

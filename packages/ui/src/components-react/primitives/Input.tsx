import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils.js';

const inputVariants = cva(
  'box-border flex w-full rounded-card text-foreground transition-colors placeholder:text-muted-foreground focus:outline-none focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      variant: {
        field: 'border border-border bg-input focus:border-border-strong focus-visible:border-border-strong focus-visible:ring-1 focus-visible:ring-ring/30',
        ghost: 'border border-transparent bg-transparent focus:ring-0 focus-visible:ring-0',
      },
      size: {
        default: 'h-9 px-3 py-1 text-body',
        sm: 'h-8 px-3 py-1 text-body',
        xs: 'h-7 px-2 py-1 text-aux',
      },
      density: {
        desktop: '',
        mobile: 'min-h-11 px-3 py-2 text-body',
      },
    },
    defaultVariants: {
      variant: 'field',
      size: 'default',
      density: 'desktop',
    },
  },
);

export interface InputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'>,
    VariantProps<typeof inputVariants> {}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, variant, size, density, ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      data-atom="input"
      className={cn(inputVariants({ variant, size, density }), className)}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

export { inputVariants };

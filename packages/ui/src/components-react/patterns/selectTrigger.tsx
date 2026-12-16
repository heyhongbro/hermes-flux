import { cva } from 'class-variance-authority';

/** Shared trigger style variants for Select, ModelSelector, and ModelPicker. */
export const selectTriggerVariants = cva(
  'box-border flex w-full cursor-pointer items-center gap-2 text-left text-foreground transition-colors focus:outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      variant: {
        field: 'rounded-card border border-border bg-input hover:bg-card-hover focus-visible:border-border-strong',
        subtle: 'rounded-card border border-border-subtle bg-card hover:border-border hover:bg-card-hover focus-visible:border-border-strong',
        ghost: 'rounded-card border border-transparent bg-transparent hover:bg-card-hover',
      },
      size: {
        default: 'h-9 px-3 text-body',
        sm: 'h-8 px-3 text-aux',
        xs: 'h-7 px-2 text-caption',
      },
      density: {
        desktop: '',
        mobile: 'min-h-11 px-3 text-body',
      },
    },
    defaultVariants: {
      variant: 'field',
      size: 'default',
      density: 'desktop',
    },
  },
);

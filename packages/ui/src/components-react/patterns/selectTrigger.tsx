import { cva } from 'class-variance-authority';

/** Shared trigger style variants for Select, ModelSelector, and ModelPicker. */
export const selectTriggerVariants = cva(
  'box-border flex w-full items-center gap-2 rounded-card text-left text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      variant: {
        field: 'border border-border bg-input hover:bg-card-hover focus-visible:border-border-strong',
        ghost: 'border border-transparent bg-transparent hover:bg-card-hover',
      },
      size: {
        default: 'h-9 px-3 text-body',
        sm: 'h-8 px-3 text-body',
        xs: 'h-7 px-2 text-aux',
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

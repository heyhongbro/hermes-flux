import { cva } from 'class-variance-authority';

/** Shared trigger style variants for Select, ModelSelector, and ModelPicker. */
export const selectTriggerVariants = cva(
  'box-border flex cursor-pointer items-center gap-2 text-left text-foreground transition-colors focus:outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      variant: {
        field: 'rounded-card border border-border bg-input hover:bg-card-hover focus-visible:border-border-strong',
        subtle: 'rounded-card border border-border-subtle bg-card hover:border-border hover:bg-card-hover focus-visible:border-border-strong',
        ghost: 'rounded-card border border-transparent bg-transparent hover:bg-card-hover',
        pill: 'rounded-full border border-border-subtle bg-card shadow-card hover:border-border hover:bg-card-hover focus-visible:border-border-strong',
        tinted: 'rounded-card border border-primary/25 bg-primary-subtle text-foreground hover:bg-card-hover focus-visible:border-border-strong',
      },
      size: {
        default: 'h-9 px-3 text-body',
        sm: 'h-8 px-3 text-aux',
        xs: 'h-7 px-2 text-caption',
      },
      density: {
        desktop: '',
        mobile: 'px-3 text-body',
      },
      fit: {
        full: 'w-full',
        auto: 'w-auto shrink-0',
      },
      touchHalo: {
        false: '',
        true: "relative after:pointer-events-auto after:absolute after:-inset-y-2 after:-inset-x-1 after:content-['']",
      },
    },
    compoundVariants: [
      {
        density: 'mobile',
        touchHalo: false,
        className: 'min-h-11',
      },
    ],
    defaultVariants: {
      variant: 'field',
      size: 'default',
      density: 'desktop',
      fit: 'full',
      touchHalo: false,
    },
  },
);

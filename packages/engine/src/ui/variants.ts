import { cva, type VariantProps } from 'class-variance-authority';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
        destructive: 'bg-destructive/90 text-destructive-foreground shadow-xs hover:bg-destructive',
        outline:
          'border border-input bg-background/80 text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground',
        secondary: 'bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80',
        ghost: 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
        active:
          'border border-neutral-400/50 bg-neutral-100 text-neutral-950 shadow-xs hover:bg-neutral-200',
      },
      size: {
        default: 'h-8 px-3 py-1.5',
        sm: 'h-7 rounded-md px-2.5 text-[11px]',
        xs: 'h-6 rounded px-2 text-[11px]',
        lg: 'h-9 rounded-md px-4 text-sm',
        icon: 'size-7',
      },
    },
    defaultVariants: {
      variant: 'outline',
      size: 'sm',
    },
  },
);

export type ButtonVariantProps = VariantProps<typeof buttonVariants>;

export const badgeVariants = cva(
  'inline-flex items-center justify-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors select-none',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-border bg-secondary text-secondary-foreground',
        outline: 'border-border bg-background/60 text-muted-foreground',
        destructive: 'border-destructive/40 bg-destructive/20 text-red-200',
        warning: 'border-amber-500/35 bg-amber-500/15 text-amber-200',
        success: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
);

export type BadgeVariantProps = VariantProps<typeof badgeVariants>;

export const shadcnSurface = {
  card: 'rounded-xl border border-border bg-card/92 text-card-foreground shadow-xl backdrop-blur-md',
  hudPanel:
    'rounded-lg border border-border bg-neutral-950/82 text-foreground shadow-lg backdrop-blur-md',
  progressTrack: 'relative h-2 w-full overflow-hidden rounded-full bg-secondary',
  progressIndicator: 'h-full rounded-full bg-primary transition-[width] duration-150 ease-out',
  kbd: 'pointer-events-none inline-flex h-5 items-center justify-center gap-1 rounded border border-border bg-muted px-1.5 font-mono text-[10.5px] font-medium text-muted-foreground select-none',
  input:
    'flex h-7 w-full min-w-0 rounded-md border border-input bg-neutral-900/90 px-2.5 py-1 text-xs text-foreground shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring outline-none disabled:cursor-not-allowed disabled:opacity-50',
  select:
    'flex h-7 w-full min-w-0 rounded-md border border-input bg-neutral-900/90 px-2 py-0.5 text-xs text-foreground shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring outline-none disabled:cursor-not-allowed disabled:opacity-50',
} as const;

import { Toggle as TogglePrimitive } from '@base-ui/react/toggle';
import { cva, type VariantProps } from 'class-variance-authority';
import { composeClassName } from '../../lib/base-ui';

export const toggleVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors outline-none select-none cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45 data-[pressed]:bg-neutral-100 data-[pressed]:text-neutral-950 data-[pressed]:shadow-xs',
  {
    variants: {
      variant: {
        default:
          'bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground',
        outline:
          'border border-input bg-neutral-900/80 text-muted-foreground shadow-xs hover:bg-accent hover:text-accent-foreground data-[pressed]:border-neutral-300',
      },
      size: {
        default: 'h-7 min-w-7 px-2',
        sm: 'h-6 min-w-6 px-1.5 text-[11px]',
        lg: 'h-8 min-w-8 px-2.5',
        icon: 'size-7',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export type ToggleVariantProps = VariantProps<typeof toggleVariants>;

export interface ToggleProps<Value extends string = string>
  extends TogglePrimitive.Props<Value>, ToggleVariantProps {}

export function Toggle<Value extends string = string>({
  className,
  variant,
  size,
  ...props
}: ToggleProps<Value>) {
  return (
    <TogglePrimitive<Value>
      data-slot="toggle"
      className={composeClassName(toggleVariants({ variant, size }), className)}
      {...props}
    />
  );
}

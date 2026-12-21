import { Switch as SwitchPrimitive } from '@base-ui/react/switch';
import { composeClassName } from '../../lib/base-ui';

export type SwitchProps = SwitchPrimitive.Root.Props;

export function Switch({ className, ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={composeClassName(
        'peer inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border border-border bg-neutral-800 p-0.5 shadow-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 data-[checked]:border-primary/40 data-[checked]:bg-primary data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-3 rounded-full bg-neutral-300 shadow-sm transition-transform duration-150 data-[checked]:translate-x-3 data-[checked]:bg-primary-foreground"
      />
    </SwitchPrimitive.Root>
  );
}

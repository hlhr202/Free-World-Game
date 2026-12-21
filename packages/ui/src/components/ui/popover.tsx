import type { HTMLAttributes } from 'react';
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { composeClassName, resolveTriggerRender } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

export function Popover(props: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

export interface PopoverTriggerProps extends PopoverPrimitive.Trigger.Props {
  asChild?: boolean | undefined;
}

export function PopoverTrigger({ asChild, render, children, ...props }: PopoverTriggerProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <PopoverPrimitive.Trigger data-slot="popover-trigger" render={resolved.render} {...props}>
      {resolved.children}
    </PopoverPrimitive.Trigger>
  );
}

export interface PopoverContentProps extends PopoverPrimitive.Popup.Props {
  side?: PopoverPrimitive.Positioner.Props['side'];
  align?: PopoverPrimitive.Positioner.Props['align'];
  sideOffset?: PopoverPrimitive.Positioner.Props['sideOffset'];
  alignOffset?: PopoverPrimitive.Positioner.Props['alignOffset'];
}

export function PopoverContent({
  className,
  side = 'bottom',
  align = 'center',
  sideOffset = 6,
  alignOffset = 0,
  ...props
}: PopoverContentProps) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        className="z-[120] outline-none"
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={composeClassName(
            'w-72 rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-xl outline-none backdrop-blur-md transition-[opacity,transform] duration-120 data-[starting-style]:scale-98 data-[starting-style]:opacity-0 data-[ending-style]:scale-98 data-[ending-style]:opacity-0',
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

export interface PopoverCloseProps extends PopoverPrimitive.Close.Props {
  asChild?: boolean | undefined;
}

export function PopoverClose({ asChild, render, children, ...props }: PopoverCloseProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <PopoverPrimitive.Close data-slot="popover-close" render={resolved.render} {...props}>
      {resolved.children}
    </PopoverPrimitive.Close>
  );
}

export function PopoverHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="popover-header"
      className={cn('mb-2 flex flex-col gap-1', className)}
      {...props}
    />
  );
}

export function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={composeClassName('text-xs font-semibold text-foreground', className)}
      {...props}
    />
  );
}

export function PopoverDescription({ className, ...props }: PopoverPrimitive.Description.Props) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={composeClassName('text-[11px] text-muted-foreground', className)}
      {...props}
    />
  );
}

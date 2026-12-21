import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { composeClassName, resolveTriggerRender } from '../../lib/base-ui';
import { shadcnSurface } from './variants';

export function TooltipProvider({
  delay = 350,
  closeDelay = 0,
  timeout = 300,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return (
    <TooltipPrimitive.Provider delay={delay} closeDelay={closeDelay} timeout={timeout} {...props} />
  );
}

export function Tooltip(props: TooltipPrimitive.Root.Props) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

export interface TooltipTriggerProps extends TooltipPrimitive.Trigger.Props {
  asChild?: boolean | undefined;
}

export function TooltipTrigger({ asChild, render, children, ...props }: TooltipTriggerProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <TooltipPrimitive.Trigger data-slot="tooltip-trigger" render={resolved.render} {...props}>
      {resolved.children}
    </TooltipPrimitive.Trigger>
  );
}

export interface TooltipContentProps extends TooltipPrimitive.Popup.Props {
  side?: TooltipPrimitive.Positioner.Props['side'];
  align?: TooltipPrimitive.Positioner.Props['align'];
  sideOffset?: TooltipPrimitive.Positioner.Props['sideOffset'];
  alignOffset?: TooltipPrimitive.Positioner.Props['alignOffset'];
  shortcut?: string | undefined;
}

export function TooltipContent({
  className,
  side = 'top',
  align = 'center',
  sideOffset = 6,
  alignOffset = 0,
  shortcut,
  children,
  ...props
}: TooltipContentProps) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        className="z-[120] outline-none"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={composeClassName(
            'inline-flex items-center gap-2 rounded-md border border-border bg-neutral-950/96 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-lg backdrop-blur-sm select-none data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 transition-opacity duration-100',
            className,
          )}
          {...props}
        >
          <span>{children}</span>
          {shortcut && <kbd className={shadcnSurface.kbd}>{shortcut}</kbd>}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

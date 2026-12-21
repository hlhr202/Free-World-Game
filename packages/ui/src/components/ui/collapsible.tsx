import { Collapsible as CollapsiblePrimitive } from '@base-ui/react/collapsible';
import { composeClassName, resolveTriggerRender } from '../../lib/base-ui';

export type CollapsibleProps = CollapsiblePrimitive.Root.Props;

export function Collapsible({ className, ...props }: CollapsibleProps) {
  return (
    <CollapsiblePrimitive.Root
      data-slot="collapsible"
      className={composeClassName('flex flex-col', className)}
      {...props}
    />
  );
}

export interface CollapsibleTriggerProps extends CollapsiblePrimitive.Trigger.Props {
  asChild?: boolean | undefined;
}

export function CollapsibleTrigger({
  asChild,
  render,
  children,
  className,
  ...props
}: CollapsibleTriggerProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <CollapsiblePrimitive.Trigger
      data-slot="collapsible-trigger"
      render={resolved.render}
      className={composeClassName('cursor-pointer outline-none select-none', className)}
      {...props}
    >
      {resolved.children}
    </CollapsiblePrimitive.Trigger>
  );
}

export type CollapsibleContentProps = CollapsiblePrimitive.Panel.Props;

export function CollapsibleContent({ className, ...props }: CollapsibleContentProps) {
  return (
    <CollapsiblePrimitive.Panel
      data-slot="collapsible-content"
      className={composeClassName(
        'overflow-hidden text-xs transition-[height] duration-150 ease-out',
        className,
      )}
      {...props}
    />
  );
}

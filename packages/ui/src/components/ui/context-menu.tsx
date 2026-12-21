import { createContext, useContext, type HTMLAttributes } from 'react';
import { ContextMenu as ContextMenuPrimitive } from '@base-ui/react/context-menu';
import { Check, ChevronRight, Circle } from 'lucide-react';
import { composeClassName, resolveTriggerRender } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

const InsideContextGroupContext = createContext(false);

export function ContextMenu(props: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

export interface ContextMenuTriggerProps extends ContextMenuPrimitive.Trigger.Props {
  asChild?: boolean | undefined;
}

export function ContextMenuTrigger({
  asChild,
  render,
  children,
  ...props
}: ContextMenuTriggerProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      render={resolved.render}
      {...props}
    >
      {resolved.children}
    </ContextMenuPrimitive.Trigger>
  );
}

export interface ContextMenuContentProps extends ContextMenuPrimitive.Popup.Props {
  side?: ContextMenuPrimitive.Positioner.Props['side'];
  align?: ContextMenuPrimitive.Positioner.Props['align'];
  sideOffset?: ContextMenuPrimitive.Positioner.Props['sideOffset'];
  alignOffset?: ContextMenuPrimitive.Positioner.Props['alignOffset'];
}

export function ContextMenuContent({
  className,
  side,
  align,
  sideOffset,
  alignOffset,
  ...props
}: ContextMenuContentProps) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        className="z-[120] outline-none"
      >
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          className={composeClassName(
            'min-w-44 overflow-hidden rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-xl outline-none backdrop-blur-md transition-[opacity,transform] duration-100 data-[starting-style]:scale-98 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
            className,
          )}
          {...props}
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

export interface ContextMenuItemProps extends ContextMenuPrimitive.Item.Props {
  inset?: boolean | undefined;
  variant?: 'default' | 'destructive' | undefined;
}

export function ContextMenuItem({
  className,
  inset,
  variant = 'default',
  ...props
}: ContextMenuItemProps) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset || undefined}
      data-variant={variant}
      className={composeClassName(
        cn(
          'relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none select-none transition-colors',
          'data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
          'data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
          variant === 'destructive' &&
            'text-red-300 data-[highlighted]:bg-destructive/25 data-[highlighted]:text-red-200',
          inset && 'pl-7',
        ),
        className,
      )}
      {...props}
    />
  );
}

export function ContextMenuCheckboxItem({
  className,
  children,
  ...props
}: ContextMenuPrimitive.CheckboxItem.Props) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      className={composeClassName(
        'relative flex cursor-default items-center gap-2 rounded-md py-1.5 pr-2 pl-7 text-xs outline-none select-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <ContextMenuPrimitive.CheckboxItemIndicator>
          <Check className="size-3.5 text-foreground" />
        </ContextMenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  );
}

export function ContextMenuGroup(props: ContextMenuPrimitive.Group.Props) {
  return (
    <InsideContextGroupContext.Provider value={true}>
      <ContextMenuPrimitive.Group data-slot="context-menu-group" {...props} />
    </InsideContextGroupContext.Provider>
  );
}

export function ContextMenuLabel({
  className,
  inset,
  ...props
}: HTMLAttributes<HTMLDivElement> & { inset?: boolean | undefined }) {
  const insideGroup = useContext(InsideContextGroupContext);
  const labelClasses = cn(
    'px-2 py-1 text-[11px] font-semibold text-muted-foreground select-none',
    inset && 'pl-7',
    className,
  );
  if (insideGroup) {
    return (
      <ContextMenuPrimitive.GroupLabel
        data-slot="context-menu-label"
        className={labelClasses}
        {...props}
      />
    );
  }
  return (
    <div data-slot="context-menu-label" role="presentation" className={labelClasses} {...props} />
  );
}

export function ContextMenuSeparator({
  className,
  ...props
}: ContextMenuPrimitive.Separator.Props) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={composeClassName('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  );
}

export function ContextMenuShortcut({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="context-menu-shortcut"
      className={cn(
        'ml-auto pl-4 font-mono text-[10.5px] tracking-tight text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function ContextMenuRadioGroup(props: ContextMenuPrimitive.RadioGroup.Props) {
  return (
    <InsideContextGroupContext.Provider value={true}>
      <ContextMenuPrimitive.RadioGroup data-slot="context-menu-radio-group" {...props} />
    </InsideContextGroupContext.Provider>
  );
}

export function ContextMenuRadioItem({
  className,
  children,
  ...props
}: ContextMenuPrimitive.RadioItem.Props) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      className={composeClassName(
        'relative flex cursor-default items-center gap-2 rounded-md py-1.5 pr-2 pl-7 text-xs outline-none select-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <ContextMenuPrimitive.RadioItemIndicator>
          <Circle className="size-2 fill-current" />
        </ContextMenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  );
}

export function ContextMenuSub(props: ContextMenuPrimitive.SubmenuRoot.Props) {
  return <ContextMenuPrimitive.SubmenuRoot data-slot="context-menu-sub" {...props} />;
}

export function ContextMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: ContextMenuPrimitive.SubmenuTrigger.Props & { inset?: boolean | undefined }) {
  return (
    <ContextMenuPrimitive.SubmenuTrigger
      data-slot="context-menu-sub-trigger"
      className={composeClassName(
        cn(
          'flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[popup-open]:bg-accent data-[popup-open]:text-accent-foreground',
          inset && 'pl-7',
        ),
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRight className="ml-auto size-3.5 text-muted-foreground" />
    </ContextMenuPrimitive.SubmenuTrigger>
  );
}

export function ContextMenuSubContent({
  className,
  sideOffset = 4,
  ...props
}: ContextMenuContentProps) {
  return (
    <ContextMenuContent
      side="right"
      align="start"
      sideOffset={sideOffset}
      className={className}
      {...props}
    />
  );
}

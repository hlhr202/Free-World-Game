import { createContext, useContext, type HTMLAttributes } from 'react';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { Check, ChevronRight, Circle } from 'lucide-react';
import { composeClassName, resolveTriggerRender } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

const InsideDropdownGroupContext = createContext(false);

export function DropdownMenu(props: MenuPrimitive.Root.Props) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}

export interface DropdownMenuTriggerProps extends MenuPrimitive.Trigger.Props {
  asChild?: boolean | undefined;
}

export function DropdownMenuTrigger({
  asChild,
  render,
  children,
  ...props
}: DropdownMenuTriggerProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" render={resolved.render} {...props}>
      {resolved.children}
    </MenuPrimitive.Trigger>
  );
}

export interface DropdownMenuContentProps extends MenuPrimitive.Popup.Props {
  side?: MenuPrimitive.Positioner.Props['side'];
  align?: MenuPrimitive.Positioner.Props['align'];
  sideOffset?: MenuPrimitive.Positioner.Props['sideOffset'];
  alignOffset?: MenuPrimitive.Positioner.Props['alignOffset'];
}

export function DropdownMenuContent({
  className,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  alignOffset = 0,
  ...props
}: DropdownMenuContentProps) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        className="z-[120] outline-none"
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={composeClassName(
            'min-w-40 overflow-hidden rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-xl outline-none backdrop-blur-md transition-[opacity,transform] duration-100 data-[starting-style]:scale-98 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
            className,
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export interface DropdownMenuItemProps extends MenuPrimitive.Item.Props {
  inset?: boolean | undefined;
  variant?: 'default' | 'destructive' | undefined;
}

export function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  ...props
}: DropdownMenuItemProps) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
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

export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: MenuPrimitive.CheckboxItem.Props) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={composeClassName(
        'relative flex cursor-default items-center gap-2 rounded-md py-1.5 pr-2 pl-7 text-xs outline-none select-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <MenuPrimitive.CheckboxItemIndicator>
          <Check className="size-3.5 text-foreground" />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

export function DropdownMenuGroup(props: MenuPrimitive.Group.Props) {
  return (
    <InsideDropdownGroupContext.Provider value={true}>
      <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
    </InsideDropdownGroupContext.Provider>
  );
}

export function DropdownMenuLabel({
  className,
  inset,
  ...props
}: HTMLAttributes<HTMLDivElement> & { inset?: boolean | undefined }) {
  const insideGroup = useContext(InsideDropdownGroupContext);
  const labelClasses = cn(
    'px-2 py-1 text-[11px] font-semibold text-muted-foreground select-none',
    inset && 'pl-7',
    className,
  );
  if (insideGroup) {
    return (
      <MenuPrimitive.GroupLabel
        data-slot="dropdown-menu-label"
        className={labelClasses}
        {...props}
      />
    );
  }
  return (
    <div data-slot="dropdown-menu-label" role="presentation" className={labelClasses} {...props} />
  );
}

export function DropdownMenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={composeClassName('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  );
}

export function DropdownMenuShortcut({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        'ml-auto pl-4 font-mono text-[10.5px] tracking-tight text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return (
    <InsideDropdownGroupContext.Provider value={true}>
      <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
    </InsideDropdownGroupContext.Provider>
  );
}

export function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: MenuPrimitive.RadioItem.Props) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={composeClassName(
        'relative flex cursor-default items-center gap-2 rounded-md py-1.5 pr-2 pl-7 text-xs outline-none select-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <MenuPrimitive.RadioItemIndicator>
          <Circle className="size-2 fill-current" />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

export function DropdownMenuSub(props: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />;
}

export function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & { inset?: boolean | undefined }) {
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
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
    </MenuPrimitive.SubmenuTrigger>
  );
}

export function DropdownMenuSubContent({
  className,
  sideOffset = 4,
  ...props
}: DropdownMenuContentProps) {
  return (
    <DropdownMenuContent
      side="right"
      align="start"
      sideOffset={sideOffset}
      className={className}
      {...props}
    />
  );
}

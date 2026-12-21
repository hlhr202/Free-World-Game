import { createContext, useContext, type HTMLAttributes } from 'react';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { Menubar as MenubarPrimitive } from '@base-ui/react/menubar';
import { Check, ChevronRight, Circle } from 'lucide-react';
import { composeClassName } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

const InsideMenubarGroupContext = createContext(false);

export function Menubar({ className, ...props }: MenubarPrimitive.Props) {
  return (
    <MenubarPrimitive
      data-slot="menubar"
      className={composeClassName(
        'flex h-8 items-center gap-0.5 border-b border-border bg-card/95 px-1.5 text-xs select-none',
        className,
      )}
      {...props}
    />
  );
}

export function MenubarMenu(props: MenuPrimitive.Root.Props) {
  return <MenuPrimitive.Root data-slot="menubar-menu" {...props} />;
}

export function MenubarTrigger({ className, ...props }: MenuPrimitive.Trigger.Props) {
  return (
    <MenuPrimitive.Trigger
      data-slot="menubar-trigger"
      className={composeClassName(
        'inline-flex h-6 cursor-default items-center rounded px-2 text-xs font-medium text-foreground/90 transition-colors outline-none select-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground data-[popup-open]:bg-accent data-[popup-open]:text-accent-foreground',
        className,
      )}
      {...props}
    />
  );
}

export interface MenubarContentProps extends MenuPrimitive.Popup.Props {
  side?: MenuPrimitive.Positioner.Props['side'];
  align?: MenuPrimitive.Positioner.Props['align'];
  sideOffset?: MenuPrimitive.Positioner.Props['sideOffset'];
  alignOffset?: MenuPrimitive.Positioner.Props['alignOffset'];
}

export function MenubarContent({
  className,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  alignOffset = 0,
  ...props
}: MenubarContentProps) {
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
          data-slot="menubar-content"
          className={composeClassName(
            'min-w-44 overflow-hidden rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-xl outline-none backdrop-blur-md transition-[opacity,transform] duration-100 data-[starting-style]:scale-98 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
            className,
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export interface MenubarItemProps extends MenuPrimitive.Item.Props {
  inset?: boolean | undefined;
  variant?: 'default' | 'destructive' | undefined;
}

export function MenubarItem({ className, inset, variant = 'default', ...props }: MenubarItemProps) {
  return (
    <MenuPrimitive.Item
      data-slot="menubar-item"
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

export function MenubarCheckboxItem({
  className,
  children,
  ...props
}: MenuPrimitive.CheckboxItem.Props) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="menubar-checkbox-item"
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

export function MenubarRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return (
    <InsideMenubarGroupContext.Provider value={true}>
      <MenuPrimitive.RadioGroup data-slot="menubar-radio-group" {...props} />
    </InsideMenubarGroupContext.Provider>
  );
}

export function MenubarRadioItem({ className, children, ...props }: MenuPrimitive.RadioItem.Props) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="menubar-radio-item"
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

export function MenubarGroup(props: MenuPrimitive.Group.Props) {
  return (
    <InsideMenubarGroupContext.Provider value={true}>
      <MenuPrimitive.Group data-slot="menubar-group" {...props} />
    </InsideMenubarGroupContext.Provider>
  );
}

export function MenubarLabel({
  className,
  inset,
  ...props
}: HTMLAttributes<HTMLDivElement> & { inset?: boolean | undefined }) {
  const insideGroup = useContext(InsideMenubarGroupContext);
  const labelClasses = cn(
    'px-2 py-1 text-[11px] font-semibold text-muted-foreground select-none',
    inset && 'pl-7',
    className,
  );
  if (insideGroup) {
    return (
      <MenuPrimitive.GroupLabel data-slot="menubar-label" className={labelClasses} {...props} />
    );
  }
  return <div data-slot="menubar-label" role="presentation" className={labelClasses} {...props} />;
}

export function MenubarSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="menubar-separator"
      className={composeClassName('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  );
}

export function MenubarShortcut({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="menubar-shortcut"
      className={cn(
        'ml-auto pl-4 font-mono text-[10.5px] tracking-tight text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function MenubarSub(props: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="menubar-sub" {...props} />;
}

export function MenubarSubTrigger({
  className,
  inset,
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & { inset?: boolean | undefined }) {
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="menubar-sub-trigger"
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

export function MenubarSubContent({ className, sideOffset = 4, ...props }: MenubarContentProps) {
  return (
    <MenubarContent
      side="right"
      align="start"
      sideOffset={sideOffset}
      className={className}
      {...props}
    />
  );
}

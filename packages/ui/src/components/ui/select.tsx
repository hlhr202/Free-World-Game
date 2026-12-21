import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useMemo,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { Select as SelectPrimitive } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { composeClassName } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

const InsideSelectGroupContext = createContext(false);

interface ExtractedSelectItem {
  value: unknown;
  label: ReactNode;
}

function collectSelectItemsFromChildren(node: ReactNode, out: ExtractedSelectItem[]): void {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) {
      return;
    }
    const childProps = child.props as { value?: unknown; children?: ReactNode };
    if (child.type === SelectItem && childProps.value !== undefined) {
      out.push({ value: childProps.value, label: childProps.children });
      return;
    }
    if (childProps.children !== undefined) {
      collectSelectItemsFromChildren(childProps.children, out);
    }
  });
}

export function Select<Value = string, Multiple extends boolean | undefined = false>({
  items,
  children,
  ...props
}: SelectPrimitive.Root.Props<Value, Multiple>) {
  const autoItems = useMemo(() => {
    if (items !== undefined) {
      return items;
    }
    const extracted: ExtractedSelectItem[] = [];
    collectSelectItemsFromChildren(children, extracted);
    return extracted.length > 0 ? extracted : undefined;
  }, [items, children]);

  return (
    <SelectPrimitive.Root<Value, Multiple> items={autoItems} {...props}>
      {children}
    </SelectPrimitive.Root>
  );
}

export function SelectTrigger({ className, children, ...props }: SelectPrimitive.Trigger.Props) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={composeClassName(
        'flex h-7 w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md border border-input bg-neutral-900/90 px-2.5 py-0.5 text-xs text-foreground shadow-xs transition-colors outline-none select-none hover:border-neutral-600 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-muted-foreground',
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon className="flex shrink-0 items-center text-muted-foreground">
        <ChevronDown className="size-3.5 opacity-75" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={composeClassName('truncate data-[placeholder]:text-muted-foreground', className)}
      {...props}
    />
  );
}

export interface SelectContentProps extends SelectPrimitive.Popup.Props {
  side?: SelectPrimitive.Positioner.Props['side'];
  align?: SelectPrimitive.Positioner.Props['align'];
  sideOffset?: SelectPrimitive.Positioner.Props['sideOffset'];
  alignItemWithTrigger?: boolean | undefined;
}

export function SelectContent({
  className,
  children,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  alignItemWithTrigger = false,
  ...props
}: SelectContentProps) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        className="z-[120] outline-none"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={composeClassName(
            'max-h-72 min-w-[var(--anchor-width)] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-xl outline-none backdrop-blur-md transition-[opacity,transform] duration-100 data-[starting-style]:scale-98 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
            className,
          )}
          {...props}
        >
          <SelectPrimitive.List className="flex flex-col gap-0.5 outline-none">
            {children}
          </SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({ className, children, ...props }: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={composeClassName(
        'relative flex w-full cursor-default items-center rounded-md py-1.5 pr-2 pl-7 text-xs outline-none select-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="size-3.5 text-foreground" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText className="truncate">{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

export function SelectGroup(props: SelectPrimitive.Group.Props) {
  return (
    <InsideSelectGroupContext.Provider value={true}>
      <SelectPrimitive.Group data-slot="select-group" {...props} />
    </InsideSelectGroupContext.Provider>
  );
}

export function SelectLabel({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  const insideGroup = useContext(InsideSelectGroupContext);
  const labelClasses = cn(
    'px-2 py-1 text-[11px] font-semibold text-muted-foreground select-none',
    className,
  );
  if (insideGroup) {
    return (
      <SelectPrimitive.GroupLabel data-slot="select-label" className={labelClasses} {...props} />
    );
  }
  return <div data-slot="select-label" role="presentation" className={labelClasses} {...props} />;
}

export function SelectSeparator({ className, ...props }: SelectPrimitive.Separator.Props) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={composeClassName('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  );
}

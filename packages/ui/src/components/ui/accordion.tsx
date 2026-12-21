import { Accordion as AccordionPrimitive } from '@base-ui/react/accordion';
import { ChevronDown } from 'lucide-react';
import { composeClassName } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

export interface AccordionProps extends Omit<
  AccordionPrimitive.Root.Props<string>,
  'value' | 'defaultValue'
> {
  /** Supports both Base UI `multiple` and shadcn-style `type="single" | "multiple"`. */
  type?: 'single' | 'multiple' | undefined;
  collapsible?: boolean | undefined;
  value?: string | readonly string[] | undefined;
  defaultValue?: string | readonly string[] | undefined;
}

function normalizeAccordionValue(
  input: string | readonly string[] | undefined,
): string[] | undefined {
  if (input === undefined) {
    return undefined;
  }
  if (typeof input === 'string') {
    return input ? [input] : [];
  }
  return [...input];
}

export function Accordion({
  className,
  type,
  multiple,
  collapsible: _collapsible,
  value,
  defaultValue,
  ...props
}: AccordionProps) {
  const isMultiple = multiple ?? (type ? type === 'multiple' : true);

  return (
    <AccordionPrimitive.Root<string>
      data-slot="accordion"
      multiple={isMultiple}
      value={normalizeAccordionValue(value)}
      defaultValue={normalizeAccordionValue(defaultValue)}
      className={composeClassName('flex w-full flex-col divide-y divide-border/70', className)}
      {...props}
    />
  );
}

export type AccordionItemProps = AccordionPrimitive.Item.Props;

export function AccordionItem({ className, ...props }: AccordionItemProps) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      className={composeClassName('border-b border-border/70 last:border-b-0', className)}
      {...props}
    />
  );
}

export type AccordionTriggerProps = AccordionPrimitive.Trigger.Props;

export function AccordionTrigger({ className, children, ...props }: AccordionTriggerProps) {
  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={composeClassName(
          'group flex flex-1 cursor-pointer items-center justify-between gap-2 py-2 text-left text-xs font-medium text-foreground transition-colors outline-none select-none hover:text-foreground/90 focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45',
          className,
        )}
        {...props}
      >
        <span className="truncate">{children}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[panel-open]:rotate-180" />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  );
}

export interface AccordionContentProps extends AccordionPrimitive.Panel.Props {
  contentClassName?: string | undefined;
}

export function AccordionContent({
  className,
  contentClassName,
  children,
  ...props
}: AccordionContentProps) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      className={composeClassName(
        'overflow-hidden text-xs transition-[height] duration-150 ease-out',
        className,
      )}
      {...props}
    >
      <div className={cn('pt-0.5 pb-2.5', contentClassName)}>{children}</div>
    </AccordionPrimitive.Panel>
  );
}

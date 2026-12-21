import { createContext } from 'react';
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { composeClassName } from '../../lib/base-ui';

export const InsideBcnTabsContext = createContext(false);

export type TabsValue = string | number | null;

type NativeTabsValueChange = NonNullable<TabsPrimitive.Root.Props['onValueChange']>;
type NativeTabsEventDetails = Parameters<NativeTabsValueChange>[1];

export type TabsProps = Omit<
  TabsPrimitive.Root.Props,
  'value' | 'defaultValue' | 'onValueChange'
> & {
  value?: TabsValue | undefined;
  defaultValue?: TabsValue | undefined;
  onValueChange?: ((value: TabsValue, eventDetails: NativeTabsEventDetails) => void) | undefined;
};

export function Tabs({ className, children, onValueChange, ...props }: TabsProps) {
  return (
    <InsideBcnTabsContext.Provider value={true}>
      <TabsPrimitive.Root
        data-slot="tabs"
        className={composeClassName('flex flex-col gap-2', className)}
        {...(onValueChange
          ? {
              onValueChange: (nextValue: unknown, eventDetails: NativeTabsEventDetails) => {
                if (
                  typeof nextValue === 'string' ||
                  typeof nextValue === 'number' ||
                  nextValue === null
                ) {
                  onValueChange(nextValue, eventDetails);
                }
              },
            }
          : {})}
        {...props}
      >
        {children}
      </TabsPrimitive.Root>
    </InsideBcnTabsContext.Provider>
  );
}

export type BcnTabsListProps = TabsPrimitive.List.Props;

export function BcnTabsList({ className, ...props }: BcnTabsListProps) {
  return (
    <TabsPrimitive.List
      data-slot="bcn-tabs-list"
      className={composeClassName(
        'inline-flex h-7 items-center justify-start gap-0.5 rounded-lg border border-border/60 bg-muted/75 p-0.5 text-muted-foreground select-none',
        className,
      )}
      {...props}
    />
  );
}

export type BcnTabsTriggerProps = TabsPrimitive.Tab.Props;

export function BcnTabsTrigger({ className, ...props }: BcnTabsTriggerProps) {
  return (
    <TabsPrimitive.Tab
      data-slot="bcn-tabs-trigger"
      className={composeClassName(
        'inline-flex h-6 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 truncate rounded-md border border-transparent px-2.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground transition-all outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45 data-[active]:border-border data-[active]:bg-background data-[active]:text-foreground data-[active]:shadow-xs',
        className,
      )}
      {...props}
    />
  );
}

export type BcnTabsIndicatorProps = TabsPrimitive.Indicator.Props;

export function BcnTabsIndicator({ className, ...props }: BcnTabsIndicatorProps) {
  return (
    <TabsPrimitive.Indicator
      data-slot="bcn-tabs-indicator"
      className={composeClassName(
        'absolute bottom-0 left-[var(--active-tab-left)] h-0.5 w-[var(--active-tab-width)] bg-primary transition-all duration-150',
        className,
      )}
      {...props}
    />
  );
}

export type TabsContentProps = TabsPrimitive.Panel.Props;

export function TabsContent({ className, ...props }: TabsContentProps) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={composeClassName('flex-1 outline-none', className)}
      {...props}
    />
  );
}

export { TabsContent as BcnTabsContent };

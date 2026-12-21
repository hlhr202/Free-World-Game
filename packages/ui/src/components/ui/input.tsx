import {
  useContext,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { cn } from '../../lib/utils';
import { BcnTabsList, BcnTabsTrigger, InsideBcnTabsContext } from './bcn-tabs';
import { shadcnSurface } from './variants';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input data-slot="input" className={cn(shadcnSurface.input, className)} {...props} />;
}

export function NativeSelect({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select data-slot="select" className={cn(shadcnSurface.select, className)} {...props} />;
}

export function Progress({
  value = 0,
  className,
  indicatorClassName,
  ...props
}: HTMLAttributes<HTMLDivElement> & { value?: number; indicatorClassName?: string }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div
      data-slot="progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      className={cn(shadcnSurface.progressTrack, className)}
      {...props}
    >
      <div
        className={cn(shadcnSurface.progressIndicator, indicatorClassName)}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export function Kbd({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <kbd data-slot="kbd" className={cn(shadcnSurface.kbd, className)} {...props} />;
}

export function TabsList({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  const insideBcnTabs = useContext(InsideBcnTabsContext);
  if (insideBcnTabs) {
    return <BcnTabsList className={className} {...props} />;
  }
  return (
    <div
      data-slot="tabs-list"
      className={cn(
        'grid grid-cols-3 gap-1 rounded-lg bg-muted/80 p-1 text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export interface TabsTriggerProps {
  /** BaseCN `<Tabs>` tab value when rendered inside `<Tabs>`. */
  value?: string | number | undefined;
  disabled?: boolean | undefined;
  /** Legacy standalone active flag when rendered outside `<Tabs>`. */
  active?: boolean | undefined;
  className?: string | undefined;
  onClick?: (() => void) | undefined;
  children: ReactNode;
}

export function TabsTrigger({
  value,
  disabled,
  active,
  className,
  onClick,
  children,
}: TabsTriggerProps) {
  const insideBcnTabs = useContext(InsideBcnTabsContext);
  if (insideBcnTabs && value !== undefined) {
    return (
      <BcnTabsTrigger value={value} disabled={disabled} onClick={onClick} className={className}>
        {children}
      </BcnTabsTrigger>
    );
  }
  return (
    <button
      type="button"
      data-slot="tabs-trigger"
      data-state={active ? 'active' : 'inactive'}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex h-7 min-w-0 cursor-pointer items-center justify-center truncate rounded-md px-1.5 text-[11px] font-medium transition-all select-none disabled:pointer-events-none disabled:opacity-45',
        active
          ? 'border border-border bg-background text-foreground shadow-xs'
          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
        className,
      )}
    >
      {children}
    </button>
  );
}

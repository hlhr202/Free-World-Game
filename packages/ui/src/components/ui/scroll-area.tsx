import type { Ref } from 'react';
import { ScrollArea as ScrollAreaPrimitive } from '@base-ui/react/scroll-area';
import { composeClassName } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

export interface ScrollAreaProps extends ScrollAreaPrimitive.Root.Props {
  viewportClassName?: string | undefined;
  viewportRef?: Ref<HTMLDivElement> | undefined;
  orientation?: 'vertical' | 'horizontal' | 'both' | undefined;
}

export function ScrollArea({
  className,
  children,
  viewportClassName,
  viewportRef,
  orientation = 'vertical',
  ...props
}: ScrollAreaProps) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={composeClassName('relative overflow-hidden', className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        className={cn(
          'size-full rounded-[inherit] outline-none overscroll-contain',
          viewportClassName,
        )}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      {(orientation === 'vertical' || orientation === 'both') && (
        <ScrollBar orientation="vertical" />
      )}
      {(orientation === 'horizontal' || orientation === 'both') && (
        <ScrollBar orientation="horizontal" />
      )}
      <ScrollAreaPrimitive.Corner className="bg-transparent" />
    </ScrollAreaPrimitive.Root>
  );
}

export type ScrollBarProps = ScrollAreaPrimitive.Scrollbar.Props;

export function ScrollBar({ className, orientation = 'vertical', ...props }: ScrollBarProps) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={composeClassName(
        cn(
          'flex touch-none p-px transition-opacity duration-150 select-none',
          'opacity-0 data-[hovering]:opacity-100 data-[scrolling]:opacity-100',
          orientation === 'vertical' && 'h-full w-1.5 border-l border-l-transparent',
          orientation === 'horizontal' && 'h-1.5 flex-col border-t border-t-transparent',
        ),
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-neutral-600/70 transition-colors hover:bg-neutral-400/85"
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

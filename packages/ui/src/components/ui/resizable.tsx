import { GripVertical } from 'lucide-react';
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  useGroupCallbackRef,
  useGroupRef,
  useIsResizing,
  usePanelCallbackRef,
  usePanelRef,
  useParentGroup,
  useParentPanel,
  type GroupImperativeHandle,
  type GroupProps,
  type Layout,
  type LayoutChangedMeta,
  type Orientation,
  type PanelImperativeHandle,
  type PanelProps,
  type PanelSize,
  type SeparatorProps,
} from 'react-resizable-panels';
import { cn } from '../../lib/utils';

export interface ResizablePanelGroupProps extends Omit<GroupProps, 'orientation'> {
  /** Supports both v4 `orientation` and shadcn-style `direction`. */
  orientation?: Orientation | undefined;
  direction?: Orientation | undefined;
  /** Optional localStorage persistence key for saving panel proportions. */
  autoSaveId?: string | undefined;
}

function normalizePanelSize(
  size: number | string | undefined,
  unit: 'auto' | 'percent' | 'px' = 'auto',
): number | string | undefined {
  if (size === undefined || typeof size === 'string') {
    return size;
  }
  if (unit === 'px') {
    return size;
  }
  if (unit === 'percent' || (size >= 0 && size <= 100)) {
    return `${size}%`;
  }
  return size;
}

function AutoSavedPanelGroup({
  autoSaveId,
  defaultLayout: defaultLayoutProp,
  onLayoutChanged: onLayoutChangedProp,
  ...rest
}: Omit<GroupProps, 'orientation'> & {
  autoSaveId: string;
  orientation: Orientation;
}) {
  const storage = typeof window !== 'undefined' ? window.localStorage : undefined;
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: autoSaveId,
    storage,
  });

  return (
    <Group
      defaultLayout={defaultLayoutProp ?? defaultLayout}
      onLayoutChanged={(layout: Layout, meta: LayoutChangedMeta) => {
        onLayoutChanged(layout, meta);
        onLayoutChangedProp?.(layout, meta);
      }}
      {...rest}
    />
  );
}

export function ResizablePanelGroup({
  className,
  orientation,
  direction,
  autoSaveId,
  ...props
}: ResizablePanelGroupProps) {
  const resolvedOrientation: Orientation = orientation ?? direction ?? 'horizontal';
  const mergedClassName = cn(
    'flex h-full w-full overflow-hidden data-[orientation=vertical]:flex-col',
    resolvedOrientation === 'vertical' ? 'flex-col' : 'flex-row',
    className,
  );

  if (autoSaveId) {
    return (
      <AutoSavedPanelGroup
        data-slot="resizable-panel-group"
        data-panel-group-direction={resolvedOrientation}
        autoSaveId={autoSaveId}
        orientation={resolvedOrientation}
        className={mergedClassName}
        {...props}
      />
    );
  }

  return (
    <Group
      data-slot="resizable-panel-group"
      data-panel-group-direction={resolvedOrientation}
      orientation={resolvedOrientation}
      className={mergedClassName}
      {...props}
    />
  );
}

export interface ResizablePanelProps extends PanelProps {
  /**
   * Controls how numeric size props (`defaultSize`, `minSize`, `maxSize`, `collapsedSize`)
   * are interpreted. `'auto'` (default) treats `0..100` as percentages (`"20%"`) and `> 100` as `px`.
   */
  sizeUnit?: 'auto' | 'percent' | 'px' | undefined;
}

export function ResizablePanel({
  className,
  defaultSize,
  minSize,
  maxSize,
  collapsedSize,
  collapsedThreshold,
  sizeUnit = 'auto',
  ...props
}: ResizablePanelProps) {
  return (
    <Panel
      data-slot="resizable-panel"
      defaultSize={normalizePanelSize(defaultSize, sizeUnit)}
      minSize={normalizePanelSize(minSize, sizeUnit)}
      maxSize={normalizePanelSize(maxSize, sizeUnit)}
      collapsedSize={normalizePanelSize(collapsedSize, sizeUnit)}
      collapsedThreshold={normalizePanelSize(collapsedThreshold, sizeUnit)}
      className={cn('min-h-0 min-w-0 overflow-hidden', className)}
      {...props}
    />
  );
}

export interface ResizableHandleProps extends SeparatorProps {
  withHandle?: boolean | undefined;
}

export function ResizableHandle({
  withHandle = false,
  className,
  children,
  ...props
}: ResizableHandleProps) {
  const parentGroup = useParentGroup();
  const isVertical = parentGroup?.orientation === 'vertical';

  return (
    <Separator
      data-slot="resizable-handle"
      data-orientation={isVertical ? 'vertical' : 'horizontal'}
      className={cn(
        'group relative z-10 flex shrink-0 items-center justify-center bg-border transition-colors outline-none select-none',
        'hover:bg-sky-500/70 focus-visible:bg-sky-500 focus-visible:ring-1 focus-visible:ring-sky-400/60',
        'data-[separator=hover]:bg-sky-500/70 data-[separator=active]:bg-sky-400',
        isVertical
          ? 'h-px w-full cursor-row-resize after:absolute after:inset-x-0 after:top-1/2 after:h-2 after:-translate-y-1/2'
          : 'h-full w-px cursor-col-resize after:absolute after:inset-y-0 after:left-1/2 after:w-2 after:-translate-x-1/2',
        className,
      )}
      {...props}
    >
      {withHandle && (
        <div
          className={cn(
            'z-20 flex items-center justify-center rounded-xs border border-border bg-neutral-900 text-muted-foreground shadow-xs transition-colors',
            'group-hover:border-sky-500/50 group-hover:text-sky-200',
            isVertical ? 'h-2.5 w-5' : 'h-5 w-2.5',
          )}
        >
          <GripVertical className={cn('size-2.5', isVertical && 'rotate-90')} />
        </div>
      )}
      {children}
    </Separator>
  );
}

export {
  useDefaultLayout,
  useGroupCallbackRef,
  useGroupRef,
  useIsResizing,
  usePanelCallbackRef,
  usePanelRef,
  useParentGroup,
  useParentPanel,
  type GroupImperativeHandle,
  type Layout,
  type LayoutChangedMeta,
  type PanelImperativeHandle,
  type PanelSize,
};

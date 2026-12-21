import type { ComponentProps, HTMLAttributes } from 'react';
import { Command as CommandPrimitive } from 'cmdk';
import { Search } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';

export type CommandProps = ComponentProps<typeof CommandPrimitive>;

export function Command({ className, ...props }: CommandProps) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        'flex h-full w-full flex-col overflow-hidden rounded-lg bg-popover text-xs text-popover-foreground outline-none',
        className,
      )}
      {...props}
    />
  );
}

export interface CommandDialogProps {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  title?: string | undefined;
  description?: string | undefined;
  className?: string | undefined;
  commandProps?: Omit<CommandProps, 'children'> | undefined;
  children?: React.ReactNode;
}

export function CommandDialog({
  open,
  defaultOpen,
  onOpenChange,
  title = '全局搜索与命令',
  description = '搜索场景节点、资源模型或执行编辑器操作',
  className,
  commandProps,
  children,
}: CommandDialogProps) {
  return (
    <Dialog
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(nextOpen) => onOpenChange?.(nextOpen)}
    >
      <DialogContent
        showCloseButton={false}
        className={cn('max-w-lg overflow-hidden p-0 shadow-2xl', className)}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        <Command {...commandProps}>{children}</Command>
      </DialogContent>
    </Dialog>
  );
}

export type CommandInputProps = ComponentProps<typeof CommandPrimitive.Input> & {
  wrapperClassName?: string | undefined;
};

export function CommandInput({ className, wrapperClassName, ...props }: CommandInputProps) {
  return (
    <div
      data-slot="command-input-wrapper"
      className={cn('flex h-8 items-center gap-2 border-b border-border px-2.5', wrapperClassName)}
    >
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <CommandPrimitive.Input
        data-slot="command-input"
        className={cn(
          'flex h-full w-full bg-transparent py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      />
    </div>
  );
}

export type CommandListProps = ComponentProps<typeof CommandPrimitive.List>;

export function CommandList({ className, ...props }: CommandListProps) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn('max-h-72 overflow-x-hidden overflow-y-auto p-1 outline-none', className)}
      {...props}
    />
  );
}

export type CommandEmptyProps = ComponentProps<typeof CommandPrimitive.Empty>;

export function CommandEmpty({ className, ...props }: CommandEmptyProps) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn('py-6 text-center text-xs text-muted-foreground', className)}
      {...props}
    />
  );
}

export type CommandGroupProps = ComponentProps<typeof CommandPrimitive.Group>;

export function CommandGroup({ className, ...props }: CommandGroupProps) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        'overflow-hidden p-1 text-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:select-none',
        className,
      )}
      {...props}
    />
  );
}

export type CommandSeparatorProps = ComponentProps<typeof CommandPrimitive.Separator>;

export function CommandSeparator({ className, ...props }: CommandSeparatorProps) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  );
}

export type CommandItemProps = Omit<ComponentProps<typeof CommandPrimitive.Item>, 'disabled'> & {
  disabled?: boolean | undefined;
};

export function CommandItem({ className, disabled, ...props }: CommandItemProps) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      {...(disabled !== undefined ? { disabled } : {})}
      className={cn(
        'relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none select-none transition-colors',
        'data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground',
        'data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-45',
        className,
      )}
      {...props}
    />
  );
}

export function CommandShortcut({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        'ml-auto pl-3 font-mono text-[10.5px] tracking-tight text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

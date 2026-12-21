import type { HTMLAttributes } from 'react';
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { composeClassName, resolveTriggerRender } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

export function Dialog(props: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

export interface DialogTriggerProps extends DialogPrimitive.Trigger.Props {
  asChild?: boolean | undefined;
}

export function DialogTrigger({ asChild, render, children, ...props }: DialogTriggerProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <DialogPrimitive.Trigger data-slot="dialog-trigger" render={resolved.render} {...props}>
      {resolved.children}
    </DialogPrimitive.Trigger>
  );
}

export function DialogPortal(props: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

export interface DialogCloseProps extends DialogPrimitive.Close.Props {
  asChild?: boolean | undefined;
}

export function DialogClose({ asChild, render, children, ...props }: DialogCloseProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <DialogPrimitive.Close data-slot="dialog-close" render={resolved.render} {...props}>
      {resolved.children}
    </DialogPrimitive.Close>
  );
}

export function DialogOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={composeClassName(
        'fixed inset-0 z-[120] bg-black/65 backdrop-blur-[2px] transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
        className,
      )}
      {...props}
    />
  );
}

export interface DialogContentProps extends DialogPrimitive.Popup.Props {
  showCloseButton?: boolean | undefined;
}

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogContentProps) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={composeClassName(
          'fixed top-1/2 left-1/2 z-[120] grid w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-3 rounded-xl border border-border bg-card p-5 text-xs text-card-foreground shadow-2xl outline-none transition-[opacity,transform] duration-150 data-[starting-style]:scale-97 data-[starting-style]:opacity-0 data-[ending-style]:scale-97 data-[ending-style]:opacity-0',
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            aria-label="关闭"
            className="absolute top-3.5 right-3.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <X className="size-3.5" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-1 text-left', className)}
      {...props}
    />
  );
}

export function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={composeClassName('text-sm font-semibold leading-none text-foreground', className)}
      {...props}
    />
  );
}

export function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={composeClassName('text-xs text-muted-foreground', className)}
      {...props}
    />
  );
}

export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('mt-2 flex items-center justify-end gap-2', className)}
      {...props}
    />
  );
}

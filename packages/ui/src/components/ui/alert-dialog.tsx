import type { HTMLAttributes } from 'react';
import { AlertDialog as AlertDialogPrimitive } from '@base-ui/react/alert-dialog';
import { composeClassName, resolveTriggerRender } from '../../lib/base-ui';
import { cn } from '../../lib/utils';
import { buttonVariants, type ButtonVariantProps } from './variants';

export function AlertDialog(props: AlertDialogPrimitive.Root.Props) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />;
}

export interface AlertDialogTriggerProps extends AlertDialogPrimitive.Trigger.Props {
  asChild?: boolean | undefined;
}

export function AlertDialogTrigger({
  asChild,
  render,
  children,
  ...props
}: AlertDialogTriggerProps) {
  const resolved = resolveTriggerRender({ asChild, render, children });
  return (
    <AlertDialogPrimitive.Trigger
      data-slot="alert-dialog-trigger"
      render={resolved.render}
      {...props}
    >
      {resolved.children}
    </AlertDialogPrimitive.Trigger>
  );
}

export function AlertDialogContent({
  className,
  children,
  ...props
}: AlertDialogPrimitive.Popup.Props) {
  return (
    <AlertDialogPrimitive.Portal>
      <AlertDialogPrimitive.Backdrop
        data-slot="alert-dialog-overlay"
        className="fixed inset-0 z-[120] bg-black/65 backdrop-blur-[2px] transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0"
      />
      <AlertDialogPrimitive.Popup
        data-slot="alert-dialog-content"
        className={composeClassName(
          'fixed top-1/2 left-1/2 z-[120] grid w-full max-w-md -translate-x-1/2 -translate-y-1/2 gap-3 rounded-xl border border-border bg-card p-5 text-xs text-card-foreground shadow-2xl outline-none transition-[opacity,transform] duration-150 data-[starting-style]:scale-97 data-[starting-style]:opacity-0 data-[ending-style]:scale-97 data-[ending-style]:opacity-0',
          className,
        )}
        {...props}
      >
        {children}
      </AlertDialogPrimitive.Popup>
    </AlertDialogPrimitive.Portal>
  );
}

export function AlertDialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn('flex flex-col gap-1.5 text-left', className)}
      {...props}
    />
  );
}

export function AlertDialogTitle({ className, ...props }: AlertDialogPrimitive.Title.Props) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={composeClassName('text-sm font-semibold text-foreground', className)}
      {...props}
    />
  );
}

export function AlertDialogDescription({
  className,
  ...props
}: AlertDialogPrimitive.Description.Props) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={composeClassName('text-xs leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  );
}

export function AlertDialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn('mt-2 flex items-center justify-end gap-2', className)}
      {...props}
    />
  );
}

export interface AlertDialogActionProps
  extends AlertDialogPrimitive.Close.Props, ButtonVariantProps {}

export function AlertDialogAction({
  className,
  variant = 'default',
  size = 'sm',
  ...props
}: AlertDialogActionProps) {
  return (
    <AlertDialogPrimitive.Close
      data-slot="alert-dialog-action"
      className={composeClassName(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export interface AlertDialogCancelProps
  extends AlertDialogPrimitive.Close.Props, ButtonVariantProps {}

export function AlertDialogCancel({
  className,
  variant = 'outline',
  size = 'sm',
  ...props
}: AlertDialogCancelProps) {
  return (
    <AlertDialogPrimitive.Close
      data-slot="alert-dialog-cancel"
      className={composeClassName(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

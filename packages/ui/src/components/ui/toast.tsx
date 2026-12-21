import type { ReactNode } from 'react';
import { Toast as ToastPrimitive } from '@base-ui/react/toast';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Loader2, X } from 'lucide-react';
import { cn } from '../../lib/utils';

export type StudioToastVariant = 'default' | 'success' | 'error' | 'warning' | 'info' | 'loading';

export interface StudioToastData {
  variant?: StudioToastVariant | undefined;
  actionLabel?: string | undefined;
  onAction?: (() => void) | undefined;
}

export interface StudioToastOptions {
  id?: string | undefined;
  title: ReactNode;
  description?: ReactNode | undefined;
  variant?: StudioToastVariant | undefined;
  duration?: number | undefined;
  actionLabel?: string | undefined;
  onAction?: (() => void) | undefined;
}

const studioToastManager = ToastPrimitive.createToastManager<StudioToastData>();

function dispatchStudioToast(input: ReactNode | StudioToastOptions): string {
  if (typeof input === 'object' && input !== null && 'title' in input) {
    const { id, title, description, variant = 'default', duration, actionLabel, onAction } = input;
    return studioToastManager.add({
      id,
      title,
      description,
      type: variant,
      timeout: duration ?? (variant === 'loading' ? 0 : 3800),
      data: { variant, actionLabel, onAction },
    });
  }

  return studioToastManager.add({
    title: input,
    type: 'default',
    timeout: 3500,
    data: { variant: 'default' },
  });
}

function createVariantDispatcher(variant: StudioToastVariant) {
  return (
    title: ReactNode,
    descriptionOrOptions?: ReactNode | Omit<StudioToastOptions, 'title' | 'variant'>,
  ): string => {
    if (
      typeof descriptionOrOptions === 'object' &&
      descriptionOrOptions !== null &&
      !('$$typeof' in descriptionOrOptions) &&
      ('description' in descriptionOrOptions ||
        'duration' in descriptionOrOptions ||
        'id' in descriptionOrOptions ||
        'actionLabel' in descriptionOrOptions)
    ) {
      return dispatchStudioToast({
        ...descriptionOrOptions,
        title,
        variant,
      });
    }
    return dispatchStudioToast({
      title,
      description: descriptionOrOptions as ReactNode | undefined,
      variant,
    });
  };
}

export const studioToast = Object.assign(dispatchStudioToast, {
  success: createVariantDispatcher('success'),
  error: createVariantDispatcher('error'),
  warning: createVariantDispatcher('warning'),
  info: createVariantDispatcher('info'),
  loading: createVariantDispatcher('loading'),
  dismiss: (id?: string) => studioToastManager.close(id),
  update: (id: string, options: Partial<StudioToastOptions>) => {
    studioToastManager.update(id, {
      title: options.title,
      description: options.description,
      type: options.variant,
      timeout: options.duration,
      data: {
        variant: options.variant,
        actionLabel: options.actionLabel,
        onAction: options.onAction,
      },
    });
  },
});

export function useStudioToast() {
  return {
    toast: studioToast,
    success: studioToast.success,
    error: studioToast.error,
    warning: studioToast.warning,
    info: studioToast.info,
    loading: studioToast.loading,
    dismiss: studioToast.dismiss,
    update: studioToast.update,
  };
}

function VariantIcon({ variant }: { variant: StudioToastVariant | undefined }) {
  switch (variant) {
    case 'success':
      return <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-400" />;
    case 'error':
      return <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-400" />;
    case 'warning':
      return <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" />;
    case 'loading':
      return <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-sky-400" />;
    case 'info':
      return <Info className="mt-0.5 size-3.5 shrink-0 text-sky-400" />;
    case 'default':
    case undefined:
      return null;
  }
}

function StudioToastViewportList({ className }: { className?: string | undefined }) {
  const { toasts } = ToastPrimitive.useToastManager<StudioToastData>();

  return (
    <ToastPrimitive.Portal>
      <ToastPrimitive.Viewport
        data-slot="studio-toaster"
        className={cn(
          'fixed right-4 bottom-4 z-[120] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 outline-none',
          className,
        )}
      >
        {toasts.map((toast) => {
          const variant = (toast.data?.variant ?? toast.type ?? 'default') as StudioToastVariant;
          return (
            <ToastPrimitive.Root
              key={toast.id}
              toast={toast}
              data-slot="studio-toast"
              data-variant={variant}
              className={cn(
                'group relative flex items-start gap-2.5 rounded-lg border border-border bg-neutral-950/95 px-3 py-2.5 text-xs text-foreground shadow-xl backdrop-blur-md transition-[opacity,transform] duration-150 data-[limited]:hidden data-[starting-style]:translate-y-2 data-[starting-style]:opacity-0 data-[ending-style]:translate-y-1 data-[ending-style]:opacity-0',
                variant === 'error' && 'border-red-500/40',
                variant === 'success' && 'border-emerald-500/35',
                variant === 'warning' && 'border-amber-500/35',
              )}
            >
              <VariantIcon variant={variant} />
              <ToastPrimitive.Content className="flex min-w-0 flex-1 flex-col gap-0.5">
                {toast.title !== undefined && toast.title !== null && (
                  <ToastPrimitive.Title className="text-xs font-medium text-foreground">
                    {toast.title}
                  </ToastPrimitive.Title>
                )}
                {toast.description !== undefined && toast.description !== null && (
                  <ToastPrimitive.Description className="text-[11px] leading-snug text-muted-foreground">
                    {toast.description}
                  </ToastPrimitive.Description>
                )}
                {toast.data?.actionLabel && (
                  <ToastPrimitive.Action
                    onClick={() => toast.data?.onAction?.()}
                    className="mt-1.5 inline-flex h-6 w-fit cursor-pointer items-center rounded border border-border bg-secondary px-2 text-[11px] font-medium text-secondary-foreground transition-colors hover:bg-secondary/80"
                  >
                    {toast.data.actionLabel}
                  </ToastPrimitive.Action>
                )}
              </ToastPrimitive.Content>
              <ToastPrimitive.Close
                aria-label="关闭通知"
                className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-70 transition-opacity outline-none hover:bg-accent hover:text-foreground hover:opacity-100"
              >
                <X className="size-3" />
              </ToastPrimitive.Close>
            </ToastPrimitive.Root>
          );
        })}
      </ToastPrimitive.Viewport>
    </ToastPrimitive.Portal>
  );
}

export interface StudioToasterProps {
  timeout?: number | undefined;
  limit?: number | undefined;
  className?: string | undefined;
  children?: ReactNode;
}

export function StudioToaster({
  timeout = 3800,
  limit = 4,
  className,
  children,
}: StudioToasterProps) {
  return (
    <ToastPrimitive.Provider toastManager={studioToastManager} timeout={timeout} limit={limit}>
      {children}
      <StudioToastViewportList className={className} />
    </ToastPrimitive.Provider>
  );
}

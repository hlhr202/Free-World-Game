import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { ComponentRenderFn, HTMLProps } from '@base-ui/react/types';
import { cn } from './utils';

export function composeClassName<State>(
  base: string,
  className?: string | ((state: State) => string | undefined),
): string | ((state: State) => string) {
  if (typeof className === 'function') {
    return (state: State) => cn(base, className(state));
  }
  return cn(base, className);
}

export function resolveTriggerRender<State>(options: {
  asChild?: boolean | undefined;
  render?: ReactElement | ComponentRenderFn<HTMLProps, State> | undefined;
  children?: ReactNode;
}): {
  render: ReactElement | ComponentRenderFn<HTMLProps, State> | undefined;
  children: ReactNode;
} {
  const { asChild, render, children } = options;
  if (render) {
    return { render, children };
  }
  if (asChild && isValidElement(children)) {
    return { render: children, children: undefined };
  }
  return { render: undefined, children };
}

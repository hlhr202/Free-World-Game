import { Separator as SeparatorPrimitive } from '@base-ui/react/separator';
import { composeClassName } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

export interface SeparatorProps extends SeparatorPrimitive.Props {
  decorative?: boolean | undefined;
}

export function Separator({
  className,
  orientation = 'horizontal',
  decorative,
  ...props
}: SeparatorProps) {
  return (
    <SeparatorPrimitive
      data-slot="separator"
      orientation={orientation}
      aria-hidden={decorative ? true : undefined}
      className={composeClassName(
        cn('shrink-0 bg-border', orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px'),
        className,
      )}
      {...props}
    />
  );
}

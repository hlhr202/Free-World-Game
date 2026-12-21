import { createContext, useContext } from 'react';
import { Toggle as TogglePrimitive } from '@base-ui/react/toggle';
import { ToggleGroup as ToggleGroupPrimitive } from '@base-ui/react/toggle-group';
import { composeClassName } from '../../lib/base-ui';
import { cn } from '../../lib/utils';
import { toggleVariants, type ToggleVariantProps } from './toggle';

const ToggleGroupStyleContext = createContext<ToggleVariantProps>({
  size: 'default',
  variant: 'default',
});

type BaseToggleGroupRest = Omit<
  ToggleGroupPrimitive.Props<string>,
  'value' | 'defaultValue' | 'onValueChange' | 'multiple'
>;

export type ToggleGroupProps =
  | (BaseToggleGroupRest &
      ToggleVariantProps & {
        type: 'single';
        value?: string | undefined;
        defaultValue?: string | undefined;
        onValueChange?: ((value: string) => void) | undefined;
        disallowEmpty?: boolean | undefined;
      })
  | (BaseToggleGroupRest &
      ToggleVariantProps & {
        type?: 'multiple' | undefined;
        multiple?: boolean | undefined;
        value?: readonly string[] | undefined;
        defaultValue?: readonly string[] | undefined;
        onValueChange?: ToggleGroupPrimitive.Props<string>['onValueChange'];
      });

export function ToggleGroup(props: ToggleGroupProps) {
  const { className, variant = 'default', size = 'default', children } = props;

  const groupClass = composeClassName(
    cn(
      'inline-flex items-center gap-0.5 rounded-md',
      variant === 'outline' && 'border border-border bg-neutral-950/70 p-0.5 shadow-xs',
    ),
    className,
  );

  if (props.type === 'single') {
    const {
      type: _type,
      variant: _v,
      size: _s,
      className: _c,
      value,
      defaultValue,
      onValueChange,
      disallowEmpty = false,
      children: _ch,
      ...rest
    } = props;

    return (
      <ToggleGroupPrimitive<string>
        data-slot="toggle-group"
        multiple={false}
        value={value !== undefined ? (value ? [value] : []) : undefined}
        defaultValue={defaultValue !== undefined ? (defaultValue ? [defaultValue] : []) : undefined}
        onValueChange={(nextValues) => {
          const picked = nextValues[0] ?? '';
          if (!picked && disallowEmpty && value) {
            return;
          }
          onValueChange?.(picked);
        }}
        className={groupClass}
        {...rest}
      >
        <ToggleGroupStyleContext.Provider value={{ variant, size }}>
          {children}
        </ToggleGroupStyleContext.Provider>
      </ToggleGroupPrimitive>
    );
  }

  const { type, variant: _v, size: _s, className: _c, multiple, children: _ch, ...rest } = props;

  return (
    <ToggleGroupPrimitive<string>
      data-slot="toggle-group"
      multiple={multiple ?? type === 'multiple'}
      className={groupClass}
      {...rest}
    >
      <ToggleGroupStyleContext.Provider value={{ variant, size }}>
        {children}
      </ToggleGroupStyleContext.Provider>
    </ToggleGroupPrimitive>
  );
}

export interface ToggleGroupItemProps<Value extends string = string>
  extends TogglePrimitive.Props<Value>, ToggleVariantProps {}

export function ToggleGroupItem<Value extends string = string>({
  className,
  variant,
  size,
  ...props
}: ToggleGroupItemProps<Value>) {
  const ctx = useContext(ToggleGroupStyleContext);
  return (
    <TogglePrimitive<Value>
      data-slot="toggle-group-item"
      className={composeClassName(
        toggleVariants({
          variant: variant ?? ctx.variant ?? 'default',
          size: size ?? ctx.size ?? 'default',
        }),
        className,
      )}
      {...props}
    />
  );
}

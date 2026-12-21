import { Slider as SliderPrimitive } from '@base-ui/react/slider';
import { composeClassName } from '../../lib/base-ui';
import { cn } from '../../lib/utils';

export type SliderProps<Value extends number | readonly number[] = number | readonly number[]> =
  SliderPrimitive.Root.Props<Value> & {
    trackClassName?: string | undefined;
    thumbClassName?: string | undefined;
  };

export function Slider<Value extends number | readonly number[] = number | readonly number[]>({
  className,
  trackClassName,
  thumbClassName,
  value,
  defaultValue,
  min = 0,
  max = 100,
  orientation = 'horizontal',
  ...props
}: SliderProps<Value>) {
  const thumbCount = Array.isArray(value)
    ? Math.max(1, value.length)
    : Array.isArray(defaultValue)
      ? Math.max(1, defaultValue.length)
      : 1;

  return (
    <SliderPrimitive.Root<Value>
      data-slot="slider"
      value={value}
      defaultValue={defaultValue}
      min={min}
      max={max}
      orientation={orientation}
      className={composeClassName(
        cn(
          'relative flex touch-none items-center select-none data-[disabled]:opacity-45',
          orientation === 'horizontal' ? 'w-full' : 'h-full min-h-28 flex-col',
        ),
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Control
        className={cn(
          'flex cursor-pointer items-center py-1.5',
          orientation === 'horizontal' ? 'w-full' : 'h-full flex-col px-1.5 py-0',
        )}
      >
        <SliderPrimitive.Track
          data-slot="slider-track"
          className={cn(
            'relative grow overflow-visible rounded-full bg-neutral-800 ring-1 ring-inset ring-white/10',
            orientation === 'horizontal' ? 'h-1.5 w-full' : 'h-full w-1.5',
            trackClassName,
          )}
        >
          <SliderPrimitive.Indicator data-slot="slider-range" className="rounded-full bg-primary" />
          {Array.from({ length: thumbCount }, (_, index) => (
            <SliderPrimitive.Thumb
              key={index}
              index={index}
              data-slot="slider-thumb"
              className={cn(
                'block size-3.5 rounded-full border border-neutral-950/60 bg-neutral-100 shadow-sm ring-ring/50 transition-[transform,box-shadow] outline-none hover:scale-110 focus-visible:ring-2 active:scale-110 disabled:pointer-events-none',
                thumbClassName,
              )}
            />
          ))}
        </SliderPrimitive.Track>
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

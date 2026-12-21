import type { ReactElement } from 'react';
import { RotateCcw } from 'lucide-react';
import { cn } from '../lib/utils';
import { NumberScrubber } from './number-scrubber';

export interface Vec3Object {
  x: number;
  y: number;
  z: number;
}

export type Vec3Tuple = readonly [number, number, number] | [number, number, number];
export type Vec3Value = Vec3Object | Vec3Tuple;

export interface Vec3FieldProps<T extends Vec3Value = Vec3Object> {
  label: string;
  value: T;
  onChange: (nextValue: T) => void;
  unit?: string | undefined;
  step?: number | undefined;
  precision?: number | undefined;
  min?: number | undefined;
  max?: number | undefined;
  disabled?: boolean | undefined;
  resetLabel?: string | undefined;
  onReset?: (() => void) | undefined;
  onTransactionStart?: (() => void) | undefined;
  onTransactionEnd?: (() => void) | undefined;
  className?: string | undefined;
}

type AnyVec3FieldProps =
  | Vec3FieldProps<[number, number, number]>
  | Vec3FieldProps<readonly [number, number, number]>
  | Vec3FieldProps;

function isVec3Tuple(val: Vec3Value): val is Vec3Tuple {
  return Array.isArray(val);
}

function isTupleVec3FieldProps(
  props: AnyVec3FieldProps,
): props is
  | Vec3FieldProps<[number, number, number]>
  | Vec3FieldProps<readonly [number, number, number]> {
  return isVec3Tuple(props.value);
}

function readAxis(val: Vec3Value, axis: 0 | 1 | 2): number {
  if (isVec3Tuple(val)) {
    return val[axis];
  }
  return axis === 0 ? val.x : axis === 1 ? val.y : val.z;
}

function emitAxisUpdate(props: AnyVec3FieldProps, axis: 0 | 1 | 2, nextComponent: number): void {
  const x = axis === 0 ? nextComponent : readAxis(props.value, 0);
  const y = axis === 1 ? nextComponent : readAxis(props.value, 1);
  const z = axis === 2 ? nextComponent : readAxis(props.value, 2);
  if (isTupleVec3FieldProps(props)) {
    const nextTuple: [number, number, number] = [x, y, z];
    props.onChange(nextTuple);
    return;
  }
  props.onChange({ x, y, z });
}

const AXIS_CONFIG = [
  {
    index: 0 as const,
    key: 'X',
    pillClass:
      'border-rose-500/35 bg-rose-500/18 text-rose-300 hover:bg-rose-500/30 hover:text-rose-200',
  },
  {
    index: 1 as const,
    key: 'Y',
    pillClass:
      'border-emerald-500/35 bg-emerald-500/18 text-emerald-300 hover:bg-emerald-500/30 hover:text-emerald-200',
  },
  {
    index: 2 as const,
    key: 'Z',
    pillClass:
      'border-sky-500/35 bg-sky-500/18 text-sky-300 hover:bg-sky-500/30 hover:text-sky-200',
  },
] as const;

export function Vec3Field(props: Vec3FieldProps<[number, number, number]>): ReactElement;
export function Vec3Field(props: Vec3FieldProps<readonly [number, number, number]>): ReactElement;
export function Vec3Field(props: Vec3FieldProps): ReactElement;
export function Vec3Field(props: AnyVec3FieldProps): ReactElement {
  const {
    label,
    value,
    unit,
    step = 0.1,
    precision = 2,
    min,
    max,
    disabled = false,
    resetLabel,
    onReset,
    onTransactionStart,
    onTransactionEnd,
    className,
  } = props;
  const resetTitle = resetLabel ?? `重置${label}`;

  return (
    <div data-slot="vec3-field" className={cn('flex flex-col gap-1', className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground select-none">{label}</span>
        {onReset && (
          <button
            type="button"
            disabled={disabled}
            onClick={onReset}
            title={resetTitle}
            aria-label={resetTitle}
            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-[10.5px] text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
          >
            <RotateCcw className="size-3" />
            <span>重置</span>
          </button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {AXIS_CONFIG.map((axis) => (
          <NumberScrubber
            key={axis.key}
            label={axis.key}
            labelClassName={axis.pillClass}
            ariaLabel={`${label} ${axis.key}`}
            value={readAxis(value, axis.index)}
            onChange={(nextComp) => emitAxisUpdate(props, axis.index, nextComp)}
            unit={unit}
            step={step}
            precision={precision}
            min={min}
            max={max}
            disabled={disabled}
            onScrubStart={onTransactionStart}
            onScrubEnd={onTransactionEnd}
          />
        ))}
      </div>
    </div>
  );
}

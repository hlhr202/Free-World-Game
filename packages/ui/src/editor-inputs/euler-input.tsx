import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { cn } from '../lib/utils';
import { NumberScrubber } from './number-scrubber';

export interface QuaternionValue {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface EulerAnglesDeg {
  x: number;
  y: number;
  z: number;
}

export const IDENTITY_QUATERNION: QuaternionValue = Object.freeze({
  x: 0,
  y: 0,
  z: 0,
  w: 1,
});

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function cleanZero(n: number): number {
  return Object.is(n, -0) || Math.abs(n) < 1e-15 ? 0 : n;
}

export function normalizeQuat(q: QuaternionValue): QuaternionValue {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(len) || len < 1e-12) {
    return { x: 0, y: 0, z: 0, w: 1 };
  }
  return {
    x: cleanZero(q.x / len),
    y: cleanZero(q.y / len),
    z: cleanZero(q.z / len),
    w: cleanZero(q.w / len),
  };
}

/**
 * Converts a quaternion to intrinsic XYZ Euler angles in degrees (matching Three.js `Euler('XYZ')`).
 */
export function quatToEulerDeg(quat: QuaternionValue): EulerAnglesDeg {
  const { x, y, z, w } = normalizeQuat(quat);

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const m11 = 1 - (yy + zz);
  const m12 = xy - wz;
  const m13 = xz + wy;
  const m22 = 1 - (xx + zz);
  const m23 = yz - wx;
  const m32 = yz + wx;
  const m33 = 1 - (xx + yy);

  const clampedM13 = Math.max(-1, Math.min(1, m13));
  const ry = Math.asin(clampedM13);
  let rx: number;
  let rz: number;

  if (Math.abs(m13) < 0.9999999) {
    rx = Math.atan2(-m23, m33);
    rz = Math.atan2(-m12, m11);
  } else {
    rx = Math.atan2(m32, m22);
    rz = 0;
  }

  return {
    x: cleanZero(rx * RAD_TO_DEG),
    y: cleanZero(ry * RAD_TO_DEG),
    z: cleanZero(rz * RAD_TO_DEG),
  };
}

/**
 * Converts intrinsic XYZ Euler angles in degrees to a strictly unit-norm quaternion (matching Three.js `Euler('XYZ')`).
 */
export function eulerDegToQuat(euler: EulerAnglesDeg): QuaternionValue {
  const hx = (Number.isFinite(euler.x) ? euler.x : 0) * DEG_TO_RAD * 0.5;
  const hy = (Number.isFinite(euler.y) ? euler.y : 0) * DEG_TO_RAD * 0.5;
  const hz = (Number.isFinite(euler.z) ? euler.z : 0) * DEG_TO_RAD * 0.5;

  const c1 = Math.cos(hx);
  const c2 = Math.cos(hy);
  const c3 = Math.cos(hz);
  const s1 = Math.sin(hx);
  const s2 = Math.sin(hy);
  const s3 = Math.sin(hz);

  return normalizeQuat({
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 + s1 * s2 * c3,
    w: c1 * c2 * c3 - s1 * s2 * s3,
  });
}

function isSameRotation(a: QuaternionValue, b: QuaternionValue, eps = 1e-4): boolean {
  const na = normalizeQuat(a);
  const nb = normalizeQuat(b);
  const dot = Math.abs(na.x * nb.x + na.y * nb.y + na.z * nb.z + na.w * nb.w);
  return 1 - dot <= eps;
}

export interface EulerInputProps {
  quaternion: QuaternionValue;
  onChange: (nextQuaternion: QuaternionValue) => void;
  label?: string | undefined;
  step?: number | undefined;
  precision?: number | undefined;
  disabled?: boolean | undefined;
  showReset?: boolean | undefined;
  onReset?: (() => void) | undefined;
  onTransactionStart?: (() => void) | undefined;
  onTransactionEnd?: (() => void) | undefined;
  className?: string | undefined;
}

const EULER_AXES = [
  {
    axis: 'x' as const,
    label: 'X',
    pillClass:
      'border-rose-500/35 bg-rose-500/18 text-rose-300 hover:bg-rose-500/30 hover:text-rose-200',
  },
  {
    axis: 'y' as const,
    label: 'Y',
    pillClass:
      'border-emerald-500/35 bg-emerald-500/18 text-emerald-300 hover:bg-emerald-500/30 hover:text-emerald-200',
  },
  {
    axis: 'z' as const,
    label: 'Z',
    pillClass:
      'border-sky-500/35 bg-sky-500/18 text-sky-300 hover:bg-sky-500/30 hover:text-sky-200',
  },
] as const;

export function EulerInput({
  quaternion,
  onChange,
  label = '旋转',
  step = 1,
  precision = 1,
  disabled = false,
  showReset = true,
  onReset,
  onTransactionStart,
  onTransactionEnd,
  className,
}: EulerInputProps) {
  const [localEuler, setLocalEuler] = useState<EulerAnglesDeg>(() => quatToEulerDeg(quaternion));
  const lastEmittedQuatRef = useRef<QuaternionValue>(normalizeQuat(quaternion));
  const scrubbingCountRef = useRef(0);

  useEffect(() => {
    if (scrubbingCountRef.current > 0) {
      return;
    }
    if (!isSameRotation(quaternion, lastEmittedQuatRef.current)) {
      const nextNormalized = normalizeQuat(quaternion);
      lastEmittedQuatRef.current = nextNormalized;
      setLocalEuler(quatToEulerDeg(nextNormalized));
    }
  }, [quaternion.x, quaternion.y, quaternion.z, quaternion.w]);

  const handleAxisChange = (axis: keyof EulerAnglesDeg, nextDeg: number) => {
    const nextEuler: EulerAnglesDeg = { ...localEuler, [axis]: nextDeg };
    const nextQuat = eulerDegToQuat(nextEuler);
    lastEmittedQuatRef.current = nextQuat;
    setLocalEuler(nextEuler);
    onChange(nextQuat);
  };

  const handleReset = () => {
    const identity: QuaternionValue = { x: 0, y: 0, z: 0, w: 1 };
    lastEmittedQuatRef.current = identity;
    setLocalEuler({ x: 0, y: 0, z: 0 });
    if (onReset) {
      onReset();
      return;
    }
    onTransactionStart?.();
    onChange(identity);
    onTransactionEnd?.();
  };

  return (
    <div data-slot="euler-input" className={cn('flex flex-col gap-1', className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground select-none">{label}</span>
        {showReset && (
          <button
            type="button"
            disabled={disabled}
            onClick={handleReset}
            title={`重置${label}`}
            aria-label={`重置${label}`}
            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-[10.5px] text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
          >
            <RotateCcw className="size-3" />
            <span>重置</span>
          </button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {EULER_AXES.map(({ axis, label: axisLabel, pillClass }) => (
          <NumberScrubber
            key={axis}
            label={axisLabel}
            labelClassName={pillClass}
            ariaLabel={`${label} ${axisLabel}`}
            value={localEuler[axis]}
            onChange={(deg) => handleAxisChange(axis, deg)}
            unit="°"
            step={step}
            precision={precision}
            disabled={disabled}
            onScrubStart={() => {
              scrubbingCountRef.current += 1;
              onTransactionStart?.();
            }}
            onScrubEnd={() => {
              scrubbingCountRef.current = Math.max(0, scrubbingCountRef.current - 1);
              onTransactionEnd?.();
            }}
          />
        ))}
      </div>
    </div>
  );
}

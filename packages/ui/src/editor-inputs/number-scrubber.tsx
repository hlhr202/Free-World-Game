import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { cn } from '../lib/utils';

export interface NumberScrubberProps {
  value: number;
  onChange: (nextValue: number) => void;
  label?: ReactNode;
  labelClassName?: string | undefined;
  unit?: string | undefined;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  precision?: number | undefined;
  disabled?: boolean | undefined;
  placeholder?: string | undefined;
  ariaLabel?: string | undefined;
  className?: string | undefined;
  inputClassName?: string | undefined;
  onScrubStart?: (() => void) | undefined;
  onScrubEnd?: (() => void) | undefined;
}

function inferStepPrecision(step: number): number {
  if (!Number.isFinite(step) || step <= 0) {
    return 2;
  }
  const text = step.toString();
  const expIdx = text.indexOf('e-');
  if (expIdx !== -1) {
    return Math.min(6, Math.max(0, Number.parseInt(text.slice(expIdx + 2), 10) || 2));
  }
  const dotIdx = text.indexOf('.');
  if (dotIdx === -1) {
    return 0;
  }
  return Math.min(6, text.length - dotIdx - 1);
}

export function clampAndRoundNumber(
  raw: number,
  min = -Infinity,
  max = Infinity,
  precision = 2,
): number {
  if (!Number.isFinite(raw)) {
    return 0;
  }
  const clamped = Math.min(max, Math.max(min, raw));
  const factor = 10 ** Math.max(0, Math.min(8, precision));
  const rounded = Math.round(clamped * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function formatScrubberNumber(value: number, precision: number): string {
  if (!Number.isFinite(value)) {
    return '0';
  }
  const normalized = clampAndRoundNumber(value, -Infinity, Infinity, precision);
  return Number(normalized.toFixed(Math.max(0, Math.min(8, precision)))).toString();
}

export function NumberScrubber({
  value,
  onChange,
  label,
  labelClassName,
  unit,
  min = -Infinity,
  max = Infinity,
  step = 0.1,
  precision,
  disabled = false,
  placeholder,
  ariaLabel,
  className,
  inputClassName,
  onScrubStart,
  onScrubEnd,
}: NumberScrubberProps) {
  const resolvedPrecision = precision ?? Math.max(inferStepPrecision(step), step < 1 ? 2 : 0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [draftText, setDraftText] = useState(() => formatScrubberNumber(value, resolvedPrecision));

  const scrubStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    lastX: number;
    accumValue: number;
    lastEmitted: number;
    moved: boolean;
  } | null>(null);

  const onScrubEndRef = useRef(onScrubEnd);
  onScrubEndRef.current = onScrubEnd;

  useEffect(() => {
    if (!isFocused) {
      setDraftText(formatScrubberNumber(value, resolvedPrecision));
    }
  }, [value, resolvedPrecision, isFocused]);

  useEffect(() => {
    return () => {
      if (scrubStateRef.current?.active) {
        scrubStateRef.current.active = false;
        onScrubEndRef.current?.();
      }
    };
  }, []);

  const commitText = useCallback(
    (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed) {
        setDraftText(formatScrubberNumber(value, resolvedPrecision));
        return;
      }
      const parsed = Number(trimmed);
      if (Number.isNaN(parsed) || !Number.isFinite(parsed)) {
        setDraftText(formatScrubberNumber(value, resolvedPrecision));
        return;
      }
      const next = clampAndRoundNumber(parsed, min, max, resolvedPrecision);
      setDraftText(formatScrubberNumber(next, resolvedPrecision));
      if (next !== value) {
        onChange(next);
      }
    },
    [max, min, onChange, resolvedPrecision, value],
  );

  const handleLabelPointerDown = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (disabled || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startVal = Number.isFinite(value) ? value : 0;
    scrubStateRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      lastX: event.clientX,
      accumValue: startVal,
      lastEmitted: startVal,
      moved: false,
    };
    setIsScrubbing(true);
    onScrubStart?.();
  };

  const handleLabelPointerMove = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const state = scrubStateRef.current;
    if (!state || !state.active || state.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - state.lastX;
    state.lastX = event.clientX;
    if (Math.abs(event.clientX - state.startX) >= 2) {
      state.moved = true;
    }
    if (dx === 0) {
      return;
    }
    const speedMultiplier = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
    const deltaValue = (dx / 2) * step * speedMultiplier;
    const effectivePrecision = event.altKey
      ? Math.min(6, resolvedPrecision + 1)
      : resolvedPrecision;
    state.accumValue = Math.min(max, Math.max(min, state.accumValue + deltaValue));
    const next = clampAndRoundNumber(state.accumValue, min, max, effectivePrecision);
    if (next !== state.lastEmitted) {
      state.lastEmitted = next;
      onChange(next);
    }
  };

  const finishScrub = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const state = scrubStateRef.current;
    if (!state || !state.active || state.pointerId !== event.pointerId) {
      return;
    }
    const wasClickOnly = !state.moved;
    state.active = false;
    scrubStateRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsScrubbing(false);
    onScrubEnd?.();
    if (wasClickOnly) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitText(draftText);
      event.currentTarget.blur();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setDraftText(formatScrubberNumber(value, resolvedPrecision));
      event.currentTarget.blur();
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const dir = event.key === 'ArrowUp' ? 1 : -1;
      const mult = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
      const base = Number.isFinite(Number(draftText)) ? Number(draftText) : value;
      const effectivePrecision = event.altKey
        ? Math.min(6, resolvedPrecision + 1)
        : resolvedPrecision;
      const next = clampAndRoundNumber(base + dir * step * mult, min, max, effectivePrecision);
      setDraftText(formatScrubberNumber(next, effectivePrecision));
      if (next !== value) {
        onChange(next);
      }
    }
  };

  return (
    <div
      data-slot="number-scrubber"
      data-scrubbing={isScrubbing || undefined}
      data-disabled={disabled || undefined}
      className={cn(
        'group flex h-7 min-w-0 items-center overflow-hidden rounded-md border border-input bg-neutral-900/90 text-xs shadow-xs transition-colors',
        'focus-within:border-ring focus-within:ring-1 focus-within:ring-ring',
        isScrubbing && 'border-sky-500/70 ring-1 ring-sky-500/40',
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
    >
      {label !== undefined && (
        <span
          role="presentation"
          onPointerDown={handleLabelPointerDown}
          onPointerMove={handleLabelPointerMove}
          onPointerUp={finishScrub}
          onPointerCancel={finishScrub}
          title="左右拖动微调数值（按住 Shift 加速 10 倍，Alt 精细 0.1 倍）"
          className={cn(
            'flex h-full shrink-0 cursor-ew-resize touch-none items-center justify-center border-r border-border/80 bg-neutral-800/80 px-1.5 text-[11px] font-semibold text-muted-foreground transition-colors select-none hover:bg-neutral-700/80 hover:text-foreground',
            isScrubbing && 'bg-sky-500/20 text-sky-200',
            labelClassName,
          )}
        >
          {label}
        </span>
      )}
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel ?? (typeof label === 'string' ? label : '数值输入')}
        value={isFocused ? draftText : formatScrubberNumber(value, resolvedPrecision)}
        onFocus={(event) => {
          setIsFocused(true);
          setDraftText(formatScrubberNumber(value, resolvedPrecision));
          event.currentTarget.select();
        }}
        onChange={(event) => setDraftText(event.target.value)}
        onBlur={() => {
          setIsFocused(false);
          commitText(draftText);
        }}
        onKeyDown={handleInputKeyDown}
        className={cn(
          'h-full w-full min-w-0 flex-1 bg-transparent px-1.5 font-mono text-xs tabular-nums text-foreground outline-none placeholder:text-muted-foreground',
          inputClassName,
        )}
      />
      {unit && (
        <span
          data-slot="number-scrubber-unit"
          className="pointer-events-none shrink-0 pr-1.5 font-mono text-[10px] text-muted-foreground select-none"
        >
          {unit}
        </span>
      )}
    </div>
  );
}

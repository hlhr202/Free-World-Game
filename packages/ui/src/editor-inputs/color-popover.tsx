import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Input } from '../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Slider } from '../components/ui/slider';
import { cn } from '../lib/utils';
import {
  DEFAULT_SWATCH_PRESETS,
  hsvToRgb,
  parseHexColor,
  rgbToHex,
  rgbToHsv,
  type HsvColor,
  type RgbColor,
} from './color-utils';
import { NumberScrubber } from './number-scrubber';

export { parseHexColor, rgbToHex, type HsvColor, type RgbColor };

export interface ColorPopoverProps {
  value: string;
  onChange: (nextHex: string) => void;
  label?: string | undefined;
  alpha?: number | undefined;
  onAlphaChange?: ((nextAlpha: number) => void) | undefined;
  intensity?: number | undefined;
  onIntensityChange?: ((nextIntensity: number) => void) | undefined;
  maxIntensity?: number | undefined;
  presets?: readonly string[] | undefined;
  disabled?: boolean | undefined;
  onTransactionStart?: (() => void) | undefined;
  onTransactionEnd?: (() => void) | undefined;
  className?: string | undefined;
}

export function ColorPopover({
  value,
  onChange,
  label,
  alpha,
  onAlphaChange,
  intensity,
  onIntensityChange,
  maxIntensity = 20,
  presets = DEFAULT_SWATCH_PRESETS,
  disabled = false,
  onTransactionStart,
  onTransactionEnd,
  className,
}: ColorPopoverProps) {
  const rgb = useMemo(() => parseHexColor(value), [value]);
  const normalizedHex = useMemo(() => rgbToHex(rgb), [rgb]);
  const [hsv, setHsv] = useState<HsvColor>(() => rgbToHsv(rgb));
  const [hexDraft, setHexDraft] = useState(normalizedHex);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const draggingSvRef = useRef(false);

  useEffect(() => {
    setHexDraft(normalizedHex);
    const currentFromHsv = rgbToHex(hsvToRgb(hsv));
    if (currentFromHsv !== normalizedHex) {
      setHsv(rgbToHsv(rgb));
    }
  }, [normalizedHex]);

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = canvasRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const s = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / Math.max(1, rect.height)));
    const nextHsv = { h: hsv.h, s, v };
    setHsv(nextHsv);
    onChange(rgbToHex(hsvToRgb(nextHsv)));
  };

  const handleSvPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingSvRef.current = true;
    onTransactionStart?.();
    updateSvFromPointer(event.clientX, event.clientY);
  };

  const handleSvPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingSvRef.current) {
      return;
    }
    updateSvFromPointer(event.clientX, event.clientY);
  };

  const handleSvPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingSvRef.current) {
      return;
    }
    draggingSvRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onTransactionEnd?.();
  };

  const commitHexDraft = () => {
    const cleaned = hexDraft.trim();
    if (/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(cleaned)) {
      const nextRgb = parseHexColor(cleaned);
      const nextHex = rgbToHex(nextRgb);
      setHsv(rgbToHsv(nextRgb));
      setHexDraft(nextHex);
      if (nextHex !== normalizedHex) {
        onChange(nextHex);
      }
    } else {
      setHexDraft(normalizedHex);
    }
  };

  const pureHueHex = rgbToHex(hsvToRgb({ h: hsv.h, s: 1, v: 1 }));

  return (
    <Popover>
      <PopoverTrigger
        disabled={disabled}
        aria-label={label ?? '选择颜色'}
        className={cn(
          'flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border border-input bg-neutral-900/90 px-2 text-xs text-foreground shadow-xs transition-colors outline-none hover:border-neutral-600 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
      >
        <span
          data-slot="color-swatch"
          className="size-4 shrink-0 rounded-xs border border-white/20 shadow-inner"
          style={{
            backgroundColor: normalizedHex,
            opacity: alpha !== undefined ? Math.max(0.15, Math.min(1, alpha)) : 1,
          }}
        />
        <span className="truncate font-mono text-xs uppercase">{normalizedHex}</span>
        {intensity !== undefined && (
          <span className="ml-auto shrink-0 font-mono text-[10.5px] text-amber-300/90">
            HDR {intensity.toFixed(1)}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3">
        <div className="flex flex-col gap-2.5">
          {label && <div className="text-[11px] font-semibold text-foreground">{label}</div>}
          <div
            ref={canvasRef}
            onPointerDown={handleSvPointerDown}
            onPointerMove={handleSvPointerMove}
            onPointerUp={handleSvPointerEnd}
            onPointerCancel={handleSvPointerEnd}
            className="relative h-32 w-full cursor-crosshair touch-none overflow-hidden rounded-md border border-border select-none"
            style={{ backgroundColor: pureHueHex }}
          >
            <div
              className="absolute inset-0"
              style={{
                background: 'linear-gradient(to right, #ffffff, rgba(255,255,255,0))',
              }}
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background: 'linear-gradient(to top, #000000, rgba(0,0,0,0))',
              }}
            />
            <span
              className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md ring-1 ring-black/60"
              style={{
                left: `${hsv.s * 100}%`,
                top: `${(1 - hsv.v) * 100}%`,
                backgroundColor: normalizedHex,
              }}
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="w-6 shrink-0 text-[10.5px] text-muted-foreground">色相</span>
            <Slider
              value={Math.round(hsv.h)}
              min={0}
              max={360}
              step={1}
              onValueChange={(nextHue) => {
                const nextHsv = { ...hsv, h: nextHue };
                setHsv(nextHsv);
                onChange(rgbToHex(hsvToRgb(nextHsv)));
              }}
              onValueCommitted={() => onTransactionEnd?.()}
            />
          </div>

          <div className="flex items-center gap-2">
            <span
              className="size-6 shrink-0 rounded border border-white/20"
              style={{ backgroundColor: normalizedHex }}
            />
            <Input
              aria-label="十六进制色值"
              value={hexDraft}
              onChange={(e) => setHexDraft(e.target.value)}
              onBlur={commitHexDraft}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitHexDraft();
                }
              }}
              className="font-mono uppercase"
            />
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <NumberScrubber
              label="R"
              labelClassName="text-rose-300"
              value={rgb.r}
              min={0}
              max={255}
              step={1}
              precision={0}
              onChange={(r) => onChange(rgbToHex({ ...rgb, r }))}
              onScrubStart={onTransactionStart}
              onScrubEnd={onTransactionEnd}
            />
            <NumberScrubber
              label="G"
              labelClassName="text-emerald-300"
              value={rgb.g}
              min={0}
              max={255}
              step={1}
              precision={0}
              onChange={(g) => onChange(rgbToHex({ ...rgb, g }))}
              onScrubStart={onTransactionStart}
              onScrubEnd={onTransactionEnd}
            />
            <NumberScrubber
              label="B"
              labelClassName="text-sky-300"
              value={rgb.b}
              min={0}
              max={255}
              step={1}
              precision={0}
              onChange={(b) => onChange(rgbToHex({ ...rgb, b }))}
              onScrubStart={onTransactionStart}
              onScrubEnd={onTransactionEnd}
            />
          </div>

          {(onAlphaChange || onIntensityChange) && (
            <div className="grid grid-cols-2 gap-1.5">
              {onAlphaChange && (
                <NumberScrubber
                  label="透明"
                  value={alpha ?? 1}
                  min={0}
                  max={1}
                  step={0.01}
                  precision={2}
                  onChange={onAlphaChange}
                  onScrubStart={onTransactionStart}
                  onScrubEnd={onTransactionEnd}
                />
              )}
              {onIntensityChange && (
                <NumberScrubber
                  label="强度"
                  value={intensity ?? 1}
                  min={0}
                  max={maxIntensity}
                  step={0.05}
                  precision={2}
                  onChange={onIntensityChange}
                  onScrubStart={onTransactionStart}
                  onScrubEnd={onTransactionEnd}
                />
              )}
            </div>
          )}

          {presets.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {presets.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  title={swatch}
                  aria-label={`预设色值 ${swatch}`}
                  onClick={() => {
                    const nextRgb = parseHexColor(swatch);
                    setHsv(rgbToHsv(nextRgb));
                    onChange(rgbToHex(nextRgb));
                  }}
                  className={cn(
                    'size-5 cursor-pointer rounded border border-white/15 transition-transform outline-none hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring',
                    swatch.toLowerCase() === normalizedHex && 'ring-2 ring-white',
                  )}
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

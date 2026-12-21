import type { ReactNode } from 'react';
import type { DocumentStoreState, FieldMeta } from '@free-world/shared';
import {
  CatalogCombobox,
  ColorPopover,
  EulerInput,
  Input,
  NumberScrubber,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Vec3Field,
} from '@free-world/ui';
import {
  SliderScrubberField,
  SwitchRow,
  buildCatalogOptions,
  hexToLinearTuple,
  hexToSrgbaObj,
  linearTupleToHex,
  srgbaObjToHex,
} from './inspector-utils';

export function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isUnknownArray(v: unknown): v is unknown[] {
  return Array.isArray(v);
}

export function isQuatObj(v: unknown): v is { x: number; y: number; z: number; w: number } {
  return (
    isPlainRecord(v) &&
    typeof v['x'] === 'number' &&
    typeof v['y'] === 'number' &&
    typeof v['z'] === 'number' &&
    typeof v['w'] === 'number' &&
    Object.keys(v).length === 4
  );
}

export function isSrgbaObj(
  v: unknown,
): v is { red: number; green: number; blue: number; alpha: number } {
  return (
    isPlainRecord(v) &&
    typeof v['red'] === 'number' &&
    typeof v['green'] === 'number' &&
    typeof v['blue'] === 'number'
  );
}

export function cloneTemplateItem(sample: unknown): unknown {
  if (typeof sample === 'number' || typeof sample === 'string') return sample;
  if (typeof sample === 'boolean') return false;
  if (Array.isArray(sample)) return sample.map(cloneTemplateItem);
  if (isPlainRecord(sample)) {
    const copy: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(sample)) copy[k] = cloneTemplateItem(val);
    return copy;
  }
  return 0;
}

export interface RenderLeafFieldArgs {
  keyId: string;
  label: string;
  value: unknown;
  meta?: FieldMeta | undefined;
  state: DocumentStoreState;
  onWrite: (nextVal: unknown) => void;
  beginTx: () => void;
  endTx: () => void;
}

export function renderMetadataLeafField({
  keyId,
  label,
  value,
  meta,
  state,
  onWrite,
  beginTx,
  endTx,
}: RenderLeafFieldArgs): { handled: true; node: ReactNode } | { handled: false } {
  if (typeof value === 'boolean') {
    return {
      handled: true,
      node: (
        <SwitchRow
          key={keyId}
          label={label}
          description={meta?.description}
          checked={value}
          onCheckedChange={(checked) => onWrite(checked)}
        />
      ),
    };
  }

  if (typeof value === 'number') {
    if (meta?.widget === 'slider' && meta.min !== undefined && meta.max !== undefined) {
      return {
        handled: true,
        node: (
          <SliderScrubberField
            key={keyId}
            label={label}
            description={meta.description}
            value={value}
            min={meta.min}
            max={meta.max}
            step={meta.step ?? 0.05}
            unit={meta.unit}
            precision={meta.precision}
            onChange={onWrite}
            onTransactionStart={beginTx}
            onTransactionEnd={endTx}
          />
        ),
      };
    }
    return {
      handled: true,
      node: (
        <div key={keyId} className="flex items-center justify-between gap-2">
          <span title={meta?.description} className="truncate text-[11px] text-muted-foreground">
            {label}
          </span>
          <NumberScrubber
            value={value}
            min={meta?.min}
            max={meta?.max}
            step={meta?.step ?? 0.1}
            unit={meta?.unit}
            precision={meta?.precision}
            ariaLabel={label}
            className="w-28 shrink-0"
            onChange={onWrite}
            onScrubStart={beginTx}
            onScrubEnd={endTx}
          />
        </div>
      ),
    };
  }

  if (typeof value === 'string') {
    if (meta?.options && meta.options.length > 0) {
      return {
        handled: true,
        node: (
          <div key={keyId} className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">{label}</span>
            <Select
              value={value}
              onValueChange={(v) => {
                if (v !== null) onWrite(v);
              }}
            >
              <SelectTrigger aria-label={label}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {meta.options.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ),
      };
    }
    if (meta?.catalogRef) {
      const opts = buildCatalogOptions(state, meta.catalogRef);
      return {
        handled: true,
        node: (
          <div key={keyId} className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">{label}</span>
            <CatalogCombobox
              ariaLabel={label}
              value={value}
              options={opts}
              onChange={(v) => {
                if (v) onWrite(v);
              }}
            />
          </div>
        ),
      };
    }
    return {
      handled: true,
      node: (
        <div key={keyId} className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">{label}</span>
          <Input aria-label={label} value={value} onChange={(e) => onWrite(e.target.value)} />
        </div>
      ),
    };
  }

  if (isQuatObj(value)) {
    return {
      handled: true,
      node: (
        <EulerInput
          key={keyId}
          label={label}
          quaternion={value}
          onChange={onWrite}
          onTransactionStart={beginTx}
          onTransactionEnd={endTx}
        />
      ),
    };
  }

  if (isSrgbaObj(value)) {
    return {
      handled: true,
      node: (
        <div key={keyId} className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">{label}</span>
          <ColorPopover
            label={label}
            className="w-36"
            value={srgbaObjToHex(value)}
            alpha={value.alpha}
            onChange={(hex) => onWrite(hexToSrgbaObj(hex, value.alpha))}
            onTransactionStart={beginTx}
            onTransactionEnd={endTx}
          />
        </div>
      ),
    };
  }

  if (Array.isArray(value)) {
    if (value.length === 3 && value.every((n) => typeof n === 'number')) {
      const tuple = value as [number, number, number];
      if (meta?.widget === 'color') {
        return {
          handled: true,
          node: (
            <div key={keyId} className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">{label}</span>
              <ColorPopover
                label={label}
                className="w-36"
                value={linearTupleToHex(tuple)}
                onChange={(hex) => onWrite(hexToLinearTuple(hex))}
                onTransactionStart={beginTx}
                onTransactionEnd={endTx}
              />
            </div>
          ),
        };
      }
      return {
        handled: true,
        node: (
          <Vec3Field
            key={keyId}
            label={label}
            value={tuple}
            unit={meta?.unit}
            step={meta?.step ?? 0.1}
            onChange={(next) => onWrite([next[0], next[1], next[2]])}
            onTransactionStart={beginTx}
            onTransactionEnd={endTx}
          />
        ),
      };
    }

    if (value.length === 2 && value.every((n) => typeof n === 'number')) {
      const pair = value as [number, number];
      return {
        handled: true,
        node: (
          <div key={keyId} className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">{label}</span>
            <div className="grid grid-cols-2 gap-1.5">
              <NumberScrubber
                label="X"
                value={pair[0]}
                step={meta?.step ?? 0.1}
                unit={meta?.unit}
                onChange={(x) => onWrite([x, pair[1]])}
                onScrubStart={beginTx}
                onScrubEnd={endTx}
              />
              <NumberScrubber
                label="Y"
                value={pair[1]}
                step={meta?.step ?? 0.1}
                unit={meta?.unit}
                onChange={(y) => onWrite([pair[0], y])}
                onScrubStart={beginTx}
                onScrubEnd={endTx}
              />
            </div>
          </div>
        ),
      };
    }
  }

  return { handled: false };
}

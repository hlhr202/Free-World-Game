import { useCallback, useSyncExternalStore, type ReactNode } from 'react';
import type { CatalogRefKind, DocumentStore, DocumentStoreState } from '@free-world/shared';
import {
  Badge,
  NumberScrubber,
  Slider,
  Switch,
  parseHexColor,
  rgbToHex,
  type CatalogOption,
} from '@free-world/ui';

export function useDocumentState(store: DocumentStore): DocumentStoreState {
  const subscribe = useCallback(
    (onStoreChange: () => void) => store.subscribe(onStoreChange),
    [store],
  );
  const getSnapshot = useCallback(() => store.getState(), [store]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function linearToSrgbByte(linear: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(linear) ? linear : 0));
  const srgb = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(srgb * 255)));
}

export function srgbByteToLinear(byte: number): number {
  const srgb = Math.max(0, Math.min(255, byte)) / 255;
  const linear = srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  return Math.round(linear * 10000) / 10000;
}

export function linearTupleToHex(rgb: readonly [number, number, number]): string {
  return rgbToHex({
    r: linearToSrgbByte(rgb[0]),
    g: linearToSrgbByte(rgb[1]),
    b: linearToSrgbByte(rgb[2]),
  });
}

export function hexToLinearTuple(hex: string): [number, number, number] {
  const { r, g, b } = parseHexColor(hex);
  return [srgbByteToLinear(r), srgbByteToLinear(g), srgbByteToLinear(b)];
}

export function srgbaObjToHex(c: { red: number; green: number; blue: number }): string {
  return rgbToHex({
    r: Math.round(Math.max(0, Math.min(1, c.red)) * 255),
    g: Math.round(Math.max(0, Math.min(1, c.green)) * 255),
    b: Math.round(Math.max(0, Math.min(1, c.blue)) * 255),
  });
}

export function hexToSrgbaObj(
  hex: string,
  alpha = 1,
): { red: number; green: number; blue: number; alpha: number } {
  const { r, g, b } = parseHexColor(hex);
  return {
    red: Math.round((r / 255) * 1000) / 1000,
    green: Math.round((g / 255) * 1000) / 1000,
    blue: Math.round((b / 255) * 1000) / 1000,
    alpha: Math.max(0, Math.min(1, alpha)),
  };
}

const CLOUD_PRESET_LABELS_CN: Record<string, string> = {
  clear: '无云',
  fair: '少云',
  cloudy: '多云',
  overcast: '阴天',
  default: '均衡云层',
  best: '高耸浓积云',
};

const SKY_PRESET_LABELS_CN: Record<string, string> = {
  default: '晴朗蓝天',
  hazy: '薄雾天空',
};

const TOD_PRESET_LABELS_CN: Record<string, string> = {
  day: '标准昼夜轨迹',
};

const ENEMY_LABELS_CN: Record<string, string> = {
  placeholder_grunt: '骷髅步兵',
};

export function buildCatalogOptions(
  state: DocumentStoreState,
  kind: CatalogRefKind,
): CatalogOption[] {
  switch (kind) {
    case 'prefabs': {
      const cat = state.getEffectiveState('prefabs');
      return Object.values(cat.prefabs)
        .toSorted((a, b) => a.id.localeCompare(b.id))
        .map((p) => ({
          value: p.id,
          label: p.displayName || p.id,
          description: p.id,
          group: p.id.startsWith('gameplay/')
            ? '出生点与触发器'
            : p.id.startsWith('editor/')
              ? '基础几何体'
              : '场景预制体',
        }));
    }
    case 'clouds': {
      const env = state.getEffectiveState('environment');
      return Object.keys(env.clouds).map((k) => ({
        value: k,
        label: CLOUD_PRESET_LABELS_CN[k] ?? k,
        description: k,
      }));
    }
    case 'sky': {
      const env = state.getEffectiveState('environment');
      return Object.keys(env.sky).map((k) => ({
        value: k,
        label: SKY_PRESET_LABELS_CN[k] ?? k,
        description: k,
      }));
    }
    case 'timeOfDay': {
      const env = state.getEffectiveState('environment');
      return Object.keys(env.timeOfDay).map((k) => ({
        value: k,
        label: TOD_PRESET_LABELS_CN[k] ?? k,
        description: k,
      }));
    }
    case 'environmentBundles': {
      const env = state.getEffectiveState('environment');
      return Object.keys(env.environmentBundles).map((k) => ({
        value: k,
        label: k === 'default' ? '默认晴朗环境' : k === 'hazy_day_fair' ? '薄雾白昼环境' : k,
        description: k,
      }));
    }
    case 'terrainRecipes': {
      const tr = state.getEffectiveState('terrainRecipe');
      return Object.keys(tr.recipes).map((k) => ({
        value: k,
        label: k === 'showcase/cdlod' ? '中央盆地与群山配方' : k,
        description: k,
      }));
    }
    case 'terrainMaterials': {
      const tm = state.getEffectiveState('terrainMaterial');
      return Object.keys(tm.materials).map((k) => ({
        value: k,
        label: k === 'default' ? '默认草地岩层材质' : k,
        description: k,
      }));
    }
    case 'vegetationProfiles': {
      const veg = state.getEffectiveState('vegetation');
      return Object.keys(veg.profiles).map((k) => ({
        value: k,
        label: k === 'default' ? '默认温带草海与阔叶林' : k,
        description: k,
      }));
    }
    case 'gameplayProfiles': {
      const gp = state.getEffectiveState('gameplay');
      return Object.keys(gp.profiles).map((k) => ({
        value: k,
        label: k === 'default' ? '默认角色与战斗配置' : k,
        description: k,
      }));
    }
    case 'enemyArchetypes': {
      const gp = state.getEffectiveState('gameplay');
      const profile = gp.profiles[gp.activeProfile] ?? Object.values(gp.profiles)[0];
      const map = profile?.enemyArchetypes ?? {};
      return Object.keys(map).map((k) => ({
        value: k,
        label: ENEMY_LABELS_CN[k] ?? k,
        description: k,
      }));
    }
    default: {
      const exhaustiveCheck: never = kind;
      return exhaustiveCheck;
    }
  }
}

export interface SliderScrubberFieldProps {
  label: string;
  description?: string | undefined;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string | undefined;
  precision?: number | undefined;
  disabled?: boolean | undefined;
  isTemporary?: boolean | undefined;
  onChange: (next: number) => void;
  onTransactionStart?: (() => void) | undefined;
  onTransactionEnd?: (() => void) | undefined;
}

export function SliderScrubberField({
  label,
  description,
  value,
  min,
  max,
  step,
  unit,
  precision,
  disabled = false,
  isTemporary = false,
  onChange,
  onTransactionStart,
  onTransactionEnd,
}: SliderScrubberFieldProps) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-1.5">
        <span
          title={description}
          className="truncate text-[11px] font-medium text-muted-foreground select-none"
        >
          {label}
        </span>
        <div className="flex items-center gap-1.5">
          {isTemporary && (
            <Badge variant="warning" className="h-4 px-1 text-[9.5px]">
              试玩临时值
            </Badge>
          )}
          <NumberScrubber
            value={value}
            min={min}
            max={max}
            step={step}
            precision={precision}
            unit={unit}
            ariaLabel={label}
            disabled={disabled}
            onChange={onChange}
            onScrubStart={onTransactionStart}
            onScrubEnd={onTransactionEnd}
            className="w-22 shrink-0"
          />
        </div>
      </div>
      <Slider<number>
        value={Math.max(min, Math.min(max, value))}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={(nextVal) => {
          onTransactionStart?.();
          onChange(nextVal);
        }}
        onValueCommitted={() => {
          onTransactionEnd?.();
        }}
      />
    </div>
  );
}

export function SwitchRow({
  label,
  description,
  checked,
  disabled = false,
  onCheckedChange,
  trailing,
}: {
  label: string;
  description?: string | undefined;
  checked: boolean;
  disabled?: boolean | undefined;
  onCheckedChange: (checked: boolean) => void;
  trailing?: ReactNode | undefined;
}) {
  return (
    <div className="flex items-center justify-between gap-2 py-0.5">
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-xs font-medium text-foreground">{label}</span>
        {description && (
          <span className="truncate text-[10.5px] text-muted-foreground">{description}</span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {trailing}
        <Switch checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
      </div>
    </div>
  );
}

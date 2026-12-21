import {
  WATER_OPTICAL_PRESET_IDS,
  WATER_OPTICAL_PRESETS,
  type WaterOpticalOverride,
  type WaterOpticalPresetId,
} from '@free-world/shared';
import {
  ColorPopover,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@free-world/ui';
import {
  hexToLinearTuple,
  linearTupleToHex,
  SliderScrubberField,
  SwitchRow,
} from './inspector-utils';

export interface WaterOpticalFieldsProps {
  opticalPreset: WaterOpticalPresetId;
  opticalOverride: WaterOpticalOverride | null;
  onPresetChange: (preset: WaterOpticalPresetId) => void;
  onOverrideChange: (override: WaterOpticalOverride | null) => void;
  beginTx: (label: string) => void;
  endTx: () => void;
}

export function WaterOpticalFields({
  opticalPreset,
  opticalOverride,
  onPresetChange,
  onOverrideChange,
  beginTx,
  endTx,
}: WaterOpticalFieldsProps) {
  const basePreset = WATER_OPTICAL_PRESETS[opticalPreset];
  const activeOverride = opticalOverride;

  const ensureOverride = (): WaterOpticalOverride =>
    activeOverride
      ? {
          extinctionRgbPerM: [...activeOverride.extinctionRgbPerM],
          scatterAlbedoLinear: [...activeOverride.scatterAlbedoLinear],
          foamIntensityScale: activeOverride.foamIntensityScale,
          causticsIntensityScale: activeOverride.causticsIntensityScale,
        }
      : {
          extinctionRgbPerM: [...basePreset.extinctionRgbPerM],
          scatterAlbedoLinear: [...basePreset.scatterAlbedoLinear],
          foamIntensityScale: basePreset.foamIntensityScale,
          causticsIntensityScale: basePreset.causticsIntensityScale,
        };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border/70 bg-neutral-900/45 p-2">
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-muted-foreground">光学水质预设</span>
        <Select<WaterOpticalPresetId>
          value={opticalPreset}
          onValueChange={(val) => {
            if (val) onPresetChange(val);
          }}
        >
          <SelectTrigger aria-label="光学水质预设">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WATER_OPTICAL_PRESET_IDS.map((presetId) => (
              <SelectItem key={presetId} value={presetId}>
                {WATER_OPTICAL_PRESETS[presetId].labelCn}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <SwitchRow
        label="自定义光学覆盖"
        description="开启后可微调消光系数、水体散射色、泡沫与焦散倍率"
        checked={activeOverride !== null}
        onCheckedChange={(enabled) => {
          if (enabled) onOverrideChange(ensureOverride());
          else onOverrideChange(null);
        }}
      />

      {activeOverride && (
        <div className="flex flex-col gap-2 border-t border-border/50 pt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">水体悬浮散射色</span>
            <ColorPopover
              label="水体悬浮散射色"
              className="w-32"
              value={linearTupleToHex(activeOverride.scatterAlbedoLinear)}
              onChange={(hex) => {
                const next = ensureOverride();
                next.scatterAlbedoLinear = hexToLinearTuple(hex);
                onOverrideChange(next);
              }}
              onTransactionStart={() => beginTx('调整水体悬浮散射色')}
              onTransactionEnd={endTx}
            />
          </div>

          <SliderScrubberField
            label="红光消光系数 (σR)"
            value={activeOverride.extinctionRgbPerM[0]}
            min={0.01}
            max={4.0}
            step={0.01}
            unit="/m"
            onChange={(v) => {
              const next = ensureOverride();
              next.extinctionRgbPerM[0] = v;
              onOverrideChange(next);
            }}
            onTransactionStart={() => beginTx('调整红光消光系数')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="绿光消光系数 (σG)"
            value={activeOverride.extinctionRgbPerM[1]}
            min={0.01}
            max={4.0}
            step={0.01}
            unit="/m"
            onChange={(v) => {
              const next = ensureOverride();
              next.extinctionRgbPerM[1] = v;
              onOverrideChange(next);
            }}
            onTransactionStart={() => beginTx('调整绿光消光系数')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="蓝光消光系数 (σB)"
            value={activeOverride.extinctionRgbPerM[2]}
            min={0.01}
            max={4.0}
            step={0.01}
            unit="/m"
            onChange={(v) => {
              const next = ensureOverride();
              next.extinctionRgbPerM[2] = v;
              onOverrideChange(next);
            }}
            onTransactionStart={() => beginTx('调整蓝光消光系数')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="泡沫强度倍率"
            value={activeOverride.foamIntensityScale}
            min={0}
            max={3}
            step={0.05}
            onChange={(v) => {
              const next = ensureOverride();
              next.foamIntensityScale = v;
              onOverrideChange(next);
            }}
            onTransactionStart={() => beginTx('调整泡沫强度倍率')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="水底焦散倍率"
            value={activeOverride.causticsIntensityScale}
            min={0}
            max={3}
            step={0.05}
            onChange={(v) => {
              const next = ensureOverride();
              next.causticsIntensityScale = v;
              onOverrideChange(next);
            }}
            onTransactionStart={() => beginTx('调整水底焦散倍率')}
            onTransactionEnd={endTx}
          />
        </div>
      )}
    </div>
  );
}

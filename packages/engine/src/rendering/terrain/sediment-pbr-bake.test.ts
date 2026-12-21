import { describe, expect, it } from 'vite-plus/test';
import { FloatType, NoColorSpace, RGBAFormat, RGFormat, SRGBColorSpace } from 'three/webgpu';
import {
  SEDIMENT_LAYER_COUNT,
  SEDIMENT_MIP_LEVEL_COUNT,
  SEDIMENT_TEXTURE_SIZE,
  bakeSedimentPbrMips,
  createSedimentPbrArrayTextures,
} from './sediment-pbr-bake';
import { TerrainSystem } from './terrain-system';
import { buildFoliageFieldTextures } from '../foliage/foliage-direct-instancing';

describe('sediment-pbr-bake, TerrainSystem water fields, and RG32Float foliage height', () => {
  it('bakes deterministic 512x512x3 10-mip PBR arrays with distinct sand/pebble/silt layers', () => {
    const mips = bakeSedimentPbrMips();
    expect(mips).toHaveLength(SEDIMENT_MIP_LEVEL_COUNT);
    expect(mips[0]?.width).toBe(SEDIMENT_TEXTURE_SIZE);
    expect(mips[0]?.height).toBe(SEDIMENT_TEXTURE_SIZE);
    expect(mips[0]?.depth).toBe(SEDIMENT_LAYER_COUNT);
    expect(mips[SEDIMENT_MIP_LEVEL_COUNT - 1]?.width).toBe(1);
    expect(mips[SEDIMENT_MIP_LEVEL_COUNT - 1]?.height).toBe(1);

    const smallest = mips[SEDIMENT_MIP_LEVEL_COUNT - 1];
    expect(smallest).toBeDefined();
    if (smallest) {
      const sandR = smallest.albedoSrgb[0] ?? 0;
      const pebbleR = smallest.albedoSrgb[4] ?? 0;
      const siltR = smallest.albedoSrgb[8] ?? 0;
      expect(sandR).toBeGreaterThan(pebbleR);
      expect(pebbleR).toBeGreaterThan(siltR);

      for (let layer = 0; layer < SEDIMENT_LAYER_COUNT; layer++) {
        const nz = smallest.normalRoughnessLinear[layer * 4 + 2] ?? 0;
        const rough = smallest.normalRoughnessLinear[layer * 4 + 3] ?? 0;
        expect(nz).toBeGreaterThan(180);
        expect(rough).toBeGreaterThan(80);
        expect(rough).toBeLessThan(250);
      }
    }

    const bundle = createSedimentPbrArrayTextures();
    expect(bundle.albedoArray.colorSpace).toBe(SRGBColorSpace);
    expect(bundle.normalRoughnessArray.colorSpace).toBe(NoColorSpace);
    expect(bundle.albedoArray.generateMipmaps).toBe(true);
    expect(bundle.normalRoughnessArray.generateMipmaps).toBe(true);
    bundle.dispose();
  });

  it('uploads waterField513/waterPreset513/sediment513 on TerrainSystem and toggles wading heatmap', () => {
    const system = new TerrainSystem({ poolSize: 16 });
    const size = 9;
    const count = size * size;
    const heights513 = new Float32Array(count).fill(2.0);
    const waterField513 = new Float32Array(count * 4);
    const waterPreset513 = new Uint8Array(count * 4);
    const sediment513 = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      waterField513[i * 4] = 0.5;
      waterField513[i * 4 + 1] = -0.25;
      waterField513[i * 4 + 2] = 3.0;
      waterField513[i * 4 + 3] = -4.0;
      waterPreset513[i * 4 + 1] = 255;
      sediment513[i * 4 + 1] = 255;
      sediment513[i * 4 + 3] = 200;
    }

    system.applyWorkerResponse({
      heights513,
      waterField513,
      waterPreset513,
      sediment513,
      domain: {
        originX: -16,
        originZ: -16,
        extentX: 32,
        extentZ: 32,
        samplesX: size,
        samplesZ: size,
      },
    });

    expect(system.getWaterField513()?.length).toBe(count * 4);
    expect(system.getWaterPreset513()?.length).toBe(count * 4);
    expect(system.getSediment513()?.length).toBe(count * 4);
    expect(system.getWaterFieldTexture()?.format).toBe(RGBAFormat);
    expect(system.getWaterFieldTexture()?.type).toBe(FloatType);
    expect(system.getWaterPresetTexture()).not.toBeNull();
    expect(system.getSedimentTexture()).not.toBeNull();
    expect(system.getHeightTexture()).not.toBeNull();

    expect(system.isWadingHeatmapEnabled()).toBe(false);
    system.setWadingHeatmapEnabled(true);
    expect(system.isWadingHeatmapEnabled()).toBe(true);
    system.setWadingHeatmapEnabled(false);
    expect(system.isWadingHeatmapEnabled()).toBe(false);
    system.dispose();
  });

  it('packs RG32Float [terrainY, dilatedWaterSurfaceY] into foliage height texture', () => {
    const size = 5;
    const count = size * size;
    const heights513 = new Float32Array(count).fill(4.5);
    const waterField513 = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) waterField513[i * 4 + 2] = 1.25;
    const { textures } = buildFoliageFieldTextures({
      domain: {
        originX: -10,
        originZ: -10,
        extentX: 20,
        extentZ: 20,
        samplesX: size,
        samplesZ: size,
        minHeight: 4.5,
        maxHeight: 4.5,
      },
      heights513,
      normals513: new Float32Array(count * 3),
      semantic513: new Uint8Array(count * 4),
      vegMacro513: new Uint8Array(count * 4),
      moisture513: new Uint8Array(count),
      exposure513: new Uint8Array(count),
      gameplayMask513: new Uint8Array(count),
      waterField513,
    });
    const hTex = textures[0];
    expect(hTex.format).toBe(RGFormat);
    expect(hTex.type).toBe(FloatType);
    const raw = hTex.image.data as Float32Array;
    expect(raw.length).toBe(count * 2);
    expect(raw[0]).toBeCloseTo(4.5, 5);
    expect(raw[1]).toBeCloseTo(1.25, 5);
    for (const tex of textures) tex.dispose();
  });
});

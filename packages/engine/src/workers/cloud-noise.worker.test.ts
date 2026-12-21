import { DEFAULT_CLOUD_PROCEDURAL_NOISE } from '@free-world/shared';
import { describe, expect, it } from 'vite-plus/test';
import {
  CLOUD_BLUE_NOISE_MAP_SIZE,
  CLOUD_CURL_MAP_SIZE,
  CLOUD_DETAIL_VOLUME_SIZE,
  CLOUD_SHAPE_VOLUME_SIZE,
  CLOUD_WEATHER_MAP_SIZE,
  generateProceduralCloudNoiseTextures,
} from './cloud-noise-generator';
import { runCloudNoiseWorker } from './cloud-noise.worker';

describe('procedural C2 Perlin-Worley cloud noise generation', () => {
  it('produces deterministic, full-dynamic-range, seamlessly wrapping 3D/2D textures and flat blue-noise rank histogram', async () => {
    const first = await runCloudNoiseWorker(DEFAULT_CLOUD_PROCEDURAL_NOISE, { forceSync: true });
    const second = generateProceduralCloudNoiseTextures(DEFAULT_CLOUD_PROCEDURAL_NOISE);

    expect(first.shape128.byteLength).toBe(CLOUD_SHAPE_VOLUME_SIZE ** 3 * 4);
    expect(first.detail64.byteLength).toBe(CLOUD_DETAIL_VOLUME_SIZE ** 3 * 4);
    expect(first.weather512.byteLength).toBe(CLOUD_WEATHER_MAP_SIZE ** 2 * 4);
    expect(first.curl128.byteLength).toBe(CLOUD_CURL_MAP_SIZE ** 2 * 4);
    expect(first.blue128.byteLength).toBe(CLOUD_BLUE_NOISE_MAP_SIZE ** 2 * 4);

    expect(Buffer.from(first.shape128).equals(Buffer.from(second.shape128))).toBe(true);
    expect(Buffer.from(first.detail64).equals(Buffer.from(second.detail64))).toBe(true);
    expect(Buffer.from(first.weather512).equals(Buffer.from(second.weather512))).toBe(true);
    expect(Buffer.from(first.curl128).equals(Buffer.from(second.curl128))).toBe(true);
    expect(Buffer.from(first.blue128).equals(Buffer.from(second.blue128))).toBe(true);

    let shapeMin = 255;
    let shapeMax = 0;
    let shapeSum = 0;
    const shapeVoxelCount = CLOUD_SHAPE_VOLUME_SIZE ** 3;
    for (let i = 0; i < first.shape128.length; i += 4) {
      const r = first.shape128[i] ?? 0;
      if (r < shapeMin) shapeMin = r;
      if (r > shapeMax) shapeMax = r;
      shapeSum += r;
    }
    const shapeMean = shapeSum / shapeVoxelCount / 255;
    expect(shapeMin).toBeLessThanOrEqual(12);
    expect(shapeMax).toBeGreaterThanOrEqual(242);
    expect(shapeMean).toBeGreaterThan(0.35);
    expect(shapeMean).toBeLessThan(0.72);

    const s = CLOUD_SHAPE_VOLUME_SIZE;
    let maxWrapJump = 0;
    for (let z = 0; z < s; z += 7) {
      for (let y = 0; y < s; y += 7) {
        const lastX = ((z * s + y) * s + (s - 1)) * 4;
        const firstX = ((z * s + y) * s + 0) * 4;
        const jump = Math.abs((first.shape128[lastX] ?? 0) - (first.shape128[firstX] ?? 0));
        if (jump > maxWrapJump) maxWrapJump = jump;
      }
    }
    expect(maxWrapJump).toBeLessThan(36);

    const histogram = new Uint32Array(256);
    for (let i = 0; i < first.blue128.length; i += 4) {
      const rank = first.blue128[i] ?? 0;
      histogram[rank] = (histogram[rank] ?? 0) + 1;
    }
    const expectedCountPerBucket = CLOUD_BLUE_NOISE_MAP_SIZE ** 2 / 256;
    for (let bucket = 0; bucket < 256; bucket++) {
      expect(histogram[bucket]).toBe(expectedCountPerBucket);
    }
  });

  it('responds distinctly to seed and billow/erosion parameter changes', () => {
    const base = generateProceduralCloudNoiseTextures(DEFAULT_CLOUD_PROCEDURAL_NOISE);
    const altered = generateProceduralCloudNoiseTextures({
      ...DEFAULT_CLOUD_PROCEDURAL_NOISE,
      seed: 9928173,
      shapePerlinWeight: 0.25,
      billowContrast: 1.85,
    });

    expect(base.configSignature).not.toBe(altered.configSignature);
    expect(Buffer.from(base.shape128).equals(Buffer.from(altered.shape128))).toBe(false);
    expect(Buffer.from(base.weather512).equals(Buffer.from(altered.weather512))).toBe(false);
  });
});

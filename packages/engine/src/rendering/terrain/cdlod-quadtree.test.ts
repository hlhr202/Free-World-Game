import { describe, expect, it } from 'vite-plus/test';
import {
  LinearMipmapLinearFilter,
  PerspectiveCamera,
  RepeatWrapping,
  type Vector4,
} from 'three/webgpu';
import { resolveQualityPolicy } from '../quality';
import {
  buildAllStitchedPatchGeometries,
  buildCdlodHierarchy,
  buildStitchedPatchIndices,
  CDLOD_DOMAIN_EXTENT_XZ,
  CDLOD_DOMAIN_ORIGIN_XZ,
  CDLOD_FRUSTUM_GUARD_BAND_M_V1,
  CDLOD_PATCH_STRIDE,
  CDLOD_SAMPLES_PER_AXIS,
  CdlodEdgeMaskV1,
  CdlodQuadtreeSelector,
  computeMorphRange,
  evaluateMorphFactor,
} from './cdlod-quadtree';
import { bakeMeadowCanopyMips, createMeadowCanopyTexture } from './meadow-canopy-bake';
import { TerrainSystem } from './terrain-system';

function requireAt<T>(items: ArrayLike<T>, index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`Expected element at index ${index} to exist.`);
  }
  return value;
}

function buildSteepTestHeightfield(): Float32Array {
  const n = CDLOD_SAMPLES_PER_AXIS;
  const heights = new Float32Array(n * n);
  const cellM = CDLOD_DOMAIN_EXTENT_XZ[0] / (n - 1);
  for (let z = 0; z < n; z++) {
    const wz = CDLOD_DOMAIN_ORIGIN_XZ[1] + z * cellM;
    for (let x = 0; x < n; x++) {
      const wx = CDLOD_DOMAIN_ORIGIN_XZ[0] + x * cellM;
      const ridge = Math.exp(-((wx - 40) ** 2 + (wz + 30) ** 2) / (90 * 90)) * 180;
      const hills = Math.sin(wx * 0.025) * Math.cos(wz * 0.022) * 35;
      heights[z * n + x] = ridge + hills;
    }
  }
  return heights;
}

describe('CDLOD stitched patch geometries', () => {
  it('builds all 16 CdlodEdgeMask buffers with zero degenerate triangles and valid indices', () => {
    const geometries = buildAllStitchedPatchGeometries();
    expect(geometries).toHaveLength(16);

    const maxVertexIndex = CDLOD_PATCH_STRIDE * CDLOD_PATCH_STRIDE;
    const last = CDLOD_PATCH_STRIDE - 1;

    for (let mask = 0; mask < 16; mask++) {
      const indices = buildStitchedPatchIndices(mask);
      expect(indices.length % 3).toBe(0);

      let edgeBits = 0;
      for (let b = 0; b < 4; b++) {
        if ((mask & (1 << b)) !== 0) edgeBits++;
      }
      const triCount = indices.length / 3;
      expect(triCount).toBeGreaterThanOrEqual(2048 - 16 * edgeBits - 1);
      expect(triCount).toBeLessThanOrEqual(2048 - 16 * edgeBits);

      const used = new Set<number>();
      for (let t = 0; t < indices.length; t += 3) {
        const a = requireAt(indices, t);
        const b = requireAt(indices, t + 1);
        const c = requireAt(indices, t + 2);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThan(maxVertexIndex);
        expect(b).toBeGreaterThanOrEqual(0);
        expect(b).toBeLessThan(maxVertexIndex);
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThan(maxVertexIndex);
        expect(a).not.toBe(b);
        expect(b).not.toBe(c);
        expect(a).not.toBe(c);

        const ax = a % CDLOD_PATCH_STRIDE;
        const az = (a / CDLOD_PATCH_STRIDE) | 0;
        const bx = b % CDLOD_PATCH_STRIDE;
        const bz = (b / CDLOD_PATCH_STRIDE) | 0;
        const cx = c % CDLOD_PATCH_STRIDE;
        const cz = (c / CDLOD_PATCH_STRIDE) | 0;
        const ccwSignedAreaFromPositiveY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        expect(ccwSignedAreaFromPositiveY).toBeGreaterThan(0);

        used.add(a);
        used.add(b);
        used.add(c);
      }

      for (let oddEdgeCoord = 1; oddEdgeCoord < last; oddEdgeCoord += 2) {
        if ((mask & CdlodEdgeMaskV1.TOP) !== 0) expect(used.has(oddEdgeCoord)).toBe(false);
        if ((mask & CdlodEdgeMaskV1.RIGHT) !== 0) {
          expect(used.has(oddEdgeCoord * CDLOD_PATCH_STRIDE + last)).toBe(false);
        }
        if ((mask & CdlodEdgeMaskV1.BOTTOM) !== 0) {
          expect(used.has(last * CDLOD_PATCH_STRIDE + oddEdgeCoord)).toBe(false);
        }
        if ((mask & CdlodEdgeMaskV1.LEFT) !== 0) {
          expect(used.has(oddEdgeCoord * CDLOD_PATCH_STRIDE)).toBe(false);
        }
      }

      requireAt(geometries, mask).dispose();
    }
  });
});

describe('CDLOD quadtree selector & geomorphing', () => {
  it('enforces neighbor depth delta <= 1 and zero coverage holes across 1600x1600 m', () => {
    const heights = buildSteepTestHeightfield();
    const hierarchy = buildCdlodHierarchy(heights);
    const selector = new CdlodQuadtreeSelector(hierarchy);

    const camera = new PerspectiveCamera(55, 16 / 9, 0.1, 2500);
    camera.position.set(0, 45, -180);
    camera.lookAt(40, 20, 40);
    camera.updateMatrixWorld();

    expect(CDLOD_FRUSTUM_GUARD_BAND_M_V1).toBe(16);

    for (const tier of ['low', 'balanced', 'high'] as const) {
      selector.resetHysteresis();
      const result = selector.select(camera, resolveQualityPolicy(tier), {
        viewportHeightPx: 1080,
      });

      expect(result.diagnostics.coverageHoles).toBe(0);
      expect(result.diagnostics.maxNeighborDelta).toBeLessThanOrEqual(1);
      expect(result.diagnostics.patchCount).toBeGreaterThan(0);

      let nonOverlappingDomainAreaSqM = 0;
      for (const patch of result.patches) {
        nonOverlappingDomainAreaSqM += patch.sizeM * patch.sizeM;
        expect(patch.edgeMask).toBeGreaterThanOrEqual(0);
        expect(patch.edgeMask).toBeLessThan(16);
      }
      expect(nonOverlappingDomainAreaSqM).toBeCloseTo(1600 * 1600, 3);
    }

    selector.resetHysteresis();
    const lowCount = selector.select(camera, resolveQualityPolicy('low'), {
      includeCoarseShadowCasters: false,
      viewportHeightPx: 1080,
    }).diagnostics.patchCount;

    selector.resetHysteresis();
    const highCount = selector.select(camera, resolveQualityPolicy('high'), {
      includeCoarseShadowCasters: false,
      viewportHeightPx: 1080,
    }).diagnostics.patchCount;

    expect(highCount).toBeGreaterThanOrEqual(lowCount);
  });

  it('keeps 360-degree shadow-caster mountain LOD selection 100% invariant to camera rotation', () => {
    const heights = buildSteepTestHeightfield();
    const hierarchy = buildCdlodHierarchy(heights);
    const selector = new CdlodQuadtreeSelector(hierarchy);
    const camera = new PerspectiveCamera(55, 16 / 9, 0.2, 6000);
    camera.position.set(12, 32, -95);

    const targets: ReadonlyArray<[number, number, number]> = [
      [12, 24, 150],
      [220, 24, -95],
      [12, 18, -340],
      [-210, 40, -25],
    ];

    for (const tier of ['low', 'balanced', 'high'] as const) {
      const policy = resolveQualityPolicy(tier);
      let baseline: string | null = null;
      for (const target of targets) {
        selector.resetHysteresis();
        camera.lookAt(target[0], target[1], target[2]);
        camera.updateMatrixWorld();
        const selection = selector.select(camera, policy, { viewportHeightPx: 1080 });
        expect(selection.diagnostics.coverageHoles).toBe(0);
        expect(selection.diagnostics.maxNeighborDelta).toBeLessThanOrEqual(1);
        const sig = selection.patches
          .map((p) => `${p.nodeId}:${p.lodLevel}:${p.edgeMask}`)
          .join('|');
        if (baseline === null) baseline = sig;
        else expect(sig).toBe(baseline);
      }
    }
  });

  it('culls off-screen patches that cannot cast sun shadows into the view', () => {
    const selector = new CdlodQuadtreeSelector(buildCdlodHierarchy(buildSteepTestHeightfield()));
    const camera = new PerspectiveCamera(55, 16 / 9, 0.2, 6000);
    camera.position.set(12, 32, -95);
    camera.lookAt(12, 24, 150);
    camera.updateMatrixWorld();
    const policy = resolveQualityPolicy('balanced');
    const run = (sunDir?: [number, number, number], sweepM = 384) => {
      selector.resetHysteresis();
      return selector.select(camera, policy, {
        viewportHeightPx: 1080,
        shadowCasterBounds: sunDir ? { sunDir, rangeM: 384, sweepM } : null,
      }).diagnostics;
    };
    const all = run();
    const diagUnit = Math.SQRT1_2;
    const sunAheadCastingBehindCamera = run([0, diagUnit, diagUnit]);
    const sunBehindShadingView = run([0, diagUnit, -diagUnit]);
    const sunDown = run([0, diagUnit, diagUnit], 0);
    expect(sunAheadCastingBehindCamera.patchCount).toBeLessThan(all.patchCount);
    expect(sunBehindShadingView.patchCount).toBeGreaterThan(sunAheadCastingBehindCamera.patchCount);
    expect(sunBehindShadingView.patchCount).toBeLessThanOrEqual(all.patchCount);
    expect(sunDown.patchCount).toBeLessThanOrEqual(sunAheadCastingBehindCamera.patchCount);
    for (const d of [sunAheadCastingBehindCamera, sunBehindShadingView, sunDown]) {
      expect(d.coverageHoles).toBe(0);
      expect(d.maxNeighborDelta).toBeLessThanOrEqual(1);
    }
  });

  it('produces monotonic geomorphing factor and non-overlapping LOD morph intervals', () => {
    for (let lod = 0; lod < 3; lod++) {
      const [start, end] = computeMorphRange(lod);
      const [nextStart, nextEnd] = computeMorphRange(lod + 1);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      expect(nextStart).toBeGreaterThanOrEqual(end);
      expect(nextEnd).toBeGreaterThan(nextStart);

      let prev = -1;
      for (let d = 0; d <= end + 100; d += 10) {
        const f = evaluateMorphFactor(d, start, end);
        expect(f).toBeGreaterThanOrEqual(0);
        expect(f).toBeLessThanOrEqual(1);
        expect(f).toBeGreaterThanOrEqual(prev);
        prev = f;
      }
      expect(evaluateMorphFactor(start, start, end)).toBe(0);
      expect(evaluateMorphFactor(end, start, end)).toBe(1);
    }
  });
});

describe('Meadow canopy bake & TerrainSystem', () => {
  it('bakes 64x64 7-mip meadowCanopy DataTexture cleanly', () => {
    const mips = bakeMeadowCanopyMips();
    expect(mips).toHaveLength(7);
    const baseMip = requireAt(mips, 0);
    const coarsestMip = requireAt(mips, 6);
    expect(baseMip.width).toBe(64);
    expect(baseMip.data.length).toBe(64 * 64 * 4);
    expect(coarsestMip.width).toBe(1);

    const tex = createMeadowCanopyTexture();
    expect(tex.wrapS).toBe(RepeatWrapping);
    expect(tex.wrapT).toBe(RepeatWrapping);
    expect(tex.minFilter).toBe(LinearMipmapLinearFilter);
    expect(tex.mipmaps).toHaveLength(7);

    let maxCover = 0;
    for (let i = 0; i < baseMip.data.length; i += 4) {
      const cover = requireAt(baseMip.data, i);
      if (cover > maxCover) maxCover = cover;
    }
    expect(maxCover).toBeGreaterThan(0);
    tex.dispose();
  });

  it('updates heightfield, samples heights accurately, and populates pooled patch meshes', () => {
    const heights = buildSteepTestHeightfield();
    const sys = new TerrainSystem();
    sys.applyWorkerResponse({
      heights513: heights,
      originXzM: [-800, -800],
      extentM: [1600, 1600],
      resolution: [513, 513],
    });

    const centerGridIndex = 256 * 513 + 256;
    const expectedCenter = requireAt(heights, centerGridIndex);
    expect(sys.sampleHeightAt(0, 0)).toBeCloseTo(expectedCenter, 4);

    const camera = new PerspectiveCamera(55, 16 / 9, 0.1, 2500);
    camera.position.set(0, 35, -140);
    camera.lookAt(0, 10, 0);
    camera.updateMatrixWorld();

    const selection = sys.update(camera, resolveQualityPolicy('balanced'), 1080);
    expect(selection.diagnostics.coverageHoles).toBe(0);
    expect(selection.diagnostics.maxNeighborDelta).toBeLessThanOrEqual(1);
    expect(sys.getActivePatchCount()).toBe(selection.patches.length);

    const firstMesh = requireAt(sys.group.children, 0);
    expect(firstMesh.visible).toBe(true);
    expect(firstMesh.matrixAutoUpdate).toBe(false);
    expect(firstMesh.position.lengthSq()).toBe(0);
    expect(firstMesh.scale.x).toBe(1);
    const params = firstMesh.userData['cdlodParams'] as Vector4;
    const rect = firstMesh.userData['cdlodRect'] as Vector4;
    expect(params.y).toBeGreaterThan(params.x);
    expect(rect.z).toBeGreaterThan(0);

    sys.dispose();
  });
});

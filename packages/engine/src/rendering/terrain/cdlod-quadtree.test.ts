import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  BufferGeometry,
  CompressedTexture,
  FloatType,
  LinearMipmapLinearFilter,
  Mesh,
  NoColorSpace,
  PerspectiveCamera,
  RepeatWrapping,
  RGBAFormat,
  RGFormat,
  SRGBColorSpace,
  WebGPUCoordinateSystem,
  type InstancedBufferGeometry,
  type Vector4,
} from 'three/webgpu';
import { DEFAULT_TERRAIN_MATERIAL_CATALOG } from '@free-world/shared';
import { inspectKtx2MipTailPrefix } from '../../core/ktx2-progressive-stream';
import { resolveQualityPolicy } from '../quality';
import { buildFoliageFieldTextures } from '../foliage/foliage-direct-instancing';
import {
  buildAllStitchedPatchGeometries,
  buildCdlodHierarchy,
  buildStitchedPatchIndices,
  CDLOD_BASE_DEPTH,
  CDLOD_DOMAIN_EXTENT_XZ,
  CDLOD_DOMAIN_ORIGIN_XZ,
  CDLOD_FRUSTUM_GUARD_BAND_M_V1,
  CDLOD_MAX_DEPTH,
  CDLOD_NEAR_SUBDIV_RADIUS_M,
  CDLOD_PATCH_QUADS_PER_AXIS,
  CDLOD_PATCH_STRIDE,
  CDLOD_SAMPLES_PER_AXIS,
  CdlodEdgeMaskV1,
  CdlodMorphLockMask,
  CdlodQuadtreeSelector,
  computeMorphRange,
  evaluateMorphFactor,
  extractCdlodCameraInput,
} from './cdlod-quadtree';
import { bakeMeadowCanopyMips, createMeadowCanopyTexture } from './meadow-canopy-bake';
import {
  evaluateCatmullRomDerivativesCpu,
  evaluateCatmullRomWeightsCpu,
  sampleBicubicHeightAndNormalCpu,
} from './terrain-hex-sampling';
import {
  SEDIMENT_PREVIEW_MAX_DIMENSION_PX,
  TerrainSystem,
  type TerrainTextureAssetSource,
} from './terrain-system';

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
    for (let lod = -2; lod < 3; lod++) {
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

  it('builds exact 3x3 integer-aligned roots on 769x769 2560m domain and bounds depth-5 near subdivision to <= 24 extra patches', () => {
    const samples = 769;
    const extent = 2560;
    const origin = -1280;
    const heights = new Float32Array(samples * samples);
    const cellM = extent / (samples - 1);
    for (let z = 0; z < samples; z++) {
      const wz = origin + z * cellM;
      for (let x = 0; x < samples; x++) {
        const wx = origin + x * cellM;
        const ridge = Math.exp(-((wx - 80) ** 2 + (wz + 60) ** 2) / (160 * 160)) * 180;
        const cutSlope = Math.tanh((wx - 10) / 14) * 18;
        heights[z * samples + x] =
          ridge + cutSlope + Math.sin(wx * 0.018) * Math.cos(wz * 0.015) * 24;
      }
    }
    const hierarchy = buildCdlodHierarchy(heights, [origin, origin], [extent, extent], samples);
    expect(hierarchy.roots).toHaveLength(9);
    expect(hierarchy.maxDepth).toBe(CDLOD_MAX_DEPTH);
    for (const node of hierarchy.nodes) {
      const expectedSpan = 256 >> node.depth;
      expect(node.quadRect[2]).toBe(expectedSpan);
      expect(node.quadRect[3]).toBe(expectedSpan);
      expect(node.lodLevel).toBe(CDLOD_BASE_DEPTH - node.depth);
    }

    const selector = new CdlodQuadtreeSelector(hierarchy);
    const camera = new PerspectiveCamera(55, 16 / 9, 0.1, 4000);
    const policy = resolveQualityPolicy('balanced');
    const shadowCasterBounds = {
      sunDir: [0.45, 0.8, 0.38] as const,
      rangeM: 384,
      sweepM: 384,
    };

    const sampleGridY = (wx: number, wz: number): number => {
      const gx = Math.min(samples - 1, Math.max(0, Math.round((wx - origin) / cellM)));
      const gz = Math.min(samples - 1, Math.max(0, Math.round((wz - origin) / cellM)));
      return requireAt(heights, gz * samples + gx);
    };
    const cameraPositionsXZ: ReadonlyArray<readonly [number, number]> = [
      [10, 10],
      [0, 0],
      [53, 53],
      [106, 53],
    ];
    for (const [cx, cz] of cameraPositionsXZ) {
      const cy = sampleGridY(cx, cz) + 6;
      selector.resetHysteresis();
      camera.position.set(cx, cy, cz);
      camera.lookAt(cx + 80, sampleGridY(cx + 80, cz + 60) + 2, cz + 60);
      camera.updateMatrixWorld();
      const result = selector.select(camera, policy, {
        viewportHeightPx: 1080,
        shadowCasterBounds,
      });
      expect(result.diagnostics.coverageHoles).toBe(0);
      expect(result.diagnostics.maxNeighborDelta).toBeLessThanOrEqual(1);

      const depth5Patches = result.patches.filter((p) => p.depth === 5);
      expect(depth5Patches.length).toBeGreaterThan(0);
      const minSpacingM = Math.min(
        ...depth5Patches.map((p) => p.sizeM / CDLOD_PATCH_QUADS_PER_AXIS),
      );
      expect(minSpacingM).toBeCloseTo(extent / 768 / 4, 4);

      let depth3EquivalentCount = 0;
      const depth3Parents = new Set<string>();
      for (const patch of result.patches) {
        if (patch.depth <= CDLOD_BASE_DEPTH) {
          depth3EquivalentCount++;
        } else {
          const node = requireAt(hierarchy.nodes, patch.nodeId);
          const parentTileX = Math.floor(node.quadRect[0] / 32);
          const parentTileZ = Math.floor(node.quadRect[1] / 32);
          const parentSizeM = 32 * cellM;
          const parentOriginX = origin + parentTileX * parentSizeM;
          const parentOriginZ = origin + parentTileZ * parentSizeM;
          const pdx = Math.max(0, parentOriginX - cx, cx - (parentOriginX + parentSizeM));
          const pdz = Math.max(0, parentOriginZ - cz, cz - (parentOriginZ + parentSizeM));
          expect(Math.hypot(pdx, pdz)).toBeLessThan(CDLOD_NEAR_SUBDIV_RADIUS_M);
          depth3Parents.add(`${parentTileX}:${parentTileZ}`);
        }
      }
      const addedPatches = result.patches.length - (depth3EquivalentCount + depth3Parents.size);
      expect(addedPatches).toBeGreaterThan(0);
      expect(addedPatches).toBeLessThanOrEqual(24);
    }
  });
});

describe('Bicubic Catmull-Rom terrain height and continuous normal reconstruction', () => {
  it('interpolates grid samples exactly, reproduces planar slopes, and keeps C1 continuity across cell edges', () => {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const w = evaluateCatmullRomWeightsCpu(t);
      const dw = evaluateCatmullRomDerivativesCpu(t);
      expect(w[0] + w[1] + w[2] + w[3]).toBeCloseTo(1, 6);
      expect(dw[0] + dw[1] + dw[2] + dw[3]).toBeCloseTo(0, 6);
    }

    const samples = 17;
    const origin = -40;
    const extent = 80;
    const cellM = extent / (samples - 1);
    const planarHeights = new Float32Array(samples * samples);
    const slopeX = 0.6;
    const slopeZ = -0.35;
    for (let z = 0; z < samples; z++) {
      const wz = origin + z * cellM;
      for (let x = 0; x < samples; x++) {
        const wx = origin + x * cellM;
        planarHeights[z * samples + x] = 12 + slopeX * wx + slopeZ * wz;
      }
    }
    const samplePlanar = sampleBicubicHeightAndNormalCpu(
      planarHeights,
      samples,
      origin,
      origin,
      extent,
      extent,
      6.25,
      -3.75,
    );
    expect(samplePlanar.heightM).toBeCloseTo(12 + slopeX * 6.25 + slopeZ * -3.75, 4);
    const invLen = 1 / Math.hypot(slopeX, 1, slopeZ);
    expect(samplePlanar.normal[0]).toBeCloseTo(-slopeX * invLen, 4);
    expect(samplePlanar.normal[1]).toBeCloseTo(invLen, 4);
    expect(samplePlanar.normal[2]).toBeCloseTo(-slopeZ * invLen, 4);

    const curvedHeights = new Float32Array(samples * samples);
    for (let z = 0; z < samples; z++) {
      const wz = origin + z * cellM;
      for (let x = 0; x < samples; x++) {
        const wx = origin + x * cellM;
        curvedHeights[z * samples + x] = Math.tanh(wx / 8) * 14 + Math.sin(wz * 0.12) * 5;
      }
    }
    for (let gx = 2; gx <= 12; gx++) {
      const wx = origin + gx * cellM;
      const wz = origin + 7 * cellM;
      const onGrid = sampleBicubicHeightAndNormalCpu(
        curvedHeights,
        samples,
        origin,
        origin,
        extent,
        extent,
        wx,
        wz,
      );
      expect(onGrid.heightM).toBeCloseTo(requireAt(curvedHeights, 7 * samples + gx), 5);
    }

    const eps = 1e-4;
    const seamX = origin + 6 * cellM;
    const seamZ = origin + 8.35 * cellM;
    const leftSide = sampleBicubicHeightAndNormalCpu(
      curvedHeights,
      samples,
      origin,
      origin,
      extent,
      extent,
      seamX - eps,
      seamZ,
    );
    const rightSide = sampleBicubicHeightAndNormalCpu(
      curvedHeights,
      samples,
      origin,
      origin,
      extent,
      extent,
      seamX + eps,
      seamZ,
    );
    expect(Math.abs(leftSide.heightM - rightSide.heightM)).toBeLessThan(1e-3);
    expect(Math.abs(leftSide.normal[0] - rightSide.normal[0])).toBeLessThan(1e-3);
    expect(Math.abs(leftSide.normal[1] - rightSide.normal[1])).toBeLessThan(1e-3);
    expect(Math.abs(leftSide.normal[2] - rightSide.normal[2])).toBeLessThan(1e-3);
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

  it('updates bounding sphere for 2560m domain, streams main and sediment KTX2 arrays in parallel, and verifies <= 350 KB sediment preview prefix', async () => {
    const repoRoot = resolve(process.cwd());
    for (const relPath of [
      DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default.textures.sedimentAlbedoArrayPath,
      DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default.textures.sedimentNormalRoughnessArrayPath,
    ]) {
      const ktxBytes = new Uint8Array(readFileSync(resolve(repoRoot, 'assets', relPath)));
      const inspection = inspectKtx2MipTailPrefix(ktxBytes, SEDIMENT_PREVIEW_MAX_DIMENSION_PX);
      expect(inspection.status).toBe('ready');
      if (inspection.status === 'ready') {
        expect(inspection.layout.fullWidthPx).toBe(1024);
        expect(inspection.layout.fullHeightPx).toBe(1024);
        expect(inspection.layout.layerCount).toBe(3);
        expect(inspection.layout.totalLevelCount).toBe(11);
        expect(inspection.layout.previewWidthPx).toBe(SEDIMENT_PREVIEW_MAX_DIMENSION_PX);
        expect(inspection.layout.requiredPrefixByteLength).toBeLessThanOrEqual(350 * 1024);
      }
    }

    const sys = new TerrainSystem({ poolSize: 32 });
    expect(sys.materialHandle.uniforms.physicalSedimentScalePerM.value).toBeCloseTo(
      DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default.physicalSedimentScalePerM,
      5,
    );

    const size = 9;
    const heights = new Float32Array(size * size).fill(2);
    sys.applyWorkerResponse({
      heights513: heights,
      domain: {
        originX: -1280,
        originZ: -1280,
        extentX: 2560,
        extentZ: 2560,
        samplesX: size,
        samplesZ: size,
      },
    });
    const firstChild = requireAt(sys.group.children, 0);
    expect(firstChild).toBeInstanceOf(Mesh);
    if (firstChild instanceof Mesh && firstChild.geometry instanceof BufferGeometry) {
      expect(firstChild.geometry.boundingSphere?.radius).toBeCloseTo(Math.hypot(2560, 2560), 2);
    }

    const requestedUrls: string[] = [];
    const requestedPreviewDims: number[] = [];
    const requestedColorSpaces: string[] = [];
    const releaseTexture = vi.fn();
    const fakeAssets: TerrainTextureAssetSource = {
      loadProgressiveKtx2: (url, opts) => {
        requestedUrls.push(url);
        requestedPreviewDims.push(opts?.previewMaxDimensionPx ?? 0);
        requestedColorSpaces.push(opts?.colorSpace ?? '');
        const previewTex = new CompressedTexture([], 256, 256);
        const fullTex = new CompressedTexture([], 1024, 1024);
        return {
          initialTexturePromise: Promise.resolve(previewTex),
          highResolutionUpgradePromise: Promise.resolve(fullTex),
        };
      },
      releaseTexture,
    };

    await sys.loadTextures(fakeAssets);
    await sys.waitForHighResolutionTextures();

    expect(requestedUrls).toEqual([
      `/assets/${DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default.textures.albedoArrayPath}`,
      `/assets/${DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default.textures.normalRoughnessArrayPath}`,
      `/assets/${DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default.textures.sedimentAlbedoArrayPath}`,
      `/assets/${DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default.textures.sedimentNormalRoughnessArrayPath}`,
    ]);
    expect(requestedPreviewDims[2]).toBe(SEDIMENT_PREVIEW_MAX_DIMENSION_PX);
    expect(requestedPreviewDims[3]).toBe(SEDIMENT_PREVIEW_MAX_DIMENSION_PX);
    expect(requestedColorSpaces).toEqual([
      SRGBColorSpace,
      NoColorSpace,
      SRGBColorSpace,
      NoColorSpace,
    ]);

    sys.dispose();
    expect(releaseTexture).toHaveBeenCalledTimes(4);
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

  it('renders full 2560x2560 m rugged terrain from high-altitude nadir view without patch pool truncation', () => {
    const samplesPerAxis = 769;
    const originX = -1280;
    const originZ = -1280;
    const extentM = 2560;
    const cellM = extentM / (samplesPerAxis - 1);
    const heights = new Float32Array(samplesPerAxis * samplesPerAxis);
    for (let z = 0; z < samplesPerAxis; z++) {
      const wz = originZ + z * cellM;
      for (let x = 0; x < samplesPerAxis; x++) {
        const wx = originX + x * cellM;
        heights[z * samplesPerAxis + x] =
          Math.sin(wx * 0.018) * Math.cos(wz * 0.017) * 95 + Math.sin((wx + wz) * 0.042) * 28;
      }
    }

    const system = new TerrainSystem({ poolSize: 64 });
    system.applyWorkerResponse({
      heights513: heights,
      domain: {
        originX,
        originZ,
        extentX: extentM,
        extentZ: extentM,
        samplesX: samplesPerAxis,
        samplesZ: samplesPerAxis,
      },
    });

    const camera = new PerspectiveCamera(55, 16 / 9, 0.25, 32_000);
    camera.coordinateSystem = WebGPUCoordinateSystem;
    camera.updateProjectionMatrix();
    camera.position.set(0, 1400, 0.01);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const selection = system.update(camera, resolveQualityPolicy('high'), 1080);
    expect(selection.diagnostics.coverageHoles).toBe(0);
    expect(selection.patches.length).toBeGreaterThan(320);

    const mesh = system.group.children.find(
      (child): child is Mesh => child instanceof Mesh && child.name === 'cdlod_instanced_terrain',
    );
    expect(mesh).toBeDefined();
    const instancedGeo = mesh?.geometry as InstancedBufferGeometry;
    expect(instancedGeo.instanceCount).toBe(selection.patches.length);
    const rectAttr = instancedGeo.getAttribute('aCdlodRect');
    expect(rectAttr.count).toBeGreaterThanOrEqual(selection.patches.length);

    let coveredAreaSqM = 0;
    for (const patch of selection.patches) {
      coveredAreaSqM += patch.sizeM * patch.sizeM;
    }
    expect(coveredAreaSqM).toBeCloseTo(extentM * extentM, 1);
    system.dispose();
  });

  it('extracts orthographic half-height and selects crack-free CDLOD patches for WebGPU orthographic top-down view', () => {
    const heights = buildSteepTestHeightfield();
    const selector = new CdlodQuadtreeSelector(buildCdlodHierarchy(heights));
    const camera = new PerspectiveCamera(55, 16 / 9, 0.25, 32_000);
    camera.position.set(0, 900, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const applyOrthoHalfHeight = (halfHeightM: number): void => {
      const halfWidthM = halfHeightM * (16 / 9);
      camera.projectionMatrix.makeOrthographic(
        -halfWidthM,
        halfWidthM,
        halfHeightM,
        -halfHeightM,
        camera.near,
        camera.far,
        WebGPUCoordinateSystem,
      );
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    };

    applyOrthoHalfHeight(900);
    const wideInput = extractCdlodCameraInput(camera, 1080);
    expect(wideInput.orthoHalfHeightM).toBeCloseTo(900, 3);
    const wideSelection = selector.select(camera, resolveQualityPolicy('high'), {
      viewportHeightPx: 1080,
      includeCoarseShadowCasters: false,
    });
    expect(wideSelection.diagnostics.coverageHoles).toBe(0);
    expect(wideSelection.patches.length).toBeGreaterThan(0);

    selector.resetHysteresis();
    applyOrthoHalfHeight(220);
    const zoomedInput = extractCdlodCameraInput(camera, 1080);
    expect(zoomedInput.orthoHalfHeightM).toBeCloseTo(220, 3);
    const zoomedSelection = selector.select(camera, resolveQualityPolicy('high'), {
      viewportHeightPx: 1080,
      includeCoarseShadowCasters: false,
    });
    expect(zoomedSelection.diagnostics.coverageHoles).toBe(0);
    const wideMinLod = Math.min(...wideSelection.patches.map((patch) => patch.lodLevel));
    const zoomedMinLod = Math.min(...zoomedSelection.patches.map((patch) => patch.lodLevel));
    expect(zoomedMinLod).toBeLessThanOrEqual(wideMinLod);
  });

  it('locks morphing on edges and diagonal corners bordering finer patches so shared seam vertices match bit-for-bit', () => {
    const samples = 769;
    const quads = samples - 1;
    const extent = 2560;
    const origin = -1280;
    const cellM = extent / quads;
    const heights = new Float32Array(samples * samples);
    for (let z = 0; z < samples; z++) {
      const wz = origin + z * cellM;
      for (let x = 0; x < samples; x++) {
        const wx = origin + x * cellM;
        const roadCut = Math.tanh((wx * 0.45 - wz - 12) / 9) * 16;
        const ridge = Math.sin(wx * 0.032) * Math.cos(wz * 0.028) * 28;
        heights[z * samples + x] = roadCut + ridge;
      }
    }

    const sampleBilinearStrided = (wx: number, wz: number, stride: number): number => {
      const gx = (Math.min(1, Math.max(0, (wx - origin) / extent)) * quads) / stride;
      const gz = (Math.min(1, Math.max(0, (wz - origin) / extent)) * quads) / stride;
      const bx = Math.floor(gx) * stride;
      const bz = Math.floor(gz) * stride;
      const fx = gx - Math.floor(gx);
      const fz = gz - Math.floor(gz);
      const read = (ix: number, iz: number): number => {
        const cx = Math.min(quads, Math.max(0, ix));
        const cz = Math.min(quads, Math.max(0, iz));
        return requireAt(heights, cz * samples + cx);
      };
      const h00 = read(bx, bz);
      const h10 = read(bx + stride, bz);
      const h01 = read(bx, bz + stride);
      const h11 = read(bx + stride, bz + stride);
      return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
    };

    const evaluateDisplacedVertex = (
      patch: {
        originXZ: readonly [number, number];
        sizeM: number;
        lodLevel: number;
        edgeMask: number;
        morphLockMask: number;
        morphStart: number;
        morphEnd: number;
      },
      rawIx: number,
      rawIz: number,
      camPos: readonly [number, number, number],
    ): { x: number; y: number; z: number } => {
      let ix = rawIx;
      let iz = rawIz;
      const stitchX =
        ((iz === 0 && (patch.edgeMask & CdlodEdgeMaskV1.TOP) !== 0) ||
          (iz === CDLOD_PATCH_QUADS_PER_AXIS && (patch.edgeMask & CdlodEdgeMaskV1.BOTTOM) !== 0)) &&
        ix % 2 === 1;
      const stitchZ =
        ((ix === CDLOD_PATCH_QUADS_PER_AXIS && (patch.edgeMask & CdlodEdgeMaskV1.RIGHT) !== 0) ||
          (ix === 0 && (patch.edgeMask & CdlodEdgeMaskV1.LEFT) !== 0)) &&
        iz % 2 === 1;
      if (stitchX) ix -= 1;
      if (stitchZ) iz -= 1;

      const wx = patch.originXZ[0] + (ix / CDLOD_PATCH_QUADS_PER_AXIS) * patch.sizeM;
      const wz = patch.originXZ[1] + (iz / CDLOD_PATCH_QUADS_PER_AXIS) * patch.sizeM;
      let fineH: number;
      let parentH: number;
      if (patch.lodLevel < -0.5) {
        fineH = sampleBicubicHeightAndNormalCpu(
          heights,
          samples,
          origin,
          origin,
          extent,
          extent,
          wx,
          wz,
        ).heightM;
        parentH = patch.lodLevel > -1.5 ? sampleBilinearStrided(wx, wz, 1) : fineH;
      } else {
        const coarseS = 2 ** Math.max(patch.lodLevel, 0);
        fineH = sampleBilinearStrided(wx, wz, coarseS);
        parentH = sampleBilinearStrided(wx, wz, coarseS * 2);
      }

      const onTop = iz === 0;
      const onRight = ix === CDLOD_PATCH_QUADS_PER_AXIS;
      const onBottom = iz === CDLOD_PATCH_QUADS_PER_AXIS;
      const onLeft = ix === 0;
      const lock = patch.morphLockMask;
      const morphLocked =
        (onTop && (lock & CdlodMorphLockMask.TOP) !== 0) ||
        (onRight && (lock & CdlodMorphLockMask.RIGHT) !== 0) ||
        (onBottom && (lock & CdlodMorphLockMask.BOTTOM) !== 0) ||
        (onLeft && (lock & CdlodMorphLockMask.LEFT) !== 0) ||
        (onTop && onLeft && (lock & CdlodMorphLockMask.TOP_LEFT) !== 0) ||
        (onTop && onRight && (lock & CdlodMorphLockMask.TOP_RIGHT) !== 0) ||
        (onBottom && onRight && (lock & CdlodMorphLockMask.BOTTOM_RIGHT) !== 0) ||
        (onBottom && onLeft && (lock & CdlodMorphLockMask.BOTTOM_LEFT) !== 0);
      const dist = Math.hypot(wx - camPos[0], fineH - camPos[1], wz - camPos[2]);
      const morph = morphLocked ? 0 : evaluateMorphFactor(dist, patch.morphStart, patch.morphEnd);
      return { x: wx, y: fineH + (parentH - fineH) * morph, z: wz };
    };

    const system = new TerrainSystem();
    system.applyWorkerResponse({
      heights513: heights,
      originXzM: [origin, origin],
      extentM: [extent, extent],
      resolution: [samples, samples],
    });

    const camera = new PerspectiveCamera(55, 16 / 9, 0.1, 4000);
    const camPos: readonly [number, number, number] = [-140, 6, -106];
    camera.position.set(camPos[0], camPos[1], camPos[2]);
    camera.lookAt(-220, 4, -146);
    camera.updateMatrixWorld();

    let observedEdgeLockCount = 0;
    let observedCornerLockCount = 0;

    for (const tier of ['low', 'balanced', 'high'] as const) {
      const selection = system.update(camera, resolveQualityPolicy(tier), 1080);
      expect(selection.diagnostics.coverageHoles).toBe(0);

      const mesh = system.group.children.find(
        (child): child is Mesh => child instanceof Mesh && child.name === 'cdlod_instanced_terrain',
      );
      if (!mesh) {
        throw new Error('Expected cdlod_instanced_terrain mesh to be mounted.');
      }
      const rectAttr = (mesh.geometry as InstancedBufferGeometry).getAttribute('aCdlodRect');
      const sharedHeights = new Map<string, { minY: number; maxY: number }>();

      for (const [patchIdx, patch] of selection.patches.entries()) {
        expect(rectAttr.getW(patchIdx)).toBe(patch.morphLockMask);
        if ((patch.morphLockMask & 0x0f) !== 0) observedEdgeLockCount++;
        if ((patch.morphLockMask & 0xf0) !== 0) observedCornerLockCount++;

        for (let i = 0; i <= CDLOD_PATCH_QUADS_PER_AXIS; i++) {
          const borderCoords: ReadonlyArray<readonly [number, number]> = [
            [i, 0],
            [i, CDLOD_PATCH_QUADS_PER_AXIS],
            [0, i],
            [CDLOD_PATCH_QUADS_PER_AXIS, i],
          ];
          for (const [bx, bz] of borderCoords) {
            const v = evaluateDisplacedVertex(patch, bx, bz, camPos);
            const key = `${Math.round(v.x * 1000)}:${Math.round(v.z * 1000)}`;
            const entry = sharedHeights.get(key);
            if (!entry) {
              sharedHeights.set(key, { minY: v.y, maxY: v.y });
            } else {
              if (v.y < entry.minY) entry.minY = v.y;
              if (v.y > entry.maxY) entry.maxY = v.y;
            }
          }
        }
      }

      let maxSeamDeltaM = 0;
      for (const { minY, maxY } of sharedHeights.values()) {
        const delta = maxY - minY;
        if (delta > maxSeamDeltaM) maxSeamDeltaM = delta;
      }
      expect(maxSeamDeltaM).toBeLessThan(1e-5);
    }

    expect(observedEdgeLockCount).toBeGreaterThan(0);
    expect(observedCornerLockCount).toBeGreaterThan(0);
    system.dispose();
  });
});

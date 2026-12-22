import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';
import {
  DEFAULT_TERRAIN_RECIPE_CATALOG,
  DEFAULT_VEGETATION_CATALOG,
  VegetationCatalogSchema,
} from '@free-world/shared';
import {
  SPARSE_STRIDE,
  generateEcosystemPlacements,
  getDefaultVegetationProfile,
} from '../../workers/terrain-ecosystem';
import type { TerrainSnapshotResult } from '../../workers/terrain-noise';
import { buildWildflowerClusterGeometry } from './foliage-direct-instancing';
import {
  WILDFLOWER_ALPHA_CUTOFF,
  WILDFLOWER_BLOSSOM_UV_PARTITION_V,
} from './sparse-foliage-material';
import {
  WILDFLOWER_DEFAULT_COLONY_FLOOR,
  WILDFLOWER_DEFAULT_DENSITY,
  WILDFLOWER_MIN_RUNTIME_SCALE,
  WILDFLOWER_RUNTIME_SCALE_SPAN,
  WildflowerSystem,
  evaluateWildflowerColonySurvival,
} from './wildflower-system';

interface ParsedGlbSummary {
  relativeHeights: string;
  triangleCount: number;
  vertexCount: number;
  minY: number;
  maxY: number;
  attributes: string[];
}

function inspectGlbFile(filePath: string): ParsedGlbSummary {
  const bytes = fs.readFileSync(filePath);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const jsonText = bytes.subarray(20, 20 + jsonLength).toString('utf8');
  const gltf = JSON.parse(jsonText) as {
    meshes: Array<{
      primitives: Array<{
        attributes: Record<string, number>;
        indices: number;
      }>;
    }>;
    bufferViews: Array<{ byteOffset: number }>;
    accessors: Array<{
      bufferView: number;
      count: number;
      min?: number[];
      max?: number[];
    }>;
  };
  const primitive = gltf.meshes[0]?.primitives[0];
  if (!primitive) {
    throw new Error(`GLB missing primary primitive: ${filePath}`);
  }
  const posIdx = primitive.attributes['POSITION'];
  if (posIdx === undefined) {
    throw new Error(`GLB missing POSITION attribute: ${filePath}`);
  }
  const posAccessor = gltf.accessors[posIdx];
  const idxAccessor = gltf.accessors[primitive.indices];
  if (!posAccessor || !idxAccessor) {
    throw new Error(`GLB missing position or index accessor: ${filePath}`);
  }
  const positions = gltf.bufferViews[posAccessor.bufferView];
  const peakY = posAccessor.max?.[1];
  if (!positions || !peakY) throw new Error(`植株顶点或株高缺失：${filePath}`);
  const positionStart = 28 + jsonLength + positions.byteOffset;
  const relativeHeights = Array.from({ length: posAccessor.count }, (_, index) =>
    (
      view.getFloat32(positionStart + (index * 3 + 1) * Float32Array.BYTES_PER_ELEMENT, true) /
      peakY
    ).toFixed(3),
  )
    .toSorted()
    .join(',');
  return {
    relativeHeights,
    triangleCount: Math.floor(idxAccessor.count / 3),
    vertexCount: posAccessor.count,
    minY: posAccessor.min?.[1] ?? 0,
    maxY: posAccessor.max?.[1] ?? 0,
    attributes: Object.keys(primitive.attributes).toSorted(),
  };
}

function makeTaggedGeo(vertexCount: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices: number[] = [];
  for (let i = 0; i < vertexCount; i++) {
    positions[i * 3] = (i % 3) * 0.04;
    positions[i * 3 + 1] = (i / vertexCount) * 0.6;
    positions[i * 3 + 2] = 0.02;
    uvs[i * 2] = 0.5;
    uvs[i * 2 + 1] = i > vertexCount / 2 ? 0.75 : 0.25;
  }
  for (let i = 0; i + 2 < vertexCount; i++) {
    indices.push(0, i + 1, i + 2);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

describe('Wildflower density, procedural 3D assets, and cluster contracts', () => {
  it('halves default tree density to 90/ha and configures halved wildflower profile defaults', () => {
    const parsed = VegetationCatalogSchema.parse(DEFAULT_VEGETATION_CATALOG);
    const defaultProfile = parsed.profiles['default'];
    expect(defaultProfile).toBeDefined();
    const canopyLayer = defaultProfile?.tree.layers[0]?.value.layers[0];
    expect(canopyLayer?.id).toBe('evergreen_broadleaf_canopy_v1');
    expect(canopyLayer?.densityPerHectare).toBe(90.0);

    expect(defaultProfile?.wildflowers.enabled).toBe(true);
    expect(defaultProfile?.wildflowers.density).toBe(WILDFLOWER_DEFAULT_DENSITY);
    expect(defaultProfile?.wildflowers.colonyFloor).toBe(WILDFLOWER_DEFAULT_COLONY_FLOOR);
    expect(WILDFLOWER_DEFAULT_DENSITY).toBe(0.5);
    expect(WILDFLOWER_DEFAULT_COLONY_FLOOR).toBe(0.025);
    expect(WILDFLOWER_ALPHA_CUTOFF).toBe(0.42);
    expect(WILDFLOWER_BLOSSOM_UV_PARTITION_V).toBe(0.55);
    expect(WILDFLOWER_MIN_RUNTIME_SCALE).toBeCloseTo(0.85, 4);
    expect(WILDFLOWER_MIN_RUNTIME_SCALE + WILDFLOWER_RUNTIME_SCALE_SPAN).toBeCloseTo(1.18, 4);
  });

  it('halves average meadow wildflower survival probability with 0.025 non-colony floor', () => {
    let baselineSum = 0;
    let tunedSum = 0;
    let minTunedColonyWeight = 1;
    let sampleCount = 0;

    for (let ix = -40; ix < 40; ix++) {
      const wx = ix * 1.37;
      for (let iz = -40; iz < 40; iz++) {
        const wz = iz * 1.41;
        const baseline = evaluateWildflowerColonySurvival(wx, wz, 1.0 / 1.17, 0.16);
        const tuned = evaluateWildflowerColonySurvival(
          wx,
          wz,
          WILDFLOWER_DEFAULT_DENSITY,
          WILDFLOWER_DEFAULT_COLONY_FLOOR,
        );
        baselineSum += baseline.survivalProbability;
        tunedSum += tuned.survivalProbability;
        if (tuned.colonyWeight < minTunedColonyWeight) {
          minTunedColonyWeight = tuned.colonyWeight;
        }
        sampleCount++;
      }
    }

    const ratio = tunedSum / Math.max(1e-6, baselineSum);
    expect(sampleCount).toBe(6400);
    expect(minTunedColonyWeight).toBeGreaterThanOrEqual(0.025 - 1e-6);
    expect(minTunedColonyWeight).toBeLessThan(0.035);
    expect(ratio).toBeGreaterThan(0.46);
    expect(ratio).toBeLessThan(0.54);
  });

  it('ships distinct rooted understory shapes with wind attributes and lighter mid-distance meshes', () => {
    for (const familyId of [
      'forest_fern_broadleaf_v1',
      'woodland_low_shrub_v1',
      'meadow_seed_grass_v1',
      'woodland_herbs',
    ]) {
      const family = DEFAULT_VEGETATION_CATALOG.familyArtifacts[familyId];
      if (!family) throw new Error(`找不到植被资源：${familyId}`);
      const folder = path.resolve(
        import.meta.dirname,
        '../../../../../assets/environment/vegetation/families',
        familyId,
        family.fingerprint,
        'prototypes',
      );
      const shapes = new Set<string>();
      for (const variant of family.variantIds) {
        const near = inspectGlbFile(path.join(folder, `${variant}-near.glb`));
        const mid = inspectGlbFile(path.join(folder, `${variant}-mid.glb`));
        for (const mesh of [near, mid]) {
          expect(mesh.attributes).toContain('_GROUND_WIND');
          expect(Math.abs(mesh.minY)).toBeLessThan(0.01);
          expect(mesh.maxY).toBeGreaterThan(0);
        }
        expect(mid.triangleCount).toBeLessThan(near.triangleCount);
        shapes.add(near.relativeHeights);
      }
      expect(shapes.size).toBe(family.variantIds.length);
    }
  });

  it('meets all procedural 3D high-stem wildflower GLB and KTX2 budgets with zero stale directories', () => {
    const family = DEFAULT_VEGETATION_CATALOG.familyArtifacts['meadow_flower_accent_v1'];
    expect(family).toBeDefined();
    if (!family) return;

    const repoRoot = path.resolve(import.meta.dirname, '../../../../..');
    const familyRoot = path.join(
      repoRoot,
      'assets/environment/vegetation/families/meadow_flower_accent_v1',
    );
    const fingerprintDirs = fs
      .readdirSync(familyRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(fingerprintDirs).toEqual([family.fingerprint]);

    const activeDir = path.join(familyRoot, family.fingerprint);
    let totalGlbBytes = 0;
    for (const variantId of family.variantIds) {
      const nearPath = path.join(activeDir, 'prototypes', `${variantId}-near.glb`);
      const midPath = path.join(activeDir, 'prototypes', `${variantId}-mid.glb`);
      totalGlbBytes += fs.statSync(nearPath).size + fs.statSync(midPath).size;

      const nearSummary = inspectGlbFile(nearPath);
      const midSummary = inspectGlbFile(midPath);

      expect(nearSummary.triangleCount).toBeLessThanOrEqual(420);
      expect(midSummary.triangleCount).toBeLessThanOrEqual(140);
      expect(nearSummary.maxY).toBeGreaterThanOrEqual(0.48);
      expect(nearSummary.maxY).toBeLessThanOrEqual(0.72);
      expect(midSummary.maxY).toBeGreaterThanOrEqual(0.48);
      expect(midSummary.maxY).toBeLessThanOrEqual(0.72);
      expect(nearSummary.attributes).toEqual(['NORMAL', 'POSITION', 'TEXCOORD_0', '_GROUND_WIND']);
      expect(midSummary.attributes).toEqual(['NORMAL', 'POSITION', 'TEXCOORD_0', '_GROUND_WIND']);
    }

    let totalKtx2Bytes = 0;
    for (const texPath of family.texturePaths) {
      const absTexPath = path.join(activeDir, texPath);
      expect(fs.existsSync(absTexPath)).toBe(true);
      totalKtx2Bytes += fs.statSync(absTexPath).size;
    }

    expect(totalGlbBytes).toBeLessThanOrEqual(240 * 1024);
    expect(totalKtx2Bytes).toBeLessThanOrEqual(600 * 1024);
  });

  it('preserves collinear stem geometry without mid-stalk radial kink in buildWildflowerClusterGeometry', () => {
    const straightStem = new THREE.BufferGeometry();
    const sampleHeights = [0.0, 0.12, 0.24, 0.36, 0.48, 0.6];
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const wind: number[] = [];
    for (const y of sampleHeights) {
      positions.push(0.02, y, 0.01);
      normals.push(0, 1, 0);
      uvs.push(0.08, 0.25);
      wind.push(y / 0.6, 0, 0.2, y / 0.6);
    }
    straightStem.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    straightStem.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    straightStem.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    straightStem.setAttribute('_ground_wind', new THREE.Float32BufferAttribute(wind, 4));
    straightStem.setIndex([0, 1, 2, 2, 3, 4, 3, 4, 5]);

    const cluster = buildWildflowerClusterGeometry([{ geo: straightStem, slot: 0 }], 0.2);
    const pos = cluster.getAttribute('position');
    const meta = cluster.getAttribute('aFlowerMeta');
    const p0 = new THREE.Vector3(pos.getX(0), pos.getY(0), pos.getZ(0));
    const pEnd = new THREE.Vector3(pos.getX(5), pos.getY(5), pos.getZ(5));
    const axis = pEnd.clone().sub(p0).normalize();

    for (let i = 1; i < 5; i++) {
      const pi = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
      const rel = pi.clone().sub(p0);
      const proj = axis.clone().multiplyScalar(rel.dot(axis));
      const perpError = rel.sub(proj).length();
      expect(perpError).toBeLessThan(1e-5);
      expect(meta.getW(i)).toBeCloseTo((sampleHeights[i] ?? 0) / 0.6, 5);
    }
    expect(meta.getW(5)).toBeCloseTo(1.0, 5);

    straightStem.dispose();
    cluster.dispose();
  });

  it('builds two distinct near-only LOD0 clusters and mid/far LOD clusters in WildflowerSystem', () => {
    const nearGeos = [10, 12, 14, 16, 18, 20].map(makeTaggedGeo);
    const midGeos = [4, 4, 4, 4, 4, 4].map(makeTaggedGeo);
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const uWind = tsl.uniform(new THREE.Vector4(1, 0, 0.4, 1));
    const uTime = tsl.uniform(0);

    const wildflowers = new WildflowerSystem({ avoidIndirect: true });
    wildflowers.initAssets(tex, tex, nearGeos, midGeos, uWind, uTime, uTime);

    expect(wildflowers.group.children).toHaveLength(4);
    const lod0a = wildflowers.group.children[0] as THREE.Mesh;
    const lod0b = wildflowers.group.children[1] as THREE.Mesh;
    const lod1 = wildflowers.group.children[2] as THREE.Mesh;
    const lod2 = wildflowers.group.children[3] as THREE.Mesh;
    expect(lod0a.name).toBe('wildflower_colony_lod_0_a');
    expect(lod0b.name).toBe('wildflower_colony_lod_0_b');
    expect(lod1.name).toBe('wildflower_colony_lod_1');
    expect(lod2.name).toBe('wildflower_colony_lod_2');

    expect(lod0a.geometry.getAttribute('position').count).toBe(10 + 14 + 18 + 12);
    expect(lod0b.geometry.getAttribute('position').count).toBe(16 + 20 + 12 + 10);
    expect(lod1.geometry.getAttribute('position').count).toBe(16);
    expect(lod2.geometry.getAttribute('position').count).toBe(8);

    wildflowers.dispose();
    tex.dispose();
    for (const g of [...nearGeos, ...midGeos]) g.dispose();
  });

  it('never emits discarded sp=3 wildflower slots in generateEcosystemPlacements', () => {
    const samples = 17;
    const total = samples * samples;
    const heights513 = new Float32Array(total).fill(12.0);
    const normals513 = new Float32Array(total * 3);
    const semanticWeights513 = new Float32Array(total * 4);
    const signals513 = new Float32Array(total * 4);
    const waterField513 = new Float32Array(total * 4);
    for (let i = 0; i < total; i++) {
      normals513[i * 3 + 1] = 1.0;
      semanticWeights513[i * 4] = 0.85;
      signals513[i * 4 + 1] = 0.55;
      signals513[i * 4 + 2] = 0.25;
      waterField513[i * 4 + 2] = -20.0;
      waterField513[i * 4 + 3] = 50.0;
    }
    const syntheticSnapshot: TerrainSnapshotResult = {
      recipeHashHex: '0000000000000000',
      domain: {
        originX: -120,
        originZ: -120,
        extentX: 240,
        extentZ: 240,
        samplesX: samples,
        samplesZ: samples,
        minHeight: 12.0,
        maxHeight: 12.0,
      },
      playableCore: {
        originX: -120,
        originZ: -120,
        extentX: 240,
        extentZ: 240,
        samplesX: samples,
        samplesZ: samples,
        heights: heights513,
      },
      heights513,
      heightMips: [heights513],
      normals513,
      semanticWeights513,
      semantic513: new Uint8Array(total * 4),
      signals513,
      waterField513,
      waterPreset513: new Uint8Array(total),
      sediment513: new Uint8Array(total * 4),
    };
    const recipe =
      DEFAULT_TERRAIN_RECIPE_CATALOG.recipes[DEFAULT_TERRAIN_RECIPE_CATALOG.activeRecipe];
    expect(recipe).toBeDefined();
    if (!recipe) return;

    const result = generateEcosystemPlacements(
      recipe,
      syntheticSnapshot,
      getDefaultVegetationProfile(),
    );
    expect(result.sparseCount).toBeGreaterThan(0);
    let activeFoliageCount = 0;
    for (let i = 0; i < result.sparseCount; i++) {
      const sp = Math.round(result.sparseFoliage[i * SPARSE_STRIDE + 6] ?? -1);
      expect(sp).not.toBe(3);
      if (sp >= 0 && sp <= 2) activeFoliageCount++;
    }
    expect(activeFoliageCount).toBeGreaterThan(0);
  });
});

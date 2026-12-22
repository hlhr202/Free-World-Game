import {
  Frustum,
  Group,
  InstancedMesh,
  Matrix4,
  type MeshStandardNodeMaterial,
  NoColorSpace,
  Quaternion,
  Sphere,
  SRGBColorSpace,
  Vector3,
  Vector4,
  type BufferGeometry,
  type Camera,
  type WebGPURenderer,
} from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { AssetRegistry } from '../../core/asset-registry';
import { DEFAULT_VEGETATION_CATALOG, type VegetationProfile } from '@free-world/shared';
import type { TerrainWorkerSuccess } from '../../workers/terrain.worker';
import type { ResolvedQualityPolicy } from '../quality';
import type { GrassTerrainInput } from './grass-compute';
import type { CloudShadowNodeInput } from './grass-material';
import {
  buildSparsePrototypeVariants,
  createStaticRockMaterial,
  createWindSparseFoliageMaterial,
  extractFirstMeshGeometry,
  type PrototypeVariant,
  type RockInstanceMetadata,
  type SparseFoliageDiagnostics,
} from './sparse-foliage-material';
import { WildflowerSystem } from './wildflower-system';

export type { RockInstanceMetadata, SparseFoliageDiagnostics };

export const SPARSE_SPECIES_ORDER = [
  'woodland_low_shrub_v1',
  'forest_fern_broadleaf_v1',
  'meadow_seed_grass_v1',
  'meadow_flower_accent_v1',
  'rock_moss_set_01_v1',
] as const;

export type SparseFamilyId = (typeof SPARSE_SPECIES_ORDER)[number];

const VARIANT_COUNT = 6;
const SPARSE_STRIDE = 8;
const ROCK_SHADOW_DIST_SQ = 64 * 64;
const ROCK_FAR_CULL_RADIUS_M = 220;
const ROCK_FAR_CULL_DIST_SQ = ROCK_FAR_CULL_RADIUS_M * ROCK_FAR_CULL_RADIUS_M;
const FOLIAGE_NEAR_DIST_SQ = 34 * 34;
const FOLIAGE_FAR_CULL_RADIUS_M = 96;
const FOLIAGE_FAR_DIST_SQ = FOLIAGE_FAR_CULL_RADIUS_M * FOLIAGE_FAR_CULL_RADIUS_M;
const SPARSE_GRID_CELL_SIZE_M = 64;
const SPARSE_GRID_CELL_OFFSET = 512;
const REBIN_MOVE_SQ = 2.5 * 2.5;
const REBIN_COS_THRESH = 0.994;

function packSparseCellKey(cellX: number, cellZ: number): number {
  return ((cellX + SPARSE_GRID_CELL_OFFSET) << 12) | ((cellZ + SPARSE_GRID_CELL_OFFSET) & 0xfff);
}

const ABOVE_GRASS_SPECIES_SCALE_BOOST: Readonly<Record<number, readonly [number, number]>> = {
  0: [1.28, 1.42],
  1: [1.34, 1.38],
  2: [1.48, 1.66],
};

interface FamilyResources {
  familyId: SparseFamilyId;
  speciesIndex: number;
  isRock: boolean;
  material: MeshStandardNodeMaterial;
  variants: PrototypeVariant[];
}

export type SparseTerrainInput = Pick<TerrainWorkerSuccess, 'sparseFoliage' | 'sparseCount'> &
  Partial<GrassTerrainInput>;

const makeRockMeta = (
  idx: number,
  x: number,
  y: number,
  z: number,
  yaw: number,
  sXZ: number,
  sY: number,
  vr: number,
  hx: number,
  hy: number,
  hz: number,
): RockInstanceMetadata => ({
  id: `rock_moss_${idx}`,
  position: [x, y, z],
  yawRadians: yaw,
  scaleXZ: sXZ,
  scaleY: sY,
  variantIndex: vr,
  boundingRadiusM: Math.hypot(hx, hy, hz),
  halfExtents: [hx, hy, hz],
});

const loadNearMidPair = (assets: AssetRegistry, base: string, ids: readonly string[]) =>
  Promise.all([
    Promise.all(ids.map((id) => assets.loadGltf(`${base}/prototypes/${id}-near.glb`))),
    Promise.all(ids.map((id) => assets.loadGltf(`${base}/prototypes/${id}-mid.glb`))),
  ]);

export class SparseFoliageSystem {
  readonly group: Group;

  private readonly wildflowers = new WildflowerSystem();
  private readonly families: FamilyResources[] = [];
  private readonly rockMetadata: RockInstanceMetadata[] = [];
  private readonly variantSpatialGrids = new WeakMap<PrototypeVariant, Map<number, number[]>>();
  private readonly uWind = uniform(
    new Vector4(Math.cos(0.66), Math.sin(0.66), 0.42, 0.16 * Math.PI * 2),
  );
  private readonly uTime = uniform(0);
  private readonly uPrevTime = uniform(0);
  private hasPrevTime = false;
  private readonly lastCullPos = new Vector3(0, 6.5, -22);
  private readonly lastCullDir = new Vector3(0, 0, 1);
  private readonly tmpDir = new Vector3();
  private readonly frustum = new Frustum();
  private readonly projScreen = new Matrix4();
  private readonly testSphere = new Sphere();
  private hasCullState = false;

  private pendingPlacements: { data: Float32Array; count: number } | null = null;
  private foliageCount = 0;
  private rockCount = 0;
  private densityScale = 1.0;
  private loaded = false;
  private disposed = false;

  constructor() {
    this.group = new Group();
    this.group.name = 'SparseFoliageSystem';
    this.group.matrixAutoUpdate = false;
    this.group.add(this.wildflowers.group);
  }

  async loadAssets(assets: AssetRegistry): Promise<void> {
    if (this.disposed || this.loaded) return;
    const artifacts = DEFAULT_VEGETATION_CATALOG.familyArtifacts;

    for (const [sIdx, familyId] of SPARSE_SPECIES_ORDER.entries()) {
      const art = artifacts[familyId];
      if (!art) continue;
      const base = `/assets/environment/vegetation/families/${familyId}/${art.fingerprint}`;
      const ids = art.variantIds.slice(0, VARIANT_COUNT);

      if (familyId === 'meadow_flower_accent_v1') {
        const [albedoTex, normRoughTex, [nearGltfs, midGltfs]] = await Promise.all([
          assets.loadKtx2(`${base}/textures/atlas_albedo.ktx2`, SRGBColorSpace),
          assets.loadKtx2(`${base}/textures/atlas_normal_roughness.ktx2`, NoColorSpace),
          loadNearMidPair(assets, base, ids),
        ]);
        if (this.disposed) return;
        const toGeos = (gs: typeof nearGltfs) =>
          gs
            .map((g) => extractFirstMeshGeometry(g.scene))
            .filter((g): g is BufferGeometry => g !== null);
        this.wildflowers.initAssets(
          albedoTex,
          normRoughTex,
          toGeos(nearGltfs),
          toGeos(midGltfs),
          this.uWind,
          this.uTime,
          this.uPrevTime,
        );
        continue;
      }

      if (familyId === 'rock_moss_set_01_v1') {
        const texBase = `${base}/source/textures/rock_moss_set_01`;
        const [diffTex, norTex, roughTex, [nearGltfs, midGltfs]] = await Promise.all([
          assets.loadTexture(`${texBase}_diff_1k.jpg`, SRGBColorSpace),
          assets.loadTexture(`${texBase}_nor_gl_1k.jpg`, NoColorSpace),
          assets.loadTexture(`${texBase}_rough_1k.jpg`, NoColorSpace),
          loadNearMidPair(assets, base, ids),
        ]);
        if (this.disposed) return;
        const mat = createStaticRockMaterial(diffTex, norTex, roughTex);
        const variants = buildSparsePrototypeVariants(
          nearGltfs.map((g) => g.scene),
          midGltfs.map((g) => g.scene),
        );
        this.families.push({ familyId, speciesIndex: sIdx, isRock: true, material: mat, variants });
      } else {
        const [albedoTex, normRoughTex, [nearGltfs, midGltfs]] = await Promise.all([
          assets.loadKtx2(`${base}/textures/atlas_albedo.ktx2`, SRGBColorSpace),
          assets.loadKtx2(`${base}/textures/atlas_normal_roughness.ktx2`, NoColorSpace),
          loadNearMidPair(assets, base, ids),
        ]);
        if (this.disposed) return;
        const mat = createWindSparseFoliageMaterial(
          albedoTex,
          normRoughTex,
          sIdx === 0 ? 0.72 : 0.92,
          this.uWind,
          this.uTime,
          this.uPrevTime,
        );
        const variants = buildSparsePrototypeVariants(
          nearGltfs.map((g) => g.scene),
          midGltfs.map((g) => g.scene),
        );
        this.families.push({
          familyId,
          speciesIndex: sIdx,
          isRock: false,
          material: mat,
          variants,
        });
      }
    }

    this.loaded = true;
    if (this.pendingPlacements) {
      this.rebuildInstances(this.pendingPlacements.data, this.pendingPlacements.count);
    }
  }

  applyTerrainData(data: SparseTerrainInput): void {
    if (this.disposed) return;
    if (
      data.domain &&
      data.heights513 &&
      data.normals513 &&
      data.semantic513 &&
      data.vegMacro513 &&
      data.moisture513 &&
      data.exposure513 &&
      data.gameplayMask513
    ) {
      this.wildflowers.applyTerrainData(data as GrassTerrainInput);
    }
    this.pendingPlacements = { data: data.sparseFoliage, count: data.sparseCount };
    if (this.loaded) {
      this.rebuildInstances(data.sparseFoliage, data.sparseCount);
    } else {
      this.extractRockMetadataOnly(data.sparseFoliage, data.sparseCount);
    }
  }

  private extractRockMetadataOnly(placements: Float32Array, count: number): void {
    this.rockMetadata.length = 0;
    for (let i = 0; i < count; i++) {
      const o = i * SPARSE_STRIDE;
      if (Math.round(placements[o + 6] ?? -1) !== 4) continue;
      const [sXZ, sY] = [placements[o + 4] ?? 1, placements[o + 5] ?? 1];
      const vr = Math.min(VARIANT_COUNT - 1, Math.max(0, Math.round(placements[o + 7] ?? 0)));
      this.rockMetadata.push(
        makeRockMeta(
          i,
          placements[o] ?? 0,
          placements[o + 1] ?? 0,
          placements[o + 2] ?? 0,
          placements[o + 3] ?? 0,
          sXZ,
          sY,
          vr,
          0.85 * sXZ,
          0.65 * sY,
          0.85 * sXZ,
        ),
      );
    }
    this.rockCount = this.rockMetadata.length;
  }

  private rebuildInstances(placements: Float32Array, count: number): void {
    this.rockMetadata.length = 0;
    this.foliageCount = 0;
    this.rockCount = 0;

    const buckets: number[][] = Array.from(
      { length: SPARSE_SPECIES_ORDER.length * VARIANT_COUNT },
      () => [],
    );
    for (let i = 0; i < count; i++) {
      const o = i * SPARSE_STRIDE;
      const sp = Math.round(placements[o + 6] ?? -1);
      const vr = Math.min(VARIANT_COUNT - 1, Math.max(0, Math.round(placements[o + 7] ?? 0)));
      if (sp >= 0 && sp < SPARSE_SPECIES_ORDER.length) {
        buckets[sp * VARIANT_COUNT + vr]?.push(i);
      }
    }

    const [mat4, pos, quat, scale, up] = [
      new Matrix4(),
      new Vector3(),
      new Quaternion(),
      new Vector3(),
      new Vector3(0, 1, 0),
    ];

    for (const fam of this.families) {
      const sp = fam.speciesIndex;
      const boost = ABOVE_GRASS_SPECIES_SCALE_BOOST[sp] ?? [1.0, 1.0];
      for (const [vr, variant] of fam.variants.entries()) {
        for (const old of [variant.instancedMesh, variant.farInstancedMesh]) {
          if (old) {
            this.group.remove(old);
            old.dispose();
          }
        }
        variant.instancedMesh = null;
        variant.farInstancedMesh = null;
        variant.matrices.length = 0;
        variant.positions.length = 0;
        const gridMap = new Map<number, number[]>();
        this.variantSpatialGrids.set(variant, gridMap);

        const indices = buckets[sp * VARIANT_COUNT + vr];
        if (!indices || indices.length === 0) continue;

        for (const placementIdx of indices) {
          const o = placementIdx * SPARSE_STRIDE;
          const [x, y, z, yaw] = [
            placements[o] ?? 0,
            placements[o + 1] ?? 0,
            placements[o + 2] ?? 0,
            placements[o + 3] ?? 0,
          ];
          const sXZ = (placements[o + 4] ?? 1) * boost[0];
          const sY = (placements[o + 5] ?? 1) * boost[1];
          pos.set(x, y, z);
          quat.setFromAxisAngle(up, yaw);
          scale.set(sXZ, sY, sXZ);
          mat4.compose(pos, quat, scale);
          const localVariantIdx = variant.positions.length;
          variant.matrices.push(mat4.clone());
          variant.positions.push(new Vector3(x, y, z));
          const cellKey = packSparseCellKey(
            Math.floor(x / SPARSE_GRID_CELL_SIZE_M),
            Math.floor(z / SPARSE_GRID_CELL_SIZE_M),
          );
          let cellBucket = gridMap.get(cellKey);
          if (!cellBucket) {
            cellBucket = [];
            gridMap.set(cellKey, cellBucket);
          }
          cellBucket.push(localVariantIdx);

          if (fam.isRock) {
            const [hx, hy, hz] = [
              variant.baseHalfExtents[0] * sXZ,
              variant.baseHalfExtents[1] * sY,
              variant.baseHalfExtents[2] * sXZ,
            ];
            this.rockMetadata.push(
              makeRockMeta(placementIdx, x, y, z, yaw, sXZ, sY, vr, hx, hy, hz),
            );
            this.rockCount++;
          } else {
            this.foliageCount++;
          }
        }

        const nearMesh = new InstancedMesh(variant.geometry, fam.material, indices.length);
        nearMesh.name = `${fam.familyId}_v${vr}_near`;
        nearMesh.castShadow = fam.isRock;
        nearMesh.receiveShadow = true;
        nearMesh.frustumCulled = false;
        nearMesh.matrixAutoUpdate = false;

        const farMesh = new InstancedMesh(
          variant.midGeometry ?? variant.geometry,
          fam.material,
          indices.length,
        );
        farMesh.name = `${fam.familyId}_v${vr}_mid`;
        farMesh.castShadow = false;
        farMesh.receiveShadow = true;
        farMesh.frustumCulled = false;
        farMesh.matrixAutoUpdate = false;

        this.group.add(nearMesh, farMesh);
        variant.instancedMesh = nearMesh;
        variant.farInstancedMesh = farMesh;
      }
    }

    this.hasCullState = false;
    this.rebinForCamera(this.lastCullPos, null);
  }

  private rebinForCamera(camPos: Vector3, camera: Camera | null): void {
    this.lastCullPos.copy(camPos);
    if (camera) {
      camera.updateMatrixWorld();
      camera.getWorldDirection(this.lastCullDir);
      this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projScreen);
      this.hasCullState = true;
    }
    const ratio = Math.min(1.0, this.densityScale);

    for (const fam of this.families) {
      const nearSq = fam.isRock ? ROCK_SHADOW_DIST_SQ : FOLIAGE_NEAR_DIST_SQ;
      const farRadiusM = fam.isRock ? ROCK_FAR_CULL_RADIUS_M : FOLIAGE_FAR_CULL_RADIUS_M;
      const farSq = fam.isRock ? ROCK_FAR_CULL_DIST_SQ : FOLIAGE_FAR_DIST_SQ;
      const guardR = fam.isRock ? 8.0 : 3.5;
      const minCellX = Math.floor((camPos.x - farRadiusM) / SPARSE_GRID_CELL_SIZE_M);
      const maxCellX = Math.floor((camPos.x + farRadiusM) / SPARSE_GRID_CELL_SIZE_M);
      const minCellZ = Math.floor((camPos.z - farRadiusM) / SPARSE_GRID_CELL_SIZE_M);
      const maxCellZ = Math.floor((camPos.z + farRadiusM) / SPARSE_GRID_CELL_SIZE_M);

      for (const v of fam.variants) {
        if (!v.instancedMesh || !v.farInstancedMesh) continue;
        const limit = fam.isRock ? v.positions.length : Math.floor(v.positions.length * ratio);
        const gridMap = this.variantSpatialGrids.get(v);
        let [nearCnt, farCnt] = [0, 0];

        if (gridMap && limit > 0) {
          for (let cz = minCellZ; cz <= maxCellZ; cz++) {
            for (let cx = minCellX; cx <= maxCellX; cx++) {
              const cellIndices = gridMap.get(packSparseCellKey(cx, cz));
              if (!cellIndices) continue;
              for (let k = 0; k < cellIndices.length; k++) {
                const i = cellIndices[k];
                if (i === undefined || i >= limit) continue;
                const p = v.positions[i];
                const matrix = v.matrices[i];
                if (!p || !matrix) continue;
                const dSq = p.distanceToSquared(camPos);
                if (dSq > farSq) continue;
                const keepOffscreenRockShadowCaster = fam.isRock && dSq <= nearSq;
                if (keepOffscreenRockShadowCaster) {
                  v.instancedMesh.setMatrixAt(nearCnt++, matrix);
                  continue;
                }
                if (camera) {
                  this.testSphere.center.copy(p);
                  this.testSphere.radius = guardR;
                  if (!this.frustum.intersectsSphere(this.testSphere)) continue;
                }
                if (dSq <= nearSq) v.instancedMesh.setMatrixAt(nearCnt++, matrix);
                else v.farInstancedMesh.setMatrixAt(farCnt++, matrix);
              }
            }
          }
        }

        v.instancedMesh.count = nearCnt;
        v.instancedMesh.visible = nearCnt > 0;
        if (nearCnt > 0) {
          v.instancedMesh.instanceMatrix.clearUpdateRanges();
          v.instancedMesh.instanceMatrix.addUpdateRange(0, nearCnt * 16);
          v.instancedMesh.instanceMatrix.needsUpdate = true;
        }
        v.farInstancedMesh.count = farCnt;
        v.farInstancedMesh.visible = farCnt > 0;
        if (farCnt > 0) {
          v.farInstancedMesh.instanceMatrix.clearUpdateRanges();
          v.farInstancedMesh.instanceMatrix.addUpdateRange(0, farCnt * 16);
          v.farInstancedMesh.instanceMatrix.needsUpdate = true;
        }
      }
    }
  }

  applyVegetationProfile(profile: VegetationProfile): void {
    const w = profile.wind;
    const rad = (w.directionDegrees * Math.PI) / 180;
    this.uWind.value.set(Math.cos(rad), Math.sin(rad), w.strength, w.frequencyHz * Math.PI * 2);
    this.wildflowers.applyVegetationProfile(profile);
  }

  setCloudShadowNode(_nodeOrFn: CloudShadowNodeInput): void {}

  update(
    policy: ResolvedQualityPolicy,
    elapsedSec: number,
    camera?: Camera,
    renderer?: WebGPURenderer,
    focusPosition?: readonly [number, number, number] | null,
  ): void {
    if (this.disposed) return;
    this.uPrevTime.value = this.hasPrevTime ? this.uTime.value : elapsedSec;
    this.uTime.value = elapsedSec;
    this.hasPrevTime = true;

    const nextScale = policy.grass.densityScale;
    const densityChanged = nextScale !== this.densityScale;
    this.densityScale = nextScale;

    if (camera) {
      camera.getWorldDirection(this.tmpDir);
      const moved = camera.position.distanceToSquared(this.lastCullPos) > REBIN_MOVE_SQ;
      const turned = this.tmpDir.dot(this.lastCullDir) < REBIN_COS_THRESH;
      if (!this.hasCullState || densityChanged || moved || turned) {
        this.rebinForCamera(camera.position, camera);
      }
      if (renderer) this.wildflowers.update(renderer, camera, policy, focusPosition);
    } else if (densityChanged) {
      this.rebinForCamera(this.lastCullPos, null);
    }
  }

  getRockMetadata = (): readonly RockInstanceMetadata[] => this.rockMetadata;

  getDiagnostics(): SparseFoliageDiagnostics {
    let meshBatchCount = this.wildflowers.getMeshBatchCount();
    for (const fam of this.families) {
      for (const v of fam.variants) {
        if (v.instancedMesh?.visible && v.instancedMesh.count > 0) meshBatchCount++;
        if (v.farInstancedMesh?.visible && v.farInstancedMesh.count > 0) meshBatchCount++;
      }
    }
    return {
      loaded: this.loaded,
      foliageInstanceCount: this.foliageCount + this.wildflowers.getCandidateCount(),
      rockInstanceCount: this.rockCount,
      meshBatchCount,
      densityScale: this.densityScale,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.wildflowers.dispose();
    for (const fam of this.families) {
      for (const v of fam.variants) {
        for (const m of [v.instancedMesh, v.farInstancedMesh]) {
          if (m) {
            this.group.remove(m);
            m.dispose();
          }
        }
        v.geometry.dispose();
        v.midGeometry?.dispose();
      }
      fam.material.dispose();
    }
    this.families.length = 0;
    this.rockMetadata.length = 0;
  }
}

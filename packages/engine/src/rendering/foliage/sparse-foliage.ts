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
import type { FoliageTerrainFields } from './foliage-direct-instancing';
import { SPARSE_SPECIES_IDS, SPARSE_STRIDE } from '../../workers/terrain-ecosystem';
import { ROCK_SHAPES, rockShape } from '../../workers/rock-shapes';
import type { CloudShadowNodeInput } from './grass-material';
import {
  buildSparsePrototypeVariants,
  buildRockVariants,
  RockWaterField,
  createStaticRockMaterial,
  createShoreRockMaterial,
  createWindSparseFoliageMaterial,
  extractFirstMeshGeometry,
  type PrototypeVariant,
  type RockInstanceMetadata,
  type SparseFoliageDiagnostics,
} from './sparse-foliage-material';
import { WildflowerSystem } from './wildflower-system';

export type { RockInstanceMetadata, SparseFoliageDiagnostics };

export type SparseFamilyId = (typeof SPARSE_SPECIES_IDS)[number];

const VARIANT_BUCKET_STRIDE = ROCK_SHAPES.length;
const ROCK_SHADOW_DIST_SQ = 64 * 64;
const ROCK_FAR_CULL_RADIUS_M = 220;
const ROCK_FAR_CULL_DIST_SQ = ROCK_FAR_CULL_RADIUS_M * ROCK_FAR_CULL_RADIUS_M;
const NEAR_PROJECTED_RADIUS = 0.058;
const FAR_PROJECTED_RADIUS = 0.025;
const FOLIAGE_FAR_CULL_RADIUS_M = 96;
const FOLIAGE_FAR_DIST_SQ = FOLIAGE_FAR_CULL_RADIUS_M * FOLIAGE_FAR_CULL_RADIUS_M;
const SPARSE_GRID_CELL_SIZE_M = 64;
const FOLIAGE_WINDOW_CELLS =
  1 + Math.ceil((2 * FOLIAGE_FAR_CULL_RADIUS_M) / SPARSE_GRID_CELL_SIZE_M);
const CELL_KEY_STRIDE = 4096;
const SPARSE_GRID_CELL_OFFSET = 512;
const REBIN_MOVE_SQ = 2.5 * 2.5;
const REBIN_COS_THRESH = 0.994;

function packSparseCellKey(cellX: number, cellZ: number): number {
  return (cellX + SPARSE_GRID_CELL_OFFSET) * CELL_KEY_STRIDE + cellZ + SPARSE_GRID_CELL_OFFSET;
}

function peakVisiblePopulation(cells: Map<number, number[]>): number {
  const populations = new Map<number, number>();
  let peak = 0;
  for (const [cell, indices] of cells) {
    for (let x = 0; x < FOLIAGE_WINDOW_CELLS; x++) {
      for (let z = 0; z < FOLIAGE_WINDOW_CELLS; z++) {
        const origin = cell - x * CELL_KEY_STRIDE - z;
        const count = (populations.get(origin) ?? 0) + indices.length;
        populations.set(origin, count);
        peak = Math.max(peak, count);
      }
    }
  }
  return peak;
}

const ABOVE_GRASS_SPECIES_SCALE_BOOST: Readonly<Record<number, readonly [number, number]>> = {
  0: [1.28, 1.42],
  1: [1.34, 1.38],
  2: [1.2, 1.36],
  5: [1.35, 1.35],
};

interface FamilyResources {
  familyId: SparseFamilyId;
  speciesIndex: number;
  isRock: boolean;
  material: MeshStandardNodeMaterial;
  shoreMaterial?: MeshStandardNodeMaterial;
  variants: PrototypeVariant[];
}

export type SparseTerrainInput = Pick<TerrainWorkerSuccess, 'sparseFoliage' | 'sparseCount'>;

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
  private readonly rockWater = new RockWaterField();
  private readonly families: FamilyResources[] = [];
  private readonly rockMetadata: RockInstanceMetadata[] = [];
  private readonly instanceTransform = new Matrix4();
  private readonly instanceRotation = new Quaternion();
  private readonly instanceScale = new Vector3();
  private readonly up = new Vector3(0, 1, 0);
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
  private lastFocalScale = 0;

  private terrain: SparseTerrainInput | null = null;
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

    for (const [sIdx, familyId] of SPARSE_SPECIES_IDS.entries()) {
      const art = artifacts[familyId];
      if (!art) continue;
      const base = `/assets/environment/vegetation/families/${familyId}/${art.fingerprint}`;
      const ids = art.variantIds;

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
        const [diffTex, normalRoughness, stoneTex, mossTex, [nearGltfs, midGltfs]] =
          await Promise.all([
            assets.loadTexture(`${texBase}_diff_1k.jpg`, SRGBColorSpace),
            assets.loadKtx2(`${base}/textures/normal_roughness.ktx2`, NoColorSpace),
            assets.loadKtx2('/assets/textures/terrain/washed_stone.ktx2', SRGBColorSpace),
            assets.loadKtx2('/assets/textures/terrain/moss_detail.ktx2', NoColorSpace),
            loadNearMidPair(assets, base, ids),
          ]);
        if (this.disposed) return;
        const mat = createStaticRockMaterial(diffTex, normalRoughness, mossTex);
        const shoreMaterial = createShoreRockMaterial(stoneTex, mossTex, this.rockWater);
        const variants = buildRockVariants(
          nearGltfs.map((g) => g.scene),
          midGltfs.map((g) => g.scene),
        );
        this.families.push({
          familyId,
          speciesIndex: sIdx,
          isRock: true,
          material: mat,
          shoreMaterial,
          variants,
        });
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
          familyId,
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
    if (this.terrain) this.rebuildInstances(this.terrain.sparseFoliage, this.terrain.sparseCount);
  }

  applyTerrainData(data: SparseTerrainInput, fields: FoliageTerrainFields): void {
    if (this.disposed) return;
    this.wildflowers.applyTerrainData(fields);
    this.rockWater.bind(fields);
    this.updateRockMetadata(data.sparseFoliage, data.sparseCount);
    this.terrain = { sparseFoliage: data.sparseFoliage, sparseCount: data.sparseCount };
    if (this.loaded) {
      this.rebuildInstances(data.sparseFoliage, data.sparseCount);
    }
  }

  private updateRockMetadata(placements: Float32Array, count: number): void {
    this.rockMetadata.length = 0;
    for (let i = 0; i < count; i++) {
      const o = i * SPARSE_STRIDE;
      if (Math.round(placements[o + 6] ?? -1) !== 4) continue;
      const [sXZ, sY] = [placements[o + 4] ?? 1, placements[o + 5] ?? 1];
      const vr = placements[o + 7] ?? -1;
      const [hx, hy, hz] = rockShape(vr).halfSizeM;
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
          hx * sXZ,
          hy * sY,
          hz * sXZ,
        ),
      );
    }
    this.rockCount = this.rockMetadata.length;
  }

  private rebuildInstances(placements: Float32Array, count: number): void {
    this.foliageCount = count - this.rockCount;

    const buckets: number[][] = Array.from(
      { length: SPARSE_SPECIES_IDS.length * VARIANT_BUCKET_STRIDE },
      () => [],
    );
    for (let i = 0; i < count; i++) {
      const o = i * SPARSE_STRIDE;
      const sp = Math.round(placements[o + 6] ?? -1);
      const vr = placements[o + 7] ?? -1;
      if (sp >= 0 && sp < SPARSE_SPECIES_IDS.length) {
        buckets[sp * VARIANT_BUCKET_STRIDE + vr]?.push(i);
      }
    }

    for (const fam of this.families) {
      const sp = fam.speciesIndex;
      for (const [vr, variant] of fam.variants.entries()) {
        for (const old of [variant.instancedMesh, variant.farInstancedMesh]) {
          if (old) {
            this.group.remove(old);
            old.dispose();
          }
        }
        variant.instancedMesh = null;
        variant.farInstancedMesh = null;
        const gridMap = variant.placementCells;
        gridMap.clear();

        const indices = buckets[sp * VARIANT_BUCKET_STRIDE + vr];
        if (!indices || indices.length === 0) continue;

        for (const placementIdx of indices) {
          const o = placementIdx * SPARSE_STRIDE;
          const x = placements[o] ?? 0;
          const z = placements[o + 2] ?? 0;
          const cellKey = packSparseCellKey(
            Math.floor(x / SPARSE_GRID_CELL_SIZE_M),
            Math.floor(z / SPARSE_GRID_CELL_SIZE_M),
          );
          let cellBucket = gridMap.get(cellKey);
          if (!cellBucket) {
            cellBucket = [];
            gridMap.set(cellKey, cellBucket);
          }
          cellBucket.push(o);
        }

        const capacity = fam.isRock ? indices.length : peakVisiblePopulation(gridMap);
        const material =
          fam.shoreMaterial && rockShape(vr).form === 'rounded' ? fam.shoreMaterial : fam.material;
        const nearMesh = new InstancedMesh(variant.geometry, material, capacity);
        nearMesh.name = `${fam.familyId}_v${vr}_near`;
        nearMesh.castShadow = fam.isRock;
        nearMesh.receiveShadow = true;
        nearMesh.frustumCulled = false;
        nearMesh.matrixAutoUpdate = false;

        const farMesh = new InstancedMesh(
          variant.midGeometry ?? variant.geometry,
          material,
          capacity,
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
    if (!this.terrain) return;
    const placements = this.terrain.sparseFoliage;
    this.lastCullPos.copy(camPos);
    if (camera) {
      camera.updateMatrixWorld();
      camera.getWorldDirection(this.lastCullDir);
      this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projScreen);
      this.hasCullState = true;
    }
    const ratio = Math.min(1.0, this.densityScale);
    this.lastFocalScale = camera?.projectionMatrix.elements[5] ?? 1;

    for (const fam of this.families) {
      const boost = ABOVE_GRASS_SPECIES_SCALE_BOOST[fam.speciesIndex] ?? [1, 1];
      const limit = fam.isRock
        ? placements.length
        : Math.floor(this.terrain.sparseCount * ratio) * SPARSE_STRIDE;
      const farRadiusM = fam.isRock ? ROCK_FAR_CULL_RADIUS_M : FOLIAGE_FAR_CULL_RADIUS_M;
      const farSq = fam.isRock ? ROCK_FAR_CULL_DIST_SQ : FOLIAGE_FAR_DIST_SQ;
      const guardR = fam.isRock ? 8.0 : 3.5;
      const minCellX = Math.floor((camPos.x - farRadiusM) / SPARSE_GRID_CELL_SIZE_M);
      const maxCellX = Math.floor((camPos.x + farRadiusM) / SPARSE_GRID_CELL_SIZE_M);
      const minCellZ = Math.floor((camPos.z - farRadiusM) / SPARSE_GRID_CELL_SIZE_M);
      const maxCellZ = Math.floor((camPos.z + farRadiusM) / SPARSE_GRID_CELL_SIZE_M);

      for (const v of fam.variants) {
        if (!v.instancedMesh || !v.farInstancedMesh) continue;
        const gridMap = v.placementCells;
        let [nearCnt, farCnt] = [0, 0];

        if (limit > 0) {
          for (let cz = minCellZ; cz <= maxCellZ; cz++) {
            for (let cx = minCellX; cx <= maxCellX; cx++) {
              const cellIndices = gridMap.get(packSparseCellKey(cx, cz));
              if (!cellIndices) continue;
              for (let k = 0; k < cellIndices.length; k++) {
                const i = cellIndices[k];
                if (i === undefined || i >= limit) continue;
                const p = this.testSphere.center.set(
                  placements[i] ?? 0,
                  placements[i + 1] ?? 0,
                  placements[i + 2] ?? 0,
                );
                const dSq = p.distanceToSquared(camPos);
                if (dSq > farSq) continue;
                const sY = (placements[i + 5] ?? 1) * boost[1];
                const projectedRadiusSq = (v.baseRadius * sY * this.lastFocalScale) ** 2;
                if (!fam.isRock && projectedRadiusSq < dSq * FAR_PROJECTED_RADIUS ** 2) continue;
                const nearSq = fam.isRock
                  ? ROCK_SHADOW_DIST_SQ
                  : projectedRadiusSq / NEAR_PROJECTED_RADIUS ** 2;
                const keepOffscreenRockShadowCaster = fam.isRock && dSq <= nearSq;
                if (camera && !keepOffscreenRockShadowCaster) {
                  this.testSphere.radius = guardR;
                  if (!this.frustum.intersectsSphere(this.testSphere)) continue;
                }
                const sXZ = (placements[i + 4] ?? 1) * boost[0];
                this.instanceRotation.setFromAxisAngle(this.up, placements[i + 3] ?? 0);
                this.instanceScale.set(sXZ, sY, sXZ);
                const matrix = this.instanceTransform.compose(
                  p,
                  this.instanceRotation,
                  this.instanceScale,
                );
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
      const zoomed = camera.projectionMatrix.elements[5] !== this.lastFocalScale;
      if (!this.hasCullState || densityChanged || moved || turned || zoomed) {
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
    let visiblePlantCount = 0;
    for (const fam of this.families) {
      for (const v of fam.variants) {
        if (!fam.isRock)
          visiblePlantCount += (v.instancedMesh?.count ?? 0) + (v.farInstancedMesh?.count ?? 0);
        if (v.instancedMesh?.visible && v.instancedMesh.count > 0) meshBatchCount++;
        if (v.farInstancedMesh?.visible && v.farInstancedMesh.count > 0) meshBatchCount++;
      }
    }
    return {
      loaded: this.loaded,
      foliageInstanceCount: this.foliageCount,
      visiblePlantCount,
      wildflowerCandidateCount: this.wildflowers.getCandidateCount(),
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
      fam.shoreMaterial?.dispose();
    }
    this.families.length = 0;
    this.rockMetadata.length = 0;
  }
}

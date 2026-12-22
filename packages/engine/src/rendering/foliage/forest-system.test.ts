import { describe, expect, it } from 'vite-plus/test';
import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';
import { estimateRingMaxInstances } from './foliage-direct-instancing';
import { ForestCpuCuller } from './forest-cpu-cull';
import {
  ForestSystem,
  TREE_LOD_COUNT,
  TREE_LOD_ERRORS_M,
  TREE_RESIDENT_CAP,
  TREE_VARIANT_COUNT,
  selectTreeLodCpu,
} from './forest-system';
import { GrassSystem } from './grass-compute';
import { buildGrassTemplateBank } from './meadow-tuft-geo';
import { createGrassMaterial, createGrassSharedUniformState } from './grass-material';
import { SparseFoliageSystem } from './sparse-foliage';
import {
  DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY,
  IMPOSTOR_TEXTURE_ANISOTROPY,
} from './foliage-specular-aa';
import {
  createStaticRockMaterial,
  createShoreRockMaterial,
  RockWaterField,
  createWindSparseFoliageMaterial,
  createWildflowerClusterMaterial,
} from './sparse-foliage-material';
import { buildTreeMaterial, TreeStandardNodeMaterial } from './tree-material';
import { WildflowerSystem } from './wildflower-system';

const flatTerrain = {
  domain: {
    originX: 0,
    originZ: 0,
    extentX: 1,
    extentZ: 1,
    samplesX: 2,
    samplesZ: 2,
    minHeight: 0,
    maxHeight: 0,
  },
  heights513: new Float32Array(4),
  normals513: new Float32Array(12),
  semantic513: new Uint8Array(16),
  vegMacro513: new Uint8Array(16),
  moisture513: new Uint8Array(4),
  exposure513: new Uint8Array(4),
  gameplayMask513: new Uint8Array(4),
};

describe('ForestSystem & foliage temporal motion-vector contracts', () => {
  it('selects stable LODs across hysteresis band without boundary oscillation', () => {
    const focalPx = 1040;
    const scale = 1.0;
    const farImpostorDistanceM = 650;
    const nearHeroDistanceM = 25;
    const lod2ToLod3HysteresisDistanceM = 480;

    expect(selectTreeLodCpu(farImpostorDistanceM, scale, focalPx, 3)).toBe(3);
    expect(selectTreeLodCpu(nearHeroDistanceM, scale, focalPx, 0)).toBe(0);
    expect(selectTreeLodCpu(lod2ToLod3HysteresisDistanceM, scale, focalPx, 3)).toBe(3);
    expect(selectTreeLodCpu(lod2ToLod3HysteresisDistanceM, scale, focalPx, 2)).toBe(2);
  });

  it('clamps tree counts and quantizes variant indices in ForestSystem.applyTrees', () => {
    const forest = new ForestSystem();
    const raw = new Float32Array(3 * 8);
    const validVariantPlacement = [10, 0, -20, 0.5, 1.0, 1.0, 2.2, 101];
    const aboveMaxVariantPlacement = [-15, 2, 30, 1.1, 0.95, 1.05, 99, 202];
    const negativeVariantPlacement = [40, 1, 12, 2.4, 1.02, 0.98, -4, 303];
    raw.set(validVariantPlacement, 0);
    raw.set(aboveMaxVariantPlacement, 8);
    raw.set(negativeVariantPlacement, 16);

    forest.applyTrees(raw, 3);
    const diag = forest.getDiagnostics();
    expect(diag.treeCount).toBe(3);
    expect(diag.variantCount).toBe(TREE_VARIANT_COUNT);
    expect(diag.totalDraws).toBe(TREE_VARIANT_COUNT * 7);
    expect(TREE_LOD_COUNT).toBe(4);

    forest.dispose();
  });

  it('configures previousPositionNode on trunk/foliage TreeStandardNodeMaterial for TRAA velocity', () => {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const forest = new ForestSystem();
    const bag = forest.getUniformBag();

    const trunkMat = buildTreeMaterial(0, TREE_RESIDENT_CAP, 'trunk', tex, tex, bag);
    const foliageMat = buildTreeMaterial(0, TREE_RESIDENT_CAP, 'foliage', tex, tex, bag);
    const impostorMat = buildTreeMaterial(3, TREE_RESIDENT_CAP, 'impostor', tex, tex, bag);

    expect(trunkMat).toBeInstanceOf(TreeStandardNodeMaterial);
    expect(trunkMat.previousPositionNode).not.toBeNull();
    expect(foliageMat.previousPositionNode).not.toBeNull();
    expect(impostorMat.previousPositionNode).toBeNull();
    expect(trunkMat.transmissionStrength).toBe(0);
    expect(foliageMat.transmissionStrength).toBeGreaterThan(0);
    expect(impostorMat.transmissionStrength).toBeGreaterThan(0);
    expect(foliageMat.emissiveNode).toBeNull();
    expect(impostorMat.emissiveNode).toBeNull();
    expect(foliageMat.normalVarianceNode).not.toBeNull();
    expect(foliageMat.cameraDistanceNode).not.toBeNull();
    expect(impostorMat.normalVarianceNode).not.toBeNull();
    expect(impostorMat.cameraDistanceNode).not.toBeNull();
    expect(tex.anisotropy).toBeGreaterThanOrEqual(DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);

    const impTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const impMat = buildTreeMaterial(3, TREE_RESIDENT_CAP, 'impostor', impTex, impTex, bag);
    expect(impTex.anisotropy).toBeGreaterThanOrEqual(IMPOSTOR_TEXTURE_ANISOTROPY);
    impMat.dispose();
    impTex.dispose();

    trunkMat.dispose();
    foliageMat.dispose();
    impostorMat.dispose();
    tex.dispose();
    forest.dispose();
  });

  it('tracks previous frame wind time in GrassSharedUniformState for accurate grass motion vectors', () => {
    const shared = createGrassSharedUniformState();
    const bank = buildGrassTemplateBank(0);
    const instStorage = new THREE.StorageBufferAttribute(new Float32Array(16), 4);
    const grassMaterial = createGrassMaterial({
      templateBank: bank,
      instanceStorage: instStorage,
      sharedState: shared,
    });

    const initialFrameTimeSec = 1.25;
    grassMaterial.update(initialFrameTimeSec);
    expect(shared.params.x).toBeCloseTo(initialFrameTimeSec, 6);
    expect(shared.motion.x).toBeCloseTo(initialFrameTimeSec, 6);

    const nextFrameTimeSec = 1.266;
    grassMaterial.update(nextFrameTimeSec);
    expect(shared.params.x).toBeCloseTo(nextFrameTimeSec, 6);
    expect(shared.motion.x).toBeCloseTo(initialFrameTimeSec, 6);

    grassMaterial.dispose();
    bank.geometry.dispose();
  });

  it('preserves rock physics metadata and enables staticWorldPrevious on re-binned rock materials', () => {
    const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const rockMat = createStaticRockMaterial(tex, tex, tex);
    const shoreMat = createShoreRockMaterial(tex, tex, new RockWaterField());
    expect(shoreMat.staticWorldPrevious).toBe(true);
    expect(rockMat.staticWorldPrevious).toBe(true);

    const sparse = new SparseFoliageSystem();
    const placements = new Float32Array(2 * 8);
    const rockSpeciesIdx = 4;
    placements.set([10, 0, -10, 0.3, 1.1, 1.0, rockSpeciesIdx, 1], 0);
    placements.set([200, 5, -220, 1.2, 0.9, 1.05, rockSpeciesIdx, 2], 8);
    const grass = new GrassSystem();
    sparse.applyTerrainData(
      { sparseFoliage: placements, sparseCount: 2 },
      grass.applyTerrainData(flatTerrain),
    );

    const rocks = sparse.getRockMetadata();
    expect(rocks).toHaveLength(2);
    expect(rocks[0]?.position).toEqual([10, 0, -10]);
    expect(rocks[1]?.position).toEqual([200, 5, -220]);

    rockMat.dispose();
    shoreMat.dispose();
    tex.dispose();
    sparse.dispose();
    grass.dispose();
  });

  it('releases shared terrain textures once per map, only when grass replaces or disposes them', () => {
    const grass = new GrassSystem();
    const flowers = new WildflowerSystem();
    const released: THREE.DataTexture[] = [];
    const bindMap = () => {
      const fields = grass.applyTerrainData(flatTerrain);
      for (const texture of fields.textures) {
        texture.addEventListener('dispose', () => {
          released.push(texture);
        });
      }
      flowers.applyTerrainData(fields);
      return fields.textures;
    };
    const initial = bindMap();
    expect(released).toHaveLength(0);
    const rebuilt = bindMap();
    expect(released).toHaveLength(initial.length);
    for (const texture of initial) expect(released).toContain(texture);
    flowers.dispose();
    expect(released).toHaveLength(initial.length);
    grass.dispose();
    expect(released).toHaveLength(initial.length + rebuilt.length);
    for (const texture of rebuilt) expect(released).toContain(texture);
  });

  it('disables geo.indirect across GrassSystem, WildflowerSystem, and ForestSystem when avoidIndirect is true', () => {
    const grass = new GrassSystem({ avoidIndirect: true });
    expect(grass.avoidIndirect).toBe(true);
    expect(grass.getDiagnostics().directInstancing).toBe(true);
    for (const child of grass.group.children) {
      const mesh = child as THREE.Mesh;
      expect(mesh.geometry.indirect).toBeNull();
      expect((mesh.geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry).toBe(true);
      expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(0);
    }

    const wildflowers = new WildflowerSystem({ avoidIndirect: true });
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const stemGeo = new THREE.BufferGeometry();
    stemGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 0.1, 0.2, 0, 0, 0.2, 0.1], 3),
    );
    stemGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 1, 0, 1], 2));
    stemGeo.setIndex([0, 1, 2]);
    const uWind = tsl.uniform(new THREE.Vector4(1, 0, 0.4, 1));
    const uTime = tsl.uniform(0);
    wildflowers.initAssets(tex, tex, [stemGeo], [stemGeo], uWind, uTime, uTime);
    for (const child of wildflowers.group.children) {
      const mesh = child as THREE.Mesh;
      expect(mesh.geometry.indirect).toBeNull();
      expect((mesh.geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry).toBe(true);
      expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(0);
    }

    const forest = new ForestSystem({ avoidIndirect: true });
    expect(forest.avoidIndirect).toBe(true);
    expect(forest.getDiagnostics().directInstancing).toBe(true);

    grass.dispose();
    wildflowers.dispose();
    stemGeo.dispose();
    tex.dispose();
    forest.dispose();
  });

  it('packs visible & cross-fading trees contiguously in ForestCpuCuller with CSM shadow cascades', () => {
    const culler = new ForestCpuCuller({
      residentCap: 64,
      variantCount: 6,
      lodCount: 4,
      maxShadowCascades: 4,
    });
    const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.2, 6000);
    cam.position.set(0, 6, 0);
    cam.lookAt(0, 6, -50);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
    );

    const treeData = new Float32Array(3 * 8);
    const closeCrossFadingTree = [0, 0, -22, 0.2, 1.0, 1.0, 1, 100];
    const farSteadyImpostorTree = [5, 0, -700, 0.8, 1.0, 1.0, 4, 200];
    const behindCameraShadowOnlyTree = [0, 0, 80, 0.0, 1.0, 1.0, 2, 300];
    treeData.set(closeCrossFadingTree, 0);
    treeData.set(farSteadyImpostorTree, 8);
    treeData.set(behindCameraShadowOnlyTree, 16);

    const outSlots = new Float32Array(64 * 6 * 2);
    const total = culler.cull({
      treeData,
      treeCount: 3,
      camX: 0,
      camY: 6,
      camZ: 0,
      focalPx: 1040,
      splitPx: 0.55,
      mergePx: 0.4,
      densityLimit: 1.0,
      dtSteps: 1.0,
      lodErrors: TREE_LOD_ERRORS_M,
      planes: frustum.planes,
      sunVisibility: 1.0,
      activeShadowCascades: 1,
      shadowCascades: [
        {
          rowX: { x: 1, y: 0, z: 0, w: 0 },
          rowY: { x: 0, y: 0, z: 1, w: 0 },
          rect: { x: -50, y: 50, z: -50, w: 120 },
        },
      ],
      outSlots,
    });

    expect(total).toBe(5);
    expect(culler.bucketCounts[1 * 4 + 0]).toBe(1);
    expect(culler.bucketCounts[1 * 4 + 3]).toBe(1);
    expect(culler.bucketCounts[4 * 4 + 3]).toBe(1);
    expect(culler.bucketCounts[24 + 1]).toBe(1);
    expect(culler.bucketCounts[24 + 2]).toBe(1);

    const offIncoming = culler.bucketOffsets[1 * 4 + 0] ?? 0;
    const offOutgoing = culler.bucketOffsets[1 * 4 + 3] ?? 0;
    expect(outSlots[offIncoming * 2]).toBe(0);
    expect(outSlots[offIncoming * 2 + 1]).toBe(16);
    expect(outSlots[offOutgoing * 2]).toBe(0);
    expect(outSlots[offOutgoing * 2 + 1]).toBe(0);
  });

  it('never undercounts jittered grid candidates in estimateRingMaxInstances', () => {
    const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.2, 6000);
    cam.position.set(12.3, 8.0, -19.7);
    cam.lookAt(40.0, 5.0, -60.0);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
    );

    const cellStep = 0.62;
    const [rMin, rMax, guard] = [21.0, 54.0, 1.8];
    const [fx, fz] = [cam.position.x, cam.position.z];
    let exactSurvivors = 0;
    const half = 92;
    const baseGx = Math.floor(fx / cellStep);
    const baseGz = Math.floor(fz / cellStep);
    for (let dz = -half; dz < half; dz++) {
      for (let dx = -half; dx < half; dx++) {
        const kx = baseGx + dx;
        const kz = baseGz + dz;
        const u0 = (((kx * 73856093) ^ (kz * 19349663)) >>> 0) / 0xffffffff;
        const u1 = (((kx * 83492791) ^ (kz * 2971215073)) >>> 0) / 0xffffffff;
        const wx = kx * cellStep + (0.15 + 0.7 * u0) * 0.31;
        const wz = kz * cellStep + (0.15 + 0.7 * u1) * 0.31;
        const dist = Math.hypot(wx - fx, wz - fz);
        if (dist < rMin || dist >= rMax) continue;
        const wy = 4.0;
        let vis = true;
        for (const pl of frustum.planes) {
          if (
            pl.normal.x * wx + pl.normal.y * (wy + 0.45) + pl.normal.z * wz + pl.constant <
            -guard
          ) {
            vis = false;
            break;
          }
        }
        if (vis) exactSurvivors++;
      }
    }

    const bound = estimateRingMaxInstances({
      focusX: fx,
      focusZ: fz,
      rMin,
      rMax,
      cellStep,
      sphereGuardRad: guard,
      yMin: -2.0,
      yMax: 18.0,
      domainMinX: -796,
      domainMinZ: -796,
      domainMaxX: 796,
      domainMaxZ: 796,
      planes: frustum.planes,
      hardCap: 40960,
    });

    expect(bound).toBeGreaterThanOrEqual(exactSurvivors);
    expect(bound).toBeLessThan(20000);
  });

  it('wires normal-variance specular AA and anisotropic texture filtering across sparse foliage and wildflowers', () => {
    const shrubAlb = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const shrubNr = new THREE.DataTexture(new Uint8Array([128, 128, 255, 200]), 1, 1);
    const uWind = tsl.uniform(new THREE.Vector4(1, 0, 0.4, 1));
    const uTime = tsl.uniform(0);
    const uPrevTime = tsl.uniform(0);

    const sparseMat = createWindSparseFoliageMaterial(
      shrubAlb,
      shrubNr,
      'woodland_low_shrub_v1',
      uWind,
      uTime,
      uPrevTime,
    );
    expect(sparseMat.normalVarianceNode).not.toBeNull();
    expect(sparseMat.cameraDistanceNode).not.toBeNull();
    expect(shrubAlb.anisotropy).toBeGreaterThanOrEqual(DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
    expect(shrubNr.anisotropy).toBeGreaterThanOrEqual(DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);

    const flowerAlb = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const flowerNr = new THREE.DataTexture(new Uint8Array([128, 128, 255, 200]), 1, 1);
    const instAttr = new THREE.StorageBufferAttribute(new Float32Array(16), 4);
    const flowerMat = createWildflowerClusterMaterial(
      flowerAlb,
      flowerNr,
      instAttr,
      0,
      uWind,
      uTime,
      uPrevTime,
    );
    expect(flowerMat.normalVarianceNode).not.toBeNull();
    expect(flowerMat.cameraDistanceNode).not.toBeNull();
    expect(flowerAlb.anisotropy).toBeGreaterThanOrEqual(DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
    expect(flowerNr.anisotropy).toBeGreaterThanOrEqual(DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);

    sparseMat.dispose();
    flowerMat.dispose();
    shrubAlb.dispose();
    shrubNr.dispose();
    flowerAlb.dispose();
    flowerNr.dispose();
  });
});

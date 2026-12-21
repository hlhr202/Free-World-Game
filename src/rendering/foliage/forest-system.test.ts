import { describe, expect, it } from 'vite-plus/test';
import * as THREE from 'three/webgpu';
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
import { createStaticRockMaterial } from './sparse-foliage-material';
import { buildTreeMaterial, TreeStandardNodeMaterial } from './tree-material';
import { WildflowerSystem } from './wildflower-system';

describe('ForestSystem & foliage temporal motion-vector contracts', () => {
  it('selects stable LODs across hysteresis band without boundary oscillation', () => {
    const focalPx = 1040;
    const scale = 1.0;

    // Far tree stays at impostor LOD 3
    expect(selectTreeLodCpu(650, scale, focalPx, 3)).toBe(3);
    // Near tree stays at hero LOD 0
    expect(selectTreeLodCpu(25, scale, focalPx, 0)).toBe(0);

    // At the LOD2 <-> LOD3 hysteresis zone (proj * 0.22 between 0.40 and 0.55 => dist ~416..572m),
    // current LOD 3 remains 3 instead of oscillating with LOD 2.
    const hysteresisDistM = 480;
    expect(selectTreeLodCpu(hysteresisDistM, scale, focalPx, 3)).toBe(3);
    expect(selectTreeLodCpu(hysteresisDistM, scale, focalPx, 2)).toBe(2);
  });

  it('clamps tree counts and quantizes variant indices in ForestSystem.applyTrees', () => {
    const forest = new ForestSystem();
    const raw = new Float32Array(3 * 8);
    // Tree 0: valid variant 2
    raw.set([10, 0, -20, 0.5, 1.0, 1.0, 2.2, 101], 0);
    // Tree 1: out-of-range variant 99 -> clamped to TREE_VARIANT_COUNT - 1
    raw.set([-15, 2, 30, 1.1, 0.95, 1.05, 99, 202], 8);
    // Tree 2: negative variant -4 -> clamped to 0
    raw.set([40, 1, 12, 2.4, 1.02, 0.98, -4, 303], 16);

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
    const bag = (forest as unknown as { bag: Parameters<typeof buildTreeMaterial>[5] }).bag;

    const trunkMat = buildTreeMaterial(0, TREE_RESIDENT_CAP, 'trunk', tex, tex, bag);
    const foliageMat = buildTreeMaterial(0, TREE_RESIDENT_CAP, 'foliage', tex, tex, bag);
    const impostorMat = buildTreeMaterial(3, TREE_RESIDENT_CAP, 'impostor', tex, tex, bag);

    expect(trunkMat).toBeInstanceOf(TreeStandardNodeMaterial);
    expect(trunkMat.previousPositionNode).not.toBeNull();
    expect(foliageMat.previousPositionNode).not.toBeNull();
    expect(impostorMat.previousPositionNode).toBeNull();
    // Shadow-aware diffuse transmission replaces unshadowed emissiveNode to prevent Golden Hour neon leaf oversaturation
    expect(trunkMat.transmissionStrength).toBe(0);
    expect(foliageMat.transmissionStrength).toBeGreaterThan(0);
    expect(impostorMat.transmissionStrength).toBeGreaterThan(0);
    expect(foliageMat.emissiveNode).toBeNull();
    expect(impostorMat.emissiveNode).toBeNull();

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
    const handle = createGrassMaterial({
      templateBank: bank,
      instanceStorage: instStorage,
      sharedState: shared,
    });

    // First update initializes both current and previous time to avoid a frame-0 jump
    handle.update(1.25);
    expect(shared.params.x).toBeCloseTo(1.25, 6);
    expect(shared.motion.x).toBeCloseTo(1.25, 6);

    // Subsequent update advances current time while preserving previous frame time in motion.x
    handle.update(1.266);
    expect(shared.params.x).toBeCloseTo(1.266, 6);
    expect(shared.motion.x).toBeCloseTo(1.25, 6);

    handle.dispose();
    bank.geometry.dispose();
  });

  it('preserves rock physics metadata and enables staticWorldPrevious on re-binned rock materials', () => {
    const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const rockMat = createStaticRockMaterial(tex, tex, tex);
    expect(rockMat.staticWorldPrevious).toBe(true);

    const sparse = new SparseFoliageSystem();
    const placements = new Float32Array(2 * 8);
    // Species 4 = rock_moss_set_01_v1 (one near at 20m, one far at 300m)
    placements.set([10, 0, -10, 0.3, 1.1, 1.0, 4, 1], 0);
    placements.set([200, 5, -220, 1.2, 0.9, 1.05, 4, 2], 8);
    sparse.applyTerrainData({ sparseFoliage: placements, sparseCount: 2 });

    const rocks = sparse.getRockMetadata();
    expect(rocks).toHaveLength(2);
    expect(rocks[0]?.position).toEqual([10, 0, -10]);
    expect(rocks[1]?.position).toEqual([200, 5, -220]);

    rockMat.dispose();
    tex.dispose();
    sparse.dispose();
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
    const uWind = { value: new THREE.Vector4(1, 0, 0.4, 1) } as unknown as THREE.UniformNode<
      'vec4',
      THREE.Vector4
    >;
    const uTime = { value: 0 } as unknown as THREE.UniformNode<'float', number>;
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
    // Tree 0: close in front (z = -22, variant 1) -> transitions from initial LOD 3 to LOD 0 (cross-fade emits 2 slots!)
    treeData.set([0, 0, -22, 0.2, 1.0, 1.0, 1, 100], 0);
    // Tree 1: far in front (z = -700, variant 4) -> stays at LOD 3 (single slot, dither = 31)
    treeData.set([5, 0, -700, 0.8, 1.0, 1.0, 4, 200], 8);
    // Tree 2: behind camera (z = +80, variant 2) -> culled from main frustum, but inside ortho shadow cascade 0
    treeData.set([0, 0, 80, 0.0, 1.0, 1.0, 2, 300], 16);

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

    // Tree 0 emits 2 main cross-fade slots (v1 lod0 incoming + v1 lod3 outgoing) + 1 shadow slot (3);
    // Tree 1 emits 1 main slot (v4 lod3) (1); Tree 2 emits 0 main slots + 1 shadow slot (1) => 5 slots total.
    expect(total).toBe(5);
    expect(culler.bucketCounts[1 * 4 + 0]).toBe(1);
    expect(culler.bucketCounts[1 * 4 + 3]).toBe(1);
    expect(culler.bucketCounts[4 * 4 + 3]).toBe(1);
    expect(culler.bucketCounts[24 + 1]).toBe(1);
    expect(culler.bucketCounts[24 + 2]).toBe(1);

    // Verify incoming vs outgoing dither values for cross-fading Tree 0
    const offIncoming = culler.bucketOffsets[1 * 4 + 0]!;
    const offOutgoing = culler.bucketOffsets[1 * 4 + 3]!;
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
});

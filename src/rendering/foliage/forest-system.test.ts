import { describe, expect, it } from 'vite-plus/test';
import * as THREE from 'three/webgpu';
import {
  ForestSystem,
  TREE_LOD_COUNT,
  TREE_RESIDENT_CAP,
  TREE_VARIANT_COUNT,
  selectTreeLodCpu,
} from './forest-system';
import { buildGrassTemplateBank } from './meadow-tuft-geo';
import { createGrassMaterial, createGrassSharedUniformState } from './grass-material';
import { SparseFoliageSystem } from './sparse-foliage';
import { createStaticRockMaterial } from './sparse-foliage-material';
import { buildTreeMaterial, TreeStandardNodeMaterial } from './tree-material';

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
});

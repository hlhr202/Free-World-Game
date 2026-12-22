import { afterEach, describe, expect, it } from 'vite-plus/test';
import {
  COLLISION_GROUPS,
  PhysicsWorld,
  WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M,
  clampWorldBoundaryHalfExtentM,
  computeTrunkPoolDiff,
  makeInteractionGroups,
  transposeHeightsRowMajorToRapierColMajor,
} from './physics-world';

function requireDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

describe('physics-world pure helpers & collision groups', () => {
  it('packs 16-bit membership and filter into Rapier InteractionGroups', () => {
    const groups = makeInteractionGroups(
      COLLISION_GROUPS.PLAYER,
      COLLISION_GROUPS.TERRAIN | COLLISION_GROUPS.STATIC_ENV,
    );
    expect(groups >>> 16).toBe(COLLISION_GROUPS.PLAYER);
    expect(groups & 0xffff).toBe(COLLISION_GROUPS.TERRAIN | COLLISION_GROUPS.STATIC_ENV);
    expect(COLLISION_GROUPS.PROJECTILE_QUERY).toBe(
      COLLISION_GROUPS.TERRAIN |
        COLLISION_GROUPS.STATIC_ENV |
        COLLISION_GROUPS.TREE_TRUNK |
        COLLISION_GROUPS.ENEMY,
    );
    expect(COLLISION_GROUPS.CAMERA_QUERY).toBe(
      COLLISION_GROUPS.TERRAIN | COLLISION_GROUPS.STATIC_ENV | COLLISION_GROUPS.TREE_TRUNK,
    );
  });

  it('transposes row-major heights[z * samplesX + x] to column-major [z + x * samplesZ]', () => {
    const samplesX = 3;
    const samplesZ = 4;
    const rowMajor = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const colMajor = transposeHeightsRowMajorToRapierColMajor(rowMajor, samplesX, samplesZ);
    for (let z = 0; z < samplesZ; z++) {
      for (let x = 0; x < samplesX; x++) {
        expect(colMajor[z + x * samplesZ]).toBe(rowMajor[z * samplesX + x]);
      }
    }
  });

  it('enforces 20m/28m hysteresis, 64-slot cap, and 8-mutation/frame budget in computeTrunkPoolDiff', () => {
    const trees = new Float32Array(75 * 8);
    for (let i = 0; i < 60; i++) {
      const dist = 1 + (i / 60) * 18;
      trees[i * 8] = dist;
      trees[i * 8 + 1] = 0;
      trees[i * 8 + 2] = 0;
    }
    trees[60 * 8] = 20.5;
    trees[61 * 8] = 27.5;
    trees[62 * 8] = 28.5;
    for (let i = 63; i < 75; i++) {
      trees[i * 8] = 40 + i;
    }

    const active = new Set<number>([60, 61, 62]);
    const diff = computeTrunkPoolDiff({ x: 0, y: 0, z: 0 }, trees, 75, active, 20, 28, 64, 8);

    expect(diff.removeIndices).toEqual([62]);
    expect(diff.desiredIndices).toContain(60);
    expect(diff.desiredIndices).toContain(61);
    expect(diff.desiredIndices).not.toContain(62);
    expect(diff.desiredIndices).toHaveLength(62);
    expect(diff.removeIndices.length + diff.addIndices.length).toBe(8);
    expect(diff.addIndices).toEqual([0, 1, 2, 3, 4, 5, 6]);

    const denseTrees = new Float32Array(80 * 8);
    for (let i = 0; i < 80; i++) {
      denseTrees[i * 8] = 1 + i * 0.2;
    }
    const cappedDiff = computeTrunkPoolDiff(
      { x: 0, y: 0, z: 0 },
      denseTrees,
      80,
      [],
      20,
      28,
      64,
      8,
    );
    expect(cappedDiff.desiredIndices).toHaveLength(64);
    expect(cappedDiff.addIndices).toHaveLength(8);
  });

  it('clamps air-wall half-extent dynamically from terrain domain half-extent minus 8m', () => {
    expect(WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M).toBe(1248.0);
    expect(clampWorldBoundaryHalfExtentM(1248.0, 1280.0)).toBe(1248.0);
    expect(clampWorldBoundaryHalfExtentM(1400.0, 1280.0)).toBe(1272.0);
    expect(clampWorldBoundaryHalfExtentM(1200.0, 800.0)).toBe(792.0);
    expect(clampWorldBoundaryHalfExtentM(1900.0, 2048.0)).toBe(1900.0);
    expect(clampWorldBoundaryHalfExtentM(2200.0, 2048.0)).toBe(2040.0);
    expect(clampWorldBoundaryHalfExtentM(4.0, 1280.0)).toBe(16.0);
  });
});

describe('PhysicsWorld Rapier3D integration', () => {
  const worlds: PhysicsWorld[] = [];

  afterEach(() => {
    while (worlds.length > 0) {
      worlds.pop()?.dispose();
    }
  });

  async function createWorld(): Promise<PhysicsWorld> {
    const pw = await PhysicsWorld.create();
    worlds.push(pw);
    return pw;
  }

  it('matches Rapier3D heightfield world (x, z) to worker row-major height at asymmetric coordinates', async () => {
    const pw = await createWorld();
    const samplesX = 33;
    const samplesZ = 33;
    const extentX = 32;
    const extentZ = 32;
    const heights = new Float32Array(samplesX * samplesZ);

    const originX = -extentX / 2;
    const originZ = -extentZ / 2;
    for (let z = 0; z < samplesZ; z++) {
      const wz = originZ + (extentZ * z) / (samplesZ - 1);
      for (let x = 0; x < samplesX; x++) {
        const wx = originX + (extentX * x) / (samplesX - 1);
        heights[z * samplesX + x] = 0.25 * wx + 0.75 * wz + 10.0;
      }
    }

    pw.setTerrainHeightfield(heights, samplesX, samplesZ, extentX, extentZ);

    const probes: Array<[number, number]> = [
      [10, -4],
      [-4, 10],
      [7, 11],
      [-12, -6],
    ];
    for (const [wx, wz] of probes) {
      const expectedY = 0.25 * wx + 0.75 * wz + 10.0;
      const hit = requireDefined(
        pw.castRay([wx, 100, wz], [0, -1, 0], 200, COLLISION_GROUPS.TERRAIN),
        'terrain ray hit',
      );
      expect(hit.point.y).toBeCloseTo(expectedY, 3);
      expect(hit.staticId).toBe('terrain');
    }
  });

  it('blocks castRay and castSphere projectiles against walls, trunks, and enemies while ignoring sensors', async () => {
    const pw = await createWorld();
    pw.registerStaticCollider('rock_wall', {
      kind: 'cuboid',
      halfExtents: [2, 2, 0.5],
      position: [0, 2, -10],
    });
    pw.registerStaticCollider(
      'encounter_trigger',
      {
        kind: 'cuboid',
        halfExtents: [8, 3, 8],
        position: [0, 0, -4],
        isSensor: true,
      },
      COLLISION_GROUPS.TRIGGER,
    );
    const enemyHandle = pw.registerEnemyCollider('skeleton_1', [5, 1, -6], 0.45, 0.6);

    const wallRay = requireDefined(
      pw.castRay([0, 2, 0], [0, 0, -1], 25, COLLISION_GROUPS.PROJECTILE_QUERY),
      'wall ray hit',
    );
    expect(wallRay.staticId).toBe('rock_wall');
    expect(wallRay.distance).toBeCloseTo(9.5, 3);

    const wallSphere = requireDefined(
      pw.castSphere([0, 2, 0], 0.25, [0, 0, -1], 25, COLLISION_GROUPS.CAMERA_QUERY),
      'wall sphere hit',
    );
    expect(wallSphere.staticId).toBe('rock_wall');
    expect(wallSphere.distance).toBeCloseTo(9.25, 3);

    const enemyHit = requireDefined(
      pw.castSphere([5, 1, 0], 0.15, [0, 0, -1], 15, COLLISION_GROUPS.PROJECTILE_QUERY),
      'enemy sphere hit',
    );
    expect(enemyHit.handle).toBe(enemyHandle);
    expect(enemyHit.enemyId).toBe('skeleton_1');
    expect(pw.getEnemyIdForCollider(enemyHandle)).toBe('skeleton_1');

    const camIgnoresEnemy = pw.castSphere(
      [5, 1, 0],
      0.25,
      [0, 0, -1],
      15,
      COLLISION_GROUPS.CAMERA_QUERY,
    );
    expect(camIgnoresEnemy).toBeNull();

    pw.updateKinematicCollider(enemyHandle, [5, 1, -12]);
    const movedHit = pw.castRay([5, 1, 0], [0, 0, -1], 10, COLLISION_GROUPS.PROJECTILE_QUERY);
    expect(movedHit).toBeNull();
    const movedHitLong = pw.castRay([5, 1, 0], [0, 0, -1], 15, COLLISION_GROUPS.PROJECTILE_QUERY);
    expect(movedHitLong?.enemyId).toBe('skeleton_1');
  });

  it('syncs near-field tree trunks at <= 8/frame and blocks projectiles with TREE_TRUNK', async () => {
    const pw = await createWorld();
    const treeCount = 12;
    const trees = new Float32Array(treeCount * 8);
    for (let i = 0; i < treeCount; i++) {
      trees[i * 8] = 3 + i * 1.2;
      trees[i * 8 + 1] = 0;
      trees[i * 8 + 2] = 0;
      trees[i * 8 + 4] = 1.0;
      trees[i * 8 + 5] = 1.0;
      trees[i * 8 + 6] = 0;
    }

    pw.syncTreeTrunkPool({ x: 0, y: 0, z: 0 }, trees, treeCount);
    expect(pw.getActiveTreeColliderCount()).toBe(8);

    pw.syncTreeTrunkPool({ x: 0, y: 0, z: 0 }, trees, treeCount);
    expect(pw.getActiveTreeColliderCount()).toBe(12);

    const trunkHit = requireDefined(
      pw.castRay([3, 1.2, -5], [0, 0, 1], 10, COLLISION_GROUPS.PROJECTILE_QUERY),
      'tree trunk hit',
    );
    expect(trunkHit.staticId).toBe('tree_trunk_0');
  });

  it('blocks KinematicCharacterController movement against static walls and returns debug wireframes', async () => {
    const pw = await createWorld();
    pw.registerStaticCollider(
      'floor',
      { kind: 'cuboid', halfExtents: [20, 0.5, 20], position: [0, -0.5, 0] },
      COLLISION_GROUPS.TERRAIN,
    );
    pw.registerStaticCollider('blocker_wall', {
      kind: 'cuboid',
      halfExtents: [4, 2, 0.5],
      position: [0, 1, 3],
    });

    const controller = pw.createCharacterController('player', [0, 1.0, 0], 0.35, 0.65);

    const groundStep = pw.moveCharacter(controller, { x: 0, y: -0.5, z: 0 }, 1 / 60);
    expect(groundStep.grounded).toBe(true);

    const blocked = pw.moveCharacter(controller, { x: 0, y: 0, z: 10 }, 1 / 60);
    expect(blocked.position.z).toBeLessThan(2.5);
    expect(blocked.appliedDelta.z).toBeLessThan(2.5);

    const wireframes = pw.getDebugWireframes();
    expect(wireframes.vertices.length).toBeGreaterThan(0);
    expect(wireframes.colors.length).toBeGreaterThan(0);
  });
});

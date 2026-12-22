import { afterEach, describe, expect, it } from 'vite-plus/test';
import { DEFAULT_TERRAIN_RECIPE_CATALOG } from '@free-world/shared';
import { TerrainSystem } from '../rendering/terrain/terrain-system';
import { buildTerrainWorkerPayload } from '../workers/terrain.worker';
import { COLLISION_GROUPS, PhysicsWorld } from './physics-world';
import { ProjectileManager } from '../gameplay/weapons/projectiles';
import { registerRockStaticColliders } from '../gameplay/world-props-builder';
import type { PhysicsQueryAdapter } from '../gameplay/weapons/weapon-types';

function evaluateAnalyticSlopeHeight(x: number, z: number): number {
  return 0.37 * x - 0.83 * z + 5.0;
}

describe('physics-world challenger probes', () => {
  const worlds: PhysicsWorld[] = [];

  afterEach(() => {
    while (worlds.length > 0) worlds.pop()?.dispose();
  });

  async function createWorld(): Promise<PhysicsWorld> {
    const pw = await PhysicsWorld.create();
    worlds.push(pw);
    return pw;
  }

  it('places a rotated slab collider at its mesh center with the long edge along world X', async () => {
    const world = await createWorld();
    registerRockStaticColliders(
      [
        {
          id: 'slab',
          position: [10, 2, -4],
          yawRadians: Math.PI / 2,
          scaleXZ: 2,
          scaleY: 2,
          variantIndex: 6,
          halfExtents: [1.74, 0.76, 3.84],
          boundingRadiusM: Math.hypot(1.74, 0.76, 3.84),
        },
      ],
      world,
      [],
    );
    const topAt = (x: number, z: number) =>
      world.castRay([x, 10, z], [0, -1, 0], 20, COLLISION_GROUPS.STATIC_ENV);
    expect(topAt(13.8, -4)?.point.y).toBeCloseTo(2.76, 3);
    expect(topAt(13.9, -4)).toBeNull();
    expect(topAt(10, -2.2)).toBeNull();
  });

  it('preserves (x, z) vs (z, x) orientation on non-square and 513x513 terrain heightfields', async () => {
    const pw = await createWorld();
    const sx = 41;
    const sz = 25;
    const ex = 80;
    const ez = 48;
    const h = new Float32Array(sx * sz);
    for (let z = 0; z < sz; z++) {
      const wz = -ez / 2 + (ez * z) / (sz - 1);
      for (let x = 0; x < sx; x++) {
        const wx = -ex / 2 + (ex * x) / (sx - 1);
        h[z * sx + x] = evaluateAnalyticSlopeHeight(wx, wz);
      }
    }
    pw.setTerrainHeightfield(h, sx, sz, ex, ez);

    for (const [x, z] of [
      [25.1, -10.1],
      [-10.1, 22.1],
      [32.1, 18.1],
      [-32.1, -18.1],
      [15.1, -15.1],
      [-15.1, 15.1],
    ] as const) {
      const hit = pw.castRay([x, 200, z], [0, -1, 0], 400, COLLISION_GROUPS.TERRAIN);
      if (!hit) throw new Error('Expected analytic terrain ray hit');
      expect(hit.point.y).toBeCloseTo(evaluateAnalyticSlopeHeight(x, z), 2);
    }

    const recipe = DEFAULT_TERRAIN_RECIPE_CATALOG.recipes['showcase/cdlod'];
    const payload = buildTerrainWorkerPayload({ requestId: 1, recipe });
    const ts = new TerrainSystem();
    ts.applyWorkerResponse(payload);
    pw.setTerrainHeightfield(
      payload.heights513,
      payload.domain.samplesX,
      payload.domain.samplesZ,
      payload.domain.extentX,
      payload.domain.extentZ,
    );
    for (const [x, z] of [
      [120.3, -45.7],
      [-45.7, 120.3],
      [450.2, 210.4],
      [210.4, 450.2],
      [-380.6, 175.2],
    ] as const) {
      const hit = pw.castRay([x, 600, z], [0, -1, 0], 1200, COLLISION_GROUPS.TERRAIN);
      if (!hit) throw new Error('Expected 513x513 terrain ray hit');
      expect(Math.abs(hit.point.y - ts.sampleHeightAt(x, z))).toBeLessThan(0.15);
    }
    ts.dispose();
  });

  it('catches high-speed (28 m/s * 0.033s) projectiles on 0.02m thin walls, rocks, and trunks', async () => {
    const pw = await createWorld();
    pw.registerStaticCollider('thin_wall', {
      kind: 'cuboid',
      halfExtents: [5, 3, 0.01],
      position: [0, 1.5, -5],
    });
    pw.registerStaticCollider('rock_1', {
      kind: 'cuboid',
      halfExtents: [0.8, 0.8, 0.8],
      position: [4, 0.8, -5],
    });
    const trees = new Float32Array(8);
    trees[0] = -4;
    trees[2] = -5;
    trees[4] = 1;
    trees[5] = 1;
    pw.syncTreeTrunkPool({ x: -4, y: 0, z: -5 }, trees, 1);

    const adapter: PhysicsQueryAdapter = {
      COLLISION_GROUPS,
      castRay: (o, d, m, f, ex) => pw.castRay(o, d, m, f, ex),
      castSphere: (o, r, d, m, f, ex) => pw.castSphere(o, r, d, m, f, ex),
      moveCharacter: (h, delta, dt) => pw.moveCharacter(h as never, delta, dt),
    };
    const pm = new ProjectileManager();

    for (let i = 0; i < 10; i++) {
      let hitWall = 0;
      pm.clear();
      pm.spawn(
        {
          kind: 'arrow_bow',
          ownerEntityId: 1,
          originX: 0,
          originY: 1.0,
          originZ: -4.2 - i * 0.08,
          dirX: 0,
          dirY: 0,
          dirZ: -1,
          speed: 28,
          damage: 25,
          radius: 0.15,
          gravity: 0,
          lifetime: 3,
        },
        false,
      );
      for (let s = 0; s < 3; s++) {
        pm.update(0.033, adapter, [], { onWorldImpact: () => hitWall++ });
      }
      expect(hitWall).toBe(1);
    }

    let rockHits = 0;
    let trunkHits = 0;
    pm.clear();
    pm.spawn(
      {
        kind: 'arrow_crossbow',
        ownerEntityId: 1,
        originX: 4,
        originY: 1,
        originZ: -3.5,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
        speed: 28,
        damage: 25,
        radius: 0.15,
        gravity: 0,
        lifetime: 3,
      },
      false,
    );
    for (let s = 0; s < 5; s++) pm.update(0.033, adapter, [], { onWorldImpact: () => rockHits++ });
    expect(rockHits).toBe(1);

    pm.clear();
    pm.spawn(
      {
        kind: 'arrow_bow',
        ownerEntityId: 1,
        originX: -4,
        originY: 1,
        originZ: -3.5,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
        speed: 28,
        damage: 25,
        radius: 0.15,
        gravity: 0,
        lifetime: 3,
      },
      false,
    );
    for (let s = 0; s < 5; s++) {
      pm.update(0.033, adapter, [], { onWorldImpact: () => trunkHits++ });
    }
    expect(trunkHits).toBe(1);
    pm.dispose();
  });

  it('prevents KinematicCharacterController penetration when slammed into corners and pillars', async () => {
    const pw = await createWorld();
    pw.registerStaticCollider(
      'floor',
      { kind: 'cuboid', halfExtents: [30, 0.5, 30], position: [0, -0.5, 0] },
      COLLISION_GROUPS.TERRAIN,
    );
    pw.registerStaticCollider('wall_x', {
      kind: 'cuboid',
      halfExtents: [0.5, 3, 5],
      position: [3, 1.5, 0],
    });
    pw.registerStaticCollider('wall_z', {
      kind: 'cuboid',
      halfExtents: [5, 3, 0.5],
      position: [0, 1.5, 3],
    });
    pw.registerStaticCollider('cyl_pillar', {
      kind: 'cylinder',
      radius: 0.8,
      halfHeight: 1.5,
      position: [-4, 1.5, -4],
    });

    const cc = pw.createCharacterController('player', [0, 0.92, 0], 0.35, 0.55);
    for (let i = 0; i < 60; i++) {
      const res = pw.moveCharacter(cc, { x: 0.5, y: -0.1, z: 0.5 }, 0.016);
      expect(res.position.x).toBeLessThanOrEqual(2.5 - 0.33);
      expect(res.position.z).toBeLessThanOrEqual(2.5 - 0.33);
    }

    pw.setCharacterPosition(cc, [-4, 0.92, 0]);
    for (let i = 0; i < 60; i++) {
      const res = pw.moveCharacter(cc, { x: 0.02, y: -0.1, z: -0.4 }, 0.016);
      expect(Math.hypot(res.position.x + 4, res.position.z + 4)).toBeGreaterThanOrEqual(1.13);
    }
  });

  it('bounds 64-slot trunk pool churn (<= 8 mutations/frame, 20m/28m hysteresis) under rapid teleports', async () => {
    const pw = await createWorld();
    const total = 200;
    const trees = new Float32Array(total * 8);
    for (let i = 0; i < 80; i++) {
      const a = (i / 80) * Math.PI * 2;
      const r = 2 + (i / 80) * 16;
      trees[i * 8] = Math.cos(a) * r;
      trees[i * 8 + 2] = Math.sin(a) * r;
      trees[i * 8 + 4] = 1;
      trees[i * 8 + 5] = 1;
    }
    for (let i = 80; i < 160; i++) {
      const j = i - 80;
      const a = (j / 80) * Math.PI * 2;
      const r = 2 + (j / 80) * 16;
      trees[i * 8] = 300 + Math.cos(a) * r;
      trees[i * 8 + 2] = 300 + Math.sin(a) * r;
      trees[i * 8 + 4] = 1;
      trees[i * 8 + 5] = 1;
    }
    for (let i = 160; i < 200; i++) {
      const j = i - 160;
      const a = (j / 40) * Math.PI * 2;
      const r = 20.5 + (j / 40) * 7.0;
      trees[i * 8] = Math.cos(a) * r;
      trees[i * 8 + 2] = Math.sin(a) * r;
      trees[i * 8 + 4] = 1;
      trees[i * 8 + 5] = 1;
    }

    const locations = [
      { x: 0, y: 0, z: 0 },
      { x: 300, y: 0, z: 300 },
      { x: -500, y: 0, z: -500 },
    ];
    for (let f = 0; f < 60; f++) {
      const prev = pw.getActiveTreeColliderCount();
      const loc = locations[Math.floor(f / 3) % locations.length] ?? { x: 0, y: 0, z: 0 };
      pw.syncTreeTrunkPool(loc, trees, total);
      const cur = pw.getActiveTreeColliderCount();
      expect(cur).toBeLessThanOrEqual(64);
      expect(Math.abs(cur - prev)).toBeLessThanOrEqual(8);
    }
    for (let f = 0; f < 20; f++) pw.syncTreeTrunkPool({ x: 0, y: 0, z: 0 }, trees, total);
    expect(pw.getActiveTreeColliderCount()).toBe(64);
    expect(pw.world.colliders.len()).toBe(64);
  });
});

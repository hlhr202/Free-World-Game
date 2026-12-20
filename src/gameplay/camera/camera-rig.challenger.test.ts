import { afterEach, describe, expect, it } from 'vite-plus/test';
import { DEFAULT_GAMEPLAY_CATALOG } from '../../data/gameplay';
import { DEFAULT_TERRAIN_RECIPE_CATALOG } from '../../data/terrain';
import { PhysicsWorld } from '../../physics/physics-world';
import { TerrainSystem } from '../../rendering/terrain/terrain-system';
import { buildTerrainWorkerPayload } from '../../workers/terrain.worker';
import { CameraRig } from './camera-rig';

const CAMERA_CONFIG = DEFAULT_GAMEPLAY_CATALOG.profiles.default!.camera;

describe('camera-rig challenger probes', () => {
  const worlds: PhysicsWorld[] = [];

  afterEach(() => {
    while (worlds.length > 0) worlds.pop()?.dispose();
  });

  async function createWorld(): Promise<PhysicsWorld> {
    const pw = await PhysicsWorld.create();
    worlds.push(pw);
    return pw;
  }

  it('never clips below real 513x513 terrain across mountain/valley sweeps without impulse', async () => {
    const pw = await createWorld();
    const recipe = DEFAULT_TERRAIN_RECIPE_CATALOG.recipes['showcase/cdlod']!;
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

    const rig = new CameraRig(CAMERA_CONFIG);
    for (const [px, pz] of [
      [0, 0],
      [200, 200],
      [-300, 350],
      [450, -250],
    ] as const) {
      const py = ts.sampleHeightAt(px, pz);
      for (let yawIdx = 0; yawIdx < 8; yawIdx++) {
        rig.yaw = (yawIdx * Math.PI) / 4;
        for (const [aiming, pitch] of [
          [false, 0.05],
          [false, 0.5],
          [true, -0.5],
        ] as const) {
          rig.pitch = pitch;
          rig.aimBlend = aiming ? 1 : 0;
          const res = rig.update({
            playerPosition: { x: px, y: py, z: pz },
            aiming,
            dt: 0.016,
            physics: pw,
          });
          expect(res.position.y).toBeGreaterThanOrEqual(
            ts.sampleHeightAt(res.position.x, res.position.z) - 0.01,
          );
        }
      }
    }
    ts.dispose();
  });

  it('REPRO: does not push camera past close obstacle when hit.distance < CAMERA_MIN_DISTANCE', async () => {
    const pw = await createWorld();
    // Wall front face at z = 0.35 (touching 0.35m player capsule); pivot at z = 0 -> hit.distance ~ 0.10m
    pw.registerStaticCollider('tight_wall', {
      kind: 'cuboid',
      halfExtents: [5, 5, 0.5],
      position: [0, 1, 0.85],
    });

    const rig = new CameraRig(CAMERA_CONFIG);
    rig.yaw = 0;
    rig.pitch = 0.05;
    const res = rig.update({
      playerPosition: { x: 0, y: 0, z: 0 },
      aiming: false,
      dt: 0.016,
      physics: pw,
    });
    expect(res.position.z).toBeLessThan(0.35);
  });

  it('REPRO: does not clip below sloped terrain or into walls when camera impulse shake is active', async () => {
    const pw = await createWorld();
    const sx = 65;
    const sz = 65;
    const h = new Float32Array(sx * sz);
    for (let z = 0; z < sz; z++) {
      const wz = -32 + (64 * z) / (sz - 1);
      for (let x = 0; x < sx; x++) h[z * sx + x] = wz;
    }
    pw.setTerrainHeightfield(h, sx, sz, 64, 64);

    const rig = new CameraRig(CAMERA_CONFIG);
    rig.yaw = 0;
    rig.pitch = 0.05;
    rig.triggerImpulse(0.6, 0.25, { x: 0, y: -1, z: 1 });
    const slopeRes = rig.update({
      playerPosition: { x: 0, y: 0, z: 0 },
      aiming: false,
      dt: 0.016,
      physics: pw,
    });
    expect(slopeRes.position.y).toBeGreaterThanOrEqual(slopeRes.position.z);

    const pwWall = await createWorld();
    pwWall.registerStaticCollider('back_wall', {
      kind: 'cuboid',
      halfExtents: [5, 5, 0.5],
      position: [0, 2, 2.5],
    });
    const rigWall = new CameraRig(CAMERA_CONFIG);
    rigWall.yaw = 0;
    rigWall.pitch = 0.2;
    rigWall.triggerImpulse(0.6, 0.25, { x: 0, y: 0, z: 1 });
    const wallRes = rigWall.update({
      playerPosition: { x: 0, y: 0, z: 0 },
      aiming: false,
      dt: 0.016,
      physics: pwWall,
    });
    expect(wallRes.position.z).toBeLessThan(2.0);
  });
});

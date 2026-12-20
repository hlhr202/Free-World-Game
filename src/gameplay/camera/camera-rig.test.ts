import { afterEach, describe, expect, it } from 'vite-plus/test';
import { DEFAULT_GAMEPLAY_CATALOG } from '../../data/gameplay';
import { COLLISION_GROUPS, PhysicsWorld } from '../../physics/physics-world';
import {
  CAMERA_MIN_DISTANCE,
  CameraRig,
  aimFocusPoint,
  computeAimCameraPosition,
  computeOrbitPosition,
  evaluateCameraRigMath,
} from './camera-rig';

const CAMERA_CONFIG = DEFAULT_GAMEPLAY_CATALOG.profiles.default!.camera;

describe('camera-rig pure math', () => {
  it('blends smoothly between Orbit and OTS Aim using 1 - exp(-blendRate * dt)', () => {
    const playerPosition = { x: 2, y: 0, z: -4 };
    const yaw = 0.5;
    const pitch = 0.3;

    const restOrbit = evaluateCameraRigMath({
      playerPosition,
      yaw,
      pitch,
      aiming: false,
      aimBlend: 0,
      dt: 1 / 60,
      config: CAMERA_CONFIG,
    });
    const expectedOrbit = computeOrbitPosition(
      playerPosition,
      yaw,
      pitch,
      CAMERA_CONFIG.orbit.distance,
    );
    expect(restOrbit.aimBlend).toBe(0);
    expect(restOrbit.position.x).toBeCloseTo(expectedOrbit.x, 5);
    expect(restOrbit.position.y).toBeCloseTo(expectedOrbit.y, 5);
    expect(restOrbit.position.z).toBeCloseTo(expectedOrbit.z, 5);

    // Step into OTS Aim over 1.5s
    let blend = 0;
    let res = restOrbit;
    for (let i = 0; i < 90; i++) {
      res = evaluateCameraRigMath({
        playerPosition,
        yaw,
        pitch,
        aiming: true,
        aimBlend: blend,
        dt: 1 / 60,
        config: CAMERA_CONFIG,
      });
      expect(res.aimBlend).toBeGreaterThan(blend);
      blend = res.aimBlend;
    }
    expect(blend).toBeGreaterThan(0.999);

    const expectedAim = computeAimCameraPosition(playerPosition, yaw, pitch, CAMERA_CONFIG.aim);
    const expectedFocus = aimFocusPoint(playerPosition, yaw, pitch, CAMERA_CONFIG.aim);
    expect(res.position.x).toBeCloseTo(expectedAim.x, 3);
    expect(res.position.y).toBeCloseTo(expectedAim.y, 3);
    expect(res.position.z).toBeCloseTo(expectedAim.z, 3);
    expect(res.lookTarget.x).toBeCloseTo(expectedFocus.x, 2);
    expect(res.lookTarget.y).toBeCloseTo(expectedFocus.y, 2);
    expect(res.lookTarget.z).toBeCloseTo(expectedFocus.z, 2);

    // Release aim and verify smooth return toward orbit
    const releasing = evaluateCameraRigMath({
      playerPosition,
      yaw,
      pitch,
      aiming: false,
      aimBlend: blend,
      dt: 0.1,
      config: CAMERA_CONFIG,
    });
    expect(releasing.aimBlend).toBeLessThan(blend);
    expect(releasing.aimBlend).toBeGreaterThan(0);
  });

  it('pulls spring arm inward on collision without pushing past close obstacles', () => {
    const playerPosition = { x: 0, y: 0, z: 0 };

    const wallHit = evaluateCameraRigMath({
      playerPosition,
      yaw: 0,
      pitch: 0.4,
      aiming: false,
      aimBlend: 0,
      dt: 1 / 60,
      config: CAMERA_CONFIG,
      springArmCast: () => ({ distance: 3.5 }),
    });
    expect(wallHit.springArmPulledBack).toBe(true);
    expect(wallHit.springArmDistance).toBeCloseTo(3.4, 5);

    const closeHit = evaluateCameraRigMath({
      playerPosition,
      yaw: 0,
      pitch: 0.4,
      aiming: false,
      aimBlend: 0,
      dt: 1 / 60,
      config: CAMERA_CONFIG,
      springArmCast: () => ({ distance: 0.2 }),
    });
    expect(closeHit.springArmPulledBack).toBe(true);
    expect(closeHit.springArmDistance).toBeCloseTo(0.1, 5);
    expect(closeHit.springArmDistance).toBeLessThan(CAMERA_MIN_DISTANCE);
  });

  it('decays camera impulse shake linearly to zero over duration', () => {
    const baseInput = {
      playerPosition: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0.5,
      aiming: false,
      aimBlend: 0,
      dt: 0.1,
      config: CAMERA_CONFIG,
    };

    const step1 = evaluateCameraRigMath({
      ...baseInput,
      impulse: { direction: { x: 1, y: 0, z: 0 }, magnitude: 0.6, duration: 0.25, remaining: 0.25 },
    });
    expect(step1.shakeOffset.x).toBeCloseTo(0.6 * (0.15 / 0.25), 5);
    expect(step1.nextImpulse?.remaining).toBeCloseTo(0.15, 5);

    const step2 = evaluateCameraRigMath({
      ...baseInput,
      impulse: step1.nextImpulse,
    });
    expect(step2.shakeOffset.x).toBeCloseTo(0.6 * (0.05 / 0.25), 5);
    expect(step2.shakeOffset.x).toBeLessThan(step1.shakeOffset.x);

    const step3 = evaluateCameraRigMath({
      ...baseInput,
      impulse: step2.nextImpulse,
    });
    expect(step3.shakeOffset.x).toBe(0);
    expect(step3.nextImpulse).toBeNull();
  });
});

describe('CameraRig with Rapier3D PhysicsWorld', () => {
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

  it('clamps asymmetric mouse pitch for Orbit vs OTS Aim', () => {
    const rig = new CameraRig(CAMERA_CONFIG);
    const startYaw = rig.yaw;
    rig.applyMouseDelta(100, 10000, false);
    expect(rig.yaw).toBeCloseTo(startYaw - 100 * CAMERA_CONFIG.orbit.sensitivity[0], 6);
    expect(rig.pitch).toBe(CAMERA_CONFIG.orbit.pitchMax);

    rig.applyMouseDelta(0, -10000, false);
    expect(rig.pitch).toBe(CAMERA_CONFIG.orbit.pitchMin);

    rig.applyMouseDelta(0, -10000, true);
    expect(rig.pitch).toBe(CAMERA_CONFIG.aim.pitchMin);
  });

  it('prevents camera clipping through terrain/walls and resolves OTS 25m convergence point', async () => {
    const pw = await createWorld();
    // Place a tall wall behind the player at z = +4 (yaw=0 places orbit camera behind on +Z)
    pw.registerStaticCollider(
      'back_wall',
      { kind: 'cuboid', halfExtents: [10, 10, 0.5], position: [0, 5, 4] },
      COLLISION_GROUPS.STATIC_ENV,
    );
    // Place a target wall 12m ahead on -Z
    pw.registerStaticCollider(
      'front_target',
      { kind: 'cuboid', halfExtents: [5, 5, 0.5], position: [0, 2, -12] },
      COLLISION_GROUPS.STATIC_ENV,
    );

    const rig = new CameraRig(CAMERA_CONFIG);
    rig.yaw = 0;
    rig.pitch = 0.2;
    rig.triggerImpulse(0.5, 0.2, { x: 1, z: 0 });

    const orbitResult = rig.update({
      playerPosition: { x: 0, y: 0, z: 0 },
      aiming: false,
      dt: 1 / 60,
      physics: pw,
    });
    expect(orbitResult.springArmPulledBack).toBe(true);
    // Wall front face is at z = 3.5; sphere radius 0.25 + skin 0.1 keeps camera safely in front of wall
    expect(orbitResult.position.z).toBeLessThan(3.5);

    // Switch to OTS Aim facing -Z toward front_target at z = -11.5
    rig.clearImpulse();
    for (let i = 0; i < 60; i++) {
      rig.update({
        playerPosition: { x: 0, y: 0, z: 0 },
        aiming: true,
        dt: 1 / 60,
        physics: pw,
      });
    }

    const convergence = rig.getAimConvergencePoint(pw);
    expect(convergence.z).toBeCloseTo(-11.5, 2);

    // Looking up into open sky (no collider within 25m) returns 25m ray endpoint
    rig.pitch = -0.8;
    rig.update({
      playerPosition: { x: 0, y: 0, z: 0 },
      aiming: true,
      dt: 1 / 60,
      physics: pw,
    });
    const openSkyPoint = rig.getAimConvergencePoint(pw);
    const distFromCam = Math.hypot(
      openSkyPoint.x - rig.position.x,
      openSkyPoint.y - rig.position.y,
      openSkyPoint.z - rig.position.z,
    );
    expect(distFromCam).toBeCloseTo(CAMERA_CONFIG.aim.convergenceDistance, 3);
  });
});

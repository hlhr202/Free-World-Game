import { AnimationClip, Group, NumberKeyframeTrack, PerspectiveCamera, Scene } from 'three/webgpu';
import { createDocumentStore, DEFAULT_GAMEPLAY_CATALOG } from '@free-world/shared';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { GltfAssetLoader } from '../../core/asset-registry';
import {
  InputManager,
  type InputDocumentLike,
  type InputTargetLike,
  type InputWindowLike,
} from '../../core/input';
import {
  COLLISION_GROUPS,
  PhysicsWorld,
  WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M,
} from '../../physics/physics-world';
import type { HudElementLike } from '../../ui/hud';
import {
  CAMERA_WATER_SURFACE_CLEARANCE_M,
  CameraRig,
  evaluateCameraRigMath,
} from '../camera/camera-rig';
import { EnemySystem } from '../enemies/enemy-system';
import { GameplaySession, type GameplayTickMetrics } from '../gameplay-session';
import {
  createPhysicsQueryAdapter,
  PLAYER_CAPSULE,
  type GameplaySessionCanvasLike,
} from '../gameplay-session-views';
import { KayKitRig, type LoadedKayKitWeaponBank } from '../player/kaykit-rig';
import {
  applyShoreReturnRescue,
  computeArchimedesBuoyancyAccelY,
  computeWadeSpeedScale,
  createInitialPlayerFsmState,
  DEFAULT_LOCOMOTION_CONFIG,
  DEFAULT_PLAYER_COMBAT_CORE,
  SHORE_RETURN_EXHAUSTION_DURATION_SEC,
  SHORE_RETURN_FORD_PLUNGE_DURATION_SEC,
  SWIM_EQUILIBRIUM_IMMERSION_M,
  tickPlayerFsm,
} from '../player/locomotion-fsm';
import { PlayerController, SHORE_RETURN_EXHAUSTION_TOAST } from '../player/player-controller';
import { ProjectileManager } from '../weapons/projectiles';
import {
  createWaterSampleResult,
  WATER_NO_SURFACE_SENTINEL_M,
  WaterQueryService,
  type WaterQueryFieldData,
} from './water-query';
import { MAX_WATER_SPLASH_PARTICLES, WaterSplashSystem } from './water-splash-system';

function buildUniformWaterField(options: {
  samplesX?: number;
  samplesZ?: number;
  originX?: number;
  originZ?: number;
  extentX?: number;
  extentZ?: number;
  bedHeightAt?: (x: number, z: number) => number;
  surfaceHeightAt?: (x: number, z: number) => number;
  flowAt?: (x: number, z: number) => [number, number];
  shoreDistAt?: (x: number, z: number) => number;
}): WaterQueryFieldData {
  const samplesX = options.samplesX ?? 33;
  const samplesZ = options.samplesZ ?? 33;
  const originX = options.originX ?? -32;
  const originZ = options.originZ ?? -32;
  const extentX = options.extentX ?? 64;
  const extentZ = options.extentZ ?? 64;
  const heights513 = new Float32Array(samplesX * samplesZ);
  const waterField513 = new Float32Array(samplesX * samplesZ * 4);

  for (let z = 0; z < samplesZ; z++) {
    const wz = originZ + (extentZ * z) / (samplesZ - 1);
    for (let x = 0; x < samplesX; x++) {
      const wx = originX + (extentX * x) / (samplesX - 1);
      const idx = z * samplesX + x;
      const bedY = options.bedHeightAt ? options.bedHeightAt(wx, wz) : 0;
      const surfY = options.surfaceHeightAt
        ? options.surfaceHeightAt(wx, wz)
        : WATER_NO_SURFACE_SENTINEL_M;
      const [fx, fz] = options.flowAt ? options.flowAt(wx, wz) : [0, 0];
      const shoreDist = options.shoreDistAt ? options.shoreDistAt(wx, wz) : surfY > bedY ? -10 : 10;
      heights513[idx] = bedY;
      waterField513[idx * 4] = fx;
      waterField513[idx * 4 + 1] = fz;
      waterField513[idx * 4 + 2] = surfY;
      waterField513[idx * 4 + 3] = shoreDist;
    }
  }
  return {
    waterField513,
    heights513,
    samplesX,
    samplesZ,
    originX,
    originZ,
    extentX,
    extentZ,
  };
}

class MockDomNode
  implements
    HudElementLike<MockDomNode>,
    InputWindowLike,
    InputTargetLike,
    GameplaySessionCanvasLike
{
  readonly tagName: string;
  readonly dataset: Record<string, string | undefined> = {};
  readonly style = { display: '', width: '', left: '', top: '', opacity: '' };
  readonly children: MockDomNode[] = [];
  parentElement: MockDomNode | null = null;
  textContent: string | null = '';
  clientWidth = 1280;
  clientHeight = 720;
  private classSet = new Set<string>();
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();

  readonly classList = {
    add: (...tokens: string[]) => tokens.forEach((t) => t && this.classSet.add(t)),
    remove: (...tokens: string[]) => tokens.forEach((t) => this.classSet.delete(t)),
    toggle: (token: string, force?: boolean) => {
      const next = force ?? !this.classSet.has(token);
      if (next) this.classSet.add(token);
      else this.classSet.delete(token);
      return next;
    },
    contains: (token: string) => this.classSet.has(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  get className(): string {
    return [...this.classSet].join(' ');
  }
  set className(value: string) {
    this.classSet = new Set(value.split(/\s+/).filter(Boolean));
  }
  append(...nodes: MockDomNode[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      if (!this.children.includes(node)) this.children.push(node);
    }
  }
  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  addEventListener(event: string, fn: (payload: never) => void): void {
    const bucket = this.listeners.get(event) ?? new Set();
    bucket.add(fn as (payload: unknown) => void);
    this.listeners.set(event, bucket);
  }
  removeEventListener(event: string, fn: (payload: never) => void): void {
    this.listeners.get(event)?.delete(fn as (payload: unknown) => void);
  }
  emit(event: string, payload?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }
}

class MockDocument extends MockDomNode implements InputDocumentLike {
  activeElement: unknown = null;
  pointerLockElement: unknown = null;
  constructor() {
    super('document');
  }
}

function makeDryForwardInput(overrides: Partial<Parameters<typeof tickPlayerFsm>[1]> = {}) {
  return {
    moveForward: 1,
    moveRight: 0,
    cameraYaw: 0,
    jumpPressed: false,
    jumpReleased: false,
    dodgePressed: false,
    ...overrides,
  };
}

function makeWaterCtx(
  submergedDepthM: number,
  extra: Partial<NonNullable<Parameters<typeof tickPlayerFsm>[1]['water']>> = {},
) {
  return {
    hasWater: true,
    surfaceY: submergedDepthM,
    bedY: 0,
    submergedDepthM,
    flowVx: 0,
    flowVz: 0,
    sprintHeld: false,
    ...extra,
  };
}

function createSyntheticKayKitRig(): KayKitRig {
  const root = new Group();
  root.name = 'SyntheticKnight';
  const chest = new Group();
  chest.name = 'chest';
  const head = new Group();
  head.name = 'head';
  const handR = new Group();
  handR.name = 'handslot.r';
  const handL = new Group();
  handL.name = 'handslot.l';
  chest.add(head, handR, handL);
  root.add(chest);

  const clipNames = [
    'Idle_A',
    'Walking_A',
    'Jump_Idle',
    'Crawling',
    'Hit_A',
    'Death_A',
    'Dodge_Forward',
    'Melee_1H_Attack_Chop',
  ];
  const clips = new Map<string, AnimationClip>();
  for (const name of clipNames) {
    const track = new NumberKeyframeTrack('.position[y]', [0, 1], [0, 0]);
    clips.set(name, new AnimationClip(name, 1.0, [track]));
  }

  const swordScene = new Group();
  swordScene.name = 'SyntheticSword';
  const scenes = new Map<string, Group>();
  const defaultSwordUri =
    DEFAULT_GAMEPLAY_CATALOG.profiles.default.weaponArchetypes.one_hand_melee.meshes.mainHand;
  if (defaultSwordUri) scenes.set(defaultSwordUri, swordScene);
  const bank: LoadedKayKitWeaponBank = { scenes, arrowBow: null, arrowCrossbow: null };

  return new KayKitRig(root, clips, bank, false);
}

describe('WorldBoundaryAirWall & Rapier character snap control', () => {
  const worlds: PhysicsWorld[] = [];

  afterEach(() => {
    while (worlds.length > 0) worlds.pop()?.dispose();
  });

  it('builds 4 static boundary walls blocking players and projectiles and supports dynamic updates', async () => {
    const pw = await PhysicsWorld.create();
    worlds.push(pw);

    pw.syncWorldBoundaryAirWall({ enabled: true });
    expect(pw.getWorldBoundaryAirWallState()).toEqual({
      enabled: true,
      halfExtentM: WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M,
      colliderCount: 4,
    });

    const probeOriginM = WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M - 14.0;
    const eastHit = pw.castRay(
      [probeOriginM, 0, 0],
      [1, 0, 0],
      40,
      COLLISION_GROUPS.PROJECTILE_QUERY,
    );
    expect(eastHit?.staticId).toBe('world_boundary_air_wall_east');
    expect(eastHit?.point.x).toBeCloseTo(WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M, 2);

    const westLowHit = pw.castRay(
      [-probeOriginM, -140, 0],
      [-1, 0, 0],
      40,
      COLLISION_GROUPS.PROJECTILE_QUERY,
    );
    expect(westLowHit?.staticId).toBe('world_boundary_air_wall_west');

    const northHighHit = pw.castRay(
      [0, 380, -probeOriginM],
      [0, 0, -1],
      40,
      COLLISION_GROUPS.PROJECTILE_QUERY,
    );
    expect(northHighHit?.staticId).toBe('world_boundary_air_wall_north');

    pw.syncWorldBoundaryAirWall({ enabled: true, airWallHalfExtentM: 200 });
    expect(pw.getWorldBoundaryAirWallState().halfExtentM).toBe(200);
    const charHandle = pw.createCharacterController('swimmer', [195, 2, 0], 0.35, 0.55);
    const blockedMove = pw.moveCharacter(charHandle, { x: 25, y: 0, z: 0 }, 1 / 60);
    expect(blockedMove.position.x).toBeLessThan(200);

    pw.setCharacterSnapToGround(charHandle, null);
    pw.setCharacterSnapToGround(charHandle, 0.35);

    pw.syncWorldBoundaryAirWall({ enabled: false });
    expect(pw.getWorldBoundaryAirWallState().colliderCount).toBe(0);
    const unblockedRay = pw.castRay([195, 2, 0], [1, 0, 0], 25, COLLISION_GROUPS.PROJECTILE_QUERY);
    expect(unblockedRay).toBeNull();
  });
});

describe('WaterQueryService & WaterSplashSystem', () => {
  it('evaluates zero-alloc bilinear hydrology, analytic open-water swell, slope, and ripple queue', () => {
    const query = new WaterQueryService();
    query.setOceanConfig({ enabled: true, seaLevelM: -28.0, waveAmplitudeScale: 1.0 });
    query.setWindState({ dirX: 1, dirZ: 0, speedMps: 6.0, waveAmplitudeM: 0.25 });
    query.setFieldData(
      buildUniformWaterField({
        bedHeightAt: (x) => (x < 0 ? -4.0 : x * 0.5),
        surfaceHeightAt: (x) => (x < 4 ? 0.0 : WATER_NO_SURFACE_SENTINEL_M),
        flowAt: () => [1.5, -0.5],
        shoreDistAt: (x) => x,
      }),
    );

    const out = createWaterSampleResult();
    const deepT0 = query.sampleWaterAt(-24, 0, 0, out);
    expect(deepT0).toBe(out);
    expect(deepT0.hasWater).toBe(true);
    expect(deepT0.flowVx).toBeCloseTo(1.5, 4);
    expect(deepT0.flowVz).toBeCloseTo(-0.5, 4);
    const surfT0 = deepT0.surfaceY;

    query.sampleWaterAt(-24, 0, 2.5, out);
    expect(Math.abs(out.surfaceY - surfT0)).toBeGreaterThan(0.02);

    query.sampleWaterAt(16, 0, 0, out);
    expect(out.hasWater).toBe(false);
    expect(out.waterDepthM).toBe(0);

    const slopeRad = query.sampleTerrainSlopeRad(10, 0);
    expect(slopeRad).toBeCloseTo(Math.atan(0.5), 2);

    query.sampleWaterAt(-100, 0, 0, out);
    expect(out.hasWater).toBe(true);
    expect(out.surfaceY).toBeCloseTo(-28.0, 0);

    query.setOceanConfig({ enabled: false, seaLevelM: -28.0, waveAmplitudeScale: 1.0 });
    query.sampleWaterAt(-100, 0, 0, out);
    expect(out.hasWater).toBe(false);

    query.emitRippleImpulse({
      worldX: 1,
      worldZ: 2,
      radiusM: 0.5,
      strength: 0.6,
      velocityX: 0.2,
      velocityZ: -0.1,
    });
    expect(query.getPendingRippleImpulseCount()).toBe(1);
    const drained = query.drainRippleImpulses();
    expect(drained).toHaveLength(1);
    expect(drained[0]?.worldX).toBe(1);
    expect(query.getPendingRippleImpulseCount()).toBe(0);
  });

  it('caps WaterSplashSystem at 256 particles and updates billboard instances cleanly', () => {
    const splash = new WaterSplashSystem();
    splash.emitFootstepSplash(0, 0, 0, 1.0);
    splash.emitRollCurtain(1, 0, 0, 0, -1);
    splash.emitSwimWake(2, 0, 0, 3, 0, true);
    splash.emitPlungeColumn(3, 0, 0, 1.2);
    splash.emitProjectileWaterHit(4, 0, 0, 'arrow');
    splash.emitProjectileWaterHit(5, 0, 0, 'magic');
    splash.emitMeleeWaterSlash(6, 0, 0, 1, 0);

    const afterBursts = splash.getActiveParticleCount();
    expect(afterBursts).toBeGreaterThan(40);
    expect(afterBursts).toBeLessThanOrEqual(MAX_WATER_SPLASH_PARTICLES);

    for (let i = 0; i < 40; i++) splash.emitPlungeColumn(0, 0, 0, 1.0);
    expect(splash.getActiveParticleCount()).toBe(MAX_WATER_SPLASH_PARTICLES);

    splash.update(0.1, { x: 0, y: 3, z: 8 });
    expect(splash.instancedMesh.count).toBeGreaterThan(0);
    expect(splash.instancedMesh.count).toBeLessThanOrEqual(MAX_WATER_SPLASH_PARTICLES);

    splash.update(2.0, { x: 0, y: 3, z: 8 });
    expect(splash.getActiveParticleCount()).toBe(0);
    expect(splash.instancedMesh.count).toBe(0);
    splash.dispose();
  });
});

describe('4-stage wading & dual-mode deep-water locomotion FSM', () => {
  it('applies Stage 1 splash, Stage 2 quadratic drag/jump/dodge/drift, and Stage 3 chest hysteresis', () => {
    expect(computeWadeSpeedScale(0.15, 0.58)).toBeCloseTo(0.96, 5);
    expect(computeWadeSpeedScale(1.22, 0.58)).toBeCloseTo(0.58, 5);
    expect(computeWadeSpeedScale(1.3, 0.58)).toBeCloseTo(0.45, 5);

    const midWade = computeWadeSpeedScale(0.785, 0.58);
    expect(midWade).toBeCloseTo(0.96 - (0.96 - 0.58) * 0.25, 4);

    const state = createInitialPlayerFsmState();
    const splashOut = tickPlayerFsm(
      state,
      makeDryForwardInput({ water: makeWaterCtx(0.2, { flowVx: 2.0 }) }),
      0.1,
    );
    expect(splashOut.waterMode).toBe('Splash');
    expect(splashOut.wadingSpeedScale).toBeCloseTo(0.96, 5);

    const wadeState = createInitialPlayerFsmState();
    const wadeJumpOut = tickPlayerFsm(
      wadeState,
      makeDryForwardInput({ jumpPressed: true, water: makeWaterCtx(1.0, { flowVx: 2.0 }) }),
      0.016,
    );
    expect(wadeJumpOut.waterMode).toBe('Wade');
    expect(wadeJumpOut.jumpStarted).toBe(true);
    expect(wadeState.vy).toBeCloseTo(8.5 * 0.75 + -20.0 * 0.016, 4);
    expect(wadeJumpOut.desiredDeltaX).toBeGreaterThan(0.01);

    const dodgeWadeState = createInitialPlayerFsmState();
    const dodgeOut = tickPlayerFsm(
      dodgeWadeState,
      makeDryForwardInput({ dodgePressed: true, water: makeWaterCtx(0.9) }),
      0.016,
    );
    expect(dodgeOut.dodgeStarted).toBe(true);
    expect(dodgeWadeState.stamina).toBeCloseTo(100 - 20 * 1.3, 4);

    const chestState = createInitialPlayerFsmState();
    const chestOut = tickPlayerFsm(
      chestState,
      makeDryForwardInput({ dodgePressed: true, water: makeWaterCtx(1.3) }),
      0.016,
    );
    expect(chestOut.dodgeStarted).toBe(false);
    expect(chestOut.aimBlockedByWater).toBe(true);
    expect(chestOut.wadingSpeedScale).toBeCloseTo(0.45, 5);
    expect(chestState.locomotion).not.toBe('Swimming');
  });

  it('handles StaminaSwim hysteresis, Archimedes buoyancy, tread vs swim/sprint drain, and ShoreReturn rescue', () => {
    expect(computeArchimedesBuoyancyAccelY(1.6, 0, -20)).toBeGreaterThan(0);
    expect(computeArchimedesBuoyancyAccelY(1.0, 0, -20)).toBeLessThan(0);
    expect(computeArchimedesBuoyancyAccelY(SWIM_EQUILIBRIUM_IMMERSION_M, 0, -20)).toBeCloseTo(0, 5);

    const state = createInitialPlayerFsmState();
    const enterOut = tickPlayerFsm(
      state,
      makeDryForwardInput({ moveForward: 0, water: makeWaterCtx(1.5, { flowVx: 1.0 }) }),
      0.1,
    );
    expect(enterOut.enteredDeepWater).toBe(true);
    expect(state.locomotion).toBe('Swimming');
    expect(enterOut.waterMode).toBe('SwimTread');
    expect(enterOut.weaponSheathed).toBe(true);

    state.stamina = 50;
    const treadOut = tickPlayerFsm(
      state,
      makeDryForwardInput({ moveForward: 0, water: makeWaterCtx(1.3) }),
      0.5,
    );
    expect(state.locomotion).toBe('Swimming');
    expect(treadOut.waterMode).toBe('SwimTread');
    expect(state.stamina).toBeCloseTo(50, 5);

    const swimOut = tickPlayerFsm(
      state,
      makeDryForwardInput({ moveForward: 1, water: makeWaterCtx(1.5) }),
      1.0,
    );
    expect(swimOut.waterMode).toBe('SwimMove');
    expect(Math.abs(swimOut.desiredDeltaZ)).toBeCloseTo(3.8, 3);
    expect(state.stamina).toBeCloseTo(42.0, 4);

    const sprintOut = tickPlayerFsm(
      state,
      makeDryForwardInput({ moveForward: 1, water: makeWaterCtx(1.5, { sprintHeld: true }) }),
      2.0,
    );
    expect(sprintOut.waterMode).toBe('ShoreReturn');
    expect(sprintOut.shoreReturnStarted).toBe(true);
    expect(state.stamina).toBe(0);

    const completeOut = tickPlayerFsm(
      state,
      makeDryForwardInput({ moveForward: 0, water: makeWaterCtx(1.5) }),
      SHORE_RETURN_EXHAUSTION_DURATION_SEC + 0.05,
    );
    expect(completeOut.shoreReturnCompleted).toBe(true);
    expect(state.hp).toBeCloseTo(85, 4);
    expect(state.stamina).toBeCloseTo(40, 4);

    const lowHpState = createInitialPlayerFsmState();
    lowHpState.hp = 5;
    applyShoreReturnRescue(lowHpState, 0.15);
    expect(lowHpState.hp).toBe(1);

    const exitState = createInitialPlayerFsmState();
    exitState.locomotion = 'Swimming';
    exitState.weaponSheathedForSwim = true;
    const exitOut = tickPlayerFsm(
      exitState,
      makeDryForwardInput({ moveForward: 0, water: makeWaterCtx(1.2) }),
      0.016,
    );
    expect(exitState.locomotion).not.toBe('Swimming');
    expect(exitOut.weaponSheathed).toBe(false);
  });

  it('triggers immediate 0.45s plunge and ShoreReturn under FordOnlyReturn mode', () => {
    const fordLoco = {
      ...DEFAULT_LOCOMOTION_CONFIG,
      water: {
        ...DEFAULT_LOCOMOTION_CONFIG.water,
        deepWaterRule: 'FordOnlyReturn' as const,
      },
    };
    const state = createInitialPlayerFsmState();
    const enterOut = tickPlayerFsm(
      state,
      makeDryForwardInput({ water: makeWaterCtx(1.5) }),
      0.016,
      fordLoco,
      DEFAULT_PLAYER_COMBAT_CORE,
    );
    expect(enterOut.shoreReturnStarted).toBe(true);
    expect(enterOut.shoreReturnReason).toBe('FordOnly');
    expect(state.waterMode).toBe('ShoreReturn');
    expect(state.locomotion).not.toBe('Swimming');

    const finishOut = tickPlayerFsm(
      state,
      makeDryForwardInput({ moveForward: 0, water: makeWaterCtx(1.5) }),
      SHORE_RETURN_FORD_PLUNGE_DURATION_SEC + 0.05,
      fordLoco,
      DEFAULT_PLAYER_COMBAT_CORE,
    );
    expect(finishOut.shoreReturnCompleted).toBe(true);
  });
});

describe('PlayerController, KayKitRig back sheathe, Enemy, Projectile, Melee & Camera water integration', () => {
  it('sheathes weapon onto back mount while swimming, relocates to safe shore on exhaustion, and emits melee water slashes', () => {
    const win = new MockDomNode('window');
    const doc = new MockDocument();
    const canvas = new MockDomNode('canvas');
    const input = new InputManager(canvas, { win, doc });

    const waterQuery = new WaterQueryService();
    waterQuery.setOceanConfig({ enabled: false, seaLevelM: -28, waveAmplitudeScale: 0 });
    waterQuery.setFieldData(
      buildUniformWaterField({
        bedHeightAt: (x) => (x < 0 ? 0 : -2.5),
        surfaceHeightAt: () => 0.1,
        shoreDistAt: (x) => (x < 0 ? 2 : -12),
      }),
    );
    const splash = new WaterSplashSystem();
    const rig = createSyntheticKayKitRig();

    const player = new PlayerController({
      spawnPosition: { x: -8, y: 0, z: 0 },
    });
    player.attachRig(rig);

    const toasts: string[] = [];
    player.update({
      dt: 0.05,
      elapsed: 0.05,
      input,
      cameraYaw: 0,
      cameraPitch: 0,
      targets: [],
      fallbackGroundY: 0,
      waterQuery,
      waterSplash: splash,
      onShoreReturnToast: (msg) => toasts.push(msg),
    });
    expect(player.getLastSafeShoreAnchor().x).toBeCloseTo(-8, 2);

    player.setPosition({ x: 8, y: -2.0, z: 0 });
    player.fsm.stamina = 4;
    win.emit('keydown', { code: 'KeyW', preventDefault() {} });
    player.update({
      dt: 0.1,
      elapsed: 0.15,
      input,
      cameraYaw: 0,
      cameraPitch: 0,
      targets: [],
      fallbackGroundY: -2.5,
      waterQuery,
      waterSplash: splash,
      onShoreReturnToast: (msg) => toasts.push(msg),
    });
    expect(player.fsm.locomotion).toBe('Swimming');
    expect(rig.isWeaponSheathed()).toBe(true);
    expect(rig.backMountSlot.children.length).toBeGreaterThan(0);

    player.update({
      dt: 0.6,
      elapsed: 0.75,
      input,
      cameraYaw: 0,
      cameraPitch: 0,
      targets: [],
      fallbackGroundY: -2.5,
      waterQuery,
      waterSplash: splash,
      onShoreReturnToast: (msg) => toasts.push(msg),
    });
    expect(player.fsm.waterMode).toBe('ShoreReturn');

    player.update({
      dt: 0.7,
      elapsed: 1.45,
      input,
      cameraYaw: 0,
      cameraPitch: 0,
      targets: [],
      fallbackGroundY: -2.5,
      waterQuery,
      waterSplash: splash,
      onShoreReturnToast: (msg) => toasts.push(msg),
    });
    expect(player.getPosition().x).toBeCloseTo(-8, 2);
    expect(rig.isWeaponSheathed()).toBe(false);
    expect(toasts).toContain(SHORE_RETURN_EXHAUSTION_TOAST);

    win.emit('keyup', { code: 'KeyW', preventDefault() {} });
    input.endFrame();

    waterQuery.clearRippleImpulses();
    splash.clear();
    waterQuery.setFieldData(
      buildUniformWaterField({
        bedHeightAt: () => 0,
        surfaceHeightAt: () => 0.9,
        shoreDistAt: () => -5,
      }),
    );
    player.setPosition({ x: 0, y: 0, z: 0 });
    win.emit('keydown', { code: 'KeyJ', preventDefault() {} });
    player.update({
      dt: 0.05,
      elapsed: 1.5,
      input,
      cameraYaw: 0,
      cameraPitch: 0,
      targets: [],
      fallbackGroundY: 0,
      waterQuery,
      waterSplash: splash,
    });
    input.endFrame();
    win.emit('keyup', { code: 'KeyJ', preventDefault() {} });
    player.update({
      dt: 0.14,
      elapsed: 1.64,
      input,
      cameraYaw: 0,
      cameraPitch: 0,
      targets: [],
      fallbackGroundY: 0,
      waterQuery,
      waterSplash: splash,
    });
    expect(waterQuery.drainRippleImpulses().length).toBeGreaterThan(0);
    expect(splash.getActiveParticleCount()).toBeGreaterThan(0);

    player.dispose();
    splash.dispose();
    input.dispose();
  });

  it('slows enemies in shallow water, applies river drift, emits wakes, and stops enemies before depth >= 1.25m', () => {
    const waterQuery = new WaterQueryService();
    waterQuery.setOceanConfig({ enabled: false, seaLevelM: -28, waveAmplitudeScale: 0 });
    waterQuery.setFieldData(
      buildUniformWaterField({
        bedHeightAt: (x) => (x >= 2 ? -1.5 : 0),
        surfaceHeightAt: () => 0.8,
        flowAt: () => [0, 2.0],
        shoreDistAt: () => -6,
      }),
    );
    const splash = new WaterSplashSystem();
    const enemies = new EnemySystem({
      sampleTerrainHeight: (x) => (x >= 2 ? -1.5 : 0),
      usePrimitiveFallback: true,
    });
    enemies.setWaterQuery(waterQuery);
    enemies.setWaterSplashSystem(splash);
    enemies.spawnDynamicEnemy({ id: 'shore_guard', position: [0, 0, 0] });

    for (let i = 0; i < 6; i++) {
      enemies.update(0.1, { x: 5, y: -1.5, z: 0 }, false, i * 0.1);
    }
    const snap = enemies.getEnemySnapshots()[0];
    expect(snap).toBeDefined();
    expect(snap?.position[0] ?? 0).toBeLessThan(1.5);
    expect(snap?.position[2] ?? 0).toBeGreaterThan(0.1);
    expect(waterQuery.drainRippleImpulses().length).toBeGreaterThan(0);

    enemies.dispose();
    splash.dispose();
  });

  it('applies 85%/s underwater arrow drag & splash and bursts magic orbs with high-amplitude ripple rings', () => {
    const waterQuery = new WaterQueryService();
    waterQuery.setOceanConfig({ enabled: false, seaLevelM: -28, waveAmplitudeScale: 0 });
    waterQuery.setFieldData(
      buildUniformWaterField({
        bedHeightAt: () => -5,
        surfaceHeightAt: () => 0,
        shoreDistAt: () => -15,
      }),
    );
    const splash = new WaterSplashSystem();
    const projectiles = new ProjectileManager();

    const arrow = projectiles.spawn(
      {
        kind: 'arrow_bow',
        ownerEntityId: 1,
        originX: 0,
        originY: 0.4,
        originZ: 0,
        dirX: 0,
        dirY: -0.7,
        dirZ: -0.714,
        speed: 20,
        damage: 25,
        radius: 0.08,
        gravity: -9.8,
        lifetime: 5,
      },
      false,
    );
    const orb = projectiles.spawn(
      {
        kind: 'magic_orb',
        ownerEntityId: 1,
        originX: 3,
        originY: 0.3,
        originZ: 0,
        dirX: 0,
        dirY: -1,
        dirZ: 0,
        speed: 12,
        damage: 40,
        radius: 0.25,
        gravity: 0,
        lifetime: 5,
      },
      false,
    );

    const impacts: string[] = [];
    projectiles.update(0.08, null, [], {
      waterQuery,
      waterSplash: splash,
      elapsedSec: 0.08,
      onWorldImpact: (evt) => impacts.push(evt.kind),
    });

    expect(impacts).toContain('magic_orb');
    expect(projectiles.getProjectiles().some((p) => p.id === orb.id)).toBe(false);
    expect(arrow.inWater).toBe(true);
    const speedAtEntry = Math.hypot(arrow.vx, arrow.vy, arrow.vz);

    projectiles.update(0.5, null, [], {
      waterQuery,
      waterSplash: splash,
      elapsedSec: 0.58,
    });
    const speedAfterUnderwater = Math.hypot(arrow.vx, arrow.vy, arrow.vz);
    expect(speedAfterUnderwater).toBeLessThan(speedAtEntry * 0.65);

    const impulses = waterQuery.drainRippleImpulses();
    expect(impulses.some((imp) => imp.strength >= 0.9)).toBe(true);
    expect(splash.getActiveParticleCount()).toBeGreaterThan(15);

    projectiles.dispose();
    splash.dispose();
  });

  it('enforces CameraRig soft water-floor at surfaceY + 0.28m and reports water diagnostics on GameplaySession', async () => {
    const camCfg = DEFAULT_GAMEPLAY_CATALOG.profiles.default.camera;
    const clampedMath = evaluateCameraRigMath({
      playerPosition: { x: 0, y: -1.3, z: 0 },
      yaw: 0,
      pitch: -0.25,
      aiming: false,
      aimBlend: 0,
      dt: 1 / 60,
      config: camCfg,
      waterSurfaceSampler: () => 0.0,
    });
    expect(clampedMath.position.y).toBeGreaterThanOrEqual(CAMERA_WATER_SURFACE_CLEARANCE_M - 1e-5);

    const rig = new CameraRig(camCfg);
    rig.pitch = -0.35;
    const rigRes = rig.update({
      playerPosition: { x: 0, y: -1.3, z: 0 },
      aiming: false,
      dt: 1 / 60,
      waterSurfaceSampler: () => 0.0,
    });
    expect(rigRes.position.y).toBeGreaterThanOrEqual(CAMERA_WATER_SURFACE_CLEARANCE_M - 1e-5);

    const win = new MockDomNode('window');
    const doc = new MockDocument();
    const container = new MockDomNode('div');
    const canvas = new MockDomNode('canvas');
    const scene = new Scene();
    const camera = new PerspectiveCamera(55, 1280 / 720, 0.2, 6000);
    const store = createDocumentStore();
    const assets: GltfAssetLoader = {
      loadGltf: async () => {
        throw new Error('stubbed');
      },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const input = new InputManager(canvas, { win, doc });
    const session = new GameplaySession<MockDomNode, MockDomNode>({
      container,
      canvas,
      scene,
      camera,
      store,
      assets,
      dom: {
        createElement: (tag) => new MockDomNode(tag),
        defaultViewportWidth: 1280,
        defaultViewportHeight: 720,
        pointerLockElementGetter: () => doc.pointerLockElement,
      },
    });
    await session.readyPromise;
    warnSpy.mockRestore();

    const field = buildUniformWaterField({
      bedHeightAt: () => 0,
      surfaceHeightAt: () => 0.65,
      flowAt: () => [1.2, 0.5],
      shoreDistAt: () => -6,
    });
    session.syncWaterField(field);
    session.player.setPosition({ x: 0, y: 0, z: 0 });
    session.syncWaterWind(1, 0, 6);

    const metrics: GameplayTickMetrics = {
      drawCalls: 10,
      activePatches: 16,
      grassCount: 1024,
      treeCount: 0,
      qualityTier: 'balanced',
      viewportWidth: 1280,
      viewportHeight: 720,
    };
    win.emit('keydown', { code: 'KeyW', preventDefault() {} });
    const snap = session.update(1 / 30, 1 / 30, input, metrics);
    input.endFrame();
    win.emit('keyup', { code: 'KeyW', preventDefault() {} });

    expect(snap.playerWaterMode).toBe('Wade');
    expect(snap.playerSubmergedDepthM).toBeGreaterThan(0.5);
    expect(snap.playerWaterFlowSpeedMps).toBeCloseTo(Math.hypot(1.2, 0.5), 2);
    expect(session.drainWaterRippleImpulses().length).toBeGreaterThan(0);

    const pw = await PhysicsWorld.create();
    const adapter = createPhysicsQueryAdapter(pw);
    const ch = pw.createCharacterController('test', [0, PLAYER_CAPSULE.offsetY, 0], 0.35, 0.55);
    adapter.setCharacterSnapToGround?.(ch, null);
    adapter.setCharacterSnapToGround?.(ch, 0.35);

    pw.dispose();
    session.dispose();
    input.dispose();
  });
});

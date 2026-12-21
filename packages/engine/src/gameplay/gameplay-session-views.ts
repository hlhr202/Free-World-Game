import type { PerspectiveCamera, Scene } from 'three/webgpu';
import type { DocumentStore, LevelDocument, OceanConfig } from '@free-world/shared';
import type { GltfAssetLoader } from '../core/asset-registry';
import type { InputManager, MouseButtonEventLike } from '../core/input';
import type { ObjectivePhase } from '../core/world';
import {
  COLLISION_GROUPS,
  type CharacterControllerHandle,
  type PhysicsWorld,
  type Vec3Obj,
} from '../physics/physics-world';
import type { RockInstanceMetadata } from '../rendering/foliage/sparse-foliage';
import type { QualityTier } from '../rendering/quality';
import type {
  DebugGizmos,
  DebugLineGizmo,
  DebugOverlayElementLike,
  DebugSphereGizmo,
} from '../ui/debug-gizmos';
import type { GameHud, HudCreateElementFn, HudElementLike } from '../ui/hud';
import type { CameraRig } from './camera/camera-rig';
import type { EncounterSystem } from './encounter/encounter-system';
import { extractYawFromQuaternion } from './enemies/enemy-record-helpers';
import type { EnemyAttackHit, EnemySnapshot, EnemySystem } from './enemies/enemy-system';
import type { PlayerWaterMode } from './player/locomotion-fsm';
import type { PlayerController, PlayerHudState } from './player/player-controller';
import type { WaterQueryService } from './water/water-query';
import type { WaterSplashSystem } from './water/water-splash-system';
import type { CombatTarget, PhysicsQueryAdapter } from './weapons/weapon-types';

export function createPhysicsQueryAdapter(pw: PhysicsWorld): PhysicsQueryAdapter {
  return {
    COLLISION_GROUPS,
    castRay: (o, d, m, f, ex) => pw.castRay(o, d, m, f, ex),
    castSphere: (o, r, d, m, f, ex) => pw.castSphere(o, r, d, m, f, ex),
    moveCharacter: (h, delta, dt) => pw.moveCharacter(h as CharacterControllerHandle, delta, dt),
    setCharacterPosition: (h, pos) => pw.setCharacterPosition(h as CharacterControllerHandle, pos),
    setCharacterSnapToGround: (h, snapM) =>
      pw.setCharacterSnapToGround(h as CharacterControllerHandle, snapM),
  };
}

export function stepPlayerAndEnemiesCombat(params: {
  dt: number;
  elapsed: number;
  input: InputManager;
  player: PlayerController;
  enemySystem: EnemySystem;
  cameraRig: CameraRig;
  enemiesBefore: readonly EnemySnapshot[];
  terrainSampler: ((x: number, z: number) => number) | null;
  waterQuery?: WaterQueryService | null | undefined;
  waterSplash?: WaterSplashSystem | null | undefined;
  onShoreReturnToast?: ((message: string) => void) | undefined;
}) {
  const posBefore = params.player.getPosition();
  const targets = buildCombatTargetsFromEnemies(params.enemiesBefore);
  const applyHit = (
    id: string | null | undefined,
    dmg: number,
    kx: number,
    kz: number,
    mag: number,
    dur: number,
  ) => {
    if (id && params.enemySystem.applyDamage(id, dmg, { x: kx, y: 0, z: kz })) {
      params.cameraRig.triggerImpulse(mag, dur, { x: kx, z: kz });
    }
  };
  params.player.update({
    dt: params.dt,
    elapsed: params.elapsed,
    input: params.input,
    cameraYaw: params.cameraRig.yaw,
    cameraPitch: params.cameraRig.pitch,
    aimCameraPos: params.cameraRig.position,
    targets,
    fallbackGroundY: params.terrainSampler ? params.terrainSampler(posBefore.x, posBefore.z) : 0,
    waterQuery: params.waterQuery,
    waterSplash: params.waterSplash,
    onShoreReturnToast: params.onShoreReturnToast,
    onMeleeHit: (e) =>
      applyHit(e.victimEnemyId, e.damage, e.knockbackDirX, e.knockbackDirZ, 0.28, 0.14),
    onProjectileEnemyHit: (e) =>
      applyHit(e.victimEnemyId, e.damage, e.knockbackDirX, e.knockbackDirZ, 0.22, 0.12),
  });
  const enemyRes = params.enemySystem.update(
    params.dt,
    params.player.getPosition(),
    params.player.isDead(),
    params.elapsed,
  );
  applyEnemyAttackHitsToPlayer(enemyRes.activeAttackHits, params.player, params.cameraRig);
  return enemyRes;
}

export function buildCombatTargetsFromEnemies(enemies: readonly EnemySnapshot[]): CombatTarget[] {
  return enemies.map((s) => ({
    entityId: s.entityId,
    enemyId: s.id,
    x: s.hurtboxCenter[0],
    y: s.hurtboxCenter[1],
    z: s.hurtboxCenter[2],
    radius: s.hurtboxRadius,
    alive: s.state !== 'Dead' && s.hp > 0,
  }));
}

export function applyEnemyAttackHitsToPlayer(
  hits: readonly EnemyAttackHit[],
  player: PlayerController,
  cameraRig: CameraRig,
): void {
  const posAfter = player.getPosition();
  for (const hit of hits) {
    const [dxH, dyH, dzH] = [
      posAfter.x - hit.center[0],
      posAfter.y + PLAYER_CAPSULE.torsoY - hit.center[1],
      posAfter.z - hit.center[2],
    ];
    const r = hit.radius + PLAYER_CAPSULE.hitR;
    if (dxH * dxH + dyH * dyH + dzH * dzH <= r * r) {
      const len = Math.hypot(dxH, dzH);
      const [kbX, kbZ] = len > 1e-4 ? [dxH / len, dzH / len] : [0, 0];
      const imp = player.takeDamage(hit.damage, kbX, kbZ);
      if (imp) cameraRig.triggerImpulse(imp.magnitude, imp.duration, { x: kbX, z: kbZ });
    }
  }
}

export interface GameplaySessionCanvasLike {
  requestPointerLock?: () => unknown;
  addEventListener(type: 'mousedown', listener: (event: MouseButtonEventLike) => void): void;
  removeEventListener(type: 'mousedown', listener: (event: MouseButtonEventLike) => void): void;
}

export interface GameplaySessionDomOptions<
  TElement extends HudElementLike<TElement> = HTMLElement,
> {
  createElement?: HudCreateElementFn<TElement> | undefined;
  defaultViewportWidth?: number | undefined;
  defaultViewportHeight?: number | undefined;
  pointerLockElementGetter?: (() => unknown) | undefined;
}

export interface GameplaySessionOptions<
  TElement extends HudElementLike<TElement> = HTMLElement,
  TCanvas extends GameplaySessionCanvasLike = HTMLCanvasElement,
> {
  container: TElement;
  canvas: TCanvas;
  scene: Scene;
  camera: PerspectiveCamera;
  store: DocumentStore;
  assets: GltfAssetLoader;
  dom?: GameplaySessionDomOptions<TElement> | undefined;
}

export interface GameplayTickMetrics {
  drawCalls: number;
  triangles?: number | undefined;
  activePatches: number;
  grassCount: number;
  treeCount: number;
  qualityTier: QualityTier;
  skipCameraRig?: boolean | undefined;
  viewportWidth?: number | undefined;
  viewportHeight?: number | undefined;
  forceSimulationStep?: boolean | undefined;
  simulationPaused?: boolean | undefined;
  frameDt?: number | undefined;
}

export interface GameplayDiagnosticsSnapshot {
  physicsReady: boolean;
  encounterPhase: ObjectivePhase;
  activeTreeColliders: number;
  activeProjectiles: number;
  player: PlayerHudState;
  playerPosition: [number, number, number];
  playerSubmergedDepthM: number;
  playerWaterFlowSpeedMps: number;
  playerWaterMode: PlayerWaterMode;
  enemies: ReadonlyArray<{
    id: string;
    state: string;
    hp: number;
    maxHp: number;
    position: [number, number, number];
  }>;
}

export interface TerrainReadyPayload {
  heights513: Float32Array;
  waterField513?: Float32Array | undefined;
  samplesX: number;
  samplesZ: number;
  originX?: number | undefined;
  originZ?: number | undefined;
  extentX: number;
  extentZ: number;
  ocean?: OceanConfig | undefined;
  trees: Float32Array;
  treeCount: number;
  rocks: readonly RockInstanceMetadata[];
  sampleHeightAt: (x: number, z: number) => number;
}

export const PLAYER_CAPSULE = {
  radius: 0.35,
  halfHeight: 0.55,
  offsetY: 0.92,
  torsoY: 0.95,
  hitR: 0.45,
} as const;

export interface ResolvedPlayerSpawn extends Vec3Obj {
  hasCustomRotation: boolean;
  yaw: number;
}

export function resolvePlayerSpawnFromLevel(level: LevelDocument): ResolvedPlayerSpawn {
  const inst = level.instances.find((item) => item.prefab === 'gameplay/player_spawn');
  if (!inst) {
    return { x: 0, y: 0, z: -14, hasCustomRotation: false, yaw: 0 };
  }
  const [x, y, z] = inst.transform.translation;
  const rot = inst.transform.rotation;
  const isIdentity =
    Math.abs(rot.x) < 1e-5 &&
    Math.abs(rot.y) < 1e-5 &&
    Math.abs(rot.z) < 1e-5 &&
    Math.abs(Math.abs(rot.w) - 1) < 1e-5;
  return {
    x,
    y,
    z,
    hasCustomRotation: !isIdentity,
    yaw: extractYawFromQuaternion(rot),
  };
}

export function renderGameplayViewsAndDiagnostics<
  TElement extends HudElementLike<TElement> = HTMLElement,
>(params: {
  hud: GameHud<TElement>;
  debugGizmos: DebugGizmos<TElement>;
  physics: PhysicsWorld | null;
  terrainInitialized: boolean;
  player: PlayerController;
  encounterSystem: EncounterSystem;
  enemies: readonly EnemySnapshot[];
  input: InputManager;
  camera: PerspectiveCamera;
  dt: number;
  metrics: GameplayTickMetrics;
}): GameplayDiagnosticsSnapshot {
  updateGameplayHudView({
    hud: params.hud,
    player: params.player,
    encounterSystem: params.encounterSystem,
    enemies: params.enemies,
    input: params.input,
    camera: params.camera,
    viewportWidth: params.metrics.viewportWidth,
    viewportHeight: params.metrics.viewportHeight,
  });
  updateGameplayDebugViews({
    debugGizmos: params.debugGizmos,
    player: params.player,
    dt: params.dt,
    metrics: params.metrics,
    enemies: params.enemies,
  });
  return buildGameplayDiagnosticsSnapshot({
    physics: params.physics,
    terrainInitialized: params.terrainInitialized,
    encounterSystem: params.encounterSystem,
    player: params.player,
    enemies: params.enemies,
  });
}

export function updateGameplayHudView<
  TElement extends HudElementLike<TElement> = HTMLElement,
>(params: {
  hud: GameHud<TElement>;
  player: PlayerController;
  encounterSystem: EncounterSystem;
  enemies: readonly EnemySnapshot[];
  input: InputManager;
  camera: PerspectiveCamera;
  viewportWidth?: number | undefined;
  viewportHeight?: number | undefined;
}): void {
  const pHud = params.player.getHudState();
  const w = pHud.weapon;
  const chargeProgress = w.casting ? w.castProgress : w.charging ? 0.65 : w.spinning ? 0.5 : 0;
  const chargeLabel =
    (w.casting && '施法吟唱') ||
    (w.charging && '冲锋蓄力') ||
    (w.spinning && '旋风斩') ||
    undefined;
  params.hud.update({
    hp: pHud.hp,
    maxHp: pHud.maxHp,
    stamina: pHud.stamina,
    maxStamina: pHud.maxStamina,
    activeSlot: w.slot,
    isRangedWeapon: w.isRanged,
    ammo: w.ammo,
    magazine: w.magazine,
    reloading: w.reloading,
    reloadProgress: w.reloadProgress,
    chargeProgress,
    chargeLabel,
    aiming: w.aiming,
    objectivePhase: params.encounterSystem.getPhase(),
    resetHoldProgress: params.input.getResetHoldProgress(),
    enemies: params.enemies
      .filter((e) => e.state !== 'Dead' && e.hp > 0)
      .map((e) => ({
        id: e.id,
        label: '遗迹守卫',
        hp: e.hp,
        maxHp: e.maxHp,
        worldPosition: e.position,
      })),
    camera: params.camera,
    viewportWidth: params.viewportWidth,
    viewportHeight: params.viewportHeight,
  });
}

export function updateGameplayDebugViews<
  TElement extends DebugOverlayElementLike<TElement> = HTMLElement,
>(params: {
  debugGizmos: DebugGizmos<TElement>;
  player: PlayerController;
  dt: number;
  metrics: GameplayTickMetrics;
  enemies: readonly EnemySnapshot[];
}): void {
  if (params.debugGizmos.isCombatGizmosVisible()) {
    const spheres: DebugSphereGizmo[] = params.player
      .getDebugHitboxes()
      .map((hb) => ({ center: [hb.x, hb.y, hb.z], radius: hb.radius, kind: 'hitbox' }));
    const lines: DebugLineGizmo[] = [];
    for (const e of params.enemies) {
      if (e.state === 'Dead') continue;
      spheres.push({ center: e.hurtboxCenter, radius: e.hurtboxRadius, kind: 'hurtbox' });
      if (e.activeHitbox) {
        spheres.push({
          center: e.activeHitbox.center,
          radius: e.activeHitbox.radius,
          kind: 'hitbox',
        });
      }
    }
    for (const p of params.player.projectiles.getDebugPrimitives()) {
      spheres.push({ center: [p.x, p.y, p.z], radius: Math.max(0.12, p.radius), kind: 'hitbox' });
      lines.push({ from: [p.x, p.y, p.z], to: [p.tipX, p.tipY, p.tipZ] });
    }
    params.debugGizmos.updateCombatGizmos(spheres, lines);
  }
  params.debugGizmos.updatePerfDiagnostics(params.metrics.frameDt ?? params.dt, params.metrics);
  params.debugGizmos.updatePhysicsWireframes();
}

export function buildGameplayDiagnosticsSnapshot(params: {
  physics: PhysicsWorld | null;
  terrainInitialized: boolean;
  encounterSystem: EncounterSystem;
  player: PlayerController;
  enemies: readonly EnemySnapshot[];
}): GameplayDiagnosticsSnapshot {
  const pos = params.player.getPosition();
  const waterDiag = params.player.getWaterDiagnostics();
  return {
    physicsReady: params.physics !== null && params.terrainInitialized,
    encounterPhase: params.encounterSystem.getPhase(),
    activeTreeColliders: params.physics?.getActiveTreeColliderCount() ?? 0,
    activeProjectiles: params.player.projectiles.activeCount,
    player: params.player.getHudState(),
    playerPosition: [pos.x, pos.y, pos.z],
    playerSubmergedDepthM: waterDiag.playerSubmergedDepthM,
    playerWaterFlowSpeedMps: waterDiag.playerWaterFlowSpeedMps,
    playerWaterMode: waterDiag.playerWaterMode,
    enemies: params.enemies.map((e) => ({
      id: e.id,
      state: e.state,
      hp: e.hp,
      maxHp: e.maxHp,
      position: e.position,
    })),
  };
}

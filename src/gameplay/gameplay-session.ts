import type { PerspectiveCamera, Scene } from 'three/webgpu';
import type { AssetRegistry } from '../core/asset-registry';
import type { DocumentStore } from '../core/document-store';
import type { InputManager } from '../core/input';
import type { ObjectivePhase } from '../core/world';
import {
  COLLISION_GROUPS,
  PhysicsWorld,
  type CharacterControllerHandle,
  type Vec3Obj,
} from '../physics/physics-world';
import type { RockInstanceMetadata } from '../rendering/foliage/sparse-foliage';
import type { QualityTier } from '../rendering/quality';
import type { LevelDocument } from '../schemas/level';
import { DebugGizmos, type DebugLineGizmo, type DebugSphereGizmo } from '../ui/debug-gizmos';
import { GameHud } from '../ui/hud';
import { CameraRig } from './camera/camera-rig';
import { EncounterSystem } from './encounter/encounter-system';
import { EnemySystem, type EnemySnapshot } from './enemies/enemy-system';
import { PlayerController, type PlayerHudState } from './player/player-controller';
import type { CombatTarget, PhysicsQueryAdapter } from './weapons/weapon-types';
import { WorldPropsSystem } from './world-props';

export interface GameplaySessionOptions {
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  scene: Scene;
  camera: PerspectiveCamera;
  store: DocumentStore;
  assets: AssetRegistry;
}

export interface GameplayTickMetrics {
  drawCalls: number;
  triangles?: number;
  activePatches: number;
  grassCount: number;
  treeCount: number;
  qualityTier: QualityTier;
  skipCameraRig?: boolean;
}

export interface GameplayDiagnosticsSnapshot {
  physicsReady: boolean;
  encounterPhase: ObjectivePhase;
  activeTreeColliders: number;
  activeProjectiles: number;
  player: PlayerHudState;
  playerPosition: [number, number, number];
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
  samplesX: number;
  samplesZ: number;
  extentX: number;
  extentZ: number;
  trees: Float32Array;
  treeCount: number;
  rocks: readonly RockInstanceMetadata[];
  sampleHeightAt: (x: number, z: number) => number;
}

const PLAYER_CAPSULE = {
  radius: 0.35,
  halfHeight: 0.55,
  offsetY: 0.92,
  torsoY: 0.95,
  hitR: 0.45,
} as const;

export class GameplaySession {
  readonly cameraRig: CameraRig;
  readonly player: PlayerController;
  readonly enemySystem: EnemySystem;
  readonly encounterSystem: EncounterSystem;
  readonly worldProps: WorldPropsSystem;
  readonly hud: GameHud;
  readonly debugGizmos: DebugGizmos;
  readonly readyPromise: Promise<void>;

  private readonly opts: GameplaySessionOptions;
  private physics: PhysicsWorld | null = null;
  private physicsAdapter: PhysicsQueryAdapter | null = null;
  private playerCharHandle: CharacterControllerHandle | null = null;
  private treeTable: Float32Array | null = null;
  private treeCount = 0;
  private terrainSampler: ((x: number, z: number) => number) | null = null;
  private terrainInitialized = false;
  private pendingTerrain: TerrainReadyPayload | null = null;
  private paused = false;
  private hudResetRequested = false;
  private disposed = false;

  constructor(options: GameplaySessionOptions) {
    this.opts = options;
    const state = options.store.getState();
    const gp = state.getEffectiveState('gameplay');
    const profile = gp.profiles[gp.activeProfile] ?? Object.values(gp.profiles)[0]!;
    const levelDoc = state.getEffectiveState('level');
    const prefabs = state.getEffectiveState('prefabs');

    this.cameraRig = new CameraRig(profile.camera);
    this.player = new PlayerController({
      profile,
      capsuleCenterOffsetY: PLAYER_CAPSULE.offsetY,
      spawnPosition: this.resolvePlayerSpawn(levelDoc),
    });
    this.enemySystem = new EnemySystem();
    this.encounterSystem = new EncounterSystem(levelDoc);
    this.worldProps = new WorldPropsSystem({ prefabs });
    this.hud = new GameHud({
      container: options.container,
      onResetClick: () => void (this.hudResetRequested = true),
    });
    this.debugGizmos = new DebugGizmos({ container: options.container });

    options.scene.add(
      this.player.group,
      this.player.projectiles.group,
      this.worldProps.group,
      this.enemySystem.group,
      this.debugGizmos.group,
    );
    options.canvas.addEventListener('mousedown', this.onCanvasMouseDown);
    this.readyPromise = this.bootstrapAsync(options.assets);
  }

  private async bootstrapAsync(assets: AssetRegistry): Promise<void> {
    const physicsPromise = PhysicsWorld.create()
      .then((pw) => {
        if (this.disposed) {
          pw.dispose();
          return;
        }
        this.physics = pw;
        this.physicsAdapter = {
          COLLISION_GROUPS,
          castRay: (o, d, m, f, ex) => pw.castRay(o, d, m, f, ex),
          castSphere: (o, r, d, m, f, ex) => pw.castSphere(o, r, d, m, f, ex),
          moveCharacter: (h, delta, dt) =>
            pw.moveCharacter(h as CharacterControllerHandle, delta, dt),
          setCharacterPosition: (h, pos) =>
            pw.setCharacterPosition(h as CharacterControllerHandle, pos),
        };
        this.debugGizmos.setPhysicsProvider(pw);
        if (this.pendingTerrain) {
          this.initializeTerrainAndWorld(this.pendingTerrain);
          this.pendingTerrain = null;
        }
      })
      .catch((err) => console.error('[M4 PhysicsWorld Init]', err));

    const propsLoad = this.worldProps.loadAssets(assets).then(() => {
      if (!this.disposed) {
        this.encounterSystem.setBeaconMaterials(this.worldProps.getBeaconMaterials());
      }
    });

    await Promise.all([
      physicsPromise,
      propsLoad,
      this.player.loadRig(assets).catch((err) => console.warn('[M4 PlayerRig]', err)),
      this.enemySystem.loadAssets(assets).catch((err) => console.warn('[M4 EnemyAssets]', err)),
    ]);
  }

  onTerrainReady(payload: TerrainReadyPayload): void {
    if (this.disposed) return;
    if (!this.physics) {
      this.pendingTerrain = payload;
      return;
    }
    this.initializeTerrainAndWorld(payload);
  }

  private initializeTerrainAndWorld(payload: TerrainReadyPayload): void {
    if (!this.physics || this.disposed) return;
    const state = this.opts.store.getState();
    const levelDoc = state.getEffectiveState('level');
    const prefabs = state.getEffectiveState('prefabs');

    this.terrainSampler = payload.sampleHeightAt;
    this.treeTable = payload.trees;
    this.treeCount = payload.treeCount;

    this.physics.setTerrainHeightfield(
      payload.heights513,
      payload.samplesX,
      payload.samplesZ,
      payload.extentX,
      payload.extentZ,
    );
    this.worldProps.setTerrainSampler(payload.sampleHeightAt);
    this.worldProps.setPhysicsBridge(this.physics);
    this.worldProps.syncFromLevel(levelDoc, prefabs);
    this.worldProps.syncRockMetadata(payload.rocks);

    this.encounterSystem.setTriggerVolumesFromLevel(levelDoc);
    this.encounterSystem.setBeaconMaterials(this.worldProps.getBeaconMaterials());

    this.enemySystem.setTerrainSampler(payload.sampleHeightAt);
    this.enemySystem.setPhysicsBridge(this.physics);
    this.enemySystem.spawnFromLevel(levelDoc);

    const spawn = this.resolvePlayerSpawn(levelDoc);
    const spawnY = payload.sampleHeightAt(spawn.x, spawn.z);
    this.playerCharHandle ??= this.physics.createCharacterController(
      'player',
      [spawn.x, spawnY + PLAYER_CAPSULE.offsetY, spawn.z],
      PLAYER_CAPSULE.radius,
      PLAYER_CAPSULE.halfHeight,
    );
    this.player.setPhysics(this.physicsAdapter, this.playerCharHandle);
    this.player.reset({ x: spawn.x, y: spawnY, z: spawn.z });

    this.terrainInitialized = true;
    this.cameraRig.update({
      playerPosition: this.player.getPosition(),
      aiming: false,
      dt: 0,
      physics: this.physics,
      camera: this.opts.camera,
      excludeColliderHandle: this.playerCharHandle.colliderHandle,
    });
  }

  setPaused = (paused: boolean): void => {
    this.paused = paused;
  };
  isPaused = (): boolean => this.paused;
  getWorldState = (): GameplayDiagnosticsSnapshot =>
    this.buildDiagnosticsSnapshot(this.enemySystem.getEnemySnapshots());

  resetEncounter(): void {
    const levelDoc = this.opts.store.getState().getEffectiveState('level');
    const spawn = this.resolvePlayerSpawn(levelDoc);
    const spawnY = this.terrainSampler ? this.terrainSampler(spawn.x, spawn.z) : spawn.y;
    this.player.reset({ x: spawn.x, y: spawnY, z: spawn.z });
    this.enemySystem.reset();
    this.encounterSystem.reset();
    this.cameraRig.clearImpulse();
    this.hud.showToast('场景已重置');
  }

  update(
    dt: number,
    elapsed: number,
    input: InputManager,
    metrics: GameplayTickMetrics,
  ): GameplayDiagnosticsSnapshot {
    if (input.wasPressed('F2')) this.debugGizmos.toggleCombatGizmos();
    if (input.wasPressed('F4')) this.debugGizmos.togglePerfOverlay();
    if (input.wasPressed('F7')) this.debugGizmos.togglePhysicsGizmos();

    const resetTriggered = input.consumeResetHold(dt) || this.hudResetRequested;
    this.hudResetRequested = false;

    const enemiesBefore = this.enemySystem.getEnemySnapshots();
    if (this.paused) {
      this.updateHud(enemiesBefore, input);
      this.updateDebugViews(dt, metrics, enemiesBefore);
      return this.buildDiagnosticsSnapshot(enemiesBefore);
    }

    if (resetTriggered) this.resetEncounter();

    const { dx, dy } = input.consumePointerDelta();
    if (dx !== 0 || dy !== 0) {
      this.cameraRig.applyMouseDelta(dx, dy, this.player.isAiming());
    }

    const posBefore = this.player.getPosition();
    if (this.physics && this.treeTable && this.treeCount > 0) {
      this.physics.syncTreeTrunkPool(posBefore, this.treeTable, this.treeCount);
    }

    const targets: CombatTarget[] = enemiesBefore.map((s) => ({
      entityId: s.entityId,
      enemyId: s.id,
      x: s.hurtboxCenter[0],
      y: s.hurtboxCenter[1],
      z: s.hurtboxCenter[2],
      radius: s.hurtboxRadius,
      alive: s.state !== 'Dead' && s.hp > 0,
    }));

    const applyHit = (
      id: string | null | undefined,
      dmg: number,
      kx: number,
      kz: number,
      mag: number,
      dur: number,
    ) => {
      if (id && this.enemySystem.applyDamage(id, dmg, { x: kx, y: 0, z: kz })) {
        this.cameraRig.triggerImpulse(mag, dur, { x: kx, z: kz });
      }
    };

    this.player.update({
      dt,
      elapsed,
      input,
      cameraYaw: this.cameraRig.yaw,
      cameraPitch: this.cameraRig.pitch,
      aimCameraPos: this.cameraRig.position,
      targets,
      fallbackGroundY: this.terrainSampler ? this.terrainSampler(posBefore.x, posBefore.z) : 0,
      onMeleeHit: (e) =>
        applyHit(e.victimEnemyId, e.damage, e.knockbackDirX, e.knockbackDirZ, 0.28, 0.14),
      onProjectileEnemyHit: (e) =>
        applyHit(e.victimEnemyId, e.damage, e.knockbackDirX, e.knockbackDirZ, 0.22, 0.12),
    });

    const posAfter = this.player.getPosition();
    const enemyRes = this.enemySystem.update(dt, posAfter, this.player.isDead());

    for (const hit of enemyRes.activeAttackHits) {
      const [dxH, dyH, dzH] = [
        posAfter.x - hit.center[0],
        posAfter.y + PLAYER_CAPSULE.torsoY - hit.center[1],
        posAfter.z - hit.center[2],
      ];
      const r = hit.radius + PLAYER_CAPSULE.hitR;
      if (dxH * dxH + dyH * dyH + dzH * dzH <= r * r) {
        const len = Math.hypot(dxH, dzH);
        const [kbX, kbZ] = len > 1e-4 ? [dxH / len, dzH / len] : [0, 0];
        const imp = this.player.takeDamage(hit.damage, kbX, kbZ);
        if (imp) this.cameraRig.triggerImpulse(imp.magnitude, imp.duration, { x: kbX, z: kbZ });
      }
    }

    this.physics?.step(dt);
    if (!metrics.skipCameraRig) {
      this.cameraRig.update({
        playerPosition: posAfter,
        aiming: this.player.isAiming(),
        dt,
        physics: this.physics ?? undefined,
        camera: this.opts.camera,
        excludeColliderHandle: this.playerCharHandle?.colliderHandle,
      });
    }

    const enemiesAfter = this.enemySystem.getEnemySnapshots();
    const allDefeated =
      enemyRes.defeatedEvents.length > 0 ||
      (this.encounterSystem.getPhase() === 'Active' &&
        enemiesAfter.length > 0 &&
        enemyRes.aliveCount === 0);

    const encRes = this.encounterSystem.update({
      playerPosition: posAfter,
      enemyDefeatedObserved: allDefeated,
      playerDeadObserved: this.player.isDead(),
      resetRequested: false,
      enemiesRemaining: enemyRes.aliveCount,
    });
    if (encRes.encounterTriggeredThisFrame) this.hud.showToast('目标：击败遗迹守卫');

    this.updateHud(enemiesAfter, input);
    this.updateDebugViews(dt, metrics, enemiesAfter);
    return this.buildDiagnosticsSnapshot(enemiesAfter);
  }

  private updateHud(enemies: readonly EnemySnapshot[], input: InputManager): void {
    const pHud = this.player.getHudState();
    const w = pHud.weapon;
    const chargeProgress = w.casting ? w.castProgress : w.charging ? 0.65 : w.spinning ? 0.5 : 0;
    const chargeLabel =
      (w.casting && '施法吟唱') ||
      (w.charging && '冲锋蓄力') ||
      (w.spinning && '旋风斩') ||
      undefined;
    this.hud.update({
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
      objectivePhase: this.encounterSystem.getPhase(),
      resetHoldProgress: input.getResetHoldProgress(),
      enemies: enemies
        .filter((e) => e.state !== 'Dead' && e.hp > 0)
        .map((e) => ({
          id: e.id,
          label: '遗迹守卫',
          hp: e.hp,
          maxHp: e.maxHp,
          worldPosition: e.position,
        })),
      camera: this.opts.camera,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
  }

  private updateDebugViews(
    dt: number,
    metrics: GameplayTickMetrics,
    enemies: readonly EnemySnapshot[],
  ): void {
    if (this.debugGizmos.isCombatGizmosVisible()) {
      const spheres: DebugSphereGizmo[] = this.player
        .getDebugHitboxes()
        .map((hb) => ({ center: [hb.x, hb.y, hb.z], radius: hb.radius, kind: 'hitbox' }));
      const lines: DebugLineGizmo[] = [];
      for (const e of enemies) {
        if (e.state === 'Dead') continue;
        spheres.push({ center: e.hurtboxCenter, radius: e.hurtboxRadius, kind: 'hurtbox' });
        if (e.activeHitbox)
          spheres.push({
            center: e.activeHitbox.center,
            radius: e.activeHitbox.radius,
            kind: 'hitbox',
          });
      }
      for (const p of this.player.projectiles.getDebugPrimitives()) {
        spheres.push({ center: [p.x, p.y, p.z], radius: Math.max(0.12, p.radius), kind: 'hitbox' });
        lines.push({ from: [p.x, p.y, p.z], to: [p.tipX, p.tipY, p.tipZ] });
      }
      this.debugGizmos.updateCombatGizmos(spheres, lines);
    }
    this.debugGizmos.updatePerfDiagnostics(dt, metrics);
    this.debugGizmos.updatePhysicsWireframes();
  }

  private buildDiagnosticsSnapshot(enemies: readonly EnemySnapshot[]): GameplayDiagnosticsSnapshot {
    const pos = this.player.getPosition();
    return {
      physicsReady: this.physics !== null && this.terrainInitialized,
      encounterPhase: this.encounterSystem.getPhase(),
      activeTreeColliders: this.physics?.getActiveTreeColliderCount() ?? 0,
      activeProjectiles: this.player.projectiles.activeCount,
      player: this.player.getHudState(),
      playerPosition: [pos.x, pos.y, pos.z],
      enemies: enemies.map((e) => ({
        id: e.id,
        state: e.state,
        hp: e.hp,
        maxHp: e.maxHp,
        position: e.position,
      })),
    };
  }

  private resolvePlayerSpawn(level: LevelDocument): Vec3Obj {
    const inst = level.instances.find((item) => item.prefab === 'gameplay/player_spawn');
    const tr = inst?.transform.translation;
    return tr ? { x: tr[0], y: tr[1], z: tr[2] } : { x: 0, y: 0, z: -14 };
  }

  private readonly onCanvasMouseDown = (e: MouseEvent): void => {
    if (this.paused || e.button !== 0) return;
    if (document.pointerLockElement !== this.opts.canvas && this.opts.canvas.requestPointerLock) {
      void Promise.resolve(this.opts.canvas.requestPointerLock()).catch(() => {});
    }
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.opts.canvas.removeEventListener('mousedown', this.onCanvasMouseDown);
    this.opts.scene.remove(
      this.player.group,
      this.player.projectiles.group,
      this.worldProps.group,
      this.enemySystem.group,
      this.debugGizmos.group,
    );
    this.debugGizmos.dispose();
    this.hud.dispose();
    this.encounterSystem.dispose();
    this.enemySystem.dispose();
    this.worldProps.dispose();
    this.player.dispose();
    this.physics?.dispose();
    this.physics = null;
    this.physicsAdapter = null;
    this.playerCharHandle = null;
  }
}

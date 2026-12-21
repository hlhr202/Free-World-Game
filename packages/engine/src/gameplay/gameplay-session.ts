import type { LevelDocument } from '@free-world/shared';
import type { AssetRegistry } from '../core/asset-registry';
import type { InputManager } from '../core/input';
import { PhysicsWorld, type CharacterControllerHandle } from '../physics/physics-world';
import { DebugGizmos } from '../ui/debug-gizmos';
import { GameHud } from '../ui/hud';
import { CameraRig } from './camera/camera-rig';
import { EncounterSystem } from './encounter/encounter-system';
import { EnemySystem } from './enemies/enemy-system';
import {
  buildGameplayDiagnosticsSnapshot,
  createPhysicsQueryAdapter,
  PLAYER_CAPSULE,
  renderGameplayViewsAndDiagnostics,
  resolvePlayerSpawnFromLevel,
  stepPlayerAndEnemiesCombat,
  type GameplayDiagnosticsSnapshot,
  type GameplaySessionOptions,
  type GameplayTickMetrics,
  type TerrainReadyPayload,
} from './gameplay-session-views';
import { PlayerController } from './player/player-controller';
import type { PhysicsQueryAdapter } from './weapons/weapon-types';
import { WorldPropsSystem } from './world-props';

export type {
  GameplayDiagnosticsSnapshot,
  GameplaySessionOptions,
  GameplayTickMetrics,
  TerrainReadyPayload,
};

export const MIN_ACTIVE_SIM_DT_SECONDS = 1e-4;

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
  private editMode = false;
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
      spawnPosition: resolvePlayerSpawnFromLevel(levelDoc),
    });
    this.enemySystem = new EnemySystem();
    this.enemySystem.setArchetypes(profile.enemyArchetypes);
    this.encounterSystem = new EncounterSystem(levelDoc);
    this.worldProps = new WorldPropsSystem({ prefabs, assets: options.assets });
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
        if (this.disposed) return void pw.dispose();
        this.physics = pw;
        this.physicsAdapter = createPhysicsQueryAdapter(pw);
        this.debugGizmos.setPhysicsProvider(pw);
        if (this.pendingTerrain) {
          this.initializeTerrainAndWorld(this.pendingTerrain);
          this.pendingTerrain = null;
        }
      })
      .catch((err) => console.error('[M4 PhysicsWorld Init]', err));

    const propsLoad = this.worldProps.loadAssets(assets).then(() => {
      if (!this.disposed)
        this.encounterSystem.setBeaconMaterials(this.worldProps.getBeaconMaterials());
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
    if (!this.physics) return void (this.pendingTerrain = payload);
    this.initializeTerrainAndWorld(payload);
  }

  private initializeTerrainAndWorld(payload: TerrainReadyPayload): void {
    if (!this.physics || this.disposed) return;
    const isInitialBoot = !this.terrainInitialized;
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
    this.worldProps.setPhysicsBridge(this.physics);
    this.worldProps.setTerrainSampler(payload.sampleHeightAt);
    this.worldProps.syncFromLevel(levelDoc, prefabs);
    this.worldProps.syncRockMetadata(payload.rocks);

    this.encounterSystem.setTriggerVolumesFromLevel(levelDoc);
    this.encounterSystem.setBeaconMaterials(this.worldProps.getBeaconMaterials());

    this.enemySystem.setTerrainSampler(payload.sampleHeightAt);
    this.enemySystem.setPhysicsBridge(this.physics);

    const spawn = resolvePlayerSpawnFromLevel(levelDoc);
    const spawnY = payload.sampleHeightAt(spawn.x, spawn.z);
    this.playerCharHandle ??= this.physics.createCharacterController(
      'player',
      [spawn.x, spawnY + PLAYER_CAPSULE.offsetY, spawn.z],
      PLAYER_CAPSULE.radius,
      PLAYER_CAPSULE.halfHeight,
    );
    this.player.setPhysics(this.physicsAdapter, this.playerCharHandle);

    if (isInitialBoot || this.editMode || this.paused) {
      this.enemySystem.spawnFromLevel(levelDoc);
      this.resetPlayerAtSpawn(levelDoc);
    } else {
      // Live play-mode terrain hot-rebuild: clamp player onto new ground without wiping HP/enemies
      const cur = this.player.getPosition();
      const nextGroundY = payload.sampleHeightAt(cur.x, cur.z);
      if (cur.y < nextGroundY) {
        this.physicsAdapter?.setCharacterPosition?.(this.playerCharHandle, [
          cur.x,
          nextGroundY + PLAYER_CAPSULE.offsetY,
          cur.z,
        ]);
      }
    }

    this.terrainInitialized = true;
    this.cameraRig.update({
      playerPosition: this.player.getPosition(),
      aiming: false,
      dt: 0,
      physics: this.physics,
      camera: this.editMode ? undefined : this.opts.camera,
      excludeColliderHandle: this.playerCharHandle.colliderHandle,
    });
  }

  setEditMode = (editMode: boolean): void => void (this.editMode = editMode);
  isEditMode = (): boolean => this.editMode;
  setPaused = (paused: boolean): void => void (this.paused = paused);
  isPaused = (): boolean => this.paused;
  sampleTerrainHeight = (x: number, z: number): number =>
    this.terrainSampler ? this.terrainSampler(x, z) : 0;

  getWorldState = (): GameplayDiagnosticsSnapshot =>
    buildGameplayDiagnosticsSnapshot({
      physics: this.physics,
      terrainInitialized: this.terrainInitialized,
      encounterSystem: this.encounterSystem,
      player: this.player,
      enemies: this.enemySystem.getEnemySnapshots(),
    });

  private resetPlayerAtSpawn(levelDoc: LevelDocument): void {
    const spawn = resolvePlayerSpawnFromLevel(levelDoc);
    const spawnY = this.terrainSampler ? this.terrainSampler(spawn.x, spawn.z) : spawn.y;
    this.player.reset({ x: spawn.x, y: spawnY, z: spawn.z });
    if (spawn.hasCustomRotation) {
      this.player.fsm.facingYaw = spawn.yaw;
      this.player.group.rotation.y = spawn.yaw;
    }
  }

  syncEditModeActorsFromLevel(level?: LevelDocument): void {
    if (this.disposed) return;
    const levelDoc = level ?? this.opts.store.getState().getEffectiveState('level');
    this.enemySystem.spawnFromLevel(levelDoc);
    this.encounterSystem.setTriggerVolumesFromLevel(levelDoc);
    this.encounterSystem.reset();
    this.resetPlayerAtSpawn(levelDoc);
    this.cameraRig.clearImpulse();
    this.cameraRig.update({
      playerPosition: this.player.getPosition(),
      aiming: false,
      dt: 0,
      physics: this.physics ?? undefined,
      camera: undefined,
      excludeColliderHandle: this.playerCharHandle?.colliderHandle,
    });
  }

  resetCombatEncounter(options?: { showToast?: boolean; syncCamera?: boolean }): void {
    if (this.disposed) return;
    const levelDoc = this.opts.store.getState().getEffectiveState('level');
    this.resetPlayerAtSpawn(levelDoc);
    this.enemySystem.spawnFromLevel(levelDoc);
    this.encounterSystem.setTriggerVolumesFromLevel(levelDoc);
    this.encounterSystem.reset();
    this.cameraRig.clearImpulse();
    if (options?.syncCamera && !this.editMode) {
      this.cameraRig.update({
        playerPosition: this.player.getPosition(),
        aiming: false,
        dt: 0,
        physics: this.physics ?? undefined,
        camera: this.opts.camera,
        excludeColliderHandle: this.playerCharHandle?.colliderHandle,
      });
    }
    if (options?.showToast) this.hud.showToast('场景已重置');
  }

  resetEncounter = (): void => this.resetCombatEncounter({ showToast: true });

  spawnTestEnemyInFrontOfPlayer(archetypeId?: string, distanceM = 4.5): string {
    const p = this.player.getPosition();
    const yaw = this.player.getFacingYaw();
    const [x, z] = [p.x - Math.sin(yaw) * distanceM, p.z - Math.cos(yaw) * distanceM];
    const y = this.terrainSampler ? this.terrainSampler(x, z) : p.y;
    return this.enemySystem.spawnDynamicEnemy({
      position: [x, y, z],
      yaw: Math.atan2(p.x - x, p.z - z),
      archetypeId,
    });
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

    const enemiesBefore = this.enemySystem.getEnemySnapshots();
    const shouldFreeze =
      !metrics.forceSimulationStep && (this.paused || Boolean(metrics.simulationPaused));
    if (shouldFreeze) {
      return renderGameplayViewsAndDiagnostics({
        hud: this.hud,
        debugGizmos: this.debugGizmos,
        physics: this.physics,
        terrainInitialized: this.terrainInitialized,
        player: this.player,
        encounterSystem: this.encounterSystem,
        enemies: enemiesBefore,
        input,
        camera: this.opts.camera,
        dt,
        metrics,
      });
    }

    const stepDt = dt > 0 ? dt : MIN_ACTIVE_SIM_DT_SECONDS;
    const resetTriggered = input.consumeResetHold(stepDt) || this.hudResetRequested;
    this.hudResetRequested = false;
    if (resetTriggered) this.resetEncounter();

    const { dx, dy } = input.consumePointerDelta();
    if (dx !== 0 || dy !== 0) {
      this.cameraRig.applyMouseDelta(dx, dy, this.player.isAiming());
    }

    const posBefore = this.player.getPosition();
    if (this.physics && this.treeTable && this.treeCount > 0) {
      this.physics.syncTreeTrunkPool(posBefore, this.treeTable, this.treeCount);
    }

    const enemyRes = stepPlayerAndEnemiesCombat({
      dt: stepDt,
      elapsed,
      input,
      player: this.player,
      enemySystem: this.enemySystem,
      cameraRig: this.cameraRig,
      enemiesBefore,
      terrainSampler: this.terrainSampler,
    });
    const posAfter = this.player.getPosition();

    this.physics?.step(stepDt);
    if (!metrics.skipCameraRig && !this.editMode) {
      this.cameraRig.update({
        playerPosition: posAfter,
        aiming: this.player.isAiming(),
        dt: stepDt,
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

    return renderGameplayViewsAndDiagnostics({
      hud: this.hud,
      debugGizmos: this.debugGizmos,
      physics: this.physics,
      terrainInitialized: this.terrainInitialized,
      player: this.player,
      encounterSystem: this.encounterSystem,
      enemies: enemiesAfter,
      input,
      camera: this.opts.camera,
      dt,
      metrics,
    });
  }

  private readonly onCanvasMouseDown = (e: MouseEvent): void => {
    if (this.paused || this.editMode || e.button !== 0) return;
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
    for (const d of [
      this.debugGizmos,
      this.hud,
      this.encounterSystem,
      this.enemySystem,
      this.worldProps,
      this.player,
    ]) {
      d.dispose();
    }
    this.physics?.dispose();
    this.physics = this.physicsAdapter = this.playerCharHandle = null;
  }
}

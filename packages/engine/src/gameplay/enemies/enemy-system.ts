import { AnimationClip, Group } from 'three/webgpu';
import {
  DEFAULT_GAMEPLAY_CATALOG,
  type EnemyArchetype,
  type LevelDocument,
  type LevelInstance,
} from '@free-world/shared';
import type { GltfAssetLoader } from '../../core/asset-registry';
import { computeWadeRatio, computeWadeSpeedScale } from '../player/locomotion-fsm';
import { createWaterSampleResult, type WaterQueryService } from '../water/water-query';
import type { WaterSplashSystem } from '../water/water-splash-system';
import { isInstanceEffectivelyVisible } from '../world-props-builder';
import {
  advanceEnemyAttackPhase,
  buildEnemyVisualInstance,
  clipForEnemyState,
  DEFAULT_ENEMY_AI_CONFIG,
  DEFAULT_ENEMY_COMBAT_CONFIG,
  ENEMY_CLIPS,
  enemyStateTransition,
  RIG_MEDIUM_GENERAL_URL,
  RIG_MEDIUM_MELEE_URL,
  RIG_MEDIUM_MOVEMENT_URL,
  SKELETON_BLADE_URL,
  SKELETON_SHIELD_URL,
  SKELETON_WARRIOR_URL,
  stepEnemyLocomotion,
  type EnemyAssetsBundle,
  type EnemyAttackHit,
  type EnemyClipName,
  type EnemyDefeatedEvent,
  type EnemyFrameResult,
  type EnemyPhysicsBridge,
  type EnemyRecord,
  type EnemySnapshot,
  type EnemySystemOptions,
  type Vec3Like,
} from './enemy-fsm';
import {
  buildEnemySnapshots,
  CAPSULE_HALF_HEIGHT,
  CAPSULE_RADIUS,
  createEnemyRecordAndEntity,
  extractYawFromQuaternion,
  HURTBOX_Y,
  syncEnemyEntityTraits,
} from './enemy-record-helpers';

export type {
  EnemyAttackHit,
  EnemyDefeatedEvent,
  EnemyFrameResult,
  EnemyPhysicsBridge,
  EnemySnapshot,
  EnemySystemOptions,
  Vec3Like,
};

export const ENEMY_DEEP_WATER_STOP_DEPTH_M = 1.25;
const ENEMY_FORWARD_WATER_PROBE_M = 1.0;
const ENEMY_WATER_WADE_MIN_SPEED_SCALE = 0.58;
const ENEMY_WATER_RIPPLE_INTERVAL_SEC = 0.22;

export interface DynamicEnemySpawnOptions {
  id?: string | undefined;
  position: [number, number, number];
  yaw?: number | undefined;
  archetypeId?: string | undefined;
}

export class EnemySystem {
  readonly group = new Group();
  private readonly records = new Map<string, EnemyRecord>();
  private readonly spawnTemplates: LevelInstance[] = [];
  private archetypes: Record<string, EnemyArchetype> = {
    ...DEFAULT_GAMEPLAY_CATALOG.profiles.default?.enemyArchetypes,
  };

  private physics: EnemyPhysicsBridge | null;
  private sampleTerrainHeight: ((x: number, z: number) => number) | null;
  private waterQuery: WaterQueryService | null = null;
  private waterSplash: WaterSplashSystem | null = null;
  private readonly waterSample = createWaterSampleResult();
  private readonly waterProbeSample = createWaterSampleResult();
  private readonly wakeCooldownByEnemyId = new Map<string, number>();
  private usePrimitiveFallback: boolean;
  private assetsBundle: EnemyAssetsBundle | null = null;
  private dynamicCounter = 1;
  private disposed = false;

  constructor(options: EnemySystemOptions = {}) {
    this.group.name = 'EnemySystem';
    this.physics = options.physics ?? null;
    this.sampleTerrainHeight = options.sampleTerrainHeight ?? null;
    this.usePrimitiveFallback = options.usePrimitiveFallback ?? false;
  }

  setArchetypes(archetypes: Record<string, EnemyArchetype>): void {
    this.archetypes = { ...archetypes };
    for (const rec of this.records.values()) {
      const updated = this.resolveArchetype(rec.archetypeId);
      const wasFullHp = rec.hp >= rec.maxHp;
      rec.archetype = updated;
      rec.maxHp = updated.healthMax;
      rec.hp = wasFullHp ? updated.healthMax : Math.min(rec.hp, updated.healthMax);
      syncEnemyEntityTraits(rec);
    }
  }

  setPhysicsBridge(physics: EnemyPhysicsBridge | null): void {
    this.physics = physics;
    for (const rec of this.records.values()) {
      if (rec.colliderHandle === null && this.physics && rec.state !== 'Dead') {
        rec.colliderHandle = this.physics.registerEnemyCollider(
          rec.id,
          [rec.position.x, rec.position.y + CAPSULE_HALF_HEIGHT, rec.position.z],
          CAPSULE_RADIUS,
          CAPSULE_HALF_HEIGHT,
        );
      }
    }
  }

  setTerrainSampler(sampler: ((x: number, z: number) => number) | null): void {
    this.sampleTerrainHeight = sampler;
  }

  setWaterQuery(waterQuery: WaterQueryService | null): void {
    this.waterQuery = waterQuery;
  }

  setWaterSplashSystem(waterSplash: WaterSplashSystem | null): void {
    this.waterSplash = waterSplash;
  }

  setUsePrimitiveFallback(enabled: boolean): void {
    if (this.usePrimitiveFallback === enabled) return;
    this.usePrimitiveFallback = enabled;
    for (const rec of this.records.values()) {
      if (!rec.despawnedVisual) this.rebuildVisual(rec);
    }
  }

  async loadAssets(assets: GltfAssetLoader): Promise<void> {
    if (this.disposed || this.assetsBundle) return;
    const [w, b, s, g, m, c] = await Promise.all([
      assets.loadGltf(SKELETON_WARRIOR_URL),
      assets.loadGltf(SKELETON_BLADE_URL),
      assets.loadGltf(SKELETON_SHIELD_URL),
      assets.loadGltf(RIG_MEDIUM_GENERAL_URL),
      assets.loadGltf(RIG_MEDIUM_MOVEMENT_URL),
      assets.loadGltf(RIG_MEDIUM_MELEE_URL),
    ]);
    if (this.disposed) return;

    const allClips = [...g.animations, ...m.animations, ...c.animations];
    const clips: Partial<Record<EnemyClipName, AnimationClip>> = {};
    for (const name of ENEMY_CLIPS) {
      const found = AnimationClip.findByName(allClips, name);
      if (found) clips[name] = found;
    }
    this.assetsBundle = { warriorScene: w.scene, bladeScene: b.scene, shieldScene: s.scene, clips };
    if (!this.usePrimitiveFallback) {
      for (const rec of this.records.values()) {
        if (!rec.despawnedVisual) this.rebuildVisual(rec);
      }
    }
  }

  spawnFromLevel(level: LevelDocument): void {
    this.spawnTemplates.length = 0;
    for (const inst of level.instances) {
      if (inst.prefab === 'gameplay/enemy_spawn' && isInstanceEffectivelyVisible(inst, level)) {
        this.spawnTemplates.push(inst);
      }
    }
    this.reset();
  }

  reset(customTemplates?: readonly LevelInstance[]): void {
    if (customTemplates) {
      this.spawnTemplates.length = 0;
      this.spawnTemplates.push(...customTemplates);
    }
    this.clearEnemies();
    for (const inst of this.spawnTemplates) this.spawnOne(inst);
  }

  spawnDynamicEnemy(options: DynamicEnemySpawnOptions): string {
    const id = options.id ?? `test_skeleton_${this.dynamicCounter++}`;
    if (this.records.has(id)) this.removeEnemy(id);
    const archetypeId =
      options.archetypeId ?? Object.keys(this.archetypes)[0] ?? 'placeholder_grunt';
    const [tx, ty, tz] = options.position;
    const y = this.sampleTerrainHeight ? this.sampleTerrainHeight(tx, tz) : ty;
    const rec = createEnemyRecordAndEntity({
      id,
      prefabId: 'gameplay/enemy_spawn',
      archetypeId,
      archetype: this.resolveArchetype(archetypeId),
      position: [tx, y, tz],
      yaw: options.yaw ?? 0,
      physics: this.physics,
      parentGroup: this.group,
    });
    this.rebuildVisual(rec);
    this.records.set(id, rec);
    return id;
  }

  private resolveArchetype(archetypeId: string): EnemyArchetype {
    return (
      this.archetypes[archetypeId] ?? {
        visualPrefab: 'gameplay/placeholder_enemy_visual',
        healthMax: 100,
        ai: DEFAULT_ENEMY_AI_CONFIG,
        combat: DEFAULT_ENEMY_COMBAT_CONFIG,
      }
    );
  }

  private spawnOne(inst: LevelInstance): void {
    const archetypeId = inst.enemyArchetype ?? 'placeholder_grunt';
    const [tx, ty, tz] = inst.transform.translation;
    const y = this.sampleTerrainHeight ? this.sampleTerrainHeight(tx, tz) : ty;
    const yaw = extractYawFromQuaternion(inst.transform.rotation);
    const rec = createEnemyRecordAndEntity({
      id: inst.id,
      prefabId: inst.prefab,
      archetypeId,
      archetype: this.resolveArchetype(archetypeId),
      position: [tx, y, tz],
      yaw,
      physics: this.physics,
      parentGroup: this.group,
    });
    this.rebuildVisual(rec);
    this.records.set(inst.id, rec);
  }

  private rebuildVisual(rec: EnemyRecord): void {
    rec.mixer?.stopAllAction();
    rec.root.remove(rec.visualRoot);
    const built = buildEnemyVisualInstance(this.assetsBundle, this.usePrimitiveFallback);
    rec.visualRoot = built.visualRoot;
    rec.flashMaterials = built.flashMaterials;
    rec.baseEmissives = built.baseEmissives;
    rec.mixer = built.mixer;
    rec.actions = built.actions;
    rec.currentClip = null;
    rec.root.add(built.visualRoot);
    this.playClip(rec, clipForEnemyState(rec.state, false));
  }

  private playClip(rec: EnemyRecord, clipName: EnemyClipName): void {
    if (!rec.mixer || rec.currentClip === clipName) return;
    const nextAction = rec.actions[clipName];
    if (!nextAction) return;
    const prev = rec.currentClip ? rec.actions[rec.currentClip] : undefined;
    nextAction.reset();
    nextAction.play();
    if (prev && prev !== nextAction) prev.crossFadeTo(nextAction, 0.12, false);
    rec.currentClip = clipName;
  }

  applyDamage(enemyId: string, damage: number, knockbackVec?: Vec3Like): boolean {
    const rec = this.records.get(enemyId);
    if (!rec || rec.state === 'Dead' || damage <= 0) return false;
    rec.hp = Math.max(0, rec.hp - damage);
    rec.hitFlashTimer = 0.15;
    rec.damageTakenThisFrame = true;
    if (knockbackVec) {
      const len = Math.hypot(knockbackVec.x, knockbackVec.z);
      if (len > 1e-4) {
        rec.knockbackVel.set((knockbackVec.x / len) * 6.0, 0, (knockbackVec.z / len) * 6.0);
        rec.knockbackTimer = 0.18;
      }
    }
    if (rec.hp <= 0) {
      rec.state = 'Dead';
      rec.stateTimer = rec.archetype.ai.deathDuration;
      rec.attackPhase = null;
      this.playClip(rec, 'Death_A');
    }
    syncEnemyEntityTraits(rec);
    return true;
  }

  update(
    dt: number,
    playerPos: Vec3Like | null,
    playerDead = false,
    elapsedSec = 0,
  ): EnemyFrameResult {
    const activeAttackHits: EnemyAttackHit[] = [];
    const defeatedEvents: EnemyDefeatedEvent[] = [];
    let aliveCount = 0;
    const stepDt = Math.max(0, dt);
    for (const rec of this.records.values()) {
      this.stepEnemy(
        rec,
        stepDt,
        elapsedSec,
        playerPos,
        playerDead,
        activeAttackHits,
        defeatedEvents,
      );
      if (rec.state !== 'Dead') aliveCount++;
    }
    return { activeAttackHits, defeatedEvents, aliveCount };
  }

  private stepEnemy(
    rec: EnemyRecord,
    stepDt: number,
    elapsedSec: number,
    playerPos: Vec3Like | null,
    playerDead: boolean,
    hits: EnemyAttackHit[],
    defeated: EnemyDefeatedEvent[],
  ): void {
    rec.attackCooldownTimer = Math.max(0, rec.attackCooldownTimer - stepDt);
    if (rec.hitFlashTimer > 0) {
      rec.hitFlashTimer = Math.max(0, rec.hitFlashTimer - stepDt);
      for (const [index, mat] of rec.flashMaterials.entries()) {
        if (rec.hitFlashTimer > 0) {
          mat.emissive.setRGB(1.8, 0.35, 0.25);
        } else {
          const baseEmissive = rec.baseEmissives[index];
          if (baseEmissive) mat.emissive.copy(baseEmissive);
        }
      }
    }
    if (rec.state === 'Dead') {
      if (!rec.defeatedEmitted) {
        rec.defeatedEmitted = true;
        defeated.push({
          enemyId: rec.id,
          position: [rec.position.x, rec.position.y, rec.position.z],
        });
      }
      rec.stateTimer = Math.max(0, rec.stateTimer - stepDt);
      rec.mixer?.update(stepDt);
      if (rec.stateTimer <= 0 && !rec.despawnedVisual) {
        rec.despawnedVisual = true;
        rec.root.visible = false;
        if (rec.colliderHandle !== null && this.physics) {
          this.physics.unregisterCollider(rec.colliderHandle);
          rec.colliderHandle = null;
        }
      }
      rec.damageTakenThisFrame = false;
      syncEnemyEntityTraits(rec);
      return;
    }

    const { ai, combat } = rec.archetype;
    const dx = playerPos && !playerDead ? playerPos.x - rec.position.x : 0;
    const dz = playerPos && !playerDead ? playerPos.z - rec.position.z : 0;
    const dist = playerPos && !playerDead ? Math.hypot(dx, dz) : Number.POSITIVE_INFINITY;
    const dirX = dist > 1e-5 && Number.isFinite(dist) ? dx / dist : 0;
    const dirZ = dist > 1e-5 && Number.isFinite(dist) ? dz / dist : 0;

    let attackCompleted = false;
    if (rec.state === 'Attack' && rec.attackPhase !== null) {
      const adv = advanceEnemyAttackPhase(rec.attackPhase, rec.attackTimer, stepDt, combat);
      rec.attackPhase = adv.phase;
      rec.attackTimer = adv.timer;
      if (rec.attackPhase === 'Active' && !rec.attackDealtHit) {
        rec.attackDealtHit = true;
        hits.push({
          enemyId: rec.id,
          center: [
            rec.position.x + Math.sin(rec.yaw) * combat.attackHitboxOffset,
            rec.position.y + HURTBOX_Y,
            rec.position.z + Math.cos(rec.yaw) * combat.attackHitboxOffset,
          ],
          radius: combat.attackHitboxRadius,
          damage: combat.attackHitboxDamage,
        });
      }
      if (adv.completed) {
        attackCompleted = true;
        rec.attackPhase = null;
        rec.attackCooldownTimer = combat.attackCooldownDuration;
      }
    }

    if (rec.state === 'Alert' || rec.state === 'Hit') {
      rec.stateTimer = Math.max(0, rec.stateTimer - stepDt);
    }
    const nextState = enemyStateTransition({
      currentState: rec.state,
      playerDistance: dist,
      aggroRange: ai.aggroRange,
      leashFactor: ai.leashFactor,
      attackRange: ai.attackRange,
      attackCooldownReady: rec.attackCooldownTimer <= 0,
      hp: rec.hp,
      stateTimerRemaining: rec.stateTimer,
      damageTakenThisFrame: rec.damageTakenThisFrame,
      attackCompleted,
    });
    if (nextState !== rec.state) {
      rec.state = nextState;
      rec.attackPhase = nextState === 'Attack' ? 'Startup' : null;
      rec.attackTimer = nextState === 'Attack' ? combat.attackStartupDuration : 0;
      rec.attackDealtHit = false;
      rec.stateTimer =
        nextState === 'Alert'
          ? ai.alertDuration
          : nextState === 'Hit'
            ? ai.hitReactionDuration
            : nextState === 'Dead'
              ? ai.deathDuration
              : 0;
    }

    let wadingSpeedScale = 1.0;
    let wadeRatio = 0;
    let submergedDepthM = 0;
    let flowVx = 0;
    let flowVz = 0;
    let surfaceY = rec.position.y;
    let blockedByDeepWater = false;

    if (this.waterQuery && this.waterQuery.hasFieldData()) {
      const sample = this.waterQuery.sampleWaterAt(
        rec.position.x,
        rec.position.z,
        elapsedSec,
        this.waterSample,
      );
      if (sample.hasWater) {
        surfaceY = sample.surfaceY;
        submergedDepthM = Math.max(0, sample.surfaceY - rec.position.y);
        wadingSpeedScale = computeWadeSpeedScale(submergedDepthM, ENEMY_WATER_WADE_MIN_SPEED_SCALE);
        wadeRatio = computeWadeRatio(submergedDepthM);
        flowVx = sample.flowVx;
        flowVz = sample.flowVz;
      }

      if (rec.state === 'Chase' && dist > 1e-4) {
        const probeX = rec.position.x + dirX * ENEMY_FORWARD_WATER_PROBE_M;
        const probeZ = rec.position.z + dirZ * ENEMY_FORWARD_WATER_PROBE_M;
        const probe = this.waterQuery.sampleWaterAt(
          probeX,
          probeZ,
          elapsedSec,
          this.waterProbeSample,
        );
        const probeGroundY = this.sampleTerrainHeight
          ? this.sampleTerrainHeight(probeX, probeZ)
          : probe.bedY;
        const probeDepthM = probe.hasWater ? Math.max(0, probe.surfaceY - probeGroundY) : 0;
        if (probeDepthM >= ENEMY_DEEP_WATER_STOP_DEPTH_M) {
          blockedByDeepWater = true;
        }
      }
    }

    const effectiveChaseSpeed = blockedByDeepWater ? 0 : ai.chaseSpeed * wadingSpeedScale;
    const prevX = rec.position.x;
    const prevZ = rec.position.z;
    const loco = stepEnemyLocomotion({
      state: rec.state,
      posX: rec.position.x,
      posZ: rec.position.z,
      spawnX: rec.spawnPos.x,
      spawnZ: rec.spawnPos.z,
      dirX,
      dirZ,
      distToPlayer: dist,
      yaw: rec.yaw,
      chaseSpeed: effectiveChaseSpeed,
      knockbackVelX: rec.knockbackVel.x,
      knockbackVelZ: rec.knockbackVel.z,
      knockbackTimer: rec.knockbackTimer,
      dt: stepDt,
    });
    rec.position.x = loco.posX + flowVx * wadeRatio * stepDt;
    rec.position.z = loco.posZ + flowVz * wadeRatio * stepDt;
    rec.yaw = loco.yaw;
    rec.knockbackTimer = loco.knockbackTimer;
    if (this.sampleTerrainHeight) {
      rec.position.y = this.sampleTerrainHeight(rec.position.x, rec.position.z);
    }

    const movedDist = Math.hypot(rec.position.x - prevX, rec.position.z - prevZ);
    const enemyMoved = !blockedByDeepWater && loco.moving && movedDist > 1e-4;
    if (this.waterQuery && submergedDepthM >= 0.02 && enemyMoved) {
      const nextWakeCooldown = (this.wakeCooldownByEnemyId.get(rec.id) ?? 0) - stepDt;
      if (nextWakeCooldown <= 0) {
        const vx = stepDt > 1e-5 ? (rec.position.x - prevX) / stepDt : 0;
        const vz = stepDt > 1e-5 ? (rec.position.z - prevZ) / stepDt : 0;
        this.waterQuery.emitRippleImpulse({
          worldX: rec.position.x,
          worldZ: rec.position.z,
          radiusM: 0.45,
          strength: 0.25 + wadeRatio * 0.25,
          velocityX: vx,
          velocityZ: vz,
        });
        this.waterSplash?.emitFootstepSplash(
          rec.position.x,
          surfaceY,
          rec.position.z,
          0.65 + wadeRatio * 0.45,
        );
        this.wakeCooldownByEnemyId.set(rec.id, ENEMY_WATER_RIPPLE_INTERVAL_SEC);
      } else {
        this.wakeCooldownByEnemyId.set(rec.id, nextWakeCooldown);
      }
    }

    rec.root.position.copy(rec.position);
    rec.root.rotation.set(0, rec.yaw, 0);
    if (rec.colliderHandle !== null && this.physics) {
      this.physics.updateKinematicCollider(rec.colliderHandle, [
        rec.position.x,
        rec.position.y + CAPSULE_HALF_HEIGHT,
        rec.position.z,
      ]);
    }
    const desiredClip = clipForEnemyState(rec.state, enemyMoved);
    this.playClip(rec, desiredClip);
    const walkAction = rec.actions['Walking_A'];
    if (walkAction && rec.currentClip === 'Walking_A') {
      walkAction.timeScale = Math.max(0.45, wadingSpeedScale);
    }
    rec.mixer?.update(stepDt);
    rec.damageTakenThisFrame = false;
    syncEnemyEntityTraits(rec);
  }

  getEnemySnapshots(): EnemySnapshot[] {
    return buildEnemySnapshots(this.records.values());
  }

  private removeEnemy(id: string): void {
    const rec = this.records.get(id);
    if (!rec) return;
    rec.mixer?.stopAllAction();
    this.group.remove(rec.root);
    if (rec.colliderHandle !== null && this.physics) {
      this.physics.unregisterCollider(rec.colliderHandle);
    }
    if (rec.entity.isAlive()) rec.entity.destroy();
    this.wakeCooldownByEnemyId.delete(id);
    this.records.delete(id);
  }

  clearEnemies(): void {
    for (const id of Array.from(this.records.keys())) this.removeEnemy(id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearEnemies();
    this.assetsBundle = null;
  }
}

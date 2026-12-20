import { AnimationClip, Group, Vector3 } from 'three/webgpu';
import type { AssetRegistry } from '../../core/asset-registry';
import {
  ColliderRef,
  EnemyAiTrait,
  EnemyTag,
  HealthTrait,
  Object3DRef,
  PrefabInstanceId,
  TransformTrait,
  world,
} from '../../core/world';
import { DEFAULT_GAMEPLAY_CATALOG } from '../../data/gameplay';
import type { EnemyArchetype } from '../../schemas/gameplay';
import type { LevelDocument, LevelInstance } from '../../schemas/level';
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

export type {
  EnemyAttackHit,
  EnemyDefeatedEvent,
  EnemyFrameResult,
  EnemyPhysicsBridge,
  EnemySnapshot,
  EnemySystemOptions,
  Vec3Like,
};

const CAPSULE_RADIUS = 0.4;
const CAPSULE_HALF_HEIGHT = 0.5;
const HURTBOX_Y = 0.9;
const HURTBOX_RADIUS = 0.55;

export class EnemySystem {
  readonly group = new Group();
  private readonly records = new Map<string, EnemyRecord>();
  private readonly spawnTemplates: LevelInstance[] = [];
  private readonly archetypes = DEFAULT_GAMEPLAY_CATALOG.profiles.default?.enemyArchetypes ?? {};

  private physics: EnemyPhysicsBridge | null;
  private sampleTerrainHeight: ((x: number, z: number) => number) | null;
  private usePrimitiveFallback: boolean;
  private assetsBundle: EnemyAssetsBundle | null = null;
  private disposed = false;

  constructor(options: EnemySystemOptions = {}) {
    this.group.name = 'EnemySystem';
    this.physics = options.physics ?? null;
    this.sampleTerrainHeight = options.sampleTerrainHeight ?? null;
    this.usePrimitiveFallback = options.usePrimitiveFallback ?? false;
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

  setUsePrimitiveFallback(enabled: boolean): void {
    if (this.usePrimitiveFallback === enabled) return;
    this.usePrimitiveFallback = enabled;
    for (const rec of this.records.values()) {
      if (!rec.despawnedVisual) this.rebuildVisual(rec);
    }
  }

  async loadAssets(assets: AssetRegistry): Promise<void> {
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
      if (inst.prefab === 'gameplay/enemy_spawn') this.spawnTemplates.push(inst);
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

  private spawnOne(inst: LevelInstance): void {
    const archetypeId = inst.enemyArchetype ?? 'placeholder_grunt';
    const archetype: EnemyArchetype = this.archetypes[archetypeId] ?? {
      visualPrefab: 'gameplay/placeholder_enemy_visual',
      healthMax: 100,
      ai: DEFAULT_ENEMY_AI_CONFIG,
      combat: DEFAULT_ENEMY_COMBAT_CONFIG,
    };
    const [tx, ty, tz] = inst.transform.translation;
    const y = this.sampleTerrainHeight ? this.sampleTerrainHeight(tx, tz) : ty;
    const spawnPos = new Vector3(tx, y, tz);
    const root = new Group();
    root.name = `Enemy_${inst.id}`;
    root.position.copy(spawnPos);
    this.group.add(root);

    const colliderHandle = this.physics
      ? this.physics.registerEnemyCollider(
          inst.id,
          [tx, y + CAPSULE_HALF_HEIGHT, tz],
          CAPSULE_RADIUS,
          CAPSULE_HALF_HEIGHT,
        )
      : null;

    const entity = world.spawn(
      EnemyTag(),
      PrefabInstanceId({ instanceId: inst.id, prefabId: inst.prefab }),
      TransformTrait({ px: tx, py: y, pz: tz, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 }),
      HealthTrait({ current: archetype.healthMax, max: archetype.healthMax, dead: false }),
      EnemyAiTrait({
        archetypeId,
        state: 'Idle',
        stateTimer: 0,
        attackCooldownTimer: 0,
        spawnX: tx,
        spawnY: y,
        spawnZ: tz,
      }),
      Object3DRef(root),
      ColliderRef(colliderHandle !== null ? { handle: colliderHandle } : null),
    );

    const rec: EnemyRecord = {
      id: inst.id,
      archetypeId,
      archetype,
      entity,
      root,
      visualRoot: new Group(),
      flashMaterials: [],
      baseEmissives: [],
      mixer: null,
      actions: {},
      currentClip: null,
      colliderHandle,
      spawnPos: spawnPos.clone(),
      position: spawnPos.clone(),
      yaw: 0,
      state: 'Idle',
      stateTimer: 0,
      attackCooldownTimer: 0,
      attackPhase: null,
      attackTimer: 0,
      attackDealtHit: false,
      hp: archetype.healthMax,
      maxHp: archetype.healthMax,
      damageTakenThisFrame: false,
      hitFlashTimer: 0,
      knockbackVel: new Vector3(),
      knockbackTimer: 0,
      defeatedEmitted: false,
      despawnedVisual: false,
    };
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
    this.syncEntityTraits(rec);
    return true;
  }

  update(dt: number, playerPos: Vec3Like | null, playerDead = false): EnemyFrameResult {
    const activeAttackHits: EnemyAttackHit[] = [];
    const defeatedEvents: EnemyDefeatedEvent[] = [];
    let aliveCount = 0;
    const stepDt = Math.max(0, dt);
    for (const rec of this.records.values()) {
      this.stepEnemy(rec, stepDt, playerPos, playerDead, activeAttackHits, defeatedEvents);
      if (rec.state !== 'Dead') aliveCount++;
    }
    return { activeAttackHits, defeatedEvents, aliveCount };
  }

  private stepEnemy(
    rec: EnemyRecord,
    stepDt: number,
    playerPos: Vec3Like | null,
    playerDead: boolean,
    hits: EnemyAttackHit[],
    defeated: EnemyDefeatedEvent[],
  ): void {
    rec.attackCooldownTimer = Math.max(0, rec.attackCooldownTimer - stepDt);
    if (rec.hitFlashTimer > 0) {
      rec.hitFlashTimer = Math.max(0, rec.hitFlashTimer - stepDt);
      for (let i = 0; i < rec.flashMaterials.length; i++) {
        const mat = rec.flashMaterials[i]!;
        if (rec.hitFlashTimer > 0) mat.emissive.setRGB(1.8, 0.35, 0.25);
        else mat.emissive.copy(rec.baseEmissives[i]!);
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
      this.syncEntityTraits(rec);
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

    if (rec.state === 'Alert' || rec.state === 'Hit')
      rec.stateTimer = Math.max(0, rec.stateTimer - stepDt);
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
      chaseSpeed: ai.chaseSpeed,
      knockbackVelX: rec.knockbackVel.x,
      knockbackVelZ: rec.knockbackVel.z,
      knockbackTimer: rec.knockbackTimer,
      dt: stepDt,
    });
    rec.position.x = loco.posX;
    rec.position.z = loco.posZ;
    rec.yaw = loco.yaw;
    rec.knockbackTimer = loco.knockbackTimer;
    if (this.sampleTerrainHeight)
      rec.position.y = this.sampleTerrainHeight(rec.position.x, rec.position.z);
    rec.root.position.copy(rec.position);
    rec.root.rotation.set(0, rec.yaw, 0);
    if (rec.colliderHandle !== null && this.physics) {
      this.physics.updateKinematicCollider(rec.colliderHandle, [
        rec.position.x,
        rec.position.y + CAPSULE_HALF_HEIGHT,
        rec.position.z,
      ]);
    }
    this.playClip(rec, clipForEnemyState(rec.state, loco.moving));
    rec.mixer?.update(stepDt);
    rec.damageTakenThisFrame = false;
    this.syncEntityTraits(rec);
  }

  getEnemySnapshots(): EnemySnapshot[] {
    const out: EnemySnapshot[] = [];
    for (const rec of this.records.values()) {
      const activeHitbox =
        rec.state === 'Attack' && rec.attackPhase === 'Active'
          ? {
              center: [
                rec.position.x + Math.sin(rec.yaw) * rec.archetype.combat.attackHitboxOffset,
                rec.position.y + HURTBOX_Y,
                rec.position.z + Math.cos(rec.yaw) * rec.archetype.combat.attackHitboxOffset,
              ] as [number, number, number],
              radius: rec.archetype.combat.attackHitboxRadius,
            }
          : null;
      out.push({
        id: rec.id,
        entityId: Number(rec.entity),
        archetypeId: rec.archetypeId,
        state: rec.state,
        hp: rec.hp,
        maxHp: rec.maxHp,
        position: [rec.position.x, rec.position.y, rec.position.z],
        hurtboxCenter: [rec.position.x, rec.position.y + HURTBOX_Y, rec.position.z],
        hurtboxRadius: HURTBOX_RADIUS,
        activeHitbox,
        hitFlashActive: rec.hitFlashTimer > 0,
      });
    }
    return out;
  }

  clearEnemies(): void {
    for (const rec of this.records.values()) {
      rec.mixer?.stopAllAction();
      this.group.remove(rec.root);
      if (rec.colliderHandle !== null && this.physics)
        this.physics.unregisterCollider(rec.colliderHandle);
      if (rec.entity.isAlive()) rec.entity.destroy();
    }
    this.records.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearEnemies();
    this.assetsBundle = null;
  }

  private syncEntityTraits(rec: EnemyRecord): void {
    if (!rec.entity.isAlive()) return;
    const q = rec.root.quaternion;
    rec.entity.set(TransformTrait, {
      px: rec.position.x,
      py: rec.position.y,
      pz: rec.position.z,
      qx: q.x,
      qy: q.y,
      qz: q.z,
      qw: q.w,
      sx: 1,
      sy: 1,
      sz: 1,
    });
    rec.entity.set(HealthTrait, { current: rec.hp, max: rec.maxHp, dead: rec.hp <= 0 });
    rec.entity.set(EnemyAiTrait, {
      archetypeId: rec.archetypeId,
      state: rec.state,
      stateTimer: rec.stateTimer,
      attackCooldownTimer: rec.attackCooldownTimer,
      spawnX: rec.spawnPos.x,
      spawnY: rec.spawnPos.y,
      spawnZ: rec.spawnPos.z,
    });
  }
}

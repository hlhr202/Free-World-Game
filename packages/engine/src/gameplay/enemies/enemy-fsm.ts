import {
  type AnimationClip,
  AnimationMixer,
  Color,
  Group,
  LoopOnce,
  LoopRepeat,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  type AnimationAction,
  type Object3D,
  type Vector3,
} from 'three/webgpu';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { Entity } from 'koota';
import type { EnemyAiState } from '../../core/world';
import type { EnemyArchetype } from '@free-world/shared';

export type EnemyAttackPhase = 'Startup' | 'Active' | 'Recovery';

export const SKELETON_WARRIOR_URL =
  '/models/KayKit_Skeletons_1.1_FREE/characters/gltf/Skeleton_Warrior.glb';
export const SKELETON_BLADE_URL =
  '/models/KayKit_Skeletons_1.1_FREE/assets/gltf/Skeleton_Blade.gltf';
export const SKELETON_SHIELD_URL =
  '/models/KayKit_Skeletons_1.1_FREE/assets/gltf/Skeleton_Shield_Small_A.gltf';
export const RIG_MEDIUM_GENERAL_URL =
  '/models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/Rig_Medium_General.glb';
export const RIG_MEDIUM_MOVEMENT_URL =
  '/models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/Rig_Medium_MovementBasic.glb';
export const RIG_MEDIUM_MELEE_URL =
  '/models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/Rig_Medium_CombatMelee.glb';

export const ENEMY_CLIPS = [
  'Idle_A',
  'Walking_A',
  'Melee_1H_Attack_Chop',
  'Hit_A',
  'Death_A',
] as const;
export type EnemyClipName = (typeof ENEMY_CLIPS)[number];

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface EnemyPhysicsBridge {
  registerEnemyCollider(
    enemyId: string,
    position: [number, number, number],
    radius: number,
    halfHeight: number,
  ): number;
  updateKinematicCollider(handle: number, position: [number, number, number]): void;
  unregisterCollider(handle: number): void;
}

export interface EnemyAttackHit {
  enemyId: string;
  center: [number, number, number];
  radius: number;
  damage: number;
}

export interface EnemyDefeatedEvent {
  enemyId: string;
  position: [number, number, number];
}

export interface EnemySnapshot {
  id: string;
  entityId: number;
  archetypeId: string;
  state: EnemyAiState;
  hp: number;
  maxHp: number;
  position: [number, number, number];
  hurtboxCenter: [number, number, number];
  hurtboxRadius: number;
  activeHitbox: { center: [number, number, number]; radius: number } | null;
  hitFlashActive: boolean;
}

export interface EnemyFrameResult {
  activeAttackHits: EnemyAttackHit[];
  defeatedEvents: EnemyDefeatedEvent[];
  aliveCount: number;
}

export interface EnemyAiConfig {
  aggroRange: number;
  leashFactor: number;
  alertDuration: number;
  hitReactionDuration: number;
  deathDuration: number;
  chaseSpeed: number;
  attackRange: number;
}

export interface EnemyCombatConfig {
  attackStartupDuration: number;
  attackActiveDuration: number;
  attackRecoveryDuration: number;
  attackHitboxOffset: number;
  attackHitboxRadius: number;
  attackHitboxDamage: number;
  attackCooldownDuration: number;
}

export const DEFAULT_ENEMY_AI_CONFIG: EnemyAiConfig = {
  aggroRange: 7.0,
  leashFactor: 1.5,
  alertDuration: 0.4,
  hitReactionDuration: 0.3,
  deathDuration: 0.6,
  chaseSpeed: 3.0,
  attackRange: 1.6,
};

export const DEFAULT_ENEMY_COMBAT_CONFIG: EnemyCombatConfig = {
  attackStartupDuration: 0.35,
  attackActiveDuration: 0.12,
  attackRecoveryDuration: 0.45,
  attackHitboxOffset: 1.0,
  attackHitboxRadius: 0.9,
  attackHitboxDamage: 15.0,
  attackCooldownDuration: 1.0,
};

export interface EnemyTransitionContext {
  currentState: EnemyAiState;
  playerDistance: number;
  aggroRange: number;
  leashFactor: number;
  attackRange: number;
  attackCooldownReady: boolean;
  hp: number;
  stateTimerRemaining: number;
  damageTakenThisFrame: boolean;
  attackCompleted: boolean;
}

export function computeLeashDistance(aggroRange: number, leashFactor: number): number {
  return aggroRange * leashFactor;
}

export function clipForEnemyState(state: EnemyAiState, moving: boolean): EnemyClipName {
  if (state === 'Dead') return 'Death_A';
  if (state === 'Hit') return 'Hit_A';
  if (state === 'Attack') return 'Melee_1H_Attack_Chop';
  if (state === 'Chase' || (state === 'Idle' && moving)) return 'Walking_A';
  return 'Idle_A';
}

export function enemyStateTransition(ctx: EnemyTransitionContext): EnemyAiState {
  if (ctx.hp <= 0) return 'Dead';
  if (ctx.damageTakenThisFrame) return 'Hit';

  const leashDistance = computeLeashDistance(ctx.aggroRange, ctx.leashFactor);
  switch (ctx.currentState) {
    case 'Dead':
      return 'Dead';
    case 'Hit':
      return ctx.stateTimerRemaining <= 0 ? 'Chase' : 'Hit';
    case 'Idle':
      return ctx.playerDistance < ctx.aggroRange ? 'Alert' : 'Idle';
    case 'Alert':
      return ctx.stateTimerRemaining <= 0 ? 'Chase' : 'Alert';
    case 'Chase':
      if (ctx.playerDistance > leashDistance) return 'Idle';
      if (ctx.playerDistance <= ctx.attackRange && ctx.attackCooldownReady) return 'Attack';
      return 'Chase';
    case 'Attack':
      if (!ctx.attackCompleted) return 'Attack';
      return ctx.playerDistance > leashDistance ? 'Idle' : 'Chase';
    default: {
      const exhaustiveCheck: never = ctx.currentState;
      return exhaustiveCheck;
    }
  }
}

export interface EnemyLocomotionInput {
  state: EnemyAiState;
  posX: number;
  posZ: number;
  spawnX: number;
  spawnZ: number;
  dirX: number;
  dirZ: number;
  distToPlayer: number;
  yaw: number;
  chaseSpeed: number;
  knockbackVelX: number;
  knockbackVelZ: number;
  knockbackTimer: number;
  dt: number;
}

export interface EnemyLocomotionOutput {
  posX: number;
  posZ: number;
  yaw: number;
  knockbackTimer: number;
  moving: boolean;
}

export function stepEnemyLocomotion(input: EnemyLocomotionInput): EnemyLocomotionOutput {
  let { posX, posZ, yaw, knockbackTimer } = input;
  let moving = false;

  if (knockbackTimer > 0) {
    const moveDt = Math.min(input.dt, knockbackTimer);
    posX += input.knockbackVelX * moveDt;
    posZ += input.knockbackVelZ * moveDt;
    knockbackTimer = Math.max(0, knockbackTimer - input.dt);
  } else if (input.state === 'Chase' && input.distToPlayer > 1e-4) {
    posX += input.dirX * input.chaseSpeed * input.dt;
    posZ += input.dirZ * input.chaseSpeed * input.dt;
    yaw = Math.atan2(input.dirX, input.dirZ);
    moving = true;
  } else if (input.state === 'Alert' && input.distToPlayer > 1e-4) {
    yaw = Math.atan2(input.dirX, input.dirZ);
  } else if (input.state === 'Idle') {
    const sx = input.spawnX - posX;
    const sz = input.spawnZ - posZ;
    const sDist = Math.hypot(sx, sz);
    if (sDist > 0.25) {
      const step = Math.min(sDist, input.chaseSpeed * 0.8 * input.dt);
      posX += (sx / sDist) * step;
      posZ += (sz / sDist) * step;
      yaw = Math.atan2(sx, sz);
      moving = true;
    }
  }

  return { posX, posZ, yaw, knockbackTimer, moving };
}

export interface EnemyAttackAdvanceResult {
  phase: EnemyAttackPhase;
  timer: number;
  enteredActive: boolean;
  exitedActive: boolean;
  completed: boolean;
}

export function advanceEnemyAttackPhase(
  initialPhase: EnemyAttackPhase,
  initialTimer: number,
  dt: number,
  combat: Pick<
    EnemyCombatConfig,
    'attackStartupDuration' | 'attackActiveDuration' | 'attackRecoveryDuration'
  >,
): EnemyAttackAdvanceResult {
  let phase = initialPhase;
  let remainingDt = Math.max(0, dt);
  let timer = Math.max(0, initialTimer);
  let enteredActive = false;
  let exitedActive = false;
  let completed = false;

  while (remainingDt > 0 && !completed) {
    if (remainingDt < timer) {
      timer -= remainingDt;
      remainingDt = 0;
      break;
    }
    remainingDt -= timer;
    if (phase === 'Startup') {
      phase = 'Active';
      enteredActive = true;
      timer = Math.max(0, combat.attackActiveDuration);
      if (timer === 0) {
        exitedActive = true;
        phase = 'Recovery';
        timer = Math.max(0, combat.attackRecoveryDuration);
        if (timer === 0) completed = true;
      }
    } else if (phase === 'Active') {
      phase = 'Recovery';
      exitedActive = true;
      timer = Math.max(0, combat.attackRecoveryDuration);
      if (timer === 0) completed = true;
    } else {
      timer = 0;
      completed = true;
    }
  }

  return { phase, timer, enteredActive, exitedActive, completed };
}

export interface EnemySystemOptions {
  physics?: EnemyPhysicsBridge | null;
  sampleTerrainHeight?: (x: number, z: number) => number;
  usePrimitiveFallback?: boolean;
}

export interface EnemyRecord {
  id: string;
  archetypeId: string;
  archetype: EnemyArchetype;
  entity: Entity;
  root: Group;
  visualRoot: Object3D;
  flashMaterials: MeshStandardMaterial[];
  baseEmissives: Color[];
  mixer: AnimationMixer | null;
  actions: Partial<Record<EnemyClipName, AnimationAction>>;
  currentClip: EnemyClipName | null;
  colliderHandle: number | null;
  spawnPos: Vector3;
  position: Vector3;
  yaw: number;
  state: EnemyAiState;
  stateTimer: number;
  attackCooldownTimer: number;
  attackPhase: EnemyAttackPhase | null;
  attackTimer: number;
  attackDealtHit: boolean;
  hp: number;
  maxHp: number;
  damageTakenThisFrame: boolean;
  hitFlashTimer: number;
  knockbackVel: Vector3;
  knockbackTimer: number;
  defeatedEmitted: boolean;
  despawnedVisual: boolean;
}

export interface EnemyAssetsBundle {
  warriorScene: Object3D;
  bladeScene: Object3D;
  shieldScene: Object3D;
  clips: Partial<Record<EnemyClipName, AnimationClip>>;
}

export interface EnemyVisualBuildResult {
  visualRoot: Object3D;
  flashMaterials: MeshStandardMaterial[];
  baseEmissives: Color[];
  mixer: AnimationMixer | null;
  actions: Partial<Record<EnemyClipName, AnimationAction>>;
}

function prepSkinnedMaterials(root: Object3D): {
  materials: MeshStandardMaterial[];
  baseEmissives: Color[];
} {
  const materials: MeshStandardMaterial[] = [];
  const baseEmissives: Color[] = [];
  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (!mesh.material) return;
    if (Array.isArray(mesh.material)) {
      const clonedList = mesh.material.map((materialItem) => materialItem.clone());
      mesh.material = clonedList;
      for (const mat of clonedList) {
        if (mat instanceof MeshStandardMaterial) {
          materials.push(mat);
          baseEmissives.push(mat.emissive.clone());
        }
      }
    } else {
      const clonedMat = mesh.material.clone();
      mesh.material = clonedMat;
      if (clonedMat instanceof MeshStandardMaterial) {
        materials.push(clonedMat);
        baseEmissives.push(clonedMat.emissive.clone());
      }
    }
  });
  return { materials, baseEmissives };
}

export function buildEnemyVisualInstance(
  assetsBundle: EnemyAssetsBundle | null,
  usePrimitiveFallback: boolean,
): EnemyVisualBuildResult {
  if (!usePrimitiveFallback && assetsBundle) {
    const cloned = cloneSkinned(assetsBundle.warriorScene);
    for (const [slotName, sceneObj] of [
      ['handslot.r', assetsBundle.bladeScene],
      ['handslot.l', assetsBundle.shieldScene],
    ] as const) {
      cloned.getObjectByName(slotName)?.add(sceneObj.clone(true));
    }
    const flash = prepSkinnedMaterials(cloned);
    const mixer = new AnimationMixer(cloned);
    const actions: Partial<Record<EnemyClipName, AnimationAction>> = {};
    for (const name of ENEMY_CLIPS) {
      const clip = assetsBundle.clips[name];
      if (!clip) continue;
      const action = mixer.clipAction(clip);
      const oneShot = name === 'Death_A' || name === 'Hit_A' || name === 'Melee_1H_Attack_Chop';
      action.setLoop(oneShot ? LoopOnce : LoopRepeat, oneShot ? 1 : Infinity);
      action.clampWhenFinished = name === 'Death_A';
      actions[name] = action;
    }
    return {
      visualRoot: cloned,
      flashMaterials: flash.materials,
      baseEmissives: flash.baseEmissives,
      mixer,
      actions,
    };
  }

  const primGroup = new Group();
  primGroup.name = 'PlaceholderEnemyVisual';
  const mat = new MeshStandardMaterial({
    color: new Color(0.3, 0.55, 0.3),
    roughness: 0.75,
    metalness: 0.1,
    emissive: new Color(0.05, 0.15, 0.05),
    emissiveIntensity: 1.0,
  });
  const mesh = new Mesh(new SphereGeometry(0.5, 16, 12), mat);
  mesh.position.y = 0.9;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  primGroup.add(mesh);
  return {
    visualRoot: primGroup,
    flashMaterials: [mat],
    baseEmissives: [mat.emissive.clone()],
    mixer: null,
    actions: {},
  };
}

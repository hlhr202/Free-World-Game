import { Group, Vector3 } from 'three/webgpu';
import type { EnemyArchetype } from '@free-world/shared';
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
import type { EnemyPhysicsBridge, EnemyRecord, EnemySnapshot } from './enemy-fsm';

export const CAPSULE_RADIUS = 0.4;
export const CAPSULE_HALF_HEIGHT = 0.5;
export const HURTBOX_Y = 0.9;
export const HURTBOX_RADIUS = 0.55;

export function extractYawFromQuaternion(rot: {
  x: number;
  y: number;
  z: number;
  w: number;
}): number {
  const sinyCosp = 2 * (rot.w * rot.y + rot.x * rot.z);
  const cosyCosp = 1 - 2 * (rot.x * rot.x + rot.y * rot.y);
  return Math.atan2(sinyCosp, cosyCosp);
}

export interface CreateEnemyRecordParams {
  id: string;
  prefabId: string;
  archetypeId: string;
  archetype: EnemyArchetype;
  position: [number, number, number];
  yaw: number;
  physics: EnemyPhysicsBridge | null;
  parentGroup: Group;
}

export function createEnemyRecordAndEntity(params: CreateEnemyRecordParams): EnemyRecord {
  const [tx, y, tz] = params.position;
  const spawnPos = new Vector3(tx, y, tz);
  const root = new Group();
  root.name = `Enemy_${params.id}`;
  root.position.copy(spawnPos);
  root.rotation.set(0, params.yaw, 0);
  root.userData['instanceId'] = params.id;
  root.userData['levelInstanceId'] = params.id;
  params.parentGroup.add(root);

  const colliderHandle = params.physics
    ? params.physics.registerEnemyCollider(
        params.id,
        [tx, y + CAPSULE_HALF_HEIGHT, tz],
        CAPSULE_RADIUS,
        CAPSULE_HALF_HEIGHT,
      )
    : null;

  const q = root.quaternion;
  const entity = world.spawn(
    EnemyTag(),
    PrefabInstanceId({ instanceId: params.id, prefabId: params.prefabId }),
    TransformTrait({
      px: tx,
      py: y,
      pz: tz,
      qx: q.x,
      qy: q.y,
      qz: q.z,
      qw: q.w,
      sx: 1,
      sy: 1,
      sz: 1,
    }),
    HealthTrait({
      current: params.archetype.healthMax,
      max: params.archetype.healthMax,
      dead: false,
    }),
    EnemyAiTrait({
      archetypeId: params.archetypeId,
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

  return {
    id: params.id,
    archetypeId: params.archetypeId,
    archetype: params.archetype,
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
    yaw: params.yaw,
    state: 'Idle',
    stateTimer: 0,
    attackCooldownTimer: 0,
    attackPhase: null,
    attackTimer: 0,
    attackDealtHit: false,
    hp: params.archetype.healthMax,
    maxHp: params.archetype.healthMax,
    damageTakenThisFrame: false,
    hitFlashTimer: 0,
    knockbackVel: new Vector3(),
    knockbackTimer: 0,
    defeatedEmitted: false,
    despawnedVisual: false,
  };
}

export function syncEnemyEntityTraits(rec: EnemyRecord): void {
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

export function buildEnemySnapshots(records: Iterable<EnemyRecord>): EnemySnapshot[] {
  const out: EnemySnapshot[] = [];
  for (const rec of records) {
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

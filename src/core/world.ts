import { createWorld, trait, type Entity, type World } from 'koota';
import type { Object3D } from 'three/webgpu';

export type LocomotionState =
  | 'Idle'
  | 'Move'
  | 'Airborne'
  | 'Dodging'
  | 'Dashing'
  | 'HitStagger'
  | 'Dead';

export type UpperActionState =
  | 'None'
  | 'Attack'
  | 'Aiming'
  | 'Casting'
  | 'Spinning'
  | 'Charging'
  | 'Reloading';

export type EnemyAiState = 'Idle' | 'Alert' | 'Chase' | 'Attack' | 'Hit' | 'Dead';

export type ObjectivePhase = 'Pending' | 'Active' | 'Completed' | 'Failed';

export type TickStage = 'fixed' | 'update' | 'late' | 'render';

export type TickHook = (dt: number, elapsed: number, world: World) => void;

export const TransformTrait = trait({
  px: 0,
  py: 0,
  pz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  sx: 1,
  sy: 1,
  sz: 1,
});

export const Object3DRef = trait(() => null as Object3D | null);
export const RigidBodyRef = trait(() => null as object | null);
export const ColliderRef = trait(() => null as object | null);

export const PlayerTag = trait();
export const EnemyTag = trait();
export const GameplayCameraTag = trait();

export const PrefabInstanceId = trait({
  instanceId: '',
  prefabId: '',
});

export const LocomotionStateTrait = trait({
  state: 'Idle' as LocomotionState,
  vx: 0,
  vy: 0,
  vz: 0,
  grounded: false,
  dodgeTimer: 0,
  dodgeCooldownTimer: 0,
  staggerTimer: 0,
});

export const CombatActionTrait = trait({
  upperAction: 'None' as UpperActionState,
  comboIndex: 0,
  phaseTimer: 0,
  comboWindowTimer: 0,
  queuedAttack: false,
  iframeTimer: 0,
  hitFlashTimer: 0,
});

export const HealthTrait = trait({
  current: 100,
  max: 100,
  dead: false,
});

export const StaminaTrait = trait({
  current: 100,
  max: 100,
  regenDelayTimer: 0,
});

export const WeaponLoadoutTrait = trait({
  activeSlot: 1,
  weaponKey: 'one_hand_melee',
  ammo: 8,
  magazine: 8,
  reloadTimer: 0,
  reloading: false,
});

export const EnemyAiTrait = trait({
  archetypeId: 'placeholder_grunt',
  state: 'Idle' as EnemyAiState,
  stateTimer: 0,
  attackCooldownTimer: 0,
  spawnX: 0,
  spawnY: 0,
  spawnZ: 0,
});

export const HitboxTrait = trait({
  ownerEntityId: -1,
  radius: 1.0,
  damage: 25,
  active: false,
  ttl: 0,
});

export const ProjectileTrait = trait({
  ownerEntityId: -1,
  vx: 0,
  vy: 0,
  vz: 0,
  gravity: 0,
  radius: 0.15,
  damage: 25,
  remainingLifetime: 3.0,
  stuck: false,
});

export const ObjectiveStateTrait = trait({
  phase: 'Pending' as ObjectivePhase,
  objectiveId: 'ruins_guardian',
  label: '目标：击败遗迹守卫',
  enemiesRemaining: 0,
});

export const world: World = createWorld();

interface RegisteredTickHook {
  id: number;
  stage: TickStage;
  priority: number;
  fn: TickHook;
}

const tickHooks: RegisteredTickHook[] = [];
let nextHookId = 1;

export function registerTickHook(stage: TickStage, fn: TickHook, priority = 0): () => void {
  const entry: RegisteredTickHook = { id: nextHookId++, stage, priority, fn };
  tickHooks.push(entry);
  tickHooks.sort((a, b) => a.priority - b.priority || a.id - b.id);
  return () => {
    const idx = tickHooks.findIndex((item) => item.id === entry.id);
    if (idx >= 0) tickHooks.splice(idx, 1);
  };
}

export function runTickHooks(
  stage: TickStage,
  dt: number,
  elapsed: number,
  targetWorld: World = world,
): void {
  for (const hook of tickHooks) {
    if (hook.stage === stage) {
      hook.fn(dt, elapsed, targetWorld);
    }
  }
}

export function clearTickHooks(stage?: TickStage): void {
  if (!stage) {
    tickHooks.length = 0;
    return;
  }
  for (let i = tickHooks.length - 1; i >= 0; i--) {
    if (tickHooks[i]?.stage === stage) tickHooks.splice(i, 1);
  }
}

export function resetWorld(targetWorld: World = world): void {
  const entities: readonly Entity[] = [...targetWorld.entities];
  for (const entity of entities) {
    const obj = entity.has(Object3DRef) ? entity.get(Object3DRef) : null;
    if (obj && obj.parent) {
      obj.parent.remove(obj);
    }
    if (entity.isAlive()) {
      entity.destroy();
    }
  }
  targetWorld.reset();
}

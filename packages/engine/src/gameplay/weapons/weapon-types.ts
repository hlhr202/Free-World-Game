import type { GameplayProfile, WeaponArchetype } from '@free-world/shared';
import type { LocomotionState, UpperActionState } from '../player/locomotion-fsm';
import { aimDirectionFromCamera, cameraRayTargetPoint, nearestEnemyInRange } from './projectiles';

export type WeaponSlot = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type WeaponClassId =
  | 'one_hand_melee'
  | 'two_hand_melee'
  | 'dual_melee'
  | 'unarmed'
  | 'bow'
  | 'two_hand_ranged'
  | 'magic';
export const WEAPON_SLOT_ORDER: readonly WeaponClassId[] = [
  'one_hand_melee',
  'two_hand_melee',
  'dual_melee',
  'unarmed',
  'bow',
  'two_hand_ranged',
  'magic',
] as const;
export const WEAPON_DISPLAY_NAMES: Readonly<Record<WeaponClassId, string>> = {
  one_hand_melee: '1H Sword',
  two_hand_melee: '2H Greatsword',
  dual_melee: 'Dual Daggers',
  unarmed: 'Unarmed',
  bow: 'Bow',
  two_hand_ranged: 'Crossbow',
  magic: 'Arcane Staff',
};

export function slotToWeaponClass(slot: number): WeaponClassId | null {
  return slot >= 1 && slot <= WEAPON_SLOT_ORDER.length
    ? (WEAPON_SLOT_ORDER[slot - 1] ?? null)
    : null;
}

export function weaponClassToSlot(weaponClass: WeaponClassId): WeaponSlot {
  const idx = WEAPON_SLOT_ORDER.indexOf(weaponClass);
  return ((idx >= 0 ? idx : 0) + 1) as WeaponSlot;
}

export const DEFAULT_COLLISION_GROUPS = {
  TERRAIN: 0x0001,
  STATIC_ENV: 0x0002,
  TREE_TRUNK: 0x0004,
  PLAYER: 0x0008,
  ENEMY: 0x0010,
  TRIGGER: 0x0020,
  PROJECTILE_QUERY: 0x0001 | 0x0002 | 0x0004 | 0x0010,
} as const;

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}
export type Vec3Tuple = [number, number, number];
export interface PhysicsHit {
  distance: number;
  point: Vec3Like;
  normal: Vec3Like;
  enemyId?: string | null | undefined;
  staticId?: string | null | undefined;
  groups?: number | undefined;
  entityId?: number | undefined;
}
export interface CharacterMoveResult {
  position: Vec3Like;
  grounded: boolean;
  appliedDelta?: Vec3Like | undefined;
}

export interface PhysicsQueryAdapter {
  readonly COLLISION_GROUPS?: Readonly<Record<string, number>> | undefined;
  castRay(
    origin: Vec3Tuple,
    dir: Vec3Tuple,
    maxDist: number,
    filterGroups: number,
    excludeHandle?: number,
  ): PhysicsHit | null;
  castSphere(
    origin: Vec3Tuple,
    radius: number,
    dir: Vec3Tuple,
    maxDist: number,
    filterGroups: number,
    excludeHandle?: number,
  ): PhysicsHit | null;
  moveCharacter(handle: unknown, desiredDelta: Vec3Like, dt: number): CharacterMoveResult;
  setCharacterPosition?(handle: unknown, pos: Vec3Tuple): void;
  setCharacterSnapToGround?(handle: unknown, snapDistanceM: number | null): void;
}

export function resolveProjectileQueryMask(
  physics: PhysicsQueryAdapter | null | undefined,
): number {
  const g = physics?.COLLISION_GROUPS;
  if (!g) return DEFAULT_COLLISION_GROUPS.PROJECTILE_QUERY;
  const explicitProjectileMask = g['PROJECTILE_QUERY'];
  if (typeof explicitProjectileMask === 'number') return explicitProjectileMask;
  return (
    (g['TERRAIN'] ?? 0x0001) |
    (g['STATIC_ENV'] ?? 0x0002) |
    (g['TREE_TRUNK'] ?? 0x0004) |
    (g['ENEMY'] ?? 0x0010)
  );
}

export interface CombatTarget {
  entityId: number;
  enemyId?: string | undefined;
  x: number;
  y: number;
  z: number;
  radius: number;
  alive: boolean;
}
export interface MeleeHitboxEvent {
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
  damage: number;
  knockbackDirX: number;
  knockbackDirZ: number;
  singleFollowKey?: string | undefined;
}
export interface MeleeHitTargetEvent {
  attackerEntityId: number;
  victimEntityId: number;
  victimEnemyId?: string | undefined;
  damage: number;
  knockbackDirX: number;
  knockbackDirZ: number;
}
export type ProjectileKind = 'arrow_bow' | 'arrow_crossbow' | 'magic_bolt' | 'magic_orb';
export interface ProjectileSpawnRequest {
  kind: ProjectileKind;
  ownerEntityId: number;
  originX: number;
  originY: number;
  originZ: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  speed: number;
  damage: number;
  radius: number;
  gravity: number;
  lifetime: number;
}
export interface CameraImpulseEvent {
  magnitude: number;
  duration: number;
}
export interface ActiveMeleeHitboxGizmo {
  x: number;
  y: number;
  z: number;
  radius: number;
  kind: 'melee' | 'spin' | 'dash';
}
export type WeaponGripPhase = 'idle' | 'fire' | 'aim';
export interface RigActionRequest {
  clip: string;
  fadeIn?: number | undefined;
  startFrac?: number | undefined;
  speed?: number | undefined;
  clampAtFrac?: number | undefined;
  loop?: boolean | undefined;
  reverse?: boolean | undefined;
}

export interface WeaponHudSnapshot {
  slot: WeaponSlot;
  weaponClass: WeaponClassId;
  displayName: string;
  upperAction: UpperActionState;
  isRanged: boolean;
  isMagic: boolean;
  aiming: boolean;
  ammo: number;
  magazine: number;
  reloading: boolean;
  reloadProgress: number;
  casting: boolean;
  castProgress: number;
  charging: boolean;
  spinning: boolean;
  comboIndex: number;
}

export interface WeaponTickInput {
  dt: number;
  elapsed: number;
  primaryPressed: boolean;
  primaryHeld: boolean;
  secondaryPressed: boolean;
  secondaryHeld: boolean;
  secondaryReleased: boolean;
  reloadPressed: boolean;
  playerX: number;
  playerY: number;
  playerZ: number;
  facingYaw: number;
  cameraYaw: number;
  cameraPitch: number;
  aimCameraPos?: Vec3Like | undefined;
  muzzleWorldPos?: Vec3Like | null | undefined;
  grounded: boolean;
  locomotion: LocomotionState;
  stamina: number;
  targets: readonly CombatTarget[];
  ownerEntityId: number;
  aimBlocked?: boolean | undefined;
  waterCombatDisabled?: boolean | undefined;
}

export interface WeaponTickOutput {
  upperAction: UpperActionState;
  staminaCost: number;
  thrustImpulseX: number;
  thrustImpulseZ: number;
  startDash: boolean;
  dashDirX: number;
  dashDirZ: number;
  forcedFacingYaw: number | null;
  gripPhase: WeaponGripPhase;
  rigAction: RigActionRequest | null;
  meleeHitboxes: MeleeHitboxEvent[];
  projectiles: ProjectileSpawnRequest[];
  debugHitboxes: ActiveMeleeHitboxGizmo[];
}

export interface WeaponStrategy {
  readonly weaponClass: WeaponClassId;
  onEquip(archetype: WeaponArchetype, profile: GameplayProfile): void;
  onUnequip(): void;
  reset(): void;
  tick(
    input: WeaponTickInput,
    archetype: WeaponArchetype,
    profile: GameplayProfile,
  ): WeaponTickOutput;
  populateHud(out: WeaponHudSnapshot): void;
}

export interface RangedAmmoState {
  current: number;
  magazine: number;
  reloadRemaining: number;
  reloadDuration: number;
}

export const nextSegmentIndex = (current: number, segmentCount: number): number =>
  segmentCount <= 1 ? 0 : (current + 1) % segmentCount;
export const comboShouldReset = (idleSinceAttack: number, resetTime: number): boolean =>
  idleSinceAttack >= resetTime;
export const bufferIsFresh = (
  queuedAt: number | null,
  now: number,
  bufferWindow: number,
): boolean => queuedAt !== null && now - queuedAt <= bufferWindow;
export const recoveryCancelOpen = (
  recoveryElapsed: number,
  recoveryDuration: number,
  cancelFraction: number,
): boolean => recoveryElapsed >= recoveryDuration * cancelFraction;

export function decideCombo(
  inRecovery: boolean,
  recoveryElapsed: number,
  recoveryDuration: number,
  cancelFraction: number,
  currentIndex: number,
  segmentCount: number,
  queuedAt: number | null,
  now: number,
  bufferWindow: number,
): { advance: boolean; nextIndex: number } {
  if (
    !inRecovery ||
    !recoveryCancelOpen(recoveryElapsed, recoveryDuration, cancelFraction) ||
    !bufferIsFresh(queuedAt, now, bufferWindow)
  ) {
    return { advance: false, nextIndex: currentIndex };
  }
  return { advance: true, nextIndex: nextSegmentIndex(currentIndex, segmentCount) };
}

export function advanceSpinTicks(
  timer: number,
  dt: number,
  tickInterval: number,
): { windows: number; residual: number } {
  if (tickInterval <= 0) return { windows: 0, residual: timer };
  let acc = timer + dt;
  let windows = 0;
  while (acc >= tickInterval) {
    acc -= tickInterval;
    windows += 1;
  }
  return { windows, residual: acc };
}

export function fireShot(ammo: RangedAmmoState): { next: RangedAmmoState; fired: boolean } {
  return ammo.reloadRemaining <= 0 && ammo.current > 0
    ? { next: { ...ammo, current: ammo.current - 1 }, fired: true }
    : { next: ammo, fired: false };
}

export function startReload(ammo: RangedAmmoState, duration: number): RangedAmmoState {
  return ammo.reloadRemaining <= 0 && ammo.current < ammo.magazine
    ? { ...ammo, reloadRemaining: duration, reloadDuration: duration }
    : ammo;
}

export function advanceReload(ammo: RangedAmmoState, dt: number): RangedAmmoState {
  if (ammo.reloadRemaining <= 0) return ammo;
  const remaining = Math.max(0, ammo.reloadRemaining - dt);
  return remaining <= 1e-6
    ? { ...ammo, current: ammo.magazine, reloadRemaining: 0 }
    : { ...ammo, reloadRemaining: remaining };
}

export const castProgress = (elapsed: number, castTime: number): number =>
  castTime <= 0 ? 1 : Math.max(0, Math.min(1, elapsed / castTime));
export const castComplete = (elapsed: number, castTime: number): boolean => elapsed >= castTime;

export function resolveMeleeTargets(
  attackerEntityId: number,
  hitboxes: readonly MeleeHitboxEvent[],
  targets: readonly CombatTarget[],
  followKeys: Map<string, Set<number>>,
  onHit?: (event: MeleeHitTargetEvent) => void,
): void {
  const activeKeys = new Set<string>();
  for (const hb of hitboxes) {
    let seen: Set<number> | null = null;
    if (hb.singleFollowKey) {
      activeKeys.add(hb.singleFollowKey);
      seen = followKeys.get(hb.singleFollowKey) ?? new Set<number>();
      followKeys.set(hb.singleFollowKey, seen);
    }
    for (const t of targets) {
      if (!t.alive || seen?.has(t.entityId)) continue;
      const rSum = hb.radius + t.radius;
      if (
        (t.x - hb.centerX) ** 2 + (t.y - hb.centerY) ** 2 + (t.z - hb.centerZ) ** 2 <=
        rSum * rSum
      ) {
        seen?.add(t.entityId);
        onHit?.({
          attackerEntityId,
          victimEntityId: t.entityId,
          victimEnemyId: t.enemyId,
          damage: hb.damage,
          knockbackDirX: hb.knockbackDirX,
          knockbackDirZ: hb.knockbackDirZ,
        });
      }
    }
  }
  for (const k of followKeys.keys()) if (!activeKeys.has(k)) followKeys.delete(k);
}

export function resolveLockedMuzzleRay(
  px: number,
  py: number,
  pz: number,
  facingYaw: number,
  spawnFwd: number,
  spawnHeight: number,
  locked: CombatTarget | null,
): { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number } {
  let dx = -Math.sin(facingYaw);
  let dz = -Math.cos(facingYaw);
  if (locked) {
    const lLen = Math.hypot(locked.x - px, locked.z - pz);
    if (lLen > 1e-6) {
      dx = (locked.x - px) / lLen;
      dz = (locked.z - pz) / lLen;
    }
  }
  const ox = px + dx * spawnFwd;
  const oy = py + spawnHeight;
  const oz = pz + dz * spawnFwd;
  if (locked) {
    const tLen = Math.hypot(locked.x - ox, locked.y - oy, locked.z - oz);
    if (tLen > 1e-6)
      return {
        ox,
        oy,
        oz,
        dx: (locked.x - ox) / tLen,
        dy: (locked.y - oy) / tLen,
        dz: (locked.z - oz) / tLen,
      };
  }
  return { ox, oy, oz, dx, dy: 0, dz };
}

export function resolveRangedShotRay(
  input: WeaponTickInput,
  aiming: boolean,
  profile: GameplayProfile,
): { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number } {
  const r = profile.playerCombat.ranged;
  if (!aiming) {
    const locked = nearestEnemyInRange(input.playerX, input.playerZ, input.targets, r.lockOnRange);
    return resolveLockedMuzzleRay(
      input.playerX,
      input.playerY,
      input.playerZ,
      input.facingYaw,
      r.spawnForward,
      r.spawnHeight,
      locked,
    );
  }
  const look = aimDirectionFromCamera(input.cameraYaw, input.cameraPitch);
  const pt = cameraRayTargetPoint(
    input.aimCameraPos?.x ?? input.playerX,
    input.aimCameraPos?.y ?? input.playerY + 1.55,
    input.aimCameraPos?.z ?? input.playerZ,
    look.x,
    look.y,
    look.z,
    profile.camera.aim.convergenceDistance,
    input.targets,
  );
  const ox = input.muzzleWorldPos
    ? input.muzzleWorldPos.x
    : input.playerX + look.x * r.spawnForward;
  const oy = input.muzzleWorldPos ? input.muzzleWorldPos.y : input.playerY + r.spawnHeight;
  const oz = input.muzzleWorldPos
    ? input.muzzleWorldPos.z
    : input.playerZ + look.z * r.spawnForward;
  const len = Math.hypot(pt.x - ox, pt.y - oy, pt.z - oz);
  return len > 1e-6
    ? { ox, oy, oz, dx: (pt.x - ox) / len, dy: (pt.y - oy) / len, dz: (pt.z - oz) / len }
    : { ox, oy, oz, dx: look.x, dy: look.y, dz: look.z };
}

export function pushMeleeHitbox(
  out: WeaponTickOutput,
  c: readonly [number, number, number],
  radius: number,
  damage: number,
  fwd: readonly [number, number],
  kind: 'melee' | 'spin' | 'dash',
  singleFollowKey?: string,
): void {
  out.debugHitboxes.push({ x: c[0], y: c[1], z: c[2], radius, kind });
  if (damage > 0) {
    out.meleeHitboxes.push({
      centerX: c[0],
      centerY: c[1],
      centerZ: c[2],
      radius,
      damage,
      knockbackDirX: fwd[0],
      knockbackDirZ: fwd[1],
      singleFollowKey,
    });
  }
}

export function createEmptyWeaponOutput(): WeaponTickOutput {
  return {
    upperAction: 'None',
    staminaCost: 0,
    thrustImpulseX: 0,
    thrustImpulseZ: 0,
    startDash: false,
    dashDirX: 0,
    dashDirZ: 0,
    forcedFacingYaw: null,
    gripPhase: 'idle',
    rigAction: null,
    meleeHitboxes: [],
    projectiles: [],
    debugHitboxes: [],
  };
}

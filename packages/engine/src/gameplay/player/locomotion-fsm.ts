import type {
  DeepWaterRule,
  LocomotionConfig,
  LocomotionWaterConfig,
  PlayerCombatConfig,
} from '@free-world/shared';
import type { LocomotionState, UpperActionState } from '../../core/world';

export type { DeepWaterRule, LocomotionState, LocomotionWaterConfig, UpperActionState };

export type PlayerWaterMode = 'Dry' | 'Splash' | 'Wade' | 'SwimTread' | 'SwimMove' | 'ShoreReturn';
export type ShoreReturnReason = 'Exhausted' | 'FordOnly';

export interface SafeShoreAnchor {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export const WATER_SPLASH_MIN_DEPTH_M = 0.02;
export const WATER_WADE_MIN_DEPTH_M = 0.35;
export const WATER_SWIM_EXIT_DEPTH_M = 1.22;
export const WATER_SWIM_ENTRY_DEPTH_M = 1.38;
export const WATER_SAFE_SHORE_MAX_DEPTH_M = 0.65;
export const WATER_SAFE_SHORE_MAX_SLOPE_DEG = 38.0;
export const WATER_SAFE_SHORE_MAX_SLOPE_RAD = (WATER_SAFE_SHORE_MAX_SLOPE_DEG * Math.PI) / 180;
export const WATER_SPLASH_SPEED_SCALE = 0.96;
export const WATER_CHEST_BAND_SPEED_SCALE = 0.45;
export const WATER_WADE_JUMP_SPEED_SCALE = 0.75;
export const WATER_WADE_DODGE_STAMINA_SCALE = 1.3;
export const SWIM_EQUILIBRIUM_IMMERSION_M = 1.32;
export const SWIM_BUOYANCY_DAMPING_PER_SEC = 7.2;
export const SHORE_RETURN_EXHAUSTION_DURATION_SEC = 0.65;
export const SHORE_RETURN_FORD_PLUNGE_DURATION_SEC = 0.45;
export const SHORE_RETURN_STAMINA_RESTORE_RATIO = 0.4;

export const DEFAULT_LOCOMOTION_WATER_CONFIG: LocomotionWaterConfig = {
  deepWaterRule: 'StaminaSwim',
  wadeMinSpeedScale: 0.58,
  currentDriftScale: 1.0,
  swimSpeedMps: 3.8,
  swimSprintMultiplier: 1.526,
  swimStaminaDrainPerSec: 8.0,
  swimSprintStaminaDrainPerSec: 22.0,
  exhaustionHpPenaltyRatio: 0.15,
};

export const DEFAULT_LOCOMOTION_CONFIG: LocomotionConfig = {
  speed: 6.0,
  rotationLerpSpeed: 12.0,
  dodgeDistance: 3.5,
  dodgeDuration: 0.25,
  dodgeCooldown: 1.2,
  gravity: -20.0,
  jumpSpeed: 8.5,
  jumpCutMultiplier: 0.45,
  water: DEFAULT_LOCOMOTION_WATER_CONFIG,
};

export const DEFAULT_PLAYER_COMBAT_CORE: PlayerCombatConfig['core'] = {
  attackStartupDuration: 0.12,
  attackActiveDuration: 0.1,
  attackRecoveryDuration: 0.25,
  attackStaminaCost: 15.0,
  dodgeStaminaCost: 20.0,
  dodgeIframeDuration: 0.25,
  attackHitboxOffset: 1.2,
  attackHitboxRadius: 1.0,
  attackHitboxDamage: 25.0,
  spinHitboxRadius: 2.2,
  spinHitboxDamage: 12.0,
  dashHitboxRadius: 1.4,
  dashHitboxDamage: 30.0,
  staminaRegenRate: 20.0,
  hitFlashDuration: 0.15,
  knockbackDistance: 1.5,
  knockbackDuration: 0.18,
  healthMax: 100.0,
  staminaMax: 100.0,
  hitReactionDuration: 0.3,
  cameraImpulseMagnitude: 0.6,
  cameraImpulseDuration: 0.25,
};

export type DodgeClipName = 'Dodge_Forward' | 'Dodge_Backward' | 'Dodge_Left' | 'Dodge_Right';

export interface PlayerFsmState {
  locomotion: LocomotionState;
  upperAction: UpperActionState;
  grounded: boolean;
  vx: number;
  vy: number;
  vz: number;
  facingYaw: number;
  dodgeTimer: number;
  dodgeCooldown: number;
  dodgeDirX: number;
  dodgeDirZ: number;
  dodgeSpeed: number;
  dodgeClip: DodgeClipName;
  dashTimer: number;
  dashDirX: number;
  dashDirZ: number;
  dashSpeed: number;
  staggerTimer: number;
  knockbackTimer: number;
  knockbackDirX: number;
  knockbackDirZ: number;
  knockbackDistance: number;
  knockbackDuration: number;
  iframeTimer: number;
  hitFlashTimer: number;
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  staminaRegenDelay: number;
  waterMode: PlayerWaterMode;
  submergedDepthM: number;
  waterFlowSpeedMps: number;
  wadingSpeedScale: number;
  swimSprinting: boolean;
  shoreReturnTimer: number;
  shoreReturnReason: ShoreReturnReason | null;
  weaponSheathedForSwim: boolean;
}

export interface PlayerWaterFrameContext {
  hasWater: boolean;
  surfaceY: number;
  bedY: number;
  submergedDepthM: number;
  flowVx: number;
  flowVz: number;
  sprintHeld: boolean;
}

export interface LocomotionFrameInput {
  moveForward: number;
  moveRight: number;
  cameraYaw: number;
  jumpPressed: boolean;
  jumpReleased: boolean;
  dodgePressed: boolean;
  impulseX?: number | undefined;
  impulseZ?: number | undefined;
  forcedFacingYaw?: number | null | undefined;
  water?: PlayerWaterFrameContext | undefined;
}

export interface LocomotionTickOutput {
  desiredDeltaX: number;
  desiredDeltaY: number;
  desiredDeltaZ: number;
  targetYaw: number;
  dodgeStarted: boolean;
  dodgeClip: DodgeClipName;
  jumpStarted: boolean;
  landed: boolean;
  waterMode: PlayerWaterMode;
  wadingSpeedScale: number;
  aimBlockedByWater: boolean;
  weaponSheathed: boolean;
  enteredDeepWater: boolean;
  shoreReturnStarted: boolean;
  shoreReturnCompleted: boolean;
  shoreReturnReason: ShoreReturnReason | null;
}

export function createInitialPlayerFsmState(
  combatCore: PlayerCombatConfig['core'] = DEFAULT_PLAYER_COMBAT_CORE,
): PlayerFsmState {
  return {
    locomotion: 'Idle',
    upperAction: 'None',
    grounded: true,
    vx: 0,
    vy: 0,
    vz: 0,
    facingYaw: 0,
    dodgeTimer: 0,
    dodgeCooldown: 0,
    dodgeDirX: 0,
    dodgeDirZ: -1,
    dodgeSpeed: 0,
    dodgeClip: 'Dodge_Forward',
    dashTimer: 0,
    dashDirX: 0,
    dashDirZ: -1,
    dashSpeed: 0,
    staggerTimer: 0,
    knockbackTimer: 0,
    knockbackDirX: 0,
    knockbackDirZ: 0,
    knockbackDistance: 0,
    knockbackDuration: combatCore.knockbackDuration,
    iframeTimer: 0,
    hitFlashTimer: 0,
    hp: combatCore.healthMax,
    maxHp: combatCore.healthMax,
    stamina: combatCore.staminaMax,
    maxStamina: combatCore.staminaMax,
    staminaRegenDelay: 0,
    waterMode: 'Dry',
    submergedDepthM: 0,
    waterFlowSpeedMps: 0,
    wadingSpeedScale: 1,
    swimSprinting: false,
    shoreReturnTimer: 0,
    shoreReturnReason: null,
    weaponSheathedForSwim: false,
  };
}

export function resetPlayerFsm(
  state: PlayerFsmState,
  combatCore: PlayerCombatConfig['core'] = DEFAULT_PLAYER_COMBAT_CORE,
): void {
  Object.assign(state, createInitialPlayerFsmState(combatCore));
}

export function computeWadeRatio(submergedDepthM: number): number {
  if (submergedDepthM <= WATER_WADE_MIN_DEPTH_M) return 0;
  return Math.min(
    1,
    (submergedDepthM - WATER_WADE_MIN_DEPTH_M) / (WATER_SWIM_EXIT_DEPTH_M - WATER_WADE_MIN_DEPTH_M),
  );
}

export function computeWadeSpeedScale(submergedDepthM: number, wadeMinSpeedScale: number): number {
  if (submergedDepthM < WATER_SPLASH_MIN_DEPTH_M) return 1.0;
  if (submergedDepthM < WATER_WADE_MIN_DEPTH_M) return WATER_SPLASH_SPEED_SCALE;
  if (submergedDepthM <= WATER_SWIM_EXIT_DEPTH_M) {
    const wadeRatio = computeWadeRatio(submergedDepthM);
    const minScale = Math.max(0.2, Math.min(WATER_SPLASH_SPEED_SCALE, wadeMinSpeedScale));
    return WATER_SPLASH_SPEED_SCALE - (WATER_SPLASH_SPEED_SCALE - minScale) * wadeRatio * wadeRatio;
  }
  return WATER_CHEST_BAND_SPEED_SCALE;
}

export function computeArchimedesBuoyancyAccelY(
  submergedDepthM: number,
  vy: number,
  gravity: number,
): number {
  const volumeRatio = Math.max(0, Math.min(1.45, submergedDepthM / SWIM_EQUILIBRIUM_IMMERSION_M));
  return gravity * (1 - volumeRatio) - SWIM_BUOYANCY_DAMPING_PER_SEC * vy;
}

export function applyShoreReturnRescue(
  state: PlayerFsmState,
  exhaustionHpPenaltyRatio: number,
): { hpDeducted: number; staminaRestored: number } {
  const clampedRatio = Math.max(0, Math.min(0.95, exhaustionHpPenaltyRatio));
  const targetHp = Math.max(1, state.hp - state.maxHp * clampedRatio);
  const hpDeducted = Math.max(0, state.hp - targetHp);
  state.hp = targetHp;
  const restoredTarget = Math.max(
    state.stamina,
    state.maxStamina * SHORE_RETURN_STAMINA_RESTORE_RATIO,
  );
  const staminaRestored = Math.max(0, restoredTarget - state.stamina);
  state.stamina = Math.min(state.maxStamina, restoredTarget);
  return { hpDeducted, staminaRestored };
}

export function computeCameraRelativeMoveDir(
  forwardInput: number,
  rightInput: number,
  cameraYaw: number,
): { x: number; z: number } {
  const sinY = Math.sin(cameraYaw);
  const cosY = Math.cos(cameraYaw);
  const dx = -sinY * forwardInput + cosY * rightInput;
  const dz = -cosY * forwardInput - sinY * rightInput;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-8) return { x: 0, z: 0 };
  const invLen = 1 / Math.sqrt(lenSq);
  return { x: dx * invLen, z: dz * invLen };
}

export function computeYawFromDirection(dirX: number, dirZ: number): number | null {
  if (dirX * dirX + dirZ * dirZ <= 1e-6) return null;
  return Math.atan2(-dirX, -dirZ);
}

export function applyJumpCut(vy: number, jumpReleased: boolean, jumpCutMultiplier: number): number {
  return jumpReleased && vy > 0 ? vy * jumpCutMultiplier : vy;
}

export function stepVerticalVelocity(vy: number, gravity: number, dt: number): number {
  return vy + gravity * dt;
}

export function selectDodgeClip(dirX: number, dirZ: number, facingYaw: number): DodgeClipName {
  const fwdX = -Math.sin(facingYaw);
  const fwdZ = -Math.cos(facingYaw);
  const rightX = Math.cos(facingYaw);
  const rightZ = -Math.sin(facingYaw);
  const relRight = dirX * rightX + dirZ * rightZ;
  const relFwd = dirX * fwdX + dirZ * fwdZ;
  if (Math.abs(relFwd) >= Math.abs(relRight)) {
    return relFwd >= 0 ? 'Dodge_Forward' : 'Dodge_Backward';
  }
  return relRight >= 0 ? 'Dodge_Right' : 'Dodge_Left';
}

export function consumeDodgeFrame(
  dirX: number,
  dirZ: number,
  speed: number,
  remaining: number,
  dt: number,
): { vx: number; vz: number; remaining: number } {
  if (dt <= 0 || remaining <= 0) return { vx: 0, vz: 0, remaining: Math.max(0, remaining) };
  const consumed = Math.min(remaining, dt);
  const scale = consumed / dt;
  return {
    vx: dirX * speed * scale,
    vz: dirZ * speed * scale,
    remaining: Math.max(0, remaining - consumed),
  };
}

export function tryStartJump(
  state: PlayerFsmState,
  loco: LocomotionConfig = DEFAULT_LOCOMOTION_CONFIG,
  jumpSpeedScale = 1.0,
): boolean {
  if (
    state.locomotion === 'Dead' ||
    state.locomotion === 'HitStagger' ||
    state.locomotion === 'Dodging' ||
    state.locomotion === 'Dashing' ||
    state.locomotion === 'Swimming' ||
    state.waterMode === 'ShoreReturn' ||
    state.upperAction === 'Charging' ||
    state.upperAction === 'Casting' ||
    !state.grounded
  ) {
    return false;
  }
  state.grounded = false;
  state.vy = loco.jumpSpeed * jumpSpeedScale;
  state.locomotion = 'Airborne';
  return true;
}

export function tryStartDodge(
  state: PlayerFsmState,
  dirX: number,
  dirZ: number,
  combatCore: PlayerCombatConfig['core'] = DEFAULT_PLAYER_COMBAT_CORE,
  loco: LocomotionConfig = DEFAULT_LOCOMOTION_CONFIG,
  staminaCostScale = 1.0,
): boolean {
  const effectiveStaminaCost = combatCore.dodgeStaminaCost * staminaCostScale;
  if (
    state.locomotion === 'Dead' ||
    state.locomotion === 'HitStagger' ||
    state.locomotion === 'Dodging' ||
    state.locomotion === 'Swimming' ||
    state.waterMode === 'ShoreReturn' ||
    state.dodgeCooldown > 0 ||
    state.stamina < effectiveStaminaCost
  ) {
    return false;
  }
  const lenSq = dirX * dirX + dirZ * dirZ;
  const inv = lenSq > 1e-6 ? 1 / Math.sqrt(lenSq) : 1;
  const nx = lenSq > 1e-6 ? dirX * inv : -Math.sin(state.facingYaw);
  const nz = lenSq > 1e-6 ? dirZ * inv : -Math.cos(state.facingYaw);

  state.stamina = Math.max(0, state.stamina - effectiveStaminaCost);
  state.staminaRegenDelay = 0.25;
  if (state.upperAction !== 'Reloading') state.upperAction = 'None';
  state.dashTimer = 0;
  state.locomotion = 'Dodging';
  state.dodgeDirX = nx;
  state.dodgeDirZ = nz;
  state.dodgeTimer = loco.dodgeDuration;
  state.dodgeCooldown = loco.dodgeCooldown;
  state.dodgeSpeed = loco.dodgeDistance / Math.max(1e-4, loco.dodgeDuration);
  state.iframeTimer = Math.max(state.iframeTimer, combatCore.dodgeIframeDuration);
  state.dodgeClip = selectDodgeClip(nx, nz, state.facingYaw);
  return true;
}

export function startChargeDash(
  state: PlayerFsmState,
  dirX: number,
  dirZ: number,
  loco: LocomotionConfig = DEFAULT_LOCOMOTION_CONFIG,
): boolean {
  if (
    state.locomotion === 'Dead' ||
    state.locomotion === 'HitStagger' ||
    state.locomotion === 'Swimming' ||
    state.waterMode === 'ShoreReturn'
  ) {
    return false;
  }
  const lenSq = dirX * dirX + dirZ * dirZ;
  const inv = lenSq > 1e-6 ? 1 / Math.sqrt(lenSq) : 1;
  state.dashDirX = lenSq > 1e-6 ? dirX * inv : -Math.sin(state.facingYaw);
  state.dashDirZ = lenSq > 1e-6 ? dirZ * inv : -Math.cos(state.facingYaw);
  state.dashTimer = loco.dodgeDuration;
  state.dashSpeed = loco.dodgeDistance / Math.max(1e-4, loco.dodgeDuration);
  state.locomotion = 'Dashing';
  state.upperAction = 'None';
  return true;
}

export function applyHitToPlayer(
  state: PlayerFsmState,
  damage: number,
  knockbackDirX: number,
  knockbackDirZ: number,
  combatCore: PlayerCombatConfig['core'] = DEFAULT_PLAYER_COMBAT_CORE,
): { applied: boolean; lethal: boolean } {
  if (state.locomotion === 'Dead' || damage <= 0 || state.iframeTimer > 0) {
    return { applied: false, lethal: false };
  }
  state.hp = Math.max(0, state.hp - damage);
  state.hitFlashTimer = combatCore.hitFlashDuration;
  state.upperAction = 'None';
  state.dodgeTimer = 0;
  state.dashTimer = 0;
  if (state.hp <= 0) {
    state.locomotion = 'Dead';
    state.staggerTimer = 0;
    state.knockbackTimer = 0;
    state.vx = 0;
    state.vz = 0;
    state.shoreReturnTimer = 0;
    state.shoreReturnReason = null;
    return { applied: true, lethal: true };
  }
  const lenSq = knockbackDirX * knockbackDirX + knockbackDirZ * knockbackDirZ;
  const inv = lenSq > 1e-6 ? 1 / Math.sqrt(lenSq) : 0;
  state.locomotion = 'HitStagger';
  state.staggerTimer = combatCore.hitReactionDuration;
  state.knockbackDirX = inv > 0 ? knockbackDirX * inv : 0;
  state.knockbackDirZ = inv > 0 ? knockbackDirZ * inv : 0;
  state.knockbackDistance = combatCore.knockbackDistance;
  state.knockbackDuration = combatCore.knockbackDuration;
  state.knockbackTimer = combatCore.knockbackDuration;
  return { applied: true, lethal: false };
}

const TIMER_EPS = 1e-6;

export function notifyGroundContact(state: PlayerFsmState, grounded: boolean): boolean {
  const effectiveGrounded = grounded && state.vy <= 0;
  const wasGrounded = state.grounded;
  state.grounded = effectiveGrounded;
  if (state.locomotion === 'Swimming' || state.waterMode === 'ShoreReturn') {
    return false;
  }
  if (effectiveGrounded && state.vy < 0) state.vy = 0;
  const landed = !wasGrounded && effectiveGrounded;
  if (effectiveGrounded && state.locomotion === 'Airborne') {
    state.locomotion = state.vx * state.vx + state.vz * state.vz > 1e-4 ? 'Move' : 'Idle';
  } else if (!effectiveGrounded && (state.locomotion === 'Idle' || state.locomotion === 'Move')) {
    state.locomotion = 'Airborne';
  }
  return landed;
}

export function tickPlayerFsm(
  state: PlayerFsmState,
  input: LocomotionFrameInput,
  dt: number,
  loco: LocomotionConfig = DEFAULT_LOCOMOTION_CONFIG,
  combatCore: PlayerCombatConfig['core'] = DEFAULT_PLAYER_COMBAT_CORE,
): LocomotionTickOutput {
  const clampedDt = Math.max(0, dt);
  const waterCfg = loco.water;

  state.dodgeCooldown = Math.max(0, state.dodgeCooldown - clampedDt);
  if (state.dodgeCooldown <= TIMER_EPS) state.dodgeCooldown = 0;
  state.iframeTimer = Math.max(0, state.iframeTimer - clampedDt);
  if (state.iframeTimer <= TIMER_EPS) state.iframeTimer = 0;
  state.hitFlashTimer = Math.max(0, state.hitFlashTimer - clampedDt);
  if (state.hitFlashTimer <= TIMER_EPS) state.hitFlashTimer = 0;
  state.staminaRegenDelay = Math.max(0, state.staminaRegenDelay - clampedDt);
  if (state.staminaRegenDelay <= TIMER_EPS) state.staminaRegenDelay = 0;

  const water = input.water;
  const submergedDepthM = water && water.hasWater ? Math.max(0, water.submergedDepthM) : 0;
  const flowVx = water && water.hasWater ? water.flowVx : 0;
  const flowVz = water && water.hasWater ? water.flowVz : 0;
  state.submergedDepthM = submergedDepthM;
  state.waterFlowSpeedMps = Math.hypot(flowVx, flowVz);

  if (state.locomotion === 'Dead') {
    state.vx = 0;
    state.vz = 0;
    state.vy = stepVerticalVelocity(state.vy, loco.gravity, clampedDt);
    state.waterMode = submergedDepthM >= WATER_SPLASH_MIN_DEPTH_M ? 'Splash' : 'Dry';
    state.wadingSpeedScale = 1;
    state.swimSprinting = false;
    state.weaponSheathedForSwim = false;
    return {
      desiredDeltaX: 0,
      desiredDeltaY: state.vy * clampedDt,
      desiredDeltaZ: 0,
      targetYaw: state.facingYaw,
      dodgeStarted: false,
      dodgeClip: state.dodgeClip,
      jumpStarted: false,
      landed: false,
      waterMode: state.waterMode,
      wadingSpeedScale: 1,
      aimBlockedByWater: true,
      weaponSheathed: false,
      enteredDeepWater: false,
      shoreReturnStarted: false,
      shoreReturnCompleted: false,
      shoreReturnReason: null,
    };
  }

  if (state.waterMode === 'ShoreReturn') {
    const activeReason = state.shoreReturnReason ?? 'Exhausted';
    state.shoreReturnTimer = Math.max(0, state.shoreReturnTimer - clampedDt);
    state.vx = 0;
    state.vz = 0;
    state.swimSprinting = false;
    state.upperAction = 'None';
    if (submergedDepthM > WATER_WADE_MIN_DEPTH_M) {
      state.vy +=
        computeArchimedesBuoyancyAccelY(submergedDepthM, state.vy, loco.gravity) * clampedDt;
    } else {
      state.vy = stepVerticalVelocity(state.vy, loco.gravity, clampedDt);
    }

    if (state.shoreReturnTimer <= TIMER_EPS) {
      applyShoreReturnRescue(state, waterCfg.exhaustionHpPenaltyRatio);
      state.shoreReturnTimer = 0;
      state.shoreReturnReason = null;
      state.waterMode = 'Dry';
      state.locomotion = 'Idle';
      state.grounded = true;
      state.vx = 0;
      state.vy = 0;
      state.vz = 0;
      state.wadingSpeedScale = 1;
      state.weaponSheathedForSwim = false;
      return {
        desiredDeltaX: 0,
        desiredDeltaY: 0,
        desiredDeltaZ: 0,
        targetYaw: state.facingYaw,
        dodgeStarted: false,
        dodgeClip: state.dodgeClip,
        jumpStarted: false,
        landed: false,
        waterMode: 'Dry',
        wadingSpeedScale: 1,
        aimBlockedByWater: false,
        weaponSheathed: false,
        enteredDeepWater: false,
        shoreReturnStarted: false,
        shoreReturnCompleted: true,
        shoreReturnReason: activeReason,
      };
    }

    return {
      desiredDeltaX: 0,
      desiredDeltaY: state.vy * clampedDt,
      desiredDeltaZ: 0,
      targetYaw: state.facingYaw,
      dodgeStarted: false,
      dodgeClip: state.dodgeClip,
      jumpStarted: false,
      landed: false,
      waterMode: 'ShoreReturn',
      wadingSpeedScale: WATER_CHEST_BAND_SPEED_SCALE,
      aimBlockedByWater: true,
      weaponSheathed: state.weaponSheathedForSwim,
      enteredDeepWater: false,
      shoreReturnStarted: false,
      shoreReturnCompleted: false,
      shoreReturnReason: activeReason,
    };
  }

  let enteredDeepWater = false;
  if (state.locomotion === 'Swimming') {
    if (waterCfg.deepWaterRule === 'FordOnlyReturn' && submergedDepthM > WATER_SWIM_ENTRY_DEPTH_M) {
      state.waterMode = 'ShoreReturn';
      state.shoreReturnTimer = SHORE_RETURN_FORD_PLUNGE_DURATION_SEC;
      state.shoreReturnReason = 'FordOnly';
      state.swimSprinting = false;
      state.upperAction = 'None';
      state.vx = 0;
      state.vz = 0;
      state.vy = Math.min(0, state.vy);
      return {
        desiredDeltaX: 0,
        desiredDeltaY: state.vy * clampedDt,
        desiredDeltaZ: 0,
        targetYaw: state.facingYaw,
        dodgeStarted: false,
        dodgeClip: state.dodgeClip,
        jumpStarted: false,
        landed: false,
        waterMode: 'ShoreReturn',
        wadingSpeedScale: WATER_CHEST_BAND_SPEED_SCALE,
        aimBlockedByWater: true,
        weaponSheathed: state.weaponSheathedForSwim,
        enteredDeepWater: false,
        shoreReturnStarted: true,
        shoreReturnCompleted: false,
        shoreReturnReason: 'FordOnly',
      };
    }
    if (submergedDepthM <= WATER_SWIM_EXIT_DEPTH_M) {
      state.locomotion = state.grounded ? 'Idle' : 'Airborne';
      state.weaponSheathedForSwim = false;
      state.swimSprinting = false;
    }
  } else if (submergedDepthM > WATER_SWIM_ENTRY_DEPTH_M) {
    enteredDeepWater = true;
    state.dodgeTimer = 0;
    state.dashTimer = 0;
    state.upperAction = 'None';
    if (waterCfg.deepWaterRule === 'FordOnlyReturn') {
      state.waterMode = 'ShoreReturn';
      state.shoreReturnTimer = SHORE_RETURN_FORD_PLUNGE_DURATION_SEC;
      state.shoreReturnReason = 'FordOnly';
      state.swimSprinting = false;
      state.weaponSheathedForSwim = false;
      state.vx = 0;
      state.vz = 0;
      state.vy = Math.max(-2.5, state.vy * 0.25);
      return {
        desiredDeltaX: 0,
        desiredDeltaY: state.vy * clampedDt,
        desiredDeltaZ: 0,
        targetYaw: state.facingYaw,
        dodgeStarted: false,
        dodgeClip: state.dodgeClip,
        jumpStarted: false,
        landed: false,
        waterMode: 'ShoreReturn',
        wadingSpeedScale: WATER_CHEST_BAND_SPEED_SCALE,
        aimBlockedByWater: true,
        weaponSheathed: false,
        enteredDeepWater: true,
        shoreReturnStarted: true,
        shoreReturnCompleted: false,
        shoreReturnReason: 'FordOnly',
      };
    }
    state.locomotion = 'Swimming';
    state.grounded = false;
    state.weaponSheathedForSwim = true;
    state.vy *= 0.35;
  }

  const moveDir = computeCameraRelativeMoveDir(input.moveForward, input.moveRight, input.cameraYaw);

  if (state.locomotion === 'Swimming') {
    const inputMag = Math.min(1, Math.hypot(input.moveForward, input.moveRight));
    const hasMoveInput = inputMag > 1e-3 && moveDir.x * moveDir.x + moveDir.z * moveDir.z > 1e-6;
    const buoyancyAccelY = computeArchimedesBuoyancyAccelY(submergedDepthM, state.vy, loco.gravity);
    state.vy += buoyancyAccelY * clampedDt;
    state.wadingSpeedScale = 1.0;

    const driftDeltaX = flowVx * waterCfg.currentDriftScale * clampedDt;
    const driftDeltaZ = flowVz * waterCfg.currentDriftScale * clampedDt;

    if (hasMoveInput) {
      const sprinting = Boolean(water?.sprintHeld);
      const swimSpeed = sprinting
        ? waterCfg.swimSpeedMps * waterCfg.swimSprintMultiplier
        : waterCfg.swimSpeedMps;
      const drainPerSec = sprinting
        ? waterCfg.swimSprintStaminaDrainPerSec
        : waterCfg.swimStaminaDrainPerSec;
      state.swimSprinting = sprinting;
      state.waterMode = 'SwimMove';
      state.vx = moveDir.x * swimSpeed * inputMag;
      state.vz = moveDir.z * swimSpeed * inputMag;
      state.stamina = Math.max(0, state.stamina - drainPerSec * clampedDt);
      state.staminaRegenDelay = 0.35;

      if (state.stamina <= TIMER_EPS) {
        state.stamina = 0;
        state.waterMode = 'ShoreReturn';
        state.shoreReturnTimer = SHORE_RETURN_EXHAUSTION_DURATION_SEC;
        state.shoreReturnReason = 'Exhausted';
        state.swimSprinting = false;
        state.vx = 0;
        state.vz = 0;
        return {
          desiredDeltaX: driftDeltaX,
          desiredDeltaY: state.vy * clampedDt,
          desiredDeltaZ: driftDeltaZ,
          targetYaw: state.facingYaw,
          dodgeStarted: false,
          dodgeClip: state.dodgeClip,
          jumpStarted: false,
          landed: false,
          waterMode: 'ShoreReturn',
          wadingSpeedScale: WATER_CHEST_BAND_SPEED_SCALE,
          aimBlockedByWater: true,
          weaponSheathed: true,
          enteredDeepWater,
          shoreReturnStarted: true,
          shoreReturnCompleted: false,
          shoreReturnReason: 'Exhausted',
        };
      }
    } else {
      state.swimSprinting = false;
      state.waterMode = 'SwimTread';
      state.vx = 0;
      state.vz = 0;
    }

    const targetYaw =
      input.forcedFacingYaw !== undefined && input.forcedFacingYaw !== null
        ? input.forcedFacingYaw
        : hasMoveInput
          ? (computeYawFromDirection(moveDir.x, moveDir.z) ?? state.facingYaw)
          : state.facingYaw;

    return {
      desiredDeltaX: state.vx * clampedDt + driftDeltaX,
      desiredDeltaY: state.vy * clampedDt,
      desiredDeltaZ: state.vz * clampedDt + driftDeltaZ,
      targetYaw,
      dodgeStarted: false,
      dodgeClip: state.dodgeClip,
      jumpStarted: false,
      landed: false,
      waterMode: state.waterMode,
      wadingSpeedScale: 1.0,
      aimBlockedByWater: true,
      weaponSheathed: true,
      enteredDeepWater,
      shoreReturnStarted: false,
      shoreReturnCompleted: false,
      shoreReturnReason: null,
    };
  }

  const wadingSpeedScale = computeWadeSpeedScale(submergedDepthM, waterCfg.wadeMinSpeedScale);
  const wadeRatio = computeWadeRatio(submergedDepthM);
  const inSplashBand =
    submergedDepthM >= WATER_SPLASH_MIN_DEPTH_M && submergedDepthM < WATER_WADE_MIN_DEPTH_M;
  const inWadeBand =
    submergedDepthM >= WATER_WADE_MIN_DEPTH_M && submergedDepthM <= WATER_SWIM_EXIT_DEPTH_M;
  const inChestBand = submergedDepthM > WATER_SWIM_EXIT_DEPTH_M;

  state.waterMode = inSplashBand ? 'Splash' : inWadeBand || inChestBand ? 'Wade' : 'Dry';
  state.wadingSpeedScale = wadingSpeedScale;
  state.swimSprinting = false;
  state.weaponSheathedForSwim = false;

  const jumpSpeedScale = inWadeBand || inChestBand ? WATER_WADE_JUMP_SPEED_SCALE : 1.0;
  const dodgeStaminaScale = inWadeBand ? WATER_WADE_DODGE_STAMINA_SCALE : 1.0;
  const dodgeBlockedByWater = inChestBand;
  const aimBlockedByWater = inChestBand;

  const staminaLocked =
    state.locomotion === 'Dodging' ||
    state.locomotion === 'Dashing' ||
    state.upperAction === 'Attack' ||
    state.upperAction === 'Spinning';
  if (!staminaLocked && state.staminaRegenDelay <= 0) {
    state.stamina = Math.min(
      state.maxStamina,
      state.stamina + combatCore.staminaRegenRate * clampedDt,
    );
  }

  const dodgeStarted =
    input.dodgePressed && !dodgeBlockedByWater
      ? tryStartDodge(state, moveDir.x, moveDir.z, combatCore, loco, dodgeStaminaScale)
      : false;
  const jumpStarted =
    input.jumpPressed && !dodgeStarted ? tryStartJump(state, loco, jumpSpeedScale) : false;

  if (!state.grounded && input.jumpReleased) {
    state.vy = applyJumpCut(state.vy, true, loco.jumpCutMultiplier);
  }
  state.vy = stepVerticalVelocity(state.vy, loco.gravity, clampedDt);

  if (state.locomotion === 'HitStagger') {
    state.staggerTimer = Math.max(0, state.staggerTimer - clampedDt);
    if (state.knockbackTimer > 0 && state.knockbackDuration > 0) {
      const step = Math.min(state.knockbackTimer, clampedDt);
      const speed = state.knockbackDistance / state.knockbackDuration;
      const scale = clampedDt > 0 ? step / clampedDt : 0;
      state.vx = state.knockbackDirX * speed * scale;
      state.vz = state.knockbackDirZ * speed * scale;
      state.knockbackTimer = Math.max(0, state.knockbackTimer - step);
    } else {
      state.vx = 0;
      state.vz = 0;
    }
    if (state.staggerTimer <= TIMER_EPS) {
      state.staggerTimer = 0;
      state.locomotion = state.grounded ? 'Idle' : 'Airborne';
    }
  } else if (state.locomotion === 'Dodging') {
    const res = consumeDodgeFrame(
      state.dodgeDirX,
      state.dodgeDirZ,
      state.dodgeSpeed,
      state.dodgeTimer,
      clampedDt,
    );
    state.vx = res.vx;
    state.vz = res.vz;
    state.dodgeTimer = res.remaining <= TIMER_EPS ? 0 : res.remaining;
    if (state.dodgeTimer <= 0) state.locomotion = state.grounded ? 'Idle' : 'Airborne';
  } else if (state.locomotion === 'Dashing') {
    const res = consumeDodgeFrame(
      state.dashDirX,
      state.dashDirZ,
      state.dashSpeed,
      state.dashTimer,
      clampedDt,
    );
    state.vx = res.vx;
    state.vz = res.vz;
    state.dashTimer = res.remaining <= TIMER_EPS ? 0 : res.remaining;
    if (state.dashTimer <= 0) {
      state.vx = 0;
      state.vz = 0;
      state.locomotion = state.grounded ? 'Idle' : 'Airborne';
    }
  } else if (state.upperAction === 'Charging' || state.upperAction === 'Casting') {
    state.vx = 0;
    state.vz = 0;
  } else {
    const inputMag = Math.min(1, Math.hypot(input.moveForward, input.moveRight));
    const baseSpeed = state.upperAction === 'Aiming' ? loco.speed * 0.72 : loco.speed;
    const moveSpeed = baseSpeed * wadingSpeedScale * inputMag;
    state.vx = moveDir.x * moveSpeed;
    state.vz = moveDir.z * moveSpeed;
    if (state.grounded) {
      state.locomotion =
        inputMag > 1e-3 && moveDir.x * moveDir.x + moveDir.z * moveDir.z > 1e-6 ? 'Move' : 'Idle';
    } else {
      state.locomotion = 'Airborne';
    }
  }

  let targetYaw = state.facingYaw;
  if (input.forcedFacingYaw !== undefined && input.forcedFacingYaw !== null) {
    targetYaw = input.forcedFacingYaw;
  } else if (state.locomotion === 'Move' || state.locomotion === 'Airborne') {
    targetYaw = computeYawFromDirection(moveDir.x, moveDir.z) ?? targetYaw;
  } else if (state.locomotion === 'Dashing') {
    targetYaw = computeYawFromDirection(state.dashDirX, state.dashDirZ) ?? targetYaw;
  }

  const riverDriftDeltaX = flowVx * waterCfg.currentDriftScale * wadeRatio * clampedDt;
  const riverDriftDeltaZ = flowVz * waterCfg.currentDriftScale * wadeRatio * clampedDt;

  return {
    desiredDeltaX: state.vx * clampedDt + (input.impulseX ?? 0) + riverDriftDeltaX,
    desiredDeltaY: state.vy * clampedDt,
    desiredDeltaZ: state.vz * clampedDt + (input.impulseZ ?? 0) + riverDriftDeltaZ,
    targetYaw,
    dodgeStarted,
    dodgeClip: state.dodgeClip,
    jumpStarted,
    landed: false,
    waterMode: state.waterMode,
    wadingSpeedScale,
    aimBlockedByWater,
    weaponSheathed: false,
    enteredDeepWater,
    shoreReturnStarted: false,
    shoreReturnCompleted: false,
    shoreReturnReason: null,
  };
}

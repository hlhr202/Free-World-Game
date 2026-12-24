import type { PerspectiveCamera } from 'three/webgpu';
import { DEFAULT_GAMEPLAY_CATALOG } from '@free-world/shared';
import {
  COLLISION_GROUPS,
  type PhysicsWorld,
  type Vec3Obj,
  type Vec3Tuple,
} from '../../physics/physics-world';
import type { CameraConfig } from '@free-world/shared';

export const CAMERA_INITIAL_YAW = (168 * Math.PI) / 180;
export const CAMERA_INITIAL_PITCH = 0.14;
export const CAMERA_ORBIT_LOOK_HEIGHT = 1.15;
export const CAMERA_SPRING_ARM_RADIUS = 0.25;
export const CAMERA_MIN_DISTANCE = 0.45;
export const CAMERA_PULLBACK_SKIN = 0.1;
export const CAMERA_ORBIT_SWEEP_PIVOT_HEIGHT = 1.0;
export const CAMERA_WATER_SURFACE_CLEARANCE_M = 0.28;
export const CAMERA_SKY_GAZE_START_PITCH_RAD = 0.24;
export const CAMERA_UPWARD_GAZE_MAX_PITCH_RAD = 1.12;
export const CAMERA_UPWARD_GAZE_GROUND_CLEARANCE_M = 0.36;
export const CAMERA_UPWARD_GAZE_MIN_DISTANCE_M = 4.4;
export const CAMERA_UPWARD_GAZE_LOOK_DISTANCE_M = 28.0;
const CAMERA_MOUSE_DAMPING_RATE = 18.0;
const CAMERA_SPRING_ARM_RECOVER_RATE = 10.0;

export interface CameraImpulseState {
  direction: Vec3Obj;
  magnitude: number;
  duration: number;
  remaining: number;
}

export type SpringArmCastFn = (
  origin: Vec3Tuple,
  radius: number,
  dir: Vec3Tuple,
  maxDist: number,
) => { distance: number } | null;

export interface CameraRigMathInput {
  playerPosition: Vec3Obj;
  yaw: number;
  pitch: number;
  aiming: boolean;
  aimBlend: number;
  dt: number;
  config: CameraConfig;
  impulse?: CameraImpulseState | null | undefined;
  springArmCast?: SpringArmCastFn | undefined;
  waterSurfaceSampler?: ((x: number, z: number) => number | null) | undefined;
}

export interface CameraRigEvalResult {
  position: Vec3Obj;
  lookTarget: Vec3Obj;
  forward: Vec3Obj;
  aimBlend: number;
  springArmPulledBack: boolean;
  springArmDistance: number;
  shakeOffset: Vec3Obj;
  nextImpulse: CameraImpulseState | null;
}

export interface CameraRigUpdateParams {
  playerPosition: Vec3Obj;
  aiming: boolean;
  dt: number;
  physics?: PhysicsWorld | undefined;
  camera?: PerspectiveCamera | undefined;
  excludeColliderHandle?: number | undefined;
  waterSurfaceSampler?: ((x: number, z: number) => number | null) | undefined;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec3(a: Vec3Obj, b: Vec3Obj, t: number): Vec3Obj {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
}

export function computeOrbitPosition(
  target: Vec3Obj,
  yaw: number,
  pitch: number,
  distance: number,
): Vec3Obj {
  const cosPitch = Math.cos(pitch);
  return {
    x: target.x + cosPitch * Math.sin(yaw) * distance,
    y: target.y + Math.sin(pitch) * distance,
    z: target.z + cosPitch * Math.cos(yaw) * distance,
  };
}

export function aimLookDirection(yaw: number, pitch: number): Vec3Obj {
  const cosPitch = Math.cos(pitch);
  return {
    x: -cosPitch * Math.sin(yaw),
    y: -Math.sin(pitch),
    z: -cosPitch * Math.cos(yaw),
  };
}

export function computeAimCameraPosition(
  playerOrigin: Vec3Obj,
  yaw: number,
  pitch: number,
  aim: CameraConfig['aim'],
): Vec3Obj {
  const pivotY = playerOrigin.y + aim.pivotHeight;
  const look = aimLookDirection(yaw, pitch);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  return {
    x: playerOrigin.x - look.x * aim.distance + rightX * aim.shoulderOffset,
    y: pivotY - look.y * aim.distance + aim.verticalOffset,
    z: playerOrigin.z - look.z * aim.distance + rightZ * aim.shoulderOffset,
  };
}

export function aimFocusPoint(
  playerOrigin: Vec3Obj,
  yaw: number,
  pitch: number,
  aim: CameraConfig['aim'],
): Vec3Obj {
  const cam = computeAimCameraPosition(playerOrigin, yaw, pitch, aim);
  const look = aimLookDirection(yaw, pitch);
  return {
    x: cam.x + look.x * aim.convergenceDistance,
    y: cam.y + look.y * aim.convergenceDistance,
    z: cam.z + look.z * aim.convergenceDistance,
  };
}

export function evaluateCameraRigMath(input: CameraRigMathInput): CameraRigEvalResult {
  const { playerPosition, yaw, pitch, aiming, config } = input;
  const dt = Math.max(0, input.dt);
  const goal = aiming ? 1 : 0;
  const alpha = dt > 0 ? 1 - Math.exp(-config.aim.blendRate * dt) : 0;
  const aimBlend = clamp(input.aimBlend + (goal - input.aimBlend) * alpha, 0, 1);

  let orbitPos: Vec3Obj;
  let orbitLookTarget: Vec3Obj;
  if (pitch < CAMERA_SKY_GAZE_START_PITCH_RAD) {
    const startPitch = CAMERA_SKY_GAZE_START_PITCH_RAD;
    const dist = config.orbit.distance;
    const startHoriz = Math.cos(startPitch) * dist;
    const startHeight = Math.sin(startPitch) * dist;
    const floorHeight = Math.min(
      CAMERA_UPWARD_GAZE_GROUND_CLEARANCE_M,
      Math.max(0.2, startHeight * 0.5),
    );
    const heightSpan = Math.max(0.05, startHeight - floorHeight);
    const heightDecayRate = (Math.cos(startPitch) * dist) / heightSpan;
    const deltaPitch = startPitch - pitch;
    const smoothHeight = floorHeight + heightSpan * Math.exp(-heightDecayRate * deltaPitch);

    const gazeSpan = startPitch + CAMERA_UPWARD_GAZE_MAX_PITCH_RAD;
    const gazeT = clamp(deltaPitch / gazeSpan, 0, 1);
    const gazeQuintic = gazeT * gazeT * gazeT * (gazeT * (gazeT * 6 - 15) + 10);
    const minHoriz = Math.min(startHoriz, CAMERA_UPWARD_GAZE_MIN_DISTANCE_M);
    const horizontalDist = lerp(startHoriz, minHoriz, gazeQuintic);

    orbitPos = {
      x: playerPosition.x + Math.sin(yaw) * horizontalDist,
      y: playerPosition.y + smoothHeight,
      z: playerPosition.z + Math.cos(yaw) * horizontalDist,
    };

    const startLookElev = Math.atan2(
      CAMERA_ORBIT_LOOK_HEIGHT - startHeight,
      Math.max(startHoriz, 0.5),
    );
    const targetMaxLookElev = 1.16;
    const lookElev = Math.min(
      Math.PI * 0.46,
      startLookElev + ((targetMaxLookElev - startLookElev) / gazeSpan) * deltaPitch,
    );
    const cosElev = Math.cos(lookElev);
    const sinElev = Math.sin(lookElev);
    orbitLookTarget = {
      x: orbitPos.x - cosElev * Math.sin(yaw) * CAMERA_UPWARD_GAZE_LOOK_DISTANCE_M,
      y: orbitPos.y + sinElev * CAMERA_UPWARD_GAZE_LOOK_DISTANCE_M,
      z: orbitPos.z - cosElev * Math.cos(yaw) * CAMERA_UPWARD_GAZE_LOOK_DISTANCE_M,
    };
  } else {
    orbitPos = computeOrbitPosition(playerPosition, yaw, pitch, config.orbit.distance);
    orbitLookTarget = {
      x: playerPosition.x,
      y: playerPosition.y + CAMERA_ORBIT_LOOK_HEIGHT,
      z: playerPosition.z,
    };
  }

  const aimPos = computeAimCameraPosition(playerPosition, yaw, pitch, config.aim);
  const desiredPos = lerpVec3(orbitPos, aimPos, aimBlend);
  const aimLookTarget = aimFocusPoint(playerPosition, yaw, pitch, config.aim);
  const lookTarget = lerpVec3(orbitLookTarget, aimLookTarget, aimBlend);

  const sweepPivotY = lerp(CAMERA_ORBIT_SWEEP_PIVOT_HEIGHT, config.aim.pivotHeight, aimBlend);
  const pivot: Vec3Obj = {
    x: playerPosition.x,
    y: playerPosition.y + sweepPivotY,
    z: playerPosition.z,
  };

  const dx = desiredPos.x - pivot.x;
  const dy = desiredPos.y - pivot.y;
  const dz = desiredPos.z - pivot.z;
  const targetDist = Math.hypot(dx, dy, dz);

  let resolvedPos = desiredPos;
  let springArmPulledBack = false;
  let springArmDistance = targetDist;

  if (targetDist > 1e-6 && input.springArmCast) {
    const invLen = 1 / targetDist;
    const dirToCam: Vec3Tuple = [dx * invLen, dy * invLen, dz * invLen];
    const hit = input.springArmCast(
      [pivot.x, pivot.y, pivot.z],
      CAMERA_SPRING_ARM_RADIUS,
      dirToCam,
      targetDist,
    );
    if (hit && hit.distance < targetDist) {
      springArmPulledBack = true;
      springArmDistance = Math.max(0.02, Math.min(targetDist, hit.distance - CAMERA_PULLBACK_SKIN));
      resolvedPos = {
        x: pivot.x + dirToCam[0] * springArmDistance,
        y: pivot.y + dirToCam[1] * springArmDistance,
        z: pivot.z + dirToCam[2] * springArmDistance,
      };
    }
  }

  let shakeOffset: Vec3Obj = { x: 0, y: 0, z: 0 };
  let nextImpulse: CameraImpulseState | null = null;
  if (input.impulse && input.impulse.duration > 0) {
    const remaining = Math.max(0, input.impulse.remaining - dt);
    if (remaining > 0) {
      const factor = remaining / input.impulse.duration;
      shakeOffset = {
        x: input.impulse.direction.x * input.impulse.magnitude * factor,
        y: input.impulse.direction.y * input.impulse.magnitude * factor,
        z: input.impulse.direction.z * input.impulse.magnitude * factor,
      };
      nextImpulse = {
        direction: input.impulse.direction,
        magnitude: input.impulse.magnitude,
        duration: input.impulse.duration,
        remaining,
      };
    }
  }

  const shakeLen = Math.hypot(shakeOffset.x, shakeOffset.y, shakeOffset.z);
  if (shakeLen > 1e-6 && input.springArmCast) {
    const invShake = 1 / shakeLen;
    const shakeHit = input.springArmCast(
      [resolvedPos.x, resolvedPos.y, resolvedPos.z],
      CAMERA_SPRING_ARM_RADIUS,
      [shakeOffset.x * invShake, shakeOffset.y * invShake, shakeOffset.z * invShake],
      shakeLen,
    );
    if (shakeHit && shakeHit.distance < shakeLen) {
      const safeShakeDist = Math.max(0, shakeHit.distance - CAMERA_PULLBACK_SKIN);
      const scale = safeShakeDist * invShake;
      shakeOffset = {
        x: shakeOffset.x * scale,
        y: shakeOffset.y * scale,
        z: shakeOffset.z * scale,
      };
    }
  }

  const position: Vec3Obj = {
    x: resolvedPos.x + shakeOffset.x,
    y: resolvedPos.y + shakeOffset.y,
    z: resolvedPos.z + shakeOffset.z,
  };

  if (input.waterSurfaceSampler) {
    const waterSurfaceY = input.waterSurfaceSampler(position.x, position.z);
    if (waterSurfaceY !== null && Number.isFinite(waterSurfaceY)) {
      const minWaterFloorY = waterSurfaceY + CAMERA_WATER_SURFACE_CLEARANCE_M;
      if (position.y < minWaterFloorY) {
        position.y = minWaterFloorY;
      }
    }
  }

  const fx = lookTarget.x - position.x;
  const fy = lookTarget.y - position.y;
  const fz = lookTarget.z - position.z;
  const fLen = Math.hypot(fx, fy, fz);
  const forward: Vec3Obj =
    fLen > 1e-6 ? { x: fx / fLen, y: fy / fLen, z: fz / fLen } : aimLookDirection(yaw, pitch);

  return {
    position,
    lookTarget,
    forward,
    aimBlend,
    springArmPulledBack,
    springArmDistance,
    shakeOffset,
    nextImpulse,
  };
}

export class CameraRig {
  yaw = CAMERA_INITIAL_YAW;
  pitch = CAMERA_INITIAL_PITCH;
  aimBlend = 0;
  position: Vec3Obj = { x: 0, y: 0, z: 0 };
  lookTarget: Vec3Obj = { x: 0, y: 0, z: 0 };
  forward: Vec3Obj = aimLookDirection(CAMERA_INITIAL_YAW, CAMERA_INITIAL_PITCH);
  private config: CameraConfig;
  private impulse: CameraImpulseState | null = null;
  private impulseCounter = 0;
  private smoothedYaw = CAMERA_INITIAL_YAW;
  private smoothedPitch = CAMERA_INITIAL_PITCH;
  private lastMouseYaw = CAMERA_INITIAL_YAW;
  private lastMousePitch = CAMERA_INITIAL_PITCH;
  private smoothedSpringArmDist: number | null = null;

  constructor(config?: CameraConfig) {
    this.config = config ?? DEFAULT_GAMEPLAY_CATALOG.profiles.default.camera;
  }

  setConfig(config: CameraConfig): void {
    this.config = config;
  }

  getConfig(): CameraConfig {
    return this.config;
  }

  applyMouseDelta(dx: number, dy: number, aiming: boolean): void {
    const [sensX, sensY] = this.config.orbit.sensitivity;
    const minPitch = aiming ? this.config.aim.pitchMin : this.config.orbit.pitchMin;
    const maxPitch = aiming ? this.config.aim.pitchMax : this.config.orbit.pitchMax;
    if (this.yaw !== this.lastMouseYaw) this.smoothedYaw = this.yaw;
    if (this.pitch !== this.lastMousePitch) this.smoothedPitch = this.pitch;
    this.yaw -= dx * sensX;
    this.pitch = clamp(this.pitch + dy * sensY, minPitch, maxPitch);
    this.lastMouseYaw = this.yaw;
    this.lastMousePitch = this.pitch;
  }

  triggerImpulse(magnitude: number, duration: number, direction?: Partial<Vec3Obj>): void {
    if (magnitude <= 0 || duration <= 0) {
      this.impulse = null;
      return;
    }
    let dir: Vec3Obj;
    if (direction && (direction.x !== undefined || direction.z !== undefined)) {
      const x = direction.x ?? 0;
      const y = direction.y ?? 0;
      const z = direction.z ?? 0;
      const len = Math.hypot(x, y, z);
      dir = len > 1e-6 ? { x: x / len, y: y / len, z: z / len } : { x: 1, y: 0, z: 0 };
    } else {
      const angle = this.impulseCounter * 2.399963229728653;
      this.impulseCounter += 1;
      dir = { x: Math.cos(angle), y: 0, z: Math.sin(angle) };
    }
    this.impulse = {
      direction: dir,
      magnitude,
      duration,
      remaining: duration,
    };
  }

  clearImpulse(): void {
    this.impulse = null;
  }

  getForwardXZ(): { x: number; z: number } {
    const len = Math.hypot(this.forward.x, this.forward.z);
    if (len <= 1e-6) {
      return { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) };
    }
    return { x: this.forward.x / len, z: this.forward.z / len };
  }

  getRightXZ(): { x: number; z: number } {
    const fwd = this.getForwardXZ();
    return { x: -fwd.z, z: fwd.x };
  }

  update(params: CameraRigUpdateParams): CameraRigEvalResult {
    const minPitch = params.aiming ? this.config.aim.pitchMin : this.config.orbit.pitchMin;
    const maxPitch = params.aiming ? this.config.aim.pitchMax : this.config.orbit.pitchMax;
    this.pitch = clamp(this.pitch, minPitch, maxPitch);

    const directYawOverride = this.yaw !== this.lastMouseYaw;
    const directPitchOverride = this.pitch !== this.lastMousePitch;
    if (directYawOverride) {
      this.smoothedYaw = this.yaw;
      this.lastMouseYaw = this.yaw;
    }
    if (directPitchOverride) {
      this.smoothedPitch = this.pitch;
      this.lastMousePitch = this.pitch;
    }

    const safeDt = Math.max(0, params.dt);
    if (safeDt > 0 && (!directYawOverride || !directPitchOverride)) {
      const dampAlpha = 1 - Math.exp(-CAMERA_MOUSE_DAMPING_RATE * safeDt);
      this.smoothedYaw = lerp(this.smoothedYaw, this.yaw, dampAlpha);
      this.smoothedPitch = clamp(
        lerp(this.smoothedPitch, this.pitch, dampAlpha),
        minPitch,
        maxPitch,
      );
    } else {
      this.smoothedYaw = this.yaw;
      this.smoothedPitch = this.pitch;
    }

    const physicsWorld = params.physics;
    const springArmCast: SpringArmCastFn | undefined = physicsWorld
      ? (origin, radius, dir, maxDist) =>
          physicsWorld.castSphere(
            origin,
            radius,
            dir,
            maxDist,
            COLLISION_GROUPS.CAMERA_QUERY,
            params.excludeColliderHandle,
          )
      : undefined;

    const result = evaluateCameraRigMath({
      playerPosition: params.playerPosition,
      yaw: this.smoothedYaw,
      pitch: this.smoothedPitch,
      aiming: params.aiming,
      aimBlend: this.aimBlend,
      dt: params.dt,
      config: this.config,
      impulse: this.impulse,
      springArmCast,
      waterSurfaceSampler: params.waterSurfaceSampler,
    });

    if (
      !directYawOverride &&
      !directPitchOverride &&
      safeDt > 0 &&
      this.smoothedSpringArmDist !== null
    ) {
      if (result.springArmDistance < this.smoothedSpringArmDist) {
        this.smoothedSpringArmDist = result.springArmDistance;
      } else {
        const recoverAlpha = 1 - Math.exp(-CAMERA_SPRING_ARM_RECOVER_RATE * safeDt);
        const blendedDist = lerp(
          this.smoothedSpringArmDist,
          result.springArmDistance,
          recoverAlpha,
        );
        this.smoothedSpringArmDist = blendedDist;
        if (result.springArmDistance > 1e-4 && blendedDist < result.springArmDistance - 1e-4) {
          const pivotY =
            params.playerPosition.y +
            lerp(CAMERA_ORBIT_SWEEP_PIVOT_HEIGHT, this.config.aim.pivotHeight, result.aimBlend);
          const ox = result.position.x - params.playerPosition.x;
          const oy = result.position.y - pivotY;
          const oz = result.position.z - params.playerPosition.z;
          const curLen = Math.hypot(ox, oy, oz);
          if (curLen > 1e-4) {
            const scale = blendedDist / curLen;
            result.position.x = params.playerPosition.x + ox * scale;
            result.position.y = pivotY + oy * scale;
            result.position.z = params.playerPosition.z + oz * scale;
            result.springArmDistance = blendedDist;
          }
        }
      }
    } else {
      this.smoothedSpringArmDist = result.springArmDistance;
    }

    if (params.physics) {
      const floorHit = params.physics.castRay(
        [result.position.x, result.position.y + 80, result.position.z],
        [0, -1, 0],
        80 + CAMERA_SPRING_ARM_RADIUS,
        COLLISION_GROUPS.TERRAIN,
      );
      if (floorHit) {
        const minY = floorHit.point.y + CAMERA_SPRING_ARM_RADIUS;
        if (result.position.y < minY) result.position.y = minY;
      }
    }

    if (params.waterSurfaceSampler) {
      const waterSurfaceY = params.waterSurfaceSampler(result.position.x, result.position.z);
      if (waterSurfaceY !== null && Number.isFinite(waterSurfaceY)) {
        const minWaterFloorY = waterSurfaceY + CAMERA_WATER_SURFACE_CLEARANCE_M;
        if (result.position.y < minWaterFloorY) {
          result.position.y = minWaterFloorY;
        }
      }
    }

    this.aimBlend = result.aimBlend;
    this.position = result.position;
    this.lookTarget = result.lookTarget;
    this.forward = result.forward;
    this.impulse = result.nextImpulse;

    if (params.camera) {
      params.camera.position.set(result.position.x, result.position.y, result.position.z);
      params.camera.lookAt(result.lookTarget.x, result.lookTarget.y, result.lookTarget.z);
    }

    return result;
  }

  getAimConvergencePoint(physics: PhysicsWorld, excludeColliderHandle?: number): Vec3Obj {
    const maxDist = this.config.aim.convergenceDistance;
    const dir = aimLookDirection(this.yaw, this.pitch);
    const hit = physics.castRay(
      [this.position.x, this.position.y, this.position.z],
      [dir.x, dir.y, dir.z],
      maxDist,
      COLLISION_GROUPS.PROJECTILE_QUERY,
      excludeColliderHandle,
    );
    if (hit) {
      return hit.point;
    }
    return {
      x: this.position.x + dir.x * maxDist,
      y: this.position.y + dir.y * maxDist,
      z: this.position.z + dir.z * maxDist,
    };
  }
}

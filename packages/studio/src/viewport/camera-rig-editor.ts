import {
  Euler,
  MathUtils,
  Quaternion,
  Spherical,
  Vector3,
  type PerspectiveCamera,
} from 'three/webgpu';
import type { EngineHost } from '@free-world/engine';
import { isEditableElementFocused } from '../state/level-actions';
import type { ViewAxisDirection } from '../state/studio-types';

export interface EditorCameraControllerOptions {
  camera: PerspectiveCamera;
  engineHost?: EngineHost | undefined;
  onFlySpeedChange?: ((speedMps: number) => void) | undefined;
  onProjectionChange?: ((isOrthographic: boolean) => void) | undefined;
}

interface SmoothTransition {
  startPos: Vector3;
  endPos: Vector3;
  startTarget: Vector3;
  endTarget: Vector3;
  startTimeMs: number;
  durationMs: number;
}

const MIN_FLY_SPEED = 2;
const MAX_FLY_SPEED = 160;
const MIN_ORBIT_DIST = 0.8;
const MAX_ORBIT_DIST = 3600;
const MAX_ORTHO_HALF_HEIGHT = 1600;

export class EditorCameraController {
  readonly orbitTarget = new Vector3(0, 2, -6);
  private orbitDistance = 26;
  private flySpeed = 16;
  private isOrthographic = false;
  private orthoHalfHeight = 22;
  private readonly flyEuler = new Euler(0, 0, 0, 'YXZ');
  private readonly spherical = new Spherical();
  private readonly fwdVec = new Vector3();
  private readonly rightVec = new Vector3();
  private readonly upVec = new Vector3();
  private readonly offsetVec = new Vector3();
  private transition: SmoothTransition | null = null;

  constructor(private readonly opts: EditorCameraControllerOptions) {
    this.syncFromCamera();
  }

  getFlySpeed(): number {
    return this.flySpeed;
  }

  getIsOrthographic(): boolean {
    return this.isOrthographic;
  }

  syncFromCamera(): void {
    const pose = this.opts.engineHost?.getEditorCameraPose();
    this.isOrthographic = Boolean(pose?.orthographic);
    this.orthoHalfHeight = pose?.orthoHalfHeight ?? 22;
    if (pose?.target) {
      this.orbitTarget.set(pose.target[0], pose.target[1], pose.target[2]);
      this.orbitDistance = MathUtils.clamp(
        this.opts.camera.position.distanceTo(this.orbitTarget),
        MIN_ORBIT_DIST,
        MAX_ORBIT_DIST,
      );
    } else {
      this.fwdVec.set(0, 0, -1).applyQuaternion(this.opts.camera.quaternion);
      this.orbitTarget
        .copy(this.opts.camera.position)
        .addScaledVector(this.fwdVec, this.orbitDistance);
    }
    this.flyEuler.setFromQuaternion(this.opts.camera.quaternion, 'YXZ');
  }

  private commitPoseToHost(): void {
    const cam = this.opts.camera;
    cam.updateMatrixWorld(true);
    this.opts.engineHost?.setEditorCameraPose({
      position: [cam.position.x, cam.position.y, cam.position.z],
      quaternion: [cam.quaternion.x, cam.quaternion.y, cam.quaternion.z, cam.quaternion.w],
      fov: cam.fov,
      orthographic: this.isOrthographic,
      orthoHalfHeight: this.orthoHalfHeight,
      target: [this.orbitTarget.x, this.orbitTarget.y, this.orbitTarget.z],
    });
  }

  orbit(dxPx: number, dyPx: number): void {
    this.transition = null;
    const cam = this.opts.camera;
    this.offsetVec.copy(cam.position).sub(this.orbitTarget);
    if (this.offsetVec.lengthSq() < 1e-4) {
      this.offsetVec.set(0, 4, this.orbitDistance);
    }
    this.spherical.setFromVector3(this.offsetVec);
    this.spherical.theta -= dxPx * 0.0052;
    this.spherical.phi = MathUtils.clamp(this.spherical.phi - dyPx * 0.0052, 0.04, Math.PI - 0.04);
    this.spherical.radius = MathUtils.clamp(this.spherical.radius, MIN_ORBIT_DIST, MAX_ORBIT_DIST);
    this.orbitDistance = this.spherical.radius;
    this.offsetVec.setFromSpherical(this.spherical);
    cam.position.copy(this.orbitTarget).add(this.offsetVec);
    cam.lookAt(this.orbitTarget);
    this.flyEuler.setFromQuaternion(cam.quaternion, 'YXZ');
    this.commitPoseToHost();
  }

  pan(dxPx: number, dyPx: number): void {
    this.transition = null;
    const cam = this.opts.camera;
    const scale = this.isOrthographic
      ? Math.max(0.003, (this.orthoHalfHeight * 2) / 720)
      : Math.max(0.0035, this.orbitDistance * 0.00145);
    this.rightVec.set(1, 0, 0).applyQuaternion(cam.quaternion);
    this.upVec.set(0, 1, 0).applyQuaternion(cam.quaternion);
    this.offsetVec
      .set(0, 0, 0)
      .addScaledVector(this.rightVec, -dxPx * scale)
      .addScaledVector(this.upVec, dyPx * scale);
    cam.position.add(this.offsetVec);
    this.orbitTarget.add(this.offsetVec);
    this.commitPoseToHost();
  }

  freeLook(dxPx: number, dyPx: number): void {
    this.transition = null;
    const cam = this.opts.camera;
    this.flyEuler.setFromQuaternion(cam.quaternion, 'YXZ');
    this.flyEuler.y -= dxPx * 0.0034;
    this.flyEuler.x = MathUtils.clamp(this.flyEuler.x - dyPx * 0.0034, -1.52, 1.52);
    cam.quaternion.setFromEuler(this.flyEuler);
    this.fwdVec.set(0, 0, -1).applyQuaternion(cam.quaternion);
    this.orbitTarget.copy(cam.position).addScaledVector(this.fwdVec, this.orbitDistance);
    this.commitPoseToHost();
  }

  handleWheel(deltaY: number, isRightDragActive: boolean): void {
    if (isRightDragActive) {
      const nextSpeed = MathUtils.clamp(
        this.flySpeed * Math.exp(-deltaY * 0.0015),
        MIN_FLY_SPEED,
        MAX_FLY_SPEED,
      );
      this.flySpeed = Number(nextSpeed.toFixed(1));
      this.opts.onFlySpeedChange?.(this.flySpeed);
      return;
    }

    this.transition = null;
    const cam = this.opts.camera;
    const factor = Math.exp(MathUtils.clamp(deltaY, -240, 240) * 0.0012);
    if (this.isOrthographic) {
      this.orthoHalfHeight = MathUtils.clamp(
        this.orthoHalfHeight * factor,
        1.2,
        MAX_ORTHO_HALF_HEIGHT,
      );
      cam.updateProjectionMatrix();
      this.commitPoseToHost();
      return;
    }

    this.offsetVec.copy(cam.position).sub(this.orbitTarget);
    const curDist = Math.max(0.05, this.offsetVec.length());
    const nextDist = MathUtils.clamp(curDist * factor, MIN_ORBIT_DIST, MAX_ORBIT_DIST);
    this.orbitDistance = nextDist;
    this.offsetVec.normalize().multiplyScalar(nextDist);
    cam.position.copy(this.orbitTarget).add(this.offsetVec);
    this.commitPoseToHost();
  }

  tick(nowMs: number, dt: number, rightDrag: boolean, heldKeys: ReadonlySet<string>): void {
    const cam = this.opts.camera;

    if (this.transition) {
      const elapsed = nowMs - this.transition.startTimeMs;
      const t = MathUtils.clamp(elapsed / this.transition.durationMs, 0, 1);
      const eased = 1 - (1 - t) ** 3;
      cam.position.lerpVectors(this.transition.startPos, this.transition.endPos, eased);
      this.orbitTarget.lerpVectors(this.transition.startTarget, this.transition.endTarget, eased);
      cam.lookAt(this.orbitTarget);
      this.orbitDistance = Math.max(MIN_ORBIT_DIST, cam.position.distanceTo(this.orbitTarget));
      this.flyEuler.setFromQuaternion(cam.quaternion, 'YXZ');
      if (t >= 1) this.transition = null;
      this.commitPoseToHost();
      return;
    }

    if (isEditableElementFocused()) return;

    const k = (code: string) => (heldKeys.has(code) ? 1 : 0);
    const fwd = (rightDrag ? k('KeyW') - k('KeyS') : 0) + k('ArrowUp') - k('ArrowDown');
    const strafe = (rightDrag ? k('KeyD') - k('KeyA') : 0) + k('ArrowRight') - k('ArrowLeft');
    const vert = rightDrag ? k('KeyE') - k('KeyQ') : 0;

    if (!fwd && !strafe && !vert) return;

    const boost = k('ShiftLeft') || k('ShiftRight') ? 2.6 : 1;
    const step = this.flySpeed * boost * dt;
    this.fwdVec.set(0, 0, -1).applyQuaternion(cam.quaternion);
    this.rightVec.set(1, 0, 0).applyQuaternion(cam.quaternion);

    this.offsetVec
      .set(0, 0, 0)
      .addScaledVector(this.fwdVec, fwd * step)
      .addScaledVector(this.rightVec, strafe * step);
    this.offsetVec.y += vert * step;

    cam.position.add(this.offsetVec);
    this.orbitTarget.copy(cam.position).addScaledVector(this.fwdVec, this.orbitDistance);
    this.commitPoseToHost();
  }

  focusPoint(targetCenter: Vector3, radius = 3.5): void {
    const cam = this.opts.camera;
    const dist = MathUtils.clamp(Math.max(5.5, radius * 2.35), 3.5, MAX_ORBIT_DIST);
    this.fwdVec.set(0, 0, -1).applyQuaternion(cam.quaternion);
    if (this.fwdVec.lengthSq() < 1e-4) this.fwdVec.set(0, -0.35, -0.93).normalize();
    const desiredPos = targetCenter.clone().addScaledVector(this.fwdVec, -dist);
    desiredPos.y = Math.max(desiredPos.y, targetCenter.y + Math.min(18, dist * 0.25));
    if (this.isOrthographic) {
      this.orthoHalfHeight = MathUtils.clamp(radius * 1.75, 2.5, MAX_ORTHO_HALF_HEIGHT);
    }
    this.startTransition(desiredPos, targetCenter, 220);
  }

  alignAxis(axis: ViewAxisDirection): void {
    const dist = MathUtils.clamp(this.orbitDistance, 6, MAX_ORBIT_DIST);
    const dir = new Vector3();
    switch (axis) {
      case '+Y':
        dir.set(0, 1, 0.001).normalize();
        break;
      case '-Y':
        dir.set(0, -1, 0.001).normalize();
        break;
      case '-Z':
        dir.set(0, 0, 1);
        break;
      case '+Z':
        dir.set(0, 0, -1);
        break;
      case '+X':
        dir.set(1, 0, 0);
        break;
      case '-X':
        dir.set(-1, 0, 0);
        break;
    }
    const desiredPos = this.orbitTarget.clone().addScaledVector(dir, dist);
    this.startTransition(desiredPos, this.orbitTarget.clone(), 200);
  }

  toggleProjection(): boolean {
    this.isOrthographic = !this.isOrthographic;
    if (this.isOrthographic) {
      this.orthoHalfHeight = MathUtils.clamp(this.orbitDistance * 0.52, 2.5, MAX_ORTHO_HALF_HEIGHT);
    }
    this.opts.camera.updateProjectionMatrix();
    this.commitPoseToHost();
    this.opts.onProjectionChange?.(this.isOrthographic);
    return this.isOrthographic;
  }

  resetOverview(): void {
    this.transition = null;
    if (this.opts.engineHost) {
      const pose = this.opts.engineHost.resetEditorCamera();
      this.isOrthographic = Boolean(pose.orthographic);
      this.orthoHalfHeight = pose.orthoHalfHeight ?? 22;
      if (pose.target) this.orbitTarget.set(...pose.target);
      this.orbitDistance = Math.max(
        MIN_ORBIT_DIST,
        this.opts.camera.position.distanceTo(this.orbitTarget),
      );
      this.flyEuler.setFromQuaternion(this.opts.camera.quaternion, 'YXZ');
      this.opts.onProjectionChange?.(this.isOrthographic);
      return;
    }
    const fallbackTarget = new Vector3(0, 2, -6);
    const fallbackPos = new Vector3(16, 16, -24);
    const q = new Quaternion();
    this.opts.camera.position.copy(fallbackPos);
    this.opts.camera.lookAt(fallbackTarget);
    q.copy(this.opts.camera.quaternion);
    this.orbitTarget.copy(fallbackTarget);
    this.orbitDistance = fallbackPos.distanceTo(fallbackTarget);
  }

  private startTransition(endPos: Vector3, endTarget: Vector3, durationMs: number): void {
    this.transition = {
      startPos: this.opts.camera.position.clone(),
      endPos,
      startTarget: this.orbitTarget.clone(),
      endTarget,
      startTimeMs: performance.now(),
      durationMs,
    };
  }
}

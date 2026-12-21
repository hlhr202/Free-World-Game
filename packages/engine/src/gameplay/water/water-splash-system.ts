import {
  Color,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  Quaternion,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
} from 'three/webgpu';
import type { Vec3Like } from '../weapons/weapon-types';

export const MAX_WATER_SPLASH_PARTICLES = 256;
const SPLASH_TEXTURE_SIZE = 64;
const SPLASH_GRAVITY_MPS2 = -9.81;

export interface WaterSplashSpawnParams {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  startScaleM: number;
  endScaleM: number;
  lifetimeSec: number;
  gravityScale?: number | undefined;
  dragPerSec?: number | undefined;
  tintR?: number | undefined;
  tintG?: number | undefined;
  tintB?: number | undefined;
}

export function createProceduralSplashTexture(): DataTexture {
  const size = SPLASH_TEXTURE_SIZE;
  const pixels = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    const ny = (y - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x - half) / half;
      const dist = Math.hypot(nx, ny);
      const angle = Math.atan2(ny, nx);
      const lobe = 0.88 + 0.08 * Math.sin(angle * 3.0 + 0.7) + 0.04 * Math.cos(angle * 5.0 - 0.4);
      const normalizedDist = dist / lobe;
      const core = Math.max(0, 1 - normalizedDist);
      const softAlpha = core * core * (3 - 2 * core);
      const rimSparkle = Math.max(0, 1 - Math.abs(normalizedDist - 0.62) * 3.5) * 0.18;
      const alpha = Math.max(0, Math.min(1, softAlpha * 0.92 + rimSparkle));
      const shade = Math.round((0.92 + 0.08 * core) * 255);
      const idx = (y * size + x) * 4;
      pixels[idx] = shade;
      pixels[idx + 1] = shade;
      pixels[idx + 2] = 255;
      pixels[idx + 3] = Math.round(alpha * 255);
    }
  }
  const texture = new DataTexture(pixels, size, size, RGBAFormat, UnsignedByteType);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

export class WaterSplashSystem {
  readonly group = new Group();
  readonly instancedMesh: InstancedMesh;

  private readonly texture: DataTexture;
  private readonly geometry: PlaneGeometry;
  private readonly material: MeshBasicNodeMaterial;

  private readonly active = new Uint8Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly ageSec = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly lifetimeSec = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly posX = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly posY = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly posZ = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly velX = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly velY = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly velZ = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly startScaleM = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly endScaleM = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly gravityScale = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly dragPerSec = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly tintR = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly tintG = new Float32Array(MAX_WATER_SPLASH_PARTICLES);
  private readonly tintB = new Float32Array(MAX_WATER_SPLASH_PARTICLES);

  private readonly scratchMatrix = new Matrix4();
  private readonly scratchPos = new Vector3();
  private readonly scratchScale = new Vector3();
  private readonly scratchQuat = new Quaternion();
  private readonly scratchUp = new Vector3(0, 1, 0);
  private readonly scratchLookTarget = new Vector3();
  private readonly scratchLookMatrix = new Matrix4();
  private readonly scratchColor = new Color();

  private activeCount = 0;
  private cursor = 0;
  private prngState = 0x9e3779b9;
  private disposed = false;

  constructor() {
    this.group.name = 'WaterSplashSystem';
    this.texture = createProceduralSplashTexture();
    this.geometry = new PlaneGeometry(1, 1);
    this.material = new MeshBasicNodeMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      opacity: 0.78,
    });

    this.instancedMesh = new InstancedMesh(
      this.geometry,
      this.material,
      MAX_WATER_SPLASH_PARTICLES,
    );
    this.instancedMesh.name = 'WaterSplashInstancedPool';
    this.instancedMesh.frustumCulled = false;
    this.instancedMesh.count = 0;
    this.instancedMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.group.add(this.instancedMesh);
  }

  getActiveParticleCount(): number {
    return this.activeCount;
  }

  spawnParticle(params: WaterSplashSpawnParams): number {
    if (this.disposed || params.lifetimeSec <= 0) return -1;
    let slot = -1;
    for (let i = 0; i < MAX_WATER_SPLASH_PARTICLES; i++) {
      const idx = (this.cursor + i) % MAX_WATER_SPLASH_PARTICLES;
      if (this.active[idx] === 0) {
        slot = idx;
        break;
      }
    }
    if (slot < 0) {
      slot = this.cursor;
    }
    this.cursor = (slot + 1) % MAX_WATER_SPLASH_PARTICLES;
    if (this.active[slot] === 0) {
      this.active[slot] = 1;
      this.activeCount += 1;
    }

    this.ageSec[slot] = 0;
    this.lifetimeSec[slot] = params.lifetimeSec;
    this.posX[slot] = params.x;
    this.posY[slot] = params.y;
    this.posZ[slot] = params.z;
    this.velX[slot] = params.vx;
    this.velY[slot] = params.vy;
    this.velZ[slot] = params.vz;
    this.startScaleM[slot] = params.startScaleM;
    this.endScaleM[slot] = params.endScaleM;
    this.gravityScale[slot] = params.gravityScale ?? 1.0;
    this.dragPerSec[slot] = params.dragPerSec ?? 1.8;
    this.tintR[slot] = params.tintR ?? 0.9;
    this.tintG[slot] = params.tintG ?? 0.96;
    this.tintB[slot] = params.tintB ?? 1.0;
    return slot;
  }

  emitFootstepSplash(worldX: number, surfaceY: number, worldZ: number, intensity = 1.0): void {
    const count = Math.max(3, Math.min(8, Math.round(4 + intensity * 3)));
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + this.nextRand() * 0.7;
      const radialSpeed = (0.7 + this.nextRand() * 1.1) * intensity;
      this.spawnParticle({
        x: worldX + Math.cos(angle) * 0.14,
        y: surfaceY + 0.04,
        z: worldZ + Math.sin(angle) * 0.14,
        vx: Math.cos(angle) * radialSpeed,
        vy: (1.5 + this.nextRand() * 1.4) * intensity,
        vz: Math.sin(angle) * radialSpeed,
        startScaleM: 0.14 * intensity,
        endScaleM: 0.42 * intensity,
        lifetimeSec: 0.32 + this.nextRand() * 0.18,
        gravityScale: 0.85,
        dragPerSec: 2.2,
      });
    }
  }

  emitRollCurtain(
    worldX: number,
    surfaceY: number,
    worldZ: number,
    dirX: number,
    dirZ: number,
  ): void {
    const dirLen = Math.hypot(dirX, dirZ);
    const fx = dirLen > 1e-5 ? dirX / dirLen : 0;
    const fz = dirLen > 1e-5 ? dirZ / dirLen : -1;
    const rx = -fz;
    const rz = fx;
    for (let i = 0; i < 12; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const spread = 0.7 + this.nextRand() * 1.6;
      const forwardBoost = -0.3 + this.nextRand() * 1.2;
      this.spawnParticle({
        x: worldX + rx * side * 0.28,
        y: surfaceY + 0.06,
        z: worldZ + rz * side * 0.28,
        vx: rx * side * spread + fx * forwardBoost,
        vy: 1.9 + this.nextRand() * 1.7,
        vz: rz * side * spread + fz * forwardBoost,
        startScaleM: 0.2,
        endScaleM: 0.68,
        lifetimeSec: 0.42 + this.nextRand() * 0.22,
        gravityScale: 0.9,
        dragPerSec: 1.9,
      });
    }
  }

  emitSwimWake(
    worldX: number,
    surfaceY: number,
    worldZ: number,
    vx: number,
    vz: number,
    sprinting: boolean,
  ): void {
    const speed = Math.hypot(vx, vz);
    const fx = speed > 1e-4 ? vx / speed : 0;
    const fz = speed > 1e-4 ? vz / speed : -1;
    const rx = -fz;
    const rz = fx;
    const count = sprinting ? 6 : 3;
    const scaleBoost = sprinting ? 1.35 : 1.0;
    for (let i = 0; i < count; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const lateral = (0.45 + this.nextRand() * 0.75) * scaleBoost;
      this.spawnParticle({
        x: worldX + rx * side * 0.34,
        y: surfaceY + 0.05,
        z: worldZ + rz * side * 0.34,
        vx: rx * side * lateral - fx * (0.4 + this.nextRand() * 0.5),
        vy: (0.45 + this.nextRand() * 0.65) * scaleBoost,
        vz: rz * side * lateral - fz * (0.4 + this.nextRand() * 0.5),
        startScaleM: 0.22 * scaleBoost,
        endScaleM: 0.62 * scaleBoost,
        lifetimeSec: 0.38 + this.nextRand() * 0.24,
        gravityScale: 0.35,
        dragPerSec: 2.6,
        tintR: 0.94,
        tintG: 0.98,
        tintB: 1.0,
      });
    }
  }

  emitPlungeColumn(worldX: number, surfaceY: number, worldZ: number, intensity = 1.0): void {
    const count = Math.max(10, Math.min(22, Math.round(14 * intensity)));
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + this.nextRand() * 0.4;
      const radialSpeed = (0.6 + this.nextRand() * 1.9) * intensity;
      this.spawnParticle({
        x: worldX + Math.cos(angle) * 0.24,
        y: surfaceY + 0.08,
        z: worldZ + Math.sin(angle) * 0.24,
        vx: Math.cos(angle) * radialSpeed,
        vy: (2.6 + this.nextRand() * 2.5) * intensity,
        vz: Math.sin(angle) * radialSpeed,
        startScaleM: 0.24 * intensity,
        endScaleM: 0.85 * intensity,
        lifetimeSec: 0.48 + this.nextRand() * 0.28,
        gravityScale: 1.05,
        dragPerSec: 1.5,
      });
    }
  }

  emitProjectileWaterHit(
    worldX: number,
    surfaceY: number,
    worldZ: number,
    kind: 'arrow' | 'magic',
  ): void {
    const isMagic = kind === 'magic';
    const count = isMagic ? 16 : 6;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + this.nextRand() * 0.5;
      const radialSpeed = isMagic ? 1.4 + this.nextRand() * 2.2 : 0.6 + this.nextRand() * 1.0;
      this.spawnParticle({
        x: worldX + Math.cos(angle) * (isMagic ? 0.2 : 0.08),
        y: surfaceY + 0.06,
        z: worldZ + Math.sin(angle) * (isMagic ? 0.2 : 0.08),
        vx: Math.cos(angle) * radialSpeed,
        vy: isMagic ? 1.8 + this.nextRand() * 2.2 : 1.7 + this.nextRand() * 1.5,
        vz: Math.sin(angle) * radialSpeed,
        startScaleM: isMagic ? 0.28 : 0.12,
        endScaleM: isMagic ? 1.1 : 0.36,
        lifetimeSec: isMagic ? 0.55 + this.nextRand() * 0.3 : 0.32 + this.nextRand() * 0.16,
        gravityScale: isMagic ? 0.32 : 1.0,
        dragPerSec: isMagic ? 2.4 : 1.8,
        tintR: isMagic ? 0.78 : 0.9,
        tintG: isMagic ? 0.92 : 0.96,
        tintB: 1.0,
      });
    }
  }

  emitMeleeWaterSlash(
    worldX: number,
    surfaceY: number,
    worldZ: number,
    dirX: number,
    dirZ: number,
  ): void {
    const len = Math.hypot(dirX, dirZ);
    const fx = len > 1e-5 ? dirX / len : 0;
    const fz = len > 1e-5 ? dirZ / len : -1;
    const rx = -fz;
    const rz = fx;
    for (let i = 0; i < 8; i++) {
      const arcOffset = (i / 7 - 0.5) * 1.4;
      this.spawnParticle({
        x: worldX + rx * arcOffset * 0.45,
        y: surfaceY + 0.05,
        z: worldZ + rz * arcOffset * 0.45,
        vx: fx * (1.2 + this.nextRand() * 1.5) + rx * arcOffset * 1.1,
        vy: 1.4 + this.nextRand() * 1.6,
        vz: fz * (1.2 + this.nextRand() * 1.5) + rz * arcOffset * 1.1,
        startScaleM: 0.16,
        endScaleM: 0.54,
        lifetimeSec: 0.34 + this.nextRand() * 0.2,
        gravityScale: 0.85,
        dragPerSec: 2.1,
      });
    }
  }

  update(dt: number, cameraPosition?: Vec3Like | null): void {
    if (this.disposed) return;
    const clampedDt = Math.max(0, dt);
    const camX = cameraPosition?.x ?? 0;
    const camY = cameraPosition?.y ?? 3;
    const camZ = cameraPosition?.z ?? 8;

    let visibleInstances = 0;
    let remainingActive = 0;

    for (let i = 0; i < MAX_WATER_SPLASH_PARTICLES; i++) {
      if (this.active[i] === 0) continue;
      const nextAge = (this.ageSec[i] ?? 0) + clampedDt;
      const life = this.lifetimeSec[i] ?? 0.001;
      if (nextAge >= life) {
        this.active[i] = 0;
        continue;
      }

      remainingActive += 1;
      this.ageSec[i] = nextAge;
      const dragFactor = Math.exp(-(this.dragPerSec[i] ?? 1.8) * clampedDt);
      const nextVx = (this.velX[i] ?? 0) * dragFactor;
      const nextVy =
        ((this.velY[i] ?? 0) + SPLASH_GRAVITY_MPS2 * (this.gravityScale[i] ?? 1.0) * clampedDt) *
        dragFactor;
      const nextVz = (this.velZ[i] ?? 0) * dragFactor;
      this.velX[i] = nextVx;
      this.velY[i] = nextVy;
      this.velZ[i] = nextVz;

      const px = (this.posX[i] ?? 0) + nextVx * clampedDt;
      const py = (this.posY[i] ?? 0) + nextVy * clampedDt;
      const pz = (this.posZ[i] ?? 0) + nextVz * clampedDt;
      this.posX[i] = px;
      this.posY[i] = py;
      this.posZ[i] = pz;

      const t = Math.max(0, Math.min(1, nextAge / life));
      const fade = 1 - t;
      const s0 = this.startScaleM[i] ?? 0.15;
      const s1 = this.endScaleM[i] ?? 0.5;
      const scaleM = (s0 + (s1 - s0) * t) * Math.max(0.05, Math.sqrt(fade));

      this.scratchPos.set(px, py, pz);
      this.scratchLookTarget.set(camX, camY, camZ);
      this.scratchLookMatrix.lookAt(this.scratchLookTarget, this.scratchPos, this.scratchUp);
      this.scratchQuat.setFromRotationMatrix(this.scratchLookMatrix);
      this.scratchScale.set(scaleM, scaleM, scaleM);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.instancedMesh.setMatrixAt(visibleInstances, this.scratchMatrix);

      const brightness = 0.55 + 0.45 * fade;
      this.scratchColor.setRGB(
        (this.tintR[i] ?? 0.9) * brightness,
        (this.tintG[i] ?? 0.96) * brightness,
        (this.tintB[i] ?? 1.0) * brightness,
      );
      this.instancedMesh.setColorAt(visibleInstances, this.scratchColor);
      visibleInstances += 1;
    }

    this.activeCount = remainingActive;
    this.instancedMesh.count = visibleInstances;
    if (visibleInstances > 0) {
      this.instancedMesh.instanceMatrix.needsUpdate = true;
      if (this.instancedMesh.instanceColor) {
        this.instancedMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  clear(): void {
    this.active.fill(0);
    this.activeCount = 0;
    this.cursor = 0;
    this.instancedMesh.count = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }

  private nextRand(): number {
    let x = this.prngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.prngState = x;
    return ((x >>> 0) % 10000) / 10000;
  }
}

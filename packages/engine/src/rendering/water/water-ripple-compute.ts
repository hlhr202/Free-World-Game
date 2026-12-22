import {
  Break,
  Fn,
  If,
  Loop,
  clamp,
  computeKernel,
  dot,
  exp,
  float,
  floor,
  fract,
  globalId,
  int,
  ivec2,
  max,
  min,
  mix,
  select,
  smoothstep,
  storage,
  storageTexture,
  texture,
  textureLoad,
  textureStore,
  uint,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  StorageBufferAttribute,
  StorageTexture,
  Vector4,
  type ComputeNode,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';
import type { ResolvedQualityPolicy } from '../quality';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';

export const WATER_RIPPLE_RESOLUTION = 256;
export const WATER_RIPPLE_WINDOW_SIZE_M = 32.0;
export const WATER_RIPPLE_TEXEL_SIZE_M = WATER_RIPPLE_WINDOW_SIZE_M / WATER_RIPPLE_RESOLUTION;
export const WATER_RIPPLE_MAX_IMPULSES = 16;

const PDE_FIXED_STEP_SEC = 1 / 60;
const PDE_MAX_SUBSTEPS_PER_FRAME = 2;
const PDE_ACTIVE_DECAY_STEPS = 360;
const PDE_WAVE_SPEED_SQ = 0.22;
const PDE_DAMPING_GAMMA = 0.986;
const PDE_HEIGHT_CLAMP_M = 0.35;
const PDE_EDGE_ABSORB_TEXELS = 12.0;

type NF = Node<'float'>;
type N2 = Node<'vec2'>;
type N4 = Node<'vec4'>;
type TexVec4 = ReturnType<typeof texture<'vec4'>>;

export interface WaterRippleImpulse {
  worldX: number;
  worldZ: number;
  radiusM: number;
  strength: number;
  velocityX?: number | undefined;
  velocityZ?: number | undefined;
}

export interface RippleWindowShift {
  originTexelX: number;
  originTexelZ: number;
  shiftTexelX: number;
  shiftTexelZ: number;
  originWorldX: number;
  originWorldZ: number;
}

export function computeRippleWindowShift(
  playerWorldX: number,
  playerWorldZ: number,
  prevOriginTexelX: number | null,
  prevOriginTexelZ: number | null,
): RippleWindowShift {
  const halfGrid = WATER_RIPPLE_RESOLUTION >> 1;
  const originTexelX = Math.floor(playerWorldX / WATER_RIPPLE_TEXEL_SIZE_M) - halfGrid;
  const originTexelZ = Math.floor(playerWorldZ / WATER_RIPPLE_TEXEL_SIZE_M) - halfGrid;
  const shiftTexelX = prevOriginTexelX === null ? 0 : originTexelX - prevOriginTexelX;
  const shiftTexelZ = prevOriginTexelZ === null ? 0 : originTexelZ - prevOriginTexelZ;
  return {
    originTexelX,
    originTexelZ,
    shiftTexelX,
    shiftTexelZ,
    originWorldX: originTexelX * WATER_RIPPLE_TEXEL_SIZE_M,
    originWorldZ: originTexelZ * WATER_RIPPLE_TEXEL_SIZE_M,
  };
}

function createRippleStorageTexture(name: string): StorageTexture {
  const tex = new StorageTexture(WATER_RIPPLE_RESOLUTION, WATER_RIPPLE_RESOLUTION);
  tex.name = name;
  tex.format = RGBAFormat;
  tex.type = HalfFloatType;
  tex.colorSpace = NoColorSpace;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export class WaterRippleCompute {
  readonly uWindowOriginSize = uniform(
    new Vector4(
      -WATER_RIPPLE_WINDOW_SIZE_M * 0.5,
      -WATER_RIPPLE_WINDOW_SIZE_M * 0.5,
      WATER_RIPPLE_WINDOW_SIZE_M,
      WATER_RIPPLE_TEXEL_SIZE_M,
    ),
  );
  readonly uAnalyticImpulseCount = uniform(0);

  private readonly uShiftAndMetaA = uniform(new Vector4(0, 0, 0, WATER_RIPPLE_RESOLUTION));
  private readonly uShiftAndMetaB = uniform(new Vector4(0, 0, 0, WATER_RIPPLE_RESOLUTION));
  private readonly uDomain = uniform(new Vector4(-800, -800, 1600, 1600));
  private readonly uGridAndOcean = uniform(new Vector4(513, 512, -28.0, 1.0));
  private readonly pingTexture: StorageTexture;
  private readonly pongTexture: StorageTexture;
  private readonly outputSamplerNode: TexVec4;
  private readonly impulseAttr: StorageBufferAttribute;
  private readonly impulseStorage: ReturnType<typeof storage<'vec4'>>;
  private readonly stepAtoB: ComputeNode;
  private readonly stepBtoA: ComputeNode;
  private readonly queuedImpulses: WaterRippleImpulse[] = [];
  private prevOriginTexelX: number | null = null;
  private prevOriginTexelZ: number | null = null;
  private pingIsCurrent = true;
  private stepAccumulatorSec = 0;
  private remainingActiveSteps = 0;
  private lastActiveImpulseCount = 0;
  private disposed = false;

  constructor(heightTexNode: TexVec4, waterFieldTexNode: TexVec4) {
    this.pingTexture = createRippleStorageTexture('WaterRippleStateA');
    this.pongTexture = createRippleStorageTexture('WaterRippleStateB');
    this.outputSamplerNode = texture<'vec4'>(this.pingTexture);
    this.outputSamplerNode.mergeable = false;
    this.impulseAttr = new StorageBufferAttribute(
      new Float32Array(WATER_RIPPLE_MAX_IMPULSES * 8),
      4,
    );
    this.impulseStorage = storage<'vec4'>(this.impulseAttr, 'vec4', WATER_RIPPLE_MAX_IMPULSES * 2);
    this.stepAtoB = this.buildStepCompute(
      this.pingTexture,
      this.pongTexture,
      this.uShiftAndMetaA,
      heightTexNode,
      waterFieldTexNode,
    );
    this.stepBtoA = this.buildStepCompute(
      this.pongTexture,
      this.pingTexture,
      this.uShiftAndMetaB,
      heightTexNode,
      waterFieldTexNode,
    );
    tagRenderStageResource(this.stepAtoB, RENDER_STAGES.waterRippleCompute);
    tagRenderStageResource(this.stepBtoA, RENDER_STAGES.waterRippleCompute);
  }

  getRippleTextureNode(): TexVec4 {
    return this.outputSamplerNode;
  }

  getImpulseStorageNode(): ReturnType<typeof storage<'vec4'>> {
    return this.impulseStorage;
  }

  getActiveImpulseCount(): number {
    return this.lastActiveImpulseCount;
  }

  setDomainParams(
    originX: number,
    originZ: number,
    extentX: number,
    extentZ: number,
    samplesPerAxis: number,
  ): void {
    this.uDomain.value.set(originX, originZ, extentX, extentZ);
    this.uGridAndOcean.value.x = samplesPerAxis;
    this.uGridAndOcean.value.y = Math.max(1, samplesPerAxis - 1);
  }

  setOceanState(enabled: boolean, seaLevelM: number): void {
    this.uGridAndOcean.value.z = seaLevelM;
    this.uGridAndOcean.value.w = enabled ? 1.0 : 0.0;
  }

  pushImpulses(impulses: readonly WaterRippleImpulse[]): void {
    if (this.disposed) return;
    for (const imp of impulses) {
      if (this.queuedImpulses.length >= WATER_RIPPLE_MAX_IMPULSES) break;
      if (
        !Number.isFinite(imp.worldX) ||
        !Number.isFinite(imp.worldZ) ||
        !Number.isFinite(imp.radiusM) ||
        !Number.isFinite(imp.strength)
      ) {
        continue;
      }
      this.queuedImpulses.push({
        worldX: imp.worldX,
        worldZ: imp.worldZ,
        radiusM: Math.max(0.12, Math.min(6.0, imp.radiusM)),
        strength: Math.max(-1.0, Math.min(1.0, imp.strength)),
        velocityX: imp.velocityX ?? 0,
        velocityZ: imp.velocityZ ?? 0,
      });
    }
  }

  update(
    renderer: Pick<WebGPURenderer, 'compute'>,
    quality: ResolvedQualityPolicy,
    dtSeconds: number,
    playerWorldX: number,
    playerWorldZ: number,
  ): void {
    if (this.disposed) return;

    const shift = computeRippleWindowShift(
      playerWorldX,
      playerWorldZ,
      this.prevOriginTexelX,
      this.prevOriginTexelZ,
    );
    this.prevOriginTexelX = shift.originTexelX;
    this.prevOriginTexelZ = shift.originTexelZ;
    this.uWindowOriginSize.value.set(
      shift.originWorldX,
      shift.originWorldZ,
      WATER_RIPPLE_WINDOW_SIZE_M,
      WATER_RIPPLE_TEXEL_SIZE_M,
    );

    const impulseCount = Math.min(WATER_RIPPLE_MAX_IMPULSES, this.queuedImpulses.length);
    this.lastActiveImpulseCount = impulseCount;
    const impulseArr = this.impulseAttr.array as Float32Array;
    for (let i = 0; i < impulseCount; i++) {
      const imp = this.queuedImpulses[i];
      if (!imp) break;
      const base = i * 8;
      impulseArr[base] = imp.worldX;
      impulseArr[base + 1] = imp.worldZ;
      impulseArr[base + 2] = imp.radiusM;
      impulseArr[base + 3] = imp.strength;
      impulseArr[base + 4] = imp.velocityX ?? 0;
      impulseArr[base + 5] = imp.velocityZ ?? 0;
      impulseArr[base + 6] = 0;
      impulseArr[base + 7] = 0;
    }
    this.queuedImpulses.length = 0;
    if (impulseCount > 0) {
      this.impulseAttr.needsUpdate = true;
      this.remainingActiveSteps = PDE_ACTIVE_DECAY_STEPS;
    }
    this.uAnalyticImpulseCount.value = impulseCount;

    if (!quality.water.enabled || quality.water.rippleMode !== 'pde') {
      return;
    }
    if (this.remainingActiveSteps <= 0) {
      this.stepAccumulatorSec = 0;
      return;
    }

    const safeDt = Math.max(0, Math.min(0.05, dtSeconds));
    this.stepAccumulatorSec += safeDt;
    let substeps = Math.floor(this.stepAccumulatorSec / PDE_FIXED_STEP_SEC);
    if (substeps > 0) {
      this.stepAccumulatorSec -= substeps * PDE_FIXED_STEP_SEC;
      substeps = Math.min(PDE_MAX_SUBSTEPS_PER_FRAME, substeps);
    } else if (impulseCount > 0 || shift.shiftTexelX !== 0 || shift.shiftTexelZ !== 0) {
      substeps = 1;
    }
    if (substeps <= 0) {
      return;
    }

    const groups = Math.ceil(WATER_RIPPLE_RESOLUTION / 8);
    const batchedKernels: ComputeNode[] = [];
    for (let step = 0; step < substeps; step++) {
      this.remainingActiveSteps = Math.max(0, this.remainingActiveSteps - 1);
      const restClearKeepFactor = this.remainingActiveSteps === 0 ? 0.0 : 1.0;
      const targetUniform = this.pingIsCurrent ? this.uShiftAndMetaA : this.uShiftAndMetaB;
      targetUniform.value.set(
        step === 0 ? shift.shiftTexelX : 0,
        step === 0 ? shift.shiftTexelZ : 0,
        step === 0 ? impulseCount : 0,
        restClearKeepFactor,
      );
      batchedKernels.push(this.pingIsCurrent ? this.stepAtoB : this.stepBtoA);
      this.pingIsCurrent = !this.pingIsCurrent;
    }
    if (batchedKernels.length === 1 && batchedKernels[0]) {
      void renderer.compute(batchedKernels[0], [groups, groups, 1]);
    } else {
      void renderer.compute(batchedKernels, [groups, groups, 1]);
    }
    this.outputSamplerNode.value = this.pingIsCurrent ? this.pingTexture : this.pongTexture;
  }

  private buildStepCompute(
    srcTex: StorageTexture,
    dstTex: StorageTexture,
    shiftAndMetaUniform: typeof this.uShiftAndMetaA,
    heightTexNode: TexVec4,
    waterFieldTexNode: TexVec4,
  ): ComputeNode {
    const srcTexNode = texture<'vec4'>(srcTex);

    const sampleBilinearTex = Fn(([texNode, worldXZ]: [TexVec4, N2]): N4 => {
      const uvNorm = clamp(worldXZ.sub(this.uDomain.xy).div(this.uDomain.zw), vec2(0.0), vec2(1.0));
      const gridPos = uvNorm.mul(this.uGridAndOcean.y);
      const maxC = vec2(this.uGridAndOcean.x.sub(1.0));
      const base = floor(gridPos);
      const frac = fract(gridPos);
      const ld = (ox: number, oz: number) =>
        textureLoad(texNode, ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)), int(0));
      return mix(mix(ld(0, 0), ld(1, 0), frac.x), mix(ld(0, 1), ld(1, 1), frac.x), frac.y);
    });

    const sampleWaterDepthAtWorld = Fn(([worldXZ]: [N2]): NF => {
      const inDomain = worldXZ.x
        .greaterThanEqual(this.uDomain.x)
        .and(worldXZ.x.lessThanEqual(this.uDomain.x.add(this.uDomain.z)))
        .and(worldXZ.y.greaterThanEqual(this.uDomain.y))
        .and(worldXZ.y.lessThanEqual(this.uDomain.y.add(this.uDomain.w)));
      const terrainY = sampleBilinearTex(heightTexNode, worldXZ).r;
      const waterField = sampleBilinearTex(waterFieldTexNode, worldXZ);
      const domainDepth = waterField.z.sub(terrainY);
      const outsideDepth = select(this.uGridAndOcean.w.greaterThan(0.5), float(24.0), float(-1.0));
      return select(inDomain, domainDepth, outsideDepth);
    });

    const kernelFn = Fn(() => {
      const gx = globalId.x;
      const gz = globalId.y;
      const resU = uint(WATER_RIPPLE_RESOLUTION);
      If(gx.lessThan(resU).and(gz.lessThan(resU)), () => {
        const ix = int(gx);
        const iz = int(gz);
        const maxIdx = int(WATER_RIPPLE_RESOLUTION - 1);
        const shiftX = int(shiftAndMetaUniform.x);
        const shiftZ = int(shiftAndMetaUniform.y);
        const srcX = ix.add(shiftX);
        const srcZ = iz.add(shiftZ);

        const worldXZ = this.uWindowOriginSize.xy.add(
          vec2(float(gx).add(0.5), float(gz).add(0.5)).mul(WATER_RIPPLE_TEXEL_SIZE_M),
        );
        const centerDepth = sampleWaterDepthAtWorld(worldXZ);
        const isWet = centerDepth.greaterThan(0.0);

        const outState = vec4(0.0, 0.0, 0.0, 0.0).toVar();

        If(isWet, () => {
          const srcValid = srcX
            .greaterThanEqual(int(0))
            .and(srcX.lessThanEqual(maxIdx))
            .and(srcZ.greaterThanEqual(int(0)))
            .and(srcZ.lessThanEqual(maxIdx));

          const readState = (cx: Node<'int'>, cz: Node<'int'>): N2 => {
            const ok = cx
              .greaterThanEqual(int(0))
              .and(cx.lessThanEqual(maxIdx))
              .and(cz.greaterThanEqual(int(0)))
              .and(cz.lessThanEqual(maxIdx));
            const clampedX = int(clamp(float(cx), float(0.0), float(WATER_RIPPLE_RESOLUTION - 1)));
            const clampedZ = int(clamp(float(cz), float(0.0), float(WATER_RIPPLE_RESOLUTION - 1)));
            const clamped = ivec2(clampedX, clampedZ);
            const loaded = textureLoad(srcTexNode, clamped, int(0)).rg;
            return select(ok, loaded, vec2(0.0, 0.0));
          };

          const centerPrev = select(srcValid, readState(srcX, srcZ), vec2(0.0, 0.0));
          const hCurr = centerPrev.r;
          const hPrev = centerPrev.g;

          const stepM = float(WATER_RIPPLE_TEXEL_SIZE_M);
          const wetL = sampleWaterDepthAtWorld(worldXZ.add(vec2(stepM.negate(), 0.0))).greaterThan(
            0.0,
          );
          const wetR = sampleWaterDepthAtWorld(worldXZ.add(vec2(stepM, 0.0))).greaterThan(0.0);
          const wetD = sampleWaterDepthAtWorld(worldXZ.add(vec2(0.0, stepM.negate()))).greaterThan(
            0.0,
          );
          const wetU = sampleWaterDepthAtWorld(worldXZ.add(vec2(0.0, stepM))).greaterThan(0.0);

          const hL = select(wetL, readState(srcX.sub(int(1)), srcZ).r, hCurr);
          const hR = select(wetR, readState(srcX.add(int(1)), srcZ).r, hCurr);
          const hD = select(wetD, readState(srcX, srcZ.sub(int(1))).r, hCurr);
          const hU = select(wetU, readState(srcX, srcZ.add(int(1))).r, hCurr);

          const laplacian = hL.add(hR).add(hD).add(hU).sub(hCurr.mul(4.0));
          const depthWaveSpeedScale = smoothstep(float(0.0), float(0.28), centerDepth);
          const cSq = float(PDE_WAVE_SPEED_SQ).mul(depthWaveSpeedScale);

          const borderDistX = min(float(gx), float(WATER_RIPPLE_RESOLUTION - 1).sub(float(gx)));
          const borderDistZ = min(float(gz), float(WATER_RIPPLE_RESOLUTION - 1).sub(float(gz)));
          const edgeMask = smoothstep(
            float(0.0),
            float(PDE_EDGE_ABSORB_TEXELS),
            min(borderDistX, borderDistZ),
          );
          const damping = mix(float(0.82), float(PDE_DAMPING_GAMMA), edgeMask).mul(
            shiftAndMetaUniform.w,
          );

          const hNext = hCurr.mul(2.0).sub(hPrev).add(cSq.mul(laplacian)).mul(damping).toVar();

          const impulseCount = int(shiftAndMetaUniform.z);
          If(impulseCount.greaterThan(int(0)), () => {
            Loop(
              { start: int(0), end: int(WATER_RIPPLE_MAX_IMPULSES), type: 'int', condition: '<' },
              ({ i }) => {
                If(i.greaterThanEqual(impulseCount), () => {
                  Break();
                });
                const baseIdx = uint(i).mul(uint(2));
                const posRadStr = this.impulseStorage.element(baseIdx);
                const vel = this.impulseStorage.element(baseIdx.add(uint(1)));
                const delta = worldXZ.sub(posRadStr.xy);
                const rad = max(posRadStr.z, float(0.12));
                const distSq = dot(delta, delta);
                const invRadSq = float(1.0).div(rad.mul(rad));
                const gaussian = exp(distSq.negate().mul(invRadSq).mul(1.8));
                const wakeBias = dot(delta, vel.xy).mul(invRadSq).mul(0.25);
                hNext.addAssign(posRadStr.w.mul(gaussian).mul(float(1.0).add(wakeBias)).mul(0.18));
              },
            );
          });

          const clampedH = clamp(hNext, float(-PDE_HEIGHT_CLAMP_M), float(PDE_HEIGHT_CLAMP_M));
          const invTwoStep = float(0.5 / WATER_RIPPLE_TEXEL_SIZE_M);
          const slopeX = hR.sub(hL).mul(invTwoStep);
          const slopeZ = hU.sub(hD).mul(invTwoStep);
          outState.assign(vec4(clampedH, hCurr, slopeX, slopeZ));
        });

        textureStore(storageTexture(dstTex), globalId.xy, outState).toWriteOnly();
      });
    });

    return computeKernel(kernelFn(), [8, 8, 1]);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stepAtoB.dispose();
    this.stepBtoA.dispose();
    this.pingTexture.dispose();
    this.pongTexture.dispose();
  }
}

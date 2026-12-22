import {
  Fn,
  If,
  computeKernel,
  cos,
  float,
  localId,
  max,
  select,
  sin,
  smoothstep,
  sqrt,
  storage,
  storageTexture,
  tanh,
  texture,
  textureStore,
  uint,
  uniform,
  uvec2,
  vec2,
  vec4,
  workgroupArray,
  workgroupBarrier,
  workgroupId,
} from 'three/tsl';
import {
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  StorageBufferAttribute,
  StorageTexture,
  Vector4,
  type ComputeNode,
  type Node,
  type UniformNode,
  type WebGPURenderer,
} from 'three/webgpu';
import type { VegetationProfile } from '@free-world/shared';
import type { ResolvedQualityPolicy } from '../quality';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';

export const WATER_GRAVITY_MPS2 = 9.80665;
export const WATER_PRIMARY_CASCADE_SIZE_M = 73.0;
export const WATER_CHOP_CASCADE_SIZE_M = 13.7;
export const WATER_SHORE_ATTENUATION_K0 = 0.45;
export const WATER_SHORE_ATTENUATION_DIST_M = 18.0;

const TWO_PI = Math.PI * 2;
const REFERENCE_OPEN_OCEAN_DEPTH_M = 32.0;
const REFERENCE_FETCH_LENGTH_M = 35_000.0;
const JONSWAP_PEAK_ENHANCEMENT = 3.3;
const CASCADE_SPLIT_WAVENUMBER_RAD_PER_M = TWO_PI / 9.0;
const DEFAULT_CHOPPINESS = 1.15;
const MIN_WIND_SPEED_MPS = 2.4;
const MAX_WIND_SPEED_MPS = 18.0;

type NF = Node<'float'>;
type N2 = Node<'vec2'>;

export interface WaterWindState {
  directionRad: number;
  directionX: number;
  directionZ: number;
  speedMps: number;
  gustStrength: number;
  choppiness: number;
}

export interface WaterCascadeTextures {
  displacementTexture: StorageTexture;
  slopeFoamTexture: StorageTexture;
  displacementNode: ReturnType<typeof texture<'vec4'>>;
  slopeFoamNode: ReturnType<typeof texture<'vec4'>>;
  patchSizeM: number;
}

export function resolveWaterWindState(wind: VegetationProfile['wind']): WaterWindState {
  const directionRad = (wind.directionDegrees * Math.PI) / 180;
  const clampedStrength = Math.max(0, Math.min(4, wind.strength));
  const clampedGust = Math.max(0, Math.min(4, wind.gustStrength));
  const speedMps = Math.min(
    MAX_WIND_SPEED_MPS,
    Math.max(MIN_WIND_SPEED_MPS, 2.8 + clampedStrength * 4.4 + clampedGust * 1.4),
  );
  const choppiness = Math.min(
    1.45,
    Math.max(0.55, DEFAULT_CHOPPINESS * (0.7 + clampedStrength * 0.35)),
  );
  return {
    directionRad,
    directionX: Math.cos(directionRad),
    directionZ: Math.sin(directionRad),
    speedMps,
    gustStrength: clampedGust,
    choppiness,
  };
}

export function evaluateShoreAttenuation(waterDepthM: number, shoreSignedDistM: number): number {
  const safeDepth = Math.max(0, waterDepthM);
  const depthFactor = Math.tanh(WATER_SHORE_ATTENUATION_K0 * safeDepth);
  const t = Math.max(0, Math.min(1, -shoreSignedDistM / WATER_SHORE_ATTENUATION_DIST_M));
  const shoreFactor = t * t * (3 - 2 * t);
  return depthFactor * shoreFactor;
}

export function evaluateShoreAttenuationTSL(waterDepthM: NF, shoreSignedDistM: NF): NF {
  const depthFactor = tanh(max(waterDepthM, float(0.0)).mul(WATER_SHORE_ATTENUATION_K0));
  const shoreFactor = smoothstep(
    float(0.0),
    float(WATER_SHORE_ATTENUATION_DIST_M),
    shoreSignedDistM.negate(),
  );
  return depthFactor.mul(shoreFactor);
}

export function evaluateTmaDepthFactor(omegaRadPerSec: number, depthM: number): number {
  const omegaH = omegaRadPerSec * Math.sqrt(Math.max(0.05, depthM) / WATER_GRAVITY_MPS2);
  if (omegaH <= 1.0) {
    return 0.5 * omegaH * omegaH;
  }
  if (omegaH < 2.0) {
    const delta = 2.0 - omegaH;
    return 1.0 - 0.5 * delta * delta;
  }
  return 1.0;
}

export function evaluateTmaSpectrumDensity(
  omegaRadPerSec: number,
  windSpeedMps: number,
  depthM = REFERENCE_OPEN_OCEAN_DEPTH_M,
  fetchM = REFERENCE_FETCH_LENGTH_M,
): number {
  if (omegaRadPerSec <= 1e-4) return 0;
  const safeWind = Math.max(MIN_WIND_SPEED_MPS, windSpeedMps);
  const dimensionlessFetch = (WATER_GRAVITY_MPS2 * fetchM) / (safeWind * safeWind);
  const alpha = 0.076 * Math.pow(dimensionlessFetch, -0.22);
  const omegaPeak = 22.0 * (WATER_GRAVITY_MPS2 / safeWind) * Math.pow(dimensionlessFetch, -0.33);
  const sigma = omegaRadPerSec <= omegaPeak ? 0.07 : 0.09;
  const ratio = omegaPeak / omegaRadPerSec;
  const ratio2 = ratio * ratio;
  const ratio4 = ratio2 * ratio2;
  const peakArg = (omegaRadPerSec - omegaPeak) / (sigma * omegaPeak);
  const peakExponent = Math.exp(-0.5 * peakArg * peakArg);
  const jonswap =
    ((alpha * WATER_GRAVITY_MPS2 * WATER_GRAVITY_MPS2) / Math.pow(omegaRadPerSec, 5)) *
    Math.exp(-1.25 * ratio4) *
    Math.pow(JONSWAP_PEAK_ENHANCEMENT, peakExponent);
  return jonswap * evaluateTmaDepthFactor(omegaRadPerSec, depthM);
}

function hashUint32(seed: number): number {
  let x = seed >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function gaussianPairFromGrid(ix: number, iz: number, seed: number): [number, number] {
  const h0 = hashUint32(Math.imul(ix + 4096, 374761393) ^ Math.imul(iz + 4096, 668265263) ^ seed);
  const h1 = hashUint32(h0 ^ 0x9e3779b9);
  const u1 = Math.max(1e-6, (h0 + 0.5) / 4294967296);
  const u2 = (h1 + 0.5) / 4294967296;
  const radius = Math.sqrt(-2.0 * Math.log(u1));
  const angle = TWO_PI * u2;
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
}

function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(edge1 - edge0, 1e-6)));
  return t * t * (3 - 2 * t);
}

export function buildTmaInitialSpectrumBuffer(options: {
  resolution: number;
  patchSizeM: number;
  wind: WaterWindState;
  bandRole: 'primary' | 'chop';
  depthM?: number | undefined;
  seed?: number | undefined;
}): Float32Array {
  const n = options.resolution;
  const halfN = n >> 1;
  const patchSizeM = options.patchSizeM;
  const depthM = options.depthM ?? REFERENCE_OPEN_OCEAN_DEPTH_M;
  const seed = options.seed ?? (options.bandRole === 'primary' ? 104729 : 224737);
  const dk = TWO_PI / patchSizeM;
  const dkArea = dk * dk;
  const rawRe = new Float32Array(n * n);
  const rawIm = new Float32Array(n * n);
  const smallWaveCutoffM = options.bandRole === 'primary' ? 0.14 : 0.035;

  for (let iz = 0; iz < n; iz++) {
    const mz = iz < halfN ? iz : iz - n;
    const kz = mz * dk;
    for (let ix = 0; ix < n; ix++) {
      const mx = ix < halfN ? ix : ix - n;
      const kx = mx * dk;
      const kLen = Math.hypot(kx, kz);
      if (kLen < 1e-4) continue;

      const bandWeight =
        options.bandRole === 'primary'
          ? 1.0 -
            smoothstepCpu(
              CASCADE_SPLIT_WAVENUMBER_RAD_PER_M * 0.72,
              CASCADE_SPLIT_WAVENUMBER_RAD_PER_M * 1.28,
              kLen,
            )
          : smoothstepCpu(
              CASCADE_SPLIT_WAVENUMBER_RAD_PER_M * 0.72,
              CASCADE_SPLIT_WAVENUMBER_RAD_PER_M * 1.28,
              kLen,
            );
      if (bandWeight <= 1e-4) continue;

      const kh = Math.min(50.0, kLen * depthM);
      const tanhKh = Math.tanh(kh);
      const omega = Math.sqrt(WATER_GRAVITY_MPS2 * kLen * tanhKh);
      const sech = 1.0 / Math.cosh(kh);
      const dOmegaDk =
        (WATER_GRAVITY_MPS2 * (tanhKh + kh * sech * sech)) / Math.max(2.0 * omega, 1e-5);
      const sTma = evaluateTmaSpectrumDensity(omega, options.wind.speedMps, depthM);
      const cosTheta = (kx * options.wind.directionX + kz * options.wind.directionZ) / kLen;
      const aligned = Math.max(0, cosTheta);
      const opposite = Math.max(0, -cosTheta);
      const directional =
        (0.16 + 0.84 * (aligned * aligned + 0.14 * opposite * opposite)) / Math.PI;
      const capillaryDamp = Math.exp(-kLen * kLen * smallWaveCutoffM * smallWaveCutoffM);
      const energy = Math.max(
        0,
        (sTma / kLen) * dOmegaDk * directional * capillaryDamp * bandWeight,
      );
      const amplitude = Math.sqrt(0.5 * energy * dkArea);
      const [gRe, gIm] = gaussianPairFromGrid(mx, mz, seed);
      const idx = iz * n + ix;
      rawRe[idx] = gRe * amplitude;
      rawIm[idx] = gIm * amplitude;
    }
  }

  const packed = new Float32Array(n * n * 4);
  for (let iz = 0; iz < n; iz++) {
    const conjZ = (n - iz) & (n - 1);
    for (let ix = 0; ix < n; ix++) {
      const conjX = (n - ix) & (n - 1);
      const idx = iz * n + ix;
      const conjIdx = conjZ * n + conjX;
      const out = idx * 4;
      packed[out] = rawRe[idx] ?? 0;
      packed[out + 1] = rawIm[idx] ?? 0;
      packed[out + 2] = rawRe[conjIdx] ?? 0;
      packed[out + 3] = -(rawIm[conjIdx] ?? 0);
    }
  }
  return packed;
}

function createCascadeStorageTexture(resolution: number, name: string): StorageTexture {
  const tex = new StorageTexture(resolution, resolution);
  tex.name = name;
  tex.format = RGBAFormat;
  tex.type = HalfFloatType;
  tex.colorSpace = NoColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function complexMul(a: N2, b: N2): N2 {
  return vec2(a.x.mul(b.x).sub(a.y.mul(b.y)), a.x.mul(b.y).add(a.y.mul(b.x)));
}

function packComplexPair(a: N2, b: N2): N2 {
  return vec2(a.x.sub(b.y), a.y.add(b.x));
}

function buildBitReverseIndex(indexNode: Node<'uint'>, log2N: number): Node<'uint'> {
  let rev: Node<'uint'> = uint(0);
  for (let bitIdx = 0; bitIdx < log2N; bitIdx++) {
    const bit = indexNode.shiftRight(uint(bitIdx)).bitAnd(uint(1));
    rev = rev.bitOr(bit.shiftLeft(uint(log2N - 1 - bitIdx)));
  }
  return rev;
}

type WorkgroupVec4Buffer = ReturnType<typeof workgroupArray> & {
  element(indexNode: Node<'uint'>): Node<'vec4'>;
};

function createWorkgroupVec4Array(count: number): WorkgroupVec4Buffer {
  return workgroupArray('vec4', count) as WorkgroupVec4Buffer;
}

function runRadix2ButterflyStages(
  sharedA: WorkgroupVec4Buffer,
  sharedB: WorkgroupVec4Buffer,
  laneIndex: Node<'uint'>,
  log2N: number,
): void {
  for (let stage = 0; stage < log2N; stage++) {
    const halfSpan = 1 << stage;
    const span = halfSpan << 1;
    const isUpper = laneIndex.bitAnd(uint(halfSpan)).notEqual(uint(0));
    const partner = laneIndex.bitXor(uint(halfSpan));
    const evenIdx = select(isUpper, partner, laneIndex);
    const oddIdx = select(isUpper, laneIndex, partner);
    const kIndex = float(laneIndex.bitAnd(uint(halfSpan - 1)));
    const angle = kIndex.mul(TWO_PI / span);
    const twiddle = vec2(cos(angle), sin(angle));

    const evenA = sharedA.element(evenIdx).toConst();
    const oddA = sharedA.element(oddIdx).toConst();
    const evenB = sharedB.element(evenIdx).toConst();
    const oddB = sharedB.element(oddIdx).toConst();

    const twOddA0 = complexMul(twiddle, oddA.xy);
    const twOddA1 = complexMul(twiddle, oddA.zw);
    const twOddB0 = complexMul(twiddle, oddB.xy);
    const twOddB1 = complexMul(twiddle, oddB.zw);
    const twOddA = vec4(twOddA0.x, twOddA0.y, twOddA1.x, twOddA1.y);
    const twOddB = vec4(twOddB0.x, twOddB0.y, twOddB1.x, twOddB1.y);

    workgroupBarrier();
    sharedA.element(laneIndex).assign(select(isUpper, evenA.sub(twOddA), evenA.add(twOddA)));
    sharedB.element(laneIndex).assign(select(isUpper, evenB.sub(twOddB), evenB.add(twOddB)));
    workgroupBarrier();
  }
}

interface CascadeComputePipeline {
  resolution: number;
  patchSizeM: number;
  h0Attr: StorageBufferAttribute;
  pingAAttr: StorageBufferAttribute;
  pingBAttr: StorageBufferAttribute;
  horizontalCompute: ComputeNode;
  verticalCompute: ComputeNode;
  displacementTexture: StorageTexture;
  slopeFoamTexture: StorageTexture;
}

function createCascadeComputePipeline(options: {
  resolution: number;
  patchSizeM: number;
  label: string;
  initialH0: Float32Array;
  uTimeChoppiness: UniformNode<'vec4', Vector4>;
}): CascadeComputePipeline {
  const n = options.resolution;
  const log2N = Math.round(Math.log2(n));
  const halfN = n >> 1;
  const dk = TWO_PI / options.patchSizeM;

  const h0Attr = new StorageBufferAttribute(options.initialH0, 4);
  const pingAAttr = new StorageBufferAttribute(new Float32Array(n * n * 4), 4);
  const pingBAttr = new StorageBufferAttribute(new Float32Array(n * n * 4), 4);

  const h0Storage = storage<'vec4'>(h0Attr, 'vec4', n * n);
  const pingAStorage = storage<'vec4'>(pingAAttr, 'vec4', n * n);
  const pingBStorage = storage<'vec4'>(pingBAttr, 'vec4', n * n);

  const displacementTexture = createCascadeStorageTexture(n, `WaterDisplacement_${options.label}`);
  const slopeFoamTexture = createCascadeStorageTexture(n, `WaterSlopeFoam_${options.label}`);

  const horizontalFn = Fn(() => {
    const sharedA = createWorkgroupVec4Array(n);
    const sharedB = createWorkgroupVec4Array(n);

    const x = localId.x;
    const z = workgroupId.y;
    const idx = z.mul(uint(n)).add(x);
    const h0Packed = h0Storage.element(idx);

    const mx = select(x.lessThan(uint(halfN)), float(x), float(x).sub(float(n)));
    const mz = select(z.lessThan(uint(halfN)), float(z), float(z).sub(float(n)));
    const kx = mx.mul(dk);
    const kz = mz.mul(dk);
    const kLen = sqrt(kx.mul(kx).add(kz.mul(kz)));
    const safeK = max(kLen, float(1e-5));
    const kh = kLen.mul(REFERENCE_OPEN_OCEAN_DEPTH_M);
    const omega = sqrt(kLen.mul(WATER_GRAVITY_MPS2).mul(tanh(kh)));
    const phase = omega.mul(options.uTimeChoppiness.x);
    const cP = cos(phase);
    const sP = sin(phase);
    const hPos = complexMul(h0Packed.xy, vec2(cP, sP));
    const hNeg = complexMul(h0Packed.zw, vec2(cP, sP.negate()));
    const hT = select(kLen.greaterThan(1e-5), hPos.add(hNeg), vec2(0.0, 0.0));

    const nxK = kx.div(safeK);
    const nzK = kz.div(safeK);
    const dxSpec = vec2(hT.y.mul(nxK), hT.x.negate().mul(nxK));
    const dzSpec = vec2(hT.y.mul(nzK), hT.x.negate().mul(nzK));
    const sxSpec = vec2(hT.y.negate().mul(kx), hT.x.mul(kx));
    const szSpec = vec2(hT.y.negate().mul(kz), hT.x.mul(kz));
    const jxxSpec = hT.mul(kx.mul(nxK));
    const jzzSpec = hT.mul(kz.mul(nzK));
    const jxzSpec = hT.mul(kx.mul(nzK));

    const p0 = packComplexPair(hT, dxSpec);
    const p1 = packComplexPair(dzSpec, sxSpec);
    const p2 = packComplexPair(szSpec, jxxSpec);
    const p3 = packComplexPair(jzzSpec, jxzSpec);

    const revX = buildBitReverseIndex(x, log2N);
    sharedA.element(revX).assign(vec4(p0.x, p0.y, p1.x, p1.y));
    sharedB.element(revX).assign(vec4(p2.x, p2.y, p3.x, p3.y));
    workgroupBarrier();

    runRadix2ButterflyStages(sharedA, sharedB, x, log2N);

    pingAStorage.element(idx).assign(sharedA.element(x));
    pingBStorage.element(idx).assign(sharedB.element(x));
  });

  const verticalFn = Fn(() => {
    const sharedA = createWorkgroupVec4Array(n);
    const sharedB = createWorkgroupVec4Array(n);

    const z = localId.x;
    const x = workgroupId.y;
    const idx = z.mul(uint(n)).add(x);

    const revZ = buildBitReverseIndex(z, log2N);
    sharedA.element(revZ).assign(pingAStorage.element(idx));
    sharedB.element(revZ).assign(pingBStorage.element(idx));
    workgroupBarrier();

    runRadix2ButterflyStages(sharedA, sharedB, z, log2N);

    const outA = sharedA.element(z);
    const outB = sharedB.element(z);
    const chop = options.uTimeChoppiness.y;
    const dy = outA.x;
    const dx = outA.y.mul(chop);
    const dz = outA.z.mul(chop);
    const sx = outA.w;
    const sz = outB.x;
    const jxx = float(1.0).add(outB.y.mul(chop));
    const jzz = float(1.0).add(outB.z.mul(chop));
    const jxz = outB.w.mul(chop);
    const jacobian = jxx.mul(jzz).sub(jxz.mul(jxz));
    const crestFold = smoothstep(float(0.75), float(0.15), jacobian);

    const coord = uvec2(x, z);
    If(x.lessThan(uint(n)).and(z.lessThan(uint(n))), () => {
      textureStore(
        storageTexture(displacementTexture),
        coord,
        vec4(dx, dy, dz, jacobian),
      ).toWriteOnly();
      textureStore(
        storageTexture(slopeFoamTexture),
        coord,
        vec4(sx, sz, jacobian, crestFold),
      ).toWriteOnly();
    });
  });

  const horizontalCompute = computeKernel(horizontalFn(), [n, 1, 1]);
  const verticalCompute = computeKernel(verticalFn(), [n, 1, 1]);

  return {
    resolution: n,
    patchSizeM: options.patchSizeM,
    h0Attr,
    pingAAttr,
    pingBAttr,
    horizontalCompute,
    verticalCompute,
    displacementTexture,
    slopeFoamTexture,
  };
}

export class WaterSpectrumCompute {
  private readonly uTimeChoppiness = uniform(new Vector4(0, DEFAULT_CHOPPINESS, 1, 0));
  private primaryPipeline: CascadeComputePipeline | null = null;
  private chopPipeline: CascadeComputePipeline | null = null;
  private readonly primaryDispNode: ReturnType<typeof texture<'vec4'>>;
  private readonly primarySlopeNode: ReturnType<typeof texture<'vec4'>>;
  private readonly chopDispNode: ReturnType<typeof texture<'vec4'>>;
  private readonly chopSlopeNode: ReturnType<typeof texture<'vec4'>>;
  private readonly fallbackDispTex: StorageTexture;
  private readonly fallbackSlopeTex: StorageTexture;
  private activeResolution = 0;
  private windState: WaterWindState = resolveWaterWindState({
    directionDegrees: 35,
    strength: 0.75,
    gustStrength: 0.3,
    frequencyHz: 0.4,
  });
  private spectrumDirty = true;
  private disposed = false;

  constructor(initialResolution = 128) {
    this.fallbackDispTex = createCascadeStorageTexture(4, 'WaterDispFallback');
    this.fallbackSlopeTex = createCascadeStorageTexture(4, 'WaterSlopeFallback');
    this.primaryDispNode = texture<'vec4'>(this.fallbackDispTex);
    this.primarySlopeNode = texture<'vec4'>(this.fallbackSlopeTex);
    this.chopDispNode = texture<'vec4'>(this.fallbackDispTex);
    this.chopSlopeNode = texture<'vec4'>(this.fallbackSlopeTex);
    if (initialResolution === 128 || initialResolution === 256) {
      this.rebuildPipelines(initialResolution);
    }
  }

  applyWind(wind: VegetationProfile['wind']): void {
    const next = resolveWaterWindState(wind);
    const changed =
      Math.abs(next.directionRad - this.windState.directionRad) > 1e-3 ||
      Math.abs(next.speedMps - this.windState.speedMps) > 1e-2 ||
      Math.abs(next.choppiness - this.windState.choppiness) > 1e-3;
    this.windState = next;
    this.uTimeChoppiness.value.y = next.choppiness;
    if (changed) {
      this.spectrumDirty = true;
    }
  }

  getWindState(): WaterWindState {
    return this.windState;
  }

  getActiveResolution(): number {
    return this.activeResolution;
  }

  getCascades(): readonly [WaterCascadeTextures, WaterCascadeTextures] {
    return [
      {
        displacementTexture: this.primaryPipeline?.displacementTexture ?? this.fallbackDispTex,
        slopeFoamTexture: this.primaryPipeline?.slopeFoamTexture ?? this.fallbackSlopeTex,
        displacementNode: this.primaryDispNode,
        slopeFoamNode: this.primarySlopeNode,
        patchSizeM: WATER_PRIMARY_CASCADE_SIZE_M,
      },
      {
        displacementTexture: this.chopPipeline?.displacementTexture ?? this.fallbackDispTex,
        slopeFoamTexture: this.chopPipeline?.slopeFoamTexture ?? this.fallbackSlopeTex,
        displacementNode: this.chopDispNode,
        slopeFoamNode: this.chopSlopeNode,
        patchSizeM: WATER_CHOP_CASCADE_SIZE_M,
      },
    ];
  }

  update(
    renderer: Pick<WebGPURenderer, 'compute'>,
    quality: ResolvedQualityPolicy,
    elapsedSeconds: number,
  ): void {
    if (this.disposed) return;
    if (!quality.water.enabled || quality.water.waveMode !== 'ifft') {
      return;
    }
    const targetRes = quality.water.spectrumResolution >= 256 ? 256 : 128;
    if (targetRes !== this.activeResolution || !this.primaryPipeline || !this.chopPipeline) {
      this.rebuildPipelines(targetRes);
    }
    if (!this.primaryPipeline || !this.chopPipeline) return;

    if (this.spectrumDirty) {
      this.uploadInitialSpectra(targetRes);
      this.spectrumDirty = false;
    }

    this.uTimeChoppiness.value.x = elapsedSeconds;
    this.uTimeChoppiness.value.y = this.windState.choppiness;

    void renderer.compute(
      [
        this.primaryPipeline.horizontalCompute,
        this.primaryPipeline.verticalCompute,
        this.chopPipeline.horizontalCompute,
        this.chopPipeline.verticalCompute,
      ],
      [1, this.primaryPipeline.resolution, 1],
    );
  }

  private uploadInitialSpectra(resolution: number): void {
    if (!this.primaryPipeline || !this.chopPipeline) return;
    const primaryH0 = buildTmaInitialSpectrumBuffer({
      resolution,
      patchSizeM: WATER_PRIMARY_CASCADE_SIZE_M,
      wind: this.windState,
      bandRole: 'primary',
    });
    const chopH0 = buildTmaInitialSpectrumBuffer({
      resolution,
      patchSizeM: WATER_CHOP_CASCADE_SIZE_M,
      wind: this.windState,
      bandRole: 'chop',
    });
    (this.primaryPipeline.h0Attr.array as Float32Array).set(primaryH0);
    this.primaryPipeline.h0Attr.needsUpdate = true;
    (this.chopPipeline.h0Attr.array as Float32Array).set(chopH0);
    this.chopPipeline.h0Attr.needsUpdate = true;
  }

  private rebuildPipelines(resolution: number): void {
    this.disposePipelines();
    const primaryH0 = buildTmaInitialSpectrumBuffer({
      resolution,
      patchSizeM: WATER_PRIMARY_CASCADE_SIZE_M,
      wind: this.windState,
      bandRole: 'primary',
    });
    const chopH0 = buildTmaInitialSpectrumBuffer({
      resolution,
      patchSizeM: WATER_CHOP_CASCADE_SIZE_M,
      wind: this.windState,
      bandRole: 'chop',
    });
    this.primaryPipeline = createCascadeComputePipeline({
      resolution,
      patchSizeM: WATER_PRIMARY_CASCADE_SIZE_M,
      label: `Primary${resolution}`,
      initialH0: primaryH0,
      uTimeChoppiness: this.uTimeChoppiness,
    });
    this.chopPipeline = createCascadeComputePipeline({
      resolution,
      patchSizeM: WATER_CHOP_CASCADE_SIZE_M,
      label: `Chop${resolution}`,
      initialH0: chopH0,
      uTimeChoppiness: this.uTimeChoppiness,
    });
    for (const cascade of [this.primaryPipeline, this.chopPipeline]) {
      tagRenderStageResource(cascade.horizontalCompute, RENDER_STAGES.waterSpectrumCompute);
      tagRenderStageResource(cascade.verticalCompute, RENDER_STAGES.waterSpectrumCompute);
    }
    this.primaryDispNode.value = this.primaryPipeline.displacementTexture;
    this.primarySlopeNode.value = this.primaryPipeline.slopeFoamTexture;
    this.chopDispNode.value = this.chopPipeline.displacementTexture;
    this.chopSlopeNode.value = this.chopPipeline.slopeFoamTexture;
    this.activeResolution = resolution;
    this.spectrumDirty = false;
  }

  private disposePipelines(): void {
    for (const pipeline of [this.primaryPipeline, this.chopPipeline]) {
      if (!pipeline) continue;
      pipeline.horizontalCompute.dispose();
      pipeline.verticalCompute.dispose();
      pipeline.displacementTexture.dispose();
      pipeline.slopeFoamTexture.dispose();
    }
    this.primaryPipeline = null;
    this.chopPipeline = null;
    this.activeResolution = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposePipelines();
    this.fallbackDispTex.dispose();
    this.fallbackSlopeTex.dispose();
  }
}

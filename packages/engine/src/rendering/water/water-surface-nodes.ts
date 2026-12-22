import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  clamp,
  cos,
  dot,
  exp,
  float,
  floor,
  fract,
  int,
  ivec2,
  length,
  max,
  min,
  mix,
  normalize,
  select,
  sin,
  smoothstep,
  textureLoad,
  uint,
  vec2,
  vec3,
  vec4,
  pow,
  type texture,
} from 'three/tsl';
import type { Node, StorageBufferNode } from 'three/webgpu';
import { WATER_RIPPLE_MAX_IMPULSES } from './water-ripple-compute';

export const WATER_RAPID_STREAK_SPEED_MPS = 1.55;
export const WATER_FLOW_CYCLE_SECONDS = 3.0;
export const WATER_FLOW_UV_SCALE = 0.52;
export const WATER_CHOP_FOOTPRINT_FADE_START_M = 0.75;
export const WATER_CHOP_FOOTPRINT_FADE_END_M = 4.8;
export const WATER_PRIMARY_FOOTPRINT_FADE_START_M = 4.2;
export const WATER_PRIMARY_FOOTPRINT_FADE_END_M = 26.0;
export const WATER_MACRO_FOOTPRINT_FADE_START_M = 16.0;
export const WATER_MACRO_FOOTPRINT_FADE_END_M = 95.0;
export const WATER_LEADR_CHOP_VARIANCE = 0.019;
export const WATER_LEADR_PRIMARY_VARIANCE = 0.015;
export const WATER_LEADR_MACRO_VARIANCE = 0.006;
export const WATER_OUTER_OCEAN_BOUNDARY_OUTER_INSET_M = 5.0;
export const WATER_OUTER_OCEAN_BOUNDARY_INNER_INSET_M = 75.0;
const WATER_OUTER_OCEAN_MAX_INSET_FRACTION = 0.25;
export const WATER_VALID_SURFACE_MIN_Y_M = -9000.0;

const TWO_PI = Math.PI * 2;
const CHOP_GOLDEN_ANGLE_RAD = (38.2 * Math.PI) / 180;
const CHOP_GOLDEN_COS = Math.cos(CHOP_GOLDEN_ANGLE_RAD);
const CHOP_GOLDEN_SIN = Math.sin(CHOP_GOLDEN_ANGLE_RAD);
const CHOP_GOLDEN_SCALE = 0.618;
const MACRO_ROT_ANGLE_RAD = (23.5 * Math.PI) / 180;
const MACRO_ROT_COS = Math.cos(MACRO_ROT_ANGLE_RAD);
const MACRO_ROT_SIN = Math.sin(MACRO_ROT_ANGLE_RAD);
const MACRO_DETILE_SCALE = 0.37;

type NF = Node<'float'>;
type N2 = Node<'vec2'>;
type N3 = Node<'vec3'>;
type N4 = Node<'vec4'>;
type TexVec4 = ReturnType<typeof texture<'vec4'>>;

function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(edge1 - edge0, 1e-6)));
  return t * t * (3 - 2 * t);
}

export interface OceanFootprintFilterEvaluation {
  chopWeight: number;
  primaryWeight: number;
  macroWeight: number;
  filteredSlopeVariance: number;
  effectiveRoughness: number;
}

export function evaluateOceanFootprintFilterWeights(
  maxFootprintM: number,
  windSpeedMps: number,
  baseRoughness = 0.035,
): OceanFootprintFilterEvaluation {
  const chopWeight =
    1.0 -
    smoothstepCpu(
      WATER_CHOP_FOOTPRINT_FADE_START_M,
      WATER_CHOP_FOOTPRINT_FADE_END_M,
      maxFootprintM,
    );
  const primaryWeight =
    1.0 -
    smoothstepCpu(
      WATER_PRIMARY_FOOTPRINT_FADE_START_M,
      WATER_PRIMARY_FOOTPRINT_FADE_END_M,
      maxFootprintM,
    );
  const macroWeight =
    1.0 -
    smoothstepCpu(
      WATER_MACRO_FOOTPRINT_FADE_START_M,
      WATER_MACRO_FOOTPRINT_FADE_END_M,
      maxFootprintM,
    );
  const windEnergy = Math.max(0.28, Math.min(1.75, windSpeedMps / 8.5));
  const filteredSlopeVariance =
    ((1.0 - chopWeight * chopWeight) * WATER_LEADR_CHOP_VARIANCE +
      (1.0 - primaryWeight * primaryWeight) * WATER_LEADR_PRIMARY_VARIANCE +
      (1.0 - macroWeight * macroWeight) * WATER_LEADR_MACRO_VARIANCE) *
    windEnergy;
  const effectiveRoughness = Math.sqrt(
    Math.max(0.0012, Math.min(0.48, baseRoughness * baseRoughness + filteredSlopeVariance)),
  );
  return {
    chopWeight,
    primaryWeight,
    macroWeight,
    filteredSlopeVariance,
    effectiveRoughness,
  };
}

export function evaluateOuterOceanMarginWeight(
  worldX: number,
  worldZ: number,
  domainOriginX: number,
  domainOriginZ: number,
  domainExtentX: number,
  domainExtentZ: number,
  oceanEnabled: boolean,
): number {
  if (!oceanEnabled) return 0;
  const centerX = domainOriginX + domainExtentX * 0.5;
  const centerZ = domainOriginZ + domainExtentZ * 0.5;
  const halfExtentX = domainExtentX * 0.5;
  const halfExtentZ = domainExtentZ * 0.5;
  const distFromBoundaryM = Math.min(
    halfExtentX - Math.abs(worldX - centerX),
    halfExtentZ - Math.abs(worldZ - centerZ),
  );
  const minHalfExtentM = Math.min(halfExtentX, halfExtentZ);
  const outerInsetM = Math.max(
    2.0,
    Math.min(
      WATER_OUTER_OCEAN_BOUNDARY_INNER_INSET_M,
      minHalfExtentM * WATER_OUTER_OCEAN_MAX_INSET_FRACTION,
    ),
  );
  const innerInsetM = Math.min(WATER_OUTER_OCEAN_BOUNDARY_OUTER_INSET_M, outerInsetM - 1.0);
  return 1.0 - smoothstepCpu(innerInsetM, outerInsetM, distFromBoundaryM);
}

export function evaluateSentinelSafeWaterSurfaceY(
  z00: number,
  z10: number,
  z01: number,
  z11: number,
  fracX: number,
  fracZ: number,
  fallbackSurfaceY: number,
): number {
  const w00 = (1 - fracX) * (1 - fracZ);
  const w10 = fracX * (1 - fracZ);
  const w01 = (1 - fracX) * fracZ;
  const w11 = fracX * fracZ;
  const v00 = z00 > WATER_VALID_SURFACE_MIN_Y_M ? w00 : 0;
  const v10 = z10 > WATER_VALID_SURFACE_MIN_Y_M ? w10 : 0;
  const v01 = z01 > WATER_VALID_SURFACE_MIN_Y_M ? w01 : 0;
  const v11 = z11 > WATER_VALID_SURFACE_MIN_Y_M ? w11 : 0;
  const vSum = v00 + v10 + v01 + v11;
  if (vSum <= 1e-4) return fallbackSurfaceY;
  return (z00 * v00 + z10 * v10 + z01 * v01 + z11 * v11) / vSum;
}

export function createWaterGridSamplersTSL(
  domainRect: N4,
  heightGrid: N4,
): {
  sampleBilinear: (texNode: TexVec4, worldXZ: N2) => N4;
  sampleWaterFieldBilinear: (texNode: TexVec4, worldXZ: N2, fallbackSurfaceY: NF) => N4;
  sampleWaterFieldSmoothBilinear: (texNode: TexVec4, worldXZ: N2, fallbackSurfaceY: NF) => N4;
} {
  const sampleGrid = (texNode: TexVec4, worldXZ: N2, smoothHermite: boolean): N4 => {
    const uvNorm = clamp(worldXZ.sub(domainRect.xy).div(domainRect.zw), vec2(0.0), vec2(1.0));
    const gridPos = uvNorm.mul(heightGrid.z);
    const maxC = vec2(heightGrid.x.sub(1.0), heightGrid.y.sub(1.0));
    const base = floor(gridPos);
    const rawFrac = fract(gridPos);
    const frac = smoothHermite
      ? rawFrac.mul(rawFrac).mul(vec2(3.0).sub(rawFrac.mul(2.0)))
      : rawFrac;
    const ld = (ox: number, oz: number) =>
      textureLoad(texNode, ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)), int(0));
    return mix(mix(ld(0, 0), ld(1, 0), frac.x), mix(ld(0, 1), ld(1, 1), frac.x), frac.y);
  };
  const sampleWaterFieldSafe = (
    texNode: TexVec4,
    worldXZ: N2,
    fallbackSurfaceY: NF,
    smoothHermite: boolean,
  ): N4 => {
    const uvNorm = clamp(worldXZ.sub(domainRect.xy).div(domainRect.zw), vec2(0.0), vec2(1.0));
    const gridPos = uvNorm.mul(heightGrid.z);
    const maxC = vec2(heightGrid.x.sub(1.0), heightGrid.y.sub(1.0));
    const base = floor(gridPos);
    const rawFrac = fract(gridPos);
    const frac = smoothHermite
      ? rawFrac.mul(rawFrac).mul(vec2(3.0).sub(rawFrac.mul(2.0)))
      : rawFrac;
    const ld = (ox: number, oz: number) =>
      textureLoad(texNode, ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)), int(0));
    const t00 = ld(0, 0);
    const t10 = ld(1, 0);
    const t01 = ld(0, 1);
    const t11 = ld(1, 1);
    const invX = float(1.0).sub(frac.x);
    const invZ = float(1.0).sub(frac.y);
    const w00 = invX.mul(invZ);
    const w10 = frac.x.mul(invZ);
    const w01 = invX.mul(frac.y);
    const w11 = frac.x.mul(frac.y);
    const linearFlowAndShore = t00.mul(w00).add(t10.mul(w10)).add(t01.mul(w01)).add(t11.mul(w11));
    const v00 = select(t00.z.greaterThan(WATER_VALID_SURFACE_MIN_Y_M), w00, float(0.0));
    const v10 = select(t10.z.greaterThan(WATER_VALID_SURFACE_MIN_Y_M), w10, float(0.0));
    const v01 = select(t01.z.greaterThan(WATER_VALID_SURFACE_MIN_Y_M), w01, float(0.0));
    const v11 = select(t11.z.greaterThan(WATER_VALID_SURFACE_MIN_Y_M), w11, float(0.0));
    const vSum = v00.add(v10).add(v01).add(v11);
    const zSum = t00.z.mul(v00).add(t10.z.mul(v10)).add(t01.z.mul(v01)).add(t11.z.mul(v11));
    const safeZ = select(
      vSum.greaterThan(1e-4),
      zSum.div(max(vSum, float(1e-4))),
      fallbackSurfaceY,
    );
    return vec4(linearFlowAndShore.x, linearFlowAndShore.y, safeZ, linearFlowAndShore.w);
  };
  const sampleBilinear = Fn(([texNode, worldXZ]: [TexVec4, N2]): N4 =>
    sampleGrid(texNode, worldXZ, false),
  );
  const sampleWaterFieldBilinear = Fn(
    ([texNode, worldXZ, fallbackSurfaceY]: [TexVec4, N2, NF]): N4 =>
      sampleWaterFieldSafe(texNode, worldXZ, fallbackSurfaceY, false),
  );
  const sampleWaterFieldSmoothBilinear = Fn(
    ([texNode, worldXZ, fallbackSurfaceY]: [TexVec4, N2, NF]): N4 =>
      sampleWaterFieldSafe(texNode, worldXZ, fallbackSurfaceY, true),
  );
  return {
    sampleBilinear: (texNode, worldXZ) => sampleBilinear(texNode, worldXZ),
    sampleWaterFieldBilinear: (texNode, worldXZ, fallbackSurfaceY) =>
      sampleWaterFieldBilinear(texNode, worldXZ, fallbackSurfaceY),
    sampleWaterFieldSmoothBilinear: (texNode, worldXZ, fallbackSurfaceY) =>
      sampleWaterFieldSmoothBilinear(texNode, worldXZ, fallbackSurfaceY),
  };
}

export function evaluateOuterOceanMarginTSL(
  posXZ: N2,
  domainRect: N4,
  oceanEnabledFlag: NF,
  isSkirt: Node<'bool'>,
): NF {
  const oceanEnabled = oceanEnabledFlag.greaterThan(0.5);
  const domainCenterXZ = domainRect.xy.add(domainRect.zw.mul(0.5));
  const domainHalfExtentXZ = domainRect.zw.mul(0.5);
  const distFromBoundaryM = min(
    domainHalfExtentXZ.x.sub(abs(posXZ.x.sub(domainCenterXZ.x))),
    domainHalfExtentXZ.y.sub(abs(posXZ.y.sub(domainCenterXZ.y))),
  );
  const minHalfExtentM = min(domainHalfExtentXZ.x, domainHalfExtentXZ.y);
  const outerInsetM = max(
    float(2.0),
    min(
      float(WATER_OUTER_OCEAN_BOUNDARY_INNER_INSET_M),
      minHalfExtentM.mul(WATER_OUTER_OCEAN_MAX_INSET_FRACTION),
    ),
  );
  const innerInsetM = min(float(WATER_OUTER_OCEAN_BOUNDARY_OUTER_INSET_M), outerInsetM.sub(1.0));
  const marginInDomain = float(1.0).sub(smoothstep(innerInsetM, outerInsetM, distFromBoundaryM));
  return select(isSkirt, float(1.0), select(oceanEnabled, marginInDomain, float(0.0)));
}

export function evaluateFlowAdvectionDisplacementUv(flowSpeedMps: number): number {
  return flowSpeedMps * WATER_FLOW_CYCLE_SECONDS * WATER_FLOW_UV_SCALE;
}

export function hash21(cell: N2): NF {
  const p = fract(cell.mul(vec2(123.34, 456.21)));
  const d = dot(p, p.add(45.32));
  return fract(p.x.add(d).mul(p.y.add(d)));
}

export function valueNoise2D(pos: N2): NF {
  const i = floor(pos);
  const f = fract(pos);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  const a = hash21(i);
  const b = hash21(i.add(vec2(1.0, 0.0)));
  const c = hash21(i.add(vec2(0.0, 1.0)));
  const d = hash21(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

export function fbmWaterNoise(pos: N2): NF {
  const n0 = valueNoise2D(pos);
  const n1 = valueNoise2D(pos.mul(2.07).add(vec2(17.3, 9.1)));
  const n2 = valueNoise2D(pos.mul(4.19).add(vec2(3.7, 29.4)));
  return n0.mul(0.54).add(n1.mul(0.3)).add(n2.mul(0.16));
}

export interface AnalyticWaveResult {
  displacement: N3;
  slopeXZ: N2;
  jacobian: NF;
  filteredVariance: NF;
}

export function evaluateAnalyticGerstnerWavesTSL(
  worldXZ: N2,
  elapsed: NF,
  windDirXZ: N2,
  windSpeedMps: NF,
  amplitudeScale: NF,
  maxFootprintM: NF = float(0.0),
): AnalyticWaveResult {
  const safeWind = select(
    dot(windDirXZ, windDirXZ).greaterThan(1e-5),
    normalize(windDirXZ),
    vec2(0.82, 0.57),
  );
  const windPerp = vec2(safeWind.y.negate(), safeWind.x);
  const speedScale = clamp(windSpeedMps.div(8.5), 0.35, 1.85);
  const ampScale = amplitudeScale.mul(speedScale);

  const waveSpecs: ReadonlyArray<{
    align: number;
    perp: number;
    wavelengthM: number;
    ampM: number;
    steepness: number;
  }> = [
    { align: 0.96, perp: 0.28, wavelengthM: 28.0, ampM: 0.24, steepness: 0.42 },
    { align: 0.84, perp: -0.54, wavelengthM: 16.5, ampM: 0.14, steepness: 0.38 },
    { align: 0.62, perp: 0.78, wavelengthM: 8.7, ampM: 0.068, steepness: 0.32 },
    { align: 0.92, perp: -0.39, wavelengthM: 4.3, ampM: 0.032, steepness: 0.26 },
  ];

  let dx: NF = float(0.0);
  let dy: NF = float(0.0);
  let dz: NF = float(0.0);
  let sx: NF = float(0.0);
  let sz: NF = float(0.0);
  let jSum: NF = float(0.0);
  let filteredVar: NF = float(0.0);

  for (const spec of waveSpecs) {
    const dir = normalize(safeWind.mul(spec.align).add(windPerp.mul(spec.perp)));
    const k = TWO_PI / spec.wavelengthM;
    const omega = Math.sqrt(9.80665 * k);
    const amp = float(spec.ampM).mul(ampScale);
    const q = float(spec.steepness);
    const nyquistFade = float(1.0).sub(
      smoothstep(float(spec.wavelengthM * 0.1), float(spec.wavelengthM * 0.42), maxFootprintM),
    );
    const phase = dot(dir, worldXZ).mul(k).sub(elapsed.mul(omega));
    const c = cos(phase);
    const s = sin(phase);
    dx = dx.add(dir.x.mul(q).mul(amp).mul(c));
    dy = dy.add(amp.mul(s));
    dz = dz.add(dir.y.mul(q).mul(amp).mul(c));
    const ka = float(k).mul(amp);
    const filteredKa = ka.mul(nyquistFade);
    sx = sx.add(dir.x.mul(filteredKa).mul(c));
    sz = sz.add(dir.y.mul(filteredKa).mul(c));
    jSum = jSum.add(q.mul(filteredKa).mul(s));
    filteredVar = filteredVar.add(
      ka
        .mul(ka)
        .mul(0.5)
        .mul(float(1.0).sub(nyquistFade.mul(nyquistFade))),
    );
  }

  return {
    displacement: vec3(dx, dy, dz),
    slopeXZ: vec2(sx, sz),
    jacobian: clamp(float(1.0).sub(jSum), float(0.05), float(2.0)),
    filteredVariance: filteredVar,
  };
}

export interface FilteredOceanWaveResult {
  slopeXZ: N2;
  jacobian: NF;
  filteredVariance: NF;
}

export function evaluateFilteredIfftOceanWavesTSL(options: {
  worldXZ: N2;
  maxFootprintM: NF;
  primarySlopeFoamNode: TexVec4;
  chopSlopeFoamNode: TexVec4;
  primaryPatchSizeM: number;
  chopPatchSizeM: number;
  windSpeedMps: NF;
  waveEnvScale: NF;
}): FilteredOceanWaveResult {
  const {
    worldXZ,
    maxFootprintM,
    primarySlopeFoamNode,
    chopSlopeFoamNode,
    primaryPatchSizeM,
    chopPatchSizeM,
    windSpeedMps,
    waveEnvScale,
  } = options;

  const chopWeight = float(1.0).sub(
    smoothstep(
      float(WATER_CHOP_FOOTPRINT_FADE_START_M),
      float(WATER_CHOP_FOOTPRINT_FADE_END_M),
      maxFootprintM,
    ),
  );
  const primaryWeight = float(1.0).sub(
    smoothstep(
      float(WATER_PRIMARY_FOOTPRINT_FADE_START_M),
      float(WATER_PRIMARY_FOOTPRINT_FADE_END_M),
      maxFootprintM,
    ),
  );
  const macroWeight = float(1.0).sub(
    smoothstep(
      float(WATER_MACRO_FOOTPRINT_FADE_START_M),
      float(WATER_MACRO_FOOTPRINT_FADE_END_M),
      maxFootprintM,
    ),
  );

  const chopUvA = worldXZ.div(chopPatchSizeM);
  const rotChopXZ = vec2(
    worldXZ.x.mul(CHOP_GOLDEN_COS).sub(worldXZ.y.mul(CHOP_GOLDEN_SIN)),
    worldXZ.x.mul(CHOP_GOLDEN_SIN).add(worldXZ.y.mul(CHOP_GOLDEN_COS)),
  );
  const chopUvB = rotChopXZ.mul(CHOP_GOLDEN_SCALE).div(chopPatchSizeM).add(vec2(0.37, 0.71));
  const sfChopA = chopSlopeFoamNode.sample(chopUvA);
  const sfChopB = chopSlopeFoamNode.sample(chopUvB);
  const chopSlopeBWorld = vec2(
    sfChopB.x.mul(CHOP_GOLDEN_COS).add(sfChopB.y.mul(CHOP_GOLDEN_SIN)),
    sfChopB.x.mul(-CHOP_GOLDEN_SIN).add(sfChopB.y.mul(CHOP_GOLDEN_COS)),
  );
  const chopSlope = sfChopA.xy.mul(0.72).add(chopSlopeBWorld.mul(0.58)).mul(0.85).mul(chopWeight);

  const primaryUv = worldXZ.div(primaryPatchSizeM);
  const rotMacroXZ = vec2(
    worldXZ.x.mul(MACRO_ROT_COS).sub(worldXZ.y.mul(MACRO_ROT_SIN)),
    worldXZ.x.mul(MACRO_ROT_SIN).add(worldXZ.y.mul(MACRO_ROT_COS)),
  );
  const macroUv = rotMacroXZ.mul(MACRO_DETILE_SCALE).div(primaryPatchSizeM).add(vec2(0.53, 0.29));
  const sfPrimary = primarySlopeFoamNode.sample(primaryUv);
  const sfMacro = primarySlopeFoamNode.sample(macroUv);
  const macroSlopeWorld = vec2(
    sfMacro.x.mul(MACRO_ROT_COS).add(sfMacro.y.mul(MACRO_ROT_SIN)),
    sfMacro.x.mul(-MACRO_ROT_SIN).add(sfMacro.y.mul(MACRO_ROT_COS)),
  );
  const primarySlope = sfPrimary.xy.mul(0.86).mul(primaryWeight);
  const macroSlope = macroSlopeWorld.mul(0.46).mul(macroWeight);

  const slopeXZ = primarySlope.add(macroSlope).add(chopSlope).mul(waveEnvScale);

  const primaryJ = mix(float(1.0), sfPrimary.z, primaryWeight);
  const macroJ = mix(float(1.0), sfMacro.z, macroWeight);
  const chopJ = mix(float(1.0), mix(sfChopA.z, sfChopB.z, float(0.45)), chopWeight);
  const jacobian = primaryJ.mul(0.55).add(macroJ.mul(0.15)).add(chopJ.mul(0.3));

  const windEnergy = clamp(windSpeedMps.div(8.5), float(0.28), float(1.75));
  const envEnergySq = waveEnvScale.mul(waveEnvScale).mul(windEnergy);
  const chopFilteredFrac = float(1.0).sub(chopWeight.mul(chopWeight));
  const primaryFilteredFrac = float(1.0).sub(primaryWeight.mul(primaryWeight));
  const macroFilteredFrac = float(1.0).sub(macroWeight.mul(macroWeight));
  const filteredVariance = chopFilteredFrac
    .mul(WATER_LEADR_CHOP_VARIANCE)
    .add(primaryFilteredFrac.mul(WATER_LEADR_PRIMARY_VARIANCE))
    .add(macroFilteredFrac.mul(WATER_LEADR_MACRO_VARIANCE))
    .mul(envEnergySq);

  return {
    slopeXZ,
    jacobian,
    filteredVariance,
  };
}

export function evaluateRiverVertexRippleTSL(
  worldXZ: N2,
  flowVel: N2,
  elapsed: NF,
  waterDepthM: NF,
): NF {
  return Fn((): NF => {
    const flowSpeed = length(flowVel);
    const riverMask = smoothstep(float(0.25), float(0.95), flowSpeed).mul(
      smoothstep(float(0.05), float(0.38), waterDepthM),
    );
    const flowDir = select(
      flowSpeed.greaterThan(0.015),
      flowVel.div(max(flowSpeed, float(0.015))),
      vec2(1.0, 0.0),
    );
    const flowPerp = vec2(flowDir.y.negate(), flowDir.x);
    const sAlong = dot(worldXZ, flowDir);
    const sAcross = dot(worldXZ, flowPerp);

    const k1 = float(2.8);
    const phase1 = sAlong
      .mul(k1)
      .sub(elapsed.mul(flowSpeed.mul(k1.mul(1.15)).add(3.0)))
      .add(sin(sAcross.mul(1.25)).mul(0.9));
    const vDirL = flowDir.mul(0.857).add(flowPerp.mul(0.515));
    const vDirR = flowDir.mul(0.857).sub(flowPerp.mul(0.515));
    const omegaV = flowSpeed.mul(4.8 * 0.857 * 1.15).add(4.2);
    const phaseVL = dot(worldXZ, vDirL).mul(4.8).sub(elapsed.mul(omegaV));
    const phaseVR = dot(worldXZ, vDirR).mul(4.8).sub(elapsed.mul(omegaV));

    const speedAmp = mix(float(0.014), float(0.042), clamp(flowSpeed.div(2.4), 0.0, 1.0));
    const rippleH = sin(phase1)
      .mul(0.6)
      .add(sin(phaseVL).add(sin(phaseVR)).mul(0.2))
      .mul(speedAmp);
    return rippleH.mul(riverMask);
  })();
}

export function evaluateCalmCapillarySlopeTSL(
  worldXZ: N2,
  elapsed: NF,
  windDirXZ: N2,
  windSpeedMps: NF,
  maxFootprintM: NF,
): { slopeXZ: N2; filteredVariance: NF } {
  const safeWind = select(
    dot(windDirXZ, windDirXZ).greaterThan(1e-5),
    normalize(windDirXZ),
    vec2(0.82, 0.57),
  );
  const windPerp = vec2(safeWind.y.negate(), safeWind.x);
  const dirA = normalize(safeWind.mul(0.92).add(windPerp.mul(0.39)));
  const dirB = normalize(safeWind.mul(0.66).sub(windPerp.mul(0.75)));
  const dirC = normalize(safeWind.mul(-0.34).add(windPerp.mul(0.94)));

  const fadeA = float(1.0).sub(smoothstep(float(0.14), float(0.62), maxFootprintM));
  const fadeB = float(1.0).sub(smoothstep(float(0.07), float(0.3), maxFootprintM));
  const fadeC = float(1.0).sub(smoothstep(float(0.032), float(0.14), maxFootprintM));

  const breezeEnvelope = mix(
    float(0.65),
    float(1.25),
    valueNoise2D(worldXZ.mul(0.14).sub(safeWind.mul(elapsed.mul(0.22)))),
  );
  const windAmp = clamp(windSpeedMps.div(9.0), float(0.38), float(1.35)).mul(breezeEnvelope);

  const pA = dot(worldXZ, dirA).mul(3.45).sub(elapsed.mul(3.1));
  const pB = dot(worldXZ, dirB).mul(6.5).sub(elapsed.mul(4.4));
  const pC = dot(worldXZ, dirC).mul(12.8).sub(elapsed.mul(6.2));

  const sA = dirA.mul(cos(pA).mul(0.024)).mul(fadeA);
  const sB = dirB.mul(cos(pB).mul(0.017)).mul(fadeB);
  const sC = dirC.mul(cos(pC).mul(0.011)).mul(fadeC);

  const slopeXZ = sA.add(sB).add(sC).mul(windAmp);
  const filteredVariance = float(1.0)
    .sub(fadeA.mul(fadeA))
    .mul(0.00045)
    .add(float(1.0).sub(fadeB.mul(fadeB)).mul(0.00028))
    .add(float(1.0).sub(fadeC.mul(fadeC)).mul(0.00014))
    .mul(windAmp.mul(windAmp));

  return { slopeXZ, filteredVariance };
}

export function sampleRippleWindowStateTSL(
  worldXZ: N2,
  windowOriginSize: N4,
  rippleTexNode: TexVec4,
  useLodZero: boolean,
): N4 {
  const rippleUv = worldXZ.sub(windowOriginSize.xy).div(windowOriginSize.z);
  const inRippleBox = rippleUv.x
    .greaterThan(0.02)
    .and(rippleUv.x.lessThan(0.98))
    .and(rippleUv.y.greaterThan(0.02))
    .and(rippleUv.y.lessThan(0.98));
  const rippleEdge = smoothstep(
    float(0.02),
    float(0.1),
    min(min(rippleUv.x, float(1.0).sub(rippleUv.x)), min(rippleUv.y, float(1.0).sub(rippleUv.y))),
  );
  const clampedUv = clamp(rippleUv, vec2(0.0), vec2(1.0));
  const sampled = useLodZero
    ? rippleTexNode.sample(clampedUv).level(float(0))
    : rippleTexNode.sample(clampedUv);
  return select(inRippleBox, sampled.mul(rippleEdge), vec4(0.0));
}

export function evaluateAnalyticRingRipplesTSL(
  worldXZ: N2,
  elapsed: NF,
  impulseStorage: StorageBufferNode<'vec4'>,
  impulseCount: NF,
): N3 {
  return Fn((): N3 => {
    const out = vec3(0.0, 0.0, 0.0).toVar();
    const countI = int(impulseCount);
    If(countI.greaterThan(int(0)), () => {
      Loop(
        { start: int(0), end: int(WATER_RIPPLE_MAX_IMPULSES), type: 'int', condition: '<' },
        ({ i }) => {
          If(i.greaterThanEqual(countI), () => {
            Break();
          });
          const baseIdx = uint(i).mul(uint(2));
          const posRadStr = impulseStorage.element(baseIdx);
          const delta = worldXZ.sub(posRadStr.xy);
          const dist = length(delta);
          const radius = max(posRadStr.z, float(0.18));
          const envelope = exp(dist.mul(-0.55).div(radius)).mul(
            smoothstep(float(0.0), radius.mul(0.25), dist),
          );
          const ringPhase = dist.mul(7.5).sub(elapsed.mul(9.2));
          const h = sin(ringPhase).mul(envelope).mul(posRadStr.w).mul(0.045);
          const dhDr = cos(ringPhase).mul(7.5).mul(envelope).mul(posRadStr.w).mul(0.045);
          const invDist = float(1.0).div(max(dist, float(0.05)));
          out.x.addAssign(h);
          out.y.addAssign(dhDr.mul(delta.x).mul(invDist));
          out.z.addAssign(dhDr.mul(delta.y).mul(invDist));
        },
      );
    });
    return out;
  })();
}

export interface FlowSurfaceSignal {
  flowSlope: N2;
  streamFilamentFoam: NF;
  rapidWhitewaterFoam: NF;
  filteredVariance: NF;
}

export function evaluateDualPhaseFlowNormalTSL(
  worldXZ: N2,
  flowVel: N2,
  elapsed: NF,
  maxFootprintM: NF = float(0.0),
): FlowSurfaceSignal {
  const packed = Fn((): N4 => {
    const flowSpeed = length(flowVel);
    const flowActivity = smoothstep(float(0.02), float(0.16), flowSpeed);
    const invCycle = float(1.0 / WATER_FLOW_CYCLE_SECONDS);
    const phaseNoise = valueNoise2D(worldXZ.mul(0.16)).mul(0.45);
    const phi0 = fract(elapsed.mul(invCycle).add(phaseNoise));
    const phi1 = fract(phi0.add(0.5));
    const weight0 = float(0.5).sub(cos(phi0.mul(TWO_PI)).mul(0.5));
    const weight1 = float(1.0).sub(weight0);

    const uvScale = float(WATER_FLOW_UV_SCALE);
    const advectedDisplacementUv = flowVel.mul(WATER_FLOW_CYCLE_SECONDS).mul(uvScale);
    const uvBase = worldXZ.mul(uvScale);
    const uv0 = uvBase.sub(advectedDisplacementUv.mul(phi0.sub(0.5)));
    const uv1 = uvBase.sub(advectedDisplacementUv.mul(phi1.sub(0.5))).add(vec2(17.3, 31.7));

    const eps = float(0.12);
    const h0c = fbmWaterNoise(uv0);
    const h0x = fbmWaterNoise(uv0.add(vec2(eps, 0.0)));
    const h0z = fbmWaterNoise(uv0.add(vec2(0.0, eps)));
    const s0 = vec2(h0x.sub(h0c), h0z.sub(h0c)).div(eps);

    const h1c = fbmWaterNoise(uv1);
    const h1x = fbmWaterNoise(uv1.add(vec2(eps, 0.0)));
    const h1z = fbmWaterNoise(uv1.add(vec2(0.0, eps)));
    const s1 = vec2(h1x.sub(h1c), h1z.sub(h1c)).div(eps);

    const flowNoiseFade = float(1.0).sub(smoothstep(float(0.28), float(1.85), maxFootprintM));
    const advectedNoiseSlope = s0.mul(weight0).add(s1.mul(weight1)).mul(flowNoiseFade);

    const flowDir = select(
      flowSpeed.greaterThan(0.015),
      flowVel.div(max(flowSpeed, float(0.015))),
      vec2(1.0, 0.0),
    );
    const flowPerp = vec2(flowDir.y.negate(), flowDir.x);
    const sAlong = dot(worldXZ, flowDir);
    const sAcross = dot(worldXZ, flowPerp);

    const waveFade1 = float(1.0).sub(smoothstep(float(0.15), float(0.72), maxFootprintM));
    const waveFade2 = float(1.0).sub(smoothstep(float(0.085), float(0.4), maxFootprintM));
    const waveFade3 = float(1.0).sub(smoothstep(float(0.035), float(0.16), maxFootprintM));

    const warpAlong = sAlong.mul(0.28).sub(elapsed.mul(flowSpeed).mul(0.28));
    const organicWarpA = fbmWaterNoise(vec2(sAcross.mul(0.42), warpAlong));
    const organicWarpB = fbmWaterNoise(vec2(sAcross.mul(0.46).add(13.4), warpAlong.add(7.1)));

    const acrossArg1 = sAcross.mul(1.15).add(organicWarpA.mul(TWO_PI));
    const phase1 = sAlong
      .mul(3.1)
      .sub(elapsed.mul(flowSpeed.mul(3.1 * 1.15).add(3.0)))
      .add(sin(acrossArg1).mul(1.35))
      .add(organicWarpB.mul(3.2));
    const cosP1 = cos(phase1);
    const packet1 = mix(
      float(0.45),
      float(1.0),
      smoothstep(float(0.28), float(0.74), organicWarpA),
    );
    const slope1 = flowDir
      .mul(cosP1.mul(3.1 * 0.028))
      .add(flowPerp.mul(cosP1.mul(cos(acrossArg1)).mul(1.15 * 1.35 * 0.016)))
      .mul(packet1)
      .mul(waveFade1);

    const chevronSpeedMask = smoothstep(float(0.65), float(1.45), flowSpeed);
    const vDirL = flowDir.mul(0.899).add(flowPerp.mul(0.438));
    const vDirR = flowDir.mul(0.829).sub(flowPerp.mul(0.559));
    const warpL = organicWarpA.mul(4.8).add(phaseNoise.mul(TWO_PI));
    const warpR = organicWarpB.mul(5.2).add(phaseNoise.mul(4.1));
    const packetL = smoothstep(
      float(0.32),
      float(0.76),
      valueNoise2D(vec2(sAcross.mul(0.34).add(4.2), warpAlong.mul(0.85))),
    );
    const packetR = smoothstep(
      float(0.32),
      float(0.76),
      valueNoise2D(vec2(sAcross.mul(0.38).add(19.7), warpAlong.mul(0.92).add(5.3))),
    );
    const omegaVL = flowSpeed.mul(4.6 * 0.899 * 1.15).add(3.9);
    const omegaVR = flowSpeed.mul(6.3 * 0.829 * 1.15).add(5.1);
    const phaseVL = dot(worldXZ, vDirL).mul(4.6).sub(elapsed.mul(omegaVL)).add(warpL);
    const phaseVR = dot(worldXZ, vDirR).mul(6.3).sub(elapsed.mul(omegaVR)).add(warpR);
    const slopeV = vDirL
      .mul(
        cos(phaseVL)
          .mul(packetL)
          .mul(4.6 * 0.011),
      )
      .add(
        vDirR.mul(
          cos(phaseVR)
            .mul(packetR)
            .mul(6.3 * 0.0095),
        ),
      )
      .mul(chevronSpeedMask)
      .mul(waveFade2);

    const phase3 = sAlong
      .mul(10.8)
      .sub(elapsed.mul(flowSpeed.mul(10.8 * 1.15).add(6.6)))
      .add(organicWarpB.mul(4.2));
    const slope3 = flowDir.mul(cos(phase3).mul(10.8 * 0.0075)).mul(waveFade3);

    const speedGain = mix(float(0.48), float(1.18), clamp(flowSpeed.div(2.2), 0.0, 1.0));
    const combinedSlope = advectedNoiseSlope
      .mul(0.24)
      .add(slope1.add(slopeV).add(slope3).mul(speedGain))
      .mul(flowActivity);

    const advDist0 = flowSpeed.mul(WATER_FLOW_CYCLE_SECONDS).mul(phi0.sub(0.5));
    const advDist1 = flowSpeed.mul(WATER_FLOW_CYCLE_SECONDS).mul(phi1.sub(0.5));
    const lateralSway = sin(sAlong.mul(0.24)).mul(0.35).add(organicWarpA.sub(0.5).mul(1.1));
    const streakUv0 = vec2(sAcross.mul(1.85).add(lateralSway), sAlong.sub(advDist0).mul(0.28));
    const streakUv1 = vec2(sAcross.mul(1.85).add(lateralSway), sAlong.sub(advDist1).mul(0.28)).add(
      vec2(19.4, 7.8),
    );
    const advectedStreak = fbmWaterNoise(streakUv0)
      .mul(weight0)
      .add(fbmWaterNoise(streakUv1).mul(weight1));
    const advectedBubbles = valueNoise2D(uv0.mul(2.55))
      .mul(weight0)
      .add(valueNoise2D(uv1.mul(2.55)).mul(weight1));
    const streakRidge = pow(
      clamp(advectedStreak.sub(0.38).div(0.42), float(0.0), float(1.0)),
      float(1.85),
    );
    const bubbleSpecks = smoothstep(float(0.56), float(0.86), advectedBubbles);
    const brokenFilament = streakRidge.mul(0.68).add(bubbleSpecks.mul(0.32));

    const foamFootprintFade = float(1.0).sub(smoothstep(float(0.45), float(3.2), maxFootprintM));
    const plumeMask = smoothstep(float(0.28), float(1.15), flowSpeed);
    const plumeTongue = smoothstep(float(0.36), float(0.78), brokenFilament)
      .mul(plumeMask)
      .mul(0.34);
    const filamentMask = smoothstep(float(0.75), float(1.65), flowSpeed);
    const bubbleTrail = smoothstep(float(0.28), float(0.72), brokenFilament)
      .mul(filamentMask)
      .mul(0.48);
    const streamFilamentFoam = max(plumeTongue, bubbleTrail)
      .mul(flowActivity)
      .mul(foamFootprintFade);

    const rapidMask = smoothstep(
      float(WATER_RAPID_STREAK_SPEED_MPS),
      float(WATER_RAPID_STREAK_SPEED_MPS + 1.4),
      flowSpeed,
    );
    const rapidWhitewaterFoam = smoothstep(float(0.24), float(0.7), brokenFilament)
      .mul(rapidMask)
      .mul(0.66)
      .mul(flowActivity)
      .mul(foamFootprintFade);

    return vec4(combinedSlope.x, combinedSlope.y, streamFilamentFoam, rapidWhitewaterFoam);
  })();

  const flowSpeed = length(flowVel);
  const flowActivity = smoothstep(float(0.02), float(0.16), flowSpeed);
  const waveFadeFar = float(1.0).sub(smoothstep(float(0.14), float(0.9), maxFootprintM));
  const filteredVariance = float(1.0)
    .sub(waveFadeFar.mul(waveFadeFar))
    .mul(0.012)
    .mul(flowActivity)
    .mul(clamp(flowSpeed.div(2.0), float(0.25), float(1.4)));

  return {
    flowSlope: packed.xy,
    streamFilamentFoam: packed.z,
    rapidWhitewaterFoam: packed.w,
    filteredVariance,
  };
}

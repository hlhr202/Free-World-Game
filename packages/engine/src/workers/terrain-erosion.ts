import type { TerrainOperator } from '@free-world/shared';

type ErosionConfig = Extract<TerrainOperator, { kind: 'DeterministicErosion' }>['config'];
type RidgeBandConfig = Extract<
  TerrainOperator,
  { kind: 'MaskedRidges' }
>['config']['bands'][number];

export interface GradientNoise2D {
  noise2D(x: number, y: number): number;
  noise2DGrad(x: number, y: number): [number, number, number];
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const MAX_REPOSE_DROP = 2.95;
const FOOTHILL_CONCAVE_EXPONENT = 1.32;
const MASSIF_CONCAVE_EXPONENT = 1.68;
const SUMMIT_CONCAVE_EXPONENT = 2.35;
const SKYLINE_COL_BASE_RATIO = 0.39;
const MIN_PYRAMIDAL_FACET_WAVELENGTH_M = 126.0;
const TALUS_CREST_PROTECTION = 0.2;
const TALUS_FLANK_RELAXATION = 0.78;
const MAX_THERMAL_STEP_M = 0.45;
const QUINN_MFD_DIAG_WEIGHT = Math.pow(Math.SQRT1_2, 1.25);
const MAX_FLUVIAL_INCISION_STEP_M = -0.28;

const reposeFlux = (c: number, hn: number, scale: number): number => {
  const diff = (hn - c) * scale;
  return diff > MAX_REPOSE_DROP
    ? (diff - MAX_REPOSE_DROP) * 0.12
    : diff < -MAX_REPOSE_DROP
      ? (diff + MAX_REPOSE_DROP) * 0.12
      : 0;
};

function smoothRidgeGrad(
  v: number,
  gx: number,
  gz: number,
  eps: number,
  sharpness: number,
): [number, number, number] {
  const hyperbolicRadius = Math.sqrt(v * v + eps);
  const smoothCrestHeight = Math.max(0, 1 - hyperbolicRadius + Math.sqrt(eps));
  const sharpenedCrest = Math.pow(smoothCrestHeight, sharpness);
  const crestDerivative = -v / hyperbolicRadius;
  return [sharpenedCrest, crestDerivative * gx, crestDerivative * gz];
}

export function evaluateAlpineMassifHeight(
  px: number,
  pz: number,
  mask: number,
  amplitudeM: number,
  bands: readonly { b: RidgeBandConfig; n: GradientNoise2D }[],
  ridgeSum: number,
): number {
  if (mask <= 0) return 0;

  const b0 = bands[0];
  const b1 = bands[1] ?? bands[0];
  const b2 = bands[2] ?? b1;
  if (!b0 || !b1 || !b2) return 0;

  const foothillProfile = Math.pow(mask, FOOTHILL_CONCAVE_EXPONENT);
  const massifProfile = Math.pow(mask, MASSIF_CONCAVE_EXPONENT);
  const summitProfile = Math.pow(mask, SUMMIT_CONCAVE_EXPONENT);

  const w0 = b0.b.wavelengthM;
  const [v0, gx0, gz0] = b0.n.noise2DGrad(px / w0, pz / w0);
  const [p0, dx0, dz0] = smoothRidgeGrad(v0, gx0, gz0, 0.022, b0.b.sharpness * 0.92);

  const rx = (px * 0.78 - pz * 0.625) / (w0 * 0.66) + 13.7;
  const rz = (px * 0.625 + pz * 0.78) / (w0 * 0.66) - 9.4;
  const [v0b, gx0b, gz0b] = b0.n.noise2DGrad(rx, rz);
  const [p0b, dx0b, dz0b] = smoothRidgeGrad(v0b, gx0b, gz0b, 0.024, b0.b.sharpness * 0.96);

  const skylineSpine = SKYLINE_COL_BASE_RATIO + SKYLINE_COL_BASE_RATIO * p0 + 0.25 * p0b;
  let sgx = dx0 * 0.65 + dx0b * 0.32;
  let sgz = dz0 * 0.65 + dz0b * 0.32;

  const flankFactor = 1 - summitProfile * 0.58;
  const cirqueZone = (1 - Math.pow(mask, 2.6)) * 1.18;
  const w1 = b1.b.wavelengthM * 0.96;
  const px1 = px + sgx * 21.0;
  const pz1 = pz + sgz * 21.0;
  const [v1, gx1, gz1] = b1.n.noise2DGrad(
    (px1 * 0.84 + pz1 * 0.54) / w1 - 5.1,
    (pz1 * 0.84 - px1 * 0.54) / w1 + 8.3,
  );
  const [rawSpur, dx1, dz1] = smoothRidgeGrad(v1, gx1, gz1, 0.015, b1.b.sharpness);
  const damp1 = 1 / (1 + 0.34 * (sgx * sgx + sgz * sgz));
  const lateralButtressSpur = rawSpur * damp1 * flankFactor;
  const cirqueHollowDepth = Math.pow(Math.max(0, 1 - rawSpur), 1.6) * 0.165 * cirqueZone;

  sgx += dx1 * 0.4;
  sgz += dz1 * 0.4;

  const w2 = Math.max(MIN_PYRAMIDAL_FACET_WAVELENGTH_M, b2.b.wavelengthM);
  const px2 = px1 + sgx * 8.5;
  const pz2 = pz1 + sgz * 8.5;
  const [v2] = b2.n.noise2DGrad(px2 / w2, pz2 / w2);
  const [rawCrag] = smoothRidgeGrad(v2, 0, 0, 0.016, b2.b.sharpness * 0.95);
  const pyramidalCrag =
    (rawCrag / (1 + 0.48 * (sgx * sgx + sgz * sgz))) * (1 - summitProfile * 0.38);

  const normStruct =
    (skylineSpine * b0.b.amplitudeWeight +
      lateralButtressSpur * b1.b.amplitudeWeight * 1.08 +
      pyramidalCrag * b2.b.amplitudeWeight * 0.88) /
    ridgeSum;

  const total =
    foothillProfile * (0.13 + 0.11 * rawSpur * damp1) +
    massifProfile * Math.max(0, normStruct - cirqueHollowDepth) +
    summitProfile * (0.13 * p0 + 0.05 * p0b);

  return amplitudeM * Math.max(0, total);
}

export function runStructurePreservingErosion(
  curH: Float32Array,
  sx: number,
  sz: number,
  cfg: ErosionConfig,
): Float32Array {
  const count = sx * sz;
  const nextH = new Float32Array(count);
  const flow = new Float32Array(count);
  const routed = new Float32Array(count);
  const invSqrt2 = Math.SQRT1_2;

  for (let iter = 0; iter < cfg.iterations; iter++) {
    for (let z = 0; z < sz; z++) {
      const zP = Math.max(0, z - 1) * sx;
      const zC = z * sx;
      const zN = Math.min(sz - 1, z + 1) * sx;
      for (let x = 0; x < sx; x++) {
        const xL = Math.max(0, x - 1);
        const xR = Math.min(sx - 1, x + 1);
        const idx = zC + x;
        const c = curH[idx] ?? 0;
        const hL = curH[zC + xL] ?? 0;
        const hR = curH[zC + xR] ?? 0;
        const hU = curH[zP + x] ?? 0;
        const hD = curH[zN + x] ?? 0;
        const hUL = curH[zP + xL] ?? 0;
        const hUR = curH[zP + xR] ?? 0;
        const hDL = curH[zN + xL] ?? 0;
        const hDR = curH[zN + xR] ?? 0;
        const ortho = (hL + hR + hU + hD) * 0.25;
        const diag = (hUL + hUR + hDL + hDR) * 0.25;
        const avg8 = ortho * 0.68 + diag * 0.32;
        const lap = avg8 - c;

        const massConservingTalusFlux =
          reposeFlux(c, hL, 1) +
          reposeFlux(c, hR, 1) +
          reposeFlux(c, hU, 1) +
          reposeFlux(c, hD, 1) +
          reposeFlux(c, hUL, invSqrt2) +
          reposeFlux(c, hUR, invSqrt2) +
          reposeFlux(c, hDL, invSqrt2) +
          reposeFlux(c, hDR, invSqrt2);

        const crestProtect = lap < 0 ? TALUS_CREST_PROTECTION : TALUS_FLANK_RELAXATION;
        const delta =
          clamp(lap * cfg.thermalRate * crestProtect, -MAX_THERMAL_STEP_M, MAX_THERMAL_STEP_M) +
          massConservingTalusFlux;
        nextH[idx] = c + delta;
      }
    }
    curH.set(nextH);
    routed.fill(0);

    for (let z = 0; z < sz; z++) {
      const zP = Math.max(0, z - 1) * sx;
      const zC = z * sx;
      const zN = Math.min(sz - 1, z + 1) * sx;
      for (let x = 0; x < sx; x++) {
        const xL = Math.max(0, x - 1);
        const xR = Math.min(sx - 1, x + 1);
        const idx = zC + x;
        const c = curH[idx] ?? 0;
        const n0 = zC + xL;
        const n1 = zC + xR;
        const n2 = zP + x;
        const n3 = zN + x;
        const n4 = zP + xL;
        const n5 = zP + xR;
        const n6 = zN + xL;
        const n7 = zN + xR;
        const h0 = curH[n0] ?? 0;
        const h1 = curH[n1] ?? 0;
        const h2 = curH[n2] ?? 0;
        const h3 = curH[n3] ?? 0;
        const h4 = curH[n4] ?? 0;
        const h5 = curH[n5] ?? 0;
        const h6 = curH[n6] ?? 0;
        const h7 = curH[n7] ?? 0;
        const d0 = c - h0;
        const d1 = c - h1;
        const d2 = c - h2;
        const d3 = c - h3;
        const d4 = c - h4;
        const d5 = c - h5;
        const d6 = c - h6;
        const d7 = c - h7;
        const w0 = d0 > 0 ? d0 * Math.sqrt(Math.sqrt(d0)) : 0;
        const w1 = d1 > 0 ? d1 * Math.sqrt(Math.sqrt(d1)) : 0;
        const w2 = d2 > 0 ? d2 * Math.sqrt(Math.sqrt(d2)) : 0;
        const w3 = d3 > 0 ? d3 * Math.sqrt(Math.sqrt(d3)) : 0;
        const w4 = d4 > 0 ? d4 * Math.sqrt(Math.sqrt(d4)) * QUINN_MFD_DIAG_WEIGHT : 0;
        const w5 = d5 > 0 ? d5 * Math.sqrt(Math.sqrt(d5)) * QUINN_MFD_DIAG_WEIGHT : 0;
        const w6 = d6 > 0 ? d6 * Math.sqrt(Math.sqrt(d6)) * QUINN_MFD_DIAG_WEIGHT : 0;
        const w7 = d7 > 0 ? d7 * Math.sqrt(Math.sqrt(d7)) * QUINN_MFD_DIAG_WEIGHT : 0;
        const wSum = w0 + w1 + w2 + w3 + w4 + w5 + w6 + w7;
        if (wSum > 1e-6) {
          const sq = Math.sqrt(wSum);
          const maxSlope = Math.sqrt(wSum * sq);
          const carry = ((1 + (flow[idx] ?? 0) * 0.62) * (maxSlope / (1.2 + maxSlope))) / wSum;
          if (w0 > 0) routed[n0] = (routed[n0] ?? 0) + carry * w0;
          if (w1 > 0) routed[n1] = (routed[n1] ?? 0) + carry * w1;
          if (w2 > 0) routed[n2] = (routed[n2] ?? 0) + carry * w2;
          if (w3 > 0) routed[n3] = (routed[n3] ?? 0) + carry * w3;
          if (w4 > 0) routed[n4] = (routed[n4] ?? 0) + carry * w4;
          if (w5 > 0) routed[n5] = (routed[n5] ?? 0) + carry * w5;
          if (w6 > 0) routed[n6] = (routed[n6] ?? 0) + carry * w6;
          if (w7 > 0) routed[n7] = (routed[n7] ?? 0) + carry * w7;
        }
      }
    }

    for (let i = 0; i < count; i++) {
      const nextFlow = (flow[i] ?? 0) * 0.5 + (routed[i] ?? 0);
      flow[i] = nextFlow;
      if (nextFlow > 0) {
        const incision = clamp(
          Math.log(1 + nextFlow) * cfg.incisionRate * -0.105,
          MAX_FLUVIAL_INCISION_STEP_M,
          0,
        );
        curH[i] = (curH[i] ?? 0) + incision;
      }
    }
  }
  return flow;
}

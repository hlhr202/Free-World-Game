import type { TerrainOperator } from '../schemas/terrain';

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
const reposeFlux = (c: number, hn: number, scale: number): number => {
  const diff = (hn - c) * scale;
  return diff > MAX_REPOSE_DROP
    ? (diff - MAX_REPOSE_DROP) * 0.12
    : diff < -MAX_REPOSE_DROP
      ? (diff + MAX_REPOSE_DROP) * 0.12
      : 0;
};

/**
 * Smooth hyperbolic arête ridge R(v) = 1 - sqrt(v^2 + eps) + sqrt(eps) in [0, 1].
 * Unlike 1 - |v|, its spatial derivative -v / sqrt(v^2 + eps) * grad(v) is C^infinity
 * continuous and strictly 0 at the crest (v = 0), preventing razor-spike shear tears.
 */
function smoothRidgeGrad(
  v: number,
  gx: number,
  gz: number,
  eps: number,
  sharpness: number,
): [number, number, number] {
  const hyp = Math.sqrt(v * v + eps);
  const raw = Math.max(0, 1 - hyp + Math.sqrt(eps));
  const val = Math.pow(raw, sharpness);
  const dRdv = -v / hyp;
  return [val, dRdv * gx, dRdv * gz];
}

/**
 * Evaluates a physically proportioned alpine massif:
 * - Concave foothill/talus cross-section (mask^1.52) rising at 12° -> 28° -> 45°
 * - Continuous undulating skyline divide with asymmetric summits, shoulders, and cols
 * - Smoothly derivative-warped lateral buttress spurs & concave glacial cirque bowls
 */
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

  // Concave alpine cross-section: wide gentle foothill aprons steepening toward the divide crest
  const foothillProfile = Math.pow(mask, 1.32);
  const massifProfile = Math.pow(mask, 1.68);
  const summitProfile = Math.pow(mask, 2.35);

  // 1. Continuous skyline summit-and-col envelope along the mountain divide (broad, horn-free summits)
  const w0 = b0.b.wavelengthM;
  const [v0, gx0, gz0] = b0.n.noise2DGrad(px / w0, pz / w0);
  const [p0, dx0, dz0] = smoothRidgeGrad(v0, gx0, gz0, 0.022, b0.b.sharpness * 0.92);

  const rx = (px * 0.78 - pz * 0.625) / (w0 * 0.66) + 13.7;
  const rz = (px * 0.625 + pz * 0.78) / (w0 * 0.66) - 9.4;
  const [v0b, gx0b, gz0b] = b0.n.noise2DGrad(rx, rz);
  const [p0b, dx0b, dz0b] = smoothRidgeGrad(v0b, gx0b, gz0b, 0.024, b0.b.sharpness * 0.96);

  // Saddles/cols sit naturally at ~40-48% of summit height while asymmetric peaks rise cleanly
  const skylineSpine = 0.39 + 0.39 * p0 + 0.25 * p0b;
  let sgx = dx0 * 0.65 + dx0b * 0.32;
  let sgz = dz0 * 0.65 + dz0b * 0.32;

  // 2. Lateral buttress spurs & glacial cirque hollows radiating down the flanks (tapered at apex so N-S spurs never form summit horns)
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
  const spur = rawSpur * damp1 * flankFactor;
  // Deep concave cirque bowls & couloirs carved into the headwalls and flanks below the summit apex
  const cirqueHollow = Math.pow(Math.max(0, 1 - rawSpur), 1.6) * 0.165 * cirqueZone;

  sgx += dx1 * 0.4;
  sgz += dz1 * 0.4;

  // 3. Band-limited pyramidal rocky facets (wavelength >= 125m so CDLOD LOD 3/4 never aliases into spikes)
  const w2 = Math.max(126.0, b2.b.wavelengthM);
  const px2 = px1 + sgx * 8.5;
  const pz2 = pz1 + sgz * 8.5;
  const [v2] = b2.n.noise2DGrad(px2 / w2, pz2 / w2);
  const [rawCrag] = smoothRidgeGrad(v2, 0, 0, 0.016, b2.b.sharpness * 0.95);
  const crag = (rawCrag / (1 + 0.48 * (sgx * sgx + sgz * sgz))) * (1 - summitProfile * 0.38);

  const normStruct =
    (skylineSpine * b0.b.amplitudeWeight +
      spur * b1.b.amplitudeWeight * 1.08 +
      crag * b2.b.amplitudeWeight * 0.88) /
    ridgeSum;

  const total =
    foothillProfile * (0.13 + 0.11 * rawSpur * damp1) +
    massifProfile * Math.max(0, normStruct - cirqueHollow) +
    summitProfile * (0.13 * p0 + 0.05 * p0b);

  return amplitudeM * Math.max(0, total);
}

/**
 * Anisotropic arête-preserving talus relaxation + 8-neighbor slope-proportional (MFD) fluvial erosion.
 * Enforces physical talus angle of repose (~50°) so needle spikes cannot form, while keeping
 * pyramidal arête ridgelines crisp and carving branching dendritic couloirs down flanks.
 */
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
  const INV_SQRT2 = Math.SQRT1_2;

  for (let iter = 0; iter < cfg.iterations; iter++) {
    for (let z = 0; z < sz; z++) {
      const zP = Math.max(0, z - 1) * sx;
      const zC = z * sx;
      const zN = Math.min(sz - 1, z + 1) * sx;
      for (let x = 0; x < sx; x++) {
        const xL = Math.max(0, x - 1);
        const xR = Math.min(sx - 1, x + 1);
        const idx = zC + x;
        const c = curH[idx]!;
        const hL = curH[zC + xL]!,
          hR = curH[zC + xR]!,
          hU = curH[zP + x]!,
          hD = curH[zN + x]!;
        const hUL = curH[zP + xL]!,
          hUR = curH[zP + xR]!,
          hDL = curH[zN + xL]!,
          hDR = curH[zN + xR]!;
        const ortho = (hL + hR + hU + hD) * 0.25;
        const diag = (hUL + hUR + hDL + hDR) * 0.25;
        const avg8 = ortho * 0.68 + diag * 0.32;
        const lap = avg8 - c;

        // Antisymmetric mass-conserving talus flux: rock slumping off steep crests deposits onto lower toes
        const talusFlux =
          reposeFlux(c, hL, 1) +
          reposeFlux(c, hR, 1) +
          reposeFlux(c, hU, 1) +
          reposeFlux(c, hD, 1) +
          reposeFlux(c, hUL, INV_SQRT2) +
          reposeFlux(c, hUR, INV_SQRT2) +
          reposeFlux(c, hDL, INV_SQRT2) +
          reposeFlux(c, hDR, INV_SQRT2);

        const crestProtect = lap < 0 ? 0.2 : 0.78;
        const delta = clamp(lap * cfg.thermalRate * crestProtect, -0.45, 0.45) + talusFlux;
        nextH[idx] = c + delta;
      }
    }
    curH.set(nextH);
    routed.fill(0);

    // 8-neighbor slope-proportional multi-flow routing (Quinn MFD) for natural branching gullies
    for (let z = 0; z < sz; z++) {
      const zP = Math.max(0, z - 1) * sx;
      const zC = z * sx;
      const zN = Math.min(sz - 1, z + 1) * sx;
      for (let x = 0; x < sx; x++) {
        const xL = Math.max(0, x - 1);
        const xR = Math.min(sx - 1, x + 1);
        const idx = zC + x;
        const c = curH[idx]!;
        const n0 = zC + xL,
          n1 = zC + xR,
          n2 = zP + x,
          n3 = zN + x;
        const n4 = zP + xL,
          n5 = zP + xR,
          n6 = zN + xL,
          n7 = zN + xR;
        const w0 = c > curH[n0]! ? Math.pow(c - curH[n0]!, 1.3) : 0;
        const w1 = c > curH[n1]! ? Math.pow(c - curH[n1]!, 1.3) : 0;
        const w2 = c > curH[n2]! ? Math.pow(c - curH[n2]!, 1.3) : 0;
        const w3 = c > curH[n3]! ? Math.pow(c - curH[n3]!, 1.3) : 0;
        const w4 = c > curH[n4]! ? Math.pow((c - curH[n4]!) * INV_SQRT2, 1.3) : 0;
        const w5 = c > curH[n5]! ? Math.pow((c - curH[n5]!) * INV_SQRT2, 1.3) : 0;
        const w6 = c > curH[n6]! ? Math.pow((c - curH[n6]!) * INV_SQRT2, 1.3) : 0;
        const w7 = c > curH[n7]! ? Math.pow((c - curH[n7]!) * INV_SQRT2, 1.3) : 0;
        const wSum = w0 + w1 + w2 + w3 + w4 + w5 + w6 + w7;
        if (wSum > 1e-6) {
          const maxSlope = Math.pow(wSum, 1 / 1.3);
          const carry = ((1 + flow[idx]! * 0.62) * (maxSlope / (1.2 + maxSlope))) / wSum;
          if (w0 > 0) routed[n0] = routed[n0]! + carry * w0;
          if (w1 > 0) routed[n1] = routed[n1]! + carry * w1;
          if (w2 > 0) routed[n2] = routed[n2]! + carry * w2;
          if (w3 > 0) routed[n3] = routed[n3]! + carry * w3;
          if (w4 > 0) routed[n4] = routed[n4]! + carry * w4;
          if (w5 > 0) routed[n5] = routed[n5]! + carry * w5;
          if (w6 > 0) routed[n6] = routed[n6]! + carry * w6;
          if (w7 > 0) routed[n7] = routed[n7]! + carry * w7;
        }
      }
    }

    for (let i = 0; i < count; i++) {
      flow[i] = flow[i]! * 0.5 + routed[i]!;
      const incision = clamp(Math.log1p(flow[i]!) * cfg.incisionRate * -0.105, -0.28, 0);
      curH[i] = curH[i]! + incision;
    }
  }
  return flow;
}

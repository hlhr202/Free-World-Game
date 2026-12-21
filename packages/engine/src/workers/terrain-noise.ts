import type { TerrainConstraint, TerrainOperator, TerrainRecipe } from '@free-world/shared';
import type { VegetationProfile } from '@free-world/shared';
import { evaluateAlpineMassifHeight, runStructurePreservingErosion } from './terrain-erosion';

const FNV_INITIAL_LANES: readonly [bigint, bigint, bigint, bigint] = [
  0xcbf29ce484222325n,
  0x84222325cbf29ce4n,
  0x9e3779b97f4a7c15n,
  0xd6e8feb86659fd93n,
];
const FNV_PRIME = 0x00000100000001b3n;
const U64 = 0xffffffffffffffffn;
const ID_RE = /^[a-z0-9_-]+$/;
const NATURAL_EMBANKMENT_SLOPE_RATIO = 1.9;
const textEnc = new TextEncoder();

export class CanonicalEncoder {
  private buf = new Uint8Array(256);
  private view = new DataView(this.buf.buffer);
  private len = 0;
  constructor(domain: string) {
    this.writeStr(domain);
  }
  private put(n: number, fn: (off: number) => void): void {
    if (this.len + n > this.buf.length) {
      let cap = this.buf.length * 2;
      while (cap < this.len + n) cap *= 2;
      const next = new Uint8Array(cap);
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
      this.view = new DataView(this.buf.buffer);
    }
    fn(this.len);
    this.len += n;
  }
  writeU16 = (v: number): void => this.put(2, (o) => this.view.setUint16(o, v & 0xffff, true));
  writeU32 = (v: number): void => this.put(4, (o) => this.view.setUint32(o, v >>> 0, true));
  writeU64 = (v: number | bigint): void =>
    this.put(8, (o) => this.view.setBigUint64(o, BigInt(v) & U64, true));
  writeF32 = (v: number): void => {
    if (!Number.isFinite(v)) throw new Error('Canonical float must be finite');
    this.put(4, (o) => this.view.setFloat32(o, v === 0 ? 0 : v, true));
  };
  writeStr = (v: string): void => {
    const b = textEnc.encode(v);
    this.writeU64(b.length);
    this.put(b.length, (o) => this.buf.set(b, o));
  };
  finish = (): Uint8Array => this.buf.slice(0, this.len);
  finishHash = (): Uint8Array => stableHashBytes(this.buf.subarray(0, this.len));
}

export function stableHashBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  for (const [lane, initialLaneState] of FNV_INITIAL_LANES.entries()) {
    let state = initialLaneState;
    for (const byte of bytes) {
      state = ((state ^ BigInt(byte)) * FNV_PRIME) & U64;
    }
    view.setBigUint64(lane * 8, state, true);
  }
  return out;
}

export const hashToHex = (h: Uint8Array): string =>
  Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
export const hashFloat32ArrayFnv1a = (d: Float32Array): string =>
  hashToHex(stableHashBytes(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)));

export function deriveNodeSeed(
  root: number | bigint,
  id: string,
  algo: string,
  ver: number,
  p: string,
): number {
  if (!ID_RE.test(id) || !ID_RE.test(algo) || !ID_RE.test(p))
    throw new Error(`Invalid seed id: ${id}/${algo}/${p}`);
  const enc = new CanonicalEncoder('terrain.node-seed.v1');
  enc.writeU64(root);
  enc.writeStr(id);
  enc.writeStr(algo);
  enc.writeU16(ver);
  enc.writeStr(p);
  return new DataView(enc.finishHash().buffer).getUint32(0, true);
}

const SQRT3 = Math.sqrt(3);
const [SKEW_2D, UNSKEW_2D] = [0.5 * (SQRT3 - 1), (3 - SQRT3) / 6];
const GRAD_2D = new Float64Array(32);
for (let i = 0; i < 16; i++) {
  GRAD_2D[i * 2] = Math.cos((i * Math.PI) / 8);
  GRAD_2D[i * 2 + 1] = Math.sin((i * Math.PI) / 8);
}

export class OpenSimplex2 {
  private readonly perm = new Uint8Array(256);
  constructor(seed: number | bigint) {
    let s = BigInt(seed) & U64;
    const src = Uint8Array.from({ length: 256 }, (_, i) => i);
    for (let i = 0; i < 3; i++) s = (s * 6364136223846793005n + 1442695040888963407n) & U64;
    for (let i = 255; i >= 0; i--) {
      s = (s * 6364136223846793005n + 1442695040888963407n) & U64;
      const r = Number(((s + 31n) & U64) % BigInt(i + 1));
      const picked = src[r] ?? 0;
      src[r] = src[i] ?? 0;
      this.perm[i] = picked;
    }
  }
  private c(ix: number, iy: number, dx: number, dy: number): number {
    const t = 0.5 - dx * dx - dy * dy;
    if (t <= 0) return 0;
    const permX = this.perm[ix & 255] ?? 0;
    const g = ((this.perm[(permX + iy) & 255] ?? 0) & 15) * 2;
    const gx = GRAD_2D[g] ?? 0;
    const gy = GRAD_2D[g + 1] ?? 0;
    return t * t * t * t * (gx * dx + gy * dy);
  }
  private cg(ix: number, iy: number, dx: number, dy: number): [number, number, number] {
    const t = 0.5 - dx * dx - dy * dy;
    if (t <= 0) return [0, 0, 0];
    const permX = this.perm[ix & 255] ?? 0;
    const g = ((this.perm[(permX + iy) & 255] ?? 0) & 15) * 2;
    const gx = GRAD_2D[g] ?? 0;
    const gy = GRAD_2D[g + 1] ?? 0;
    const [t2, gd] = [t * t, gx * dx + gy * dy];
    const [t3, t4] = [t2 * t, t2 * t2];
    return [t4 * gd, t4 * gx - 8 * t3 * dx * gd, t4 * gy - 8 * t3 * dy * gd];
  }
  noise2DGrad(x: number, y: number): [number, number, number] {
    const s = (x + y) * SKEW_2D;
    const [xs, ys] = [x + s, y + s];
    const [i, j] = [Math.floor(xs), Math.floor(ys)];
    const t = (i + j) * UNSKEW_2D;
    const [x0, y0] = [x - (i - t), y - (j - t)];
    const i1 = xs - i > ys - j ? 1 : 0;
    const j1 = i1 ^ 1;
    const [v0, ax0, ay0] = this.cg(i, j, x0, y0);
    const [v1, ax1, ay1] = this.cg(i + i1, j + j1, x0 - i1 + UNSKEW_2D, y0 - j1 + UNSKEW_2D);
    const [v2, ax2, ay2] = this.cg(i + 1, j + 1, x0 - 1 + 2 * UNSKEW_2D, y0 - 1 + 2 * UNSKEW_2D);
    return [
      clamp((v0 + v1 + v2) * 99.2, -1, 1),
      (ax0 + ax1 + ax2) * 99.2,
      (ay0 + ay1 + ay2) * 99.2,
    ];
  }
  noise2D(x: number, y: number): number {
    const s = (x + y) * SKEW_2D;
    const [xs, ys] = [x + s, y + s];
    const [i, j] = [Math.floor(xs), Math.floor(ys)];
    const t = (i + j) * UNSKEW_2D;
    const [x0, y0] = [x - (i - t), y - (j - t)];
    const i1 = xs - i > ys - j ? 1 : 0;
    const j1 = i1 ^ 1;
    const v =
      this.c(i, j, x0, y0) +
      this.c(i + i1, j + j1, x0 - i1 + UNSKEW_2D, y0 - j1 + UNSKEW_2D) +
      this.c(i + 1, j + 1, x0 - 1 + 2 * UNSKEW_2D, y0 - 1 + 2 * UNSKEW_2D);
    return clamp(v * 99.2, -1, 1);
  }
}

type Op<K extends TerrainOperator['kind']> = Extract<TerrainOperator, { kind: K }>;
export interface TerrainDomainBounds {
  originX: number;
  originZ: number;
  extentX: number;
  extentZ: number;
  samplesX: number;
  samplesZ: number;
}
export type TerrainDomainMeta = TerrainDomainBounds & { minHeight: number; maxHeight: number };
export type PlayableCoreField = TerrainDomainBounds & { heights: Float32Array };
export type SurfaceSignalsSample = Record<
  'slope' | 'curvature' | 'flow' | 'moisture' | 'elevation' | 'exposure',
  number
>;
export interface TerrainSnapshotResult {
  recipeHashHex: string;
  domain: TerrainDomainMeta;
  playableCore: PlayableCoreField;
  heights513: Float32Array;
  heightMips: Float32Array[];
  normals513: Float32Array;
  semanticWeights513: Float32Array;
  semantic513: Uint8Array;
  signals513: Float32Array;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const smoothstep = (e0: number, e1: number, v: number): number => {
  const t = e0 === e1 ? (v < e0 ? 0 : 1) : clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
export const smootherstep = (e0: number, e1: number, v: number): number => {
  const t = e0 === e1 ? (v < e0 ? 0 : 1) : clamp01((v - e0) / (e1 - e0));
  return t * t * t * (t * (t * 6 - 15) + 10);
};

function polyDist(px: number, pz: number, pts: readonly [number, number][]): number {
  const firstPt = pts[0];
  if (!firstPt) return Infinity;
  if (pts.length === 1) return Math.hypot(px - firstPt[0], pz - firstPt[1]);
  let minD = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const ptA = pts[i];
    const ptB = pts[i + 1];
    if (!ptA || !ptB) continue;
    const [ax, az] = ptA;
    const [bx, bz] = ptB;
    const [sx, sz] = [bx - ax, bz - az];
    const l2 = sx * sx + sz * sz;
    const t = l2 <= 1e-12 ? 0 : clamp01(((px - ax) * sx + (pz - az) * sz) / l2);
    minD = Math.min(minD, Math.hypot(px - (ax + sx * t), pz - (az + sz * t)));
  }
  return minD;
}

function requireOperatorAt<K extends TerrainOperator['kind']>(
  operators: readonly TerrainOperator[],
  index: number,
  expectedKind: K,
): Op<K> {
  const operator = operators[index];
  if (operator?.kind !== expectedKind) {
    throw new Error(`Expected operator[${index}] ${expectedKind}`);
  }
  return operator as Op<K>;
}

const ridgeKey = (p: 'Massif' | 'Secondary' | 'Crag'): string =>
  p === 'Massif' ? 'ridge_massif' : p === 'Secondary' ? 'ridge_secondary' : 'ridge_crag';

export function classifySurfaceWeightsV1(
  s: SurfaceSignalsSample,
  gameplayMask: number,
): [number, number, number, number] {
  if (!Object.values(s).every(Number.isFinite) || !Number.isFinite(gameplayMask))
    return [1, 0, 0, 0];
  const slp = Math.max(0, s.slope);
  const el = Math.max(0, s.elevation);
  const slpRock = smoothstep(0.16, 0.88, slp);
  const slpGrass = 1 - smoothstep(0.1, 0.9, slp);
  const alpineFade = 1 - smoothstep(26, 64, el);
  const talusBelt = smoothstep(0.11, 0.38, slp) * (1 - smoothstep(0.58, 1.02, slp));
  const elev = smoothstep(4, 72, el);
  const conv = smoothstep(0, 22, Math.max(0, -s.curvature));
  const conc = smoothstep(0, 22, Math.max(0, s.curvature));
  const flow = smoothstep(0, 4, Math.log1p(Math.max(0, s.flow)));
  const moist = clamp01(s.moisture);
  const exp = clamp01(s.exposure);
  const vegElig = slpGrass * alpineFade;
  const rock = 0.03 + slpRock * 2.35 + elev * 1.15 + exp * 0.72 + conv * 0.75;
  const damp = (0.02 + moist * 0.95 + flow * 0.9 + conc * 0.75) * vegElig;
  const dirt =
    0.02 * alpineFade +
    clamp01(gameplayMask) * 3.2 +
    talusBelt * (0.95 + 0.35 * alpineFade) +
    (1 - moist) * exp * 0.85 * alpineFade;
  const grass =
    vegElig *
    (0.18 + slpGrass * 1.68 + (1 - exp) * 0.72 + clamp01(1 - Math.abs(moist - 0.55) / 0.55) * 0.8);
  const sum = Math.max(1e-12, grass + dirt + rock + damp);
  return [grass / sum, dirt / sum, rock / sum, damp / sum];
}

function buildHeightMips(base: Float32Array, sx: number, sz: number, maxDepth = 5): Float32Array[] {
  const mips: Float32Array[] = [base];
  let [prev, pw, ph] = [base, sx, sz];
  for (let d = 0; d < maxDepth; d++) {
    const [nw, nh] = [Math.ceil((pw - 1) / 2) + 1, Math.ceil((ph - 1) / 2) + 1];
    const next = new Float32Array(nw * nh);
    for (let z = 0; z < nh; z++) {
      const row = Math.min(z * 2, ph - 1) * pw;
      for (let x = 0; x < nw; x++) next[z * nw + x] = prev[row + Math.min(x * 2, pw - 1)] ?? 0;
    }
    mips.push(next);
    [prev, pw, ph] = [next, nw, nh];
  }
  return mips;
}

export function bilinearSampleField(
  f: Float32Array,
  d: TerrainDomainBounds,
  wx: number,
  wz: number,
): number {
  const fx = clamp(((wx - d.originX) / d.extentX) * (d.samplesX - 1), 0, d.samplesX - 1);
  const fz = clamp(((wz - d.originZ) / d.extentZ) * (d.samplesZ - 1), 0, d.samplesZ - 1);
  const [x0, z0] = [Math.floor(fx), Math.floor(fz)];
  const [x1, z1] = [Math.min(d.samplesX - 1, x0 + 1), Math.min(d.samplesZ - 1, z0 + 1)];
  const [tx, tz] = [fx - x0, fz - z0];
  const top = (f[z0 * d.samplesX + x0] ?? 0) * (1 - tx) + (f[z0 * d.samplesX + x1] ?? 0) * tx;
  const bot = (f[z1 * d.samplesX + x0] ?? 0) * (1 - tx) + (f[z1 * d.samplesX + x1] ?? 0) * tx;
  return top * (1 - tz) + bot * tz;
}

export function generateTerrainSnapshot(
  recipe: TerrainRecipe,
  _veg?: VegetationProfile,
): TerrainSnapshotResult {
  const op0 = requireOperatorAt(recipe.operators, 0, 'BaseLandform');
  const op1 = requireOperatorAt(recipe.operators, 1, 'DomainWarp');
  const op2 = requireOperatorAt(recipe.operators, 2, 'DirectionalMountainMask');
  const op3 = requireOperatorAt(recipe.operators, 3, 'MaskedRidges');
  const op4 = requireOperatorAt(recipe.operators, 4, 'DeterministicErosion');
  const op5 = requireOperatorAt(recipe.operators, 5, 'GameplayCarve');
  const op6 = requireOperatorAt(recipe.operators, 6, 'SurfaceClassification');
  const [sx, sz] = recipe.domain.resolution;
  const [ox, oz] = recipe.domain.originXzM;
  const [ex, ez] = recipe.domain.extentM;
  const count = sx * sz;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);
  const seedFor = (op: TerrainOperator, algo: string, p: string): OpenSimplex2 =>
    new OpenSimplex2(deriveNodeSeed(recipe.rootSeed, op.id, algo, op.algorithmVersion, p));
  const octs = op0.config.octaves.map((o, i) => ({
    o,
    n: seedFor(op0, 'base_landform', `octave_${i}`),
  }));
  const ampSum = op0.config.octaves.reduce((a, o) => a + o.amplitude, 1e-7);
  const env = op0.config.basinEnvelope;
  const [envCx, envCz] = env.centerXzM;
  const [envRx, envRz] = env.innerRadiiM;
  const shoulder = env.shoulderWidthM / Math.min(envRx, envRz);
  const wxN = seedFor(op1, 'domain_warp', 'warp_x');
  const wzN = seedFor(op1, 'domain_warp', 'warp_z');
  const wAmp = op1.config.amplitudeM;
  const wLen = op1.config.wavelengthM;
  const bands = op3.config.bands.map((b) => ({
    b,
    n: seedFor(op3, 'masked_ridges', ridgeKey(b.purpose)),
  }));
  const ridgeSum = op3.config.bands.reduce((a, b) => a + b.amplitudeWeight, 1e-7);
  const heights = new Float32Array(count);

  for (let z = 0; z < sz; z++) {
    const wz = oz + dzM * z;
    for (let x = 0; x < sx; x++) {
      const wx = ox + dxM * x;
      let sig = 0;
      for (const { o, n } of octs)
        sig += n.noise2D(wx / o.wavelengthM, wz / o.wavelengthM) * o.amplitude;
      const r = Math.hypot((wx - envCx) / envRx, (wz - envCz) / envRz);
      const baseH = op0.config.baseHeightM + clamp(sig / ampSum, -1, 1) * op0.config.amplitudeM;
      let h = baseH + smootherstep(1, 1 + shoulder, r) * env.rimHeightM;
      const cx = wx / wLen;
      const cz = wz / wLen;
      const px = wx + wxN.noise2D(cx, cz) * wAmp;
      const pz = wz + wzN.noise2D(cx + 19.19, cz - 7.73) * wAmp;
      let maxM = 0;
      let unionM = 0;
      for (const ch of op2.config.chains) {
        const hw = ch.widthM * 0.5;
        const resp =
          (1 - smootherstep(hw, hw + ch.falloffM, polyDist(px, pz, ch.anchorsXzM))) * ch.strength;
        if (resp > maxM) maxM = resp;
        unionM = 1 - (1 - unionM) * (1 - resp);
      }
      const mask = clamp01(maxM + (unionM - maxM) * op2.config.smoothUnion);
      if (mask > 0) {
        h += evaluateAlpineMassifHeight(px, pz, mask, op3.config.amplitudeM, bands, ridgeSum);
      }
      heights[z * sx + x] = h;
    }
  }

  const flow = runStructurePreservingErosion(heights, sx, sz, op4.config);
  const signals513 = new Float32Array(count * 4);
  const maxX = ox + ex;
  const maxZ = oz + ez;
  const nb = recipe.naturalBoundary;
  for (let z = 0; z < sz; z++) {
    const wz = oz + dzM * z;
    for (let x = 0; x < sx; x++) {
      const wx = ox + dxM * x;
      const idx = z * sx + x;
      if (nb) {
        const edge = Math.max(0, Math.min(wx - ox, maxX - wx, wz - oz, maxZ - wz));
        heights[idx] =
          (heights[idx] ?? 0) -
          nb.dropM * (1 - smoothstep(0, 1, Math.min(1, edge / nb.bandWidthM)));
      }
      let infMax = 0;
      const rawH = heights[idx] ?? 0;
      let target = rawH;
      for (const cst of recipe.constraints as readonly TerrainConstraint[]) {
        const dist = polyDist(wx, wz, cst.pointsXzM);
        const bPaint = Math.max(1e-6, Math.max(cst.blendM, op5.config.smoothingM));
        const infPaint = 1 - smootherstep(cst.radiusM, cst.radiusM + bPaint, dist);
        if (infPaint > (signals513[idx * 4] ?? 0)) signals513[idx * 4] = infPaint;
        const embankmentWidthM = Math.max(
          bPaint,
          Math.abs(rawH - cst.targetHeightM) * NATURAL_EMBANKMENT_SLOPE_RATIO,
        );
        const infGrade = 1 - smootherstep(cst.radiusM, cst.radiusM + embankmentWidthM, dist);
        if (infGrade > infMax) [infMax, target] = [infGrade, cst.targetHeightM];
      }
      heights[idx] = rawH + (target - rawH) * infMax;
    }
  }

  const moistN = seedFor(op6, 'surface_classification', 'moisture');
  const normals513 = new Float32Array(count * 3);
  const semanticWeights513 = new Float32Array(count * 4);
  const semantic513 = new Uint8Array(count * 4);
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  for (let z = 0; z < sz; z++) {
    const wz = oz + dzM * z;
    const zP = Math.max(0, z - 1) * sx;
    const zC = z * sx;
    const zN = Math.min(sz - 1, z + 1) * sx;
    for (let x = 0; x < sx; x++) {
      const wx = ox + dxM * x;
      const idx = zC + x;
      const h = heights[idx] ?? 0;
      if (h < minHeight) minHeight = h;
      if (h > maxHeight) maxHeight = h;
      const hL = heights[zC + Math.max(0, x - 1)] ?? 0;
      const hR = heights[zC + Math.min(sx - 1, x + 1)] ?? 0;
      const hU = heights[zP + x] ?? 0;
      const hD = heights[zN + x] ?? 0;
      const dx = (hR - hL) / (2 * dxM);
      const dz = (hD - hU) / (2 * dzM);
      const invLen = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      normals513[idx * 3] = -dx * invLen;
      normals513[idx * 3 + 1] = invLen;
      normals513[idx * 3 + 2] = -dz * invLen;
      const slope = Math.hypot(dx, dz);
      const mean = (hL + hR + hU + hD) * 0.25;
      const curv = mean - h;
      const relElev = Math.max(0, h - mean) + Math.max(0, h - 18) * 0.82;
      const geologicalSlopeBreakup =
        moistN.noise2D(wx / 28 + 41.3, wz / 28 - 17.9) * 0.14 +
        moistN.noise2D(wx / 76 - 13.1, wz / 76 + 29.7) * 0.12;
      const moist = clamp01(
        moistN.noise2D(wx / 92, wz / 92) * 0.42 +
          0.5 -
          geologicalSlopeBreakup * 0.45 +
          op6.config.moistureBias,
      );
      const effSlope = Math.max(0, slope + geologicalSlopeBreakup * 0.42);
      const eA =
        smoothstep(0.1, 0.72, effSlope) * 0.52 + smoothstep(0, 62, Math.max(0, relElev)) * 0.28;
      const exp = clamp01(
        eA + clamp01(-curv / 14) * 0.2 + geologicalSlopeBreakup * 0.22 + op6.config.exposureBias,
      );
      const o4 = idx * 4;
      const sampleFlow = flow[idx] ?? 0;
      const gameplayCarveMask = signals513[o4] ?? 0;
      signals513[o4 + 1] = moist;
      signals513[o4 + 2] = exp;
      signals513[o4 + 3] = sampleFlow;
      const w = classifySurfaceWeightsV1(
        {
          slope: effSlope,
          curvature: curv,
          flow: sampleFlow,
          moisture: moist,
          elevation: relElev,
          exposure: exp,
        },
        gameplayCarveMask,
      );
      semanticWeights513.set(w, o4);
      semantic513[o4] = Math.round(w[0] * 255);
      semantic513[o4 + 1] = Math.round(w[1] * 255);
      semantic513[o4 + 2] = Math.round(w[2] * 255);
      semantic513[o4 + 3] = Math.round(w[3] * 255);
    }
  }

  const domain: TerrainDomainMeta = {
    originX: ox,
    originZ: oz,
    extentX: ex,
    extentZ: ez,
    samplesX: sx,
    samplesZ: sz,
    minHeight,
    maxHeight,
  };
  const c = recipe.playableCore;
  const [[cSx, cSz], [cOx, cOz], [cEx, cEz]] = [
    c?.resolution ?? [129, 129],
    c?.originXzM ?? [-100, -100],
    c?.extentM ?? [200, 200],
  ];
  const coreHeights = new Float32Array(cSx * cSz);
  for (let z = 0; z < cSz; z++) {
    const wz = cOz + (cEz * z) / (cSz - 1);
    for (let x = 0; x < cSx; x++)
      coreHeights[z * cSx + x] = bilinearSampleField(
        heights,
        domain,
        cOx + (cEx * x) / (cSx - 1),
        wz,
      );
  }
  return {
    recipeHashHex: hashFloat32ArrayFnv1a(heights),
    domain,
    playableCore: {
      originX: cOx,
      originZ: cOz,
      extentX: cEx,
      extentZ: cEz,
      samplesX: cSx,
      samplesZ: cSz,
      heights: coreHeights,
    },
    heights513: heights,
    heightMips: buildHeightMips(heights, sx, sz, 5),
    normals513,
    semanticWeights513,
    semantic513,
    signals513,
  };
}

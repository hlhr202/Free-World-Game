import type { TerrainOperator, TerrainRecipe, VegetationProfile } from '@free-world/shared';
import {
  applyGameplayCarveConstraints,
  applySplineCoastalProfile,
  computeCoastlineSignedDistanceField,
  evaluateAlpineMassifHeight,
  runStructurePreservingErosion,
} from './terrain-erosion';
import { applyHydrologyToTerrain } from './terrain-hydrology';

export { computeCoastlineSignedDistanceField };

const FNV_INITIAL_LANES: readonly [bigint, bigint, bigint, bigint] = [
  0xcbf29ce484222325n,
  0x84222325cbf29ce4n,
  0x9e3779b97f4a7c15n,
  0xd6e8feb86659fd93n,
];
const FNV_PRIME = 0x00000100000001b3n;
const U64 = 0xffffffffffffffffn;
const ID_RE = /^[a-z0-9_-]+$/;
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

function hashWordsFnv1a32(view: ArrayBufferView): number {
  const words = new Uint32Array(view.buffer, view.byteOffset, Math.floor(view.byteLength / 4));
  let h = 0x811c9dc5;
  for (let i = 0; i < words.length; i++) {
    h ^= words[i] ?? 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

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
  noise2DGradOut(x: number, y: number, out: Float64Array): void {
    const s = (x + y) * SKEW_2D;
    const xs = x + s;
    const ys = y + s;
    const i = Math.floor(xs);
    const j = Math.floor(ys);
    const t = (i + j) * UNSKEW_2D;
    const x0 = x - (i - t);
    const y0 = y - (j - t);
    const i1 = xs - i > ys - j ? 1 : 0;
    const j1 = i1 ^ 1;
    const perm = this.perm;
    let vSum = 0;
    let axSum = 0;
    let aySum = 0;

    const t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = ((perm[((perm[i & 255] ?? 0) + j) & 255] ?? 0) & 15) * 2;
      const gx = GRAD_2D[g] ?? 0;
      const gy = GRAD_2D[g + 1] ?? 0;
      const t2 = t0 * t0;
      const t3 = t2 * t0;
      const t4 = t2 * t2;
      const gd = gx * x0 + gy * y0;
      vSum += t4 * gd;
      axSum += t4 * gx - 8 * t3 * x0 * gd;
      aySum += t4 * gy - 8 * t3 * y0 * gd;
    }

    const x1 = x0 - i1 + UNSKEW_2D;
    const y1 = y0 - j1 + UNSKEW_2D;
    const t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = ((perm[((perm[(i + i1) & 255] ?? 0) + (j + j1)) & 255] ?? 0) & 15) * 2;
      const gx = GRAD_2D[g] ?? 0;
      const gy = GRAD_2D[g + 1] ?? 0;
      const t2 = t1 * t1;
      const t3 = t2 * t1;
      const t4 = t2 * t2;
      const gd = gx * x1 + gy * y1;
      vSum += t4 * gd;
      axSum += t4 * gx - 8 * t3 * x1 * gd;
      aySum += t4 * gy - 8 * t3 * y1 * gd;
    }

    const x2 = x0 - 1 + 2 * UNSKEW_2D;
    const y2 = y0 - 1 + 2 * UNSKEW_2D;
    const t2v = 0.5 - x2 * x2 - y2 * y2;
    if (t2v > 0) {
      const g = ((perm[((perm[(i + 1) & 255] ?? 0) + (j + 1)) & 255] ?? 0) & 15) * 2;
      const gx = GRAD_2D[g] ?? 0;
      const gy = GRAD_2D[g + 1] ?? 0;
      const t2 = t2v * t2v;
      const t3 = t2 * t2v;
      const t4 = t2 * t2;
      const gd = gx * x2 + gy * y2;
      vSum += t4 * gd;
      axSum += t4 * gx - 8 * t3 * x2 * gd;
      aySum += t4 * gy - 8 * t3 * y2 * gd;
    }

    out[0] = clamp(vSum * 99.2, -1, 1);
    out[1] = axSum * 99.2;
    out[2] = aySum * 99.2;
  }
  noise2DGrad(x: number, y: number): [number, number, number] {
    const out = new Float64Array(3);
    this.noise2DGradOut(x, y, out);
    return [out[0] ?? 0, out[1] ?? 0, out[2] ?? 0];
  }
  noise2D(x: number, y: number): number {
    const s = (x + y) * SKEW_2D;
    const xs = x + s;
    const ys = y + s;
    const i = Math.floor(xs);
    const j = Math.floor(ys);
    const t = (i + j) * UNSKEW_2D;
    const x0 = x - (i - t);
    const y0 = y - (j - t);
    const i1 = xs - i > ys - j ? 1 : 0;
    const j1 = i1 ^ 1;
    const perm = this.perm;
    let v = 0;

    const t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = ((perm[((perm[i & 255] ?? 0) + j) & 255] ?? 0) & 15) * 2;
      const t2 = t0 * t0;
      v += t2 * t2 * ((GRAD_2D[g] ?? 0) * x0 + (GRAD_2D[g + 1] ?? 0) * y0);
    }

    const x1 = x0 - i1 + UNSKEW_2D;
    const y1 = y0 - j1 + UNSKEW_2D;
    const t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = ((perm[((perm[(i + i1) & 255] ?? 0) + (j + j1)) & 255] ?? 0) & 15) * 2;
      const t2 = t1 * t1;
      v += t2 * t2 * ((GRAD_2D[g] ?? 0) * x1 + (GRAD_2D[g + 1] ?? 0) * y1);
    }

    const x2 = x0 - 1 + 2 * UNSKEW_2D;
    const y2 = y0 - 1 + 2 * UNSKEW_2D;
    const t2v = 0.5 - x2 * x2 - y2 * y2;
    if (t2v > 0) {
      const g = ((perm[((perm[(i + 1) & 255] ?? 0) + (j + 1)) & 255] ?? 0) & 15) * 2;
      const t2 = t2v * t2v;
      v += t2 * t2 * ((GRAD_2D[g] ?? 0) * x2 + (GRAD_2D[g + 1] ?? 0) * y2);
    }

    const scaled = v * 99.2;
    return scaled < -1 ? -1 : scaled > 1 ? 1 : scaled;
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
  waterField513: Float32Array;
  waterPreset513: Uint8Array;
  sediment513: Uint8Array;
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
  let minDSq = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const ptA = pts[i];
    const ptB = pts[i + 1];
    if (!ptA || !ptB) continue;
    const ax = ptA[0];
    const az = ptA[1];
    const sx = ptB[0] - ax;
    const sz = ptB[1] - az;
    const l2 = sx * sx + sz * sz;
    const t = l2 <= 1e-12 ? 0 : clamp01(((px - ax) * sx + (pz - az) * sz) / l2);
    const dx = px - (ax + sx * t);
    const dz = pz - (az + sz * t);
    const dSq = dx * dx + dz * dz;
    if (dSq < minDSq) minDSq = dSq;
  }
  return Math.sqrt(minDSq);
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

function writeSurfaceWeightsV1(
  slopeIn: number,
  curvature: number,
  flowIn: number,
  moistureIn: number,
  elevationIn: number,
  exposureIn: number,
  gameplayMask: number,
  outWeights: Float32Array,
  outBytes: Uint8Array,
  o4: number,
): void {
  const slp = Math.max(0, slopeIn);
  const el = Math.max(0, elevationIn);
  const slpRock = smoothstep(0.16, 0.88, slp);
  const slpGrass = 1 - smoothstep(0.1, 0.9, slp);
  const alpineFade = 1 - smoothstep(26, 64, el);
  const talusBelt = smoothstep(0.11, 0.38, slp) * (1 - smoothstep(0.58, 1.02, slp));
  const elev = smoothstep(4, 72, el);
  const conv = smoothstep(0, 22, Math.max(0, -curvature));
  const conc = smoothstep(0, 22, Math.max(0, curvature));
  const flow = flowIn <= 0 ? 0 : smoothstep(0, 4, Math.log(1 + flowIn));
  const moist = clamp01(moistureIn);
  const exp = clamp01(exposureIn);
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
  const invSum = 1 / Math.max(1e-12, grass + dirt + rock + damp);
  const w0 = grass * invSum;
  const w1 = dirt * invSum;
  const w2 = rock * invSum;
  const w3 = damp * invSum;
  outWeights[o4] = w0;
  outWeights[o4 + 1] = w1;
  outWeights[o4 + 2] = w2;
  outWeights[o4 + 3] = w3;
  outBytes[o4] = Math.round(w0 * 255);
  outBytes[o4 + 1] = Math.round(w1 * 255);
  outBytes[o4 + 2] = Math.round(w2 * 255);
  outBytes[o4 + 3] = Math.round(w3 * 255);
}

export function classifySurfaceWeightsV1(
  s: SurfaceSignalsSample,
  gameplayMask: number,
): [number, number, number, number] {
  if (
    !Number.isFinite(s.slope) ||
    !Number.isFinite(s.curvature) ||
    !Number.isFinite(s.flow) ||
    !Number.isFinite(s.moisture) ||
    !Number.isFinite(s.elevation) ||
    !Number.isFinite(s.exposure) ||
    !Number.isFinite(gameplayMask)
  )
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

function applyNaturalGlacialTarnAndValleyPass(
  heights: Float32Array,
  sx: number,
  sz: number,
  ox: number,
  oz: number,
  ex: number,
  ez: number,
  dxM: number,
  dzM: number,
  recipe: TerrainRecipe,
): void {
  const nb = recipe.naturalBoundary;
  if (!nb || nb.dropM <= 0) return;

  const minExtentM = Math.min(ex, ez);
  const valleyNoise = new OpenSimplex2(
    deriveNodeSeed(
      recipe.rootSeed,
      'natural_boundary',
      'glacial_valley',
      nb.algorithmVersion,
      'basin',
    ),
  );

  const tarnCenterX = -158.0;
  const tarnCenterZ = 140.0;
  const tarnRx = 92.0;
  const tarnRz = 98.0;

  const valleyStartX = -78.0;
  const valleyStartZ = -78.0;
  const valleyEndCoord = minExtentM >= 2000.0 ? -855.0 : -525.0 * (minExtentM / 1600.0);
  const valleyEndX = valleyEndCoord;
  const valleyEndZ = valleyEndCoord;
  const vdx = valleyEndX - valleyStartX;
  const vdz = valleyEndZ - valleyStartZ;
  const vLenSq = Math.max(1.0, vdx * vdx + vdz * vdz);
  const seaRefY = recipe.ocean.enabled ? recipe.ocean.seaLevelM : -28.0;

  const tarnMinX = Math.max(0, Math.floor((tarnCenterX - tarnRx * 2.25 - ox) / dxM));
  const tarnMaxX = Math.min(sx - 1, Math.ceil((tarnCenterX + tarnRx * 2.25 - ox) / dxM));
  const tarnMinZ = Math.max(0, Math.floor((tarnCenterZ - tarnRz * 2.25 - oz) / dzM));
  const tarnMaxZ = Math.min(sz - 1, Math.ceil((tarnCenterZ + tarnRz * 2.25 - oz) / dzM));

  for (let z = tarnMinZ; z <= tarnMaxZ; z++) {
    const wz = oz + dzM * z;
    const zRow = z * sx;
    const tdz = (wz - tarnCenterZ) / tarnRz;
    for (let x = tarnMinX; x <= tarnMaxX; x++) {
      const wx = ox + dxM * x;
      const tdx = (wx - tarnCenterX) / tarnRx;
      const tarnR = Math.hypot(tdx, tdz);
      if (tarnR >= 2.2) continue;
      const idx = zRow + x;
      let h = heights[idx] ?? 0;
      const microRelief = valleyNoise.noise2D(wx / 62.0, wz / 62.0) * 1.15;
      const rimRing = Math.exp(-Math.pow((tarnR - 1.08) / 0.44, 2));
      const rimFloorY = 5.4 + microRelief;
      if (h < rimFloorY && rimRing > 0.02) {
        h += (rimFloorY - h) * (rimRing * 0.92);
      }
      const bowlW = 1.0 - smootherstep(0.24, 1.04, tarnR);
      if (bowlW > 0) {
        const bowlTargetY = 1.4 + microRelief * 0.55;
        h += (bowlTargetY - h) * (bowlW * 0.8);
      }
      heights[idx] = h;
    }
  }

  const maxValleyHalfW = 202.0 * 1.92;
  const valMinX = Math.max(
    0,
    Math.floor((Math.min(valleyStartX, valleyEndX) - maxValleyHalfW - ox) / dxM),
  );
  const valMaxX = Math.min(
    sx - 1,
    Math.ceil((Math.max(valleyStartX, valleyEndX) + maxValleyHalfW - ox) / dxM),
  );
  const valMinZ = Math.max(
    0,
    Math.floor((Math.min(valleyStartZ, valleyEndZ) - maxValleyHalfW - oz) / dzM),
  );
  const valMaxZ = Math.min(
    sz - 1,
    Math.ceil((Math.max(valleyStartZ, valleyEndZ) + maxValleyHalfW - oz) / dzM),
  );

  for (let z = valMinZ; z <= valMaxZ; z++) {
    const wz = oz + dzM * z;
    const zRow = z * sx;
    for (let x = valMinX; x <= valMaxX; x++) {
      const wx = ox + dxM * x;
      const tVal = clamp01(((wx - valleyStartX) * vdx + (wz - valleyStartZ) * vdz) / vLenSq);
      if (tVal <= 0.01) continue;
      const px = valleyStartX + vdx * tVal;
      const pz = valleyStartZ + vdz * tVal;
      const valleyHalfW = 86.0 + tVal * 116.0;
      const distToAxis = Math.hypot(wx - px, wz - pz);
      if (distToAxis >= valleyHalfW * 1.9) continue;
      const axisW =
        (1.0 - smootherstep(valleyHalfW * 0.28, valleyHalfW * 1.85, distToAxis)) *
        smoothstep(0.01, 0.22, tVal);
      const roadSafetyW = smoothstep(32.0, 72.0, Math.hypot(wx + 120.0, wz + 80.0));
      const effValleyW = axisW * roadSafetyW;
      if (effValleyW <= 1e-4) continue;
      const idx = zRow + x;
      const h = heights[idx] ?? 0;
      const valleyFloorY =
        -0.3 +
        (seaRefY - 1.5 - -0.3) * Math.pow(tVal, 1.18) +
        valleyNoise.noise2D(wx / 75.0 + 13.2, wz / 75.0 - 8.4) * 1.4;
      if (h > valleyFloorY) {
        heights[idx] = h + (valleyFloorY - h) * (effValleyW * 0.9);
      }
    }
  }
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
    invW: 1 / o.wavelengthM,
    amp: o.amplitude,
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
  const baseBounds: TerrainDomainBounds = {
    originX: ox,
    originZ: oz,
    extentX: ex,
    extentZ: ez,
    samplesX: sx,
    samplesZ: sz,
  };
  const hasNaturalCoast = recipe.naturalBoundary !== null && recipe.naturalBoundary.dropM > 0;
  const coastSignedDist = hasNaturalCoast
    ? computeCoastlineSignedDistanceField(
        recipe.ocean.coastlinePointsXzM,
        recipe.ocean.coastlineMicroPerturbM,
        recipe.rootSeed,
        baseBounds,
      )
    : null;
  const beachBandHalfW = Math.max(24.0, 2.2 * recipe.ocean.coastalBeachWidthM);
  const coastalLowlandWidthM = Math.max(beachBandHalfW + 30.0, recipe.ocean.coastalLowlandWidthM);
  const deepOceanSkipDistM = beachBandHalfW + 36.0;

  const chainEntries = op2.config.chains.map((ch) => {
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    let preservesSeaCliff = false;
    for (const anchor of ch.anchorsXzM) {
      if (anchor[0] < minX) minX = anchor[0];
      if (anchor[0] > maxX) maxX = anchor[0];
      if (anchor[1] < minZ) minZ = anchor[1];
      if (anchor[1] > maxZ) maxZ = anchor[1];
      if (
        coastSignedDist &&
        bilinearSampleField(coastSignedDist, baseBounds, anchor[0], anchor[1]) > -90.0
      ) {
        preservesSeaCliff = true;
      }
    }
    const reach = ch.widthM * 0.5 + ch.falloffM;
    return {
      ch,
      hw: ch.widthM * 0.5,
      reach,
      preservesSeaCliff,
      minX: minX - reach,
      minZ: minZ - reach,
      maxX: maxX + reach,
      maxZ: maxZ + reach,
    };
  });
  const anySeaCliffChain = chainEntries.some((entry) => entry.preservesSeaCliff);
  const seaCliffMask = anySeaCliffChain ? new Float32Array(count) : null;
  const heights = new Float32Array(count);
  const evalMassif = evaluateAlpineMassifHeight;
  const invAmpSum = 1 / ampSum;
  const invWLen = 1 / wLen;
  const invEnvRx = 1 / envRx;
  const invEnvRz = 1 / envRz;
  const octCount = octs.length;
  const smoothUnion = op2.config.smoothUnion;
  const ridgeAmpM = op3.config.amplitudeM;
  const baseHeightM = op0.config.baseHeightM;
  const baseAmpM = op0.config.amplitudeM;
  const rimHeightM = env.rimHeightM;

  for (let z = 0; z < sz; z++) {
    const wz = oz + dzM * z;
    const zRow = z * sx;
    const cz = wz * invWLen;
    const envDz = (wz - envCz) * invEnvRz;
    const envDzSq = envDz * envDz;
    for (let x = 0; x < sx; x++) {
      const wx = ox + dxM * x;
      const idx = zRow + x;
      const dCoast = coastSignedDist ? (coastSignedDist[idx] as number) : -1000;
      if (coastSignedDist && dCoast > deepOceanSkipDistM && !anySeaCliffChain) {
        heights[idx] = baseHeightM;
        continue;
      }
      const inlandWeight = coastSignedDist ? smootherstep(0, coastalLowlandWidthM, -dCoast) : 1.0;
      const inlandAtten =
        inlandWeight >= 1.0 ? 1.0 : inlandWeight <= 0.0 ? 0.0 : Math.pow(inlandWeight, 1.35);

      let sig = 0;
      for (let oi = 0; oi < octCount; oi++) {
        const oct = octs[oi];
        if (oct) sig += oct.n.noise2D(wx * oct.invW, wz * oct.invW) * oct.amp;
      }
      const envDx = (wx - envCx) * invEnvRx;
      const r = Math.sqrt(envDx * envDx + envDzSq);
      const baseH =
        baseHeightM + clamp(sig * invAmpSum, -1, 1) * baseAmpM * (0.35 + 0.65 * inlandWeight);
      let h = baseH + smootherstep(1, 1 + shoulder, r) * rimHeightM * inlandAtten;

      const cx = wx * invWLen;
      const px = wx + wxN.noise2D(cx, cz) * wAmp;
      const pz = wz + wzN.noise2D(cx + 19.19, cz - 7.73) * wAmp;
      let maxM = 0;
      let unionM = 0;
      let cliffM = 0;
      const seaCliffFade = coastSignedDist ? 1.0 - smoothstep(0, 42.0, dCoast) : 1.0;

      for (const entry of chainEntries) {
        if (px < entry.minX || px > entry.maxX || pz < entry.minZ || pz > entry.maxZ) continue;
        const rawResp =
          (1 - smootherstep(entry.hw, entry.reach, polyDist(px, pz, entry.ch.anchorsXzM))) *
          entry.ch.strength;
        if (rawResp <= 0) continue;
        const resp = entry.preservesSeaCliff ? rawResp * seaCliffFade : rawResp * inlandAtten;
        if (entry.preservesSeaCliff && resp > cliffM) cliffM = resp;
        if (resp > maxM) maxM = resp;
        unionM = 1 - (1 - unionM) * (1 - resp);
      }
      const mask = clamp01(maxM + (unionM - maxM) * smoothUnion);
      if (seaCliffMask && cliffM > 0) seaCliffMask[idx] = cliffM;
      if (mask > 0) {
        h += evalMassif(px, pz, mask, ridgeAmpM, bands, ridgeSum);
      }
      heights[idx] = h;
    }
  }

  applyNaturalGlacialTarnAndValleyPass(heights, sx, sz, ox, oz, ex, ez, dxM, dzM, recipe);
  if (coastSignedDist) {
    applySplineCoastalProfile(heights, coastSignedDist, seaCliffMask, baseBounds, recipe);
  }
  const submergedSkipM = recipe.ocean.enabled ? recipe.ocean.seaLevelM - 4.0 : -Infinity;
  const flow = runStructurePreservingErosion(heights, sx, sz, op4.config, submergedSkipM);

  const signals513 = new Float32Array(count * 4);
  applyGameplayCarveConstraints(
    recipe.constraints,
    op5.config.smoothingM,
    heights,
    signals513,
    baseBounds,
  );
  const hydrology = applyHydrologyToTerrain(recipe, heights, baseBounds);

  const moistN = seedFor(op6, 'surface_classification', 'moisture');
  const normals513 = new Float32Array(count * 3);
  const semanticWeights513 = new Float32Array(count * 4);
  const semantic513 = new Uint8Array(count * 4);
  const deepSeabedClassifyY = recipe.ocean.enabled ? recipe.ocean.seaLevelM - 8.0 : -Infinity;
  const inv2Dx = 1 / (2 * dxM);
  const inv2Dz = 1 / (2 * dzM);
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  for (let z = 0; z < sz; z++) {
    const wz = oz + dzM * z;
    const zP = Math.max(0, z - 1) * sx;
    const zC = z * sx;
    const zN = Math.min(sz - 1, z + 1) * sx;
    for (let x = 0; x < sx; x++) {
      const idx = zC + x;
      const h = heights[idx] ?? 0;
      if (h < minHeight) minHeight = h;
      if (h > maxHeight) maxHeight = h;
      const hL = heights[zC + (x > 0 ? x - 1 : 0)] ?? 0;
      const hR = heights[zC + (x + 1 < sx ? x + 1 : sx - 1)] ?? 0;
      const hU = heights[zP + x] ?? 0;
      const hD = heights[zN + x] ?? 0;
      const dx = (hR - hL) * inv2Dx;
      const dz = (hD - hU) * inv2Dz;
      const invLen = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      normals513[idx * 3] = -dx * invLen;
      normals513[idx * 3 + 1] = invLen;
      normals513[idx * 3 + 2] = -dz * invLen;
      const o4 = idx * 4;
      if (h < deepSeabedClassifyY) {
        signals513[o4 + 1] = 0.5;
        signals513[o4 + 2] = 0.25;
        signals513[o4 + 3] = 0;
        semanticWeights513[o4] = 0;
        semanticWeights513[o4 + 1] = 0.25;
        semanticWeights513[o4 + 2] = 0.75;
        semanticWeights513[o4 + 3] = 0;
        semantic513[o4] = 0;
        semantic513[o4 + 1] = 64;
        semantic513[o4 + 2] = 191;
        semantic513[o4 + 3] = 0;
        continue;
      }
      const wx = ox + dxM * x;
      const slope = Math.sqrt(dx * dx + dz * dz);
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
          op6.config.moistureBias +
          (hydrology.capillaryMoisture513[idx] ?? 0),
      );
      const effSlope = Math.max(0, slope + geologicalSlopeBreakup * 0.42);
      const eA =
        smoothstep(0.1, 0.72, effSlope) * 0.52 + smoothstep(0, 62, Math.max(0, relElev)) * 0.28;
      const exp = clamp01(
        eA + clamp01(-curv / 14) * 0.2 + geologicalSlopeBreakup * 0.22 + op6.config.exposureBias,
      );
      const sampleFlow = flow[idx] ?? 0;
      const gameplayCarveMask = signals513[o4] ?? 0;
      signals513[o4 + 1] = moist;
      signals513[o4 + 2] = exp;
      signals513[o4 + 3] = sampleFlow;
      writeSurfaceWeightsV1(
        effSlope,
        curv,
        sampleFlow,
        moist,
        relElev,
        exp,
        gameplayCarveMask,
        semanticWeights513,
        semantic513,
        o4,
      );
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
  const hashEnc = new CanonicalEncoder('terrain.snapshot-hash.v2');
  hashEnc.writeU32(hashWordsFnv1a32(heights));
  hashEnc.writeU32(hashWordsFnv1a32(hydrology.waterField513));
  hashEnc.writeU32(hashWordsFnv1a32(hydrology.waterPreset513));

  return {
    recipeHashHex: hashToHex(hashEnc.finishHash()),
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
    waterField513: hydrology.waterField513,
    waterPreset513: hydrology.waterPreset513,
    sediment513: hydrology.sediment513,
  };
}

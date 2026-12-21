import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  UnsignedByteType,
} from 'three/webgpu';

const BAKE_RES = 256;
const BASE_MIP_SIZE = 64;
const TILE_METRES = 2.2;
const HEIGHT_METRES = 0.25;
const CROWN_SPREAD = 1.28;
const MAX_CROWN_SHEAR = 0.48;
const BASAL_LEAF_START = 13;
const EMERGING_LEAF_START = 17;
const FOOTPRINT_RADII_M = [0.336507, 0.343466, 0.350427, 0.357389, 0.364352, 0.371317] as const;

type Vec3Point = readonly [number, number, number];
type TriangleIndices = readonly [number, number, number];

interface TuftGeometryData {
  vertices: readonly Vec3Point[];
  triangles: readonly TriangleIndices[];
}

export interface MeadowCanopyMip {
  width: number;
  height: number;
  data: Uint8Array;
}

function readAt<T>(items: ArrayLike<T>, index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`Meadow canopy buffer access out of bounds at index ${index}.`);
  }
  return value;
}

function bladeRandom(variant: number, blade: number, channel: number): number {
  let v =
    (Math.imul(variant + 1, 0x9e3779b9) ^
      Math.imul(blade + 1, 0x85ebca6b) ^
      Math.imul(channel, 0xc2b2ae35)) >>>
    0;
  v = (v ^ (v >>> 16)) >>> 0;
  v = Math.imul(v, 0x7feb352d) >>> 0;
  v = (v ^ (v >>> 15)) >>> 0;
  return (v >>> 8) / 16777216.0;
}

function rotateAroundAxis(
  vx: number,
  vy: number,
  vz: number,
  ax: number,
  ay: number,
  az: number,
  angle: number,
): [number, number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const omc = 1 - c;
  const dot = ax * vx + ay * vy + az * vz;
  return [
    vx * c + (ay * vz - az * vy) * s + ax * dot * omc,
    vy * c + (az * vx - ax * vz) * s + ay * dot * omc,
    vz * c + (ax * vy - ay * vx) * s + az * dot * omc,
  ];
}

function buildMeadowTuftGeometry(variant: number): TuftGeometryData {
  const rawVertices: Vec3Point[] = [];
  const triangles: TriangleIndices[] = [];
  let maxRadius = 0;

  for (let blade = 0; blade < 22; blade++) {
    const tiller = blade % 3;
    const turn = Math.PI * 2 * (tiller / 3.0 + 0.14 * bladeRandom(variant, tiller, 1));
    const axisX = Math.cos(turn);
    const axisZ = Math.sin(turn);
    const ageBand = (blade * 7) % 11;
    const emerging = blade >= EMERGING_LEAF_START;
    const sampledAge = (ageBand + bladeRandom(variant, blade, 2)) / 11.0;
    const age = emerging ? 0.24 * sampledAge : sampledAge;
    const angle = turn + (bladeRandom(variant, blade, 3) - 0.5) * 3.4;
    const dirX = Math.cos(angle);
    const dirZ = Math.sin(angle);
    const sideX = dirZ;
    const sideZ = -dirX;
    const basalLeaf = blade >= BASAL_LEAF_START;
    const length =
      (0.12 + 0.085 * age + 0.04 * bladeRandom(variant, blade, 4)) *
      (emerging ? 0.94 : basalLeaf ? 0.72 : 1.0);
    const rootTilt = 0.1 + 0.55 * age;
    const turnAngle = 0.18 + 1.35 * age ** 1.4;
    const curvatureRadius = length / turnAngle;
    const rootSin = Math.sin(rootTilt);
    const rootCos = Math.cos(rootTilt);
    const laminaWidth = 0.0032 + 0.0037 * bladeRandom(variant, blade, 5);
    const widthScale = (1.0 + 0.12 * age) * (emerging ? 0.78 : 1.0);
    const twist = (bladeRandom(variant, blade, 6) - 0.5) * 1.6;

    const rootScale = 0.025 + 0.04 * bladeRandom(variant, tiller, 7);
    let rootX = axisX * rootScale + dirX * (0.014 * age);
    let rootZ = axisZ * rootScale + dirZ * (0.014 * age);
    if (emerging) {
      const emerScale = 0.024 + 0.018 * bladeRandom(variant, tiller, 12);
      rootX += axisZ * emerScale;
      rootZ -= axisX * emerScale;
    }

    const folded = !basalLeaf && blade % 5 === 0;
    const columns = folded ? 3 : 2;
    const rows = emerging
      ? 3 + (ageBand >= 9 ? 1 : 0)
      : basalLeaf
        ? 4 + (ageBand >= 6 ? 1 : 0) + (ageBand >= 9 ? 1 : 0)
        : 5 + (ageBand >= 5 ? 1 : 0) + (ageBand >= 9 ? 1 : 0);
    const spacing = emerging ? 1.2 : basalLeaf ? 1.1 : rows === 5 ? 1.15 : 1.0;
    const startVertex = rawVertices.length;

    for (let row = 0; row <= rows; row++) {
      const t = (row / rows) ** spacing;
      const a = rootTilt + turnAngle * t;
      const sin = Math.sin(a);
      const cos = Math.cos(a);
      const midX = rootX + curvatureRadius * (rootCos - cos) * dirX;
      const midY = curvatureRadius * (sin - rootSin) - 0.009 * (1 - t) ** 3;
      const midZ = rootZ + curvatureRadius * (rootCos - cos) * dirZ;

      const rawTanX = dirX * sin;
      const rawTanY = cos + (0.027 * (1 - t) ** 2) / length;
      const rawTanZ = dirZ * sin;
      const tanInv = 1 / Math.hypot(rawTanX, rawTanY, rawTanZ);
      const tanX = rawTanX * tanInv;
      const tanY = rawTanY * tanInv;
      const tanZ = rawTanZ * tanInv;

      const [latX, latY, latZ] = rotateAroundAxis(sideX, 0, sideZ, tanX, tanY, tanZ, twist * t);
      const rawFaceX = tanY * latZ - tanZ * latY;
      const rawFaceY = tanZ * latX - tanX * latZ;
      const rawFaceZ = tanX * latY - tanY * latX;
      const faceInv = 1 / Math.hypot(rawFaceX, rawFaceY, rawFaceZ);
      const faceX = rawFaceX * faceInv;
      const faceY = rawFaceY * faceInv;
      const faceZ = rawFaceZ * faceInv;

      const exposed = Math.min(t / 0.22, 1.0);
      const sheath = 0.28 + 0.72 * exposed * exposed * (3.0 - 2.0 * exposed);
      const width =
        (laminaWidth + (0.0069 - laminaWidth) * 0.55 * (4.0 * t * (1.0 - t))) * widthScale;
      const halfWidth = width * (0.72 + 0.64 * t) * (1.0 - t ** 1.6) * sheath;
      const isLast = row === rows;
      const colsThisRow = isLast ? 1 : columns;

      for (let c = 0; c < colsThisRow; c++) {
        const u = isLast ? 0.5 : c / (columns - 1);
        const ridge = folded ? 1.0 - Math.abs(u * 2.0 - 1.0) : 0.0;
        const latOff = (2.0 * u - 1.0) * halfWidth;
        const faceOff = ridge * halfWidth * 0.32;
        const px = midX + latX * latOff + faceX * faceOff;
        const py = midY + latY * latOff + faceY * faceOff;
        const pz = midZ + latZ * latOff + faceZ * faceOff;
        rawVertices.push([px, py, pz]);
        const r = Math.hypot(px, pz);
        if (r > maxRadius) maxRadius = r;
      }
    }

    for (let row = 0; row < rows; row++) {
      const a = startVertex + row * columns;
      const b = a + columns;
      for (let col = 0; col < columns - 1; col++) {
        if (row + 1 === rows) {
          triangles.push([a + col, b, a + col + 1]);
        } else {
          triangles.push([a + col, b + col, a + col + 1], [a + col + 1, b + col, b + col + 1]);
        }
      }
    }
  }

  const horizontal =
    (FOOTPRINT_RADII_M[variant] ?? FOOTPRINT_RADII_M[0]) / Math.max(maxRadius, 1e-6);
  const vertices = rawVertices.map(([x, y, z]): Vec3Point => [x * horizontal, y, z * horizontal]);
  return { vertices, triangles };
}

function crownShearUpXZ(rootX: number, rootZ: number): [number, number] {
  const lx = Math.sin(rootX * 0.37 + rootZ * 0.16) * 0.13;
  const lz = Math.cos(rootX * 0.14 - rootZ * 0.32) * 0.13;
  const len = Math.hypot(lx, lz);
  if (len > MAX_CROWN_SHEAR) {
    const scale = MAX_CROWN_SHEAR / len;
    return [lx * scale, lz * scale];
  }
  return [lx, lz];
}

function rasterizeTriangle(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  heights: Float32Array | null,
  leanX: Float32Array | null,
  leanZ: Float32Array | null,
  covered: Uint8Array | null,
  rootX: number,
  rootZ: number,
): void {
  const pxScale = BAKE_RES / TILE_METRES;
  const pax = ax * pxScale;
  const paz = az * pxScale;
  const pbx = bx * pxScale;
  const pbz = bz * pxScale;
  const pcx = cx * pxScale;
  const pcz = cz * pxScale;

  const abx = pbx - pax;
  const abz = pbz - paz;
  const acx = pcx - pax;
  const acz = pcz - paz;
  const area = abx * acz - abz * acx;
  if (Math.abs(area) < 1e-6) return;
  const invArea = 1 / area;

  const lowX = Math.floor(Math.min(pax, pbx, pcx));
  const highX = Math.ceil(Math.max(pax, pbx, pcx));
  const lowY = Math.floor(Math.min(paz, pbz, pcz));
  const highY = Math.ceil(Math.max(paz, pbz, pcz));
  const invScale = TILE_METRES / BAKE_RES;

  for (let y = lowY; y < highY; y++) {
    const py = y + 0.5;
    const oy = py - paz;
    const rowOff = (((y % BAKE_RES) + BAKE_RES) & (BAKE_RES - 1)) * BAKE_RES;
    for (let x = lowX; x < highX; x++) {
      const px = x + 0.5;
      const ox = px - pax;
      const u = (ox * acz - oy * acx) * invArea;
      const v = (abx * oy - abz * ox) * invArea;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const h = ay * (1 - u - v) + by * u + cy * v;
      const idx = rowOff + (((x % BAKE_RES) + BAKE_RES) & (BAKE_RES - 1));
      if (covered) {
        if (h > 0) covered[idx] = 1;
      } else if (heights && leanX && leanZ && h > readAt(heights, idx)) {
        heights[idx] = h;
        const dx = px * invScale - rootX;
        const dz = py * invScale - rootZ;
        const dLen = Math.hypot(dx, dz);
        if (dLen > 1e-6) {
          leanX[idx] = dx / dLen;
          leanZ[idx] = dz / dLen;
        } else {
          leanX[idx] = 0;
          leanZ[idx] = 0;
        }
      }
    }
  }
}

function encodeMeadowCanopyMip(accum: Float32Array, size: number): MeadowCanopyMip {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.round(Math.min(1, Math.max(0, readAt(accum, i))) * 255);
    data[i + 1] = Math.round(Math.min(1, Math.max(0, readAt(accum, i + 1))) * 255);
    data[i + 2] = Math.round(Math.min(1, Math.max(0, readAt(accum, i + 2) * 0.5 + 0.5)) * 255);
    data[i + 3] = Math.round(Math.min(1, Math.max(0, readAt(accum, i + 3) * 0.5 + 0.5)) * 255);
  }
  return { width: size, height: size, data };
}

export function bakeMeadowCanopyMips(): MeadowCanopyMip[] {
  const templates = Array.from({ length: 6 }, (_, variant) => buildMeadowTuftGeometry(variant));
  const pixelCount = BAKE_RES * BAKE_RES;
  const heights = new Float32Array(pixelCount);
  const leanX = new Float32Array(pixelCount);
  const leanZ = new Float32Array(pixelCount);
  const lowViewX = new Uint8Array(pixelCount);
  const lowViewZ = new Uint8Array(pixelCount);
  const slopeCot = 1 / Math.tan((20 * Math.PI) / 180);

  let rng = 7919 >>> 0;
  const nextUniform = (): number => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return (rng >>> 8) / 16777216.0;
  };

  for (let i = 0; i < 96; i++) {
    const plant = readAt(templates, i % 6);
    const angle = nextUniform() * Math.PI * 2;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const rootX = nextUniform() * TILE_METRES;
    const rootZ = nextUniform() * TILE_METRES;
    const [shearX, shearZ] = crownShearUpXZ(rootX, rootZ);

    for (const [v0Idx, v1Idx, v2Idx] of plant.triangles) {
      const v0 = readAt(plant.vertices, v0Idx);
      const v1 = readAt(plant.vertices, v1Idx);
      const v2 = readAt(plant.vertices, v2Idx);

      const p0x = v0[0] * CROWN_SPREAD;
      const p0y = v0[1];
      const p0z = v0[2] * CROWN_SPREAD;
      const aX = rootX + p0x * cosA + p0z * sinA + shearX * p0y;
      const aZ = rootZ - p0x * sinA + p0z * cosA + shearZ * p0y;

      const p1x = v1[0] * CROWN_SPREAD;
      const p1y = v1[1];
      const p1z = v1[2] * CROWN_SPREAD;
      const bX = rootX + p1x * cosA + p1z * sinA + shearX * p1y;
      const bZ = rootZ - p1x * sinA + p1z * cosA + shearZ * p1y;

      const p2x = v2[0] * CROWN_SPREAD;
      const p2y = v2[1];
      const p2z = v2[2] * CROWN_SPREAD;
      const cX = rootX + p2x * cosA + p2z * sinA + shearX * p2y;
      const cZ = rootZ - p2x * sinA + p2z * cosA + shearZ * p2y;

      rasterizeTriangle(
        aX,
        p0y,
        aZ,
        bX,
        p1y,
        bZ,
        cX,
        p2y,
        cZ,
        heights,
        leanX,
        leanZ,
        null,
        rootX,
        rootZ,
      );
      rasterizeTriangle(
        aX + slopeCot * p0y,
        p0y,
        aZ,
        bX + slopeCot * p1y,
        p1y,
        bZ,
        cX + slopeCot * p2y,
        p2y,
        cZ,
        null,
        null,
        null,
        lowViewX,
        rootX,
        rootZ,
      );
      rasterizeTriangle(
        aX,
        p0y,
        aZ + slopeCot * p0y,
        bX,
        p1y,
        bZ + slopeCot * p1y,
        cX,
        p2y,
        cZ + slopeCot * p2y,
        null,
        null,
        null,
        lowViewZ,
        rootX,
        rootZ,
      );
    }
  }

  const mips: MeadowCanopyMip[] = [];
  const step0 = BAKE_RES / BASE_MIP_SIZE;
  const invBlock = 1 / (step0 * step0);
  let curSize = BASE_MIP_SIZE;
  let curAccum = new Float32Array(curSize * curSize * 4);

  for (let y = 0; y < curSize; y++) {
    for (let x = 0; x < curSize; x++) {
      let sumCover = 0;
      let sumGrazing = 0;
      let sumLx = 0;
      let sumLz = 0;
      for (let r = y * step0; r < (y + 1) * step0; r++) {
        const rowOff = r * BAKE_RES;
        for (let c = x * step0; c < (x + 1) * step0; c++) {
          const p = rowOff + c;
          sumGrazing += (readAt(lowViewX, p) + readAt(lowViewZ, p)) * 0.5;
          const h = readAt(heights, p);
          if (h > 0) {
            sumCover += 1;
            const normH = Math.min(h / HEIGHT_METRES, 1.0);
            sumLx += readAt(leanX, p) * normH;
            sumLz += readAt(leanZ, p) * normH;
          }
        }
      }
      const outOff = (y * curSize + x) * 4;
      curAccum[outOff] = sumCover * invBlock;
      curAccum[outOff + 1] = sumGrazing * invBlock;
      curAccum[outOff + 2] = sumLx * invBlock;
      curAccum[outOff + 3] = sumLz * invBlock;
    }
  }

  mips.push(encodeMeadowCanopyMip(curAccum, curSize));
  while (curSize > 1) {
    const nextSize = curSize >> 1;
    const nextAccum = new Float32Array(nextSize * nextSize * 4);
    for (let y = 0; y < nextSize; y++) {
      for (let x = 0; x < nextSize; x++) {
        const i00 = (y * 2 * curSize + x * 2) * 4;
        const i10 = (y * 2 * curSize + (x * 2 + 1)) * 4;
        const i01 = ((y * 2 + 1) * curSize + x * 2) * 4;
        const i11 = ((y * 2 + 1) * curSize + (x * 2 + 1)) * 4;
        const o = (y * nextSize + x) * 4;
        for (let c = 0; c < 4; c++) {
          nextAccum[o + c] =
            0.25 *
            (readAt(curAccum, i00 + c) +
              readAt(curAccum, i10 + c) +
              readAt(curAccum, i01 + c) +
              readAt(curAccum, i11 + c));
        }
      }
    }
    curSize = nextSize;
    curAccum = nextAccum;
    mips.push(encodeMeadowCanopyMip(curAccum, curSize));
  }
  return mips;
}

export function createMeadowCanopyTexture(): DataTexture {
  const mips = bakeMeadowCanopyMips();
  const base = readAt(mips, 0);
  const tex = new DataTexture(base.data, base.width, base.height, RGBAFormat, UnsignedByteType);
  tex.mipmaps = mips.map((m) => ({ data: m.data, width: m.width, height: m.height }));
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.colorSpace = NoColorSpace;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

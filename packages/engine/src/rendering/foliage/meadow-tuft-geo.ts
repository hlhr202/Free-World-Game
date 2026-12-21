import {
  BufferAttribute,
  BufferGeometry,
  Quaternion,
  StorageBufferAttribute,
  Uint16BufferAttribute,
  Vector3,
} from 'three/webgpu';

export const MEADOW_GREEN: readonly [number, number, number] = [0.153, 0.282, 0.08];
export const [CROWN_SPREAD, MAX_CROWN_SHEAR] = [1.28, 0.48];
export const [BASAL_LEAF_START, BASAL_TIP_RESPONSE] = [13, 0.52];
export const [EMERGING_LEAF_START, EMERGING_TIP_RESPONSE] = [17, 0.2];
export const [MEADOW_BLADE_COUNT, MEADOW_TILLER_COUNT, MEADOW_VARIANT_COUNT] = [22, 3, 6];

export const FOOTPRINT_RADII_M: readonly [number, number, number, number, number, number] = [
  0.336507, 0.343466, 0.350427, 0.357389, 0.364352, 0.371317,
];

export const CLOSE_SPANS: readonly (readonly number[])[] =
  '2233300 3333330 2333300 2333333 3333220 2333300 2333333 3323220 2333300 3333330 2333300 2333300 3333330 2233000 3344440 2233300 2223000 2232000 3330000 3320000 3330000 3330000'
    .split(' ')
    .map((s) => Array.from(s, Number));

export const INTERMEDIATE_ROWS: readonly (readonly number[])[] =
  '0,2,3,5,7,9,11,13 0,2,4,6,8,10,12,14,16,18 0,2,4,6,8,10,12,14 0,1,3,5,7,9,11,13,15,17,20 0,1,3,5,7,9,11,13,14,15,16 0,2,4,6,8,10,12,14 0,1,3,5,7,9,11,13,15,17,20 0,1,3,5,7,8,10,12,14,15 0,2,4,6,8,10,12,14 0,2,4,6,8,10,12,14,16,18 0,1,2,4,6,8,10,12,14 0,2,4,6,8,10,12,14 0,2,4,6,8,10,12,14,16,18 0,1,2,3,4,6,8,10 0,1,3,5,7,10,13,16,19,22 0,2,3,5,7,9,11,13 0,2,3,4,5,6,7,9 0,2,4,6,8,9 0,2,5,7,9 0,2,5,7,8 0,3,5,7,9 0,2,5,7,9'
    .split(' ')
    .map((s) => s.split(',').map(Number));

const GOLDEN_ANGLE_RADIANS = 2.39996323;
const COMPACT_FORWARD_FAN_SPREAD_RADIANS = 1.45;

export interface BladeRange {
  first: number;
  columns: number;
  tip: number;
}

export interface TuftVertex {
  position: [number, number, number];
  u: number;
  normal: [number, number, number];
  v: number;
  color: [number, number, number];
  tipResponse: number;
  tillerRand: number;
}

export interface TuftMeshData {
  blades: BladeRange[];
  vertices: TuftVertex[];
  indices: number[];
}

function requireTuftVertex(vertices: readonly TuftVertex[], index: number): TuftVertex {
  const vertex = vertices[index];
  if (!vertex) {
    throw new Error(`Tuft vertex index ${index} out of bounds (${vertices.length})`);
  }
  return vertex;
}

export function crownShear(
  up: readonly [number, number, number],
  worldXz: readonly [number, number],
): [number, number, number] {
  const vx = Math.sin(worldXz[0] * 0.37 + worldXz[1] * 0.16) * 0.13;
  const vz = Math.cos(worldXz[0] * 0.14 - worldXz[1] * 0.32) * 0.13;
  const denom = Math.max(up[1] * up[1], 0.32);
  const [hx, hz] = [vx - up[0] / denom, vz - up[2] / denom];
  const d = hx * up[0] + hz * up[2];
  let [sx, sy, sz] = [hx - up[0] * d, -up[1] * d, hz - up[2] * d];
  const len = Math.hypot(sx, sy, sz);
  if (len > MAX_CROWN_SHEAR && len > 1e-8) {
    const k = MAX_CROWN_SHEAR / len;
    sx *= k;
    sy *= k;
    sz *= k;
  }
  return [sx, sy, sz];
}

function bladeRandom(variant: number, blade: number, channel: number): number {
  let v =
    (Math.imul(variant + 1, 0x9e3779b9) ^
      Math.imul(blade + 1, 0x85ebca6b) ^
      Math.imul(channel, 0xc2b2ae35)) >>>
    0;
  v ^= v >>> 16;
  v = Math.imul(v, 0x7feb352d) >>> 0;
  v ^= v >>> 15;
  return (v >>> 8) / 16777216;
}

export function appendBladeIndices(
  indices: number[],
  start: number,
  rows: number,
  columns: number,
): void {
  for (let row = 0; row < rows; row++) {
    const [a, b] = [start + row * columns, start + (row + 1) * columns];
    for (let col = 0; col < columns - 1; col++) {
      if (row + 1 === rows) indices.push(a + col, b, a + col + 1);
      else indices.push(a + col, b + col, a + col + 1, a + col + 1, b + col, b + col + 1);
    }
  }
}

export function sampleMeadowTuft(
  variant: number,
  lod: number,
  subdivisions: number,
  spans?: readonly (readonly number[])[],
  runtimeCompact = false,
): TuftMeshData {
  const [blades, vertices, indices]: [BladeRange[], TuftVertex[], number[]] = [[], [], []];
  const count = runtimeCompact ? ([22, 14, 10][lod] ?? 10) : ([22, 8, 5][lod] ?? 5);
  const widthLodScale = runtimeCompact ? 2.55 : ([1.0, 1.25, 1.55][lod] ?? 1.55);
  const [qAxis, qRot] = [new Vector3(), new Quaternion()];
  const [vSide, vTangent, vLateral, vFacing] = [
    new Vector3(),
    new Vector3(),
    new Vector3(),
    new Vector3(),
  ];

  for (let blade = 0; blade < count; blade++) {
    const tiller = blade % MEADOW_TILLER_COUNT;
    const turn = Math.PI * 2 * (tiller / 3.0 + 0.14 * bladeRandom(variant, tiller, 1));
    const [axX, axZ] = [Math.cos(turn), Math.sin(turn)];
    const ageBand = (blade * 7) % 11;
    const emerging = blade >= EMERGING_LEAF_START;
    const sampledAge = (ageBand + bladeRandom(variant, blade, 2)) / 11.0;
    const age = emerging ? 0.24 * sampledAge : sampledAge;
    const angle = runtimeCompact
      ? (bladeRandom(variant, blade, 3) - 0.5) * COMPACT_FORWARD_FAN_SPREAD_RADIANS
      : turn + (bladeRandom(variant, blade, 3) - 0.5) * 3.4;
    const [dirX, dirZ] = [Math.cos(angle), Math.sin(angle)];
    const basalLeaf = blade >= BASAL_LEAF_START;
    const length =
      (0.12 + 0.085 * age + 0.04 * bladeRandom(variant, blade, 4)) *
      (emerging ? 0.94 : basalLeaf ? 0.72 : 1.0);
    const rootTilt = runtimeCompact ? 0.06 + 0.18 * age : 0.1 + 0.55 * age;
    const turnAngle = runtimeCompact
      ? 0.18 + 0.52 * Math.pow(age, 1.3)
      : 0.18 + 1.35 * Math.pow(age, 1.4);
    const curvRadius = length / turnAngle;
    const [rootSin, rootCos] = [Math.sin(rootTilt), Math.cos(rootTilt)];
    const laminaWidth = 0.0032 + 0.0037 * bladeRandom(variant, blade, 5);
    const widthScale = (1.0 + 0.12 * age) * widthLodScale * (emerging ? 0.78 : 1.0);
    const twist = (bladeRandom(variant, blade, 6) - 0.5) * (runtimeCompact ? 0.48 : 1.6);

    let [rootX, rootZ] = [0, 0];
    if (runtimeCompact) {
      const permutedVogelSlot =
        (((blade * 13) % MEADOW_BLADE_COUNT) + 0.3 + 0.55 * bladeRandom(variant, blade, 7)) /
        MEADOW_BLADE_COUNT;
      const rDisk = Math.sqrt(permutedVogelSlot) * 0.165;
      const theta =
        blade * GOLDEN_ANGLE_RADIANS +
        variant * 1.04719755 +
        bladeRandom(variant, blade, 12) * 0.45;
      rootX = Math.cos(theta) * rDisk;
      rootZ = Math.sin(theta) * rDisk;
    } else {
      const rootOff = 0.025 + 0.04 * bladeRandom(variant, tiller, 7);
      rootX = axX * rootOff + dirX * (0.014 * age);
      rootZ = axZ * rootOff + dirZ * (0.014 * age);
      if (emerging) {
        const emerScale = 0.024 + 0.018 * bladeRandom(variant, tiller, 12);
        rootX += axZ * emerScale;
        rootZ -= axX * emerScale;
      }
    }

    const gMul = 0.78 + bladeRandom(variant, tiller, 8) * 0.38;
    const green: readonly [number, number, number] = [
      MEADOW_GREEN[0] * gMul,
      MEADOW_GREEN[1] * gMul,
      MEADOW_GREEN[2] * gMul,
    ];
    const dry = age * age * age * bladeRandom(variant, blade, 9);
    const folded = !runtimeCompact && lod === 0 && !basalLeaf && blade % 5 === 0;
    const columns = folded ? 3 : 2;

    const segments = runtimeCompact
      ? lod === 0
        ? 4
        : lod === 1
          ? 2
          : 1
      : lod === 0 && emerging
        ? 3 + (ageBand >= 9 ? 1 : 0)
        : lod === 0 && basalLeaf
          ? 4 + (ageBand >= 6 ? 1 : 0) + (ageBand >= 9 ? 1 : 0)
          : lod === 0
            ? 5 + (ageBand >= 5 ? 1 : 0) + (ageBand >= 9 ? 1 : 0)
            : lod === 1
              ? 3 + (ageBand >= 6 ? 1 : 0)
              : 1 + Math.floor(ageBand / 6);

    const spacing =
      lod === 0 && emerging
        ? 1.2
        : lod === 0 && basalLeaf
          ? 1.1
          : (lod === 0 && segments === 5) || (lod === 1 && segments === 3)
            ? 1.15
            : 1.0;

    const tipResponse = emerging ? EMERGING_TIP_RESPONSE : basalLeaf ? BASAL_TIP_RESPONSE : 1.0;
    const closeKnots: number[] = [];
    const bladeSpans = spans?.[blade];
    if (bladeSpans) {
      for (let i = 0; i < segments; i++) {
        const cnt = bladeSpans[i] ?? 0;
        for (let j = 0; j < cnt; j++) closeKnots.push((i + j / cnt) / segments);
      }
      closeKnots.push(1.0);
    }

    const rows = closeKnots.length === 0 ? segments * subdivisions : closeKnots.length - 1;
    const start = vertices.length;
    const tillerRand = bladeRandom(variant, tiller, 10);

    for (let row = 0; row <= rows; row++) {
      const fraction = closeKnots.length > 0 ? (closeKnots[row] ?? 1.0) : row / rows;
      const t = Math.pow(fraction, spacing);
      const ang = rootTilt + turnAngle * t;
      const sin = Math.sin(ang);
      const cos = Math.cos(ang);
      const oneMinusT = 1.0 - t;
      const collarDepth = 0.009 * oneMinusT * oneMinusT * oneMinusT;

      const midX = rootX + curvRadius * (rootCos - cos) * dirX;
      const midY = curvRadius * (sin - rootSin) - collarDepth;
      const midZ = rootZ + curvRadius * (rootCos - cos) * dirZ;

      vTangent
        .set(dirX * sin, cos + (0.027 * oneMinusT * oneMinusT) / length, dirZ * sin)
        .normalize();
      vSide.set(dirZ, 0, -dirX);
      vLateral.copy(vSide).applyQuaternion(qRot.setFromAxisAngle(qAxis.copy(vTangent), twist * t));
      vFacing.crossVectors(vTangent, vLateral).normalize();
      const exposed = Math.min(t / 0.22, 1.0);
      const sheath = 0.28 + 0.72 * exposed * exposed * (3.0 - 2.0 * exposed);
      const w = (laminaWidth + (0.0069 - laminaWidth) * 0.55 * (4.0 * t * oneMinusT)) * widthScale;
      const hw = w * (0.72 + 0.64 * t) * (1.0 - Math.pow(t, 1.6)) * sheath;
      const isLast = row === rows;
      for (let c = 0; c < (isLast ? 1 : columns); c++) {
        const u = isLast ? 0.5 : c / (columns - 1);
        const ridge = folded ? 1.0 - Math.abs(u * 2.0 - 1.0) : 0.0;
        const [latOff, faceOff] = [(2.0 * u - 1.0) * hw, ridge * hw * 0.32];
        const sU = (u - 0.5) * 0.65;
        const [nx, ny, nz] = [
          vFacing.x + vLateral.x * sU,
          vFacing.y + 0.65 + vLateral.y * sU,
          vFacing.z + vLateral.z * sU,
        ];
        const nLen = Math.hypot(nx, ny, nz) || 1;
        const shade = 0.62 + 0.55 * t + 0.07 * ridge;
        const dryMix = 0.65 * dry * t * t * t;
        const [cr, cg, cb] = [
          green[0] * shade + (0.34 - green[0] * shade) * dryMix,
          green[1] * shade + (0.245 - green[1] * shade) * dryMix,
          green[2] * shade + (0.09 - green[2] * shade) * dryMix,
        ];
        const lum = cr * 0.2126 + cg * 0.7152 + cb * 0.0722;
        vertices.push({
          position: [
            midX + vLateral.x * latOff + vFacing.x * faceOff,
            midY + vLateral.y * latOff + vFacing.y * faceOff,
            midZ + vLateral.z * latOff + vFacing.z * faceOff,
          ],
          u,
          normal: [nx / nLen, ny / nLen, nz / nLen],
          v: oneMinusT,
          color: [lum + (cr - lum) * 0.76, lum + (cg - lum) * 0.76, lum + (cb - lum) * 0.76],
          tipResponse: t * t * tipResponse,
          tillerRand,
        });
      }
    }
    blades.push({ first: start, columns, tip: vertices.length - 1 });
    appendBladeIndices(indices, start, rows, columns);
  }
  let maxRadius = 0;
  for (const vert of vertices)
    maxRadius = Math.max(maxRadius, Math.hypot(vert.position[0], vert.position[2]));
  const horizontal = runtimeCompact
    ? 1.0
    : (FOOTPRINT_RADII_M[variant] ?? FOOTPRINT_RADII_M[0]) / (maxRadius || 1);
  for (const vert of vertices) {
    vert.position[0] *= horizontal;
    vert.position[2] *= horizontal;
    const [nx, ny, nz] = [vert.normal[0] / horizontal, vert.normal[1], vert.normal[2] / horizontal];
    const nLen = Math.hypot(nx, ny, nz) || 1;
    vert.normal[0] = nx / nLen;
    vert.normal[1] = ny / nLen;
    vert.normal[2] = nz / nLen;
  }
  return { blades, vertices, indices };
}

export const meadowTuft = (variant: number, lod: number): TuftMeshData =>
  sampleMeadowTuft(variant, lod, 1);

export const closeTuft = (variant: number): TuftMeshData =>
  sampleMeadowTuft(variant, 0, 1, CLOSE_SPANS);

export interface FlexLeafResult {
  position: [number, number, number];
  displacement: [number, number, number];
  normal: [number, number, number];
  cosine: number;
}

export function rotateLeafVector(
  v: readonly [number, number, number],
  axisSin: readonly [number, number, number],
  cosine: number,
): [number, number, number] {
  const tx = axisSin[1] * v[2] - axisSin[2] * v[1];
  const ty = axisSin[2] * v[0] - axisSin[0] * v[2];
  const tz = axisSin[0] * v[1] - axisSin[1] * v[0];
  const inv = 1.0 / (1.0 + cosine);
  return [
    v[0] + tx + (axisSin[1] * tz - axisSin[2] * ty) * inv,
    v[1] + ty + (axisSin[2] * tx - axisSin[0] * tz) * inv,
    v[2] + tz + (axisSin[0] * ty - axisSin[1] * tx) * inv,
  ];
}

export function evaluateFlexLeaf(
  radialFromPivot: readonly [number, number, number],
  tipMinusPivot: readonly [number, number, number],
  pivot: readonly [number, number, number],
  force: readonly [number, number],
  response: number,
  restNormal: readonly [number, number, number] = [0, 1, 0],
): FlexLeafResult {
  const [px, py, pz] = radialFromPivot;
  const [tx, ty, tz] = tipMinusPivot;
  const radius2 = px * px + py * py + pz * pz;
  const reach2 = Math.max(0.95 * 0.95 * (tx * tx + ty * ty + tz * tz), 1e-6);
  const invSum = 1.0 / (reach2 + radius2);
  const gain = response * (0.6 + 0.24 * radius2 * invSum);
  const ax = force[1];
  const az = -force[0];
  const invLen =
    1.0 / Math.sqrt(reach2 + (force[0] * force[0] + force[1] * force[1]) * gain * gain);
  const cosine = Math.sqrt(reach2) * invLen;
  const sineAxis: [number, number, number] = [ax * gain * invLen, 0, az * gain * invLen];
  const rotated = rotateLeafVector(radialFromPivot, sineAxis, cosine);
  const gradScale = 0.48 * response * reach2 * invSum * invSum * cosine * invLen;
  const nDotTv =
    restNormal[0] * (-az * py) + restNormal[1] * (az * px - ax * pz) + restNormal[2] * (ax * py);
  const rotN = rotateLeafVector(
    [
      restNormal[0] - px * gradScale * nDotTv,
      restNormal[1] - py * gradScale * nDotTv,
      restNormal[2] - pz * gradScale * nDotTv,
    ],
    sineAxis,
    cosine,
  );
  const nLen = Math.hypot(rotN[0], rotN[1], rotN[2]) || 1;
  return {
    position: [pivot[0] + rotated[0], pivot[1] + rotated[1], pivot[2] + rotated[2]],
    displacement: [rotated[0] - px, rotated[1] - py, rotated[2] - pz],
    normal: [rotN[0] / nLen, rotN[1] / nLen, rotN[2] / nLen],
    cosine,
  };
}

function forEachCollarVertex(
  tuft: TuftMeshData,
  cb: (
    i: number,
    vert: TuftVertex,
    r: [number, number, number],
    t: [number, number, number],
    resp: number,
    bladeIdx: number,
  ) => void,
): void {
  for (const [bIdx, blade] of tuft.blades.entries()) {
    const f = requireTuftVertex(tuft.vertices, blade.first).position;
    const r = requireTuftVertex(tuft.vertices, blade.first + blade.columns - 1).position;
    const c: readonly [number, number, number] =
      blade.columns === 3
        ? requireTuftVertex(tuft.vertices, blade.first + 1).position
        : [(f[0] + r[0]) * 0.5, (f[1] + r[1]) * 0.5, (f[2] + r[2]) * 0.5];
    const tipVert = requireTuftVertex(tuft.vertices, blade.tip);
    const tip = tipVert.position;
    const resp = tipVert.tipResponse;
    for (let i = blade.first; i <= blade.tip; i++) {
      const vert = requireTuftVertex(tuft.vertices, i);
      const p = vert.position;
      const edgeIdx = Math.floor(vert.u * 2.0);
      const e = edgeIdx === 0 ? f : edgeIdx === 2 ? r : c;
      const lg = Math.round(Math.min(1, Math.max(0, vert.v)) * 255) / 255;
      const [px, py, pz] = [
        c[0] + (e[0] - c[0]) * lg,
        c[1] + (e[1] - c[1]) * lg,
        c[2] + (e[2] - c[2]) * lg,
      ];
      cb(
        i,
        vert,
        [p[0] - px, p[1] - py, p[2] - pz],
        [tip[0] - px, tip[1] - py, tip[2] - pz],
        resp,
        bIdx,
      );
    }
  }
}

function buildGeometryFromTuft(tuft: TuftMeshData): BufferGeometry {
  const n = tuft.vertices.length;
  const mk = (sz: number) => new Float32Array(n * sz);
  const [pos, nrm, uvs, col, clr, rch, srf] = [mk(3), mk(3), mk(2), mk(3), mk(4), mk(3), mk(4)];
  forEachCollarVertex(tuft, (i, vert, r, t, resp) => {
    pos.set(vert.position, i * 3);
    nrm.set(vert.normal, i * 3);
    uvs.set([vert.u, vert.v], i * 2);
    col.set(vert.color, i * 3);
    clr.set([r[0], r[1], r[2], resp], i * 4);
    rch.set(t, i * 3);
    srf.set([vert.u, vert.v, vert.tipResponse, vert.tillerRand], i * 4);
  });
  const geo = new BufferGeometry();
  for (const [k, buf, s] of [
    ['position', pos, 3],
    ['normal', nrm, 3],
    ['uv', uvs, 2],
    ['color', col, 3],
    ['aLeafCollar', clr, 4],
    ['aLeafReach', rch, 3],
    ['aLeafSurface', srf, 4],
  ] as const) {
    geo.setAttribute(k, new BufferAttribute(buf, s));
  }
  geo.setIndex(new Uint16BufferAttribute(new Uint16Array(tuft.indices), 1));
  geo.computeBoundingSphere();
  return geo;
}

export const buildCloseTuftGeometry = (variant = 0): BufferGeometry =>
  buildGeometryFromTuft(closeTuft(variant));
export const buildFarTuftGeometry = (variant = 0): BufferGeometry =>
  buildGeometryFromTuft(meadowTuft(variant, 2));
export const buildMeadowTuftGeometry = (variant = 0, lod = 0): BufferGeometry =>
  buildGeometryFromTuft(lod === 0 ? closeTuft(variant) : meadowTuft(variant, lod));

export function buildIntermediateTuftGeometry(variant = 0): BufferGeometry {
  const close = closeTuft(variant);
  const [vertices, indices, blades]: [TuftVertex[], number[], BladeRange[]] = [[], [], []];
  for (const [b, blade] of close.blades.entries()) {
    const rows = INTERMEDIATE_ROWS[b];
    if (!rows) continue;
    const first = vertices.length;
    for (const r of rows) {
      const slot = blade.first + r * blade.columns;
      for (let c = 0; c < (slot === blade.tip ? 1 : blade.columns); c++)
        vertices.push(requireTuftVertex(close.vertices, slot + c));
    }
    blades.push({ first, columns: blade.columns, tip: vertices.length - 1 });
    appendBladeIndices(indices, first, rows.length - 1, blade.columns);
  }
  return buildGeometryFromTuft({ blades, vertices, indices });
}

export interface GrassTemplateBank {
  lod: number;
  geometry: BufferGeometry;
  vertexCount: number;
  indexCount: number;
  templateStorage: StorageBufferAttribute;
}

export function buildGrassTemplateBank(lod: number): GrassTemplateBank {
  const tufts = Array.from({ length: MEADOW_VARIANT_COUNT }, (_, v) =>
    sampleMeadowTuft(v, lod === 0 ? 0 : lod === 1 ? 1 : 2, 1, undefined, true),
  );
  const primaryTuft = tufts[0];
  if (!primaryTuft) {
    throw new Error('Meadow tuft template bank requires at least one variant');
  }
  const geometry = buildGeometryFromTuft(primaryTuft);
  const vertexCount = primaryTuft.vertices.length;
  const indexCount = primaryTuft.indices.length;
  const data = new Float32Array(MEADOW_VARIANT_COUNT * vertexCount * 20);
  for (const [v, tuft] of tufts.entries()) {
    forEachCollarVertex(tuft, (i, vert, r, t, resp, bIdx) => {
      const b = (v * vertexCount + i) * 20;
      data.set(vert.position, b);
      data[b + 3] = vert.u;
      data.set(vert.normal, b + 4);
      data[b + 7] = bIdx < 10 ? 0 : bIdx < 14 ? 1 : 2;
      data.set(vert.color, b + 8);
      data[b + 11] = vert.tillerRand;
      data.set([r[0], r[1], r[2], resp, t[0], t[1], t[2], 1.0 - vert.v], b + 12);
    });
  }
  return {
    lod,
    geometry,
    vertexCount,
    indexCount,
    templateStorage: new StorageBufferAttribute(data, 4),
  };
}

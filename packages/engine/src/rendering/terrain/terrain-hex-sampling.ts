import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';

export type TexVec4 = ReturnType<typeof tsl.texture<'vec4'>>;

export function makeTerrainFallbackTexture(
  kind: 'array' | 'height' | 'rgba' | 'waterField',
  r = 0,
  g = 0,
  b = 0,
  a = 255,
  colorSpace: THREE.ColorSpace = THREE.NoColorSpace,
) {
  const t =
    kind === 'height'
      ? new THREE.DataTexture(new Float32Array([0]), 1, 1, THREE.RedFormat, THREE.FloatType)
      : kind === 'waterField'
        ? new THREE.DataTexture(
            new Float32Array([0, 0, -10000, 400]),
            1,
            1,
            THREE.RGBAFormat,
            THREE.FloatType,
          )
        : kind === 'array'
          ? new THREE.DataArrayTexture(
              new Uint8Array([r, g, b, a, r, g, b, a, r, g, b, a]),
              1,
              1,
              3,
            )
          : new THREE.DataTexture(
              new Uint8Array([r, g, b, a]),
              1,
              1,
              THREE.RGBAFormat,
              THREE.UnsignedByteType,
            );
  t.wrapS = t.wrapT = kind === 'array' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.minFilter = t.magFilter =
    kind === 'height' || kind === 'waterField' ? THREE.NearestFilter : THREE.LinearFilter;
  t.colorSpace = colorSpace;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
type N2 = THREE.Node<'vec2'>;
type N3 = THREE.Node<'vec3'>;
type N4 = THREE.Node<'vec4'>;
type NF = THREE.Node<'float'>;
type NI = THREE.Node<'int'>;

const { If, clamp, dot, float, max, select, texture, vec2, vec3, vec4 } = tsl;

export const safeNorm = (v: N3, fb: N3): N3 =>
  select(dot(v, v).greaterThan(1e-6), v.mul(dot(v, v).inverseSqrt()), fb);

export class TerrainPhysicalNodeMaterial extends THREE.MeshPhysicalNodeMaterial {
  override setupPosition(builder: THREE.NodeBuilder): THREE.Node {
    const pos = super.setupPosition(builder);
    if (
      (builder as THREE.NodeBuilder & { needsPreviousData?: () => boolean }).needsPreviousData?.()
    )
      tsl.positionPrevious.assign(pos);
    return pos;
  }
}

export function createTerrainHeightSampler(
  heightTexNode: TexVec4,
  uDomain: THREE.UniformNode<'vec4', THREE.Vector4>,
  uHeightGrid: THREE.UniformNode<'vec4', THREE.Vector4>,
) {
  return tsl.Fn(([xz, stride]: [N2, NF]): NF => {
    const gridPos = clamp(xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0))
      .mul(uHeightGrid.z)
      .div(stride);
    const maxC = vec2(uHeightGrid.x.sub(1.0), uHeightGrid.y.sub(1.0));
    const base = tsl.floor(gridPos).mul(stride);
    const f = tsl.fract(gridPos);
    const ld = (ox: NF, oz: NF) =>
      tsl.textureLoad(
        heightTexNode,
        tsl.ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)),
        tsl.int(0),
      ).r;
    return tsl.mix(
      tsl.mix(ld(float(0), float(0)), ld(stride, float(0)), f.x),
      tsl.mix(ld(float(0), stride), ld(stride, stride), f.x),
      f.y,
    );
  });
}

export function evaluateCatmullRomWeightsCpu(t: number): readonly [number, number, number, number] {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    -0.5 * t + t2 - 0.5 * t3,
    1.0 - 2.5 * t2 + 1.5 * t3,
    0.5 * t + 2.0 * t2 - 1.5 * t3,
    -0.5 * t2 + 0.5 * t3,
  ];
}

export function evaluateCatmullRomDerivativesCpu(
  t: number,
): readonly [number, number, number, number] {
  const t2 = t * t;
  return [-0.5 + 2.0 * t - 1.5 * t2, -5.0 * t + 4.5 * t2, 0.5 + 4.0 * t - 4.5 * t2, -t + 1.5 * t2];
}

export function sampleBicubicHeightAndNormalCpu(
  heights: Float32Array,
  samplesPerAxis: number,
  originX: number,
  originZ: number,
  extentX: number,
  extentZ: number,
  worldX: number,
  worldZ: number,
): { heightM: number; normal: readonly [number, number, number] } {
  const quads = samplesPerAxis - 1;
  const nx = Math.min(1, Math.max(0, (worldX - originX) / extentX));
  const nz = Math.min(1, Math.max(0, (worldZ - originZ) / extentZ));
  const gx = nx * quads;
  const gz = nz * quads;
  const bx = Math.floor(gx);
  const bz = Math.floor(gz);
  const fx = gx - bx;
  const fz = gz - bz;
  const wx = evaluateCatmullRomWeightsCpu(fx);
  const wz = evaluateCatmullRomWeightsCpu(fz);
  const dwx = evaluateCatmullRomDerivativesCpu(fx);
  const dwz = evaluateCatmullRomDerivativesCpu(fz);
  const cellX = extentX / quads;
  const cellZ = extentZ / quads;

  const readClamped = (ix: number, iz: number): number => {
    const cx = Math.min(quads, Math.max(0, ix));
    const cz = Math.min(quads, Math.max(0, iz));
    return heights[cz * samplesPerAxis + cx] ?? 0;
  };

  let heightM = 0;
  let dhdx = 0;
  let dhdz = 0;
  for (let rz = 0; rz < 4; rz++) {
    const iz = bz + rz - 1;
    let rowVal = 0;
    let rowDx = 0;
    for (let cx = 0; cx < 4; cx++) {
      const h = readClamped(bx + cx - 1, iz);
      rowVal += h * (wx[cx] ?? 0);
      rowDx += h * (dwx[cx] ?? 0);
    }
    heightM += rowVal * (wz[rz] ?? 0);
    dhdx += rowDx * (wz[rz] ?? 0);
    dhdz += rowVal * (dwz[rz] ?? 0);
  }
  const slopeX = dhdx / Math.max(cellX, 1e-4);
  const slopeZ = dhdz / Math.max(cellZ, 1e-4);
  const invLen = 1 / Math.hypot(slopeX, 1, slopeZ);
  return {
    heightM,
    normal: [-slopeX * invLen, invLen, -slopeZ * invLen],
  };
}

function catmullRomWeightsTsl(t: NF): N4 {
  const t2 = t.mul(t);
  const t3 = t2.mul(t);
  return vec4(
    t.mul(-0.5).add(t2).sub(t3.mul(0.5)),
    float(1.0).sub(t2.mul(2.5)).add(t3.mul(1.5)),
    t.mul(0.5).add(t2.mul(2.0)).sub(t3.mul(1.5)),
    t2.mul(-0.5).add(t3.mul(0.5)),
  );
}

function catmullRomDerivativesTsl(t: NF): N4 {
  const t2 = t.mul(t);
  return vec4(
    float(-0.5).add(t.mul(2.0)).sub(t2.mul(1.5)),
    t.mul(-5.0).add(t2.mul(4.5)),
    float(0.5).add(t.mul(4.0)).sub(t2.mul(4.5)),
    t.negate().add(t2.mul(1.5)),
  );
}

export function createTerrainBicubicHeightSampler(
  heightTexNode: TexVec4,
  uDomain: THREE.UniformNode<'vec4', THREE.Vector4>,
  uHeightGrid: THREE.UniformNode<'vec4', THREE.Vector4>,
) {
  return tsl.Fn(([xz]: [N2]): NF => {
    const gridPos = clamp(xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0)).mul(
      uHeightGrid.z,
    );
    const maxC = vec2(uHeightGrid.x.sub(1.0), uHeightGrid.y.sub(1.0));
    const base = tsl.floor(gridPos);
    const f = tsl.fract(gridPos);
    const wx = catmullRomWeightsTsl(f.x);
    const wz = catmullRomWeightsTsl(f.y);
    const ld = (ox: number, oz: number) =>
      tsl.textureLoad(
        heightTexNode,
        tsl.ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)),
        tsl.int(0),
      ).r;
    const row = (oz: number) => vec4(ld(-1, oz), ld(0, oz), ld(1, oz), ld(2, oz));
    return dot(wz, vec4(dot(wx, row(-1)), dot(wx, row(0)), dot(wx, row(1)), dot(wx, row(2))));
  });
}

export function createTerrainBicubicNormalSampler(
  heightTexNode: TexVec4,
  uDomain: THREE.UniformNode<'vec4', THREE.Vector4>,
  uHeightGrid: THREE.UniformNode<'vec4', THREE.Vector4>,
) {
  return tsl.Fn(([xz]: [N2]): N3 => {
    const gridPos = clamp(xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0)).mul(
      uHeightGrid.z,
    );
    const maxC = vec2(uHeightGrid.x.sub(1.0), uHeightGrid.y.sub(1.0));
    const base = tsl.floor(gridPos);
    const f = tsl.fract(gridPos);
    const wx = catmullRomWeightsTsl(f.x);
    const wz = catmullRomWeightsTsl(f.y);
    const dwx = catmullRomDerivativesTsl(f.x);
    const dwz = catmullRomDerivativesTsl(f.y);
    const ld = (ox: number, oz: number) =>
      tsl.textureLoad(
        heightTexNode,
        tsl.ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)),
        tsl.int(0),
      ).r;
    const rM1 = vec4(ld(-1, -1), ld(0, -1), ld(1, -1), ld(2, -1));
    const r0 = vec4(ld(-1, 0), ld(0, 0), ld(1, 0), ld(2, 0));
    const r1 = vec4(ld(-1, 1), ld(0, 1), ld(1, 1), ld(2, 1));
    const r2 = vec4(ld(-1, 2), ld(0, 2), ld(1, 2), ld(2, 2));
    const colVal = vec4(dot(wx, rM1), dot(wx, r0), dot(wx, r1), dot(wx, r2));
    const colDx = vec4(dot(dwx, rM1), dot(dwx, r0), dot(dwx, r1), dot(dwx, r2));
    const cellX = max(uDomain.z.div(max(uHeightGrid.z, float(1.0))), float(0.0001));
    const cellZ = max(uDomain.w.div(max(uHeightGrid.y.sub(1.0), float(1.0))), float(0.0001));
    const dhdx = dot(wz, colDx).div(cellX);
    const dhdz = dot(dwz, colVal).div(cellZ);
    return safeNorm(vec3(dhdx.negate(), float(1.0), dhdz.negate()), vec3(0, 1, 0));
  });
}

export function createTerrainRgbaFloatSampler(
  texNode: TexVec4,
  uDomain: THREE.UniformNode<'vec4', THREE.Vector4>,
  uHeightGrid: THREE.UniformNode<'vec4', THREE.Vector4>,
) {
  return tsl.Fn(([xz]: [N2]): N4 => {
    const gridPos = clamp(xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0)).mul(
      uHeightGrid.z,
    );
    const maxC = vec2(uHeightGrid.x.sub(1.0), uHeightGrid.y.sub(1.0));
    const base = tsl.floor(gridPos);
    const f = tsl.fract(gridPos);
    const ld = (ox: number, oz: number) =>
      tsl.textureLoad(
        texNode,
        tsl.ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)),
        tsl.int(0),
      );
    return tsl.mix(tsl.mix(ld(0, 0), ld(1, 0), f.x), tsl.mix(ld(0, 1), ld(1, 1), f.x), f.y);
  });
}

export function createTerrainValidWaterSurfaceSampler(
  texNode: TexVec4,
  uDomain: THREE.UniformNode<'vec4', THREE.Vector4>,
  uHeightGrid: THREE.UniformNode<'vec4', THREE.Vector4>,
) {
  return tsl.Fn(([xz]: [N2]): N3 => {
    const gridPos = clamp(xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0)).mul(
      uHeightGrid.z,
    );
    const maxC = vec2(uHeightGrid.x.sub(1.0), uHeightGrid.y.sub(1.0));
    const base = tsl.floor(gridPos);
    const f = tsl.fract(gridPos);
    const sf = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
    const ld = (ox: number, oz: number) =>
      tsl.textureLoad(
        texNode,
        tsl.ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)),
        tsl.int(0),
      );
    const t00 = ld(0, 0);
    const t10 = ld(1, 0);
    const t01 = ld(0, 1);
    const t11 = ld(1, 1);
    const oneMinusX = float(1.0).sub(sf.x);
    const oneMinusY = float(1.0).sub(sf.y);
    const b00 = oneMinusX.mul(oneMinusY);
    const b10 = sf.x.mul(oneMinusY);
    const b01 = oneMinusX.mul(sf.y);
    const b11 = sf.x.mul(sf.y);
    const w00 = select(t00.z.greaterThan(-9000.0), b00, float(0.0));
    const w10 = select(t10.z.greaterThan(-9000.0), b10, float(0.0));
    const w01 = select(t01.z.greaterThan(-9000.0), b01, float(0.0));
    const w11 = select(t11.z.greaterThan(-9000.0), b11, float(0.0));
    const wSum = w00.add(w10).add(w01).add(w11);
    const zSum = t00.z.mul(w00).add(t10.z.mul(w10)).add(t01.z.mul(w01)).add(t11.z.mul(w11));
    const waterY = select(wSum.greaterThan(0.0001), zSum.div(wSum), float(-10000.0));
    const shoreDistM = t00.w.mul(b00).add(t10.w.mul(b10)).add(t01.w.mul(b01)).add(t11.w.mul(b11));
    return vec3(waterY, wSum, shoreDistM);
  });
}

function hashValue2D(p: N2): NF {
  return tsl.fract(tsl.sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
}

function quinticValueNoise2D(p: N2): NF {
  const i = tsl.floor(p);
  const f = tsl.fract(p);
  const u = f
    .mul(f)
    .mul(f)
    .mul(f.mul(f.mul(6.0).sub(15.0)).add(10.0));
  const a = hashValue2D(i);
  const b = hashValue2D(i.add(vec2(1.0, 0.0)));
  const c = hashValue2D(i.add(vec2(0.0, 1.0)));
  const d = hashValue2D(i.add(vec2(1.0, 1.0)));
  return tsl.mix(tsl.mix(a, b, u.x), tsl.mix(c, d, u.x), u.y);
}

export function evaluateShoreMicroFbm2D(worldXZ: N2): N3 {
  const p0 = worldXZ.mul(0.118);
  const p1 = vec2(
    worldXZ.x.mul(0.285).sub(worldXZ.y.mul(0.214)),
    worldXZ.x.mul(0.214).add(worldXZ.y.mul(0.285)),
  ).add(vec2(19.3, -11.7));
  const p2 = vec2(
    worldXZ.x.mul(0.76).add(worldXZ.y.mul(0.74)),
    worldXZ.y.mul(0.76).sub(worldXZ.x.mul(0.74)),
  ).add(vec2(-7.1, 23.9));
  const n0 = quinticValueNoise2D(p0);
  const n1 = quinticValueNoise2D(p1);
  const n2 = quinticValueNoise2D(p2);
  const fbm = n0.mul(0.54).add(n1.mul(0.3)).add(n2.mul(0.16));
  const wx = quinticValueNoise2D(p0.add(vec2(31.4, -17.8)))
    .mul(0.65)
    .add(n1.mul(0.35))
    .mul(2.0)
    .sub(1.0);
  const wz = quinticValueNoise2D(p0.add(vec2(-22.6, 41.2)))
    .mul(0.65)
    .add(n2.mul(0.35))
    .mul(2.0)
    .sub(1.0);
  return vec3(fbm, wx, wz);
}

export function sampleHexLayer(
  texNode: TexVec4,
  layer: NI,
  uv: N2,
  dx: N2,
  dy: N2,
  decodeN: boolean,
): N4 {
  const p = vec2(uv.x.sub(uv.y.mul(0.57735027)), uv.y.mul(1.15470054));
  const i = tsl.floor(p);
  const f = tsl.fract(p);
  const flip = f.x.add(f.y).greaterThan(1.0);
  const b0 = select(flip, f.x.add(f.y).sub(1.0), float(1.0).sub(f.x).sub(f.y));
  const b1 = select(flip, float(1.0).sub(f.y), f.x);
  const b2 = select(flip, float(1.0).sub(f.x), f.y);

  const tap = (vert: N2): N4 => {
    const h = tsl.fract(
      tsl.sin(vec2(dot(vert, vec2(127.1, 311.7)), dot(vert, vec2(269.5, 183.3)))).mul(43758.5453),
    );
    const th = h.x.mul(Math.PI * 2);
    const c = tsl.cos(th);
    const s = tsl.sin(th);
    const rUv = vec2(c.mul(uv.x).sub(s.mul(uv.y)), s.mul(uv.x).add(c.mul(uv.y))).add(h);
    const rDx = vec2(c.mul(dx.x).sub(s.mul(dx.y)), s.mul(dx.x).add(c.mul(dx.y)));
    const rDy = vec2(c.mul(dy.x).sub(s.mul(dy.y)), s.mul(dy.x).add(c.mul(dy.y)));
    const raw = texture(texNode, rUv).depth(layer).grad(rDx, rDy);
    if (!decodeN) return raw;
    const n = raw.xyz.mul(2.0).sub(1.0);
    return vec4(c.mul(n.x).add(s.mul(n.y)), c.mul(n.y).sub(s.mul(n.x)), n.z, raw.a);
  };

  const s0 = tap(select(flip, i.add(vec2(1, 1)), i));
  const s1 = tap(i.add(vec2(1, 0)));
  const s2 = tap(i.add(vec2(0, 1)));
  const rawW = tsl.pow(max(vec3(b0, b1, b2), vec3(0.0001)), vec3(4.0));
  const w = rawW.div(rawW.x.add(rawW.y).add(rawW.z));

  if (decodeN) {
    return vec4(
      safeNorm(s0.xyz.mul(w.x).add(s1.xyz.mul(w.y)).add(s2.xyz.mul(w.z)), vec3(0, 0, 1)),
      s0.a.mul(w.x).add(s1.a.mul(w.y)).add(s2.a.mul(w.z)),
    );
  }
  const mean = s0.add(s1).add(s2).div(3.0);
  const avg = s0.mul(w.x).add(s1.mul(w.y)).add(s2.mul(w.z));
  const norm = tsl.sqrt(w.x.mul(w.x).add(w.y.mul(w.y)).add(w.z.mul(w.z))).max(0.001);
  return clamp(mean.add(avg.sub(mean).div(norm)), vec4(0.0), vec4(1.0));
}

export function triplanarHex(
  texNode: TexVec4,
  layer: NI,
  s: NF,
  wPos: N3,
  wDx: N3,
  wDy: N3,
  w: N3,
  geomN: N3,
  decodeN: boolean,
): N4 {
  const y = sampleHexLayer(texNode, layer, wPos.xz.mul(s), wDx.xz.mul(s), wDy.xz.mul(s), decodeN);
  const reorientedTopNormal = decodeN
    ? safeNorm(geomN.add(vec3(y.x, float(0.0), y.y).mul(0.58)), geomN)
    : y.xyz;
  const out = (decodeN ? vec4(reorientedTopNormal, clamp(y.a, 0.04, 1.0)) : y).toVar();
  If(w.y.add(w.z).greaterThan(0.0005), () => {
    const [x, z] = [y.toVar(), y.toVar()];
    If(w.y.greaterThan(0.0005), () => {
      x.assign(
        sampleHexLayer(texNode, layer, wPos.zy.mul(s), wDx.zy.mul(s), wDy.zy.mul(s), decodeN),
      );
    });
    If(w.z.greaterThan(0.0005), () => {
      z.assign(
        sampleHexLayer(texNode, layer, wPos.xy.mul(s), wDx.xy.mul(s), wDy.xy.mul(s), decodeN),
      );
    });
    if (!decodeN) out.assign(y.mul(w.x).add(x.mul(w.y)).add(z.mul(w.z)));
    else {
      const dN = vec3(
        y.x.mul(w.x).add(z.x.mul(w.z)),
        x.y.mul(w.y).add(z.y.mul(w.z)),
        y.y.mul(w.x).add(x.x.mul(w.y)),
      ).mul(0.58);
      const n = safeNorm(geomN.add(dN), geomN);
      out.assign(vec4(n, clamp(y.a.mul(w.x).add(x.a.mul(w.y)).add(z.a.mul(w.z)), 0.04, 1.0)));
    }
  });
  return out;
}

export function sampleCliffOctaves(texNode: TexVec4, wPos: N3, wDx: N3, wDy: N3) {
  const sA = float(0.0175);
  const sB = float(0.056);
  const uvA = vec2(wPos.x.add(wPos.z.mul(0.62)), wPos.y.mul(0.84).add(wPos.z.mul(0.32))).mul(sA);
  const dxA = vec2(wDx.x.add(wDx.z.mul(0.62)), wDx.y.mul(0.84).add(wDx.z.mul(0.32))).mul(sA);
  const dyA = vec2(wDy.x.add(wDy.z.mul(0.62)), wDy.y.mul(0.84).add(wDy.z.mul(0.32))).mul(sA);
  const uvB = vec2(wPos.z.sub(wPos.x.mul(0.58)), wPos.y.mul(0.9).sub(wPos.x.mul(0.3))).mul(sB);
  const dxB = vec2(wDx.z.sub(wDx.x.mul(0.58)), wDx.y.mul(0.9).sub(wDx.x.mul(0.3))).mul(sB);
  const dyB = vec2(wDy.z.sub(wDy.x.mul(0.58)), wDy.y.mul(0.9).sub(wDy.x.mul(0.3))).mul(sB);
  const tA = texture(texNode, uvA).depth(tsl.int(2)).grad(dxA, dyA);
  const tB = texture(texNode, uvB).depth(tsl.int(2)).grad(dxB, dyB);
  return { tA, tB };
}

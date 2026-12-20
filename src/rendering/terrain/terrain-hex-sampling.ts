import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';

export type TexVec4 = ReturnType<typeof tsl.texture<'vec4'>>;

export function makeTerrainFallbackTexture(
  kind: 'array' | 'height' | 'rgba',
  r = 0,
  g = 0,
  b = 0,
  a = 255,
) {
  const t =
    kind === 'height'
      ? new THREE.DataTexture(new Float32Array([0]), 1, 1, THREE.RedFormat, THREE.FloatType)
      : kind === 'array'
        ? new THREE.DataArrayTexture(new Uint8Array([r, g, b, a, r, g, b, a, r, g, b, a]), 1, 1, 3)
        : new THREE.DataTexture(
            new Uint8Array([r, g, b, a]),
            1,
            1,
            THREE.RGBAFormat,
            THREE.UnsignedByteType,
          );
  t.wrapS = t.wrapT = kind === 'array' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.minFilter = t.magFilter = kind === 'height' ? THREE.NearestFilter : THREE.LinearFilter;
  t.colorSpace = THREE.NoColorSpace;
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
  // UDN reoriented triplanar normal: perturb around macro slope normal geomN rather than flattening slopes to (0,1,0)
  const yN = decodeN ? safeNorm(geomN.add(vec3(y.x, float(0.0), y.y).mul(0.58)), geomN) : y.xyz;
  const out = (decodeN ? vec4(yN, clamp(y.a, 0.04, 1.0)) : y).toVar();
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

import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { ResolvedQualityPolicy } from '../quality';
import { makeNearestTex as makeFieldTex, type GrassTerrainInput } from './grass-compute';
import {
  createWildflowerClusterMaterial,
  type SparseFoliageNodeMaterial,
} from './sparse-foliage-material';

const WORKGROUP_SIZE = 64;
const BASE_SPACING_M = 0.52;
const [NEAR_SIDE, MID_SIDE, FAR_SIDE] = [80, 90, 84] as const;
const [NEAR_CNT, MID_CNT, FAR_CNT] = [
  NEAR_SIDE * NEAR_SIDE,
  MID_SIDE * MID_SIDE,
  FAR_SIDE * FAR_SIDE,
] as const;
const TOTAL_THREADS = NEAR_CNT + MID_CNT + FAR_CNT;
const RING_CAPS = [4096, 6144, 6144] as const;
export const WILDFLOWER_MAX_DISTANCE_M = 84.0;

type N2 = THREE.Node<'vec2'>;
type N4 = THREE.Node<'vec4'>;
type NF = THREE.Node<'float'>;
type NU = THREE.Node<'uint'>;
type TexVec4 = ReturnType<typeof tsl.texture<'vec4'>>;
type StorageU32 = ReturnType<typeof tsl.storage<'uint'>>;
type StorageV4 = ReturnType<typeof tsl.storage<'vec4'>>;
type UniformV4 = THREE.UniformNode<'vec4', THREE.Vector4>;

export interface WildflowerStemSlot {
  geo: THREE.BufferGeometry;
  slot: 0 | 1 | 2 | 3;
}

export function buildWildflowerClusterGeometry(
  stems: readonly WildflowerStemSlot[],
  spreadRadiusM: number,
): THREE.BufferGeometry {
  const posList: number[] = [];
  const nrmList: number[] = [];
  const uvList: number[] = [];
  const metaList: number[] = [];
  const idxList: number[] = [];
  let vertOffset = 0;

  for (let k = 0; k < stems.length; k++) {
    const { geo: src, slot } = stems[k]!;
    const posAttr = src.getAttribute('position');
    const nrmAttr = src.getAttribute('normal');
    const uvAttr = src.getAttribute('uv');
    const gwAttr = src.getAttribute('_ground_wind');
    if (!posAttr || !uvAttr) continue;

    let [bx, by, bz, bCnt] = [0, 0, 0, 0];
    for (let i = 0; i < posAttr.count; i++) {
      const y = posAttr.getY(i);
      if (y > 0.16) {
        bx += posAttr.getX(i);
        by += y;
        bz += posAttr.getZ(i);
        bCnt++;
      }
    }
    if (bCnt > 0) [bx, by, bz] = [bx / bCnt, by / bCnt, bz / bCnt];
    else [bx, by, bz] = [-0.01, 0.21, 0.07];

    // Fixed 4-quadrant slot angles/yaws/heights keep stems 100% isomorphic across LOD 0, 1, and 2
    const angle = (slot / 4) * Math.PI * 2 + 0.42;
    const [dirX, dirZ] = [Math.cos(angle), Math.sin(angle)];
    const [offX, offZ] = [dirX * spreadRadiusM, dirZ * spreadRadiusM];
    const yaw = slot * 2.18 + 0.35;
    const [cy, sy] = [Math.cos(yaw), Math.sin(yaw)];
    const hScale = [1.06, 0.93, 1.01, 0.97][slot]!;
    const isSecondary = slot === 1 || slot === 3;

    for (let i = 0; i < posAttr.count; i++) {
      let [px, py, pz] = [posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)];
      const t = Math.min(1, Math.max(0, (py - 0.125) / 0.045));
      const blossomW = t * t * (3 - 2 * t);
      // Flare upper blossom petals 1.84x around blossom head centroid while keeping lower stems slender
      px = px + (px - bx) * 0.84 * blossomW;
      py = (py + (py - by) * 0.26 * blossomW) * hScale;
      pz = pz + (pz - bz) * 0.84 * blossomW;

      const lean = Math.max(0, py) * 0.22;
      const rx = px * cy + pz * sy + offX + dirX * lean;
      const rz = pz * cy - px * sy + offZ + dirZ * lean;
      posList.push(rx, py, rz);

      const [nx, ny, nz] = nrmAttr
        ? [nrmAttr.getX(i), nrmAttr.getY(i), nrmAttr.getZ(i)]
        : [0, 1, 0];
      const rnx = nx * cy + nz * sy;
      const rnz = nz * cy - nx * sy;
      const nLen = Math.hypot(rnx, ny, rnz) || 1;
      nrmList.push(rnx / nLen, ny / nLen, rnz / nLen);
      uvList.push(uvAttr.getX(i), uvAttr.getY(i));

      const gwX = gwAttr ? gwAttr.getX(i) : 0.7;
      const gwZ = gwAttr ? gwAttr.getZ(i) : 0.0;
      const hNorm = Math.min(1, Math.max(0, posAttr.getY(i) / 0.248));
      const bend = Math.min(1, Math.max(0, gwX)) * Math.min(1, hNorm * 1.45);
      metaList.push(
        bend,
        slot * 1.7 + gwZ * Math.PI * 2,
        slot * 0.22 + (isSecondary ? 2.0 : 0.0),
        hNorm,
      );
    }

    const index = src.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i++) idxList.push(vertOffset + index.getX(i));
    } else {
      for (let i = 0; i < posAttr.count; i++) idxList.push(vertOffset + i);
    }
    vertOffset += posAttr.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(posList, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrmList, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uvList, 2));
  out.setAttribute('aFlowerMeta', new THREE.Float32BufferAttribute(metaList, 4));
  out.setIndex(
    vertOffset > 65535
      ? new THREE.Uint32BufferAttribute(idxList, 1)
      : new THREE.Uint16BufferAttribute(idxList, 1),
  );
  out.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2000);
  return out;
}

function buildWildflowerScatterCompute(
  texNodes: readonly TexVec4[],
  u: readonly UniformV4[],
  uPlanes: readonly UniformV4[],
  indAtom: StorageU32,
  instBufs: readonly StorageV4[],
): THREE.ComputeNode {
  const [hTex, nTex, sTex, vTex, eTex] = texNodes as [TexVec4, TexVec4, TexVec4, TexVec4, TexVec4];
  const [uDom, uGrid, uCam, uDen] = u as [UniformV4, UniformV4, UniformV4, UniformV4];
  const { Fn, If, atomicAdd, clamp: clp, cos, dot, float: F, floor: flr, fract: frc } = tsl;
  const { int: I, instanceIndex: tid, ivec2, max, mix, normalize: nrm, select: sel } = tsl;
  const { sin, smoothstep: sst, sqrt, textureLoad, uint: U, vec2: V2, vec3: V3, vec4: V4 } = tsl;

  const hash32 = Fn(([cx, cz, salt]: [NF, NF, NU]): NU => {
    let h = U(cx.add(32768.0))
      .mul(U(0x9e3779b1))
      .bitXor(U(cz.add(32768.0)).mul(U(0x85ebca77)))
      .bitXor(salt.mul(U(0xc2b2ae3d)));
    h = h.bitXor(h.shiftRight(U(16))).mul(U(0x7feb352d));
    h = h.bitXor(h.shiftRight(U(15))).mul(U(0x846ca68b));
    return h.bitXor(h.shiftRight(U(16)));
  });
  const u01 = (v: NU): NF => F(v.shiftRight(U(8))).div(16777216.0);
  const sampleBi = Fn(([tex, xz]: [TexVec4, N2]): N4 => {
    const gp = clp(xz.sub(uDom.xy).div(uDom.zw), V2(0.0), V2(1.0)).mul(uGrid.z);
    const maxC = V2(uGrid.x.sub(1.0), uGrid.y.sub(1.0));
    const [base, f] = [flr(gp), frc(gp)];
    const ld = (ox: number, oz: number) =>
      textureLoad(tex, ivec2(clp(base.add(V2(ox, oz)), V2(0.0), maxC)), I(0));
    return mix(mix(ld(0, 0), ld(1, 0), f.x), mix(ld(0, 1), ld(1, 1), f.x), f.y);
  });

  return Fn(() => {
    const isN = tid.lessThan(U(NEAR_CNT));
    const isM = tid.greaterThanEqual(U(NEAR_CNT)).and(tid.lessThan(U(NEAR_CNT + MID_CNT)));
    const lid = sel(isN, tid, sel(isM, tid.sub(U(NEAR_CNT)), tid.sub(U(NEAR_CNT + MID_CNT))));
    const side = sel(isN, U(NEAR_SIDE), sel(isM, U(MID_SIDE), U(FAR_SIDE)));
    // Canonical 1x/2x/4x nested world grid: identical (gx, gz) -> identical flower position, yaw & palette across LODs
    const stride = sel(isN, F(1.0), sel(isM, F(2.0), F(4.0)));
    const cellStep = F(BASE_SPACING_M).mul(stride);
    const halfS = F(side).mul(0.5);
    const gx = flr(uCam.x.div(cellStep))
      .add(F(lid.mod(side)).sub(halfS))
      .mul(stride);
    const gz = flr(uCam.z.div(cellStep))
      .add(F(lid.div(side)).sub(halfS))
      .mul(stride);
    const [h0, h1, h2, h3] = [
      hash32(gx, gz, U(11)),
      hash32(gx, gz, U(23)),
      hash32(gx, gz, U(37)),
      hash32(gx, gz, U(53)),
    ];
    const wx = gx.add(0.14).add(u01(h0).mul(0.72)).mul(BASE_SPACING_M);
    const wz = gz.add(0.14).add(u01(h1).mul(0.72)).mul(BASE_SPACING_M);
    const dist = sqrt(wx.sub(uCam.x).pow(2).add(wz.sub(uCam.z).pow(2)));
    const maxD = uCam.w;
    const ringOk = sel(
      isN,
      dist.lessThan(19.0),
      sel(
        isM,
        dist.greaterThanEqual(19.0).and(dist.lessThan(44.0)),
        dist.greaterThanEqual(44.0).and(dist.lessThanEqual(maxD)),
      ),
    );
    const inDom = wx
      .greaterThanEqual(uDom.x.add(5.0))
      .and(wx.lessThanEqual(uDom.x.add(uDom.z).sub(5.0)))
      .and(wz.greaterThanEqual(uDom.y.add(5.0)))
      .and(wz.lessThanEqual(uDom.y.add(uDom.w).sub(5.0)));

    If(ringOk.and(inDom), () => {
      const xz = V2(wx, wz);
      const wy = sampleBi(hTex, xz).r;
      const norm = nrm(sampleBi(nTex, xz).xyz);
      const [sem, veg, eco] = [sampleBi(sTex, xz), sampleBi(vTex, xz), sampleBi(eTex, xz)];

      const slopeW = sst(F(0.66), F(0.84), norm.y);
      const grassW = sst(F(0.14), F(0.45), sem.r).mul(sst(F(0.02), F(0.25), veg.g));
      const roadW = F(1.0).sub(sst(F(0.02), F(0.32), max(veg.a, eco.b)));
      const canopyW = F(1.0).sub(veg.b.mul(0.42));

      // Domain-warped organic alpine meadow flower drifts (world-locked, zero camera-distance pop)
      const warpX = wx.add(sin(wz.mul(0.09)).mul(5.5));
      const warpZ = wz.add(cos(wx.mul(0.085)).mul(5.5));
      const driftA = sin(warpX.mul(0.115).add(0.9)).mul(cos(warpZ.mul(0.105).add(0.5)));
      const driftB = sin(warpX.mul(0.27).sub(warpZ.mul(0.21)).add(0.4));
      const colonyField = driftA.mul(0.58).add(driftB.mul(0.42));
      const colonyW = mix(F(0.16), F(0.94), sst(F(-0.2), F(0.32), colonyField));

      const staticProb = clp(
        uDen.x.mul(slopeW).mul(grassW).mul(roadW).mul(canopyW).mul(colonyW),
        0.0,
        1.0,
      );
      const ux = U(I(gx).add(I(65536)));
      const uz = U(I(gz).add(I(65536)));
      const is2x = ux
        .bitAnd(U(1))
        .equal(U(0))
        .and(uz.bitAnd(U(1)).equal(U(0)));
      const is4x = ux
        .bitAnd(U(3))
        .equal(U(0))
        .and(uz.bitAnd(U(3)).equal(U(0)));
      const sink0 = sel(is2x, F(1.0), F(1.0).sub(sst(F(12.5), F(19.0), dist)));
      const sink1 = sel(is4x, F(1.0), F(1.0).sub(sst(F(35.0), F(44.0), dist)));
      const sink2 = F(1.0).sub(sst(max(F(58.0), maxD.mul(0.72)), maxD, dist));
      const subSink = sel(isN, sink0, sel(isM, sink1, sink2));

      const sc = V3(wx, wy.add(0.65), wz);
      let vis = dot(uPlanes[0]!.xyz, sc).add(uPlanes[0]!.w).greaterThanEqual(F(-1.6));
      for (let p = 1; p < 6; p++)
        vis = vis.and(dot(uPlanes[p]!.xyz, sc).add(uPlanes[p]!.w).greaterThanEqual(F(-1.6)));

      If(u01(h2).lessThan(staticProb).and(subSink.greaterThan(0.02)).and(vis), () => {
        const sv = u01(h0.bitXor(h3));
        const yaw = u01(h3).mul(Math.PI * 2);
        // Single C1-continuous width curve + smooth sub-grass tuck-down for sinking filler flowers
        const distBoost = F(1.0)
          .add(sst(F(12.5), F(19.0), dist).mul(0.32))
          .add(sst(F(34.0), F(44.0), dist).mul(0.36))
          .add(sst(F(44.0), maxD, dist).mul(0.24));
        const colonyPeak = mix(F(0.9), F(1.12), sst(F(-0.1), F(0.45), colonyField));
        const sXZ = F(1.88).add(sv.mul(0.62)).mul(distBoost).mul(colonyPeak).mul(subSink);
        const sY = F(2.65).add(sv.mul(0.88)).mul(colonyPeak).mul(subSink);
        const sinkDrop = F(1.0).sub(subSink).mul(0.26);

        const spA = sin(warpX.mul(0.11).sub(warpZ.mul(0.085)).add(1.1));
        const spB = cos(warpX.mul(0.075).add(warpZ.mul(0.125)).sub(0.6));
        const rawSp = sst(F(-0.62), F(0.62), spA.mul(0.55).add(spB.mul(0.45)));
        const palette = clp(rawSp.add(u01(h1.bitXor(h2)).sub(0.5).mul(0.22)), 0.0, 0.999);
        const phase = u01(h2.bitXor(h3)).mul(Math.PI * 2);
        const d0 = V4(wx, wy.add(0.055).sub(sinkDrop), wz, yaw);
        const d1 = V4(sXZ, sY, palette, phase);

        const emit = (buf: StorageV4, indIdx: number, cap: number) => {
          const slot = atomicAdd(indAtom.element(indIdx), U(1));
          If(slot.lessThan(U(cap)), () => {
            const b = slot.mul(2);
            buf.element(b).assign(d0);
            buf.element(b.add(1)).assign(d1);
          });
        };
        If(isN, () => emit(instBufs[0]!, 1, RING_CAPS[0])).Else(() => {
          If(isM, () => emit(instBufs[1]!, 6, RING_CAPS[1])).Else(() =>
            emit(instBufs[2]!, 11, RING_CAPS[2]),
          );
        });
      });
    });
  })().compute(TOTAL_THREADS, [WORKGROUP_SIZE]);
}

export class WildflowerSystem {
  readonly group = new THREE.Group();
  private readonly instanceBuffers = RING_CAPS.map(
    (cap) => new THREE.StorageBufferAttribute(new Float32Array(cap * 8), 4),
  );
  private readonly indirectAttr = new THREE.IndirectStorageBufferAttribute(new Uint32Array(15), 1);
  private readonly textures: THREE.DataTexture[];
  private readonly texNodes: TexVec4[];
  private readonly uDomain = tsl.uniform(new THREE.Vector4(-800, -800, 1600, 1600));
  private readonly uGrid = tsl.uniform(new THREE.Vector4(513, 513, 512, 0));
  private readonly uCam = tsl.uniform(new THREE.Vector4(0, 0, 0, WILDFLOWER_MAX_DISTANCE_M));
  private readonly uFocusTrack = tsl.uniform(new THREE.Vector4(0, 0, 0, 0));
  private hasPrevFocus = false;
  private readonly uDensity = tsl.uniform(new THREE.Vector4(1.0, 1.0, 1.0, 1.0));
  private readonly uPlanes = Array.from({ length: 6 }, () =>
    tsl.uniform(new THREE.Vector4(0, 1, 0, 1000)),
  );
  private readonly resetCompute: THREE.ComputeNode;
  private readonly scatterCompute: THREE.ComputeNode;
  private readonly frustum = new THREE.Frustum();
  private readonly projScreen = new THREE.Matrix4();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: SparseFoliageNodeMaterial[] = [];
  private readonly meshes: THREE.Mesh[] = [];
  private assetsReady = false;
  private terrainReady = false;
  private disposed = false;

  constructor() {
    this.group.name = 'WildflowerColonySystem';
    this.group.visible = false;
    const u8Fmt = [THREE.RGBAFormat, THREE.UnsignedByteType] as const;
    this.textures = [
      makeFieldTex(new Float32Array([0]), 1, 1, THREE.RedFormat, THREE.FloatType),
      makeFieldTex(new Float32Array([0, 1, 0, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType),
      makeFieldTex(new Uint8Array([255, 0, 0, 0]), 1, 1, ...u8Fmt),
      makeFieldTex(new Uint8Array([0, 200, 0, 0]), 1, 1, ...u8Fmt),
      makeFieldTex(new Uint8Array([128, 128, 0, 255]), 1, 1, ...u8Fmt),
    ];
    this.texNodes = this.textures.map((t) => tsl.texture<'vec4'>(t));
    const indAtom = tsl.storage<'uint'>(this.indirectAttr, 'uint', 15).toAtomic();
    const instBufs = this.instanceBuffers.map((b) => tsl.storage<'vec4'>(b, 'vec4', b.count));
    this.resetCompute = tsl
      .Fn(() => {
        tsl.atomicStore(indAtom.element(1), tsl.uint(0));
        tsl.atomicStore(indAtom.element(6), tsl.uint(0));
        tsl.atomicStore(indAtom.element(11), tsl.uint(0));
      })()
      .compute(1, [1]);
    this.scatterCompute = buildWildflowerScatterCompute(
      this.texNodes,
      [this.uDomain, this.uGrid, this.uCam, this.uDensity],
      this.uPlanes,
      indAtom,
      instBufs,
    );
  }

  initAssets(
    albedoTex: THREE.Texture,
    normRoughTex: THREE.Texture,
    nearGeos: readonly THREE.BufferGeometry[],
    midGeos: readonly THREE.BufferGeometry[],
    uWind: THREE.UniformNode<'vec4', THREE.Vector4>,
    uTime: THREE.UniformNode<'float', number>,
    uPrevTime: THREE.UniformNode<'float', number>,
  ): void {
    if (this.disposed || this.assetsReady || nearGeos.length === 0 || midGeos.length === 0) return;
    const g = (arr: readonly THREE.BufferGeometry[], idx: number) => arr[idx % arr.length]!;
    const s = (geo: THREE.BufferGeometry, slot: 0 | 1 | 2 | 3): WildflowerStemSlot => ({
      geo,
      slot,
    });
    const clusters = [
      buildWildflowerClusterGeometry(
        [s(g(nearGeos, 0), 0), s(g(midGeos, 3), 2), s(g(midGeos, 1), 1), s(g(midGeos, 5), 3)],
        0.115,
      ),
      buildWildflowerClusterGeometry(
        [s(g(midGeos, 0), 0), s(g(midGeos, 3), 2), s(g(midGeos, 1), 1), s(g(midGeos, 5), 3)],
        0.115,
      ),
      buildWildflowerClusterGeometry([s(g(midGeos, 0), 0), s(g(midGeos, 3), 2)], 0.115),
    ];
    const indArr = this.indirectAttr.array as Uint32Array;
    for (let i = 0; i < 3; i++) {
      const geo = clusters[i]!;
      indArr[i * 5] = geo.getIndex()?.count ?? 0;
      geo.setIndirect(this.indirectAttr, i * 20);
      const mat = createWildflowerClusterMaterial(
        albedoTex,
        normRoughTex,
        this.instanceBuffers[i]!,
        i,
        uWind,
        uTime,
        uPrevTime,
        this.uFocusTrack,
      );
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `wildflower_colony_lod_${i}`;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.geometries.push(geo);
      this.materials.push(mat);
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
    this.indirectAttr.needsUpdate = true;
    this.assetsReady = true;
  }

  applyTerrainData(data: GrassTerrainInput): void {
    if (this.disposed) return;
    const {
      originX: ox,
      originZ: oz,
      extentX: ex,
      extentZ: ez,
      samplesX: sx,
      samplesZ: sz,
    } = data.domain;
    this.uDomain.value.set(ox, oz, ex, ez);
    this.uGrid.value.set(sx, sz, sx - 1, 0);
    const n = sx * sz;
    const [norm4, eco4] = [new Float32Array(n * 4), new Uint8Array(n * 4)];
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      norm4.set(
        [data.normals513[k] ?? 0, data.normals513[k + 1] ?? 1, data.normals513[k + 2] ?? 0, 1],
        i * 4,
      );
      eco4.set(
        [data.moisture513[i] ?? 128, data.exposure513[i] ?? 128, data.gameplayMask513[i] ?? 0, 255],
        i * 4,
      );
    }
    const u8 = [THREE.RGBAFormat, THREE.UnsignedByteType] as const;
    const next = [
      makeFieldTex(new Float32Array(data.heights513), sx, sz, THREE.RedFormat, THREE.FloatType),
      makeFieldTex(norm4, sx, sz, THREE.RGBAFormat, THREE.FloatType),
      makeFieldTex(new Uint8Array(data.semantic513), sx, sz, ...u8),
      makeFieldTex(new Uint8Array(data.vegMacro513), sx, sz, ...u8),
      makeFieldTex(eco4, sx, sz, ...u8),
    ];
    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i]!.dispose();
      this.textures[i] = next[i]!;
      this.texNodes[i]!.value = next[i]!;
    }
    this.terrainReady = true;
  }

  update(
    renderer: THREE.WebGPURenderer,
    camera: THREE.Camera,
    policy: ResolvedQualityPolicy,
    focusPosition?: readonly [number, number, number] | null,
  ): void {
    if (this.disposed) return;
    const active = policy.grass.enabled && this.assetsReady && this.terrainReady;
    this.group.visible = active;
    if (!active) return;
    this.uDensity.value.x = Math.min(1.0, policy.grass.densityScale * 1.05);
    const maxDist = Math.min(WILDFLOWER_MAX_DISTANCE_M, policy.grass.cullDistanceM * 0.72);
    const fx = focusPosition ? focusPosition[0] : camera.position.x;
    const fy = focusPosition ? focusPosition[1] : camera.position.y;
    const fz = focusPosition ? focusPosition[2] : camera.position.z;
    const prevFx = this.hasPrevFocus ? this.uFocusTrack.value.x : fx;
    const prevFz = this.hasPrevFocus ? this.uFocusTrack.value.y : fz;
    this.uFocusTrack.value.set(fx, fz, prevFx, prevFz);
    this.hasPrevFocus = true;
    this.uCam.value.set(fx, fy, fz, maxDist);
    camera.updateMatrixWorld();
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    for (let i = 0; i < 6; i++) {
      const pl = this.frustum.planes[i]!;
      this.uPlanes[i]!.value.set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant);
    }
    renderer.compute(this.resetCompute);
    renderer.compute(this.scatterCompute);
  }

  getCandidateCount = (): number => (this.group.visible ? TOTAL_THREADS : 0);

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetCompute.dispose();
    this.scatterCompute.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    for (const mesh of this.meshes) this.group.remove(mesh);
  }
}

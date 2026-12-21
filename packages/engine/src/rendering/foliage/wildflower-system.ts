import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';
import { shouldAvoidIndirectDraws } from '../gpu-diagnostics';
import type { ResolvedQualityPolicy } from '../quality';
import {
  buildFoliageFieldTextures,
  buildWildflowerClusterGeometry,
  createPlaceholderFoliageTextures,
  toInstancedGeometry,
  updateDirectRingBatches,
  type FoliageFieldTextureTuple,
  type WildflowerStemSlot,
} from './foliage-direct-instancing';
import {
  DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY,
  configureFoliageTextureAnisotropy,
} from './foliage-specular-aa';
import type { GrassTerrainInput } from './grass-compute';
import {
  createWildflowerClusterMaterial,
  type SparseFoliageNodeMaterial,
} from './sparse-foliage-material';

export { buildWildflowerClusterGeometry, type WildflowerStemSlot };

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
type TexNodeTuple = [TexVec4, TexVec4, TexVec4, TexVec4, TexVec4];
type PlaneUniformTuple = [UniformV4, UniformV4, UniformV4, UniformV4, UniformV4, UniformV4];

function makePlaneUniform(): UniformV4 {
  return tsl.uniform(new THREE.Vector4(0, 1, 0, 1000));
}

function pickWrappedGeometry(
  geometries: readonly THREE.BufferGeometry[],
  index: number,
): THREE.BufferGeometry {
  const picked = geometries[index % geometries.length];
  if (!picked) {
    throw new Error('Wildflower stem geometry list cannot be empty');
  }
  return picked;
}

function makeWildflowerStemSlot(
  geo: THREE.BufferGeometry,
  slot: 0 | 1 | 2 | 3,
): WildflowerStemSlot {
  return { geo, slot };
}

function buildWildflowerScatterCompute(
  texNodes: readonly [TexVec4, TexVec4, TexVec4, TexVec4, TexVec4],
  u: readonly [UniformV4, UniformV4, UniformV4, UniformV4],
  uPlanes: readonly [UniformV4, UniformV4, UniformV4, UniformV4, UniformV4, UniformV4],
  indAtom: StorageU32,
  instBufs: readonly [StorageV4, StorageV4, StorageV4],
): THREE.ComputeNode {
  const [hTex, nTex, sTex, vTex, eTex] = texNodes;
  const [uDom, uGrid, uCam, uDen] = u;
  const [p0, p1, p2, p3, p4, p5] = uPlanes;
  const [nearBuf, midBuf, farBuf] = instBufs;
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
    const nestedGridStride = sel(isN, F(1.0), sel(isM, F(2.0), F(4.0)));
    const cellStep = F(BASE_SPACING_M).mul(nestedGridStride);
    const halfS = F(side).mul(0.5);
    const gx = flr(uCam.x.div(cellStep))
      .add(F(lid.mod(side)).sub(halfS))
      .mul(nestedGridStride);
    const gz = flr(uCam.z.div(cellStep))
      .add(F(lid.div(side)).sub(halfS))
      .mul(nestedGridStride);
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
      const heightWater = sampleBi(hTex, xz);
      const wy = heightWater.r;
      const aboveWaterM = wy.sub(heightWater.g);
      const dryShoreOk = aboveWaterM.greaterThanEqual(0.08);
      const shoreHeightTaper = mix(F(0.35), F(1.0), sst(F(0.08), F(0.65), aboveWaterM));
      const norm = nrm(sampleBi(nTex, xz).xyz);
      const [sem, veg, eco] = [sampleBi(sTex, xz), sampleBi(vTex, xz), sampleBi(eTex, xz)];

      const slopeW = sst(F(0.66), F(0.84), norm.y);
      const grassW = sst(F(0.14), F(0.45), sem.r).mul(sst(F(0.02), F(0.25), veg.g));
      const roadW = F(1.0).sub(sst(F(0.02), F(0.32), max(veg.a, eco.b)));
      const canopyW = F(1.0).sub(veg.b.mul(0.42));

      const domainWarpX = wx.add(sin(wz.mul(0.09)).mul(5.5));
      const domainWarpZ = wz.add(cos(wx.mul(0.085)).mul(5.5));
      const driftA = sin(domainWarpX.mul(0.115).add(0.9)).mul(cos(domainWarpZ.mul(0.105).add(0.5)));
      const driftB = sin(domainWarpX.mul(0.27).sub(domainWarpZ.mul(0.21)).add(0.4));
      const worldLockedColonyField = driftA.mul(0.58).add(driftB.mul(0.42));
      const colonyW = mix(F(0.16), F(0.94), sst(F(-0.2), F(0.32), worldLockedColonyField));

      const staticProb = sel(
        dryShoreOk,
        clp(uDen.x.mul(slopeW).mul(grassW).mul(roadW).mul(canopyW).mul(colonyW), 0.0, 1.0),
        F(0.0),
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
      let vis = dot(p0.xyz, sc).add(p0.w).greaterThanEqual(F(-1.6));
      for (const pl of [p1, p2, p3, p4, p5]) {
        vis = vis.and(dot(pl.xyz, sc).add(pl.w).greaterThanEqual(F(-1.6)));
      }

      If(u01(h2).lessThan(staticProb).and(subSink.greaterThan(0.02)).and(vis), () => {
        const sv = u01(h0.bitXor(h3));
        const yaw = u01(h3).mul(Math.PI * 2);
        const continuousDistanceWidthBoost = F(1.0)
          .add(sst(F(12.5), F(19.0), dist).mul(0.32))
          .add(sst(F(34.0), F(44.0), dist).mul(0.36))
          .add(sst(F(44.0), maxD, dist).mul(0.24));
        const colonyPeak = mix(F(0.9), F(1.12), sst(F(-0.1), F(0.45), worldLockedColonyField));
        const sXZ = F(1.88)
          .add(sv.mul(0.62))
          .mul(continuousDistanceWidthBoost)
          .mul(colonyPeak)
          .mul(subSink);
        const sY = F(2.65).add(sv.mul(0.88)).mul(colonyPeak).mul(subSink).mul(shoreHeightTaper);
        const subGrassTuckDrop = F(1.0).sub(subSink).mul(0.26);

        const spA = sin(domainWarpX.mul(0.11).sub(domainWarpZ.mul(0.085)).add(1.1));
        const spB = cos(domainWarpX.mul(0.075).add(domainWarpZ.mul(0.125)).sub(0.6));
        const rawSp = sst(F(-0.62), F(0.62), spA.mul(0.55).add(spB.mul(0.45)));
        const palette = clp(rawSp.add(u01(h1.bitXor(h2)).sub(0.5).mul(0.22)), 0.0, 0.999);
        const phase = u01(h2.bitXor(h3)).mul(Math.PI * 2);
        const d0 = V4(wx, wy.add(0.055).sub(subGrassTuckDrop), wz, yaw);
        const d1 = V4(sXZ, sY, palette, phase);

        const emit = (buf: StorageV4, indIdx: number, cap: number) => {
          const slot = atomicAdd(indAtom.element(indIdx), U(1));
          If(slot.lessThan(U(cap)), () => {
            const b = slot.mul(2);
            buf.element(b).assign(d0);
            buf.element(b.add(1)).assign(d1);
          });
        };
        If(isN, () => emit(nearBuf, 1, RING_CAPS[0])).Else(() => {
          If(isM, () => emit(midBuf, 6, RING_CAPS[1])).Else(() => emit(farBuf, 11, RING_CAPS[2]));
        });
      });
    });
  })().compute(TOTAL_THREADS, [WORKGROUP_SIZE]);
}

export class WildflowerSystem {
  readonly group = new THREE.Group();
  readonly avoidIndirect: boolean;
  private readonly instanceBuffers: [
    THREE.StorageBufferAttribute,
    THREE.StorageBufferAttribute,
    THREE.StorageBufferAttribute,
  ] = [
    new THREE.StorageBufferAttribute(new Float32Array(RING_CAPS[0] * 8), 4),
    new THREE.StorageBufferAttribute(new Float32Array(RING_CAPS[1] * 8), 4),
    new THREE.StorageBufferAttribute(new Float32Array(RING_CAPS[2] * 8), 4),
  ];
  private readonly countStorage: THREE.StorageBufferAttribute;
  private readonly instancedGeos: THREE.InstancedBufferGeometry[] = [];
  private readonly textures: FoliageFieldTextureTuple;
  private readonly texNodes: TexNodeTuple;
  private readonly uDomain = tsl.uniform(new THREE.Vector4(-800, -800, 1600, 1600));
  private readonly uGrid = tsl.uniform(new THREE.Vector4(513, 513, 512, 0));
  private readonly uCam = tsl.uniform(new THREE.Vector4(0, 0, 0, WILDFLOWER_MAX_DISTANCE_M));
  private readonly uFocusTrack = tsl.uniform(new THREE.Vector4(0, 0, 0, 0));
  private hasPrevFocus = false;
  private readonly uDensity = tsl.uniform(new THREE.Vector4(1.0, 1.0, 1.0, 1.0));
  private readonly uPlanes: PlaneUniformTuple = [
    makePlaneUniform(),
    makePlaneUniform(),
    makePlaneUniform(),
    makePlaneUniform(),
    makePlaneUniform(),
    makePlaneUniform(),
  ];
  private readonly resetCompute: THREE.ComputeNode;
  private readonly scatterCompute: THREE.ComputeNode;
  private readonly frustum = new THREE.Frustum();
  private readonly projScreen = new THREE.Matrix4();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: SparseFoliageNodeMaterial[] = [];
  private readonly meshes: THREE.Mesh[] = [];
  private terrainMinY = -50;
  private terrainMaxY = 250;
  private assetsReady = false;
  private terrainReady = false;
  private terrainRevision = 0;
  private lastScatterSignature = '';
  private disposed = false;

  constructor(options?: { avoidIndirect?: boolean | undefined }) {
    this.group.name = 'WildflowerColonySystem';
    this.group.visible = false;
    this.avoidIndirect = options?.avoidIndirect ?? shouldAvoidIndirectDraws();
    this.countStorage = this.avoidIndirect
      ? new THREE.StorageBufferAttribute(new Uint32Array(15), 1)
      : new THREE.IndirectStorageBufferAttribute(new Uint32Array(15), 1);
    this.textures = createPlaceholderFoliageTextures(200);
    this.texNodes = [
      tsl.texture<'vec4'>(this.textures[0]),
      tsl.texture<'vec4'>(this.textures[1]),
      tsl.texture<'vec4'>(this.textures[2]),
      tsl.texture<'vec4'>(this.textures[3]),
      tsl.texture<'vec4'>(this.textures[4]),
    ];
    const indAtom = tsl.storage<'uint'>(this.countStorage, 'uint', 15).toAtomic();
    const instBufs: [StorageV4, StorageV4, StorageV4] = [
      tsl.storage<'vec4'>(this.instanceBuffers[0], 'vec4', this.instanceBuffers[0].count),
      tsl.storage<'vec4'>(this.instanceBuffers[1], 'vec4', this.instanceBuffers[1].count),
      tsl.storage<'vec4'>(this.instanceBuffers[2], 'vec4', this.instanceBuffers[2].count),
    ];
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
    configureFoliageTextureAnisotropy(albedoTex, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
    configureFoliageTextureAnisotropy(normRoughTex, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
    const clusters: readonly [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry] = [
      buildWildflowerClusterGeometry(
        [
          makeWildflowerStemSlot(pickWrappedGeometry(nearGeos, 0), 0),
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 3), 2),
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 1), 1),
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 5), 3),
        ],
        0.115,
      ),
      buildWildflowerClusterGeometry(
        [
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 0), 0),
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 3), 2),
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 1), 1),
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 5), 3),
        ],
        0.115,
      ),
      buildWildflowerClusterGeometry(
        [
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 0), 0),
          makeWildflowerStemSlot(pickWrappedGeometry(midGeos, 3), 2),
        ],
        0.115,
      ),
    ];
    const indArr = this.countStorage.array as Uint32Array;
    for (const i of [0, 1, 2] as const) {
      const baseGeo = clusters[i];
      this.geometries.push(baseGeo);
      indArr[i * 5] = baseGeo.getIndex()?.count ?? 0;
      let geo: THREE.BufferGeometry;
      if (this.avoidIndirect) {
        const instGeo = toInstancedGeometry(baseGeo);
        this.instancedGeos.push(instGeo);
        this.geometries.push(instGeo);
        geo = instGeo;
      } else {
        baseGeo.setIndirect(this.countStorage as THREE.IndirectStorageBufferAttribute, i * 20);
        geo = baseGeo;
      }
      const mat = createWildflowerClusterMaterial(
        albedoTex,
        normRoughTex,
        this.instanceBuffers[i],
        i,
        uWind,
        uTime,
        uPrevTime,
        this.uFocusTrack,
        this.avoidIndirect ? { storage: this.countStorage, index: i * 5 + 1 } : undefined,
      );
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `wildflower_colony_lod_${i}`;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.materials.push(mat);
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
    this.countStorage.needsUpdate = true;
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
    const { textures: next, minY, maxY } = buildFoliageFieldTextures(data);
    this.terrainMinY = minY;
    this.terrainMaxY = maxY;
    for (const i of [0, 1, 2, 3, 4] as const) {
      this.textures[i].dispose();
      this.textures[i] = next[i];
      this.texNodes[i].value = next[i];
    }
    this.terrainReady = true;
    this.terrainRevision++;
    this.lastScatterSignature = '';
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
    for (const i of [0, 1, 2, 3, 4, 5] as const) {
      const pl = this.frustum.planes[i];
      if (pl) {
        this.uPlanes[i].value.set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant);
      }
    }
    if (this.avoidIndirect) {
      updateDirectRingBatches({
        instancedGeos: this.instancedGeos,
        meshes: this.meshes,
        rings: [
          [0, Math.min(19.0, maxDist), BASE_SPACING_M, 1.6, RING_CAPS[0]],
          [19.0, Math.min(44.0, maxDist), BASE_SPACING_M * 2, 1.6, RING_CAPS[1]],
          [44.0, maxDist, BASE_SPACING_M * 4, 1.6, RING_CAPS[2]],
        ],
        focusX: fx,
        focusZ: fz,
        yMin: this.terrainMinY + 0.65,
        yMax: this.terrainMaxY + 0.65,
        domain: this.uDomain.value,
        domainPad: 5.0,
        planes: this.frustum.planes,
      });
    }
    const scatterSignature = [
      this.terrainRevision,
      fx.toFixed(4),
      fy.toFixed(4),
      fz.toFixed(4),
      maxDist.toFixed(3),
      this.uDensity.value.x.toFixed(4),
      ...this.uPlanes.map(
        (plane) =>
          `${plane.value.x.toFixed(5)},${plane.value.y.toFixed(5)},${plane.value.z.toFixed(5)},${plane.value.w.toFixed(3)}`,
      ),
    ].join('|');
    if (scatterSignature !== this.lastScatterSignature) {
      this.lastScatterSignature = scatterSignature;
      void renderer.compute(this.resetCompute);
      void renderer.compute(this.scatterCompute);
    }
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

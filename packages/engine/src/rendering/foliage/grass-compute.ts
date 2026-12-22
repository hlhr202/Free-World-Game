import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { VegetationProfile } from '@free-world/shared';
import { shouldAvoidIndirectDraws } from '../gpu-diagnostics';
import type { ResolvedQualityPolicy } from '../quality';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';
import {
  buildFoliageFieldTextures,
  createPlaceholderFoliageTextures,
  toInstancedGeometry,
  updateDirectRingBatches,
  type FoliageFieldTextureTuple,
  type FoliageTerrainFieldInput,
} from './foliage-direct-instancing';
import {
  MEADOW_VARIANT_COUNT,
  buildGrassTemplateBank,
  type GrassTemplateBank,
} from './meadow-tuft-geo';
import {
  createGrassMaterial,
  createGrassSharedUniformState,
  type ActorContactProvider,
  type CloudShadowNodeInput,
  type GrassMaterialHandle,
} from './grass-material';

export const GRASS_WORKGROUP_SIZE = 64;
export const GRASS_INSTANCE_STRIDE_FLOATS = 16;
export const GRASS_MAX_CULL_DISTANCE_M = 144.0;
const BASE_SPACING_M = 0.31;
const [NEAR_SIDE, MID_SIDE, FAR_SIDE] = [148, 184, 224] as const;
const [NEAR_COUNT, MID_COUNT, FAR_COUNT] = [
  NEAR_SIDE * NEAR_SIDE,
  MID_SIDE * MID_SIDE,
  FAR_SIDE * FAR_SIDE,
] as const;
const TOTAL_CANDIDATES = NEAR_COUNT + MID_COUNT + FAR_COUNT;
const BUCKET_CAPS = [24576, 40960, 40960] as const;

export interface GrassSystemDiagnostics {
  enabled: boolean;
  terrainReady: boolean;
  candidateThreads: number;
  nearCapacity: number;
  midCapacity: number;
  farCapacity: number;
  densityScale: number;
  cullDistanceM: number;
  directInstancing?: boolean | undefined;
}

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

function buildScatterCompute(
  texNodes: readonly [TexVec4, TexVec4, TexVec4, TexVec4, TexVec4],
  u: readonly [UniformV4, UniformV4, UniformV4, UniformV4, UniformV4],
  uPlanes: readonly [UniformV4, UniformV4, UniformV4, UniformV4, UniformV4, UniformV4],
  indAtom: StorageU32,
  instBufs: readonly [StorageV4, StorageV4, StorageV4],
): THREE.ComputeNode {
  const [hTex, nTex, sTex, vTex, eTex] = texNodes;
  const [uDom, uGrid, uCam, uDen, uEco] = u;
  const [p0, p1, p2, p3, p4, p5] = uPlanes;
  const [nearBuf, midBuf, farBuf] = instBufs;
  const { Fn, If, atomicAdd, clamp: clp, cos, cross, dot, float: F, floor: flr } = tsl;
  const { fract: frc, int: I, instanceIndex: tid, ivec2, max, mix, normalize: nrm } = tsl;
  const { select: sel, sin, sqrt, textureLoad, uint: U, vec2: V2, vec3: V3, vec4: V4 } = tsl;
  const hash32 = Fn(([cx, cz, salt]: [NF, NF, NU]): NU => {
    let h = U(cx.add(32768.0))
      .mul(U(0x85ebca6b))
      .bitXor(U(cz.add(32768.0)).mul(U(0xc2b2ae35)))
      .bitXor(salt.mul(U(0x27d4eb2f)));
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
    const isN = tid.lessThan(U(NEAR_COUNT));
    const isM = tid.greaterThanEqual(U(NEAR_COUNT)).and(tid.lessThan(U(NEAR_COUNT + MID_COUNT)));
    const lid = sel(isN, tid, sel(isM, tid.sub(U(NEAR_COUNT)), tid.sub(U(NEAR_COUNT + MID_COUNT))));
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
      hash32(gx, gz, U(1)),
      hash32(gx, gz, U(2)),
      hash32(gx, gz, U(3)),
      hash32(gx, gz, U(4)),
    ];
    const [wx, wz] = [
      gx.add(0.15).add(u01(h0).mul(0.7)).mul(BASE_SPACING_M),
      gz.add(0.15).add(u01(h1).mul(0.7)).mul(BASE_SPACING_M),
    ];
    const dist = sqrt(wx.sub(uCam.x).pow(2).add(wz.sub(uCam.z).pow(2)));
    const maxD = tsl.min(uCam.w, F(134.0));
    const ringOk = sel(
      isN,
      dist.lessThan(21.0),
      sel(
        isM,
        dist.greaterThanEqual(21.0).and(dist.lessThan(54.0)),
        dist.greaterThanEqual(54.0).and(dist.lessThanEqual(maxD)),
      ),
    );
    const inDom = wx
      .greaterThanEqual(uDom.x.add(4.0))
      .and(wx.lessThanEqual(uDom.x.add(uDom.z).sub(4.0)))
      .and(wz.greaterThanEqual(uDom.y.add(4.0)))
      .and(wz.lessThanEqual(uDom.y.add(uDom.w).sub(4.0)));

    If(ringOk.and(inDom), () => {
      const xz = V2(wx, wz);
      const heightWater = sampleBi(hTex, xz);
      const wy = heightWater.r;
      const waterY = heightWater.g;
      const aboveWaterM = wy.sub(waterY);
      const dryShoreOk = aboveWaterM.greaterThanEqual(0.08);
      const shoreHeightTaper = mix(F(0.35), F(1.0), tsl.smoothstep(F(0.08), F(0.65), aboveWaterM));
      const norm = nrm(sampleBi(nTex, xz).xyz);
      const [sem, veg, eco] = [sampleBi(sTex, xz), sampleBi(vTex, xz), sampleBi(eTex, xz)];
      const slopeFade = tsl.smoothstep(uDen.w.sub(0.08), uDen.w.add(0.14), norm.y);
      const semFade = tsl.smoothstep(F(0.03), F(0.24), sem.r);
      const roadFade = F(1.0).sub(tsl.smoothstep(F(0.02), F(0.38), max(veg.a, eco.b)));
      const moistFade = tsl
        .smoothstep(uEco.x.sub(0.06), uEco.x.add(0.08), eco.r)
        .mul(F(1.0).sub(tsl.smoothstep(uEco.y.sub(0.08), uEco.y.add(0.06), eco.r)));
      const expFade = F(1.0).sub(tsl.smoothstep(uEco.w.sub(0.12), uEco.w.add(0.05), eco.g));
      const ecoWeight = slopeFade.mul(semFade).mul(roadFade).mul(moistFade).mul(expFade);
      const ecoOk = ecoWeight.greaterThan(0.005).and(veg.g.greaterThan(0.01)).and(dryShoreOk);
      const understory = tsl.smoothstep(F(0.08), F(0.86), veg.r);
      const worldLockedSurvivalProb = sel(
        dryShoreOk,
        clp(
          uDen.x
            .mul(max(veg.g, F(0.65)))
            .mul(ecoWeight)
            .mul(F(1.0).sub(veg.b.mul(0.5)))
            .mul(F(1.0).sub(understory.mul(0.48))),
          0.0,
          1.0,
        ),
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
      const sink0 = sel(is2x, F(1.0), F(1.0).sub(tsl.smoothstep(F(14.5), F(21.0), dist)));
      const sink1 = sel(is4x, F(1.0), F(1.0).sub(tsl.smoothstep(F(43.0), F(54.0), dist)));
      const sink2 = F(1.0).sub(tsl.smoothstep(max(F(78.0), maxD.mul(0.72)), maxD, dist));
      const subSink = sel(isN, sink0, sel(isM, sink1, sink2));

      const sc = V3(wx, wy.add(0.45), wz);
      const rad = sel(isN, F(1.1), sel(isM, F(1.8), F(2.5)));
      let vis = dot(p0.xyz, sc).add(p0.w).greaterThanEqual(rad.negate());
      for (const pl of [p1, p2, p3, p4, p5]) {
        vis = vis.and(dot(pl.xyz, sc).add(pl.w).greaterThanEqual(rad.negate()));
      }

      If(
        ecoOk
          .and(u01(h2).lessThan(worldLockedSurvivalProb))
          .and(subSink.greaterThan(0.015))
          .and(vis),
        () => {
          const combingWaveA = sin(wx.mul(0.085).add(wz.mul(0.065)));
          const combingWaveB = cos(wx.mul(0.048).sub(wz.mul(0.078)));
          const combedFlowYaw = F(0.66).add(combingWaveA.mul(0.36)).add(combingWaveB.mul(0.28));
          const yaw = combedFlowYaw.add(u01(h3).sub(0.5).mul(1.32));
          const [cy, sy, sv] = [cos(yaw), sin(yaw), u01(h0.bitXor(h3))];
          const continuousOpticalWidthBoost = F(0.94)
            .add(tsl.smoothstep(F(13.5), F(21.0), dist).mul(0.84))
            .add(tsl.smoothstep(F(42.0), F(54.0), dist).mul(1.26))
            .add(tsl.smoothstep(F(54.0), maxD, dist).mul(0.48));
          const hDist = F(1.0).add(tsl.smoothstep(F(14.0), F(48.0), dist).mul(0.08));
          const sXZ = max(
            uDen.y
              .mul(F(0.86).add(sv.mul(0.22)))
              .mul(continuousOpticalWidthBoost)
              .mul(subSink),
            F(0.002),
          );
          const sY = max(
            uDen.z
              .mul(F(1.95).add(sv.mul(0.85)))
              .mul(hDist)
              .mul(subSink)
              .mul(shoreHeightTaper)
              .mul(F(1).sub(veg.b.mul(0.29)))
              .mul(F(1).sub(understory.mul(0.44))),
            F(0.002),
          );
          const rX = V3(cy, F(0.0), sy);
          const tiltX = nrm(rX.sub(norm.mul(dot(rX, norm))));
          const tiltZ = nrm(cross(tiltX, norm));
          const [bx, bz] = [tiltX.mul(sXZ), tiltZ.mul(sXZ)];
          const lhx = cy.mul(0.14).sub(norm.x.mul(0.12));
          const lhz = sy.mul(0.14).sub(norm.z.mul(0.12));
          const ldot = lhx.mul(norm.x).add(lhz.mul(norm.z));
          const rawSh = V3(
            lhx.sub(norm.x.mul(ldot)),
            norm.y.negate().mul(ldot),
            lhz.sub(norm.z.mul(ldot)),
          );
          const sLen = sqrt(dot(rawSh, rawSh));
          const maxCombingShear = F(0.22);
          const shear = rawSh.mul(
            sel(sLen.greaterThan(maxCombingShear), maxCombingShear.div(max(sLen, 1e-6)), F(1.0)),
          );
          const [kx, kz] = [dot(shear, tiltX).mul(sY).div(sXZ), dot(shear, tiltZ).mul(sY).div(sXZ)];
          const shY = norm.mul(sY).add(bx.mul(kx)).add(bz.mul(kz));
          const ratio = sXZ.div(sY);
          const [m0, m1, m2] = [
            V4(bx.x, shY.x, bz.x, wx),
            V4(bx.y, shY.y, bz.y, wy),
            V4(bx.z, shY.z, bz.z, wz),
          ];
          const meta = V4(
            ratio.mul(ratio),
            kx,
            kz,
            F(h1.mod(U(MEADOW_VARIANT_COUNT))).add(u01(h2.bitXor(h1)).mul(0.95)),
          );

          const writeTo = (buf: StorageV4, offIdx: number, cap: number) => {
            const slot = atomicAdd(indAtom.element(offIdx), U(1));
            If(slot.lessThan(U(cap)), () => {
              const b = slot.mul(4);
              buf.element(b).assign(m0);
              buf.element(b.add(1)).assign(m1);
              buf.element(b.add(2)).assign(m2);
              buf.element(b.add(3)).assign(meta);
            });
          };
          If(isN, () => writeTo(nearBuf, 1, BUCKET_CAPS[0])).Else(() => {
            If(isM, () => writeTo(midBuf, 6, BUCKET_CAPS[1])).Else(() =>
              writeTo(farBuf, 11, BUCKET_CAPS[2]),
            );
          });
        },
      );
    });
  })().compute(TOTAL_CANDIDATES, [GRASS_WORKGROUP_SIZE]);
}

export class GrassSystem {
  readonly group = new THREE.Group();
  readonly avoidIndirect: boolean;
  private readonly templateBanks: [GrassTemplateBank, GrassTemplateBank, GrassTemplateBank];
  private readonly instanceBuffers: [
    THREE.StorageBufferAttribute,
    THREE.StorageBufferAttribute,
    THREE.StorageBufferAttribute,
  ];
  private readonly countStorage: THREE.StorageBufferAttribute;
  private readonly instancedGeos: THREE.InstancedBufferGeometry[] = [];
  private readonly materials: [GrassMaterialHandle, GrassMaterialHandle, GrassMaterialHandle];
  private readonly meshes: THREE.Mesh[] = [];
  private readonly textures: FoliageFieldTextureTuple;
  private readonly texNodes: TexNodeTuple;
  private readonly uDomain = tsl.uniform(new THREE.Vector4(-800, -800, 1600, 1600));
  private readonly uGridMeta = tsl.uniform(new THREE.Vector4(513, 513, 512, 0));
  private readonly uCamParams = tsl.uniform(new THREE.Vector4(0, 0, 0, GRASS_MAX_CULL_DISTANCE_M));
  private readonly uDensityParams = tsl.uniform(new THREE.Vector4(1.0, 1.48, 1.0, 0.573576));
  private readonly uEcologyBounds = tsl.uniform(new THREE.Vector4(0.12, 0.92, 0.0, 0.88));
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
  private readonly projScreenMatrix = new THREE.Matrix4();
  private terrainMinY = -50;
  private terrainMaxY = 250;
  private terrainReady = false;
  private terrainRevision = 0;
  private readonly lastScatterState = new Float64Array(36).fill(Number.NaN);
  private lastDensityScale = 1.0;
  private lastCullDist = GRASS_MAX_CULL_DISTANCE_M;
  private disposed = false;

  constructor(options?: { avoidIndirect?: boolean | undefined }) {
    this.group.name = 'DenseGrassSystem';
    this.group.matrixAutoUpdate = false;
    this.avoidIndirect = options?.avoidIndirect ?? shouldAvoidIndirectDraws();
    this.templateBanks = [
      buildGrassTemplateBank(0),
      buildGrassTemplateBank(1),
      buildGrassTemplateBank(2),
    ];
    this.instanceBuffers = [
      new THREE.StorageBufferAttribute(new Float32Array(BUCKET_CAPS[0] * 16), 4),
      new THREE.StorageBufferAttribute(new Float32Array(BUCKET_CAPS[1] * 16), 4),
      new THREE.StorageBufferAttribute(new Float32Array(BUCKET_CAPS[2] * 16), 4),
    ];
    const initialCounts = new Uint32Array(
      this.templateBanks.flatMap((b) => [b.indexCount, 0, 0, 0, 0]),
    );
    this.countStorage = this.avoidIndirect
      ? new THREE.StorageBufferAttribute(initialCounts, 1)
      : new THREE.IndirectStorageBufferAttribute(initialCounts, 1);
    const sharedState = createGrassSharedUniformState();
    const makeLodMaterial = (i: 0 | 1 | 2): GrassMaterialHandle =>
      createGrassMaterial({
        templateBank: this.templateBanks[i],
        instanceStorage: this.instanceBuffers[i],
        sharedState,
        activeCountStorage: this.avoidIndirect ? this.countStorage : undefined,
        activeCountIndex: this.avoidIndirect ? i * 5 + 1 : undefined,
      });
    this.materials = [makeLodMaterial(0), makeLodMaterial(1), makeLodMaterial(2)];
    for (const i of [0, 1, 2] as const) {
      const baseGeo = this.templateBanks[i].geometry;
      baseGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2000);
      let geo: THREE.BufferGeometry;
      if (this.avoidIndirect) {
        const instGeo = toInstancedGeometry(baseGeo);
        this.instancedGeos.push(instGeo);
        geo = instGeo;
      } else {
        baseGeo.setIndirect(this.countStorage as THREE.IndirectStorageBufferAttribute, i * 20);
        geo = baseGeo;
      }
      const mesh = new THREE.Mesh(geo, this.materials[i].material);
      mesh.name = `grass_lod_${i}`;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.meshes.push(mesh);
    }
    this.textures = createPlaceholderFoliageTextures(0);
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
    this.scatterCompute = buildScatterCompute(
      this.texNodes,
      [this.uDomain, this.uGridMeta, this.uCamParams, this.uDensityParams, this.uEcologyBounds],
      this.uPlanes,
      indAtom,
      instBufs,
    );
    tagRenderStageResource(this.resetCompute, RENDER_STAGES.grassCullCompute);
    tagRenderStageResource(this.scatterCompute, RENDER_STAGES.grassCullCompute);
  }

  applyTerrainData(data: FoliageTerrainFieldInput) {
    if (this.disposed) throw new Error('草海已释放，无法绑定地形');
    const {
      originX: ox,
      originZ: oz,
      extentX: ex,
      extentZ: ez,
      samplesX: sx,
      samplesZ: sz,
    } = data.domain;
    this.uDomain.value.set(ox, oz, ex, ez);
    this.uGridMeta.value.set(sx, sz, sx - 1, 0);
    const fields = buildFoliageFieldTextures(data);
    const { textures: next, minY, maxY } = fields;
    this.terrainMinY = minY;
    this.terrainMaxY = maxY;
    for (const i of [0, 1, 2, 3, 4] as const) {
      this.textures[i].dispose();
      this.textures[i] = next[i];
      this.texNodes[i].value = next[i];
    }
    this.terrainReady = true;
    this.terrainRevision++;
    this.lastScatterState[0] = Number.NaN;
    return fields;
  }

  applyVegetationProfile(profile: VegetationProfile): void {
    const w = profile.wind;
    for (const mat of this.materials)
      mat.setWind(w.directionDegrees, w.strength, w.gustStrength, w.frequencyHz);
    const dense = profile.dense.layers[0];
    if (dense) {
      const eco = dense.intent.ecology;
      this.uDensityParams.value.set(
        this.lastDensityScale,
        dense.value.bladeSizeScale,
        1.0,
        Math.cos((eco.slopeDegrees[1] * Math.PI) / 180),
      );
      this.uEcologyBounds.value.set(
        eco.moisture[0],
        eco.moisture[1],
        eco.exposure[0],
        eco.exposure[1],
      );
    }
  }

  setContactProvider(provider: ActorContactProvider | null): void {
    this.materials[0].setContactProvider(provider);
  }

  setCloudShadowNode(nodeOrFn: CloudShadowNodeInput): void {
    for (const mat of this.materials) mat.setCloudShadowNode(nodeOrFn);
  }

  update(
    renderer: THREE.WebGPURenderer,
    camera: THREE.Camera,
    policy: ResolvedQualityPolicy,
    elapsedSec: number,
    focusPosition?: readonly [number, number, number] | null,
  ): void {
    if (this.disposed) return;
    this.group.visible = policy.grass.enabled && this.terrainReady;
    if (!this.group.visible) return;
    this.lastDensityScale = policy.grass.densityScale;
    this.lastCullDist = Math.min(GRASS_MAX_CULL_DISTANCE_M, policy.grass.cullDistanceM);
    this.uDensityParams.value.x = this.lastDensityScale;
    const [fx, fy, fz] = focusPosition ?? [camera.position.x, camera.position.y, camera.position.z];
    this.uCamParams.value.set(fx, fy, fz, this.lastCullDist);
    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);
    for (const i of [0, 1, 2, 3, 4, 5] as const) {
      const pl = this.frustum.planes[i];
      if (pl) {
        this.uPlanes[i].value.set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant);
      }
    }
    if (this.avoidIndirect) {
      const maxD = Math.min(this.lastCullDist, 134.0);
      updateDirectRingBatches({
        instancedGeos: this.instancedGeos,
        meshes: this.meshes,
        rings: [
          [0, Math.min(21.0, maxD), BASE_SPACING_M, 1.1, BUCKET_CAPS[0]],
          [21.0, Math.min(54.0, maxD), BASE_SPACING_M * 2, 1.8, BUCKET_CAPS[1]],
          [54.0, maxD, BASE_SPACING_M * 4, 2.5, BUCKET_CAPS[2]],
        ],
        focusX: fx,
        focusZ: fz,
        yMin: this.terrainMinY + 0.45,
        yMax: this.terrainMaxY + 0.45,
        domain: this.uDomain.value,
        domainPad: 4.0,
        planes: this.frustum.planes,
      });
    }
    this.materials[0].update(elapsedSec, fx, fz);
    const prevState = this.lastScatterState;
    let scatterDirty = false;
    const checkSlot = (idx: number, nextVal: number, eps: number): void => {
      const prevVal = prevState[idx] ?? Number.NaN;
      if (!Number.isFinite(prevVal) || Math.abs(prevVal - nextVal) > eps) {
        prevState[idx] = nextVal;
        scatterDirty = true;
      }
    };
    checkSlot(0, this.terrainRevision, 0);
    checkSlot(1, fx, 1e-4);
    checkSlot(2, fy, 1e-4);
    checkSlot(3, fz, 1e-4);
    checkSlot(4, this.lastCullDist, 1e-3);
    checkSlot(5, this.uDensityParams.value.x, 1e-4);
    checkSlot(6, this.uDensityParams.value.y, 1e-4);
    checkSlot(7, this.uDensityParams.value.w, 1e-4);
    checkSlot(8, this.uEcologyBounds.value.x, 1e-4);
    checkSlot(9, this.uEcologyBounds.value.y, 1e-4);
    checkSlot(10, this.uEcologyBounds.value.w, 1e-4);
    for (let i = 0; i < 6; i++) {
      const pv = this.uPlanes[i]?.value;
      if (pv) {
        const base = 11 + i * 4;
        checkSlot(base, pv.x, 1e-5);
        checkSlot(base + 1, pv.y, 1e-5);
        checkSlot(base + 2, pv.z, 1e-5);
        checkSlot(base + 3, pv.w, 1e-3);
      }
    }
    if (scatterDirty) {
      void renderer.compute([this.resetCompute, this.scatterCompute]);
    }
  }

  getDiagnostics(): GrassSystemDiagnostics {
    return {
      enabled: this.group.visible,
      terrainReady: this.terrainReady,
      candidateThreads: TOTAL_CANDIDATES,
      nearCapacity: BUCKET_CAPS[0],
      midCapacity: BUCKET_CAPS[1],
      farCapacity: BUCKET_CAPS[2],
      densityScale: this.lastDensityScale,
      cullDistanceM: this.lastCullDist,
      directInstancing: this.avoidIndirect,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetCompute.dispose();
    this.scatterCompute.dispose();
    for (const g of this.instancedGeos) g.dispose();
    for (const b of this.templateBanks) b.geometry.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    for (const mesh of this.meshes) this.group.remove(mesh);
  }
}

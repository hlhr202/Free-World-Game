import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { AssetRegistry } from '../../core/asset-registry';
import { shouldAvoidIndirectDraws } from '../gpu-diagnostics';
import type { ResolvedQualityPolicy } from '../quality';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';
import { CASCADE_SHADOW_LAYER_BASE, MAX_SHADOW_CASCADES } from '../shadow-layers';
import { toInstancedGeometry } from './foliage-direct-instancing';
import {
  DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY,
  IMPOSTOR_TEXTURE_ANISOTROPY,
  configureFoliageTextureAnisotropy,
} from './foliage-specular-aa';
import {
  ForestCpuCuller,
  TREE_LOD_ERRORS_M,
  extractTreePrims,
  selectTreeLodCpu,
  syncDirectForestBatches,
  syncForestShadowCascades,
  type DirectTreeBatch,
} from './forest-cpu-cull';
import type { CloudShadowNodeInput } from './grass-material';
import {
  buildTreeMaterial,
  type ForestShadowCascadeUniforms,
  type ForestUniformBag,
  type StorageU32,
  type StorageV4,
  type TreeRole,
  type TreeStandardNodeMaterial,
  type UniformV4,
} from './tree-material';

export const [TREE_RESIDENT_CAP, TREE_VARIANT_COUNT, TREE_LOD_COUNT] = [6144, 6, 4] as const;
export { TREE_LOD_ERRORS_M, selectTreeLodCpu };
const [BUCKET_COUNT, DRAWS_PER_VARIANT, TREE_WORKGROUP_SIZE] = [24, 7, 64] as const;
const TOTAL_BUCKETS = BUCKET_COUNT + MAX_SHADOW_CASCADES * TREE_VARIANT_COUNT;
const TOTAL_DRAWS = TREE_VARIANT_COUNT * DRAWS_PER_VARIANT;
const CASCADE_SHADOW_PROXY_DRAWS = MAX_SHADOW_CASCADES * TREE_VARIANT_COUNT * 2;
const ALL_INDIRECT_DRAWS = TOTAL_DRAWS + CASCADE_SHADOW_PROXY_DRAWS;
const BASE =
  '/assets/environment/trees/families/evergreen_broadleaf_v1/b388bf77c0d7f53d936f421c292b1bc741e01ba2069482073b43df70cacb090b';

type FrustumPlaneUniformTuple = [UniformV4, UniformV4, UniformV4, UniformV4, UniformV4, UniformV4];

interface ManifestVariant {
  id: string;
  impostor: { glb: { path: string } };
  lods: Array<{ level: 'Lod0' | 'Lod1' | 'Lod2'; geometry_error_m: number; glb: { path: string } }>;
}

export interface ForestSystemDiagnostics {
  loaded: boolean;
  treeCount: number;
  variantCount: number;
  totalDraws: number;
  densityScale: number;
  projectedErrorTargetPx: number;
  directInstancing?: boolean | undefined;
}

type NU = THREE.Node<'uint'>;

const mkBuf = (len: number, sz: number) =>
  new THREE.StorageBufferAttribute(new Float32Array(len), sz);

const prepWrap = (
  tex: THREE.Texture,
  wrap: typeof THREE.RepeatWrapping | typeof THREE.ClampToEdgeWrapping,
): void => {
  tex.wrapS = tex.wrapT = wrap;
  configureFoliageTextureAnisotropy(
    tex,
    wrap === THREE.ClampToEdgeWrapping
      ? IMPOSTOR_TEXTURE_ANISOTROPY
      : DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY,
  );
  tex.needsUpdate = true;
};

const { Fn, If, dot, float: F, floor: flr, fract: frc } = tsl;
const { instanceIndex, max, min, select: sel, uint: U, vec2: V2, vec3: V3, vec4: V4 } = tsl;

function buildForestCullCompute(params: {
  bag: ForestUniformBag;
  planes: FrustumPlaneUniformTuple;
  sunDir: UniformV4;
  shadowCtl: UniformV4;
  shadowCasc: readonly ForestShadowCascadeUniforms[];
  indAtom: StorageU32;
  lodBuf: StorageV4;
}): THREE.ComputeNode {
  const { bag: u, planes, sunDir, shadowCtl, shadowCasc, indAtom, lodBuf } = params;
  const [p0, p1, p2, p3, p4, p5] = planes;

  const push = (v: NU, lod: NU, tid: NU, dither: THREE.Node<'float'>): void => {
    const bBase = v.mul(U(TREE_LOD_COUNT)).add(lod).mul(U(TREE_RESIDENT_CAP));
    const dBase = v.mul(U(DRAWS_PER_VARIANT));
    const pay = V2(F(tid), dither);
    If(lod.lessThan(U(3)), () => {
      const td = dBase.add(lod.mul(U(2)));
      const s = tsl.atomicAdd(indAtom.element(td.mul(5).add(1)), U(1));
      If(s.lessThan(U(TREE_RESIDENT_CAP)), () => {
        u.slotBuf.element(bBase.add(s)).assign(pay);
        tsl.atomicAdd(indAtom.element(td.add(U(1)).mul(5).add(1)), U(1));
      });
    }).Else(() => {
      const s = tsl.atomicAdd(indAtom.element(dBase.add(U(6)).mul(5).add(1)), U(1));
      If(s.lessThan(U(TREE_RESIDENT_CAP)), () => {
        u.slotBuf.element(bBase.add(s)).assign(pay);
      });
    });
  };

  const pushShadow = (c: number, v: NU, tid: NU): void => {
    const bBase = U(BUCKET_COUNT + c * TREE_VARIANT_COUNT)
      .add(v)
      .mul(U(TREE_RESIDENT_CAP));
    const td = U(TOTAL_DRAWS + c * TREE_VARIANT_COUNT * 2).add(v.mul(U(2)));
    const s = tsl.atomicAdd(indAtom.element(td.mul(5).add(1)), U(1));
    If(s.lessThan(U(TREE_RESIDENT_CAP)), () => {
      u.slotBuf.element(bBase.add(s)).assign(V2(F(tid), F(31.0)));
      tsl.atomicAdd(indAtom.element(td.add(U(1)).mul(5).add(1)), U(1));
    });
  };

  const inFrustum = (pt: THREE.Node<'vec3'>, guard: THREE.Node<'float'>) => {
    let ok = dot(p0.xyz, pt).add(p0.w).greaterThanEqual(guard.negate());
    for (const plane of [p1, p2, p3, p4, p5]) {
      ok = ok.and(dot(plane.xyz, pt).add(plane.w).greaterThanEqual(guard.negate()));
    }
    return ok;
  };

  return Fn(() => {
    const i = instanceIndex;
    If(i.lessThan(U(u.cnt)), () => {
      const [d0, d1] = [u.treeBuf.element(i.mul(2)), u.treeBuf.element(i.mul(2).add(1))];
      const [scale, variant] = [max(d1.x, d1.y), U(d1.z)];
      const densOk = frc(d1.w.mul(0.0001234567)).lessThanEqual(u.lod.w);
      const center = V3(d0.x, d0.y.add(d1.y.mul(7.5)), d0.z);
      const camDist = tsl.length(center.sub(u.cam.xyz));
      const rad = scale.mul(10.5);
      const visMain = inFrustum(center, rad);

      If(densOk, () => {
        If(sunDir.w.greaterThan(0.01), () => {
          for (const [c, sc] of shadowCasc.entries()) {
            const lx = dot(sc.rowX.xyz, center).add(sc.rowX.w);
            const ly = dot(sc.rowY.xyz, center).add(sc.rowY.w);
            const inRect = lx
              .add(rad)
              .greaterThanEqual(sc.rect.x)
              .and(lx.sub(rad).lessThanEqual(sc.rect.y))
              .and(ly.add(rad).greaterThanEqual(sc.rect.z))
              .and(ly.sub(rad).lessThanEqual(sc.rect.w));
            If(inRect.and(F(c).lessThan(shadowCtl.y)), () => pushShadow(c, variant, i));
          }
        });

        If(visMain, () => {
          const proj = u.cam.w.mul(scale).div(max(camDist, 0.5));
          const st = lodBuf.element(i).toVar();
          const [curr, prev, prog] = [U(st.x), U(st.y), st.z.toVar()];
          const [sp, mg] = [u.lod.y, u.lod.z];
          const [t3, t2, t1] = [
            sel(curr.greaterThanEqual(U(3)), sp, mg),
            sel(curr.greaterThanEqual(U(2)), sp, mg),
            sel(curr.greaterThanEqual(U(1)), sp, mg),
          ];
          const target = sel(
            proj.mul(u.err.w).lessThan(t3),
            U(3),
            sel(
              proj.mul(u.err.z).lessThan(t2),
              U(2),
              sel(proj.mul(u.err.y).lessThan(t1), U(1), U(0)),
            ),
          );
          const [nC, nP] = [curr.toVar(), prev.toVar()];
          If(prog.greaterThanEqual(15.0).and(target.notEqual(curr)), () => {
            nP.assign(curr);
            nC.assign(target);
            prog.assign(0.0);
          }).Else(() => {
            prog.assign(min(15.0, prog.add(u.dt)));
          });
          lodBuf.element(i).assign(V4(F(nC), F(nP), prog, 1.0));
          If(prog.lessThan(15.0).and(nC.notEqual(nP)), () => {
            const step = flr(prog);
            push(variant, nC, i, F(16.0).add(step));
            push(variant, nP, i, step);
          }).Else(() => {
            push(variant, nC, i, F(31.0));
          });
        });
      });
    });
  })().compute(TREE_RESIDENT_CAP, [TREE_WORKGROUP_SIZE]);
}

function makePlaneUniform(): UniformV4 {
  return tsl.uniform(new THREE.Vector4(0, 1, 0, 1000));
}

export class ForestSystem {
  readonly group = new THREE.Group();
  readonly avoidIndirect: boolean;
  private readonly treeDataAttr = mkBuf(TREE_RESIDENT_CAP * 8, 4);
  private readonly bucketSlotsAttr: THREE.StorageBufferAttribute;
  private readonly indirectAttr: THREE.IndirectStorageBufferAttribute | null;
  private readonly cpuCuller: ForestCpuCuller | null;
  private readonly planeUniforms: FrustumPlaneUniformTuple;
  private readonly bag: ForestUniformBag;
  private readonly resetCompute: THREE.ComputeNode | null;
  private readonly cullCompute: THREE.ComputeNode | null;
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly materials: TreeStandardNodeMaterial[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly meshes: THREE.Mesh[] = [];
  private readonly shadowCascadeGroups: readonly THREE.Group[];
  private readonly directBatches: DirectTreeBatch[] = [];
  private loaded = false;
  private treeCount = 0;
  private lastDensityScale = 1.0;
  private lastTargetPx = 0.5;
  private hasPrevTime = false;
  private readonly camTrack = {
    hasPrev: false,
    prevPos: new THREE.Vector3(),
    prevDir: new THREE.Vector3(),
    tmpDir: new THREE.Vector3(),
  };
  private disposed = false;

  constructor(options?: { avoidIndirect?: boolean | undefined }) {
    this.group.name = 'ForestSystem';
    this.group.matrixAutoUpdate = false;
    this.shadowCascadeGroups = Array.from({ length: MAX_SHADOW_CASCADES }, (_, cascadeIdx) => {
      const cascadeGroup = new THREE.Group();
      cascadeGroup.name = `ForestShadowCascade_${cascadeIdx}`;
      cascadeGroup.matrixAutoUpdate = false;
      this.group.add(cascadeGroup);
      return cascadeGroup;
    });
    this.avoidIndirect = options?.avoidIndirect ?? shouldAvoidIndirectDraws();
    const slotCount = this.avoidIndirect
      ? (2 + MAX_SHADOW_CASCADES) * TREE_RESIDENT_CAP
      : TOTAL_BUCKETS * TREE_RESIDENT_CAP;
    this.bucketSlotsAttr = mkBuf(slotCount * 2, 2);
    this.planeUniforms = [
      makePlaneUniform(),
      makePlaneUniform(),
      makePlaneUniform(),
      makePlaneUniform(),
      makePlaneUniform(),
      makePlaneUniform(),
    ];
    const sunDir = tsl.uniform(new THREE.Vector4(0.45, 0.8, 0.38, 1.0));
    const shadowCtl = tsl.uniform(new THREE.Vector4(0, 0, 0, 0));
    const shadowCasc = Array.from({ length: MAX_SHADOW_CASCADES }, () => ({
      rowX: tsl.uniform(new THREE.Vector4(1, 0, 0, 0)),
      rowY: tsl.uniform(new THREE.Vector4(0, 1, 0, 0)),
      rect: tsl.uniform(new THREE.Vector4(1, -1, 1, -1)),
    }));
    const slotNode = tsl.storage<'vec2'>(this.bucketSlotsAttr, 'vec2', this.bucketSlotsAttr.count);

    if (this.avoidIndirect) {
      this.indirectAttr = null;
      this.cpuCuller = new ForestCpuCuller({
        residentCap: TREE_RESIDENT_CAP,
        variantCount: TREE_VARIANT_COUNT,
        lodCount: TREE_LOD_COUNT,
        maxShadowCascades: MAX_SHADOW_CASCADES,
      });
      this.bag = {
        cnt: tsl.uniform(0),
        cam: tsl.uniform(new THREE.Vector4(0, 0, 0, 1040)),
        lod: tsl.uniform(new THREE.Vector4(0.5, 0.55, 0.4, 1.0)),
        wind: tsl.uniform(new THREE.Vector4(0.32, 0.85, 0.18, 0.1)),
        sunDir,
        time: tsl.uniform(0),
        prevTime: tsl.uniform(0),
        dt: tsl.uniform(0.5),
        err: tsl.uniform(new THREE.Vector4(...TREE_LOD_ERRORS_M)),
        planes: this.planeUniforms,
        shadowCasc,
        shadowCtl,
        treeBuf: tsl
          .storage<'vec4'>(this.treeDataAttr, 'vec4', this.treeDataAttr.count)
          .toReadOnly(),
        slotBuf: slotNode.toReadOnly(),
      };
      this.resetCompute = null;
      this.cullCompute = null;
    } else {
      const lodStateAttr = mkBuf(TREE_RESIDENT_CAP * 4, 4);
      for (let i = 0; i < TREE_RESIDENT_CAP; i++) {
        lodStateAttr.array.set([3, 3, 15, 0], i * 4);
      }
      const indirectAttr = new THREE.IndirectStorageBufferAttribute(
        new Uint32Array(ALL_INDIRECT_DRAWS * 5),
        1,
      );
      this.indirectAttr = indirectAttr;
      this.cpuCuller = null;
      const indAtom = tsl.storage<'uint'>(indirectAttr, 'uint', ALL_INDIRECT_DRAWS * 5).toAtomic();
      const lodBuf = tsl.storage<'vec4'>(lodStateAttr, 'vec4', lodStateAttr.count);
      this.bag = {
        cnt: tsl.uniform(0),
        cam: tsl.uniform(new THREE.Vector4(0, 0, 0, 1040)),
        lod: tsl.uniform(new THREE.Vector4(0.5, 0.55, 0.4, 1.0)),
        wind: tsl.uniform(new THREE.Vector4(0.32, 0.85, 0.18, 0.1)),
        sunDir,
        time: tsl.uniform(0),
        prevTime: tsl.uniform(0),
        dt: tsl.uniform(0.5),
        err: tsl.uniform(new THREE.Vector4(...TREE_LOD_ERRORS_M)),
        planes: this.planeUniforms,
        shadowCasc,
        shadowCtl,
        treeBuf: tsl
          .storage<'vec4'>(this.treeDataAttr, 'vec4', this.treeDataAttr.count)
          .toReadOnly(),
        lodBuf,
        slotBuf: slotNode,
        indAtom,
      };
      this.resetCompute = Fn(() => {
        If(instanceIndex.lessThan(U(ALL_INDIRECT_DRAWS)), () => {
          tsl.atomicStore(indAtom.element(instanceIndex.mul(5).add(1)), U(0));
        });
      })().compute(ALL_INDIRECT_DRAWS, [TREE_WORKGROUP_SIZE]);
      this.cullCompute = buildForestCullCompute({
        bag: this.bag,
        planes: this.planeUniforms,
        sunDir,
        shadowCtl,
        shadowCasc,
        indAtom,
        lodBuf,
      });
      tagRenderStageResource(this.resetCompute, RENDER_STAGES.forestCullCompute);
      tagRenderStageResource(this.cullCompute, RENDER_STAGES.forestCullCompute);
    }
  }

  getUniformBag(): ForestUniformBag {
    return this.bag;
  }

  async loadAssets(assets: AssetRegistry): Promise<void> {
    if (this.disposed || this.loaded) return;
    const response = await fetch(`${BASE}/tree-family-manifest.json`);
    if (!response.ok) throw new Error(`Failed to fetch tree manifest: HTTP ${response.status}`);
    const manifest = (await response.json()) as { variants: ManifestVariant[] };
    const [bA, bN, lA, lN] = await Promise.all([
      assets.loadKtx2(`${BASE}/textures/bark_albedo.ktx2`, THREE.SRGBColorSpace),
      assets.loadKtx2(`${BASE}/textures/bark_normal_roughness.ktx2`, THREE.NoColorSpace),
      assets.loadKtx2(`${BASE}/textures/leaf_albedo.ktx2`, THREE.SRGBColorSpace),
      assets.loadKtx2(`${BASE}/textures/leaf_normal_roughness.ktx2`, THREE.NoColorSpace),
    ]);
    for (const tex of [bA, bN, lA, lN]) prepWrap(tex, THREE.RepeatWrapping);
    const nVar = Math.min(TREE_VARIANT_COUNT, manifest.variants.length);
    const loadedVariants = await Promise.all(
      manifest.variants.slice(0, nVar).map(async (vs) => {
        const impDir = `${BASE}/textures/impostors/${vs.id}`;
        const [glbs, [iA, iN]] = await Promise.all([
          Promise.all([
            ...vs.lods.slice(0, 3).map((l) => assets.loadGltf(`${BASE}/${l.glb.path}`)),
            assets.loadGltf(`${BASE}/${vs.impostor.glb.path}`),
          ]),
          Promise.all([
            assets.loadKtx2(`${impDir}/impostor_albedo.ktx2`, THREE.SRGBColorSpace),
            assets.loadKtx2(`${impDir}/impostor_normal_roughness.ktx2`, THREE.NoColorSpace),
          ]),
        ]);
        return { glbs, iA, iN };
      }),
    );
    if (this.disposed) return;
    for (const [v, { glbs, iA, iN }] of loadedVariants.entries()) {
      prepWrap(iA, THREE.ClampToEdgeWrapping);
      prepWrap(iN, THREE.ClampToEdgeWrapping);
      const prims = [0, 1, 2].map((lod) => {
        const glb = glbs[lod];
        return glb ? extractTreePrims(glb.scene) : {};
      });
      for (let lod = 0; lod < 3; lod++) {
        const p = prims[lod];
        if (!p) continue;
        const b = v * TREE_LOD_COUNT + lod;
        const d = v * DRAWS_PER_VARIANT + lod * 2;
        if (p.trunk) this.addMesh(`tree_v${v}_l${lod}_t`, p.trunk, b, d, 'trunk', bA, bN, false, 0);
        if (p.foliage)
          this.addMesh(`tree_v${v}_l${lod}_f`, p.foliage, b, d + 1, 'foliage', lA, lN, false, 0);
      }
      for (let c = 0; c < MAX_SHADOW_CASCADES; c++) {
        const p = prims[c < 2 ? 1 : 2];
        if (!p) continue;
        const sb = BUCKET_COUNT + c * TREE_VARIANT_COUNT + v;
        const sd = TOTAL_DRAWS + (c * TREE_VARIANT_COUNT + v) * 2;
        const layer = CASCADE_SHADOW_LAYER_BASE + c;
        if (p.trunk)
          this.addMesh(`tree_shd_c${c}_v${v}_t`, p.trunk, sb, sd, 'trunk', bA, bN, true, layer, c);
        if (p.foliage)
          this.addMesh(
            `tree_shd_c${c}_v${v}_f`,
            p.foliage,
            sb,
            sd + 1,
            'foliage',
            lA,
            lN,
            true,
            layer,
            c,
          );
      }
      const impGlb = glbs[3];
      const impGeo = impGlb ? extractTreePrims(impGlb.scene).first : undefined;
      if (impGeo) {
        const [b, d] = [v * TREE_LOD_COUNT + 3, v * DRAWS_PER_VARIANT + 6];
        this.addMesh(`tree_v${v}_imp`, impGeo, b, d, 'impostor', iA, iN, false, 0);
      }
    }
    this.loaded = true;
  }

  private addMesh(
    name: string,
    srcGeo: THREE.BufferGeometry,
    bIdx: number,
    dIdx: number,
    role: TreeRole,
    alb: THREE.Texture,
    nr: THREE.Texture,
    castShadow: boolean,
    layer: number,
    shadowCascadeIndex?: number,
  ): void {
    const mat = buildTreeMaterial(bIdx, TREE_RESIDENT_CAP, role, alb, nr, this.bag);
    this.materials.push(mat);
    let geo: THREE.BufferGeometry;
    let instGeo: THREE.InstancedBufferGeometry | null = null;
    if (this.avoidIndirect || !this.indirectAttr) {
      instGeo = toInstancedGeometry(srcGeo);
      instGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2000);
      geo = instGeo;
    } else {
      const cloned = srcGeo.clone();
      const idxCount = cloned.index ? cloned.index.count : cloned.getAttribute('position').count;
      this.indirectAttr.array[dIdx * 5] = idxCount;
      this.indirectAttr.needsUpdate = true;
      cloned.setIndirect(this.indirectAttr, dIdx * 20);
      cloned.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2000);
      geo = cloned;
    }
    this.geometries.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.layers.set(layer);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = layer === 0;
    if (instGeo) {
      mesh.visible = false;
      this.directBatches.push({ mesh, instGeo, mat, bucketIdx: bIdx });
    }
    const parentGroup =
      shadowCascadeIndex !== undefined
        ? (this.shadowCascadeGroups[shadowCascadeIndex] ?? this.group)
        : this.group;
    parentGroup.add(mesh);
    this.meshes.push(mesh);
  }

  applyTrees(trees: Float32Array, treeCount: number): void {
    if (this.disposed) return;
    const count = Math.min(TREE_RESIDENT_CAP, Math.max(0, treeCount));
    this.treeCount = count;
    this.bag.cnt.value = count;
    const dst = this.treeDataAttr.array as Float32Array;
    dst.set(trees.subarray(0, count * 8));
    for (let i = 0; i < count; i++) {
      dst[i * 8 + 6] = Math.min(
        TREE_VARIANT_COUNT - 1,
        Math.max(0, Math.round(dst[i * 8 + 6] ?? 0)),
      );
    }
    this.treeDataAttr.needsUpdate = true;
    this.cpuCuller?.resetLodState();
  }

  setCloudShadowNode(_nodeOrFn: CloudShadowNodeInput): void {}

  update(
    renderer: THREE.WebGPURenderer,
    camera: THREE.Camera,
    policy: ResolvedQualityPolicy,
    dtSec: number,
    elapsedSec: number,
    viewportHeightPx = 1080,
    sunDirection?: THREE.Vector3,
    sunVisibility = 1,
    shadowCameras: readonly THREE.Camera[] = [],
  ): void {
    if (this.disposed) return;
    this.group.visible = policy.trees.enabled && this.loaded && this.treeCount > 0;
    if (!this.group.visible) return;
    const activeShadowCascades = sunVisibility > 0.01 ? policy.shadows.cascades : 0;
    for (let c = 0; c < MAX_SHADOW_CASCADES; c++) {
      const cascadeGroup = this.shadowCascadeGroups[c];
      if (cascadeGroup) {
        cascadeGroup.visible = c < activeShadowCascades;
      }
    }
    if (sunDirection && this.bag.sunDir) {
      this.bag.sunDir.value.set(
        sunDirection.x,
        sunDirection.y,
        sunDirection.z,
        Math.max(0, Math.min(1, sunVisibility)),
      );
    }
    this.lastDensityScale = policy.trees.densityScale;
    this.lastTargetPx = policy.trees.projectedErrorPx;
    const bias = policy.tier === 'low' ? 2.5 : policy.tier === 'balanced' ? 1.9 : 1.5;
    const fovRad = ((camera as { fov?: number }).fov ?? 55) * (Math.PI / 180);
    const [cp, f] = [
      camera.position,
      Math.max(960, viewportHeightPx / (2 * Math.tan(fovRad * 0.5))),
    ];
    this.bag.cam.value.set(cp.x, cp.y, cp.z, f);
    syncForestShadowCascades(camera, shadowCameras, MAX_SHADOW_CASCADES, this.bag, this.camTrack);
    this.bag.lod.value.set(
      this.lastTargetPx,
      0.55 * bias,
      0.4 * bias,
      Math.min(1, this.lastDensityScale),
    );
    this.bag.prevTime.value = this.hasPrevTime ? this.bag.time.value : elapsedSec;
    this.bag.time.value = elapsedSec;
    this.hasPrevTime = true;
    this.bag.dt.value = Math.max(0.5, dtSec * 45.0);
    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);
    for (const i of [0, 1, 2, 3, 4, 5] as const) {
      const pl = this.frustum.planes[i];
      if (pl) {
        this.planeUniforms[i].value.set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant);
      }
    }
    if (this.cpuCuller) {
      syncDirectForestBatches(
        this.cpuCuller,
        this.directBatches,
        this.bucketSlotsAttr,
        this.treeDataAttr,
        this.treeCount,
        this.bag,
        this.frustum.planes,
      );
    } else if (this.resetCompute && this.cullCompute) {
      void renderer.compute([this.resetCompute, this.cullCompute]);
    }
  }

  getDiagnostics(): ForestSystemDiagnostics {
    return {
      loaded: this.loaded,
      treeCount: this.treeCount,
      variantCount: TREE_VARIANT_COUNT,
      totalDraws: TOTAL_DRAWS,
      densityScale: this.lastDensityScale,
      projectedErrorTargetPx: this.lastTargetPx,
      directInstancing: this.avoidIndirect,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetCompute?.dispose();
    this.cullCompute?.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const mesh of this.meshes) mesh.removeFromParent();
  }
}

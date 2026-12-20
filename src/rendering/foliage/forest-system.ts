import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { AssetRegistry } from '../../core/asset-registry';
import type { ResolvedQualityPolicy } from '../quality';
import { CASCADE_SHADOW_LAYER_BASE, MAX_SHADOW_CASCADES } from '../shadow-layers';
import type { CloudShadowNodeInput } from './grass-material';
import {
  buildTreeMaterial,
  type ForestUniformBag,
  type TreeRole,
  type TreeStandardNodeMaterial,
} from './tree-material';

export const [TREE_RESIDENT_CAP, TREE_VARIANT_COUNT, TREE_LOD_COUNT] = [6144, 6, 4] as const;
export const TREE_LOD_ERRORS_M = [0.0, 0.045, 0.13, 0.22] as const;

export function selectTreeLodCpu(
  distM: number,
  scale: number,
  focalPx: number,
  curr: 0 | 1 | 2 | 3,
  sp = 0.55,
  mg = 0.4,
  err: readonly [number, number, number, number] = TREE_LOD_ERRORS_M,
): 0 | 1 | 2 | 3 {
  const proj = (focalPx * scale) / Math.max(distM, 0.5);
  if (proj * err[3] < (curr >= 3 ? sp : mg)) return 3;
  if (proj * err[2] < (curr >= 2 ? sp : mg)) return 2;
  return proj * err[1] < (curr >= 1 ? sp : mg) ? 1 : 0;
}
const [BUCKET_COUNT, DRAWS_PER_VARIANT, TREE_WORKGROUP_SIZE] = [24, 7, 64] as const;
const TOTAL_BUCKETS = BUCKET_COUNT + MAX_SHADOW_CASCADES * TREE_VARIANT_COUNT;
const TOTAL_DRAWS = TREE_VARIANT_COUNT * DRAWS_PER_VARIANT;
// Shadow proxies: one (trunk, foliage) draw pair per variant per CSM cascade, each on its own layer
const SHADOW_DRAWS = MAX_SHADOW_CASCADES * TREE_VARIANT_COUNT * 2;
const ALL_INDIRECT_DRAWS = TOTAL_DRAWS + SHADOW_DRAWS;
const BASE =
  '/assets/environment/trees/families/evergreen_broadleaf_v1/b388bf77c0d7f53d936f421c292b1bc741e01ba2069482073b43df70cacb090b';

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
}
type NU = THREE.Node<'uint'>;

const mkBuf = (len: number, sz: number) =>
  new THREE.StorageBufferAttribute(new Float32Array(len), sz);

function extractPrims(root: THREE.Group): {
  trunk?: THREE.BufferGeometry;
  foliage?: THREE.BufferGeometry;
  first?: THREE.BufferGeometry;
} {
  const res: {
    trunk?: THREE.BufferGeometry;
    foliage?: THREE.BufferGeometry;
    first?: THREE.BufferGeometry;
  } = {};
  root.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    if (!res.first) res.first = m.geometry;
    const mn = Array.isArray(m.material) ? '' : (m.material?.name ?? '').toLowerCase();
    const lb = String(m.userData?.label ?? m.name ?? '').toLowerCase();
    if (mn.includes('trunk') || mn.includes('bark') || lb.includes('trunk')) res.trunk = m.geometry;
    else if (mn.includes('foliage') || mn.includes('leaf') || lb.includes('foliage'))
      res.foliage = m.geometry;
    else if (!res.trunk) res.trunk = m.geometry;
    else if (!res.foliage) res.foliage = m.geometry;
  });
  return res;
}

const prepWrap = (
  tex: THREE.Texture,
  wrap: typeof THREE.RepeatWrapping | typeof THREE.ClampToEdgeWrapping,
): void => {
  tex.wrapS = tex.wrapT = wrap;
  tex.needsUpdate = true;
};

const { Fn, If, dot, float: F, floor: flr, fract: frc } = tsl;
const { instanceIndex, max, min, select: sel, uint: U, vec2: V2, vec3: V3, vec4: V4 } = tsl;

function buildForestCullCompute(u: ForestUniformBag): THREE.ComputeNode {
  const push = (v: NU, lod: NU, tid: NU, dither: THREE.Node<'float'>): void => {
    const bBase = v.mul(U(TREE_LOD_COUNT)).add(lod).mul(U(TREE_RESIDENT_CAP));
    const dBase = v.mul(U(DRAWS_PER_VARIANT));
    const pay = V2(F(tid), dither);
    If(lod.lessThan(U(3)), () => {
      const td = dBase.add(lod.mul(U(2)));
      const s = tsl.atomicAdd(u.indAtom.element(td.mul(5).add(1)), U(1));
      If(s.lessThan(U(TREE_RESIDENT_CAP)), () => {
        u.slotBuf.element(bBase.add(s)).assign(pay);
        tsl.atomicAdd(u.indAtom.element(td.add(U(1)).mul(5).add(1)), U(1));
      });
    }).Else(() => {
      const s = tsl.atomicAdd(u.indAtom.element(dBase.add(U(6)).mul(5).add(1)), U(1));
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
    const s = tsl.atomicAdd(u.indAtom.element(td.mul(5).add(1)), U(1));
    If(s.lessThan(U(TREE_RESIDENT_CAP)), () => {
      u.slotBuf.element(bBase.add(s)).assign(V2(F(tid), F(31.0)));
      tsl.atomicAdd(u.indAtom.element(td.add(U(1)).mul(5).add(1)), U(1));
    });
  };
  const inFrustum = (pt: THREE.Node<'vec3'>, guard: THREE.Node<'float'>) => {
    let ok = dot(u.planes[0]!.xyz, pt).add(u.planes[0]!.w).greaterThanEqual(guard.negate());
    for (let p = 1; p < 6; p++)
      ok = ok.and(dot(u.planes[p]!.xyz, pt).add(u.planes[p]!.w).greaterThanEqual(guard.negate()));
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
        // Per-cascade CSM shadow proxies: tree sphere vs each cascade's (previous-frame, guard-expanded)
        // light-space ortho rect, so near cascades no longer redraw every tree out to the CSM range.
        const sun = u.sunDir!;
        If(sun.w.greaterThan(0.01), () => {
          for (let c = 0; c < MAX_SHADOW_CASCADES; c++) {
            const sc = u.shadowCasc![c]!;
            const lx = dot(sc.rowX.xyz, center).add(sc.rowX.w);
            const ly = dot(sc.rowY.xyz, center).add(sc.rowY.w);
            const inRect = lx
              .add(rad)
              .greaterThanEqual(sc.rect.x)
              .and(lx.sub(rad).lessThanEqual(sc.rect.y))
              .and(ly.add(rad).greaterThanEqual(sc.rect.z))
              .and(ly.sub(rad).lessThanEqual(sc.rect.w));
            If(inRect.and(F(c).lessThan(u.shadowCtl!.y)), () => pushShadow(c, variant, i));
          }
        });

        // Layer-0 main camera visual LODs: culled strictly to camera view frustum
        If(visMain, () => {
          const proj = u.cam.w.mul(scale).div(max(camDist, 0.5));
          const st = u.lodBuf.element(i).toVar();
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
          u.lodBuf.element(i).assign(V4(F(nC), F(nP), prog, 1.0));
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

export class ForestSystem {
  readonly group = new THREE.Group();
  private readonly treeDataAttr = mkBuf(TREE_RESIDENT_CAP * 8, 4);
  private readonly treeLodStateAttr = mkBuf(TREE_RESIDENT_CAP * 4, 4);
  private readonly bucketSlotsAttr = mkBuf(TOTAL_BUCKETS * TREE_RESIDENT_CAP * 2, 2);
  private readonly indirectAttr = new THREE.IndirectStorageBufferAttribute(
    new Uint32Array(ALL_INDIRECT_DRAWS * 5),
    1,
  );
  private readonly bag: ForestUniformBag;
  private readonly resetCompute: THREE.ComputeNode;
  private readonly cullCompute: THREE.ComputeNode;
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly materials: TreeStandardNodeMaterial[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly meshes: THREE.Mesh[] = [];
  private loaded = false;
  private treeCount = 0;
  private lastDensityScale = 1.0;
  private lastTargetPx = 0.5;
  private hasPrevTime = false;
  private hasPrevCam = false;
  private readonly prevCamPos = new THREE.Vector3();
  private readonly prevCamDir = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private disposed = false;

  constructor() {
    this.group.name = 'ForestSystem';
    for (let i = 0; i < TREE_RESIDENT_CAP; i++)
      this.treeLodStateAttr.array.set([3, 3, 15, 0], i * 4);
    const indAtom = tsl
      .storage<'uint'>(this.indirectAttr, 'uint', ALL_INDIRECT_DRAWS * 5)
      .toAtomic();
    this.bag = {
      cnt: tsl.uniform(0),
      cam: tsl.uniform(new THREE.Vector4(0, 0, 0, 1040)),
      lod: tsl.uniform(new THREE.Vector4(0.5, 0.55, 0.4, 1.0)),
      wind: tsl.uniform(new THREE.Vector4(0.32, 0.85, 0.18, 0.1)),
      sunDir: tsl.uniform(new THREE.Vector4(0.45, 0.8, 0.38, 1.0)),
      time: tsl.uniform(0),
      prevTime: tsl.uniform(0),
      dt: tsl.uniform(0.5),
      err: tsl.uniform(new THREE.Vector4(...TREE_LOD_ERRORS_M)),
      planes: Array.from({ length: 6 }, () => tsl.uniform(new THREE.Vector4(0, 1, 0, 1000))),
      shadowCasc: Array.from({ length: MAX_SHADOW_CASCADES }, () => ({
        rowX: tsl.uniform(new THREE.Vector4(1, 0, 0, 0)),
        rowY: tsl.uniform(new THREE.Vector4(0, 1, 0, 0)),
        rect: tsl.uniform(new THREE.Vector4(1, -1, 1, -1)),
      })),
      shadowCtl: tsl.uniform(new THREE.Vector4(0, 0, 0, 0)),
      treeBuf: tsl.storage<'vec4'>(this.treeDataAttr, 'vec4', this.treeDataAttr.count),
      lodBuf: tsl.storage<'vec4'>(this.treeLodStateAttr, 'vec4', this.treeLodStateAttr.count),
      slotBuf: tsl.storage<'vec2'>(this.bucketSlotsAttr, 'vec2', this.bucketSlotsAttr.count),
      indAtom,
    };
    this.resetCompute = Fn(() => {
      If(instanceIndex.lessThan(U(ALL_INDIRECT_DRAWS)), () => {
        tsl.atomicStore(indAtom.element(instanceIndex.mul(5).add(1)), U(0));
      });
    })().compute(ALL_INDIRECT_DRAWS, [TREE_WORKGROUP_SIZE]);
    this.cullCompute = buildForestCullCompute(this.bag);
  }

  async loadAssets(assets: AssetRegistry): Promise<void> {
    if (this.disposed || this.loaded) return;
    const res = await fetch(`${BASE}/tree-family-manifest.json`);
    if (!res.ok) throw new Error(`Failed to fetch tree manifest: HTTP ${res.status}`);
    const manifest = (await res.json()) as { variants: ManifestVariant[] };
    const [bA, bN, lA, lN] = await Promise.all([
      assets.loadKtx2(`${BASE}/textures/bark_albedo.ktx2`, THREE.SRGBColorSpace),
      assets.loadKtx2(`${BASE}/textures/bark_normal_roughness.ktx2`, THREE.NoColorSpace),
      assets.loadKtx2(`${BASE}/textures/leaf_albedo.ktx2`, THREE.SRGBColorSpace),
      assets.loadKtx2(`${BASE}/textures/leaf_normal_roughness.ktx2`, THREE.NoColorSpace),
    ]);
    for (const tex of [bA, bN, lA, lN]) prepWrap(tex, THREE.RepeatWrapping);
    const nVar = Math.min(TREE_VARIANT_COUNT, manifest.variants.length);
    for (let v = 0; v < nVar; v++) {
      const vs = manifest.variants[v]!;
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
      if (this.disposed) return;
      prepWrap(iA, THREE.ClampToEdgeWrapping);
      prepWrap(iN, THREE.ClampToEdgeWrapping);
      const prims = [0, 1, 2].map((lod) => extractPrims(glbs[lod]!.scene));
      for (let lod = 0; lod < 3; lod++) {
        const p = prims[lod]!;
        const b = v * TREE_LOD_COUNT + lod;
        const d = v * DRAWS_PER_VARIANT + lod * 2;
        if (p.trunk) this.addMesh(`tree_v${v}_l${lod}_t`, p.trunk, b, d, 'trunk', bA, bN, false, 0);
        if (p.foliage)
          this.addMesh(`tree_v${v}_l${lod}_f`, p.foliage, b, d + 1, 'foliage', lA, lN, false, 0);
      }
      // Per-cascade CSM shadow proxies: LOD1 for the two near cascades (dense canopy self-shadowing),
      // LOD2 for the far ones. Cascade c renders only layer CASCADE_SHADOW_LAYER_BASE + c.
      for (let c = 0; c < MAX_SHADOW_CASCADES; c++) {
        const p = prims[c < 2 ? 1 : 2]!;
        const sb = BUCKET_COUNT + c * TREE_VARIANT_COUNT + v;
        const sd = TOTAL_DRAWS + (c * TREE_VARIANT_COUNT + v) * 2;
        const layer = CASCADE_SHADOW_LAYER_BASE + c;
        if (p.trunk)
          this.addMesh(`tree_shd_c${c}_v${v}_t`, p.trunk, sb, sd, 'trunk', bA, bN, true, layer);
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
          );
      }
      const impGeo = extractPrims(glbs[3]!.scene).first;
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
  ): void {
    const geo = srcGeo.clone();
    const idxCount = geo.index ? geo.index.count : geo.getAttribute('position').count;
    this.indirectAttr.array[dIdx * 5] = idxCount;
    this.indirectAttr.needsUpdate = true;
    geo.setIndirect(this.indirectAttr, dIdx * 20);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2000);
    this.geometries.push(geo);
    const mat = buildTreeMaterial(bIdx, TREE_RESIDENT_CAP, role, alb, nr, this.bag);
    this.materials.push(mat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.layers.set(layer);
    mesh.frustumCulled = false;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = layer === 0;
    this.group.add(mesh);
    this.meshes.push(mesh);
  }

  applyTrees(trees: Float32Array, treeCount: number): void {
    if (this.disposed) return;
    const count = Math.min(TREE_RESIDENT_CAP, Math.max(0, treeCount));
    this.treeCount = count;
    this.bag.cnt.value = count;
    const dst = this.treeDataAttr.array as Float32Array;
    dst.set(trees.subarray(0, count * 8));
    for (let i = 0; i < count; i++)
      dst[i * 8 + 6] = Math.min(TREE_VARIANT_COUNT - 1, Math.max(0, Math.round(dst[i * 8 + 6]!)));
    this.treeDataAttr.needsUpdate = true;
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
    this.syncShadowCascades(camera, shadowCameras);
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
    for (let i = 0; i < 6; i++) {
      const pl = this.frustum.planes[i]!;
      this.bag.planes[i]!.value.set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant);
    }
    renderer.compute(this.resetCompute);
    renderer.compute(this.cullCompute);
  }

  /**
   * Cascade cameras are repositioned by CSMShadowNode during render, so the cull sees last frame's
   * matrices. Expand each rect by camera translation + rotation sweep (slice centre ~ rect size away).
   */
  private syncShadowCascades(camera: THREE.Camera, shadowCameras: readonly THREE.Camera[]): void {
    camera.getWorldDirection(this.tmpDir);
    const moved = this.hasPrevCam ? this.prevCamPos.distanceTo(camera.position) : 0;
    const turned = this.hasPrevCam ? this.prevCamDir.angleTo(this.tmpDir) : 0;
    this.prevCamPos.copy(camera.position);
    this.prevCamDir.copy(this.tmpDir);
    this.hasPrevCam = true;
    const count = Math.min(MAX_SHADOW_CASCADES, shadowCameras.length);
    this.bag.shadowCtl!.value.y = count;
    for (let c = 0; c < count; c++) {
      const cam = shadowCameras[c] as THREE.OrthographicCamera;
      const sc = this.bag.shadowCasc![c]!;
      const e = cam.matrixWorldInverse.elements;
      sc.rowX.value.set(e[0]!, e[4]!, e[8]!, e[12]!);
      sc.rowY.value.set(e[1]!, e[5]!, e[9]!, e[13]!);
      const half = Math.max(cam.right - cam.left, cam.top - cam.bottom) * 0.5;
      const g = 2 + moved + half * (0.05 + 2 * Math.min(turned, 0.5));
      sc.rect.value.set(cam.left - g, cam.right + g, cam.bottom - g, cam.top + g);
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
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const mesh of this.meshes) this.group.remove(mesh);
  }
}

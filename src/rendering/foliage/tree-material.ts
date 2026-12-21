import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';

export type TreeRole = 'trunk' | 'foliage' | 'impostor';
export type StorageV4 = ReturnType<typeof tsl.storage<'vec4'>>;
export type StorageV2 = ReturnType<typeof tsl.storage<'vec2'>>;
export type StorageU32 = ReturnType<typeof tsl.storage<'uint'>>;
export type UniformV4 = THREE.UniformNode<'vec4', THREE.Vector4>;
export type UniformF = THREE.UniformNode<'float', number>;

type N3 = THREE.Node<'vec3'>;
type N4 = THREE.Node<'vec4'>;

export interface ForestUniformBag {
  cnt: UniformF;
  cam: UniformV4;
  lod: UniformV4;
  wind: UniformV4;
  sunDir?: UniformV4;
  time: UniformF;
  prevTime: UniformF;
  dt: UniformF;
  err: UniformV4;
  planes: readonly UniformV4[];
  /** Per-cascade light-view rows (x, y) and expanded ortho rect (left, right, bottom, top). */
  shadowCasc?: ReadonlyArray<{ rowX: UniformV4; rowY: UniformV4; rect: UniformV4 }>;
  /** x: unused, y: active cascade count. */
  shadowCtl?: UniformV4;
  treeBuf: StorageV4;
  lodBuf?: StorageV4;
  slotBuf: StorageV2;
  indAtom?: StorageU32;
}

export class TreeStandardNodeMaterial extends THREE.MeshStandardNodeMaterial {
  previousPositionNode: N3 | null = null;
  transmissionStrength = 0;
  shellNode: THREE.Node<'float'> | null = null;
  bucketBaseUniform: THREE.UniformNode<'uint', number> | null = null;

  override setupPosition(builder: THREE.NodeBuilder): THREE.Node {
    const pos = super.setupPosition(builder);
    if (
      (builder as THREE.NodeBuilder & { needsPreviousData?: () => boolean }).needsPreviousData?.()
    ) {
      tsl.positionPrevious.assign(this.previousPositionNode ?? pos);
    }
    return pos;
  }

  override setupLightingModel() {
    const model = super.setupLightingModel() as unknown as {
      direct: (
        input: {
          lightDirection: N3;
          lightColor: N3;
          reflectedLight: { directDiffuse: N3; directSpecular: N3 };
        },
        b: unknown,
      ) => void;
    };
    if (this.transmissionStrength <= 0) {
      return model as unknown as ReturnType<THREE.MeshStandardNodeMaterial['setupLightingModel']>;
    }
    const origDirect = model.direct.bind(model);
    const transStrength = this.transmissionStrength;
    const shell = this.shellNode ?? tsl.float(1.0);
    model.direct = (input, b) => {
      origDirect(input, b);
      // Shadow-aware warm golden leaf translucency + directional sun-aligned rim/specular glint (zero noon white frost)
      const nDotL = tsl.normalView.dot(input.lightDirection);
      const wrapBack = tsl.clamp(nDotL.negate().add(0.26), 0.0, 1.0);
      const viewDir = tsl.positionViewDirection.negate();
      const viewAlign = viewDir.dot(input.lightDirection).saturate();
      const clampedShell = tsl.clamp(shell, 0.0, 1.0);
      const outerShell = tsl.pow(clampedShell, 1.4);
      // Chlorophyll-selective transmission keeps Noon foliage rich emerald while turning warm 24K gold under Golden Hour solarTint
      const transTint = tsl.diffuseColor.rgb.mul(tsl.vec3(0.76, 1.28, 0.22));
      const scatter = wrapBack
        .mul(0.2)
        .mul(clampedShell)
        .add(tsl.pow(viewAlign, 4.4).mul(0.82))
        .mul(outerShell);
      const rawTrans = transTint
        .mul(transStrength / Math.PI)
        .mul(scatter)
        .mul(input.lightColor);
      const tLum = tsl.dot(rawTrans, tsl.vec3(0.2126, 0.7152, 0.0722));
      input.reflectedLight.directDiffuse.addAssign(
        rawTrans.div(tsl.float(1.0).add(tLum.mul(1.15))),
      );

      const fresnel = tsl.pow(
        tsl.float(1.0).sub(tsl.normalView.dot(viewDir).abs().saturate()),
        2.8,
      );
      const halfVec = input.lightDirection.add(viewDir).normalize();
      const frontSpec = tsl
        .pow(tsl.max(0.0, tsl.normalView.dot(halfVec)), 36.0)
        .mul(tsl.max(0.0, nDotL))
        .mul(0.16);
      const backRim = fresnel.mul(tsl.pow(viewAlign, 5.0)).mul(0.54);
      const rawSheen = input.lightColor
        .mul(tsl.vec3(1.24, 0.9, 0.32))
        .mul(frontSpec.add(backRim))
        .mul(outerShell);
      const sLum = tsl.dot(rawSheen, tsl.vec3(0.2126, 0.7152, 0.0722));
      input.reflectedLight.directSpecular.addAssign(
        rawSheen.div(tsl.float(1.0).add(sLum.mul(0.95))),
      );
    };
    return model as unknown as ReturnType<THREE.MeshStandardNodeMaterial['setupLightingModel']>;
  }
}

const { Fn, If, abs, clamp: clp, cos, cross, dot, float: F, floor: flr, fract: frc } = tsl;
const { instanceIndex, length: len, max, mix, normalize: nrm, select: sel } = tsl;
const { sin, smoothstep: sst, texture, uint: U, uv, varying, vec2: V2, vec3: V3, vec4: V4 } = tsl;

export function buildTreeMaterial(
  bIdx: number,
  residentCap: number,
  role: TreeRole,
  albTex: THREE.Texture,
  nrTex: THREE.Texture,
  u: ForestUniformBag,
): TreeStandardNodeMaterial {
  const mat = new TreeStandardNodeMaterial({
    side: role === 'trunk' ? THREE.FrontSide : THREE.DoubleSide,
    metalness: 0.0,
    roughness: role === 'trunk' ? 0.86 : 0.74,
  });
  const vUv = varying(V2(0, 0), `vTUv_${role}`);
  const vTint = varying(F(1.0), `vTTint_${role}`);
  const vDith = varying(F(31.0), `vTDith_${role}`);
  const vSeed = varying(F(0.0), `vTSeed_${role}`);
  const vWN = varying(V3(0, 1, 0), `vTN_${role}`);
  const vWT = varying(V3(1, 0, 0), `vTT_${role}`);
  const vWB = varying(V3(0, 1, 0), `vTB_${role}`);
  const vShell = varying(F(1.0), `vTShell_${role}`);
  const vOct = varying(V2(0.5, 0.5), `vTOct_${role}`);
  // Bucket base is a uniform (not a baked constant) so every material of a role emits identical WGSL and
  // shares one shader module/pipeline - avoids ~100 distinct DXC compiles at load on Windows/D3D12.
  const bBase = tsl.uniform(bIdx * residentCap, 'uint');
  mat.bucketBaseUniform = bBase;

  const calcWindX = (tNode: UniformF, seed: THREE.Node<'float'>, lp: N3, wa: N4) => {
    const wp = frc(seed.mul(0.00317)).mul(Math.PI * 2);
    const stiff = mix(0.65, 1.35, frc(seed.mul(0.0271))).mul(mix(0.65, 1.0, clp(wa.w, 0.0, 1.0)));
    const gust = mix(0.5, 1.5, frc(seed.mul(0.0713)));
    const phase = tNode.mul(u.wind.y).add(wp);
    const bArg = phase
      .mul(1.23)
      .add(wa.z.mul(Math.PI))
      .add(dot(lp, V3(0.17, 0.31, 0.13)));
    const sway = clp(wa.x, 0, 1)
      .mul(sin(phase))
      .mul(u.wind.z)
      .add(clp(wa.y, 0, 1).mul(sin(bArg)).mul(u.wind.w));
    return u.wind.x.mul(gust).div(stiff).mul(sway);
  };

  const rotY = (v: N3, cy: THREE.Node<'float'>, sy: THREE.Node<'float'>): N3 =>
    V3(v.x.mul(cy).add(v.z.mul(sy)), v.y, v.z.mul(cy).sub(v.x.mul(sy)));

  mat.positionNode = Fn((): N3 => {
    const slot = u.slotBuf.element(bBase.add(instanceIndex));
    const tid = U(slot.x);
    const [d0, d1] = [u.treeBuf.element(tid.mul(2)), u.treeBuf.element(tid.mul(2).add(1))];
    const [tPos, yaw, sXZ, sY, seed] = [d0.xyz, d0.w, d1.x, d1.y, d1.w];
    vDith.assign(slot.y);
    vSeed.assign(seed);
    vTint.assign(mix(0.92, 1.08, frc(seed.mul(0.0137))));
    const [lp, ln, cy, sy] = [
      tsl.positionLocal.toVar(),
      tsl.normalLocal.toVar(),
      cos(yaw),
      sin(yaw),
    ];

    if (role === 'impostor') {
      const cY = lp.y.add(uv().y.mul(2.0).sub(1.0).mul(abs(lp.x)));
      const cLoc = V3(0.0, cY, 0.0);
      const d = u.cam.xyz.sub(tPos);
      const camL = V3(
        d.x.mul(cy).sub(d.z.mul(sy)).div(sXZ),
        d.y.div(sY),
        d.x.mul(sy).add(d.z.mul(cy)).div(sXZ),
      );
      const vd = nrm(camL.sub(cLoc));
      const right = sel(abs(vd.y).lessThan(0.999), nrm(cross(V3(0, 1, 0), vd)), V3(1, 0, 0));
      const up = nrm(cross(vd, right));
      lp.assign(cLoc.add(right.mul(lp.x)).add(up.mul(lp.y.sub(cY))));
      ln.assign(vd);
      vWT.assign(nrm(rotY(right, cy, sy)));
      vWB.assign(nrm(rotY(up, cy, sy)));
      const std = V3(vd.x, vd.z, vd.y);
      const n = std.div(max(abs(std.x).add(abs(std.y)).add(abs(std.z)), 1e-5));
      const fld = n.xy.toVar();
      If(n.z.lessThan(0.0), () => {
        const [sx, sy2] = [
          sel(fld.x.greaterThanEqual(0.0), F(1.0), F(-1.0)),
          sel(fld.y.greaterThanEqual(0.0), F(1.0), F(-1.0)),
        ];
        fld.assign(V2(F(1.0).sub(abs(fld.y)).mul(sx), F(1.0).sub(abs(fld.x)).mul(sy2)));
      });
      vOct.assign(fld.mul(0.5).add(0.5));
      vUv.assign(uv());
      vShell.assign(F(1.0));
    } else {
      lp.x.addAssign(calcWindX(u.time, seed, lp, tsl.attribute('_tree_wind', 'vec4')));
      vWT.assign(V3(cy, F(0.0), sy.negate()));
      if (role === 'foliage') {
        const sl = flr(frc(seed.mul(0.0431)).mul(16.0));
        vUv.assign(uv().add(V2(sl.mod(8.0).div(8.0), flr(sl.div(8.0)).div(8.0))));
        // Outward spherical crown dome normal + interior branch self-occlusion shell [0..1]
        const crownLocal = nrm(V3(lp.x, lp.y.sub(4.8).mul(0.78), lp.z));
        vWB.assign(nrm(rotY(crownLocal, cy, sy)));
        const radN = clp(len(lp.xz).div(3.3), 0.0, 1.0);
        const hgtN = sst(1.6, 8.8, lp.y);
        vShell.assign(clp(radN.mul(0.52).add(hgtN.mul(0.64)), 0.0, 1.0));
      } else {
        vUv.assign(uv());
        vWB.assign(V3(0, 1, 0));
        vShell.assign(sst(0.0, 1.8, lp.y));
      }
    }
    const [sx, sz] = [lp.x.mul(sXZ), lp.z.mul(sXZ)];
    vWN.assign(nrm(rotY(ln, cy, sy)));
    return V3(
      sx.mul(cy).add(sz.mul(sy)).add(tPos.x),
      lp.y.mul(sY).add(tPos.y),
      sz.mul(cy).sub(sx.mul(sy)).add(tPos.z),
    );
  })();

  if (role !== 'impostor') {
    mat.previousPositionNode = Fn((): N3 => {
      const tid = U(u.slotBuf.element(bBase.add(instanceIndex)).x);
      const [d0, d1] = [u.treeBuf.element(tid.mul(2)), u.treeBuf.element(tid.mul(2).add(1))];
      const [tPos, yaw, sXZ, sY, seed] = [d0.xyz, d0.w, d1.x, d1.y, d1.w];
      const [lp, cy, sy] = [tsl.positionGeometry.toVar(), cos(yaw), sin(yaw)];
      lp.x.addAssign(calcWindX(u.prevTime, seed, lp, tsl.attribute('_tree_wind', 'vec4')));
      const [sx, sz] = [lp.x.mul(sXZ), lp.z.mul(sXZ)];
      return V3(
        sx.mul(cy).add(sz.mul(sy)).add(tPos.x),
        lp.y.mul(sY).add(tPos.y),
        sz.mul(cy).sub(sx.mul(sy)).add(tPos.z),
      );
    })();
  }

  const sampleImp = (tex: THREE.Texture): N4 => {
    const cell = clp(flr(vOct.mul(8.0)), V2(0.0), V2(7.0));
    const cUv = V2(0.5).add(vUv.mul(127.0)).div(128.0);
    return texture(tex, cell.add(cUv).div(8.0));
  };
  const alb = role === 'impostor' ? sampleImp(albTex) : texture(albTex, vUv);
  const nr = role === 'impostor' ? sampleImp(nrTex) : texture(nrTex, vUv);
  const nt = nr.xyz.mul(2.0).sub(1.0);

  let worldN: N3;
  if (role === 'impostor') {
    // Unpack baked 3D crown normal in (worldRight, worldUp, worldVd) + macro crown hemisphere dome
    const impH = F(1.0).sub(vUv.y);
    const impR = clp(abs(vUv.x.sub(0.5)).mul(2.1), 0.0, 1.0);
    const impShell = clp(sst(0.14, 0.86, impH).mul(0.68).add(impR.mul(0.38)), 0.0, 1.0);
    const bakedN = nrm(
      vWT
        .mul(nt.x)
        .add(vWB.mul(nt.y))
        .add(vWN.mul(max(nt.z, 0.14))),
    );
    const domeN = nrm(
      vWT
        .mul(vUv.x.sub(0.5).mul(1.7))
        .add(vWB.mul(F(0.52).sub(vUv.y).mul(1.7).add(0.24)))
        .add(vWN.mul(0.56)),
    );
    worldN = nrm(mix(bakedN, domeN, 0.4));
    // Restore offline baker pre-darkening + lift botanical leaf brightness & saturation to harmonize with meadow grass
    const rawImp = alb.rgb.mul(F(2.75));
    const impLum = dot(rawImp, V3(0.2126, 0.7152, 0.0722));
    const restoredRgb = clp(
      mix(V3(impLum), rawImp, 1.22)
        .mul(V3(0.95, 1.06, 0.82))
        .mul(vTint)
        .mul(mix(0.72, 1.12, impShell)),
      0.0,
      1.0,
    );
    mat.colorNode = V4(restoredRgb, alb.a);
    mat.aoNode = mix(0.4, 1.0, impShell);
    mat.transmissionStrength = 0.34;
    mat.shellNode = impShell;
  } else if (role === 'foliage') {
    // Flip card normal by faceDirection BEFORE blending with outward 3D spherical crown dome normal (vWB)
    const cardN = nrm(vWN.mul(tsl.faceDirection));
    const cardB = nrm(cross(cardN, vWT));
    const pertCardN = nrm(cardN.add(vWT.mul(nt.x.mul(0.32))).add(cardB.mul(nt.y.mul(0.32))));
    worldN = nrm(mix(pertCardN, nrm(vWB), 0.58));
    const leafLum = dot(alb.rgb, V3(0.2126, 0.7152, 0.0722));
    const calLeaf = mix(V3(leafLum), alb.rgb, 1.24).mul(V3(1.34, 1.46, 1.08));
    const shadedRgb = clp(calLeaf.mul(vTint).mul(mix(0.68, 1.15, vShell)), 0.0, 1.0);
    mat.colorNode = V4(shadedRgb, alb.a);
    mat.aoNode = mix(0.38, 1.0, vShell);
    mat.transmissionStrength = 0.48;
    mat.shellNode = vShell;
  } else {
    const baseN = nrm(vWN);
    const trunkB = nrm(cross(baseN, vWT));
    worldN = nrm(baseN.add(vWT.mul(nt.x.mul(0.45))).add(trunkB.mul(nt.y.mul(0.45))));
    mat.colorNode = V4(alb.rgb.mul(vTint), alb.a);
    mat.aoNode = mix(0.54, 1.0, vShell);
  }

  const viewN = tsl.transformNormalByViewMatrix(worldN, tsl.cameraViewMatrix).normalize();
  mat.normalNode = viewN;
  const nDx = tsl.dFdx(viewN);
  const nDy = tsl.dFdy(viewN);
  const nVar = tsl.min(F(0.28), dot(nDx, nDx).add(dot(nDy, nDy))).mul(0.75);
  const baseR = role === 'foliage' ? mix(F(0.36), F(0.66), nr.a) : clp(nr.a, 0.54, 0.96);
  mat.roughnessNode = tsl.sqrt(clp(baseR.mul(baseR).add(nVar), 0.22, 0.96));
  mat.maskNode = Fn((): THREE.Node<'bool'> => {
    // Preserve distant mipmapped leaf alpha coverage so mid/far LOD 2 crowns stay lush rather than thinning out
    const camDist = len(tsl.positionWorld.sub(u.cam.xyz));
    const mipAlphaBoost = F(1.0).add(sst(55.0, 210.0, camDist).mul(0.58));
    const alphaOk =
      role === 'trunk' ? tsl.bool(true) : alb.a.mul(mipAlphaBoost).greaterThanEqual(0.45);
    const dithOk = tsl.bool(true).toVar();
    If(vDith.lessThan(30.5), () => {
      const inc = vDith.greaterThanEqual(15.5);
      const unit = sel(inc, vDith.sub(16.0), vDith).div(15.0);
      // Fine-grain world-space hash prevents both shadow-map dither shimmer and visible close-range diamond blocks
      const wCell = flr(tsl.positionWorld.xz.mul(230.0).add(tsl.positionWorld.y.mul(173.0)));
      const px = dot(wCell, V2(12.9898, 78.233)).add(vSeed.mul(0.7548));
      const noise = frc(sin(px).mul(43758.5453));
      dithOk.assign(sel(inc, noise.lessThan(unit), noise.greaterThanEqual(unit)));
    });
    return alphaOk.and(dithOk);
  })();
  return mat;
}

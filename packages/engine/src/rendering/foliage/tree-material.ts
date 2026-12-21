import * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';
import {
  DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY,
  IMPOSTOR_TEXTURE_ANISOTROPY,
  applyNormalVarianceRoughnessAa,
  computeFilteredFoliageSheenIntensity,
  computeMipPreservedAlphaCoverage,
  computeScreenSpaceDitherNoise,
  computeScreenSpaceNormalVariance,
  configureFoliageTextureAnisotropy,
} from './foliage-specular-aa';

export type TreeRole = 'trunk' | 'foliage' | 'impostor';
export type StorageV4 = ReturnType<typeof tsl.storage<'vec4'>>;
export type StorageV2 = ReturnType<typeof tsl.storage<'vec2'>>;
export type StorageU32 = ReturnType<typeof tsl.storage<'uint'>>;
export type UniformV4 = THREE.UniformNode<'vec4', THREE.Vector4>;
export type UniformF = THREE.UniformNode<'float', number>;

type N3 = THREE.Node<'vec3'>;
type N4 = THREE.Node<'vec4'>;

export interface ForestShadowCascadeUniforms {
  rowX: UniformV4;
  rowY: UniformV4;
  rect: UniformV4;
}

export interface ForestUniformBag {
  cnt: UniformF;
  cam: UniformV4;
  lod: UniformV4;
  wind: UniformV4;
  sunDir?: UniformV4 | undefined;
  time: UniformF;
  prevTime: UniformF;
  dt: UniformF;
  err: UniformV4;
  planes: readonly UniformV4[];
  shadowCasc?: ReadonlyArray<ForestShadowCascadeUniforms> | undefined;
  shadowCtl?: UniformV4 | undefined;
  treeBuf: StorageV4;
  lodBuf?: StorageV4 | undefined;
  slotBuf: StorageV2;
  indAtom?: StorageU32 | undefined;
}

type NodeBuilderWithPrevious = THREE.NodeBuilder & {
  needsPreviousData?: () => boolean;
};

function builderNeedsPreviousData(builder: THREE.NodeBuilder): boolean {
  return Boolean((builder as NodeBuilderWithPrevious).needsPreviousData?.());
}

const IMPOSTOR_BAKER_RESTORE_GAIN = 2.75;
const DISTANT_MIP_ALPHA_MAX_BOOST = 0.58;
const TREE_LEAF_DERIVATIVE_ALPHA_SCALE = 6.5;
const TREE_LEAF_MAX_DERIVATIVE_ALPHA_BOOST = 0.36;
const TREE_LEAF_ALPHA_CUTOFF = 0.45;
const TREE_FOLIAGE_MIN_BASE_ROUGHNESS = 0.46;
const TREE_FOLIAGE_MAX_BASE_ROUGHNESS = 0.76;
const TREE_TRUNK_IMPOSTOR_MIN_ROUGHNESS = 0.56;
const TREE_MAX_ROUGHNESS = 0.96;
const TREE_VARIANCE_ROUGHNESS_GAIN = 0.65;
const TREE_VARIANCE_ROUGHNESS_MAX_BOOST = 0.48;
const TREE_DISTANCE_ROUGHNESS_MAX_BOOST = 0.18;
const TREE_SHEEN_FRONT_EXPONENT = 36.0;
const TREE_SHEEN_FRONT_EXP_VARIANCE_DAMPING = 14.0;
const TREE_SHEEN_FRONT_GAIN = 0.16;
const TREE_SHEEN_FRONT_GAIN_VARIANCE_DAMPING = 3.6;
const TREE_SHEEN_FRONT_DISTANCE_FADE_M = [18.0, 85.0] as const;
const TREE_SHEEN_FRONT_DISTANCE_MIN_GAIN = 0.2;
const TREE_SHEEN_RIM_FRESNEL_EXPONENT = 2.8;
const TREE_SHEEN_RIM_FRESNEL_MIN_EXPONENT = 2.0;
const TREE_SHEEN_RIM_ALIGN_EXPONENT = 5.0;
const TREE_SHEEN_RIM_GAIN = 0.54;
const TREE_SHEEN_RIM_GAIN_VARIANCE_DAMPING = 2.8;
const TREE_SHEEN_RIM_DISTANCE_FADE_M = [24.0, 110.0] as const;
const TREE_SHEEN_RIM_DISTANCE_MIN_GAIN = 0.3;
const TREE_FOLIAGE_SUBPIXEL_UV_DERIVATIVE_RANGE = [0.0025, 0.014] as const;
const TREE_FOLIAGE_DOME_DISTANCE_FADE_M = [16.0, 68.0] as const;
const TREE_FOLIAGE_NORMAL_MAP_NEAR_STRENGTH = 0.32;
const TREE_FOLIAGE_NORMAL_MAP_FAR_STRENGTH = 0.06;
const TREE_FOLIAGE_DOME_NEAR_BLEND = 0.58;
const TREE_FOLIAGE_DOME_FAR_BLEND = 0.9;
const TREE_FOLIAGE_AO_NEAR_FLOOR = 0.38;
const TREE_FOLIAGE_AO_FAR_FLOOR = 0.58;

export class TreeStandardNodeMaterial extends THREE.MeshStandardNodeMaterial {
  previousPositionNode: N3 | null = null;
  transmissionStrength = 0;
  shellNode: THREE.Node<'float'> | null = null;
  normalVarianceNode: THREE.Node<'float'> | null = null;
  cameraDistanceNode: THREE.Node<'float'> | null = null;
  bucketBaseUniform: THREE.UniformNode<'uint', number> | null = null;

  override setupPosition(builder: THREE.NodeBuilder): THREE.Node {
    const pos = super.setupPosition(builder);
    if (builderNeedsPreviousData(builder)) {
      tsl.positionPrevious.assign(this.previousPositionNode ?? pos);
    }
    return pos;
  }

  override setupLightingModel() {
    const model = super.setupLightingModel();
    if (this.transmissionStrength <= 0) {
      return model;
    }
    const origDirect = model.direct.bind(model);
    const transStrength = this.transmissionStrength;
    const shell = this.shellNode ?? tsl.float(1.0);
    const normalVariance = this.normalVarianceNode ?? tsl.float(0.0);
    const cameraDistanceMeters = this.cameraDistanceNode ?? tsl.float(0.0);
    model.direct = (input, b) => {
      origDirect(input, b);
      const lightDirection = input.lightDirection as N3;
      const lightColor = input.lightColor as N3;
      const directDiffuse = input.reflectedLight.directDiffuse as N3;
      const directSpecular = input.reflectedLight.directSpecular as N3;
      const nDotL = tsl.normalView.dot(lightDirection);
      const wrapBack = tsl.clamp(nDotL.negate().add(0.26), 0.0, 1.0);
      const viewDir = tsl.positionViewDirection.negate();
      const viewAlign = viewDir.dot(lightDirection).saturate();
      const clampedShell = tsl.clamp(shell, 0.0, 1.0);
      const outerShell = tsl.pow(clampedShell, 1.4);
      const chlorophyllTransmissionTint = tsl.diffuseColor.rgb.mul(tsl.vec3(0.76, 1.28, 0.22));
      const scatter = wrapBack
        .mul(0.2)
        .mul(clampedShell)
        .add(tsl.pow(viewAlign, 4.4).mul(0.82))
        .mul(outerShell);
      const rawTrans = chlorophyllTransmissionTint
        .mul(transStrength / Math.PI)
        .mul(scatter)
        .mul(lightColor);
      const tLum = tsl.dot(rawTrans, tsl.vec3(0.2126, 0.7152, 0.0722));
      directDiffuse.addAssign(rawTrans.div(tsl.float(1.0).add(tLum.mul(1.15))));

      const filteredSheenIntensity = computeFilteredFoliageSheenIntensity({
        normalView: tsl.normalView,
        lightDirection,
        viewDirection: viewDir,
        nDotL,
        viewAlign,
        normalVariance,
        cameraDistanceMeters,
        frontExponent: TREE_SHEEN_FRONT_EXPONENT,
        frontExponentVarianceDamping: TREE_SHEEN_FRONT_EXP_VARIANCE_DAMPING,
        frontGain: TREE_SHEEN_FRONT_GAIN,
        frontGainVarianceDamping: TREE_SHEEN_FRONT_GAIN_VARIANCE_DAMPING,
        frontDistanceFadeRangeMeters: TREE_SHEEN_FRONT_DISTANCE_FADE_M,
        frontDistanceMinGain: TREE_SHEEN_FRONT_DISTANCE_MIN_GAIN,
        rimFresnelExponent: TREE_SHEEN_RIM_FRESNEL_EXPONENT,
        rimFresnelMinExponent: TREE_SHEEN_RIM_FRESNEL_MIN_EXPONENT,
        rimAlignExponent: TREE_SHEEN_RIM_ALIGN_EXPONENT,
        rimGain: TREE_SHEEN_RIM_GAIN,
        rimGainVarianceDamping: TREE_SHEEN_RIM_GAIN_VARIANCE_DAMPING,
        rimDistanceFadeRangeMeters: TREE_SHEEN_RIM_DISTANCE_FADE_M,
        rimDistanceMinGain: TREE_SHEEN_RIM_DISTANCE_MIN_GAIN,
      });
      const rawSheen = lightColor
        .mul(tsl.vec3(1.24, 0.9, 0.32))
        .mul(filteredSheenIntensity)
        .mul(outerShell);
      const sLum = tsl.dot(rawSheen, tsl.vec3(0.2126, 0.7152, 0.0722));
      directSpecular.addAssign(rawSheen.div(tsl.float(1.0).add(sLum.mul(0.95))));
    };
    return model;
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
  const targetAnisotropy =
    role === 'impostor' ? IMPOSTOR_TEXTURE_ANISOTROPY : DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY;
  configureFoliageTextureAnisotropy(albTex, targetAnisotropy);
  configureFoliageTextureAnisotropy(nrTex, targetAnisotropy);
  const mat = new TreeStandardNodeMaterial({
    side: role === 'trunk' ? THREE.FrontSide : THREE.DoubleSide,
    metalness: 0.0,
    roughness: role === 'trunk' ? 0.86 : 0.74,
  });
  const vUv = varying(V2(0, 0), `vTUv_${role}`);
  const vTint = varying(F(1.0), `vTTint_${role}`);
  const vDith = varying(F(31.0), `vTDith_${role}`);
  const vWN = varying(V3(0, 1, 0), `vTN_${role}`);
  const vWT = varying(V3(1, 0, 0), `vTT_${role}`);
  const vWB = varying(V3(0, 1, 0), `vTB_${role}`);
  const vShell = varying(F(1.0), `vTShell_${role}`);
  const vOct = varying(V2(0.5, 0.5), `vTOct_${role}`);
  const sharedRoleBucketBaseUniform = tsl.uniform(bIdx * residentCap, 'uint');
  mat.bucketBaseUniform = sharedRoleBucketBaseUniform;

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
    const slot = u.slotBuf.element(sharedRoleBucketBaseUniform.add(instanceIndex));
    const tid = U(slot.x);
    const [d0, d1] = [u.treeBuf.element(tid.mul(2)), u.treeBuf.element(tid.mul(2).add(1))];
    const [tPos, yaw, sXZ, sY, seed] = [d0.xyz, d0.w, d1.x, d1.y, d1.w];
    vDith.assign(slot.y);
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
        const sphericalCrownDomeNormal = nrm(V3(lp.x, lp.y.sub(4.8).mul(0.78), lp.z));
        vWB.assign(nrm(rotY(sphericalCrownDomeNormal, cy, sy)));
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
      const tid = U(u.slotBuf.element(sharedRoleBucketBaseUniform.add(instanceIndex)).x);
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
  const cameraDistanceMeters = len(tsl.positionWorld.sub(u.cam.xyz));

  let worldN: N3;
  if (role === 'impostor') {
    const impH = F(1.0).sub(vUv.y);
    const impR = clp(abs(vUv.x.sub(0.5)).mul(2.1), 0.0, 1.0);
    const impShell = clp(sst(0.14, 0.86, impH).mul(0.68).add(impR.mul(0.38)), 0.0, 1.0);
    const bakedCrownNormal = nrm(
      vWT
        .mul(nt.x)
        .add(vWB.mul(nt.y))
        .add(vWN.mul(max(nt.z, 0.14))),
    );
    const hemisphereDomeNormal = nrm(
      vWT
        .mul(vUv.x.sub(0.5).mul(1.7))
        .add(vWB.mul(F(0.52).sub(vUv.y).mul(1.7).add(0.24)))
        .add(vWN.mul(0.56)),
    );
    worldN = nrm(mix(bakedCrownNormal, hemisphereDomeNormal, 0.4));
    const restoredBakerAlbedo = alb.rgb.mul(F(IMPOSTOR_BAKER_RESTORE_GAIN));
    const impLum = dot(restoredBakerAlbedo, V3(0.2126, 0.7152, 0.0722));
    const restoredRgb = clp(
      mix(V3(impLum), restoredBakerAlbedo, 1.22)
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
    const uvDerivative = max(tsl.fwidth(vUv.x), tsl.fwidth(vUv.y));
    const subpixelLeafFactor = clp(
      max(
        sst(
          TREE_FOLIAGE_SUBPIXEL_UV_DERIVATIVE_RANGE[0],
          TREE_FOLIAGE_SUBPIXEL_UV_DERIVATIVE_RANGE[1],
          uvDerivative,
        ),
        sst(
          TREE_FOLIAGE_DOME_DISTANCE_FADE_M[0],
          TREE_FOLIAGE_DOME_DISTANCE_FADE_M[1],
          cameraDistanceMeters,
        ),
      ),
      0.0,
      1.0,
    );
    const normalDetailStrength = mix(
      F(TREE_FOLIAGE_NORMAL_MAP_NEAR_STRENGTH),
      F(TREE_FOLIAGE_NORMAL_MAP_FAR_STRENGTH),
      subpixelLeafFactor,
    );
    const crownDomeBlend = mix(
      F(TREE_FOLIAGE_DOME_NEAR_BLEND),
      F(TREE_FOLIAGE_DOME_FAR_BLEND),
      subpixelLeafFactor,
    );
    const faceFlippedCardNormal = nrm(vWN.mul(tsl.faceDirection));
    const cardB = nrm(cross(faceFlippedCardNormal, vWT));
    const pertCardN = nrm(
      faceFlippedCardNormal
        .add(vWT.mul(nt.x.mul(normalDetailStrength)))
        .add(cardB.mul(nt.y.mul(normalDetailStrength))),
    );
    worldN = nrm(mix(pertCardN, nrm(vWB), crownDomeBlend));
    const leafLum = dot(alb.rgb, V3(0.2126, 0.7152, 0.0722));
    const calLeaf = mix(V3(leafLum), alb.rgb, 1.24).mul(V3(1.34, 1.46, 1.08));
    const shadedRgb = clp(calLeaf.mul(vTint).mul(mix(0.68, 1.15, vShell)), 0.0, 1.0);
    mat.colorNode = V4(shadedRgb, alb.a);
    const foliageInteriorAoFloor = mix(
      F(TREE_FOLIAGE_AO_NEAR_FLOOR),
      F(TREE_FOLIAGE_AO_FAR_FLOOR),
      subpixelLeafFactor,
    );
    mat.aoNode = mix(foliageInteriorAoFloor, F(1.0), vShell);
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
  const normalVariance = computeScreenSpaceNormalVariance(viewN);
  mat.normalNode = viewN;
  mat.normalVarianceNode = normalVariance;
  mat.cameraDistanceNode = cameraDistanceMeters;
  const baseR =
    role === 'foliage'
      ? mix(F(TREE_FOLIAGE_MIN_BASE_ROUGHNESS), F(TREE_FOLIAGE_MAX_BASE_ROUGHNESS), nr.a)
      : clp(nr.a, TREE_TRUNK_IMPOSTOR_MIN_ROUGHNESS, TREE_MAX_ROUGHNESS);
  const distantRoughnessBoost =
    role === 'trunk'
      ? F(0.0)
      : sst(22.0, 95.0, cameraDistanceMeters).mul(TREE_DISTANCE_ROUGHNESS_MAX_BOOST);
  mat.roughnessNode = applyNormalVarianceRoughnessAa({
    baseRoughness: baseR,
    normalVariance,
    varianceGain: TREE_VARIANCE_ROUGHNESS_GAIN,
    maxVarianceBoost: TREE_VARIANCE_ROUGHNESS_MAX_BOOST,
    minRoughness: TREE_FOLIAGE_MIN_BASE_ROUGHNESS,
    maxRoughness: TREE_MAX_ROUGHNESS,
    distanceBoost: distantRoughnessBoost,
  });
  mat.maskNode = Fn((): THREE.Node<'bool'> => {
    const distantAlphaBoost = sst(55.0, 210.0, cameraDistanceMeters).mul(
      DISTANT_MIP_ALPHA_MAX_BOOST,
    );
    const coveredAlpha = computeMipPreservedAlphaCoverage(
      alb.a,
      vUv,
      TREE_LEAF_DERIVATIVE_ALPHA_SCALE,
      TREE_LEAF_MAX_DERIVATIVE_ALPHA_BOOST,
      distantAlphaBoost,
    );
    const alphaOk =
      role === 'trunk' ? tsl.bool(true) : coveredAlpha.greaterThanEqual(TREE_LEAF_ALPHA_CUTOFF);
    const dithOk = tsl.bool(true).toVar();
    If(vDith.lessThan(30.5), () => {
      const inc = vDith.greaterThanEqual(15.5);
      const unit = sel(inc, vDith.sub(16.0), vDith).div(15.0);
      const screenNoise = computeScreenSpaceDitherNoise();
      dithOk.assign(sel(inc, screenNoise.lessThan(unit), screenNoise.greaterThanEqual(unit)));
    });
    return alphaOk.and(dithOk);
  })();
  return mat;
}

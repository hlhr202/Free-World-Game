import {
  Box3,
  DoubleSide,
  FrontSide,
  Mesh,
  MeshStandardNodeMaterial,
  RepeatWrapping,
  Vector3,
  type BufferGeometry,
  type Group,
  type InstancedMesh,
  type Matrix4,
  type Node,
  type NodeBuilder,
  type StorageBufferAttribute,
  type Texture,
  type UniformNode,
  type Vector4,
} from 'three/webgpu';
import * as tsl from 'three/tsl';
import {
  DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY,
  applyNormalVarianceRoughnessAa,
  computeFilteredFoliageSheenIntensity,
  computeMipPreservedAlphaCoverage,
  computeScreenSpaceNormalVariance,
  configureFoliageTextureAnisotropy,
} from './foliage-specular-aa';

export interface RockInstanceMetadata {
  id: string;
  position: [number, number, number];
  yawRadians: number;
  scaleXZ: number;
  scaleY: number;
  variantIndex: number;
  boundingRadiusM: number;
  halfExtents: [number, number, number];
}

export interface SparseFoliageDiagnostics {
  loaded: boolean;
  foliageInstanceCount: number;
  rockInstanceCount: number;
  meshBatchCount: number;
  densityScale: number;
}

export interface PrototypeVariant {
  geometry: BufferGeometry;
  midGeometry: BufferGeometry | null;
  baseHalfExtents: [number, number, number];
  baseRadius: number;
  instancedMesh: InstancedMesh | null;
  farInstancedMesh: InstancedMesh | null;
  matrices: Matrix4[];
  positions: Vector3[];
}

export function extractFirstMeshGeometry(root: Group): BufferGeometry | null {
  let found: BufferGeometry | null = null;
  root.traverse((obj) => {
    if (!found && (obj as Mesh).isMesh && (obj as Mesh).geometry) found = (obj as Mesh).geometry;
  });
  return found;
}

export function buildSparsePrototypeVariants(
  scenes: Group[],
  midScenes?: Group[],
): PrototypeVariant[] {
  const [box, size] = [new Box3(), new Vector3()];
  return scenes.map((scene, idx) => {
    const src = extractFirstMeshGeometry(scene);
    const geometry = src ? src.clone() : new Mesh().geometry;
    const midScene = midScenes?.[idx];
    const midSrc = midScene ? extractFirstMeshGeometry(midScene) : null;
    const midGeometry = midSrc ? midSrc.clone() : null;
    geometry.computeBoundingBox();
    box.copy(
      geometry.boundingBox ?? new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1, 0.5)),
    );
    box.getSize(size);
    const [hx, hy, hz] = [
      Math.max(0.2, size.x * 0.5),
      Math.max(0.2, size.y * 0.5),
      Math.max(0.2, size.z * 0.5),
    ];
    return {
      geometry,
      midGeometry,
      baseHalfExtents: [hx, hy, hz],
      baseRadius: Math.hypot(hx, hy, hz),
      instancedMesh: null,
      farInstancedMesh: null,
      matrices: [],
      positions: [],
    };
  });
}

type NodeBuilderWithPrevious = NodeBuilder & {
  needsPreviousData?: () => boolean;
};

function builderNeedsPreviousData(builder: NodeBuilder): boolean {
  return Boolean((builder as NodeBuilderWithPrevious).needsPreviousData?.());
}

const SECONDARY_STEM_HANDOFF_RANGE_M = [35.5, 44.0] as const;
const SPARSE_DERIVATIVE_ALPHA_SCALE = 8.0;
const SPARSE_MAX_DERIVATIVE_ALPHA_BOOST = 0.55;
const SPARSE_ALPHA_CUTOFF = 0.38;
const WILDFLOWER_DERIVATIVE_ALPHA_SCALE = 10.0;
const WILDFLOWER_MAX_DERIVATIVE_ALPHA_BOOST = 0.72;
const WILDFLOWER_ALPHA_CUTOFF = 0.28;
const SPARSE_MIN_ROUGHNESS = 0.46;
const SPARSE_MAX_ROUGHNESS = 0.96;
const SPARSE_VARIANCE_ROUGHNESS_GAIN = 0.72;
const SPARSE_VARIANCE_ROUGHNESS_MAX_BOOST = 0.5;
const SPARSE_DISTANCE_ROUGHNESS_MAX_BOOST = 0.22;
const SPARSE_SHEEN_FRONT_EXPONENT = 24.0;
const SPARSE_SHEEN_FRONT_EXP_VARIANCE_DAMPING = 12.0;
const SPARSE_SHEEN_FRONT_GAIN = 0.36;
const SPARSE_SHEEN_FRONT_GAIN_VARIANCE_DAMPING = 3.6;
const SPARSE_SHEEN_FRONT_DISTANCE_FADE_M = [14.0, 64.0] as const;
const SPARSE_SHEEN_FRONT_DISTANCE_MIN_GAIN = 0.2;
const SPARSE_SHEEN_RIM_FRESNEL_EXPONENT = 2.5;
const SPARSE_SHEEN_RIM_FRESNEL_MIN_EXPONENT = 1.8;
const SPARSE_SHEEN_RIM_ALIGN_EXPONENT = 4.2;
const SPARSE_SHEEN_RIM_GAIN = 0.68;
const SPARSE_SHEEN_RIM_GAIN_VARIANCE_DAMPING = 3.0;
const SPARSE_SHEEN_RIM_DISTANCE_FADE_M = [16.0, 72.0] as const;
const SPARSE_SHEEN_RIM_DISTANCE_MIN_GAIN = 0.28;
const SPARSE_SUBPIXEL_UV_DERIVATIVE_RANGE = [0.012, 0.055] as const;
const SPARSE_CANOPY_NORMAL_DISTANCE_RANGE_M = [12.0, 48.0] as const;
const SPARSE_CANOPY_NORMAL_MAX_BLEND = 0.82;

const {
  Fn,
  If,
  attribute,
  clamp,
  cos,
  dot,
  float,
  instanceIndex,
  max,
  mix,
  normalize,
  positionGeometry,
  positionLocal,
  positionPrevious,
  select,
  sin,
  smoothstep,
  sqrt,
  storage,
  texture,
  transformNormalByViewMatrix,
  uint,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} = tsl;

export class SparseFoliageNodeMaterial extends MeshStandardNodeMaterial {
  currDisplacementNode: Node<'vec3'> | null = null;
  prevDisplacementNode: Node<'vec3'> | null = null;
  previousWorldPositionNode: Node<'vec3'> | null = null;
  staticWorldPrevious = false;
  transmissionStrength = 0;
  bladeHeightNode: Node<'float'> | null = null;
  normalVarianceNode: Node<'float'> | null = null;
  cameraDistanceNode: Node<'float'> | null = null;

  override setupPosition(builder: NodeBuilder): Node {
    const pos = super.setupPosition(builder);
    if (builderNeedsPreviousData(builder)) {
      if (this.previousWorldPositionNode) positionPrevious.assign(this.previousWorldPositionNode);
      else if (this.staticWorldPrevious) positionPrevious.assign(pos);
      else if (this.currDisplacementNode && this.prevDisplacementNode)
        positionPrevious.assign(
          (pos as Node<'vec3'>).sub(this.currDisplacementNode).add(this.prevDisplacementNode),
        );
      else if (this.prevDisplacementNode) positionPrevious.addAssign(this.prevDisplacementNode);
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
    const hNode = this.bladeHeightNode ?? float(0.6);
    const explicitNormalVariance = this.normalVarianceNode;
    const explicitCameraDistance = this.cameraDistanceNode;
    model.direct = (input, b) => {
      origDirect(input, b);
      const lightDirection = input.lightDirection as Node<'vec3'>;
      const lightColor = input.lightColor as Node<'vec3'>;
      const directDiffuse = input.reflectedLight.directDiffuse as Node<'vec3'>;
      const directSpecular = input.reflectedLight.directSpecular as Node<'vec3'>;
      const nDotL = tsl.normalView.dot(lightDirection);
      const wrapBack = clamp(nDotL.negate().add(0.3), 0.0, 1.0);
      const viewDir = tsl.positionViewDirection.negate();
      const viewAlign = viewDir.dot(lightDirection).saturate();
      const scatter = wrapBack.mul(0.38).add(tsl.pow(viewAlign, 2.8).mul(0.88)).mul(hNode);
      const lum = dot(tsl.diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      const transTint = mix(vec3(lum), tsl.diffuseColor.rgb, 0.9).mul(vec3(1.22, 1.03, 0.52));
      const rawTrans = transTint
        .mul(transStrength / Math.PI)
        .mul(scatter)
        .mul(lightColor);
      const tLum = dot(rawTrans, vec3(0.2126, 0.7152, 0.0722));
      directDiffuse.addAssign(rawTrans.div(float(1.0).add(tLum.mul(0.4))));

      const normalVariance =
        explicitNormalVariance ?? computeScreenSpaceNormalVariance(tsl.normalView);
      const cameraDistanceMeters = explicitCameraDistance ?? tsl.positionView.length();
      const filteredSheenIntensity = computeFilteredFoliageSheenIntensity({
        normalView: tsl.normalView,
        lightDirection,
        viewDirection: viewDir,
        nDotL,
        viewAlign,
        normalVariance,
        cameraDistanceMeters,
        frontExponent: SPARSE_SHEEN_FRONT_EXPONENT,
        frontExponentVarianceDamping: SPARSE_SHEEN_FRONT_EXP_VARIANCE_DAMPING,
        frontGain: SPARSE_SHEEN_FRONT_GAIN,
        frontGainVarianceDamping: SPARSE_SHEEN_FRONT_GAIN_VARIANCE_DAMPING,
        frontDistanceFadeRangeMeters: SPARSE_SHEEN_FRONT_DISTANCE_FADE_M,
        frontDistanceMinGain: SPARSE_SHEEN_FRONT_DISTANCE_MIN_GAIN,
        rimFresnelExponent: SPARSE_SHEEN_RIM_FRESNEL_EXPONENT,
        rimFresnelMinExponent: SPARSE_SHEEN_RIM_FRESNEL_MIN_EXPONENT,
        rimAlignExponent: SPARSE_SHEEN_RIM_ALIGN_EXPONENT,
        rimGain: SPARSE_SHEEN_RIM_GAIN,
        rimGainVarianceDamping: SPARSE_SHEEN_RIM_GAIN_VARIANCE_DAMPING,
        rimDistanceFadeRangeMeters: SPARSE_SHEEN_RIM_DISTANCE_FADE_M,
        rimDistanceMinGain: SPARSE_SHEEN_RIM_DISTANCE_MIN_GAIN,
      });
      const rawSheen = lightColor
        .mul(vec3(1.24, 0.92, 0.36))
        .mul(filteredSheenIntensity)
        .mul(hNode);
      const sLum = dot(rawSheen, vec3(0.2126, 0.7152, 0.0722));
      directSpecular.addAssign(rawSheen.div(float(1.0).add(sLum.mul(0.36))));
    };
    return model;
  }
}

export function createStaticRockMaterial(
  diffTex: Texture,
  norTex: Texture,
  roughTex: Texture,
): SparseFoliageNodeMaterial {
  for (const t of [diffTex, norTex, roughTex]) {
    t.flipY = false;
    t.wrapS = t.wrapT = RepeatWrapping;
    configureFoliageTextureAnisotropy(t, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
    t.needsUpdate = true;
  }
  const mat = new SparseFoliageNodeMaterial({
    side: FrontSide,
    metalness: 0.0,
    map: diffTex,
    normalMap: norTex,
    roughnessMap: roughTex,
    roughness: 1.0,
  });
  mat.aoNode = mix(float(0.56), float(1.0), smoothstep(-0.08, 0.28, positionGeometry.y));
  mat.staticWorldPrevious = true;
  return mat;
}

export function createWindSparseFoliageMaterial(
  albedoTex: Texture,
  normRoughTex: Texture,
  windScale: number,
  uWind: UniformNode<'vec4', Vector4>,
  uTime: UniformNode<'float', number>,
  uPrevTime: UniformNode<'float', number>,
): SparseFoliageNodeMaterial {
  configureFoliageTextureAnisotropy(albedoTex, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
  configureFoliageTextureAnisotropy(normRoughTex, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
  const mat = new SparseFoliageNodeMaterial({
    side: DoubleSide,
    metalness: 0.0,
    normalMap: normRoughTex,
  });

  const texUv = uv();
  const alb = texture(albedoTex, texUv);
  const nr = texture(normRoughTex, texUv);
  const bladeHeight = float(1.0).sub(clamp(texUv.y, 0.0, 1.0));
  const normalVariance = computeScreenSpaceNormalVariance(tsl.normalView);
  const cameraDistanceMeters = tsl.positionView.length();
  const distantRoughnessBoost = smoothstep(14.0, 64.0, cameraDistanceMeters).mul(
    SPARSE_DISTANCE_ROUGHNESS_MAX_BOOST,
  );
  const coveredAlpha = computeMipPreservedAlphaCoverage(
    alb.a,
    texUv,
    SPARSE_DERIVATIVE_ALPHA_SCALE,
    SPARSE_MAX_DERIVATIVE_ALPHA_BOOST,
  );

  const lum = dot(alb.rgb, vec3(0.2126, 0.7152, 0.0722));
  const calibrated = mix(vec3(lum), alb.rgb, 0.96).mul(vec3(0.98, 1.05, 0.88));
  const rootTip = mix(0.84, 1.12, bladeHeight);
  mat.colorNode = vec4(calibrated.mul(rootTip), alb.a);
  mat.roughnessNode = applyNormalVarianceRoughnessAa({
    baseRoughness: clamp(nr.a, 0.48, 0.92),
    normalVariance,
    varianceGain: SPARSE_VARIANCE_ROUGHNESS_GAIN,
    maxVarianceBoost: SPARSE_VARIANCE_ROUGHNESS_MAX_BOOST,
    minRoughness: SPARSE_MIN_ROUGHNESS,
    maxRoughness: SPARSE_MAX_ROUGHNESS,
    distanceBoost: distantRoughnessBoost,
  });
  const sparseUvFootprint = max(tsl.fwidth(texUv.x), tsl.fwidth(texUv.y));
  const sparseSubpixelBlend = clamp(
    max(
      smoothstep(
        SPARSE_SUBPIXEL_UV_DERIVATIVE_RANGE[0],
        SPARSE_SUBPIXEL_UV_DERIVATIVE_RANGE[1],
        sparseUvFootprint,
      ),
      smoothstep(
        SPARSE_CANOPY_NORMAL_DISTANCE_RANGE_M[0],
        SPARSE_CANOPY_NORMAL_DISTANCE_RANGE_M[1],
        cameraDistanceMeters,
      ),
    ),
    0.0,
    1.0,
  );
  mat.aoNode = mix(
    mix(float(0.46), float(0.66), sparseSubpixelBlend),
    float(1.0),
    smoothstep(0.0, 0.42, bladeHeight),
  );
  mat.maskNode = coveredAlpha.greaterThanEqual(SPARSE_ALPHA_CUTOFF);
  mat.transmissionStrength = 0.5;
  mat.bladeHeightNode = bladeHeight;
  mat.normalVarianceNode = normalVariance;
  mat.cameraDistanceNode = cameraDistanceMeters;

  const evalWindDisp = (timeNode: Node<'float'>, worldXZ: Node<'vec2'>) => {
    const groundWind = attribute('_ground_wind', 'vec4');
    const bend = clamp(groundWind.x, 0.0, 1.0).mul(clamp(positionGeometry.y.mul(2.0), 0.0, 1.0));
    const phase = dot(worldXZ, uWind.xy)
      .mul(0.55)
      .add(groundWind.z.mul(Math.PI * 2));
    const sway = sin(timeNode.mul(uWind.w).add(phase)).mul(uWind.z).mul(windScale).mul(bend);
    return vec3(uWind.x.mul(sway), float(0.0), uWind.y.mul(sway));
  };

  const currDisp = Fn(() => evalWindDisp(uTime, positionLocal.xz))();
  mat.positionNode = Fn(() => positionLocal.add(currDisp))();
  mat.currDisplacementNode = currDisp;
  mat.prevDisplacementNode = Fn(() => evalWindDisp(uPrevTime, positionLocal.xz))();
  return mat;
}

export function createWildflowerClusterMaterial(
  albedoTex: Texture,
  normRoughTex: Texture,
  instanceAttr: StorageBufferAttribute,
  ringTag: number,
  uWind: UniformNode<'vec4', Vector4>,
  uTime: UniformNode<'float', number>,
  uPrevTime: UniformNode<'float', number>,
  uFocusTrack?: UniformNode<'vec4', Vector4>,
  directCount?: { storage: StorageBufferAttribute; index: number },
): SparseFoliageNodeMaterial {
  albedoTex.wrapS = albedoTex.wrapT = RepeatWrapping;
  normRoughTex.wrapS = normRoughTex.wrapT = RepeatWrapping;
  configureFoliageTextureAnisotropy(albedoTex, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
  configureFoliageTextureAnisotropy(normRoughTex, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
  const mat = new SparseFoliageNodeMaterial({ side: DoubleSide, metalness: 0.0 });
  const instBuf = storage<'vec4'>(instanceAttr, 'vec4', instanceAttr.count).toReadOnly();
  const countBuf = directCount
    ? storage<'uint'>(directCount.storage, 'uint', directCount.storage.count).toReadOnly()
    : null;
  const countIdx = directCount?.index ?? 0;

  const vUv = varying(vec2(0, 0), `vWfUv_${ringTag}`);
  const vPal = varying(float(0), `vWfPal_${ringTag}`);
  const vTint = varying(float(1), `vWfTint_${ringTag}`);
  const vHgt = varying(float(0), `vWfHgt_${ringTag}`);
  const vWN = varying(vec3(0, 1, 0), `vWfN_${ringTag}`);

  const evalWorldPos = (timeNode: Node<'float'>, srcPos: Node<'vec3'>, writeVaryings: boolean) => {
    const base = instanceIndex.mul(2);
    const d0 = instBuf.element(base);
    const d1 = instBuf.element(base.add(1));
    const meta = attribute('aFlowerMeta', 'vec4');
    const [wx, wy, wz, yaw] = [d0.x, d0.y, d0.z, d0.w];
    const [sXZ, sY, palette, seedPhase] = [d1.x, d1.y, d1.z, d1.w];
    let secondaryStemFade: Node<'float'> = float(1.0);
    if (ringTag === 1 && uFocusTrack) {
      const fXZ = writeVaryings ? uFocusTrack.xy : uFocusTrack.zw;
      const fDist = tsl.length(vec2(wx, wz).sub(fXZ));
      secondaryStemFade = select(
        meta.z.greaterThanEqual(1.5),
        float(1.0).sub(
          smoothstep(SECONDARY_STEM_HANDOFF_RANGE_M[0], SECONDARY_STEM_HANDOFF_RANGE_M[1], fDist),
        ),
        float(1.0),
      );
    }
    const [cy, sy] = [cos(yaw), sin(yaw)];
    const lx = srcPos.x.mul(sXZ).mul(secondaryStemFade);
    const ly = srcPos.y.mul(sY).mul(secondaryStemFade);
    const lz = srcPos.z.mul(sXZ).mul(secondaryStemFade);
    const rx = lx.mul(cy).add(lz.mul(sy));
    const rz = lz.mul(cy).sub(lx.mul(sy));
    const phase = wx.mul(uWind.x).add(wz.mul(uWind.y)).mul(0.48).add(seedPhase).add(meta.y);
    const gust = float(0.75).add(sin(timeNode.mul(0.7).add(seedPhase)).mul(0.28));
    const sway = sin(timeNode.mul(uWind.w).add(phase))
      .mul(uWind.z)
      .mul(0.36)
      .mul(gust)
      .mul(meta.x)
      .mul(secondaryStemFade);
    if (writeVaryings) {
      vUv.assign(uv());
      vPal.assign(tsl.fract(palette.add(tsl.fract(meta.z).mul(0.08))));
      vTint.assign(mix(float(0.9), float(1.12), tsl.fract(seedPhase.mul(0.3183))));
      vHgt.assign(meta.w);
      const ln = tsl.normalLocal;
      const wnx = ln.x.mul(cy).add(ln.z.mul(sy));
      const wnz = ln.z.mul(cy).sub(ln.x.mul(sy));
      vWN.assign(normalize(vec3(wnx, ln.y.add(meta.w.mul(0.55)), wnz)));
    }
    return vec3(
      wx.add(rx).add(uWind.x.mul(sway)),
      wy.add(ly).sub(sway.abs().mul(0.12)),
      wz.add(rz).add(uWind.y.mul(sway)),
    );
  };

  const evalGuardedPos = (timeNode: Node<'float'>, srcPos: Node<'vec3'>, writeVaryings: boolean) =>
    Fn((): Node<'vec3'> => {
      if (!countBuf) return evalWorldPos(timeNode, srcPos, writeVaryings);
      const outPos = vec3(0.0, -10000.0, 0.0).toVar();
      If(instanceIndex.lessThan(countBuf.element(uint(countIdx))), () => {
        outPos.assign(evalWorldPos(timeNode, srcPos, writeVaryings));
      });
      return outPos;
    })();

  mat.positionNode = evalGuardedPos(uTime, positionLocal, true);
  mat.previousWorldPositionNode = evalGuardedPos(uPrevTime, positionGeometry, false);

  const alb = texture(albedoTex, vUv);
  const nr = texture(normRoughTex, vUv);
  const greenExcess = alb.g.sub(max(alb.r, alb.b));
  const nonGreenPetalTexelMask = float(1.0).sub(smoothstep(-0.015, 0.065, greenExcess));
  const petalCrownMask = nonGreenPetalTexelMask.mul(smoothstep(0.42, 0.62, vHgt));

  const leafLum = dot(alb.rgb, vec3(0.2126, 0.7152, 0.0722));
  const stemLeafCol = mix(vec3(leafLum), alb.rgb, 0.9)
    .mul(vec3(0.86, 0.98, 0.78))
    .mul(mix(0.76, 1.06, vHgt));

  const petalLum = clamp(dot(alb.rgb, vec3(0.38, 0.5, 0.12)), 0.08, 1.0);
  const petalTone = mix(float(0.62), float(1.18), sqrt(petalLum));
  const throatMask = clamp(alb.r.sub(alb.g).mul(2.8), 0.0, 0.85);

  const palGold = vec3(1.16, 0.8, 0.06).mul(petalTone);
  const palIvory = mix(vec3(1.04, 1.0, 0.9).mul(petalTone), vec3(1.08, 0.72, 0.08), throatMask);
  const palViolet = mix(
    vec3(0.42, 0.32, 1.08).mul(petalTone),
    vec3(1.0, 0.82, 0.22),
    throatMask.mul(0.75),
  );
  const palCoral = mix(
    vec3(1.14, 0.34, 0.13).mul(petalTone),
    vec3(1.06, 0.78, 0.12),
    throatMask.mul(0.65),
  );
  const blossomCol = select(
    vPal.lessThan(0.3),
    palGold,
    select(vPal.lessThan(0.56), palIvory, select(vPal.lessThan(0.8), palViolet, palCoral)),
  ).mul(vTint);

  const finalRgb = mix(stemLeafCol, blossomCol, petalCrownMask);
  const backfaceSafeNormal = normalize(
    vec3(
      vWN.x.mul(tsl.faceDirection),
      tsl.abs(vWN.y).mul(0.75).add(0.25),
      vWN.z.mul(tsl.faceDirection),
    ),
  );
  const cameraDistanceMeters = tsl.positionView.length();
  const wildflowerUvFootprint = max(tsl.fwidth(vUv.x), tsl.fwidth(vUv.y));
  const wildflowerSubpixelBlend = clamp(
    max(
      smoothstep(
        SPARSE_SUBPIXEL_UV_DERIVATIVE_RANGE[0],
        SPARSE_SUBPIXEL_UV_DERIVATIVE_RANGE[1],
        wildflowerUvFootprint,
      ),
      smoothstep(
        SPARSE_CANOPY_NORMAL_DISTANCE_RANGE_M[0],
        SPARSE_CANOPY_NORMAL_DISTANCE_RANGE_M[1],
        cameraDistanceMeters,
      ),
    ).mul(SPARSE_CANOPY_NORMAL_MAX_BLEND),
    0.0,
    SPARSE_CANOPY_NORMAL_MAX_BLEND,
  );
  const canopyBlend = max(petalCrownMask.mul(0.42), wildflowerSubpixelBlend);
  const worldN = normalize(mix(backfaceSafeNormal, vec3(0, 1, 0), canopyBlend));
  const viewN = transformNormalByViewMatrix(worldN, tsl.cameraViewMatrix).normalize();
  const derivativeBoostedMipAlpha = computeMipPreservedAlphaCoverage(
    alb.a,
    vUv,
    WILDFLOWER_DERIVATIVE_ALPHA_SCALE,
    WILDFLOWER_MAX_DERIVATIVE_ALPHA_BOOST,
  );
  const normalVariance = computeScreenSpaceNormalVariance(viewN);
  const distantRoughnessBoost = smoothstep(12.0, 56.0, cameraDistanceMeters).mul(
    SPARSE_DISTANCE_ROUGHNESS_MAX_BOOST,
  );
  const baseRough = mix(clamp(nr.a, 0.52, 0.92), float(0.48), petalCrownMask);
  mat.colorNode = vec4(finalRgb, alb.a);
  mat.normalNode = viewN;
  mat.roughnessNode = applyNormalVarianceRoughnessAa({
    baseRoughness: baseRough,
    normalVariance,
    varianceGain: SPARSE_VARIANCE_ROUGHNESS_GAIN,
    maxVarianceBoost: SPARSE_VARIANCE_ROUGHNESS_MAX_BOOST,
    minRoughness: SPARSE_MIN_ROUGHNESS,
    maxRoughness: SPARSE_MAX_ROUGHNESS,
    distanceBoost: distantRoughnessBoost,
  });
  mat.aoNode = mix(
    mix(float(0.52), float(0.7), wildflowerSubpixelBlend),
    float(1.0),
    smoothstep(0.05, 0.55, vHgt),
  );
  mat.maskNode = derivativeBoostedMipAlpha.greaterThanEqual(WILDFLOWER_ALPHA_CUTOFF);
  mat.transmissionStrength = 0.58;
  mat.bladeHeightNode = mix(vHgt.mul(0.55), float(1.0), petalCrownMask);
  mat.normalVarianceNode = normalVariance;
  mat.cameraDistanceNode = cameraDistanceMeters;
  return mat;
}

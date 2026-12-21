import {
  DoubleSide,
  MeshStandardNodeMaterial,
  type StorageBufferAttribute,
  Vector4,
  type Node,
  type NodeBuilder,
} from 'three/webgpu';
import * as tsl from 'three/tsl';
import {
  applyNormalVarianceRoughnessAa,
  computeFilteredFoliageSheenIntensity,
  computeScreenSpaceNormalVariance,
} from './foliage-specular-aa';
import type { GrassTemplateBank } from './meadow-tuft-geo';

export type CloudShadowNodeInput =
  | Node<'float'>
  | ((worldPos: Node<'vec3'>) => Node<'float'>)
  | null;

export interface ActorContactProvider {
  writeContacts(out: Float32Array): number;
}

export interface GrassSharedUniformState {
  wind: Vector4;
  params: Vector4;
  motion: Vector4;
  focusPrev: Vector4;
  contacts: [Vector4, Vector4, Vector4, Vector4];
}

export function createGrassSharedUniformState(): GrassSharedUniformState {
  const rad = (38 * Math.PI) / 180;
  return {
    wind: new Vector4(Math.cos(rad), Math.sin(rad), 0.42, 0.16 * Math.PI * 2),
    params: new Vector4(0, 0.18, 0.44, 1.12),
    motion: new Vector4(0, 0, 0, 0),
    focusPrev: new Vector4(0, 0, 0, 0),
    contacts: [
      new Vector4(0, 0, 0, 0),
      new Vector4(0, 0, 0, 0),
      new Vector4(0, 0, 0, 0),
      new Vector4(0, 0, 0, 0),
    ],
  };
}

export interface GrassMaterialOptions {
  templateBank: GrassTemplateBank;
  instanceStorage: StorageBufferAttribute;
  sharedState?: GrassSharedUniformState | undefined;
  diffuseTransmission?: number | undefined;
  activeCountStorage?: StorageBufferAttribute | undefined;
  activeCountIndex?: number | undefined;
}

export interface GrassMaterialHandle {
  material: MeshStandardNodeMaterial;
  sharedState: GrassSharedUniformState;
  setContactProvider: (provider: ActorContactProvider | null) => void;
  setCloudShadowNode: (nodeOrFn: CloudShadowNodeInput) => void;
  setWind: (
    directionDeg: number,
    strength: number,
    gustStrength: number,
    frequencyHz: number,
  ) => void;
  update: (elapsedSec: number, focusX?: number, focusZ?: number) => void;
  dispose: () => void;
}

type N2 = Node<'vec2'>;
type N3 = Node<'vec3'>;
type N4 = Node<'vec4'>;
type NF = Node<'float'>;

type NodeBuilderWithPrevious = NodeBuilder & {
  needsPreviousData?: () => boolean;
};

function builderNeedsPreviousData(builder: NodeBuilder): boolean {
  return Boolean((builder as NodeBuilderWithPrevious).needsPreviousData?.());
}

const LOD0_TO_LOD1_FADE_RANGE_M = [15.0, 21.0] as const;
const LOD1_TO_LOD2_FADE_RANGE_M = [43.0, 54.0] as const;
const GRASS_ROOT_BASE_ROUGHNESS = 0.72;
const GRASS_TIP_BASE_ROUGHNESS = 0.48;
const GRASS_MIN_ROUGHNESS = 0.46;
const GRASS_MAX_ROUGHNESS = 0.96;
const GRASS_VARIANCE_ROUGHNESS_GAIN = 0.72;
const GRASS_VARIANCE_ROUGHNESS_MAX_BOOST = 0.52;
const GRASS_DISTANCE_ROUGHNESS_MAX_BOOST = 0.24;
const GRASS_SHEEN_FRONT_EXPONENT = 20.0;
const GRASS_SHEEN_FRONT_EXP_VARIANCE_DAMPING = 10.0;
const GRASS_SHEEN_FRONT_GAIN = 0.34;
const GRASS_SHEEN_FRONT_GAIN_VARIANCE_DAMPING = 3.8;
const GRASS_SHEEN_FRONT_DISTANCE_FADE_M = [10.0, 48.0] as const;
const GRASS_SHEEN_FRONT_DISTANCE_MIN_GAIN = 0.18;
const GRASS_SHEEN_RIM_FRESNEL_EXPONENT = 2.2;
const GRASS_SHEEN_RIM_FRESNEL_MIN_EXPONENT = 1.6;
const GRASS_SHEEN_RIM_ALIGN_EXPONENT = 3.0;
const GRASS_SHEEN_RIM_GAIN = 0.68;
const GRASS_SHEEN_RIM_GAIN_VARIANCE_DAMPING = 3.2;
const GRASS_SHEEN_RIM_DISTANCE_FADE_M = [12.0, 56.0] as const;
const GRASS_SHEEN_RIM_DISTANCE_MIN_GAIN = 0.25;
const GRASS_SUBPIXEL_FOOTPRINT_FADE_RANGE = [0.18, 0.72] as const;
const GRASS_SUBPIXEL_NORMAL_MAX_GAIN = 0.88;
const GRASS_SUBPIXEL_CANOPY_BLEND_CAP = 0.9;
const GRASS_ROOT_AO_CLOSE_FLOOR = 0.24;
const GRASS_ROOT_AO_SUBPIXEL_FLOOR = 0.56;

const {
  Fn,
  If,
  abs,
  clamp,
  dot,
  faceDirection,
  float,
  floor,
  fract,
  fwidth,
  instanceIndex,
  inverseSqrt,
  max,
  mix,
  pow,
  select,
  smoothstep,
  sqrt,
  storage,
  transformNormalToView,
  uint,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
} = tsl;

class GrassLeafStandardMaterial extends MeshStandardNodeMaterial {
  readonly transmissionStrength: number;
  previousPositionNode: N3 | null = null;
  bladeHeightNode: NF | null = null;
  normalVarianceNode: NF | null = null;
  cameraDistanceNode: NF | null = null;

  constructor(transmissionStrength: number) {
    super({
      side: DoubleSide,
      metalness: 0.0,
      roughness: 0.68,
    });
    this.transmissionStrength = transmissionStrength;
  }

  override setupPosition(builder: NodeBuilder): Node {
    const pos = super.setupPosition(builder);
    if (builderNeedsPreviousData(builder)) {
      tsl.positionPrevious.assign(this.previousPositionNode ?? pos);
    }
    return pos;
  }

  override setupLightingModel() {
    const model = super.setupLightingModel();
    const origDirect = model.direct.bind(model);
    const transStrength = this.transmissionStrength;
    const hNode = this.bladeHeightNode ?? float(0.65);
    const normalVariance = this.normalVarianceNode ?? float(0.0);
    const cameraDistanceMeters = this.cameraDistanceNode ?? float(0.0);
    model.direct = (input, b) => {
      origDirect(input, b);
      const lightDirection = input.lightDirection as N3;
      const lightColor = input.lightColor as N3;
      const directDiffuse = input.reflectedLight.directDiffuse as N3;
      const directSpecular = input.reflectedLight.directSpecular as N3;
      const nDotL = tsl.normalView.dot(lightDirection);
      const wrapBack = clamp(nDotL.negate().add(0.3), 0.0, 1.0);
      const viewDir = tsl.positionViewDirection.negate();
      const viewAlign = viewDir.dot(lightDirection).saturate();
      const tipMask = smoothstep(0.16, 0.96, hNode);
      const scatter = wrapBack
        .mul(0.34)
        .add(pow(viewAlign, 2.8).mul(0.94))
        .mul(mix(float(0.2), float(1.24), tipMask));
      const lum = dot(tsl.diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      const warmGoldenBladeTransBase = mix(vec3(lum), tsl.diffuseColor.rgb, 0.9).mul(
        vec3(1.26, 1.0, 0.38),
      );
      const rawTrans = warmGoldenBladeTransBase
        .mul(transStrength / Math.PI)
        .mul(scatter)
        .mul(lightColor);
      const tLum = dot(rawTrans, vec3(0.2126, 0.7152, 0.0722));
      directDiffuse.addAssign(rawTrans.div(float(1.0).add(tLum.mul(0.38))));

      const filteredSheenIntensity = computeFilteredFoliageSheenIntensity({
        normalView: tsl.normalView,
        lightDirection,
        viewDirection: viewDir,
        nDotL,
        viewAlign,
        normalVariance,
        cameraDistanceMeters,
        frontExponent: GRASS_SHEEN_FRONT_EXPONENT,
        frontExponentVarianceDamping: GRASS_SHEEN_FRONT_EXP_VARIANCE_DAMPING,
        frontGain: GRASS_SHEEN_FRONT_GAIN,
        frontGainVarianceDamping: GRASS_SHEEN_FRONT_GAIN_VARIANCE_DAMPING,
        frontDistanceFadeRangeMeters: GRASS_SHEEN_FRONT_DISTANCE_FADE_M,
        frontDistanceMinGain: GRASS_SHEEN_FRONT_DISTANCE_MIN_GAIN,
        rimFresnelExponent: GRASS_SHEEN_RIM_FRESNEL_EXPONENT,
        rimFresnelMinExponent: GRASS_SHEEN_RIM_FRESNEL_MIN_EXPONENT,
        rimAlignExponent: GRASS_SHEEN_RIM_ALIGN_EXPONENT,
        rimGain: GRASS_SHEEN_RIM_GAIN,
        rimGainVarianceDamping: GRASS_SHEEN_RIM_GAIN_VARIANCE_DAMPING,
        rimDistanceFadeRangeMeters: GRASS_SHEEN_RIM_DISTANCE_FADE_M,
        rimDistanceMinGain: GRASS_SHEEN_RIM_DISTANCE_MIN_GAIN,
      });
      const tipHighlight = smoothstep(0.28, 1.0, hNode);
      const rawSpec = lightColor
        .mul(vec3(1.28, 0.92, 0.32))
        .mul(filteredSheenIntensity)
        .mul(tipHighlight);
      const sLum = dot(rawSpec, vec3(0.2126, 0.7152, 0.0722));
      directSpecular.addAssign(rawSpec.div(float(1.0).add(sLum.mul(0.34))));
    };
    return model;
  }
}

export function createGrassMaterial(options: GrassMaterialOptions): GrassMaterialHandle {
  const sharedState = options.sharedState ?? createGrassSharedUniformState();
  const transmissionStrength = options.diffuseTransmission ?? 0.54;

  const uWind = uniform(sharedState.wind);
  const uParams = uniform(sharedState.params);
  const uMotion = uniform(sharedState.motion);
  const uFocusPrev = uniform(sharedState.focusPrev);
  const lodIdx = options.templateBank.lod;
  const uContact0 = uniform(sharedState.contacts[0]);
  const uContact1 = uniform(sharedState.contacts[1]);
  const uContact2 = uniform(sharedState.contacts[2]);
  const uContact3 = uniform(sharedState.contacts[3]);

  const templateBuf = storage(
    options.templateBank.templateStorage,
    'vec4',
    options.templateBank.templateStorage.count,
  ).toReadOnly();

  const instanceBuf = storage(
    options.instanceStorage,
    'vec4',
    options.instanceStorage.count,
  ).toReadOnly();
  const activeCountBuf =
    options.activeCountStorage !== undefined && options.activeCountIndex !== undefined
      ? storage(options.activeCountStorage, 'uint', options.activeCountStorage.count).toReadOnly()
      : null;
  const activeCountIdx = options.activeCountIndex ?? 0;

  const vertexCount = options.templateBank.vertexCount;

  const fastWindWave = Fn(([radians]: [NF]): NF => {
    const pi = Math.PI;
    const wrapped = fract(radians.div(pi * 2).add(0.5))
      .mul(pi * 2)
      .sub(pi);
    const wave = float(4.0 / pi)
      .mul(wrapped)
      .sub(
        float(4.0 / (pi * pi))
          .mul(wrapped)
          .mul(abs(wrapped)),
      );
    return float(0.225)
      .mul(wave.mul(abs(wave)).sub(wave))
      .add(wave);
  });

  const evalContact = Fn(([p, c]: [N3, N4]): N2 => {
    const bend = vec2(0.0).toVar();
    If(c.w.greaterThan(0.0).and(abs(p.y.sub(c.y)).lessThan(1.5)), () => {
      const delta = p.xz.sub(c.xz);
      const d2 = dot(delta, delta);
      If(d2.lessThan(c.w.mul(c.w)), () => {
        const falloff = float(1.0).sub(smoothstep(0.0, c.w, sqrt(d2)));
        const core = c.w.mul(0.18);
        bend.assign(delta.mul(falloff.mul(0.22).mul(inverseSqrt(d2.add(core.mul(core))))));
      });
    });
    return bend;
  });

  const rotateLeafVector = Fn(([v, axisSin, cosine]: [N3, N3, NF]): N3 => {
    const turn = tsl.cross(axisSin, v);
    return v.add(turn).add(tsl.cross(axisSin, turn).div(float(1.0).add(cosine)));
  });

  const vColor = varying(vec3(0.15, 0.28, 0.08), 'vGrassColor');
  const vUv = varying(vec2(0.5, 0.5), 'vGrassUv');
  const vWorldNormal = varying(vec3(0, 1, 0), 'vGrassWorldNormal');
  const vFarSmooth = varying(float(0.0), 'vGrassFarSmooth');
  const vCamDist = varying(float(0.0), 'vGrassCamDist');

  const computeGrassVertex = (timeNode: NF, writeVaryings: boolean): N3 => {
    const instBase = instanceIndex.mul(4);
    const rowX = instanceBuf.element(instBase);
    const rowY = instanceBuf.element(instBase.add(1));
    const rowZ = instanceBuf.element(instBase.add(2));
    const meta = instanceBuf.element(instBase.add(3));

    const variant = uint(floor(meta.w));
    const tplBase = variant.mul(vertexCount).add(vertexIndex).mul(5);
    const tpl0 = templateBuf.element(tplBase);
    const tpl1 = templateBuf.element(tplBase.add(1));
    const tpl2 = templateBuf.element(tplBase.add(2));
    const tpl3 = templateBuf.element(tplBase.add(3));
    const tpl4 = templateBuf.element(tplBase.add(4));

    const tuftRoot = vec3(rowX.w, rowY.w, rowZ.w);
    const focusXZ = writeVaryings ? uMotion.zw : uFocusPrev.xy;
    const focusDist = tsl.length(tuftRoot.xz.sub(focusXZ));
    const bladeTierHandoffFade =
      lodIdx === 0
        ? select(
            tpl1.w.greaterThan(1.5),
            float(1.0).sub(
              smoothstep(LOD0_TO_LOD1_FADE_RANGE_M[0], LOD0_TO_LOD1_FADE_RANGE_M[1], focusDist),
            ),
            float(1.0),
          )
        : lodIdx === 1
          ? select(
              tpl1.w.greaterThan(0.5),
              float(1.0).sub(
                smoothstep(LOD1_TO_LOD2_FADE_RANGE_M[0], LOD1_TO_LOD2_FADE_RANGE_M[1], focusDist),
              ),
              float(1.0),
            )
          : float(1.0);

    const p4 = vec4(tpl0.xyz.mul(bladeTierHandoffFade), 1.0);
    const restWorld = vec3(dot(rowX, p4), dot(rowY, p4), dot(rowZ, p4));

    const dir = uWind.xy;
    const phase = dot(tuftRoot.xz, dir).mul(0.47).add(tpl2.w.mul(0.42));
    const wPrimary = fastWindWave(timeNode.mul(uWind.w).add(phase));
    const wGust = fastWindWave(timeNode.mul(uWind.w.mul(1.73)).add(phase.mul(0.61)).add(1.37));
    const windAmp = uWind.z.mul(wPrimary).add(uParams.y.mul(wGust));

    const rawContact = evalContact(tuftRoot, uContact0)
      .add(evalContact(tuftRoot, uContact1))
      .add(evalContact(tuftRoot, uContact2))
      .add(evalContact(tuftRoot, uContact3));
    const cLen2 = dot(rawContact, rawContact);
    const contactBend = select(
      cLen2.greaterThan(0.24 * 0.24),
      rawContact.mul(float(0.24).mul(inverseSqrt(cLen2))),
      rawContact,
    );
    const force = dir.mul(windAmp).add(contactBend);

    const radialLocal = tpl3.xyz.mul(bladeTierHandoffFade);
    const reachLocal = tpl4.xyz.mul(bladeTierHandoffFade);
    const radial = vec3(
      dot(rowX.xyz, radialLocal),
      dot(rowY.xyz, radialLocal),
      dot(rowZ.xyz, radialLocal),
    );
    const reach = vec3(
      dot(rowX.xyz, reachLocal),
      dot(rowY.xyz, reachLocal),
      dot(rowZ.xyz, reachLocal),
    );

    const response = tpl3.w;
    const r2 = dot(radial, radial);
    const reach2 = max(dot(reach, reach).mul(0.95 * 0.95), 1e-6);
    const invSum = float(1.0).div(reach2.add(r2));
    const gain = response.mul(float(0.6).add(r2.mul(0.24).mul(invSum)));
    const axis = vec3(force.y, 0.0, force.x.negate());
    const force2 = dot(force, force);
    const invLen = inverseSqrt(reach2.add(force2.mul(gain).mul(gain)));
    const cosine = sqrt(reach2).mul(invLen);
    const sineAxis = axis.mul(gain.mul(invLen));
    const disp = rotateLeafVector(radial, sineAxis, cosine).sub(radial);

    if (writeVaryings) {
      const sn = tpl1.xyz;
      const ny = sn.y.sub(meta.y.mul(sn.x).add(meta.z.mul(sn.z))).mul(meta.x);
      const localN = vec3(sn.x.sub(meta.y.mul(ny)), ny, sn.z.sub(meta.z.mul(ny)));
      const restNormal = tsl.normalize(
        vec3(dot(rowX.xyz, localN), dot(rowY.xyz, localN), dot(rowZ.xyz, localN)),
      );
      const gradScale = float(0.48)
        .mul(response)
        .mul(reach2)
        .mul(invSum)
        .mul(invSum)
        .mul(cosine)
        .mul(invLen);
      const tangentVel = tsl.cross(axis, radial);
      const preN = restNormal.sub(radial.mul(gradScale.mul(dot(restNormal, tangentVel))));
      const rotN = tsl.normalize(rotateLeafVector(preN, sineAxis, cosine));
      const tint01 = fract(meta.w);
      const tint = mix(vec3(0.82, 0.88, 0.76), vec3(1.18, 1.12, 0.9), tint01);

      vColor.assign(tpl2.rgb.mul(tint));
      vUv.assign(vec2(tpl0.w, tpl4.w));
      vWorldNormal.assign(rotN);
      const camDist = tsl.length(tuftRoot.sub(tsl.cameraPosition));
      vCamDist.assign(camDist);
      vFarSmooth.assign(smoothstep(12.0, 58.0, camDist).mul(0.82));
    }

    return restWorld.add(disp);
  };

  const evalGrassPos = (timeNode: NF, writeVaryings: boolean) =>
    Fn((): N3 => {
      if (!activeCountBuf) return computeGrassVertex(timeNode, writeVaryings);
      const outPos = vec3(0.0, -10000.0, 0.0).toVar();
      If(instanceIndex.lessThan(activeCountBuf.element(uint(activeCountIdx))), () => {
        outPos.assign(computeGrassVertex(timeNode, writeVaryings));
      });
      return outPos;
    });

  const evalFragmentColor = Fn((): N4 => {
    const lateral = vUv.x;
    const bladeHeight = clamp(vUv.y, 0.0, 1.0);
    const footprint = fwidth(lateral);
    const fibreVis = float(1.0).sub(smoothstep(0.04, 0.12, footprint));
    const phase = lateral.mul(5.0).add(bladeHeight.mul(bladeHeight.oneMinus()).mul(0.6));
    const vein = float(1.0).sub(abs(fract(phase).mul(2.0).sub(1.0)));
    const rib = float(1.0).sub(smoothstep(0.015, max(0.055, footprint), abs(lateral.sub(0.5))));
    const fibre = vein.sub(0.5).mul(0.1).add(rib.mul(0.07)).mul(fibreVis);

    const rootTipTint = mix(uParams.z, uParams.w, bladeHeight);
    const baseLum = dot(vColor, vec3(0.2126, 0.7152, 0.0722));
    const botanicalBladeBase = mix(vec3(baseLum), vColor, 0.9).mul(vec3(0.82, 0.88, 0.78));
    const tipChroma = mix(vec3(0.9, 0.94, 0.88), vec3(1.0, 1.06, 0.86), bladeHeight);
    const rgb = botanicalBladeBase.mul(rootTipTint).mul(tipChroma).mul(float(1.0).add(fibre));
    return vec4(rgb, 1.0);
  });

  const evalSubpixelCanopyBlend = Fn((): NF => {
    const lateralFootprint = fwidth(vUv.x);
    const subpixelFootprintWeight = smoothstep(
      GRASS_SUBPIXEL_FOOTPRINT_FADE_RANGE[0],
      GRASS_SUBPIXEL_FOOTPRINT_FADE_RANGE[1],
      lateralFootprint,
    ).mul(GRASS_SUBPIXEL_NORMAL_MAX_GAIN);
    return clamp(max(vFarSmooth, subpixelFootprintWeight), 0.0, GRASS_SUBPIXEL_CANOPY_BLEND_CAP);
  });

  const subpixelCanopyBlend = evalSubpixelCanopyBlend();

  const evalShadingViewNormal = Fn((): N3 => {
    const horizontalBackfaceSafeNormal = vec3(
      vWorldNormal.x.mul(faceDirection),
      abs(vWorldNormal.y).mul(0.68).add(0.42),
      vWorldNormal.z.mul(faceDirection),
    );
    const canopyConvergedNormal = tsl.normalize(
      mix(tsl.normalize(horizontalBackfaceSafeNormal), vec3(0.0, 1.0, 0.0), subpixelCanopyBlend),
    );
    return transformNormalToView(canopyConvergedNormal).normalize();
  });

  const shadingViewNormal = evalShadingViewNormal();
  const normalVariance = computeScreenSpaceNormalVariance(shadingViewNormal).add(
    subpixelCanopyBlend.mul(0.32),
  );

  const evalRoughness = Fn((): NF => {
    const lateral = vUv.x;
    const bladeHeight = clamp(vUv.y, 0.0, 1.0);
    const footprint = fwidth(lateral);
    const fibreVis = float(1.0).sub(smoothstep(0.04, 0.12, footprint));
    const phase = lateral.mul(5.0).add(bladeHeight.mul(bladeHeight.oneMinus()).mul(0.6));
    const vein = float(1.0).sub(abs(fract(phase).mul(2.0).sub(1.0)));
    const rib = float(1.0).sub(smoothstep(0.015, max(0.055, footprint), abs(lateral.sub(0.5))));
    const fibre = vein.sub(0.5).mul(0.1).add(rib.mul(0.07)).mul(fibreVis);
    const tipSmooth = mix(
      float(GRASS_ROOT_BASE_ROUGHNESS),
      float(GRASS_TIP_BASE_ROUGHNESS),
      smoothstep(0.25, 0.95, bladeHeight),
    );
    const baseR = clamp(tipSmooth.sub(fibre.mul(0.12)), GRASS_MIN_ROUGHNESS, 0.94);
    const distantRoughnessBoost = smoothstep(10.0, 55.0, vCamDist).mul(
      GRASS_DISTANCE_ROUGHNESS_MAX_BOOST,
    );
    return applyNormalVarianceRoughnessAa({
      baseRoughness: baseR,
      normalVariance,
      varianceGain: GRASS_VARIANCE_ROUGHNESS_GAIN,
      maxVarianceBoost: GRASS_VARIANCE_ROUGHNESS_MAX_BOOST,
      minRoughness: GRASS_MIN_ROUGHNESS,
      maxRoughness: GRASS_MAX_ROUGHNESS,
      distanceBoost: distantRoughnessBoost,
    });
  });

  const evalRootAo = Fn((): NF => {
    const bladeHeight = clamp(vUv.y, 0.0, 1.0);
    const stabilizedRootAoFloor = mix(
      float(GRASS_ROOT_AO_CLOSE_FLOOR),
      float(GRASS_ROOT_AO_SUBPIXEL_FLOOR),
      subpixelCanopyBlend,
    );
    return mix(stabilizedRootAoFloor, float(1.0), smoothstep(0.0, 0.54, bladeHeight));
  });

  const material = new GrassLeafStandardMaterial(transmissionStrength);
  material.bladeHeightNode = clamp(vUv.y, 0.0, 1.0);
  material.normalVarianceNode = normalVariance;
  material.cameraDistanceNode = vCamDist;
  material.positionNode = evalGrassPos(uParams.x, true)();
  material.previousPositionNode = evalGrassPos(uMotion.x, false)();
  material.normalNode = shadingViewNormal;
  material.colorNode = evalFragmentColor();
  material.roughnessNode = evalRoughness();
  material.aoNode = evalRootAo();

  let contactProvider: ActorContactProvider | null = null;
  const contactScratch = new Float32Array(16);

  return {
    material,
    sharedState,
    setContactProvider: (provider) => {
      contactProvider = provider;
    },
    setCloudShadowNode: (_nodeOrFn) => {},
    setWind: (directionDeg, strength, gustStrength, frequencyHz) => {
      const rad = (directionDeg * Math.PI) / 180;
      sharedState.wind.set(Math.cos(rad), Math.sin(rad), strength, frequencyHz * Math.PI * 2);
      sharedState.params.y = gustStrength;
    },
    update: (elapsedSec, focusX = 0, focusZ = 0) => {
      const hasPrev = sharedState.motion.y > 0;
      sharedState.motion.x = hasPrev ? sharedState.params.x : elapsedSec;
      sharedState.focusPrev.set(
        hasPrev ? sharedState.motion.z : focusX,
        hasPrev ? sharedState.motion.w : focusZ,
        0,
        0,
      );
      sharedState.motion.z = focusX;
      sharedState.motion.w = focusZ;
      sharedState.motion.y = 1;
      sharedState.params.x = elapsedSec;
      if (contactProvider) {
        contactScratch.fill(0);
        const count = Math.min(4, Math.max(0, contactProvider.writeContacts(contactScratch)));
        for (const [i, contactVec] of sharedState.contacts.entries()) {
          if (i < count) {
            const o = i * 4;
            contactVec.set(
              contactScratch[o] ?? 0,
              contactScratch[o + 1] ?? 0,
              contactScratch[o + 2] ?? 0,
              contactScratch[o + 3] ?? 0,
            );
          } else {
            contactVec.set(0, 0, 0, 0);
          }
        }
      }
    },
    dispose: () => {
      material.dispose();
    },
  };
}

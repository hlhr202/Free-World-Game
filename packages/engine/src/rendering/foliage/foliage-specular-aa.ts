import type * as THREE from 'three/webgpu';
import * as tsl from 'three/tsl';

type FloatNode = THREE.Node<'float'>;
type Vec2Node = THREE.Node<'vec2'>;
type Vec3Node = THREE.Node<'vec3'>;

export const DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY = 8;
export const IMPOSTOR_TEXTURE_ANISOTROPY = 4;

const IGN_PRIMARY_SCALE = 52.9829189;
const IGN_DOT_X = 0.06711056;
const IGN_DOT_Y = 0.00583715;
const MIN_SPECULAR_EXPONENT = 1.5;
const SAFE_POW_BASE_FLOOR = 1e-5;
const RIM_VARIANCE_BLEND_SCALE = 1.8;

export interface FoliageRoughnessAaOptions {
  readonly baseRoughness: FloatNode;
  readonly normalVariance: FloatNode;
  readonly varianceGain: number;
  readonly maxVarianceBoost: number;
  readonly minRoughness: number;
  readonly maxRoughness: number;
  readonly distanceBoost?: FloatNode | undefined;
}

export interface FoliageSheenAaOptions {
  readonly normalView: Vec3Node;
  readonly lightDirection: Vec3Node;
  readonly viewDirection: Vec3Node;
  readonly nDotL: FloatNode;
  readonly viewAlign: FloatNode;
  readonly normalVariance: FloatNode;
  readonly cameraDistanceMeters: FloatNode;
  readonly frontExponent: number;
  readonly frontExponentVarianceDamping: number;
  readonly frontGain: number;
  readonly frontGainVarianceDamping: number;
  readonly frontDistanceFadeRangeMeters: readonly [number, number];
  readonly frontDistanceMinGain: number;
  readonly rimFresnelExponent: number;
  readonly rimFresnelMinExponent: number;
  readonly rimAlignExponent: number;
  readonly rimGain: number;
  readonly rimGainVarianceDamping: number;
  readonly rimDistanceFadeRangeMeters: readonly [number, number];
  readonly rimDistanceMinGain: number;
}

export function configureFoliageTextureAnisotropy(
  tex: THREE.Texture,
  targetAnisotropy = DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY,
): void {
  if (tex.anisotropy < targetAnisotropy) {
    tex.anisotropy = targetAnisotropy;
    tex.needsUpdate = true;
  }
}

export function computeScreenSpaceNormalVariance(viewNormal: Vec3Node): FloatNode {
  const normalDx = tsl.dFdx(viewNormal);
  const normalDy = tsl.dFdy(viewNormal);
  return tsl.dot(normalDx, normalDx).add(tsl.dot(normalDy, normalDy));
}

export function applyNormalVarianceRoughnessAa(options: FoliageRoughnessAaOptions): FloatNode {
  const varianceTerm = tsl.min(
    tsl.float(options.maxVarianceBoost),
    options.normalVariance.mul(options.varianceGain),
  );
  const totalRoughnessSq = options.baseRoughness
    .mul(options.baseRoughness)
    .add(varianceTerm)
    .add(options.distanceBoost ?? tsl.float(0.0));
  const minRoughSq = options.minRoughness * options.minRoughness;
  const maxRoughSq = options.maxRoughness * options.maxRoughness;
  return tsl.sqrt(tsl.clamp(totalRoughnessSq, minRoughSq, maxRoughSq));
}

export function computeFilteredFoliageSheenIntensity(options: FoliageSheenAaOptions): FloatNode {
  const halfVec = options.lightDirection.add(options.viewDirection).normalize();
  const safeNDotH = tsl.clamp(options.normalView.dot(halfVec), SAFE_POW_BASE_FLOOR, 1.0);
  const effectiveFrontExponent = tsl.max(
    tsl.float(MIN_SPECULAR_EXPONENT),
    tsl
      .float(options.frontExponent)
      .div(tsl.float(1.0).add(options.normalVariance.mul(options.frontExponentVarianceDamping))),
  );
  const frontVarianceAttenuation = tsl
    .float(1.0)
    .div(tsl.float(1.0).add(options.normalVariance.mul(options.frontGainVarianceDamping)));
  const frontDistanceAttenuation = tsl.mix(
    tsl.float(1.0),
    tsl.float(options.frontDistanceMinGain),
    tsl.smoothstep(
      options.frontDistanceFadeRangeMeters[0],
      options.frontDistanceFadeRangeMeters[1],
      options.cameraDistanceMeters,
    ),
  );
  const frontSpec = tsl
    .pow(safeNDotH, effectiveFrontExponent)
    .mul(tsl.max(tsl.float(0.0), options.nDotL))
    .mul(options.frontGain)
    .mul(frontVarianceAttenuation)
    .mul(frontDistanceAttenuation);

  const safeGrazingTerm = tsl.clamp(
    tsl.float(1.0).sub(options.normalView.dot(options.viewDirection).abs().saturate()),
    SAFE_POW_BASE_FLOOR,
    1.0,
  );
  const rimVarianceFactor = tsl.clamp(
    options.normalVariance.mul(RIM_VARIANCE_BLEND_SCALE),
    0.0,
    1.0,
  );
  const effectiveRimExponent = tsl.mix(
    tsl.float(options.rimFresnelExponent),
    tsl.float(options.rimFresnelMinExponent),
    rimVarianceFactor,
  );
  const rimVarianceAttenuation = tsl
    .float(1.0)
    .div(tsl.float(1.0).add(options.normalVariance.mul(options.rimGainVarianceDamping)));
  const rimDistanceAttenuation = tsl.mix(
    tsl.float(1.0),
    tsl.float(options.rimDistanceMinGain),
    tsl.smoothstep(
      options.rimDistanceFadeRangeMeters[0],
      options.rimDistanceFadeRangeMeters[1],
      options.cameraDistanceMeters,
    ),
  );
  const safeViewAlign = tsl.clamp(options.viewAlign, SAFE_POW_BASE_FLOOR, 1.0);
  const backRim = tsl
    .pow(safeGrazingTerm, effectiveRimExponent)
    .mul(tsl.pow(safeViewAlign, options.rimAlignExponent))
    .mul(options.rimGain)
    .mul(rimVarianceAttenuation)
    .mul(rimDistanceAttenuation);

  return frontSpec.add(backRim);
}

export function computeMipPreservedAlphaCoverage(
  alphaSample: FloatNode,
  uvCoord: Vec2Node,
  derivativeScale: number,
  maxDerivativeBoost: number,
  distantBoost?: FloatNode,
): FloatNode {
  const uvFootprint = tsl.max(tsl.fwidth(uvCoord.x), tsl.fwidth(uvCoord.y));
  const derivativeBoost = tsl.clamp(uvFootprint.mul(derivativeScale), 0.0, maxDerivativeBoost);
  const totalBoost = distantBoost ? tsl.max(derivativeBoost, distantBoost) : derivativeBoost;
  return alphaSample.mul(tsl.float(1.0).add(totalBoost));
}

export function computeScreenSpaceDitherNoise(): FloatNode {
  const pixelCoord = tsl.floor(tsl.screenCoordinate.xy);
  const baseHash = tsl.fract(tsl.dot(pixelCoord, tsl.vec2(IGN_DOT_X, IGN_DOT_Y)));
  return tsl.fract(baseHash.mul(IGN_PRIMARY_SCALE));
}

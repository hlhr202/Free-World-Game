import {
  Box3,
  DoubleSide,
  FrontSide,
  Mesh,
  MeshStandardNodeMaterial,
  RepeatWrapping,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Group,
  type InstancedMesh,
  type Node,
  type NodeBuilder,
  type StorageBufferAttribute,
  Texture,
  type UniformNode,
  Vector4,
} from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { SparseSpeciesId } from '../../workers/terrain-ecosystem';
import { ROCK_SHAPES } from '../../workers/rock-shapes';
import type { FoliageTerrainFields } from './foliage-direct-instancing';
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
  visiblePlantCount: number;
  wildflowerCandidateCount: number;
  rockInstanceCount: number;
  meshBatchCount: number;
  densityScale: number;
}

export interface PrototypeVariant {
  geometry: BufferGeometry;
  midGeometry: BufferGeometry | null;
  baseRadius: number;
  instancedMesh: InstancedMesh | null;
  farInstancedMesh: InstancedMesh | null;
  placementCells: Map<number, number[]>;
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
      baseRadius: Math.hypot(hx, hy, hz),
      instancedMesh: null,
      farInstancedMesh: null,
      placementCells: new Map(),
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
const FERN_TIP_TINT_WEIGHT = 0.075;
const WILDFLOWER_DERIVATIVE_ALPHA_SCALE = 9.0;
const WILDFLOWER_MAX_DERIVATIVE_ALPHA_BOOST = 0.52;
const WILDFLOWER_MIP_BOOST_DISTANCE_RANGE_M = [8.0, 28.0] as const;
export const WILDFLOWER_ALPHA_CUTOFF = 0.42;
export const WILDFLOWER_BLOSSOM_UV_PARTITION_V = 0.55;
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

export function buildRockVariants(near: Group[], mid: Group[]): PrototypeVariant[] {
  return ROCK_SHAPES.map((shape) => {
    const { halfSizeM, form } = shape;
    const shapeGeometry = (scans: Group[], segments: number) => {
      let geometry: BufferGeometry;
      if (shape.form === 'rounded') {
        geometry = new SphereGeometry(1, segments, segments / 2);
      } else {
        const scene = scans[shape.scan];
        const source = scene && extractFirstMeshGeometry(scene);
        if (!source) throw new Error(`缺少岩石扫描网格：${shape.scan}`);
        geometry = source.clone();
      }
      const positions = geometry.getAttribute('position');
      if (form !== 'scan') {
        for (let i = 0; i < positions.count; i++) {
          const x = positions.getX(i);
          const y = positions.getY(i);
          const z = positions.getZ(i);
          if (shape.form === 'rounded') {
            const wear =
              0.045 * Math.sin(4 * x + 2 * z + shape.taper * 12) * Math.cos(3 * z - 2 * y) +
              0.025 * Math.sin(5 * y - 4 * z + 3 * x);
            const shoulder = 1 + 0.22 * y * y - 0.09 * y + wear;
            const width = shoulder * (1 + shape.taper * z + 0.09 * x * z);
            const crown =
              y * (1 + 0.16 * (1 - y * y) + wear) + shape.tilt * z + 0.17 * x * z - 0.09 * x;
            positions.setXYZ(i, x * width + 0.1 * z * z, crown, z * shoulder);
          }
          if (form === 'slab') positions.setXYZ(i, x, Math.tanh(2.2 * y) + 0.16 * z, z);
          if (form === 'ridge')
            positions.setXYZ(i, x + 0.24 * y, y - 0.42 * Math.abs(x) + 0.29 * z, z);
          if (form === 'block')
            positions.setXYZ(i, Math.tanh(1.45 * x), y - 0.18 * x, Math.tanh(1.6 * z));
        }
        geometry.computeVertexNormals();
      }
      geometry.center();
      const size = geometry.boundingBox?.getSize(new Vector3());
      if (!size) throw new Error(`无法计算岩石尺寸：${form}`);
      geometry.scale(
        (2 * halfSizeM[0]) / size.x,
        (2 * halfSizeM[1]) / size.y,
        (2 * halfSizeM[2]) / size.z,
      );
      return geometry;
    };
    return {
      geometry: shapeGeometry(near, 40),
      midGeometry: shapeGeometry(mid, 16),
      baseRadius: Math.hypot(...halfSizeM),
      instancedMesh: null,
      farInstancedMesh: null,
      placementCells: new Map(),
    };
  });
}

export class RockWaterField {
  readonly heightWater = texture(new Texture());
  readonly domain = tsl.uniform(new Vector4());
  readonly grid = tsl.uniform(new Vector4());

  bind(fields: FoliageTerrainFields): void {
    const { originX, originZ, extentX, extentZ, samplesX, samplesZ } = fields.domain;
    this.domain.value.set(originX, originZ, extentX, extentZ);
    this.grid.value.set(samplesX - 1, samplesZ - 1, 0, 0);
    this.heightWater.value = fields.textures[0];
  }

  surfaceHeight() {
    const coord = clamp(
      tsl.positionWorld.xz.sub(this.domain.xy).div(this.domain.zw),
      vec2(0),
      vec2(1),
    ).mul(this.grid.xy);
    const cell = tsl.floor(coord);
    const f = tsl.fract(coord);
    const sample = (x: number, z: number) =>
      tsl.textureLoad(
        this.heightWater,
        tsl.ivec2(tsl.min(cell.add(vec2(x, z)), this.grid.xy)),
        tsl.int(0),
      ).g;
    return mix(mix(sample(0, 0), sample(1, 0), f.x), mix(sample(0, 1), sample(1, 1), f.x), f.y);
  }
}

function applyRockMoss(
  mat: SparseFoliageNodeMaterial,
  mossTex: Texture,
  stoneNormal: Node<'vec3'>,
  stone: Node<'vec3'>,
  roughness: Node<'float'>,
  habitat: Node<'float'>,
) {
  const world = tsl.positionWorld;
  const projection = vec2(-0.34, -0.77);
  const mossUv = world.xz.add(world.y.mul(projection)).mul(0.78);
  const detail = texture(mossTex, mossUv);
  const patch = detail.a.mul(0.69).add(detail.b.mul(0.31));
  const normal = tsl.normalWorldGeometry;
  const facing = tsl.abs(normal.y.sub(dot(normal.xz, projection)));
  const cover = smoothstep(0.62, 0.775, patch)
    .mul(habitat)
    .mul(smoothstep(0.24, 0.56, facing));
  const moss = vec3(0.024, 0.058, 0.014).mul(detail.b.mul(detail.b).mul(3.6).add(0.1));
  const relief = detail.rg.mul(2).sub(1);
  const gradient = vec3(relief.x, dot(relief, projection), relief.y);
  const tangent = gradient.sub(normal.mul(dot(normal, gradient)));
  const mossNormal = transformNormalByViewMatrix(
    normal.add(tangent.mul(0.82)),
    tsl.cameraViewMatrix,
  );
  mat.normalNode = normalize(mix(stoneNormal, mossNormal, cover));
  mat.colorNode = mix(stone, moss, cover);
  mat.roughnessNode = mix(roughness, float(0.94), cover);
  mat.aoNode = mix(float(0.56), float(1.0), smoothstep(-0.08, 0.28, positionGeometry.y));
  mat.staticWorldPrevious = true;
  return mat;
}

export function createStaticRockMaterial(
  diffTex: Texture,
  normalRoughness: Texture,
  mossTex: Texture,
): SparseFoliageNodeMaterial {
  for (const t of [diffTex, normalRoughness]) {
    t.flipY = false;
    t.wrapS = t.wrapT = RepeatWrapping;
    configureFoliageTextureAnisotropy(t, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
    t.needsUpdate = true;
  }
  const mat = new SparseFoliageNodeMaterial({
    side: FrontSide,
    metalness: 0.0,
  });
  const normal = tsl.normalWorldGeometry;
  const habitat = smoothstep(-0.18, 0.52, normal.y.add(normal.z.mul(0.52))).mul(0.76);
  const surface = texture(normalRoughness, uv());
  return applyRockMoss(
    mat,
    mossTex,
    tsl.normalMap(surface.rgb),
    texture(diffTex, uv()).rgb,
    surface.a,
    habitat,
  );
}

export function createShoreRockMaterial(
  stoneTex: Texture,
  mossTex: Texture,
  water: RockWaterField,
) {
  for (const surface of [stoneTex, mossTex]) {
    surface.wrapS = surface.wrapT = RepeatWrapping;
    configureFoliageTextureAnisotropy(surface, DEFAULT_FOLIAGE_TEXTURE_ANISOTROPY);
    surface.needsUpdate = true;
  }
  const mat = new SparseFoliageNodeMaterial({ side: FrontSide, metalness: 0 });
  const world = tsl.positionWorld;
  const height = world.y.sub(varying(water.surfaceHeight()));
  const normalSq = tsl.normalWorldGeometry.mul(tsl.normalWorldGeometry);
  const weights = normalSq.mul(normalSq);
  const blend = weights.div(weights.x.add(weights.y).add(weights.z));
  const mineral = world.mul(0.56);
  const grain = texture(stoneTex, mineral.zy)
    .r.mul(blend.x)
    .add(texture(stoneTex, mineral.xz).r.mul(blend.y))
    .add(texture(stoneTex, mineral.xy).r.mul(blend.z));
  const damp = float(1).sub(smoothstep(0.025, 0.41, height));
  const stone = grain
    .mul(0.35)
    .add(0.022)
    .mul(vec3(1.01, 1, 0.94))
    .mul(float(1).sub(damp.mul(0.51)));
  const habitat = smoothstep(0.015, 0.085, height)
    .mul(float(1).sub(smoothstep(0.22, 0.47, height)))
    .mul(0.87);
  return applyRockMoss(
    mat,
    mossTex,
    tsl.normalViewGeometry,
    stone,
    float(0.69).sub(damp.mul(0.4)),
    habitat,
  );
}

export function createWindSparseFoliageMaterial(
  albedoTex: Texture,
  normRoughTex: Texture,
  familyId: SparseSpeciesId,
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
  const groundWind = attribute('_ground_wind', 'vec4');
  const bladeHeight = varying(groundWind.x);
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
  const leafColor = calibrated.mul(mix(0.84, 1.12, bladeHeight));
  const tintedLeafColor =
    familyId === 'forest_fern_broadleaf_v1'
      ? mix(leafColor, vec3(0.2, 0.34, 0.048), bladeHeight.mul(FERN_TIP_TINT_WEIGHT))
      : leafColor;
  mat.colorNode = vec4(tintedLeafColor, alb.a);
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

  const windScale = familyId === 'woodland_low_shrub_v1' ? 0.28 : 0.55;
  const evalWindDisp = (timeNode: Node<'float'>, worldXZ: Node<'vec2'>) => {
    const bend = clamp(groundWind.x, 0.0, 1.0);
    const phase = dot(worldXZ, uWind.xy)
      .mul(0.55)
      .add(groundWind.z.mul(Math.PI * 2));
    const angle = sin(timeNode.mul(uWind.w).add(phase)).mul(uWind.z).mul(windScale).mul(bend);
    const sway = positionGeometry.y.mul(sin(angle));
    const drop = positionGeometry.y.mul(cos(angle).sub(1));
    return vec3(uWind.x.mul(sway), drop, uWind.y.mul(sway));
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
    if (ringTag === 2 && uFocusTrack) {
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
    const gust = float(0.76).add(sin(timeNode.mul(0.72).add(seedPhase)).mul(0.26));
    const hNorm = clamp(meta.w, 0.0, 1.0);
    const cantileverBend = hNorm.mul(hNorm).mul(mix(float(0.78), float(1.14), meta.x));
    const primarySway = sin(timeNode.mul(uWind.w).add(phase))
      .mul(uWind.z)
      .mul(0.32)
      .mul(gust)
      .mul(cantileverBend)
      .mul(secondaryStemFade);
    const crossFlutter = sin(timeNode.mul(uWind.w.mul(2.3)).add(phase.mul(1.7)))
      .mul(uWind.z)
      .mul(0.055)
      .mul(cantileverBend)
      .mul(secondaryStemFade);
    const dispX = uWind.x.mul(primarySway).sub(uWind.y.mul(crossFlutter));
    const dispZ = uWind.y.mul(primarySway).add(uWind.x.mul(crossFlutter));
    const horizDispSq = dispX.mul(dispX).add(dispZ.mul(dispZ));
    const cantileverDip = horizDispSq.div(max(float(0.35), ly.mul(1.8)));
    if (writeVaryings) {
      vUv.assign(uv());
      vPal.assign(tsl.fract(palette.add(tsl.fract(meta.z).mul(0.08))));
      vTint.assign(mix(float(0.92), float(1.1), tsl.fract(seedPhase.mul(0.3183))));
      vHgt.assign(hNorm);
      const ln = tsl.normalLocal;
      const wnx = ln.x.mul(cy).add(ln.z.mul(sy));
      const wnz = ln.z.mul(cy).sub(ln.x.mul(sy));
      vWN.assign(normalize(vec3(wnx, ln.y.add(hNorm.mul(0.38)), wnz)));
    }
    return vec3(wx.add(rx).add(dispX), wy.add(ly).sub(cantileverDip), wz.add(rz).add(dispZ));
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
  const petalRegionMask = smoothstep(
    WILDFLOWER_BLOSSOM_UV_PARTITION_V - 0.015,
    WILDFLOWER_BLOSSOM_UV_PARTITION_V + 0.015,
    vUv.y,
  );
  const stamenRegionMask = smoothstep(0.66, 0.68, vUv.x)
    .mul(smoothstep(0.555, 0.575, vUv.y))
    .mul(float(1.0).sub(smoothstep(0.845, 0.865, vUv.y)));

  const leafLum = dot(alb.rgb, vec3(0.2126, 0.7152, 0.0722));
  const stemLeafCol = mix(vec3(leafLum), alb.rgb, 0.94)
    .mul(vec3(0.94, 1.06, 0.76))
    .mul(mix(0.74, 1.08, vHgt));

  const petalLum = clamp(dot(alb.rgb, vec3(0.38, 0.5, 0.12)), 0.12, 1.0);
  const petalTone = mix(float(0.68), float(1.16), sqrt(petalLum));
  const throatMask = clamp(alb.r.sub(alb.b).mul(2.1), 0.0, 0.82);

  const palGold = vec3(1.12, 0.8, 0.08).mul(petalTone);
  const palIvory = mix(vec3(1.04, 1.01, 0.92).mul(petalTone), vec3(1.06, 0.74, 0.1), throatMask);
  const palViolet = mix(
    vec3(0.46, 0.36, 1.04).mul(petalTone),
    vec3(1.0, 0.82, 0.24),
    throatMask.mul(0.72),
  );
  const palCoral = mix(
    vec3(1.1, 0.36, 0.18).mul(petalTone),
    vec3(1.06, 0.78, 0.14),
    throatMask.mul(0.65),
  );
  const petalDyeCol = select(
    vPal.lessThan(0.3),
    palGold,
    select(vPal.lessThan(0.56), palIvory, select(vPal.lessThan(0.8), palViolet, palCoral)),
  ).mul(vTint);
  const stamenCol = alb.rgb.mul(vec3(1.08, 0.95, 0.68)).mul(vTint);
  const blossomCol = mix(petalDyeCol, stamenCol, stamenRegionMask);

  const finalRgb = mix(stemLeafCol, blossomCol, petalRegionMask);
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
  const canopyBlend = max(petalRegionMask.mul(0.34), wildflowerSubpixelBlend);
  const worldN = normalize(mix(backfaceSafeNormal, vec3(0, 1, 0), canopyBlend));
  const viewN = transformNormalByViewMatrix(worldN, tsl.cameraViewMatrix).normalize();
  const distantMipBoostWeight = smoothstep(
    WILDFLOWER_MIP_BOOST_DISTANCE_RANGE_M[0],
    WILDFLOWER_MIP_BOOST_DISTANCE_RANGE_M[1],
    cameraDistanceMeters,
  );
  const derivativeBoostedMipAlpha = computeMipPreservedAlphaCoverage(
    alb.a,
    vUv,
    WILDFLOWER_DERIVATIVE_ALPHA_SCALE,
    WILDFLOWER_MAX_DERIVATIVE_ALPHA_BOOST,
  );
  const distanceGatedAlpha = mix(alb.a, derivativeBoostedMipAlpha, distantMipBoostWeight);
  const normalVariance = computeScreenSpaceNormalVariance(viewN);
  const distantRoughnessBoost = smoothstep(12.0, 56.0, cameraDistanceMeters).mul(
    SPARSE_DISTANCE_ROUGHNESS_MAX_BOOST,
  );
  const baseRough = mix(
    clamp(nr.a, 0.52, 0.88),
    mix(float(0.46), float(0.76), stamenRegionMask),
    petalRegionMask,
  );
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
    mix(float(0.56), float(0.72), wildflowerSubpixelBlend),
    float(1.0),
    smoothstep(0.05, 0.52, vHgt),
  );
  mat.maskNode = distanceGatedAlpha.greaterThanEqual(WILDFLOWER_ALPHA_CUTOFF);
  mat.transmissionStrength = 0.62;
  mat.bladeHeightNode = mix(vHgt.mul(0.65), float(1.0), petalRegionMask);
  mat.normalVarianceNode = normalVariance;
  mat.cameraDistanceNode = cameraDistanceMeters;
  return mat;
}

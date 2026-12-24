import type * as THREE from 'three/webgpu';
import {
  type MeshPhysicalNodeMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
  Vector4,
} from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { TerrainMaterial as TerrainMaterialConfig } from '@free-world/shared';
import { DEFAULT_TERRAIN_MATERIAL_CATALOG } from '@free-world/shared';
import type { ResolvedQualityPolicy } from '../quality';
import { createMeadowCanopyTexture } from './meadow-canopy-bake';
import { createFarCanopyHorizonShadowSampler } from './terrain-canopy-shadow';
import {
  TerrainPhysicalNodeMaterial,
  createTerrainBicubicHeightSampler,
  createTerrainBicubicNormalSampler,
  createTerrainHeightSampler,
  createTerrainRgbaFloatSampler,
  createTerrainValidWaterSurfaceSampler,
  evaluateShoreMicroFbm2D,
  makeTerrainFallbackTexture as makeFallback,
  safeNorm,
  sampleCliffOctaves,
  triplanarHex,
  type TexVec4,
} from './terrain-hex-sampling';

export type CloudShadowNodeInput =
  | THREE.Node<'float'>
  | ((worldPos: THREE.Node<'vec3'>) => THREE.Node<'float'>)
  | null;
type N3 = THREE.Node<'vec3'>;
type N4 = THREE.Node<'vec4'>;
type NF = THREE.Node<'float'>;
type NI = THREE.Node<'int'>;

export interface TerrainMaterialUniforms {
  domain: Vector4;
  heightGrid: Vector4;
  cameraPos: Vector3;
  sunDir: Vector3;
  farShadowParams: Vector4;
  geomorphEnabled: { value: number };
  physicalSedimentScalePerM: { value: number };
  frequencyPolicy: Vector4;
  detailFades: Vector4;
  detailStyle: Vector4;
  semanticReflectance: Vector4;
  semanticClearcoat: Vector4;
  semanticClearcoatRoughness: Vector4;
  sedimentReflectance: Vector4;
  sedimentClearcoat: Vector4;
  sedimentClearcoatRoughness: Vector4;
  shoreWetness: Vector4;
  meadowAppearance: Vector4;
}

export interface TerrainMaterialHandle {
  material: MeshPhysicalNodeMaterial;
  uniforms: TerrainMaterialUniforms;
  heightTexNode: TexVec4;
  meadowCanopyTexture: THREE.DataTexture;
  setHeightTexture: (tex: THREE.DataTexture) => void;
  setHorizonShadowTexture: (tex: THREE.Texture) => void;
  setNormalTexture: (tex: THREE.DataTexture) => void;
  setSemanticTexture: (tex: THREE.DataTexture) => void;
  setMacroTexture: (tex: THREE.DataTexture) => void;
  setVegMacroTexture: (tex: THREE.DataTexture) => void;
  setWaterFieldTexture: (tex: THREE.DataTexture) => void;
  setSedimentTexture: (tex: THREE.DataTexture) => void;
  setSedimentArrayTextures: (
    albedo: THREE.CompressedArrayTexture | THREE.CompressedTexture | THREE.DataArrayTexture,
    normRough: THREE.CompressedArrayTexture | THREE.CompressedTexture | THREE.DataArrayTexture,
  ) => void;
  setArrayTextures: (
    albedo: THREE.CompressedArrayTexture | THREE.CompressedTexture | THREE.DataArrayTexture,
    normRough: THREE.CompressedArrayTexture | THREE.CompressedTexture | THREE.DataArrayTexture,
  ) => void;
  setWadingHeatmapEnabled: (enabled: boolean) => void;
  isWadingHeatmapEnabled: () => boolean;
  setCloudShadowNode: (nodeOrFn: CloudShadowNodeInput) => void;
  sampleFarShadow: (worldPos: THREE.Node<'vec3'>) => THREE.Node<'float'>;
  applyMaterialConfig: (cfg: TerrainMaterialConfig) => void;
  applyQualityPolicy: (policy: ResolvedQualityPolicy) => void;
  dispose: () => void;
}

const { Fn, If, clamp, dot, float, int, max, mix, select, texture, vec2, vec3, vec4 } = tsl;
const LAYER_SKIP_W = 0.03;
const TRIPLANAR_NORMAL_DEADZONE = 0.05;
const MEADOW_CANOPY_RAMP_START_M = 7.0;
const MEADOW_CANOPY_RAMP_END_M = 34.0;
const MOSSY_ROCK_PEAK_SCALE = 1.65;
const POROUS_DETAIL_ROUGHNESS_MIN = 0.58;
const POROUS_DETAIL_ROUGHNESS_MAX = 0.96;
const ALPINE_FROST_LEDGE_MIN_Y_M = 138.0;
const ALPINE_FROST_LEDGE_MAX_Y_M = 185.0;
const KAPLANYAN_SPECULAR_VARIANCE_CAP = 0.28;

function bindTerrainDataTexture(texNode: TexVec4): (textureValue: THREE.DataTexture) => void {
  return (textureValue: THREE.DataTexture) => {
    texNode.value = textureValue;
  };
}

function modulateSedimentCreviceWeight(w: NF, d: NF): NF {
  return max(w.add(w.mul(float(1.0).sub(w)).mul(d.mul(1.45))), 0.0);
}

export function createTerrainMaterial(
  initialConfig: TerrainMaterialConfig = DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default,
): TerrainMaterialHandle {
  const meadowCanopyTex = createMeadowCanopyTexture();
  const ownedTextures: THREE.Texture[] = [meadowCanopyTex];
  const mkNode = (
    kind: 'array' | 'height' | 'rgba' | 'waterField',
    r = 0,
    g = 0,
    b = 0,
    a = 255,
    colorSpace: THREE.ColorSpace = NoColorSpace,
  ): TexVec4 => {
    const t = makeFallback(kind, r, g, b, a, colorSpace);
    ownedTextures.push(t);
    return texture<'vec4'>(t);
  };
  const heightTexNode = mkNode('height');
  const horizonShadowTexNode = mkNode('rgba', 0, 255, 0, 0);
  const normalMacroTexNode = mkNode('rgba', 128, 255, 128, 255);
  const semanticTexNode = mkNode('rgba', 255, 0, 0, 0);
  const macroTexNode = mkNode('rgba', 46, 79, 26, 219);
  const vegMacroTexNode = mkNode('rgba', 0, 128, 0, 255);
  const waterFieldTexNode = mkNode('waterField');
  const sedimentTexNode = mkNode('rgba', 0, 0, 0, 0);
  const meadowCanopyTexNode = texture<'vec4'>(meadowCanopyTex);
  const albedoArrayNode = mkNode('array', 56, 86, 32, 255, SRGBColorSpace);
  const normalArrayNode = mkNode('array', 128, 128, 255, 210, NoColorSpace);
  const sedimentAlbedoArrayNode = mkNode('array', 140, 128, 108, 255, SRGBColorSpace);
  const sedimentNormalArrayNode = mkNode('array', 128, 128, 255, 200, NoColorSpace);

  const uDomain = tsl.uniform(new Vector4(-800, -800, 1600, 1600));
  const uHeightGrid = tsl.uniform(new Vector4(513, 513, 512, 3.125));
  const uCameraPos = tsl.uniform(new Vector3(0, 10, 0));
  const uSunDir = tsl.uniform(new Vector3(0.45, 0.8, 0.38));
  const uFarShadowParams = tsl.uniform(new Vector4(185, 256, 0, 1));
  const uGeomorphEnabled = tsl.uniform(1.0);
  const uPhysicalSedimentScale = tsl.uniform(initialConfig.physicalSedimentScalePerM);
  const uFrequencyPolicy = tsl.uniform(new Vector4(0.08, 0.78, 0.65, 2.0));
  const uDetailFades = tsl.uniform(new Vector4(0.35, 1.5, 0.12, 0.9));
  const uDetailStyle = tsl.uniform(new Vector4(0.72, 0.82, 0.68, 0.82));
  const uSemanticReflectance = tsl.uniform(new Vector4(0.22, 0.26, 0.34, 0.36));
  const uSemanticClearcoat = tsl.uniform(new Vector4(0.0, 0.0, 0.0, 0.04));
  const uSemanticClearcoatRoughness = tsl.uniform(new Vector4(0.6, 0.6, 0.55, 0.56));
  const uSedimentReflectance = tsl.uniform(new Vector4(0.28, 0.36, 0.32, 0.0));
  const uSedimentClearcoat = tsl.uniform(new Vector4(0.0, 0.08, 0.1, 0.0));
  const uSedimentClearcoatRoughness = tsl.uniform(new Vector4(0.45, 0.35, 0.38, 0.1));
  const uShoreWetness = tsl.uniform(new Vector4(0.65, 1.0, 0.78, 0.0));
  const uMeadowAppearance = tsl.uniform(new Vector4(0.118, 0.215, 0.066, 1.52));
  const cdlodParams = tsl.attribute('aCdlodParams', 'vec4');
  const cdlodRect = tsl.attribute('aCdlodRect', 'vec4');
  const sampleH = createTerrainHeightSampler(heightTexNode, uDomain, uHeightGrid);
  const sampleBicubicH = createTerrainBicubicHeightSampler(heightTexNode, uDomain, uHeightGrid);
  const sampleBicubicN = createTerrainBicubicNormalSampler(heightTexNode, uDomain, uHeightGrid);
  const sampleValidWaterY = createTerrainValidWaterSurfaceSampler(
    waterFieldTexNode,
    uDomain,
    uHeightGrid,
  );
  const sampleNormalMacro = createTerrainRgbaFloatSampler(normalMacroTexNode, uDomain, uHeightGrid);
  const sampleMacro = createTerrainRgbaFloatSampler(macroTexNode, uDomain, uHeightGrid);
  const vMacro = tsl.varying(vec4(0.18, 0.31, 0.1, 0.86), 'vTerrainMacro');
  const vGeomN = tsl.varying(vec3(0.0, 1.0, 0.0), 'vTerrainGeomNormal');

  const sampleFragmentShoreState = (wPos: N3) => {
    const shoreMicro = evaluateShoreMicroFbm2D(wPos.xz);
    const fbmCentered = shoreMicro.x.sub(0.5);
    const warpedSedXZ = wPos.xz.add(shoreMicro.yz.mul(1.65));
    const sedUv = clamp(warpedSedXZ.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0));
    const sedRaw = max(texture(sedimentTexNode, sedUv), vec4(0.0));
    const sedRawBlend = clamp(sedRaw.a, 0.0, 1.0);
    const sedBlend = clamp(
      sedRawBlend.add(sedRawBlend.mul(float(1.0).sub(sedRawBlend)).mul(fbmCentered.mul(0.58))),
      0.0,
      1.0,
    );
    const sedSum = sedRaw.r.add(sedRaw.g).add(sedRaw.b);
    const sedW = select(sedSum.greaterThan(0.0001), sedRaw.rgb.div(sedSum), vec3(1, 0, 0));
    const waterSample = sampleValidWaterY(wPos.xz);
    const dilatedWaterSurfaceY = waterSample.x;
    const validWeightSum = waterSample.y;
    const shoreDistM = waterSample.z;
    const aboveWaterM = wPos.y.sub(dilatedWaterSurfaceY);
    const waterDepthM = dilatedWaterSurfaceY.sub(wPos.y);
    const wetBandH = max(uShoreWetness.x, float(0.04));
    const capillaryWarpM = fbmCentered.mul(wetBandH.mul(0.38));
    const validFade = tsl.smoothstep(float(0.08), float(0.65), validWeightSum);
    const shoreDistFade = float(1.0).sub(
      tsl.smoothstep(float(1.2), float(5.5), shoreDistM.add(fbmCentered.mul(1.1))),
    );
    const shoreWetW = clamp(
      float(1.0)
        .sub(tsl.smoothstep(float(-0.1), wetBandH, aboveWaterM.add(capillaryWarpM)))
        .mul(validFade)
        .mul(shoreDistFade),
      0.0,
      1.0,
    );
    return {
      aboveWaterM,
      waterDepthM,
      shoreWetW,
      sedBlend,
      sedW,
    };
  };

  const displacedPos = Fn((): N3 => {
    const ix = tsl.floor(tsl.positionLocal.x.mul(32.0).add(0.5)).toVar();
    const iz = tsl.floor(tsl.positionLocal.z.mul(32.0).add(0.5)).toVar();
    const m = int(tsl.floor(cdlodParams.w.add(0.5)));
    const [oddX, oddZ] = [ix.mod(2.0).greaterThan(0.5), iz.mod(2.0).greaterThan(0.5)];
    const stitchX = iz
      .lessThan(0.5)
      .and(m.bitAnd(int(1)).notEqual(int(0)))
      .or(iz.greaterThan(31.5).and(m.bitAnd(int(4)).notEqual(int(0))))
      .and(oddX);
    const stitchZ = ix
      .greaterThan(31.5)
      .and(m.bitAnd(int(2)).notEqual(int(0)))
      .or(ix.lessThan(0.5).and(m.bitAnd(int(8)).notEqual(int(0))))
      .and(oddZ);
    ix.assign(select(stitchX, ix.sub(1.0), ix));
    iz.assign(select(stitchZ, iz.sub(1.0), iz));
    const baseXZ = cdlodRect.xy.add(vec2(ix, iz).div(32.0).mul(cdlodRect.z));
    const isSubGrid = cdlodParams.z.lessThan(-0.5);
    const coarseS = tsl.pow(2.0, max(cdlodParams.z, float(0.0)));
    const fineH = float(0.0).toVar();
    const parentH = float(0.0).toVar();
    If(isSubGrid, () => {
      fineH.assign(sampleBicubicH(baseXZ));
      If(cdlodParams.z.greaterThan(-1.5), () => {
        parentH.assign(sampleH(baseXZ, float(1.0)));
      }).Else(() => {
        parentH.assign(fineH);
      });
    }).Else(() => {
      fineH.assign(sampleH(baseXZ, coarseS));
      parentH.assign(sampleH(baseXZ, coarseS.mul(2.0)));
    });
    const dist = vec3(baseXZ.x, fineH, baseXZ.y).distance(uCameraPos);
    const lockMask = int(tsl.floor(cdlodRect.w.add(0.5)));
    const onTop = iz.lessThan(0.5);
    const onRight = ix.greaterThan(31.5);
    const onBottom = iz.greaterThan(31.5);
    const onLeft = ix.lessThan(0.5);
    const lockEdge = onTop
      .and(lockMask.bitAnd(int(1)).notEqual(int(0)))
      .or(onRight.and(lockMask.bitAnd(int(2)).notEqual(int(0))))
      .or(onBottom.and(lockMask.bitAnd(int(4)).notEqual(int(0))))
      .or(onLeft.and(lockMask.bitAnd(int(8)).notEqual(int(0))));
    const lockCorner = onTop
      .and(onLeft)
      .and(lockMask.bitAnd(int(16)).notEqual(int(0)))
      .or(onTop.and(onRight).and(lockMask.bitAnd(int(32)).notEqual(int(0))))
      .or(onBottom.and(onRight).and(lockMask.bitAnd(int(64)).notEqual(int(0))))
      .or(onBottom.and(onLeft).and(lockMask.bitAnd(int(128)).notEqual(int(0))));
    const morphLocked = lockEdge.or(lockCorner);
    const rawMorph = clamp(
      dist.sub(cdlodParams.x).div(max(cdlodParams.y.sub(cdlodParams.x), 0.001)),
      0.0,
      1.0,
    ).mul(uGeomorphEnabled);
    const morph = select(morphLocked, float(0.0), rawMorph);
    vMacro.assign(sampleMacro(baseXZ));
    vGeomN.assign(safeNorm(sampleNormalMacro(baseXZ).xyz.mul(2.0).sub(1.0), vec3(0, 1, 0)));
    return vec3(baseXZ.x, mix(fineH, parentH, morph), baseXZ.y);
  });

  const evalContinuousGeomNormal = Fn((): N3 => {
    const wPos = tsl.positionWorld;
    const wDx = tsl.dFdx(wPos);
    const wDy = tsl.dFdy(wPos);
    const mpp = max(
      max(tsl.length(wDx), tsl.length(wDy)),
      max(tsl.length(tsl.fwidth(wPos)), 0.0001),
    );
    const mesoVis = float(1.0).sub(tsl.smoothstep(uDetailFades.x, uDetailFades.y, mpp));
    const geomN = safeNorm(vGeomN, vec3(0, 1, 0)).toVar();
    If(mesoVis.greaterThan(0.01), () => {
      const fragN = sampleBicubicN(wPos.xz);
      const fragWeight = tsl.smoothstep(float(0.01), float(0.22), mesoVis);
      geomN.assign(safeNorm(mix(geomN, fragN, fragWeight), geomN));
    });
    return geomN;
  }).once();

  const sharedSignals = () => {
    const wPos = tsl.positionWorld;
    const wDx = tsl.dFdx(wPos);
    const wDy = tsl.dFdy(wPos);
    const mpp = max(
      max(tsl.length(wDx), tsl.length(wDy)),
      max(tsl.length(tsl.fwidth(wPos)), 0.0001),
    );
    const uv = clamp(wPos.xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0));
    const geomN = evalContinuousGeomNormal();
    const n2 = geomN.mul(geomN);
    const n4 = max(n2.mul(n2).sub(vec3(TRIPLANAR_NORMAL_DEADZONE)), vec3(0.0));
    const tri = vec3(n4.y, n4.x, n4.z).div(max(n4.x.add(n4.y).add(n4.z), 0.0001));
    const rawSem = max(texture(semanticTexNode, uv), vec4(0.0));
    const semSum = rawSem.r.add(rawSem.g).add(rawSem.b).add(rawSem.a);
    const sem = select(semSum.greaterThan(0.0001), rawSem.div(semSum), vec4(1, 0, 0, 0));
    const macro = vMacro;
    const vegetation = texture(vegMacroTexNode, uv);
    const veg = vegetation.g;
    const { aboveWaterM, waterDepthM, shoreWetW, sedBlend, sedW } = sampleFragmentShoreState(wPos);
    const waterMeadowMask = tsl.smoothstep(float(0.08), float(0.65), aboveWaterM);
    const canopy = texture(meadowCanopyTexNode, wPos.xz.div(2.2)).grad(
      wDx.xz.div(2.2),
      wDy.xz.div(2.2),
    );
    const mesoVis = float(1.0).sub(tsl.smoothstep(uDetailFades.x, uDetailFades.y, mpp));
    const microVis = mesoVis.mul(
      float(1.0).sub(tsl.smoothstep(uDetailFades.z, uDetailFades.w, mpp)),
    );
    const farRockW = tsl.smoothstep(0.28, 1.35, mpp).mul(tsl.smoothstep(0.16, 0.58, sem.b));
    const sil = mix(
      canopy.r,
      canopy.g,
      tsl.smoothstep(
        0.1,
        0.66,
        float(1.0).sub(
          tsl.abs(dot(geomN, safeNorm(tsl.positionWorldDirection.negate(), vec3(0, 1, 0)))),
        ),
      ),
    );
    const meadowElig = mix(sem.r.add(sem.a.mul(0.35)), veg, 0.36).mul(
      tsl.smoothstep(0.0, 0.35, veg.add(sem.r)),
    );
    const camDist = wPos.distance(uCameraPos);
    const meadowDistW = mix(
      float(0.24),
      float(1.0),
      tsl.smoothstep(MEADOW_CANOPY_RAMP_START_M, MEADOW_CANOPY_RAMP_END_M, camDist),
    );
    const meadowW = meadowDistW
      .mul(clamp(sil.mul(meadowElig).mul(uMeadowAppearance.w.mul(0.92)), 0.0, 1.0))
      .mul(waterMeadowMask)
      .mul(float(1.0).sub(sedBlend.mul(0.9)));
    const grassSum = sem.r.add(sem.a);
    const understory = tsl
      .smoothstep(0.035, 0.76, vegetation.r)
      .mul(float(1).sub(vegetation.a))
      .mul(float(1).sub(sem.b))
      .mul(waterMeadowMask);
    const cutSlopeRockW = tsl
      .smoothstep(float(0.95), float(0.78), geomN.y)
      .mul(tsl.smoothstep(float(0.06), float(0.42), sem.g.add(sem.b.mul(0.55))))
      .mul(float(1.0).sub(sedBlend))
      .mul(mesoVis);
    const detailRockW = max(sem.b, cutSlopeRockW.mul(0.68));
    const detailDirtW = sem.g.mul(float(1.0).sub(cutSlopeRockW.mul(0.42)));
    const detailGrassW = grassSum.mul(float(1.0).sub(cutSlopeRockW.mul(0.35)));
    const detailSum = max(detailGrassW.add(detailDirtW).add(detailRockW), float(0.0001));
    const detWGrass = detailGrassW.div(detailSum);
    const detWDirt = detailDirtW.div(detailSum);
    const detWRock = detailRockW.div(detailSum);
    const domLayer = select(
      detWRock.greaterThanEqual(detWGrass).and(detWRock.greaterThanEqual(detWDirt)),
      int(2),
      select(detWDirt.greaterThanEqual(detWGrass), int(1), int(0)),
    );
    const rockyMeadow = sem.b.mul(grassSum).mul(MOSSY_ROCK_PEAK_SCALE);
    const wetUnder = clamp(sem.a.mul(veg), 0.0, 1.0);
    const creviceNoise = canopy.r.sub(0.5);
    const blendTri = (texNode: TexVec4, decodeN: boolean, singleThresh: number): N4 => {
      const tap = (l: NI) =>
        triplanarHex(texNode, l, uFrequencyPolicy.x, wPos, wDx, wDy, tri, geomN, decodeN);
      const fb = decodeN ? vec4(geomN, macro.a) : vec4(macro.rgb, 1.0);
      const keepW = (w: NF) =>
        select(
          w.greaterThan(LAYER_SKIP_W),
          w.mul(tsl.smoothstep(LAYER_SKIP_W, LAYER_SKIP_W * 2, w)),
          float(0.0),
        );
      const [w0, w1, w2] = [keepW(detWGrass), keepW(detWDirt), keepW(detWRock)];
      const [c0, c1, c2] = [fb.toVar(), fb.toVar(), fb.toVar()];
      If(uFrequencyPolicy.w.lessThan(singleThresh), () => {
        const sel = tap(domLayer);
        c0.assign(sel);
        c1.assign(sel);
        c2.assign(sel);
      }).Else(() => {
        If(detWGrass.greaterThan(LAYER_SKIP_W), () => {
          c0.assign(tap(int(0)));
        });
        If(detWDirt.greaterThan(LAYER_SKIP_W), () => {
          c1.assign(tap(int(1)));
        });
        If(detWRock.greaterThan(LAYER_SKIP_W), () => {
          c2.assign(tap(int(2)));
        });
      });
      const perceptualCreviceHeight = (c: N4, bias: number) =>
        (decodeN
          ? float(1.0).sub(c.a)
          : tsl.sqrt(max(dot(c.rgb, vec3(0.3, 0.59, 0.11)), 0.0001))
        ).sub(bias);
      const d0 = perceptualCreviceHeight(c0, 0.34).add(creviceNoise.mul(0.28));
      const d1 = perceptualCreviceHeight(c1, 0.38).sub(creviceNoise.mul(0.12));
      const d2 = perceptualCreviceHeight(c2, 0.42).sub(creviceNoise.mul(0.32));
      const modW = (w: NF, d: NF) => max(w.add(w.mul(float(1.0).sub(w)).mul(d.mul(1.35))), 0.0);
      const [bw0, bw1, bw2] = [modW(w0, d0), modW(w1, d1), modW(w2, d2)];
      const sumBw = bw0.add(bw1).add(bw2);
      const [sw0, sw1, sw2] = [
        select(sumBw.greaterThan(0.0001), bw0.div(sumBw), detWGrass),
        select(sumBw.greaterThan(0.0001), bw1.div(sumBw), detWDirt),
        select(sumBw.greaterThan(0.0001), bw2.div(sumBw), detWRock),
      ];
      if (decodeN) {
        return vec4(
          safeNorm(c0.xyz.mul(sw0).add(c1.xyz.mul(sw1)).add(c2.xyz.mul(sw2)), geomN),
          clamp(c0.a.mul(sw0).add(c1.a.mul(sw1)).add(c2.a.mul(sw2)), 0.04, 1.0),
        );
      }
      const dampRatio = select(grassSum.greaterThan(0.0001), sem.a.div(grassSum), float(0.0));
      const dampTint = mix(vec3(1.0), uDetailStyle.xyz, clamp(uFrequencyPolicy.z, 0.0, 1.0));
      const grassCombined = mix(c0.rgb, c0.rgb.mul(dampTint), dampRatio);
      return vec4(grassCombined.mul(sw0).add(c1.rgb.mul(sw1)).add(c2.rgb.mul(sw2)), 1.0);
    };
    const blendSedimentTri = (texNode: TexVec4, decodeN: boolean): N4 => {
      const sedScale = uPhysicalSedimentScale;
      const tap = (l: NI) =>
        triplanarHex(texNode, l, sedScale, wPos, wDx, wDy, tri, geomN, decodeN);
      const fb = decodeN ? vec4(geomN, macro.a) : vec4(macro.rgb, 1.0);
      const [c0, c1, c2] = [fb.toVar(), fb.toVar(), fb.toVar()];
      If(sedW.x.greaterThan(LAYER_SKIP_W), () => {
        c0.assign(tap(int(0)));
      });
      If(sedW.y.greaterThan(LAYER_SKIP_W), () => {
        c1.assign(tap(int(1)));
      });
      If(sedW.z.greaterThan(LAYER_SKIP_W), () => {
        c2.assign(tap(int(2)));
      });
      const perceptualCreviceHeight = (c: N4, bias: number) =>
        (decodeN
          ? float(1.0).sub(c.a)
          : tsl.sqrt(max(dot(c.rgb, vec3(0.3, 0.59, 0.11)), 0.0001))
        ).sub(bias);
      const d0 = perceptualCreviceHeight(c0, 0.42).sub(creviceNoise.mul(0.18));
      const d1 = perceptualCreviceHeight(c1, 0.24).add(creviceNoise.mul(0.32));
      const d2 = perceptualCreviceHeight(c2, 0.48).sub(creviceNoise.mul(0.24));
      const [bw0, bw1, bw2] = [
        modulateSedimentCreviceWeight(sedW.x, d0),
        modulateSedimentCreviceWeight(sedW.y, d1),
        modulateSedimentCreviceWeight(sedW.z, d2),
      ];
      const sumBw = bw0.add(bw1).add(bw2);
      const [sw0, sw1, sw2] = [
        select(sumBw.greaterThan(0.0001), bw0.div(sumBw), sedW.x),
        select(sumBw.greaterThan(0.0001), bw1.div(sumBw), sedW.y),
        select(sumBw.greaterThan(0.0001), bw2.div(sumBw), sedW.z),
      ];
      if (decodeN) {
        return vec4(
          safeNorm(c0.xyz.mul(sw0).add(c1.xyz.mul(sw1)).add(c2.xyz.mul(sw2)), geomN),
          clamp(c0.a.mul(sw0).add(c1.a.mul(sw1)).add(c2.a.mul(sw2)), 0.04, 1.0),
        );
      }
      return vec4(c0.rgb.mul(sw0).add(c1.rgb.mul(sw1)).add(c2.rgb.mul(sw2)), 1.0);
    };
    return {
      wPos,
      wDx,
      wDy,
      geomN,
      sem,
      macro,
      veg,
      understory,
      canopy,
      mesoVis,
      microVis,
      farRockW,
      cutSlopeRockW,
      meadowW,
      rockyMeadow,
      wetUnder,
      aboveWaterM,
      waterDepthM,
      shoreWetW,
      sedBlend,
      sedW,
      blendTri,
      blendSedimentTri,
    };
  };

  const evalNormalRough = Fn((): N4 => {
    const s = sharedSignals();
    const detail = vec4(s.geomN, s.macro.a).toVar();
    If(s.mesoVis.greaterThan(0.01), () => {
      detail.assign(s.blendTri(normalArrayNode, true, 0.5));
      If(s.sedBlend.greaterThan(LAYER_SKIP_W), () => {
        const sedNR = s.blendSedimentTri(sedimentNormalArrayNode, true);
        detail.assign(
          vec4(
            safeNorm(mix(detail.xyz, sedNR.xyz, s.sedBlend), s.geomN),
            mix(detail.a, sedNR.a, s.sedBlend),
          ),
        );
      });
    });
    const lean = s.canopy.ba.mul(2.0).sub(1.0);
    const rockMesoN = max(s.sem.b, s.cutSlopeRockW.mul(0.85)).mul(s.mesoVis).mul(0.88);
    const sedMesoN = s.sedBlend.mul(s.mesoVis).mul(0.92);
    const nBlend = clamp(
      max(max(clamp(uFrequencyPolicy.y, 0.0, 1.0).mul(s.microVis), rockMesoN), sedMesoN).add(
        s.veg.mul(0.08).mul(s.mesoVis),
      ),
      0.0,
      1.0,
    );
    const baseN = safeNorm(mix(s.geomN, detail.xyz, nBlend), s.geomN).toVar();
    const detailRough = mix(
      float(POROUS_DETAIL_ROUGHNESS_MIN),
      float(POROUS_DETAIL_ROUGHNESS_MAX),
      detail.a,
    );
    const roughVar = mix(s.macro.a, mix(detailRough, detail.a, s.sedBlend), s.mesoVis).toVar();
    If(s.farRockW.greaterThan(0.01), () => {
      const { tA, tB } = sampleCliffOctaves(normalArrayNode, s.wPos, s.wDx, s.wDy);
      const nA = tA.xyz.mul(2.0).sub(1.0);
      const nB = tB.xyz.mul(2.0).sub(1.0);
      const cliffT = safeNorm(vec3(s.geomN.z.negate(), 0.0, s.geomN.x), vec3(1, 0, 0));
      const cliffB = safeNorm(tsl.cross(s.geomN, cliffT), vec3(0, 1, 0));
      const tx = nA.x.mul(0.76).add(nB.x.mul(0.64));
      const ty = nA.y.mul(0.86).add(nB.y.mul(0.72));
      const perturb = cliffT.mul(tx).add(cliffB.mul(ty)).mul(s.farRockW.mul(1.28));
      baseN.assign(safeNorm(baseN.add(perturb), s.geomN));
      roughVar.assign(
        mix(roughVar, clamp(tA.a.mul(0.55).add(tB.a.mul(0.45)), 0.35, 0.96), s.farRockW.mul(0.68)),
      );
    });
    const finalN = safeNorm(baseN.add(vec3(lean.x, 0.0, lean.y).mul(s.meadowW.mul(0.18))), s.geomN);
    let rough: NF = roughVar;
    rough = mix(rough, float(0.9), s.veg.mul(0.18).mul(float(1.0).sub(s.sedBlend)));
    rough = mix(rough, max(rough, float(0.82)), s.rockyMeadow.mul(0.55));
    rough = mix(rough, max(rough, float(0.84)), s.cutSlopeRockW.mul(0.65));
    rough = mix(rough, max(rough, float(0.58)), s.wetUnder.mul(0.78));
    const wetTargetRough = mix(float(0.16), float(0.25), s.sem.b);
    rough = mix(rough, wetTargetRough, s.shoreWetW.mul(0.86));
    return vec4(finalN, clamp(rough, 0.04, 1.0));
  }).once();

  const evalAlbedo = Fn((): N4 => {
    const s = sharedSignals();
    const macroW = float(1.0).sub(s.mesoVis.mul(uDetailStyle.w));
    const albedo = s.macro.rgb.toVar();
    If(macroW.lessThan(0.999), () => {
      const baseDet = s.blendTri(albedoArrayNode, false, 0.5).rgb.toVar();
      If(s.sedBlend.greaterThan(LAYER_SKIP_W), () => {
        const sedAlb = s.blendSedimentTri(sedimentAlbedoArrayNode, false).rgb;
        baseDet.assign(mix(baseDet, sedAlb, s.sedBlend));
      });
      albedo.assign(mix(baseDet, s.macro.rgb, macroW));
    });
    If(s.cutSlopeRockW.greaterThan(0.01), () => {
      const screeBreakup = evaluateShoreMicroFbm2D(s.wPos.xz.mul(0.34)).x;
      const screeTone = mix(vec3(0.78, 0.75, 0.7), vec3(1.12, 1.08, 1.02), screeBreakup);
      albedo.assign(mix(albedo, albedo.mul(screeTone), s.cutSlopeRockW.mul(0.52)));
    });
    If(s.farRockW.greaterThan(0.01), () => {
      const { tA, tB } = sampleCliffOctaves(albedoArrayNode, s.wPos, s.wDx, s.wDy);
      const rockDetail = tA.rgb.mul(0.56).add(tB.rgb.mul(0.44));
      const strataPhase = s.wPos.y
        .mul(0.15)
        .add(s.wPos.x.mul(0.024))
        .sub(s.wPos.z.mul(0.019))
        .add(tA.g.mul(4.2));
      const strata = tsl
        .sin(strataPhase)
        .mul(0.048)
        .add(tsl.sin(strataPhase.mul(2.9)).mul(0.022));
      const rockMod = albedo.mul(float(0.54).add(rockDetail.mul(1.42))).add(vec3(strata));
      const frostLedge = tsl
        .smoothstep(ALPINE_FROST_LEDGE_MIN_Y_M, ALPINE_FROST_LEDGE_MAX_Y_M, s.wPos.y)
        .mul(tsl.smoothstep(0.83, 0.94, s.geomN.y))
        .mul(tsl.smoothstep(0.18, 0.34, rockDetail.g));
      const alpineCol = mix(rockMod, vec3(0.56, 0.59, 0.64), frostLedge.mul(0.48));
      albedo.assign(mix(albedo, clamp(alpineCol, vec3(0.02), vec3(0.95)), s.farRockW.mul(0.9)));
    });
    const vegW = clamp(
      s.sem.r.mul(0.14).add(s.sem.a.mul(0.18)).add(s.rockyMeadow.mul(0.16)).add(s.veg.mul(0.16)),
      0.0,
      0.34,
    ).mul(float(1.0).sub(s.sedBlend));
    albedo.assign(mix(albedo, vec3(0.105, 0.15, 0.06), vegW));
    albedo.assign(
      mix(albedo, uMeadowAppearance.rgb.mul(float(0.76).add(s.canopy.g.mul(0.24))), s.meadowW),
    );
    const mossCover = clamp(s.canopy.r.mul(0.7).add(s.sem.a).add(s.shoreWetW.mul(0.4)), 0, 1);
    const forestFloor = mix(vec3(0.48, 0.43, 0.31), vec3(0.41, 0.68, 0.32), mossCover);
    albedo.assign(albedo.mul(mix(vec3(1), forestFloor, s.understory)));
    const basePorosity = mix(float(0.42), float(0.66), s.sem.b);
    const sedPorosity = s.sedW.x.mul(0.42).add(s.sedW.y.mul(0.55)).add(s.sedW.z.mul(0.42));
    const porosityFactor = mix(basePorosity, sedPorosity, s.sedBlend);
    const wetDarken = mix(
      float(1.0),
      porosityFactor,
      clamp(s.shoreWetW.mul(uShoreWetness.y), 0.0, 1.0),
    );
    albedo.assign(albedo.mul(wetDarken));
    If(uShoreWetness.w.greaterThan(0.5).and(s.waterDepthM.greaterThan(0.02)), () => {
      const emerald = vec3(0.08, 0.78, 0.34);
      const amber = vec3(0.95, 0.68, 0.08);
      const crimson = vec3(0.86, 0.12, 0.14);
      const shallowToWade = tsl.smoothstep(float(0.3), float(0.4), s.waterDepthM);
      const wadeToDeep = tsl.smoothstep(float(1.22), float(1.38), s.waterDepthM);
      const heatCol = mix(mix(emerald, amber, shallowToWade), crimson, wadeToDeep);
      albedo.assign(mix(albedo, heatCol, float(0.62)));
    });
    return vec4(albedo, 1.0);
  }).once();

  const evalCoat = Fn((): N4 => {
    const wPos = tsl.positionWorld;
    const uv = clamp(wPos.xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0));
    const rawSem = max(texture(semanticTexNode, uv), vec4(0.0));
    const semSum = rawSem.r.add(rawSem.g).add(rawSem.b).add(rawSem.a);
    const sem = select(semSum.greaterThan(0.0001), rawSem.div(semSum), vec4(1, 0, 0, 0));
    const { shoreWetW, sedBlend, sedW } = sampleFragmentShoreState(wPos);
    const vegTex = texture(vegMacroTexNode, uv);
    const veg = vegTex.g;
    const rocky = sem.b.mul(sem.r.add(sem.a)).mul(MOSSY_ROCK_PEAK_SCALE);
    const wet = clamp(sem.a.mul(veg), 0.0, 1.0);
    const macroN = evalContinuousGeomNormal();
    const viewDirW = safeNorm(uCameraPos.sub(wPos), vec3(0, 1, 0));
    const grazingOcc = tsl.smoothstep(0.05, 0.44, clamp(dot(macroN, viewDirW), 0.0, 1.0));
    const sunFacing = tsl.smoothstep(-0.06, 0.24, dot(macroN, uSunDir));
    const canopyOcc = float(1.0).sub(vegTex.b.mul(0.52));
    const specOcc = grazingOcc.mul(canopyOcc).mul(mix(float(0.28), float(1.0), sunFacing));
    const baseRefl = mix(
      dot(sem, uSemanticReflectance),
      dot(sedW, uSedimentReflectance.xyz),
      sedBlend,
    );
    const spec = baseRefl
      .mul(1.6)
      .mul(mix(specOcc, float(1.0), shoreWetW.mul(0.55)))
      .mul(float(1.0).sub(rocky.mul(0.45)))
      .mul(float(1.0).sub(wet.mul(0.25)));
    const dryClearcoat = mix(
      dot(sem, uSemanticClearcoat),
      dot(sedW, uSedimentClearcoat.xyz),
      sedBlend,
    )
      .mul(specOcc)
      .mul(float(1.0).sub(wet.mul(0.5)));
    const clearcoat = mix(dryClearcoat, uShoreWetness.z, shoreWetW);
    const dryCoatRough = max(
      mix(
        dot(sem, uSemanticClearcoatRoughness),
        dot(sedW, uSedimentClearcoatRoughness.xyz),
        sedBlend,
      ),
      mix(float(0.52), float(0.68), wet),
    );
    const coatRough = mix(dryCoatRough, float(0.1), shoreWetW);
    return vec4(clearcoat, coatRough, clamp(spec, 0.0, 0.85), float(1.0).sub(vegTex.b.mul(0.42)));
  }).once();

  const nrOut = evalNormalRough();
  const coatOut = evalCoat();
  const sampleFarShadow = createFarCanopyHorizonShadowSampler({
    horizonShadowTexNode,
    vegMacroTexNode,
    uDomain,
    uCameraPos,
    uSunDir,
    uFarShadowParams,
  });
  const viewNormal = tsl.transformNormalByViewMatrix(nrOut.xyz, tsl.cameraViewMatrix);
  const nDx = tsl.dFdx(viewNormal);
  const nDy = tsl.dFdy(viewNormal);
  const nVar = tsl
    .min(float(KAPLANYAN_SPECULAR_VARIANCE_CAP), dot(nDx, nDx).add(dot(nDy, nDy)))
    .mul(0.8);
  const material = new TerrainPhysicalNodeMaterial({ metalness: 0.0 });
  material.positionNode = displacedPos();
  material.colorNode = evalAlbedo();
  material.aoNode = coatOut.w;
  material.normalNode = viewNormal;
  material.clearcoatNormalNode = viewNormal;
  material.roughnessNode = tsl.sqrt(clamp(nrOut.w.mul(nrOut.w).add(nVar), 0.025, 1.0));
  material.clearcoatNode = coatOut.x;
  material.clearcoatRoughnessNode = tsl.sqrt(clamp(coatOut.y.mul(coatOut.y).add(nVar), 0.01, 1.0));
  material.specularIntensityNode = coatOut.z;

  const applyMaterialConfig = (cfg: TerrainMaterialConfig): void => {
    const { detailLod: dl, macroSurface: ms, shoreWetness: sw } = cfg;
    uFrequencyPolicy.value.set(
      cfg.physicalTextureScalePerM,
      dl.microNormalStrength,
      dl.dampStrength,
      uFrequencyPolicy.value.w,
    );
    uPhysicalSedimentScale.value = cfg.physicalSedimentScalePerM;
    uDetailFades.value.set(...dl.mesoFadeMPerPixel, ...dl.microFadeMPerPixel);
    uDetailStyle.value.set(...dl.dampTintLinear, dl.mesoDetailWeight);
    const setM = (u: Vector4, k: 'reflectance' | 'clearcoat' | 'clearcoatRoughness') =>
      u.set(ms.grass[k], ms.dirt[k], ms.rock[k], ms.damp[k]);
    const setSed = (u: Vector4, k: 'reflectance' | 'clearcoat' | 'clearcoatRoughness') =>
      u.set(ms.coastalSand[k], ms.riverPebble[k], ms.siltMud[k], u.w);
    setM(uSemanticReflectance.value, 'reflectance');
    setM(uSemanticClearcoat.value, 'clearcoat');
    setM(uSemanticClearcoatRoughness.value, 'clearcoatRoughness');
    setSed(uSedimentReflectance.value, 'reflectance');
    setSed(uSedimentClearcoat.value, 'clearcoat');
    setSed(uSedimentClearcoatRoughness.value, 'clearcoatRoughness');
    uShoreWetness.value.set(
      sw.wetBandHeightM,
      sw.porosityDarkeningScale,
      sw.wetClearcoatStrength,
      uShoreWetness.value.w,
    );
  };
  applyMaterialConfig(initialConfig);

  return {
    material,
    uniforms: {
      domain: uDomain.value,
      heightGrid: uHeightGrid.value,
      cameraPos: uCameraPos.value,
      sunDir: uSunDir.value,
      farShadowParams: uFarShadowParams.value,
      geomorphEnabled: uGeomorphEnabled,
      physicalSedimentScalePerM: uPhysicalSedimentScale,
      frequencyPolicy: uFrequencyPolicy.value,
      detailFades: uDetailFades.value,
      detailStyle: uDetailStyle.value,
      semanticReflectance: uSemanticReflectance.value,
      semanticClearcoat: uSemanticClearcoat.value,
      semanticClearcoatRoughness: uSemanticClearcoatRoughness.value,
      sedimentReflectance: uSedimentReflectance.value,
      sedimentClearcoat: uSedimentClearcoat.value,
      sedimentClearcoatRoughness: uSedimentClearcoatRoughness.value,
      shoreWetness: uShoreWetness.value,
      meadowAppearance: uMeadowAppearance.value,
    },
    heightTexNode,
    meadowCanopyTexture: meadowCanopyTex,
    setHeightTexture: bindTerrainDataTexture(heightTexNode),
    setHorizonShadowTexture: (t) => {
      horizonShadowTexNode.value = t;
    },
    setNormalTexture: bindTerrainDataTexture(normalMacroTexNode),
    setSemanticTexture: bindTerrainDataTexture(semanticTexNode),
    setMacroTexture: bindTerrainDataTexture(macroTexNode),
    setVegMacroTexture: bindTerrainDataTexture(vegMacroTexNode),
    setWaterFieldTexture: bindTerrainDataTexture(waterFieldTexNode),
    setSedimentTexture: bindTerrainDataTexture(sedimentTexNode),
    setSedimentArrayTextures: (a, nr) => {
      a.wrapS = a.wrapT = RepeatWrapping;
      a.needsUpdate = true;
      nr.wrapS = nr.wrapT = RepeatWrapping;
      nr.needsUpdate = true;
      sedimentAlbedoArrayNode.value = a;
      sedimentNormalArrayNode.value = nr;
    },
    setArrayTextures: (a, nr) => {
      a.wrapS = a.wrapT = RepeatWrapping;
      a.needsUpdate = true;
      nr.wrapS = nr.wrapT = RepeatWrapping;
      nr.needsUpdate = true;
      albedoArrayNode.value = a;
      normalArrayNode.value = nr;
    },
    setWadingHeatmapEnabled: (enabled) => {
      uShoreWetness.value.w = enabled ? 1.0 : 0.0;
    },
    isWadingHeatmapEnabled: () => uShoreWetness.value.w > 0.5,
    setCloudShadowNode: (_nodeOrFn) => {},
    sampleFarShadow,
    applyMaterialConfig,
    applyQualityPolicy: (p) => {
      uGeomorphEnabled.value = p.cdlod.geomorphing ? 1.0 : 0.0;
      uFrequencyPolicy.value.w = p.tier === 'low' ? 0.0 : p.tier === 'balanced' ? 1.0 : 2.0;
    },
    dispose: () => {
      material.dispose();
      for (const t of ownedTextures) t.dispose();
    },
  };
}

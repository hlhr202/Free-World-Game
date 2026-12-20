import * as THREE from 'three/webgpu';
import { type MeshPhysicalNodeMaterial, RepeatWrapping, Vector3, Vector4 } from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { TerrainMaterial as TerrainMaterialConfig } from '../../schemas/terrain';
import { DEFAULT_TERRAIN_MATERIAL_CATALOG } from '../../data/terrain';
import type { ResolvedQualityPolicy } from '../quality';
import { createMeadowCanopyTexture } from './meadow-canopy-bake';
import { createFarCanopyHorizonShadowSampler } from './terrain-canopy-shadow';
import {
  TerrainPhysicalNodeMaterial,
  createTerrainHeightSampler,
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
  frequencyPolicy: Vector4;
  detailFades: Vector4;
  detailStyle: Vector4;
  semanticReflectance: Vector4;
  semanticClearcoat: Vector4;
  semanticClearcoatRoughness: Vector4;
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
  setArrayTextures: (
    albedo: THREE.CompressedArrayTexture | THREE.DataArrayTexture,
    normRough: THREE.CompressedArrayTexture | THREE.DataArrayTexture,
  ) => void;
  setCloudShadowNode: (nodeOrFn: CloudShadowNodeInput) => void;
  sampleFarShadow: (worldPos: THREE.Node<'vec3'>) => THREE.Node<'float'>;
  applyMaterialConfig: (cfg: TerrainMaterialConfig) => void;
  applyQualityPolicy: (policy: ResolvedQualityPolicy) => void;
  dispose: () => void;
}

const { Fn, If, clamp, dot, float, int, max, mix, select, texture, vec2, vec3, vec4 } = tsl;
const LAYER_SKIP_W = 0.03;

export function createTerrainMaterial(
  initialConfig: TerrainMaterialConfig = DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default!,
): TerrainMaterialHandle {
  const meadowCanopyTex = createMeadowCanopyTexture();
  const ownedTextures: THREE.Texture[] = [meadowCanopyTex];
  const mkNode = (kind: 'array' | 'height' | 'rgba', r = 0, g = 0, b = 0, a = 255): TexVec4 => {
    const t = makeFallback(kind, r, g, b, a);
    ownedTextures.push(t);
    return texture<'vec4'>(t);
  };
  const heightTexNode = mkNode('height');
  const horizonShadowTexNode = mkNode('rgba', 0, 255, 0, 0);
  const normalMacroTexNode = mkNode('rgba', 128, 255, 128, 255);
  const semanticTexNode = mkNode('rgba', 255, 0, 0, 0);
  const macroTexNode = mkNode('rgba', 46, 79, 26, 219);
  const vegMacroTexNode = mkNode('rgba', 0, 128, 0, 255);
  const meadowCanopyTexNode = texture<'vec4'>(meadowCanopyTex);
  const albedoArrayNode = mkNode('array', 56, 86, 32, 255);
  const normalArrayNode = mkNode('array', 128, 128, 255, 210);

  const uDomain = tsl.uniform(new Vector4(-800, -800, 1600, 1600));
  const uHeightGrid = tsl.uniform(new Vector4(513, 513, 512, 3.125));
  const uCameraPos = tsl.uniform(new Vector3(0, 10, 0));
  const uSunDir = tsl.uniform(new Vector3(0.45, 0.8, 0.38));
  const uFarShadowParams = tsl.uniform(new Vector4(185, 256, 0, 1));
  const uGeomorphEnabled = tsl.uniform(1.0);
  const uFrequencyPolicy = tsl.uniform(new Vector4(0.08, 0.78, 0.65, 2.0));
  const uDetailFades = tsl.uniform(new Vector4(0.35, 1.5, 0.12, 0.9));
  const uDetailStyle = tsl.uniform(new Vector4(0.72, 0.82, 0.68, 0.82));
  const uSemanticReflectance = tsl.uniform(new Vector4(0.22, 0.26, 0.34, 0.36));
  const uSemanticClearcoat = tsl.uniform(new Vector4(0.0, 0.0, 0.0, 0.04));
  const uSemanticClearcoatRoughness = tsl.uniform(new Vector4(0.6, 0.6, 0.55, 0.56));
  const uMeadowAppearance = tsl.uniform(new Vector4(0.118, 0.215, 0.066, 1.52));
  const cdlodParams = tsl.attribute('aCdlodParams', 'vec4');
  const cdlodRect = tsl.attribute('aCdlodRect', 'vec4');
  const sampleH = createTerrainHeightSampler(heightTexNode, uDomain, uHeightGrid);

  const displacedPos = Fn((): N3 => {
    const ix = tsl.floor(tsl.positionLocal.x.mul(32.0).add(0.5)).toVar();
    const iz = tsl.floor(tsl.positionLocal.z.mul(32.0).add(0.5)).toVar();
    const m = int(tsl.floor(cdlodParams.w.add(0.5)));
    const [oddX, oddZ] = [ix.mod(2.0).greaterThan(0.5), iz.mod(2.0).greaterThan(0.5)];
    If(
      iz
        .lessThan(0.5)
        .and(m.bitAnd(int(1)).notEqual(int(0)))
        .and(oddX),
      () => ix.subAssign(1.0),
    );
    If(
      ix
        .greaterThan(31.5)
        .and(m.bitAnd(int(2)).notEqual(int(0)))
        .and(oddZ),
      () => iz.subAssign(1.0),
    );
    If(
      iz
        .greaterThan(31.5)
        .and(m.bitAnd(int(4)).notEqual(int(0)))
        .and(oddX),
      () => ix.subAssign(1.0),
    );
    If(
      ix
        .lessThan(0.5)
        .and(m.bitAnd(int(8)).notEqual(int(0)))
        .and(oddZ),
      () => iz.subAssign(1.0),
    );
    const baseXZ = cdlodRect.xy.add(vec2(ix, iz).div(32.0).mul(cdlodRect.z));
    const fineS = tsl.pow(2.0, cdlodParams.z);
    const fineH = sampleH(baseXZ, fineS);
    const parentH = sampleH(baseXZ, fineS.mul(2.0));
    const dist = vec3(baseXZ.x, fineH, baseXZ.y).distance(uCameraPos);
    const morph = clamp(
      dist.sub(cdlodParams.x).div(max(cdlodParams.y.sub(cdlodParams.x), 0.001)),
      0.0,
      1.0,
    ).mul(uGeomorphEnabled);
    return vec3(baseXZ.x, mix(fineH, parentH, morph), baseXZ.y);
  });

  const sharedSignals = () => {
    const wPos = tsl.positionWorld;
    const wDx = tsl.dFdx(wPos);
    const wDy = tsl.dFdy(wPos);
    const mpp = max(
      max(tsl.length(wDx), tsl.length(wDy)),
      max(tsl.length(tsl.fwidth(wPos)), 0.0001),
    );
    const uv = clamp(wPos.xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0));
    const geomN = safeNorm(texture(normalMacroTexNode, uv).xyz.mul(2.0).sub(1.0), vec3(0, 1, 0));
    // Deadzone-normalized n^4 triplanar weights: C1-smooth across all slopes with zero step seam
    const n2 = geomN.mul(geomN);
    const n4 = max(n2.mul(n2).sub(vec3(0.05)), vec3(0.0));
    const tri = vec3(n4.y, n4.x, n4.z).div(max(n4.x.add(n4.y).add(n4.z), 0.0001));
    const rawSem = max(texture(semanticTexNode, uv), vec4(0.0));
    const semSum = rawSem.r.add(rawSem.g).add(rawSem.b).add(rawSem.a);
    const sem = select(semSum.greaterThan(0.0001), rawSem.div(semSum), vec4(1, 0, 0, 0));
    const macro = texture(macroTexNode, uv);
    const veg = texture(vegMacroTexNode, uv).g;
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
    // Smoothly ramp meadow canopy fill across 7..34m world distance in lockstep with multi-stage 3D grass thinning
    const camDist = wPos.distance(uCameraPos);
    const meadowDistW = mix(float(0.24), float(1.0), tsl.smoothstep(7.0, 34.0, camDist));
    const meadowW = meadowDistW.mul(
      clamp(sil.mul(meadowElig).mul(uMeadowAppearance.w.mul(0.92)), 0.0, 1.0),
    );
    const grassSum = sem.r.add(sem.a);
    const domLayer = select(
      sem.b.greaterThanEqual(grassSum).and(sem.b.greaterThanEqual(sem.g)),
      int(2),
      select(sem.g.greaterThanEqual(grassSum), int(1), int(0)),
    );
    // Smooth monotonic mossy-rock transition (peaks gently at 50/50 grass-rock, zero cliff-drop)
    const rockyMeadow = sem.b.mul(grassSum).mul(1.65);
    const wetUnder = clamp(sem.a.mul(veg), 0.0, 1.0);
    const creviceNoise = canopy.r.sub(0.5);
    const blendTri = (texNode: TexVec4, decodeN: boolean, singleThresh: number): N4 => {
      const tap = (l: NI) =>
        triplanarHex(texNode, l, uFrequencyPolicy.x, wPos, wDx, wDy, tri, geomN, decodeN);
      const fb = decodeN ? vec4(geomN, macro.a) : vec4(macro.rgb, 1.0);
      // Skip layers whose (8-bit, bilinear) weight is a sliver: 0.001 never skipped anything, so every
      // pixel paid all 3 hex/triplanar layers. Kept weights ramp from 0 at the skip threshold (no seam).
      const gSum = grassSum;
      const keepW = (w: NF) =>
        select(
          w.greaterThan(LAYER_SKIP_W),
          w.mul(tsl.smoothstep(LAYER_SKIP_W, LAYER_SKIP_W * 2, w)),
          float(0.0),
        );
      const [w0, w1, w2] = [keepW(gSum), keepW(sem.g), keepW(sem.b)];
      const [c0, c1, c2] = [fb.toVar(), fb.toVar(), fb.toVar()];
      If(uFrequencyPolicy.w.lessThan(singleThresh), () => {
        const sel = tap(domLayer);
        c0.assign(sel);
        c1.assign(sel);
        c2.assign(sel);
      }).Else(() => {
        If(gSum.greaterThan(LAYER_SKIP_W), () => {
          c0.assign(tap(int(0)));
        });
        If(sem.g.greaterThan(LAYER_SKIP_W), () => {
          c1.assign(tap(int(1)));
        });
        If(sem.b.greaterThan(LAYER_SKIP_W), () => {
          c2.assign(tap(int(2)));
        });
      });
      // Non-squaring perceptual crevice modulation: smooth macro slope gradient + organic micro breakup
      const pH = (c: N4, bias: number) =>
        (decodeN
          ? float(1.0).sub(c.a)
          : tsl.sqrt(max(dot(c.rgb, vec3(0.3, 0.59, 0.11)), 0.0001))
        ).sub(bias);
      const d0 = pH(c0, 0.34).add(creviceNoise.mul(0.28));
      const d1 = pH(c1, 0.38).sub(creviceNoise.mul(0.12));
      const d2 = pH(c2, 0.42).sub(creviceNoise.mul(0.32));
      const modW = (w: NF, d: NF) => max(w.add(w.mul(float(1.0).sub(w)).mul(d.mul(1.35))), 0.0);
      const [bw0, bw1, bw2] = [modW(w0, d0), modW(w1, d1), modW(w2, d2)];
      const sumBw = bw0.add(bw1).add(bw2);
      const [sw0, sw1, sw2] = [
        select(sumBw.greaterThan(0.0001), bw0.div(sumBw), grassSum),
        select(sumBw.greaterThan(0.0001), bw1.div(sumBw), sem.g),
        select(sumBw.greaterThan(0.0001), bw2.div(sumBw), sem.b),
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
    return {
      wPos,
      wDx,
      wDy,
      geomN,
      sem,
      macro,
      veg,
      canopy,
      mesoVis,
      microVis,
      farRockW,
      meadowW,
      rockyMeadow,
      wetUnder,
      blendTri,
    };
  };

  const evalNormalRough = Fn((): N4 => {
    const s = sharedSignals();
    const detail = vec4(s.geomN, s.macro.a).toVar();
    If(s.mesoVis.greaterThan(0.01), () => {
      detail.assign(s.blendTri(normalArrayNode, true, 0.5));
    });
    const lean = s.canopy.ba.mul(2.0).sub(1.0);
    const rockMesoN = s.sem.b.mul(s.mesoVis).mul(0.88);
    const nBlend = clamp(
      max(clamp(uFrequencyPolicy.y, 0.0, 1.0).mul(s.microVis), rockMesoN).add(
        s.veg.mul(0.08).mul(s.mesoVis),
      ),
      0.0,
      1.0,
    );
    const baseN = safeNorm(mix(s.geomN, detail.xyz, nBlend), s.geomN).toVar();
    // Remap porous soil/grass/rock detail roughness into [0.58..0.96] so micro-pockets never look like wet plastic or trigger SSR
    const detailRough = mix(float(0.58), float(0.96), detail.a);
    const roughVar = mix(s.macro.a, detailRough, s.mesoVis).toVar();
    // Distant alpine cliff tangent + vertical-bitangent 2-octave normal relief for crisp 3D facets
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
    rough = mix(rough, float(0.9), s.veg.mul(0.18));
    rough = mix(rough, max(rough, float(0.82)), s.rockyMeadow.mul(0.55));
    rough = mix(rough, max(rough, float(0.58)), s.wetUnder.mul(0.78));
    return vec4(finalN, clamp(rough, 0.04, 1.0));
  }).once();

  const evalAlbedo = Fn((): N4 => {
    const s = sharedSignals();
    const macroW = float(1.0).sub(s.mesoVis.mul(uDetailStyle.w));
    const albedo = s.macro.rgb.toVar();
    If(macroW.lessThan(0.999), () => {
      albedo.assign(mix(s.blendTri(albedoArrayNode, false, 0.5).rgb, s.macro.rgb, macroW));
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
      // High-contrast granite/slate detail + subtle frost only on nearly flat high ledges (> 138m, ny > 0.84)
      const rockMod = albedo.mul(float(0.54).add(rockDetail.mul(1.42))).add(vec3(strata));
      const frostLedge = tsl
        .smoothstep(138.0, 185.0, s.wPos.y)
        .mul(tsl.smoothstep(0.83, 0.94, s.geomN.y))
        .mul(tsl.smoothstep(0.18, 0.34, rockDetail.g));
      const alpineCol = mix(rockMod, vec3(0.56, 0.59, 0.64), frostLedge.mul(0.48));
      albedo.assign(mix(albedo, clamp(alpineCol, vec3(0.02), vec3(0.95)), s.farRockW.mul(0.9)));
    });
    const vegW = clamp(
      s.sem.r.mul(0.14).add(s.sem.a.mul(0.18)).add(s.rockyMeadow.mul(0.16)).add(s.veg.mul(0.16)),
      0.0,
      0.34,
    );
    albedo.assign(mix(albedo, vec3(0.105, 0.15, 0.06), vegW));
    albedo.assign(
      mix(albedo, uMeadowAppearance.rgb.mul(float(0.76).add(s.canopy.g.mul(0.24))), s.meadowW),
    );
    return vec4(albedo, 1.0);
  }).once();

  const evalCoat = Fn((): N4 => {
    const uv = clamp(tsl.positionWorld.xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0));
    const rawSem = max(texture(semanticTexNode, uv), vec4(0.0));
    const semSum = rawSem.r.add(rawSem.g).add(rawSem.b).add(rawSem.a);
    const sem = select(semSum.greaterThan(0.0001), rawSem.div(semSum), vec4(1, 0, 0, 0));
    const vegTex = texture(vegMacroTexNode, uv);
    const veg = vegTex.g;
    const rocky = sem.b.mul(sem.r.add(sem.a)).mul(1.65);
    const wet = clamp(sem.a.mul(veg), 0.0, 1.0);
    // Grazing micro-cavity & horizon specular occlusion eliminates silver-white Fresnel rim wires and back-slope plastic sheen
    const macroN = safeNorm(texture(normalMacroTexNode, uv).xyz.mul(2.0).sub(1.0), vec3(0, 1, 0));
    const viewDirW = safeNorm(uCameraPos.sub(tsl.positionWorld), vec3(0, 1, 0));
    const grazingOcc = tsl.smoothstep(0.05, 0.44, clamp(dot(macroN, viewDirW), 0.0, 1.0));
    const sunFacing = tsl.smoothstep(-0.06, 0.24, dot(macroN, uSunDir));
    const canopyOcc = float(1.0).sub(vegTex.b.mul(0.52));
    const specOcc = grazingOcc.mul(canopyOcc).mul(mix(float(0.28), float(1.0), sunFacing));
    const spec = dot(sem, uSemanticReflectance)
      .mul(1.6)
      .mul(specOcc)
      .mul(float(1.0).sub(rocky.mul(0.45)))
      .mul(float(1.0).sub(wet.mul(0.25)));
    return vec4(
      dot(sem, uSemanticClearcoat)
        .mul(specOcc)
        .mul(float(1.0).sub(wet.mul(0.5))),
      max(dot(sem, uSemanticClearcoatRoughness), mix(float(0.52), float(0.68), wet)),
      clamp(spec, 0.0, 0.85),
      float(1.0).sub(vegTex.b.mul(0.42)),
    );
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
  // Kaplanyan geometric specular anti-aliasing suppresses sub-pixel normal-map sun glint white dots
  const nDx = tsl.dFdx(viewNormal);
  const nDy = tsl.dFdy(viewNormal);
  const nVar = tsl.min(float(0.28), dot(nDx, nDx).add(dot(nDy, nDy))).mul(0.8);
  const material = new TerrainPhysicalNodeMaterial({ metalness: 0.0 });
  material.positionNode = displacedPos();
  material.colorNode = evalAlbedo();
  material.aoNode = coatOut.w;
  material.normalNode = viewNormal;
  material.clearcoatNormalNode = viewNormal;
  material.roughnessNode = tsl.sqrt(clamp(nrOut.w.mul(nrOut.w).add(nVar), 0.34, 1.0));
  material.clearcoatNode = coatOut.x;
  material.clearcoatRoughnessNode = tsl.sqrt(clamp(coatOut.y.mul(coatOut.y).add(nVar), 0.32, 1.0));
  material.specularIntensityNode = coatOut.z;

  const applyMaterialConfig = (cfg: TerrainMaterialConfig): void => {
    const { detailLod: dl, macroSurface: ms } = cfg;
    uFrequencyPolicy.value.set(
      cfg.physicalTextureScalePerM,
      dl.microNormalStrength,
      dl.dampStrength,
      uFrequencyPolicy.value.w,
    );
    uDetailFades.value.set(...dl.mesoFadeMPerPixel, ...dl.microFadeMPerPixel);
    uDetailStyle.value.set(...dl.dampTintLinear, dl.mesoDetailWeight);
    const setM = (u: Vector4, k: 'reflectance' | 'clearcoat' | 'clearcoatRoughness') =>
      u.set(ms.grass[k], ms.dirt[k], ms.rock[k], ms.damp[k]);
    setM(uSemanticReflectance.value, 'reflectance');
    setM(uSemanticClearcoat.value, 'clearcoat');
    setM(uSemanticClearcoatRoughness.value, 'clearcoatRoughness');
  };
  applyMaterialConfig(initialConfig);

  const bind = (n: TexVec4) => (t: THREE.DataTexture) => {
    n.value = t;
  };
  return {
    material,
    uniforms: {
      domain: uDomain.value,
      heightGrid: uHeightGrid.value,
      cameraPos: uCameraPos.value,
      sunDir: uSunDir.value,
      farShadowParams: uFarShadowParams.value,
      geomorphEnabled: uGeomorphEnabled,
      frequencyPolicy: uFrequencyPolicy.value,
      detailFades: uDetailFades.value,
      detailStyle: uDetailStyle.value,
      semanticReflectance: uSemanticReflectance.value,
      semanticClearcoat: uSemanticClearcoat.value,
      semanticClearcoatRoughness: uSemanticClearcoatRoughness.value,
      meadowAppearance: uMeadowAppearance.value,
    },
    heightTexNode,
    meadowCanopyTexture: meadowCanopyTex,
    setHeightTexture: bind(heightTexNode),
    setHorizonShadowTexture: (t) => {
      horizonShadowTexNode.value = t;
    },
    setNormalTexture: bind(normalMacroTexNode),
    setSemanticTexture: bind(semanticTexNode),
    setMacroTexture: bind(macroTexNode),
    setVegMacroTexture: bind(vegMacroTexNode),
    setArrayTextures: (a, nr) => {
      a.wrapS = a.wrapT = RepeatWrapping;
      a.needsUpdate = true;
      nr.wrapS = nr.wrapT = RepeatWrapping;
      nr.needsUpdate = true;
      albedoArrayNode.value = a;
      normalArrayNode.value = nr;
    },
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

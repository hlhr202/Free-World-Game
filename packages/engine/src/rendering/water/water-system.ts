import type PassNode from 'three/src/nodes/display/PassNode.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import { context, convertToTexture, passTexture, texture } from 'three/tsl';
import {
  ClampToEdgeWrapping,
  DataTexture,
  DepthTexture,
  FloatType,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  Matrix4,
  Mesh,
  NearestFilter,
  NoColorSpace,
  Node,
  NodeUpdateType,
  PerspectiveCamera,
  RedFormat,
  RenderTarget,
  RendererUtils,
  RGBAFormat,
  Scene,
  Sphere,
  UnsignedByteType,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Camera,
  type NodeBuilder,
  type NodeFrame,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  DEFAULT_OCEAN_CONFIG,
  type OceanConfig,
  type TerrainRecipe,
  type VegetationProfile,
} from '@free-world/shared';
import type { AtmosphereSystem } from '../atmosphere/atmosphere-system';
import type { CloudSystem } from '../clouds/cloud-system';
import type { ResolvedQualityPolicy } from '../quality';
import {
  RENDER_STAGES,
  registerRenderStageOwner,
  tagRenderStageResource,
} from '../render-stage-profiler';
import type {
  PipelineAttachmentContext,
  WaterCompositeHook,
  WaterCompositeResult,
} from '../render-pipeline';
import {
  buildAllStitchedPatchGeometries,
  CDLOD_DOMAIN_EXTENT_XZ,
  CDLOD_DOMAIN_ORIGIN_XZ,
  CDLOD_SAMPLES_PER_AXIS,
} from '../terrain/cdlod-quadtree';
import type { TerrainSystem } from '../terrain/terrain-system';
import { deriveWaterCelestialOptics } from './water-celestial-optics';
import { createWaterMaterial, type WaterMaterialHandle } from './water-material';
import {
  buildHorizonOceanSkirtGeometry,
  buildWaterCdlodHierarchy,
  isHorizonOceanSkirtInFrustum,
  selectWaterCdlodPatches,
  WATER_CDLOD_NEAR_MAX_DEPTH,
  type WaterCdlodHierarchy,
  type WaterCdlodSelectionResult,
} from './water-mesh';
import { WaterRippleCompute, type WaterRippleImpulse } from './water-ripple-compute';
import { WaterSpectrumCompute } from './water-spectrum-compute';

export const MAX_WATER_PATCH_POOL = 2048;

export type { WaterRippleImpulse };

export interface WaterTerrainWorkerInput {
  heights513: Float32Array;
  waterField513?: Float32Array | undefined;
  waterPreset513?: Uint8Array | undefined;
  domain?:
    | {
        originX: number;
        originZ: number;
        extentX: number;
        extentZ: number;
        samplesX: number;
        samplesZ: number;
      }
    | undefined;
  originXzM?: readonly [number, number] | undefined;
  extentM?: readonly [number, number] | undefined;
  resolution?: readonly [number, number] | undefined;
}

export interface WaterSystemDiagnostics {
  oceanEnabled: boolean;
  seaLevelM: number;
  waterBodyCount: number;
  activeWaterPatches: number;
  activeRippleImpulses: number;
}

export interface WaterSystemOptions {
  terrainSystem?: TerrainSystem | null | undefined;
  cloudSystem?: CloudSystem | null | undefined;
  atmosphereSystem?: AtmosphereSystem | null | undefined;
  poolSize?: number | undefined;
  initialSpectrumResolution?: number | undefined;
}

const _drawSize = new Vector2();
const _tempProj = new Matrix4();
let _waterRendererState: RendererUtils.RendererState;

function computeUnjitteredProjectionMatrix(camera: Camera, out: Matrix4): Matrix4 {
  if (camera instanceof PerspectiveCamera && camera.view && camera.view.enabled) {
    const near = camera.near;
    const far = camera.far;
    const top = (near * Math.tan((Math.PI / 360) * camera.fov)) / camera.zoom;
    const height = 2 * top;
    const width = camera.aspect * height;
    const left = -0.5 * width;
    return out.makePerspective(
      left,
      left + width,
      top,
      top - height,
      near,
      far,
      camera.coordinateSystem,
    );
  }
  return out.copy(camera.projectionMatrix);
}

class WaterCompositePassNode extends Node {
  readonly renderTarget: RenderTarget;
  readonly preWaterColorNode: TextureNode;
  readonly opaqueDepthNode: TextureNode;
  readonly opaqueVelocityNode: TextureNode;

  private readonly colorTextureNode: TextureNode;
  private readonly depthTextureNode: TextureNode;
  private readonly velocityTextureNode: TextureNode;
  private renderTargetInitialized = false;

  constructor(
    private readonly waterSystem: WaterSystem,
    private readonly scenePass: PassNode,
    inputColorNode: Node<'vec4'>,
    opaqueDepthNode: TextureNode,
    opaqueVelocityNode: TextureNode,
    private readonly camera: Camera,
    private readonly hasAtmosphere: boolean,
  ) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.preWaterColorNode = convertToTexture(inputColorNode);
    registerRenderStageOwner(this.preWaterColorNode, RENDER_STAGES.atmosphereComposite);
    this.opaqueDepthNode = opaqueDepthNode;
    this.opaqueVelocityNode = opaqueVelocityNode;

    this.renderTarget = new RenderTarget(1, 1, {
      count: 2,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthBuffer: true,
    });
    tagRenderStageResource(this.renderTarget, RENDER_STAGES.waterComposite);
    const compositeDepthTex = new DepthTexture(1, 1);
    (compositeDepthTex as DepthTexture & { renderTarget?: RenderTarget }).renderTarget =
      this.renderTarget;
    this.renderTarget.depthTexture = compositeDepthTex;
    const colorTex = this.renderTarget.textures[0];
    const velTex = this.renderTarget.textures[1];
    if (!colorTex || !velTex || !this.renderTarget.depthTexture) {
      throw new Error('WaterCompositePassNode failed to allocate MRT render target attachments.');
    }
    colorTex.name = 'WaterComposite.color';
    velTex.name = 'WaterComposite.velocity';
    this.renderTarget.depthTexture.name = 'WaterComposite.depth';

    const selfAsPass = this as WaterCompositePassNode & PassNode;
    this.colorTextureNode = passTexture(selfAsPass, colorTex);
    this.colorTextureNode.mergeable = false;
    this.velocityTextureNode = passTexture(selfAsPass, velTex);
    this.velocityTextureNode.mergeable = false;
    this.depthTextureNode = passTexture(selfAsPass, this.renderTarget.depthTexture);
    this.depthTextureNode.mergeable = false;
  }

  getColorTextureNode(): TextureNode {
    return this.colorTextureNode;
  }

  getDepthTextureNode(): TextureNode {
    return this.depthTextureNode;
  }

  getVelocityTextureNode(): TextureNode {
    return this.velocityTextureNode;
  }

  override setup(builder: NodeBuilder): Node {
    this.opaqueDepthNode.build(builder);
    this.opaqueVelocityNode.build(builder);
    this.preWaterColorNode.build(builder);

    const preColorTex = this.preWaterColorNode.value;
    const opaqueVelTex = this.opaqueVelocityNode.value;
    const opaqueDepthTex = this.opaqueDepthNode.value;
    const dstColorTex = this.renderTarget.textures[0];
    const dstVelTex = this.renderTarget.textures[1];
    if (dstColorTex && preColorTex) {
      dstColorTex.format = preColorTex.format;
      dstColorTex.type = preColorTex.type;
      dstColorTex.minFilter = preColorTex.minFilter;
      dstColorTex.magFilter = preColorTex.magFilter;
    }
    if (dstVelTex && opaqueVelTex) {
      dstVelTex.format = opaqueVelTex.format;
      dstVelTex.type = opaqueVelTex.type;
      dstVelTex.minFilter = opaqueVelTex.minFilter;
      dstVelTex.magFilter = opaqueVelTex.magFilter;
    }
    if (this.renderTarget.depthTexture && opaqueDepthTex instanceof DepthTexture) {
      this.renderTarget.depthTexture.format = opaqueDepthTex.format;
      this.renderTarget.depthTexture.type = opaqueDepthTex.type;
      this.renderTarget.depthTexture.minFilter = opaqueDepthTex.minFilter;
      this.renderTarget.depthTexture.magFilter = opaqueDepthTex.magFilter;
    }

    const sharedCtx = (
      builder as NodeBuilder & { getSharedContext: () => Record<string, unknown> }
    ).getSharedContext();
    this.waterSystem.bindCompositeInputs(
      this.preWaterColorNode,
      this.opaqueDepthNode,
      this.hasAtmosphere,
      sharedCtx,
    );

    return this.colorTextureNode;
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null;
    if (!renderer) return undefined;

    if (typeof frame.updateBeforeNode === 'function') {
      frame.updateBeforeNode(this.scenePass);
      frame.updateBeforeNode(this.preWaterColorNode);
    }

    const srcColorTex = this.preWaterColorNode.value;
    const srcVelTex = this.opaqueVelocityNode.value;
    const srcDepthTex = this.opaqueDepthNode.value;
    const dstColorTex = this.renderTarget.textures[0];
    const dstVelTex = this.renderTarget.textures[1];
    const dstDepthTex = this.renderTarget.depthTexture;
    if (!srcColorTex || !srcVelTex || !srcDepthTex || !dstColorTex || !dstVelTex || !dstDepthTex) {
      return undefined;
    }

    if (!this.waterSystem.hasVisibleWaterGeometry()) {
      this.colorTextureNode.value = srcColorTex;
      this.velocityTextureNode.value = srcVelTex;
      this.depthTextureNode.value = srcDepthTex;
      return undefined;
    }

    const fullSize = renderer.getDrawingBufferSize(_drawSize);
    const width = Math.max(1, fullSize.width);
    const height = Math.max(1, fullSize.height);
    if (this.renderTarget.width !== width || this.renderTarget.height !== height) {
      this.renderTarget.setSize(width, height);
      if (dstDepthTex.image) {
        const mutableDepthImage = dstDepthTex.image as { width: number; height: number };
        mutableDepthImage.width = width;
        mutableDepthImage.height = height;
      }
      dstDepthTex.needsUpdate = true;
      this.renderTargetInitialized = false;
    }
    this.colorTextureNode.value = dstColorTex;
    this.velocityTextureNode.value = dstVelTex;
    this.depthTextureNode.value = dstDepthTex;

    _waterRendererState = RendererUtils.resetRendererState(renderer, _waterRendererState);
    if (!this.renderTargetInitialized) {
      renderer.initRenderTarget(this.renderTarget);
      renderer.setRenderTarget(this.renderTarget);
      renderer.clearDepth();
      renderer.setRenderTarget(null);
      this.renderTargetInitialized = true;
    }
    renderer.copyTextureToTexture(srcColorTex, dstColorTex);
    renderer.copyTextureToTexture(srcVelTex, dstVelTex);
    renderer.copyTextureToTexture(srcDepthTex, dstDepthTex);

    this.waterSystem.syncCameraMatricesForPass(this.camera);
    renderer.setRenderTarget(this.renderTarget);
    renderer.autoClear = false;
    renderer.render(this.waterSystem.waterScene, this.camera);
    renderer.setRenderTarget(null);

    RendererUtils.restoreRendererState(renderer, _waterRendererState);
    return undefined;
  }

  override dispose(): void {
    super.dispose();
    this.preWaterColorNode.dispose();
    this.renderTarget.dispose();
  }
}

export class WaterSystem {
  readonly waterScene = new Scene();
  readonly spectrumCompute: WaterSpectrumCompute;
  readonly rippleCompute: WaterRippleCompute;
  readonly materialHandle: WaterMaterialHandle;

  private readonly patchGeometries: readonly BufferGeometry[];
  private readonly instancedGeo: InstancedBufferGeometry;
  private rectAttr: InstancedBufferAttribute;
  private paramsAttr: InstancedBufferAttribute;
  private readonly cdlodWaterMesh: Mesh;
  private horizonSkirtGeo: BufferGeometry;
  private readonly horizonSkirtMesh: Mesh;

  private terrainSystem: TerrainSystem | null = null;
  private cloudSystem: CloudSystem | null = null;
  private atmosphereSystem: AtmosphereSystem | null = null;

  private domainOrigin: [number, number] = [CDLOD_DOMAIN_ORIGIN_XZ[0], CDLOD_DOMAIN_ORIGIN_XZ[1]];
  private domainExtent: [number, number] = [CDLOD_DOMAIN_EXTENT_XZ[0], CDLOD_DOMAIN_EXTENT_XZ[1]];
  private samplesPerAxis = CDLOD_SAMPLES_PER_AXIS;
  private heights513: Float32Array;
  private waterField513: Float32Array | null = null;
  private heightTexture: DataTexture | null = null;
  private waterFieldTexture: DataTexture | null = null;
  private waterPresetTexture: DataTexture | null = null;

  private oceanConfig: OceanConfig = { ...DEFAULT_OCEAN_CONFIG };
  private waterBodyCount = 0;
  private hierarchy: WaterCdlodHierarchy;
  private lastSelection: WaterCdlodSelectionResult | null = null;
  private lastUploadedPatchCount = -1;
  private activeCompositePass: WaterCompositePassNode | null = null;
  private hasPrevViewProj = false;
  private readonly prevUnjitteredViewProj = new Matrix4();
  private readonly currUnjitteredViewProj = new Matrix4();
  private enabledInQuality = true;
  private disposed = false;

  constructor(options: WaterSystemOptions = {}) {
    this.waterScene.name = 'PhysicalWaterScene';
    this.terrainSystem = options.terrainSystem ?? null;
    this.cloudSystem = options.cloudSystem ?? null;
    this.atmosphereSystem = options.atmosphereSystem ?? null;

    this.spectrumCompute = new WaterSpectrumCompute(options.initialSpectrumResolution ?? 128);
    this.heights513 = new Float32Array(this.samplesPerAxis * this.samplesPerAxis);

    const placeholderHeight = new DataTexture(new Float32Array([0]), 1, 1, RedFormat, FloatType);
    placeholderHeight.minFilter = NearestFilter;
    placeholderHeight.magFilter = NearestFilter;
    placeholderHeight.needsUpdate = true;

    const placeholderField = new DataTexture(
      new Float32Array([0, 0, -1000, 1000]),
      1,
      1,
      RGBAFormat,
      FloatType,
    );
    placeholderField.minFilter = NearestFilter;
    placeholderField.magFilter = NearestFilter;
    placeholderField.needsUpdate = true;

    this.heightTexture = placeholderHeight;
    this.waterFieldTexture = placeholderField;
    const sharedHeightTexNode = texture<'vec4'>(placeholderHeight);
    const sharedWaterFieldTexNode = texture<'vec4'>(placeholderField);
    this.rippleCompute = new WaterRippleCompute(sharedHeightTexNode, sharedWaterFieldTexNode);

    const initialCloud = this.cloudSystem;
    const initialTerrain = this.terrainSystem;
    const initialAtmosphere = this.atmosphereSystem;
    this.materialHandle = createWaterMaterial({
      cascades: this.spectrumCompute.getCascades(),
      rippleCompute: this.rippleCompute,
      heightTexNode: sharedHeightTexNode,
      waterFieldTexNode: sharedWaterFieldTexNode,
      cloudShadowFn: initialCloud ? (worldPos) => initialCloud.sampleCloudShadow(worldPos) : null,
      farShadowFn: initialTerrain ? (worldPos) => initialTerrain.sampleFarShadow(worldPos) : null,
      nightSkyReflectionFn: initialAtmosphere
        ? (reflDir, moonDir) => initialAtmosphere.createMilkyWayReflectionNode(reflDir, moonDir)
        : null,
    });

    this.patchGeometries = buildAllStitchedPatchGeometries();
    const baseGeo = this.patchGeometries[0];
    if (!baseGeo) {
      throw new Error('Stitched CDLOD patch geometry table is empty.');
    }
    const positionAttr = baseGeo.getAttribute('position');
    const uvAttr = baseGeo.getAttribute('uv');
    if (!positionAttr || !uvAttr) {
      throw new Error('Base CDLOD patch geometry is missing position or uv attributes.');
    }

    const poolSize = Math.max(32, options.poolSize ?? MAX_WATER_PATCH_POOL);
    this.instancedGeo = new InstancedBufferGeometry();
    this.instancedGeo.setAttribute('position', positionAttr);
    this.instancedGeo.setAttribute('uv', uvAttr);
    this.instancedGeo.setIndex(baseGeo.getIndex());
    this.rectAttr = new InstancedBufferAttribute(new Float32Array(poolSize * 4), 4);
    this.paramsAttr = new InstancedBufferAttribute(new Float32Array(poolSize * 4), 4);
    this.instancedGeo.setAttribute('aCdlodRect', this.rectAttr);
    this.instancedGeo.setAttribute('aCdlodParams', this.paramsAttr);
    this.instancedGeo.instanceCount = 0;
    this.instancedGeo.boundingSphere = new Sphere(new Vector3(0, 0, 0), 25_000);

    this.cdlodWaterMesh = new Mesh(this.instancedGeo, this.materialHandle.material);
    this.cdlodWaterMesh.name = 'cdlod_water_surface';
    this.cdlodWaterMesh.visible = false;
    this.cdlodWaterMesh.frustumCulled = false;
    this.cdlodWaterMesh.matrixAutoUpdate = false;
    this.waterScene.add(this.cdlodWaterMesh);
    tagRenderStageResource(this.waterScene, RENDER_STAGES.waterComposite);

    this.horizonSkirtGeo = buildHorizonOceanSkirtGeometry({
      domainOriginXZ: this.domainOrigin,
      domainExtentXZ: this.domainExtent,
    });
    this.horizonSkirtMesh = new Mesh(this.horizonSkirtGeo, this.materialHandle.material);
    this.horizonSkirtMesh.name = 'horizon_ocean_skirt';
    this.horizonSkirtMesh.visible = this.oceanConfig.enabled;
    this.horizonSkirtMesh.frustumCulled = false;
    this.horizonSkirtMesh.matrixAutoUpdate = false;
    this.waterScene.add(this.horizonSkirtMesh);

    const initialQuads = Math.max(1, this.samplesPerAxis - 1);
    this.materialHandle.uniforms.domain.set(
      this.domainOrigin[0],
      this.domainOrigin[1],
      this.domainExtent[0],
      this.domainExtent[1],
    );
    this.materialHandle.uniforms.heightGrid.set(
      this.samplesPerAxis,
      this.samplesPerAxis,
      initialQuads,
      this.domainExtent[0] / initialQuads,
    );

    this.hierarchy = buildWaterCdlodHierarchy({
      heights513: this.heights513,
      waterField513: null,
      originXZ: this.domainOrigin,
      extentXZ: this.domainExtent,
      samplesPerAxis: this.samplesPerAxis,
      oceanEnabled: this.oceanConfig.enabled,
      seaLevelM: this.oceanConfig.seaLevelM,
    });
  }

  setShadowProviders(cloudSystem: CloudSystem | null, terrainSystem: TerrainSystem | null): void {
    this.cloudSystem = cloudSystem;
    this.terrainSystem = terrainSystem;
    this.materialHandle.setShadowSamplers(
      cloudSystem ? (worldPos) => cloudSystem.sampleCloudShadow(worldPos) : null,
      terrainSystem ? (worldPos) => terrainSystem.sampleFarShadow(worldPos) : null,
    );
  }

  applyWorkerResponse(response: WaterTerrainWorkerInput): void {
    if (this.disposed) return;
    const samples =
      response.domain?.samplesX ??
      response.resolution?.[0] ??
      Math.round(Math.sqrt(response.heights513.length));
    this.samplesPerAxis = samples;
    const prevOriginX = this.domainOrigin[0];
    const prevOriginZ = this.domainOrigin[1];
    const prevExtentX = this.domainExtent[0];
    const prevExtentZ = this.domainExtent[1];

    if (response.domain) {
      this.domainOrigin = [response.domain.originX, response.domain.originZ];
      this.domainExtent = [response.domain.extentX, response.domain.extentZ];
    } else {
      if (response.originXzM) {
        this.domainOrigin = [response.originXzM[0], response.originXzM[1]];
      }
      if (response.extentM) {
        this.domainExtent = [response.extentM[0], response.extentM[1]];
      }
    }

    this.heights513 = new Float32Array(response.heights513);
    this.waterField513 = response.waterField513 ? new Float32Array(response.waterField513) : null;

    const quads = Math.max(1, samples - 1);
    const worldStep = this.domainExtent[0] / quads;
    this.materialHandle.uniforms.domain.set(
      this.domainOrigin[0],
      this.domainOrigin[1],
      this.domainExtent[0],
      this.domainExtent[1],
    );
    this.materialHandle.uniforms.heightGrid.set(samples, samples, quads, worldStep);
    this.rippleCompute.setDomainParams(
      this.domainOrigin[0],
      this.domainOrigin[1],
      this.domainExtent[0],
      this.domainExtent[1],
      samples,
    );

    this.uploadHeightTexture(this.heights513, samples);
    const fieldBuffer = this.waterField513 ?? this.createDryWaterFieldBuffer(samples * samples);
    this.uploadWaterFieldTexture(fieldBuffer, samples);

    const presetBuffer =
      response.waterPreset513 && response.waterPreset513.length >= samples * samples * 4
        ? new Uint8Array(response.waterPreset513)
        : this.createDefaultPresetBuffer(samples * samples);
    this.uploadWaterPresetTexture(presetBuffer, samples);

    if (
      prevOriginX !== this.domainOrigin[0] ||
      prevOriginZ !== this.domainOrigin[1] ||
      prevExtentX !== this.domainExtent[0] ||
      prevExtentZ !== this.domainExtent[1]
    ) {
      const nextSkirt = buildHorizonOceanSkirtGeometry({
        domainOriginXZ: this.domainOrigin,
        domainExtentXZ: this.domainExtent,
      });
      this.horizonSkirtMesh.geometry = nextSkirt;
      this.horizonSkirtGeo.dispose();
      this.horizonSkirtGeo = nextSkirt;
    }

    this.rebuildWaterHierarchy();
  }

  applyRecipe(recipe: Pick<TerrainRecipe, 'ocean' | 'waterBodies'>): void {
    if (this.disposed) return;
    this.oceanConfig = { ...recipe.ocean };
    this.waterBodyCount = recipe.waterBodies.filter((body) => body.enabled).length;
    this.horizonSkirtMesh.visible = this.enabledInQuality && this.oceanConfig.enabled;
    this.materialHandle.applyRecipe(recipe);
    this.rippleCompute.setOceanState(this.oceanConfig.enabled, this.oceanConfig.seaLevelM);
    this.rebuildWaterHierarchy();
  }

  applyWind(wind: VegetationProfile['wind']): void {
    if (this.disposed) return;
    this.spectrumCompute.applyWind(wind);
    this.materialHandle.applyWind(this.spectrumCompute.getWindState());
  }

  pushRippleImpulses(impulses: readonly WaterRippleImpulse[]): void {
    if (this.disposed) return;
    this.rippleCompute.pushImpulses(impulses);
  }

  setWadingHeatmapEnabled(enabled: boolean): void {
    this.materialHandle.setWadingHeatmapEnabled(enabled);
  }

  isWadingHeatmapEnabled(): boolean {
    return this.materialHandle.isWadingHeatmapEnabled();
  }

  hasVisibleWaterGeometry(): boolean {
    return this.enabledInQuality && (this.cdlodWaterMesh.visible || this.horizonSkirtMesh.visible);
  }

  bindCompositeInputs(
    preWaterColorTex: TextureNode,
    opaqueDepthTex: TextureNode,
    hasAtmosphere: boolean,
    sharedCtx: Record<string, unknown>,
  ): void {
    this.materialHandle.bindPreWaterInputs(preWaterColorTex, opaqueDepthTex, hasAtmosphere);
    this.materialHandle.material.contextNode = context(sharedCtx);
  }

  syncCameraMatricesForPass(camera: Camera): void {
    camera.updateMatrixWorld();
    const u = this.materialHandle.uniforms;
    u.cameraPos.copy(camera.position);
    u.worldFromView.copy(camera.matrixWorld);
    u.viewFromWorld.copy(camera.matrixWorldInverse);
    u.clipFromView.copy(camera.projectionMatrix);
    u.viewFromClip.copy(camera.projectionMatrixInverse);
    computeUnjitteredProjectionMatrix(camera, _tempProj);
    this.currUnjitteredViewProj.multiplyMatrices(_tempProj, camera.matrixWorldInverse);
    if (!this.hasPrevViewProj) {
      this.prevUnjitteredViewProj.copy(this.currUnjitteredViewProj);
      this.hasPrevViewProj = true;
    }
    u.currUnjitteredViewProj.copy(this.currUnjitteredViewProj);
    u.prevUnjitteredViewProj.copy(this.prevUnjitteredViewProj);
    this.prevUnjitteredViewProj.copy(this.currUnjitteredViewProj);
  }

  update(
    renderer: Pick<WebGPURenderer, 'compute'>,
    camera: Camera,
    atmosphere: AtmosphereSystem | null,
    qualityPolicy: ResolvedQualityPolicy,
    dt: number,
    elapsed: number,
    playerPosition?: readonly [number, number, number] | Vector3 | null,
  ): void {
    if (this.disposed) return;
    this.atmosphereSystem = atmosphere ?? this.atmosphereSystem;
    this.enabledInQuality = qualityPolicy.water.enabled;
    this.materialHandle.applyQualityPolicy(qualityPolicy);
    this.materialHandle.uniforms.timeAndWind.x = elapsed;

    const u = this.materialHandle.uniforms;
    const activeAtmosphere = atmosphere ?? this.atmosphereSystem;
    if (activeAtmosphere) {
      const celestial = activeAtmosphere.getCelestialState();
      const { sunRgb, moonRgb } = activeAtmosphere.getCelestialLightRadiance();
      const derivedOptics = deriveWaterCelestialOptics({
        sunDirection: celestial.sunDirection,
        sunElevationDeg: celestial.sunElevationDeg,
        sunColorRgb: sunRgb,
        moonDirection: celestial.moonDirection,
        moonElevationDeg: celestial.moonElevationDeg,
        moonColorRgb: moonRgb,
        iblIntensity: celestial.iblIntensity,
        cloudFillMultiplier: celestial.cloudFillMultiplier,
      });
      u.sunDir.copy(celestial.sunDirection);
      u.sunColor.set(
        derivedOptics.sunColor[0],
        derivedOptics.sunColor[1],
        derivedOptics.sunColor[2],
      );
      u.moonDir.copy(celestial.moonDirection);
      u.moonColor.set(
        derivedOptics.moonColor[0],
        derivedOptics.moonColor[1],
        derivedOptics.moonColor[2],
      );
      u.skyHorizonColor.set(
        derivedOptics.skyHorizonColor[0],
        derivedOptics.skyHorizonColor[1],
        derivedOptics.skyHorizonColor[2],
      );
      u.skyZenithColor.set(
        derivedOptics.skyZenithColor[0],
        derivedOptics.skyZenithColor[1],
        derivedOptics.skyZenithColor[2],
      );
      u.worldToEcef.copy(activeAtmosphere.atmosphereContext.matrixWorldToECEF.value as Matrix4);
      u.sunDirEcef.copy(activeAtmosphere.atmosphereContext.sunDirectionECEF.value as Vector3);
      u.moonDirEcef.copy(activeAtmosphere.atmosphereContext.moonDirectionECEF.value as Vector3);
      const skyHalo = activeAtmosphere.getSkyReflectionHaloState();
      u.atmosphereMeta.set(
        activeAtmosphere.parameters.worldToUnit,
        1.0,
        skyHalo.blueSkyStrength,
        1.0,
      );
      u.solarHaloTintStrength.copy(skyHalo.solarHaloTintStrength);
      u.lunarHaloTintStrength.copy(skyHalo.lunarHaloTintStrength);
    } else {
      u.atmosphereMeta.y = 0.0;
      u.solarHaloTintStrength.w = 0.0;
      u.lunarHaloTintStrength.w = 0.0;
    }

    if (!this.enabledInQuality) {
      this.cdlodWaterMesh.visible = false;
      this.horizonSkirtMesh.visible = false;
      this.instancedGeo.instanceCount = 0;
      return;
    }

    const maxDepth =
      qualityPolicy.tier === 'low' ? WATER_CDLOD_NEAR_MAX_DEPTH - 1 : WATER_CDLOD_NEAR_MAX_DEPTH;
    const selection = selectWaterCdlodPatches(this.hierarchy, camera, {
      viewportHeightPx: typeof window !== 'undefined' ? window.innerHeight : 1080,
      maxDepth,
      nearDetailScale: qualityPolicy.tier === 'low' ? 0.8 : 1.0,
    });
    this.lastSelection = selection;

    this.ensurePatchPoolCapacity(selection.patches.length);
    const count = selection.patches.length;
    const rects = this.rectAttr.array as Float32Array;
    const params = this.paramsAttr.array as Float32Array;
    let rectDirty = count !== this.lastUploadedPatchCount;
    let paramsDirty = rectDirty;
    for (let i = 0; i < count; i++) {
      const patch = selection.patches[i];
      if (!patch) break;
      const o = i * 4;
      const r0 = patch.originXZ[0];
      const r1 = patch.originXZ[1];
      const r2 = patch.sizeM;
      if (rects[o] !== r0 || rects[o + 1] !== r1 || rects[o + 2] !== r2 || rects[o + 3] !== 0) {
        rects[o] = r0;
        rects[o + 1] = r1;
        rects[o + 2] = r2;
        rects[o + 3] = 0;
        rectDirty = true;
      }
      const p0 = patch.morphStart;
      const p1 = patch.morphEnd;
      const p2 = patch.lodLevel;
      const p3 = patch.edgeMask;
      if (
        params[o] !== p0 ||
        params[o + 1] !== p1 ||
        params[o + 2] !== p2 ||
        params[o + 3] !== p3
      ) {
        params[o] = p0;
        params[o + 1] = p1;
        params[o + 2] = p2;
        params[o + 3] = p3;
        paramsDirty = true;
      }
    }
    this.lastUploadedPatchCount = count;
    this.instancedGeo.instanceCount = count;
    this.cdlodWaterMesh.visible = count > 0;
    if (count > 0 && rectDirty) {
      this.rectAttr.clearUpdateRanges();
      this.rectAttr.addUpdateRange(0, count * 4);
      this.rectAttr.needsUpdate = true;
    }
    if (count > 0 && paramsDirty) {
      this.paramsAttr.clearUpdateRanges();
      this.paramsAttr.addUpdateRange(0, count * 4);
      this.paramsAttr.needsUpdate = true;
    }
    this.horizonSkirtMesh.visible =
      this.oceanConfig.enabled &&
      isHorizonOceanSkirtInFrustum(
        camera,
        this.domainOrigin,
        this.domainExtent,
        this.oceanConfig.seaLevelM,
      );

    if (this.hasVisibleWaterGeometry()) {
      this.spectrumCompute.update(renderer, qualityPolicy, elapsed);

      const focusX =
        playerPosition instanceof Vector3
          ? playerPosition.x
          : Array.isArray(playerPosition)
            ? playerPosition[0]
            : camera.position.x;
      const focusZ =
        playerPosition instanceof Vector3
          ? playerPosition.z
          : Array.isArray(playerPosition)
            ? playerPosition[2]
            : camera.position.z;
      this.rippleCompute.update(renderer, qualityPolicy, dt, focusX, focusZ);
    }
  }

  private ensurePatchPoolCapacity(requiredPatchCount: number): void {
    if (requiredPatchCount <= this.rectAttr.count) return;
    let nextCapacity = Math.max(32, this.rectAttr.count);
    while (nextCapacity < requiredPatchCount) {
      nextCapacity *= 2;
    }
    this.rectAttr.dispatchEvent({ type: 'dispose' });
    this.paramsAttr.dispatchEvent({ type: 'dispose' });
    this.rectAttr = new InstancedBufferAttribute(new Float32Array(nextCapacity * 4), 4);
    this.paramsAttr = new InstancedBufferAttribute(new Float32Array(nextCapacity * 4), 4);
    this.instancedGeo.setAttribute('aCdlodRect', this.rectAttr);
    this.instancedGeo.setAttribute('aCdlodParams', this.paramsAttr);
    this.lastUploadedPatchCount = -1;
  }

  createCompositeHook(): WaterCompositeHook {
    return (colorNode, ctx: PipelineAttachmentContext): WaterCompositeResult => {
      this.activeCompositePass?.dispose();
      const passNode = new WaterCompositePassNode(
        this,
        ctx.mrt.scenePass,
        colorNode,
        ctx.mrt.depthNode,
        ctx.mrt.velocityNode,
        ctx.camera,
        ctx.atmosphere !== null,
      );
      this.activeCompositePass = passNode;
      return {
        colorNode: passNode.getColorTextureNode(),
        depthNode: passNode.getDepthTextureNode(),
        velocityNode: passNode.getVelocityTextureNode(),
      };
    };
  }

  getDiagnostics(): WaterSystemDiagnostics {
    return {
      oceanEnabled: this.oceanConfig.enabled,
      seaLevelM: this.oceanConfig.seaLevelM,
      waterBodyCount: this.waterBodyCount,
      activeWaterPatches: this.lastSelection?.patches.length ?? 0,
      activeRippleImpulses: this.rippleCompute.getActiveImpulseCount(),
    };
  }

  getLastSelection(): WaterCdlodSelectionResult | null {
    return this.lastSelection;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeCompositePass?.dispose();
    this.activeCompositePass = null;
    this.instancedGeo.dispose();
    for (const geo of this.patchGeometries) geo.dispose();
    this.horizonSkirtGeo.dispose();
    this.spectrumCompute.dispose();
    this.rippleCompute.dispose();
    this.heightTexture?.dispose();
    this.waterFieldTexture?.dispose();
    this.waterPresetTexture?.dispose();
    this.materialHandle.dispose();
  }

  private rebuildWaterHierarchy(): void {
    const initialQuads = Math.max(1, this.samplesPerAxis - 1);
    this.materialHandle.uniforms.domain.set(
      this.domainOrigin[0],
      this.domainOrigin[1],
      this.domainExtent[0],
      this.domainExtent[1],
    );
    this.materialHandle.uniforms.heightGrid.set(
      this.samplesPerAxis,
      this.samplesPerAxis,
      initialQuads,
      this.domainExtent[0] / initialQuads,
    );

    this.hierarchy = buildWaterCdlodHierarchy({
      heights513: this.heights513,
      waterField513: this.waterField513,
      originXZ: this.domainOrigin,
      extentXZ: this.domainExtent,
      samplesPerAxis: this.samplesPerAxis,
      oceanEnabled: this.oceanConfig.enabled,
      seaLevelM: this.oceanConfig.seaLevelM,
    });
  }

  private createDryWaterFieldBuffer(sampleCount: number): Float32Array {
    const buffer = new Float32Array(sampleCount * 4);
    for (let i = 0; i < sampleCount; i++) {
      const o = i * 4;
      buffer[o + 2] = -1000;
      buffer[o + 3] = 1000;
    }
    return buffer;
  }

  private createDefaultPresetBuffer(sampleCount: number): Uint8Array {
    const buffer = new Uint8Array(sampleCount * 4);
    for (let i = 0; i < sampleCount; i++) {
      buffer[i * 4 + 3] = 255;
    }
    return buffer;
  }

  private uploadHeightTexture(data: Float32Array, size: number): void {
    if (
      this.heightTexture &&
      this.heightTexture.image.width === size &&
      this.heightTexture.image.height === size
    ) {
      this.heightTexture.image.data = data;
      this.heightTexture.needsUpdate = true;
      return;
    }
    this.heightTexture?.dispose();
    const tex = new DataTexture(data, size, size, RedFormat, FloatType);
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.minFilter = NearestFilter;
    tex.magFilter = NearestFilter;
    tex.generateMipmaps = false;
    tex.flipY = false;
    tex.needsUpdate = true;
    this.heightTexture = tex;
    this.materialHandle.setHeightTexture(tex);
  }

  private uploadWaterFieldTexture(data: Float32Array, size: number): void {
    if (
      this.waterFieldTexture &&
      this.waterFieldTexture.image.width === size &&
      this.waterFieldTexture.image.height === size
    ) {
      this.waterFieldTexture.image.data = data;
      this.waterFieldTexture.needsUpdate = true;
      return;
    }
    this.waterFieldTexture?.dispose();
    const tex = new DataTexture(data, size, size, RGBAFormat, FloatType);
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.minFilter = NearestFilter;
    tex.magFilter = NearestFilter;
    tex.generateMipmaps = false;
    tex.flipY = false;
    tex.needsUpdate = true;
    this.waterFieldTexture = tex;
    this.materialHandle.setWaterFieldTexture(tex);
  }

  private uploadWaterPresetTexture(data: Uint8Array, size: number): void {
    if (
      this.waterPresetTexture &&
      this.waterPresetTexture.image.width === size &&
      this.waterPresetTexture.image.height === size
    ) {
      this.waterPresetTexture.image.data = data;
      this.waterPresetTexture.needsUpdate = true;
      return;
    }
    this.waterPresetTexture?.dispose();
    const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.colorSpace = NoColorSpace;
    tex.generateMipmaps = false;
    tex.flipY = false;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    this.waterPresetTexture = tex;
    this.materialHandle.setWaterPresetTexture(tex);
  }
}

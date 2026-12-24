import {
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  Mesh,
  NearestFilter,
  NoColorSpace,
  RedFormat,
  RGBAFormat,
  Sphere,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3 as ThreeVector3,
  Vector4,
  type BufferGeometry,
  type Camera,
  type CompressedTexture,
  type Node,
  type Vector3,
  type WebGPURenderer,
} from 'three/webgpu';
import { DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX } from '../../core/ktx2-progressive-stream';
import type { AssetRegistry } from '../../core/asset-registry';
import { DEFAULT_TERRAIN_MATERIAL_CATALOG } from '@free-world/shared';
import type { TerrainMaterial as TerrainMaterialConfig } from '@free-world/shared';
import type { ResolvedQualityPolicy } from '../quality';
import type { CdlodShadowCasterBounds } from './cdlod-shadow-casters';
import {
  buildAllStitchedPatchGeometries,
  buildCdlodHierarchy,
  CDLOD_DOMAIN_EXTENT_XZ,
  CDLOD_DOMAIN_ORIGIN_XZ,
  CDLOD_SAMPLES_PER_AXIS,
  CdlodQuadtreeSelector,
  type CdlodSelectionDiagnostics,
  type CdlodSelectionResult,
} from './cdlod-quadtree';
import {
  createTerrainMaterial,
  type CloudShadowNodeInput,
  type TerrainMaterialHandle,
} from './terrain-material';
import {
  TerrainHorizonShadowCompute,
  synthesizeMacroRgba8,
  toRgba8FromBuffer,
} from './terrain-horizon-compute';

export const MAX_TERRAIN_PATCH_POOL = 1024;
export const SEDIMENT_PREVIEW_MAX_DIMENSION_PX = 256;

export type TerrainTextureAssetSource = Pick<
  AssetRegistry,
  'loadProgressiveKtx2' | 'releaseTexture'
>;

export interface TerrainWorkerResponseLike {
  heights513: Float32Array;
  normals513?: Float32Array | Uint8Array | undefined;
  semantic513?: Float32Array | Uint8Array | undefined;
  macro513?: Float32Array | Uint8Array | undefined;
  vegMacro513?: Float32Array | Uint8Array | undefined;
  waterField513?: Float32Array | undefined;
  waterPreset513?: Uint8Array | undefined;
  sediment513?: Uint8Array | undefined;
  heightMips?: Float32Array[] | undefined;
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

function readBufferSample(buffer: ArrayLike<number>, index: number): number {
  const sample = buffer[index];
  if (sample === undefined) {
    throw new Error(`Terrain buffer sample index ${index} is out of bounds.`);
  }
  return sample;
}

export class TerrainSystem {
  readonly group: Group;
  readonly geometries: readonly BufferGeometry[];
  readonly materialHandle: TerrainMaterialHandle;

  private readonly selector: CdlodQuadtreeSelector;
  private readonly horizonCompute: TerrainHorizonShadowCompute;
  private readonly instancedGeo: InstancedBufferGeometry;
  private rectAttr: InstancedBufferAttribute;
  private paramsAttr: InstancedBufferAttribute;
  private readonly instancedMesh: Mesh;
  private readonly firstPatchParams = new Vector4(104, 160, 0, 0);
  private readonly firstPatchRect = new Vector4(0, 0, 25, 0);
  private materialConfig: TerrainMaterialConfig;
  private domainOrigin: [number, number] = [CDLOD_DOMAIN_ORIGIN_XZ[0], CDLOD_DOMAIN_ORIGIN_XZ[1]];
  private domainExtent: [number, number] = [CDLOD_DOMAIN_EXTENT_XZ[0], CDLOD_DOMAIN_EXTENT_XZ[1]];
  private samplesPerAxis = CDLOD_SAMPLES_PER_AXIS;
  private heights513: Float32Array;
  private normals513: Float32Array | Uint8Array | null = null;
  private waterField513: Float32Array | null = null;
  private waterPreset513: Uint8Array | null = null;
  private sediment513: Uint8Array | null = null;

  private heightTexture: DataTexture | null = null;
  private normalTexture: DataTexture | null = null;
  private semanticTexture: DataTexture | null = null;
  private macroTexture: DataTexture | null = null;
  private vegMacroTexture: DataTexture | null = null;
  private waterFieldTexture: DataTexture | null = null;
  private waterPresetTexture: DataTexture | null = null;
  private sedimentTexture: DataTexture | null = null;
  private lastSelection: CdlodSelectionResult | null = null;
  private lastUploadedPatchCount = -1;
  private csmFadeEnabled = true;
  private shadowCasterBounds: CdlodShadowCasterBounds | null = null;
  private textureLoadGeneration = 0;
  private activeAlbedoArrayTexture: CompressedTexture | null = null;
  private activeNormalArrayTexture: CompressedTexture | null = null;
  private activeSedimentAlbedoArrayTexture: CompressedTexture | null = null;
  private activeSedimentNormalArrayTexture: CompressedTexture | null = null;
  private pendingRetiredTextures: Array<{
    assets: TerrainTextureAssetSource;
    texture: CompressedTexture;
  }> = [];
  private streamUpgradeAbort: AbortController | null = null;
  private backgroundUpgradePromise: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(options?: {
    materialConfig?: TerrainMaterialConfig | undefined;
    poolSize?: number | undefined;
  }) {
    this.materialConfig =
      options?.materialConfig ?? DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default;
    this.group = new Group();
    this.group.name = 'TerrainSystem';
    this.group.matrixAutoUpdate = false;

    this.geometries = buildAllStitchedPatchGeometries();
    this.materialHandle = createTerrainMaterial(this.materialConfig);
    this.horizonCompute = new TerrainHorizonShadowCompute(this.materialHandle.heightTexNode);
    this.materialHandle.setHorizonShadowTexture(this.horizonCompute.storageTexture);
    this.heights513 = new Float32Array(this.samplesPerAxis * this.samplesPerAxis);
    this.selector = new CdlodQuadtreeSelector(
      buildCdlodHierarchy(
        this.heights513,
        this.domainOrigin,
        this.domainExtent,
        this.samplesPerAxis,
      ),
    );

    const poolSize = Math.max(16, options?.poolSize ?? MAX_TERRAIN_PATCH_POOL);
    const baseGeo = this.geometries[0];
    if (!baseGeo) {
      throw new Error('Stitched CDLOD patch geometry table is empty.');
    }
    const positionAttr = baseGeo.getAttribute('position');
    const uvAttr = baseGeo.getAttribute('uv');
    if (!positionAttr || !uvAttr) {
      throw new Error('Base CDLOD patch geometry is missing position or uv attributes.');
    }
    this.instancedGeo = new InstancedBufferGeometry();
    this.instancedGeo.setAttribute('position', positionAttr);
    this.instancedGeo.setAttribute('uv', uvAttr);
    this.instancedGeo.setIndex(baseGeo.getIndex());
    this.rectAttr = new InstancedBufferAttribute(new Float32Array(poolSize * 4), 4);
    this.paramsAttr = new InstancedBufferAttribute(new Float32Array(poolSize * 4), 4);
    this.instancedGeo.setAttribute('aCdlodRect', this.rectAttr);
    this.instancedGeo.setAttribute('aCdlodParams', this.paramsAttr);
    this.instancedGeo.instanceCount = 0;
    this.instancedGeo.boundingSphere = new Sphere(
      new ThreeVector3(
        this.domainOrigin[0] + this.domainExtent[0] * 0.5,
        80,
        this.domainOrigin[1] + this.domainExtent[1] * 0.5,
      ),
      Math.hypot(this.domainExtent[0], this.domainExtent[1]),
    );

    this.instancedMesh = new Mesh(this.instancedGeo, this.materialHandle.material);
    this.instancedMesh.name = 'cdlod_instanced_terrain';
    this.instancedMesh.visible = false;
    this.instancedMesh.castShadow = true;
    this.instancedMesh.receiveShadow = true;
    this.instancedMesh.frustumCulled = false;
    this.instancedMesh.matrixAutoUpdate = false;
    this.instancedMesh.userData['cdlodParams'] = this.firstPatchParams;
    this.instancedMesh.userData['cdlodRect'] = this.firstPatchRect;
    this.group.add(this.instancedMesh);
  }

  async loadTextures(
    assets: TerrainTextureAssetSource,
    materialConfig: TerrainMaterialConfig = this.materialConfig,
  ): Promise<void> {
    if (this.disposed) return;
    this.streamUpgradeAbort?.abort();
    const upgradeAbort = new AbortController();
    this.streamUpgradeAbort = upgradeAbort;
    const generation = ++this.textureLoadGeneration;

    const albedoPath = `/assets/${materialConfig.textures.albedoArrayPath}`;
    const normalPath = `/assets/${materialConfig.textures.normalRoughnessArrayPath}`;
    const sedimentAlbedoPath = `/assets/${materialConfig.textures.sedimentAlbedoArrayPath}`;
    const sedimentNormalPath = `/assets/${materialConfig.textures.sedimentNormalRoughnessArrayPath}`;

    const albedoStream = assets.loadProgressiveKtx2(albedoPath, {
      colorSpace: SRGBColorSpace,
      previewMaxDimensionPx: DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX,
      signal: upgradeAbort.signal,
    });
    const normalStream = assets.loadProgressiveKtx2(normalPath, {
      colorSpace: NoColorSpace,
      previewMaxDimensionPx: DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX,
      signal: upgradeAbort.signal,
    });
    const sedimentAlbedoStream = assets.loadProgressiveKtx2(sedimentAlbedoPath, {
      colorSpace: SRGBColorSpace,
      previewMaxDimensionPx: SEDIMENT_PREVIEW_MAX_DIMENSION_PX,
      signal: upgradeAbort.signal,
    });
    const sedimentNormalStream = assets.loadProgressiveKtx2(sedimentNormalPath, {
      colorSpace: NoColorSpace,
      previewMaxDimensionPx: SEDIMENT_PREVIEW_MAX_DIMENSION_PX,
      signal: upgradeAbort.signal,
    });

    const [initialAlbedo, initialNormal, initialSedimentAlbedo, initialSedimentNormal] =
      await Promise.all([
        albedoStream.initialTexturePromise,
        normalStream.initialTexturePromise,
        sedimentAlbedoStream.initialTexturePromise,
        sedimentNormalStream.initialTexturePromise,
      ]);

    if (this.disposed || generation !== this.textureLoadGeneration) {
      assets.releaseTexture(initialAlbedo);
      assets.releaseTexture(initialNormal);
      assets.releaseTexture(initialSedimentAlbedo);
      assets.releaseTexture(initialSedimentNormal);
      return;
    }

    this.swapArrayTextures(assets, initialAlbedo, initialNormal);
    this.swapSedimentArrayTextures(assets, initialSedimentAlbedo, initialSedimentNormal);

    this.backgroundUpgradePromise = Promise.all([
      albedoStream.highResolutionUpgradePromise,
      normalStream.highResolutionUpgradePromise,
      sedimentAlbedoStream.highResolutionUpgradePromise,
      sedimentNormalStream.highResolutionUpgradePromise,
    ])
      .then(([upgradedAlbedo, upgradedNormal, upgradedSedimentAlbedo, upgradedSedimentNormal]) => {
        if (
          !upgradedAlbedo &&
          !upgradedNormal &&
          !upgradedSedimentAlbedo &&
          !upgradedSedimentNormal
        ) {
          return;
        }
        if (
          this.disposed ||
          upgradeAbort.signal.aborted ||
          generation !== this.textureLoadGeneration
        ) {
          if (upgradedAlbedo) assets.releaseTexture(upgradedAlbedo);
          if (upgradedNormal) assets.releaseTexture(upgradedNormal);
          if (upgradedSedimentAlbedo) assets.releaseTexture(upgradedSedimentAlbedo);
          if (upgradedSedimentNormal) assets.releaseTexture(upgradedSedimentNormal);
          return;
        }
        if (upgradedAlbedo || upgradedNormal) {
          this.swapArrayTextures(
            assets,
            upgradedAlbedo ?? initialAlbedo,
            upgradedNormal ?? initialNormal,
          );
        }
        if (upgradedSedimentAlbedo || upgradedSedimentNormal) {
          this.swapSedimentArrayTextures(
            assets,
            upgradedSedimentAlbedo ?? initialSedimentAlbedo,
            upgradedSedimentNormal ?? initialSedimentNormal,
          );
        }
      })
      .catch((err) => {
        if (!this.disposed && !upgradeAbort.signal.aborted) {
          console.error('[TerrainSystem progressive KTX2 upgrade]', err);
        }
      });
  }

  waitForHighResolutionTextures(): Promise<void> {
    return this.backgroundUpgradePromise;
  }

  private swapArrayTextures(
    assets: TerrainTextureAssetSource,
    nextAlbedo: CompressedTexture,
    nextNormal: CompressedTexture,
  ): void {
    const prevAlbedo = this.activeAlbedoArrayTexture;
    const prevNormal = this.activeNormalArrayTexture;
    this.activeAlbedoArrayTexture = nextAlbedo;
    this.activeNormalArrayTexture = nextNormal;
    this.materialHandle.setArrayTextures(nextAlbedo, nextNormal);
    if (prevAlbedo && prevAlbedo !== nextAlbedo) {
      this.pendingRetiredTextures.push({ assets, texture: prevAlbedo });
    }
    if (prevNormal && prevNormal !== nextNormal) {
      this.pendingRetiredTextures.push({ assets, texture: prevNormal });
    }
  }

  private swapSedimentArrayTextures(
    assets: TerrainTextureAssetSource,
    nextAlbedo: CompressedTexture,
    nextNormal: CompressedTexture,
  ): void {
    const prevAlbedo = this.activeSedimentAlbedoArrayTexture;
    const prevNormal = this.activeSedimentNormalArrayTexture;
    this.activeSedimentAlbedoArrayTexture = nextAlbedo;
    this.activeSedimentNormalArrayTexture = nextNormal;
    this.materialHandle.setSedimentArrayTextures(nextAlbedo, nextNormal);
    if (prevAlbedo && prevAlbedo !== nextAlbedo) {
      this.pendingRetiredTextures.push({ assets, texture: prevAlbedo });
    }
    if (prevNormal && prevNormal !== nextNormal) {
      this.pendingRetiredTextures.push({ assets, texture: prevNormal });
    }
  }

  private flushRetiredTextures(): void {
    if (this.pendingRetiredTextures.length === 0) return;
    const retired = this.pendingRetiredTextures.splice(0, this.pendingRetiredTextures.length);
    for (const entry of retired) {
      if (
        entry.texture !== this.activeAlbedoArrayTexture &&
        entry.texture !== this.activeNormalArrayTexture &&
        entry.texture !== this.activeSedimentAlbedoArrayTexture &&
        entry.texture !== this.activeSedimentNormalArrayTexture
      ) {
        entry.assets.releaseTexture(entry.texture);
      }
    }
  }

  applyWorkerResponse(response: TerrainWorkerResponseLike): void {
    if (this.disposed) return;
    const samples =
      response.domain?.samplesX ??
      response.resolution?.[0] ??
      Math.round(Math.sqrt(response.heights513.length));
    this.samplesPerAxis = samples;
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
    this.normals513 = response.normals513 ?? null;

    const quads = samples - 1;
    const worldStep = this.domainExtent[0] / quads;
    this.materialHandle.uniforms.domain.set(
      this.domainOrigin[0],
      this.domainOrigin[1],
      this.domainExtent[0],
      this.domainExtent[1],
    );
    this.materialHandle.uniforms.heightGrid.set(samples, samples, quads, worldStep);
    this.instancedGeo.boundingSphere = new Sphere(
      new ThreeVector3(
        this.domainOrigin[0] + this.domainExtent[0] * 0.5,
        80,
        this.domainOrigin[1] + this.domainExtent[1] * 0.5,
      ),
      Math.hypot(this.domainExtent[0], this.domainExtent[1]),
    );

    this.uploadHeightTexture(this.heights513, samples);
    if (this.heightTexture) {
      this.horizonCompute.markTerrainUpdated(
        this.domainOrigin,
        this.domainExtent,
        samples,
        this.heightTexture,
      );
    }

    const sampleCount = samples * samples;
    const normBytes = new Uint8Array(sampleCount * 4);
    if (response.normals513 && response.normals513.length >= sampleCount * 3) {
      const normals = response.normals513;
      const isU8 = normals instanceof Uint8Array;
      for (let i = 0; i < sampleCount; i++) {
        const s = i * 3;
        const o = i * 4;
        const nx = readBufferSample(normals, s);
        const ny = readBufferSample(normals, s + 1);
        const nz = readBufferSample(normals, s + 2);
        normBytes[o] = isU8 ? nx : Math.round(Math.min(1, Math.max(0, nx * 0.5 + 0.5)) * 255);
        normBytes[o + 1] = isU8 ? ny : Math.round(Math.min(1, Math.max(0, ny * 0.5 + 0.5)) * 255);
        normBytes[o + 2] = isU8 ? nz : Math.round(Math.min(1, Math.max(0, nz * 0.5 + 0.5)) * 255);
        normBytes[o + 3] = 255;
      }
    } else {
      for (let z = 0; z < samples; z++) {
        const [zP, zC, zN] = [
          Math.max(0, z - 1) * samples,
          z * samples,
          Math.min(quads, z + 1) * samples,
        ];
        for (let x = 0; x < samples; x++) {
          const hEast = readBufferSample(this.heights513, zC + Math.min(quads, x + 1));
          const hWest = readBufferSample(this.heights513, zC + Math.max(0, x - 1));
          const hNorth = readBufferSample(this.heights513, zN + x);
          const hSouth = readBufferSample(this.heights513, zP + x);
          const dx = (hEast - hWest) / (2 * worldStep);
          const dz = (hNorth - hSouth) / (2 * worldStep);
          const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
          const o = (zC + x) * 4;
          normBytes[o] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
          normBytes[o + 1] = Math.round((inv * 0.5 + 0.5) * 255);
          normBytes[o + 2] = Math.round((-dz * inv * 0.5 + 0.5) * 255);
          normBytes[o + 3] = 255;
        }
      }
    }
    this.uploadRgbaTexture('normal', normBytes, samples);
    const semData = response.semantic513
      ? toRgba8FromBuffer(response.semantic513, sampleCount, [255, 0, 0, 0])
      : new Uint8Array(sampleCount * 4).fill(0);
    if (!response.semantic513) {
      for (let i = 0; i < semData.length; i += 4) semData[i] = 255;
    }
    this.uploadRgbaTexture('semantic', semData, samples);

    const sedimentData =
      response.sediment513 && response.sediment513.length >= sampleCount * 4
        ? new Uint8Array(response.sediment513)
        : new Uint8Array(sampleCount * 4);
    this.sediment513 = sedimentData;
    this.uploadRgbaTexture('sediment', sedimentData, samples);

    const macroData = response.macro513
      ? toRgba8FromBuffer(response.macro513, sampleCount, [46, 79, 26, 219])
      : synthesizeMacroRgba8(semData, sampleCount, this.materialConfig, sedimentData);
    this.uploadRgbaTexture('macro', macroData, samples);

    let vegData: Uint8Array;
    if (response.vegMacro513) {
      vegData = toRgba8FromBuffer(response.vegMacro513, sampleCount, [0, 0, 0, 255]);
    } else {
      vegData = new Uint8Array(sampleCount * 4);
      for (let i = 0; i < sampleCount; i++) {
        const o = i * 4;
        vegData[o + 1] = semData[o] ?? 0;
        vegData[o + 3] = 255;
      }
    }
    this.uploadRgbaTexture('vegMacro', vegData, samples);

    const waterFieldData =
      response.waterField513 && response.waterField513.length >= sampleCount * 4
        ? new Float32Array(response.waterField513)
        : (() => {
            const fallback = new Float32Array(sampleCount * 4);
            for (let i = 0; i < sampleCount; i++) {
              fallback[i * 4 + 2] = -10000;
              fallback[i * 4 + 3] = 400;
            }
            return fallback;
          })();
    this.waterField513 = waterFieldData;
    this.uploadWaterFieldTexture(waterFieldData, samples);

    const waterPresetData =
      response.waterPreset513 && response.waterPreset513.length >= sampleCount * 4
        ? new Uint8Array(response.waterPreset513)
        : (() => {
            const fallback = new Uint8Array(sampleCount * 4);
            for (let i = 0; i < sampleCount; i++) fallback[i * 4 + 3] = 255;
            return fallback;
          })();
    this.waterPreset513 = waterPresetData;
    this.uploadRgbaTexture('waterPreset', waterPresetData, samples);

    this.materialHandle.uniforms.farShadowParams.z = 1.0;

    const hierarchy = buildCdlodHierarchy(
      this.heights513,
      this.domainOrigin,
      this.domainExtent,
      samples,
    );
    this.selector.setHierarchy(hierarchy);
  }

  sampleHeightAt(x: number, z: number): number {
    const quads = this.samplesPerAxis - 1;
    const nx = Math.min(1, Math.max(0, (x - this.domainOrigin[0]) / this.domainExtent[0]));
    const nz = Math.min(1, Math.max(0, (z - this.domainOrigin[1]) / this.domainExtent[1]));
    const gx = nx * quads;
    const gz = nz * quads;
    const x0 = Math.min(quads, Math.floor(gx));
    const z0 = Math.min(quads, Math.floor(gz));
    const x1 = Math.min(quads, x0 + 1);
    const z1 = Math.min(quads, z0 + 1);
    const fx = gx - x0;
    const fz = gz - z0;
    const s = this.samplesPerAxis;
    const h00 = this.heights513[z0 * s + x0] ?? 0;
    const h10 = this.heights513[z0 * s + x1] ?? 0;
    const h01 = this.heights513[z1 * s + x0] ?? 0;
    const h11 = this.heights513[z1 * s + x1] ?? 0;
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
  }

  getHeights513 = (): Float32Array => this.heights513;
  getNormals513 = (): Float32Array | Uint8Array | null => this.normals513;
  getWaterField513 = (): Float32Array | null => this.waterField513;
  getWaterPreset513 = (): Uint8Array | null => this.waterPreset513;
  getSediment513 = (): Uint8Array | null => this.sediment513;
  getHeightTexture = (): DataTexture | null => this.heightTexture;
  getWaterFieldTexture = (): DataTexture | null => this.waterFieldTexture;
  getWaterPresetTexture = (): DataTexture | null => this.waterPresetTexture;
  getSedimentTexture = (): DataTexture | null => this.sedimentTexture;
  setWadingHeatmapEnabled = (enabled: boolean): void =>
    this.materialHandle.setWadingHeatmapEnabled(enabled);
  isWadingHeatmapEnabled = (): boolean => this.materialHandle.isWadingHeatmapEnabled();
  setCloudShadowNode = (nodeOrFn: CloudShadowNodeInput): void =>
    this.materialHandle.setCloudShadowNode(nodeOrFn);
  sampleFarShadow = (worldPos: Node<'vec3'>): Node<'float'> =>
    this.materialHandle.sampleFarShadow(worldPos);
  syncCelestialShadowState(
    sunDirection: Vector3,
    sunHorizonVisibility: number,
    csmMaxDistanceM: number,
    renderer?: WebGPURenderer,
  ): void {
    this.materialHandle.uniforms.sunDir.copy(sunDirection);
    const endM = Math.max(64, csmMaxDistanceM);
    this.materialHandle.uniforms.farShadowParams.x = endM * (this.csmFadeEnabled ? 0.75 : 0.94);
    this.materialHandle.uniforms.farShadowParams.y = endM;
    const vis = Math.max(0, Math.min(1, sunHorizonVisibility));
    this.materialHandle.uniforms.farShadowParams.w = vis;
    const sunAboveHorizon = vis > 0.01 && sunDirection.y > 0;
    const shadowCasterRangeM = endM + 128;
    this.shadowCasterBounds = {
      sunDir: [sunDirection.x, sunDirection.y, sunDirection.z],
      rangeM: shadowCasterRangeM,
      sweepM: sunAboveHorizon ? shadowCasterRangeM : 0,
    };
    if (renderer) this.horizonCompute.update(renderer, sunDirection, vis);
  }

  applyMaterialConfig(cfg: TerrainMaterialConfig): void {
    this.materialConfig = cfg;
    this.materialHandle.applyMaterialConfig(cfg);
  }

  update(
    camera: Camera,
    qualityPolicy: ResolvedQualityPolicy,
    viewportHeightPx?: number,
  ): CdlodSelectionResult {
    this.flushRetiredTextures();
    this.csmFadeEnabled = qualityPolicy.shadows.cascades >= 3;
    this.materialHandle.uniforms.cameraPos.copy(camera.position);
    this.materialHandle.applyQualityPolicy(qualityPolicy);

    const selection = this.selector.select(camera, qualityPolicy, {
      shadowCasterBounds: this.shadowCasterBounds,
      viewportHeightPx:
        viewportHeightPx ?? (typeof window !== 'undefined' ? window.innerHeight : 1080),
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
      const r3 = patch.morphLockMask;
      if (rects[o] !== r0 || rects[o + 1] !== r1 || rects[o + 2] !== r2 || rects[o + 3] !== r3) {
        rects[o] = r0;
        rects[o + 1] = r1;
        rects[o + 2] = r2;
        rects[o + 3] = r3;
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
    this.instancedMesh.visible = count > 0;
    const firstPatch = selection.patches[0];
    if (count > 0 && firstPatch) {
      if (rectDirty) {
        this.rectAttr.clearUpdateRanges();
        this.rectAttr.addUpdateRange(0, count * 4);
        this.rectAttr.needsUpdate = true;
      }
      if (paramsDirty) {
        this.paramsAttr.clearUpdateRanges();
        this.paramsAttr.addUpdateRange(0, count * 4);
        this.paramsAttr.needsUpdate = true;
      }
      this.firstPatchRect.set(
        firstPatch.originXZ[0],
        firstPatch.originXZ[1],
        firstPatch.sizeM,
        firstPatch.morphLockMask,
      );
      this.firstPatchParams.set(
        firstPatch.morphStart,
        firstPatch.morphEnd,
        firstPatch.lodLevel,
        firstPatch.edgeMask,
      );
    }

    return selection;
  }

  private ensurePatchPoolCapacity(requiredPatchCount: number): void {
    if (requiredPatchCount <= this.rectAttr.count) return;
    let nextCapacity = Math.max(16, this.rectAttr.count);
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

  getDiagnostics = (): CdlodSelectionDiagnostics | null => this.lastSelection?.diagnostics ?? null;
  getActivePatchCount = (): number => this.lastSelection?.patches.length ?? 0;

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.streamUpgradeAbort?.abort();
    this.streamUpgradeAbort = null;
    this.flushRetiredTextures();
    this.activeAlbedoArrayTexture = null;
    this.activeNormalArrayTexture = null;
    this.activeSedimentAlbedoArrayTexture = null;
    this.activeSedimentNormalArrayTexture = null;
    this.instancedGeo.dispose();
    for (const geo of this.geometries) geo.dispose();
    this.horizonCompute.dispose();
    this.heightTexture?.dispose();
    this.normalTexture?.dispose();
    this.semanticTexture?.dispose();
    this.macroTexture?.dispose();
    this.vegMacroTexture?.dispose();
    this.waterFieldTexture?.dispose();
    this.waterPresetTexture?.dispose();
    this.sedimentTexture?.dispose();
    this.materialHandle.dispose();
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
    tex.colorSpace = NoColorSpace;
    tex.generateMipmaps = false;
    tex.flipY = false;
    tex.needsUpdate = true;
    this.waterFieldTexture = tex;
    this.materialHandle.setWaterFieldTexture(tex);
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

  private uploadRgbaTexture(
    slot: 'normal' | 'semantic' | 'macro' | 'vegMacro' | 'waterPreset' | 'sediment',
    data: Uint8Array,
    size: number,
  ): void {
    const existing =
      slot === 'normal'
        ? this.normalTexture
        : slot === 'semantic'
          ? this.semanticTexture
          : slot === 'macro'
            ? this.macroTexture
            : slot === 'vegMacro'
              ? this.vegMacroTexture
              : slot === 'waterPreset'
                ? this.waterPresetTexture
                : this.sedimentTexture;
    if (existing && existing.image.width === size && existing.image.height === size) {
      existing.image.data = data;
      existing.needsUpdate = true;
      return;
    }
    existing?.dispose();
    const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.colorSpace = slot === 'macro' ? SRGBColorSpace : NoColorSpace;
    tex.generateMipmaps = false;
    tex.flipY = false;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;

    if (slot === 'normal') {
      this.normalTexture = tex;
      this.materialHandle.setNormalTexture(tex);
    } else if (slot === 'semantic') {
      this.semanticTexture = tex;
      this.materialHandle.setSemanticTexture(tex);
    } else if (slot === 'macro') {
      this.macroTexture = tex;
      this.materialHandle.setMacroTexture(tex);
    } else if (slot === 'vegMacro') {
      this.vegMacroTexture = tex;
      this.materialHandle.setVegMacroTexture(tex);
    } else if (slot === 'waterPreset') {
      this.waterPresetTexture = tex;
    } else {
      this.sedimentTexture = tex;
      this.materialHandle.setSedimentTexture(tex);
    }
  }
}

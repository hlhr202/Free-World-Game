import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { CSMFrustum } from 'three/addons/csm/CSMFrustum.js';
import * as tsl from 'three/tsl';
import {
  Box3,
  Matrix4,
  Node as NodeBase,
  Vector3,
  type DirectionalLight,
  type DirectionalLightShadow,
  type Node,
  type ShadowBaseNode,
  type Texture,
} from 'three/webgpu';
import { cascadeShadowLayerMask } from '../shadow-layers';

export const SHADOW_CAMERA_NEAR_M = 0.5;
export const SHADOW_CAMERA_FAR_M = 3200;
export const SHADOW_DEPTH_BIAS = -0.00014;
export const SHADOW_NORMAL_BIAS = 0.16;
export const CSM_SUN_ACTIVE_INTENSITY_MIN = 0.0001;

const CSM_SUN_ROTATION_COS_THRESHOLD = 0.999995;
const CSM_FAR_CASCADE_REFRESH_INTERVAL_FRAMES = [1, 1, 4, 8] as const;
const CSM_FAR_CASCADE_REFRESH_PHASE_OFFSET = [0, 0, 0, 2] as const;
const CSM_FAR_CASCADE_MOVE_TEXEL_THRESHOLD = 6.0;
const CSM_FAR_CASCADE_TURN_COS_THRESHOLD = 0.999;

const scratchCsmLightDir = new Vector3();
const scratchCsmLightOrient = new Matrix4();
const scratchCsmLightOrientInv = new Matrix4();
const scratchCsmCamToLight = new Matrix4();
const scratchCsmFrustum = new CSMFrustum();
const scratchCsmBounds = new Box3();
const scratchCsmCenter = new Vector3();
const scratchCsmCamForward = new Vector3();
const scratchCsmUp = new Vector3(0, 1, 0);

interface CascadeCacheEntry {
  dirty: boolean;
  lastUpdatedFrame: number;
  readonly lastCameraPosition: Vector3;
  readonly lastCameraForward: Vector3;
  readonly lastSunDirection: Vector3;
}

export type WebGPUDirectionalShadow = DirectionalLightShadow & {
  shadowNode?: ShadowBaseNode | null;
  filterNode?: ShadowFilterFnNode | null;
};

export type CloudShadowNodeFn = (worldPos: Node<'vec3'>) => Node<'float'>;

export interface ShadowFilterInputs {
  readonly [key: string]: unknown;
  readonly depthTexture: Texture & { isArrayTexture?: boolean };
  readonly shadowCoord: Node<'vec3'>;
  readonly depthLayer: Node<'int'>;
}

const CACHE_KEY_PRIME = 100_003;
const BLOCKER_SEARCH_SAMPLE_COUNT = 4;
const BLOCKER_SEARCH_RADIUS_UV = 0.0025;
const PENUMBRA_SCALE = 78;
const MIN_PENUMBRA_RATIO = 0.35;
const MAX_PENUMBRA_RATIO = 1.65;
const DEFAULT_UNBLOCKED_PENUMBRA_RATIO = 0.5;
const PCF_FILTER_BASE_RADIUS_UV = 0.0014;
const PCF_FILTER_SAMPLE_COUNT = 8;

export class SunCloudColorNode extends NodeBase {
  private readonly baseColor: Node<'vec3'>;
  private cloudShadowFn: CloudShadowNodeFn | null = null;
  private cacheGeneration = 0;

  constructor(baseColor: Node<'vec3'>) {
    super('vec3');
    this.baseColor = baseColor;
  }

  setCloudShadowFn(fn: CloudShadowNodeFn | null): void {
    if (this.cloudShadowFn === fn) return;
    this.cloudShadowFn = fn;
    this.cacheGeneration++;
    this.needsUpdate = true;
  }

  override customCacheKey = (): number => this.id * CACHE_KEY_PRIME + this.cacheGeneration;

  override setup = (): Node<'vec3'> =>
    this.cloudShadowFn ? this.baseColor.mul(this.cloudShadowFn(tsl.positionWorld)) : this.baseColor;
}

export function createVogelDiskPcssFilterNode() {
  const {
    Fn,
    clamp,
    float,
    floor,
    int,
    interleavedGradientNoise,
    ivec2,
    max,
    min,
    mix,
    smoothstep,
  } = tsl;
  const { screenCoordinate, texture, textureLoad, textureSize, vec2, vogelDiskSample } = tsl;
  return Fn(({ depthTexture, shadowCoord, depthLayer }: ShadowFilterInputs): Node<'float'> => {
    const baseDepthNode = texture(depthTexture);
    const rawDepthSize = textureSize(baseDepthNode, int(0));
    const depthDims = vec2(rawDepthSize as typeof rawDepthSize & Node<'uvec2'>);
    const maxTexel = max(depthDims.sub(1.0), vec2(0.0));
    const loadRawDepth = (uv: Node<'vec2'>): Node<'float'> => {
      const clampedUv = clamp(uv, vec2(0.001), vec2(0.999));
      const texelCoord = ivec2(clamp(floor(clampedUv.mul(depthDims)), vec2(0.0), maxTexel));
      const loaded = textureLoad(baseDepthNode, texelCoord, int(0));
      return (depthTexture.isArrayTexture ? loaded.depth(depthLayer) : loaded).r;
    };
    const compareDepth = (uv: Node<'vec2'>): Node<'float'> => {
      const clampedUv = clamp(uv, vec2(0.001), vec2(0.999));
      const sampled = texture(depthTexture, clampedUv);
      return (depthTexture.isArrayTexture ? sampled.depth(depthLayer) : sampled).compare(
        shadowCoord.z,
      ).r;
    };
    const borderDist = min(
      min(shadowCoord.x, float(1.0).sub(shadowCoord.x)),
      min(shadowCoord.y, float(1.0).sub(shadowCoord.y)),
    );
    const inFrustumFade = smoothstep(float(0.002), float(0.024), borderDist).mul(
      float(1.0).sub(smoothstep(float(0.992), float(1.0), shadowCoord.z)),
    );
    const rotationRadians = interleavedGradientNoise(screenCoordinate.xy).mul(Math.PI * 2);
    let blockerDepthSum: Node<'float'> = float(0);
    let blockerCount: Node<'float'> = float(0);
    for (let i = 0; i < BLOCKER_SEARCH_SAMPLE_COUNT; i++) {
      const sampledDepth = loadRawDepth(
        shadowCoord.xy.add(
          vogelDiskSample(int(i), int(BLOCKER_SEARCH_SAMPLE_COUNT), rotationRadians).mul(
            vec2(BLOCKER_SEARCH_RADIUS_UV),
          ),
        ),
      );
      const isBlocker = sampledDepth.lessThan(shadowCoord.z);
      blockerDepthSum = blockerDepthSum.add(isBlocker.select(sampledDepth, float(0)));
      blockerCount = blockerCount.add(isBlocker.select(float(1), float(0)));
    }
    const penumbraRatio = blockerCount
      .greaterThan(0)
      .select(
        clamp(
          shadowCoord.z.sub(blockerDepthSum.div(max(blockerCount, float(1)))).mul(PENUMBRA_SCALE),
          float(MIN_PENUMBRA_RATIO),
          float(MAX_PENUMBRA_RATIO),
        ),
        float(DEFAULT_UNBLOCKED_PENUMBRA_RATIO),
      );
    const filterRadiusUv = vec2(PCF_FILTER_BASE_RADIUS_UV).mul(penumbraRatio);
    let visibilitySum: Node<'float'> = float(0);
    for (let i = 0; i < PCF_FILTER_SAMPLE_COUNT; i++) {
      visibilitySum = visibilitySum.add(
        compareDepth(
          shadowCoord.xy.add(
            vogelDiskSample(int(i), int(PCF_FILTER_SAMPLE_COUNT), rotationRadians).mul(
              filterRadiusUv,
            ),
          ),
        ),
      );
    }
    const pcfVisibility = visibilitySum.mul(1 / PCF_FILTER_SAMPLE_COUNT);
    return mix(float(1.0), pcfVisibility, inFrustumFade);
  });
}

export type ShadowFilterFnNode = ReturnType<typeof createVogelDiskPcssFilterNode>;

export class WorldLockedCsmShadowNode extends CSMShadowNode {
  pcssFilterNode: ShadowFilterFnNode | null = null;
  private readonly cascadeCache: CascadeCacheEntry[] = [];
  private updateFrameCounter = 0;

  private ensureCascadeCacheEntries(): void {
    while (this.cascadeCache.length < this.lights.length) {
      this.cascadeCache.push({
        dirty: true,
        lastUpdatedFrame: -1000,
        lastCameraPosition: new Vector3(),
        lastCameraForward: new Vector3(0, 0, -1),
        lastSunDirection: new Vector3(0, -1, 0),
      });
    }
  }

  invalidateCachedCascades(): void {
    for (const entry of this.cascadeCache) {
      entry.dirty = true;
    }
  }

  override updateFrustums(): void {
    super.updateFrustums();
    this.ensureCascadeCacheEntries();
    this.invalidateCachedCascades();
    const depthSpanM = Math.max(100, SHADOW_CAMERA_FAR_M - SHADOW_CAMERA_NEAR_M);
    this.lights.forEach((light, cascadeIndex) => {
      if (light.shadow) {
        light.shadow.camera.layers.mask = cascadeShadowLayerMask(cascadeIndex);
        light.shadow.autoUpdate = false;
        light.shadow.needsUpdate = true;
        if (this.pcssFilterNode) {
          (light.shadow as WebGPUDirectionalShadow).filterNode = this.pcssFilterNode;
        }
      }
    });
    if (!this.camera) return;
    const lastCascadeIndex = this.frustums.length - 1;
    for (let i = 0; i <= lastCascadeIndex; i++) {
      const cascadeLight = this.lights[i];
      const shadowCam = cascadeLight?.shadow?.camera;
      const frustum = this.frustums[i];
      if (!cascadeLight?.shadow || !shadowCam || !frustum) continue;
      const mapResolutionPx = Math.max(512, cascadeLight.shadow.mapSize.x || 2048);
      const farCorner0 = frustum.vertices.far[0];
      const farCorner2 = frustum.vertices.far[2];
      const nearCorner0 = frustum.vertices.near[0];
      const nearCorner2 = frustum.vertices.near[2];
      const superExtent = Math.max(
        Math.abs(shadowCam.left),
        Math.abs(shadowCam.right),
        Math.abs(shadowCam.top),
        Math.abs(shadowCam.bottom),
      );
      let halfExtent = superExtent;
      if (this.fade && i < lastCascadeIndex && farCorner0 && farCorner2 && nearCorner2) {
        const spaceDiagonal = nearCorner0 ? nearCorner0.distanceTo(farCorner2) : 0;
        const baseWidth = Math.max(
          farCorner0.distanceTo(farCorner2),
          farCorner0.distanceTo(nearCorner2),
          spaceDiagonal,
        );
        halfExtent = Math.max(superExtent, (baseWidth * (1 + 0.28 * (this.breaks[i] ?? 1))) / 2);
      }
      Object.assign(shadowCam, {
        left: -halfExtent,
        right: halfExtent,
        top: halfExtent,
        bottom: -halfExtent,
      });
      shadowCam.updateProjectionMatrix();

      const texelSizeM = (halfExtent * 2) / mapResolutionPx;
      cascadeLight.shadow.bias = Math.min(SHADOW_DEPTH_BIAS, -(texelSizeM * 1.45) / depthSpanM);
      cascadeLight.shadow.normalBias = Math.max(SHADOW_NORMAL_BIAS, texelSizeM * 0.85);
    }
  }

  override updateBefore(): boolean | undefined {
    const primaryLight = this.light as DirectionalLight;
    const parent = primaryLight.parent;
    const camera = this.camera;
    if (!parent || !camera) return undefined;

    this.ensureCascadeCacheEntries();
    for (let i = 0; i < this.lights.length; i++) {
      const cascadeLight = this.lights[i];
      if (cascadeLight && cascadeLight.parent === null) {
        parent.add(cascadeLight.target);
        parent.add(cascadeLight);
      }
    }

    if (!primaryLight.castShadow || primaryLight.intensity <= CSM_SUN_ACTIVE_INTENSITY_MIN) {
      for (let i = 0; i < this.lights.length; i++) {
        const cascadeShadow = this.lights[i]?.shadow;
        if (cascadeShadow) {
          cascadeShadow.autoUpdate = false;
          cascadeShadow.needsUpdate = false;
        }
      }
      return undefined;
    }

    this.updateFrameCounter += 1;
    scratchCsmLightDir.subVectors(primaryLight.target.position, primaryLight.position).normalize();
    scratchCsmLightOrient.lookAt(primaryLight.position, primaryLight.target.position, scratchCsmUp);
    scratchCsmLightOrientInv.copy(scratchCsmLightOrient).invert();
    camera.getWorldDirection(scratchCsmCamForward);

    for (let i = 0; i < this.frustums.length; i++) {
      const cascadeLight = this.lights[i];
      const cascadeFrustum = this.frustums[i];
      const cacheEntry = this.cascadeCache[i];
      if (!cascadeLight?.shadow || !cascadeFrustum || !cacheEntry) continue;

      const cascadeShadow = cascadeLight.shadow;
      const shadowCam = cascadeShadow.camera;
      const texelWidth = (shadowCam.right - shadowCam.left) / cascadeShadow.mapSize.width;
      const texelHeight = (shadowCam.top - shadowCam.bottom) / cascadeShadow.mapSize.height;

      const interval = CSM_FAR_CASCADE_REFRESH_INTERVAL_FRAMES[i] ?? 8;
      const phaseOffset = CSM_FAR_CASCADE_REFRESH_PHASE_OFFSET[i] ?? 0;
      const isNearCascade = interval <= 1;
      const sunMoved =
        cacheEntry.lastSunDirection.dot(scratchCsmLightDir) < CSM_SUN_ROTATION_COS_THRESHOLD;
      const camMoveDist = cacheEntry.lastCameraPosition.distanceTo(camera.position);
      const camMovedFar =
        camMoveDist > Math.max(texelWidth, texelHeight) * CSM_FAR_CASCADE_MOVE_TEXEL_THRESHOLD;
      const camTurned =
        cacheEntry.lastCameraForward.dot(scratchCsmCamForward) < CSM_FAR_CASCADE_TURN_COS_THRESHOLD;
      const periodicDue =
        this.updateFrameCounter - cacheEntry.lastUpdatedFrame >= interval &&
        (this.updateFrameCounter + phaseOffset) % interval === 0;

      const shouldRefresh =
        isNearCascade || cacheEntry.dirty || sunMoved || camMovedFar || camTurned || periodicDue;

      cascadeShadow.autoUpdate = false;
      if (!shouldRefresh) {
        cascadeShadow.needsUpdate = false;
        continue;
      }

      scratchCsmCamToLight.multiplyMatrices(scratchCsmLightOrientInv, camera.matrixWorld);
      cascadeFrustum.toSpace(scratchCsmCamToLight, scratchCsmFrustum);
      const nearVerts = scratchCsmFrustum.vertices.near;
      const farVerts = scratchCsmFrustum.vertices.far;
      scratchCsmBounds.makeEmpty();
      for (let j = 0; j < 4; j++) {
        const nearV = nearVerts[j];
        const farV = farVerts[j];
        if (nearV) scratchCsmBounds.expandByPoint(nearV);
        if (farV) scratchCsmBounds.expandByPoint(farV);
      }

      scratchCsmBounds.getCenter(scratchCsmCenter);
      scratchCsmCenter.z = scratchCsmBounds.max.z + this.lightMargin;
      scratchCsmCenter.x = Math.floor(scratchCsmCenter.x / texelWidth) * texelWidth;
      scratchCsmCenter.y = Math.floor(scratchCsmCenter.y / texelHeight) * texelHeight;
      scratchCsmCenter.applyMatrix4(scratchCsmLightOrient);

      cascadeLight.position.copy(scratchCsmCenter);
      cascadeLight.target.position.copy(scratchCsmCenter).add(scratchCsmLightDir);
      cascadeLight.updateMatrixWorld();
      cascadeLight.target.updateMatrixWorld();

      cascadeShadow.needsUpdate = true;
      cacheEntry.dirty = false;
      cacheEntry.lastUpdatedFrame = this.updateFrameCounter;
      cacheEntry.lastCameraPosition.copy(camera.position);
      cacheEntry.lastCameraForward.copy(scratchCsmCamForward);
      cacheEntry.lastSunDirection.copy(scratchCsmLightDir);
    }
    return undefined;
  }
}

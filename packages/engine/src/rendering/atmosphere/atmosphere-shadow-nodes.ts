import * as tsl from 'three/tsl';
import { Node as NodeBase, type Node, type Texture } from 'three/webgpu';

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

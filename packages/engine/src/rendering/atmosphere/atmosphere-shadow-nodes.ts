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
  const { Fn, clamp, float, int, interleavedGradientNoise, max } = tsl;
  const { screenCoordinate, texture, vec2, vogelDiskSample } = tsl;
  return Fn(({ depthTexture, shadowCoord, depthLayer }: ShadowFilterInputs): Node<'float'> => {
    const sampleDepth = (uv: Node<'vec2'>) => {
      const sampled = texture(depthTexture, uv);
      return depthTexture.isArrayTexture ? sampled.depth(depthLayer) : sampled;
    };
    const rotationRadians = interleavedGradientNoise(screenCoordinate.xy).mul(Math.PI * 2);
    let blockerDepthSum: Node<'float'> = float(0);
    let blockerCount: Node<'float'> = float(0);
    for (let i = 0; i < BLOCKER_SEARCH_SAMPLE_COUNT; i++) {
      const sampledDepth = sampleDepth(
        shadowCoord.xy.add(
          vogelDiskSample(int(i), int(BLOCKER_SEARCH_SAMPLE_COUNT), rotationRadians).mul(
            vec2(BLOCKER_SEARCH_RADIUS_UV),
          ),
        ),
      ).r;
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
        sampleDepth(
          shadowCoord.xy.add(
            vogelDiskSample(int(i), int(PCF_FILTER_SAMPLE_COUNT), rotationRadians).mul(
              filterRadiusUv,
            ),
          ),
        ).compare(shadowCoord.z).r,
      );
    }
    return visibilitySum.mul(1 / PCF_FILTER_SAMPLE_COUNT);
  });
}

export type ShadowFilterFnNode = ReturnType<typeof createVogelDiskPcssFilterNode>;

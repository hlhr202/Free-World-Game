import * as tsl from 'three/tsl';
import { Node as NodeBase, type Node, type Texture } from 'three/webgpu';

export type CloudShadowNodeFn = (worldPos: Node<'vec3'>) => Node<'float'>;

interface ShadowFilterInputs {
  depthTexture: Texture & { isArrayTexture?: boolean };
  shadowCoord: Node<'vec3'>;
  depthLayer: Node<'int'>;
}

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

  override customCacheKey = (): number => this.id * 100_003 + this.cacheGeneration;

  override setup = (): Node<'vec3'> =>
    this.cloudShadowFn ? this.baseColor.mul(this.cloudShadowFn(tsl.positionWorld)) : this.baseColor;
}

export function createVogelDiskPcssFilterNode(): Node {
  const { Fn, clamp, float, int, interleavedGradientNoise, max } = tsl;
  const { screenCoordinate, texture, vec2, vogelDiskSample } = tsl;
  return Fn((args: { readonly [key: string]: unknown }) => {
    const { depthTexture, shadowCoord, depthLayer } = args as unknown as ShadowFilterInputs;
    const sampleDepth = (uv: Node<'vec2'>) => {
      const t = texture(depthTexture, uv);
      return depthTexture.isArrayTexture ? t.depth(depthLayer) : t;
    };
    const phi = interleavedGradientNoise(screenCoordinate.xy).mul(Math.PI * 2);
    let avgBlocker: Node<'float'> = float(0);
    let blockers: Node<'float'> = float(0);
    for (let i = 0; i < 4; i++) {
      const d = sampleDepth(
        shadowCoord.xy.add(vogelDiskSample(int(i), int(4), phi).mul(vec2(0.0025))),
      ).r;
      const hit = d.lessThan(shadowCoord.z);
      avgBlocker = avgBlocker.add(hit.select(d, float(0)));
      blockers = blockers.add(hit.select(float(1), float(0)));
    }
    const penumbra = blockers
      .greaterThan(0)
      .select(
        clamp(
          shadowCoord.z.sub(avgBlocker.div(max(blockers, float(1)))).mul(78),
          float(0.35),
          float(1.65),
        ),
        float(0.5),
      );
    const radius = vec2(0.0014).mul(penumbra);
    let vis: Node<'float'> = float(0);
    for (let i = 0; i < 8; i++) {
      vis = vis.add(
        sampleDepth(shadowCoord.xy.add(vogelDiskSample(int(i), int(8), phi).mul(radius))).compare(
          shadowCoord.z,
        ).r,
      );
    }
    return vis.mul(1 / 8);
  }) as unknown as Node;
}

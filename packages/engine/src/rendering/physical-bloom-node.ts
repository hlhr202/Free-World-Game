import {
  Fn,
  context,
  float,
  max,
  screenUV,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  HalfFloatType,
  LinearFilter,
  Node,
  NodeMaterial,
  NodeUpdateType,
  QuadMesh,
  RGBFormat,
  RenderTarget,
  RendererUtils,
  UnsignedInt101111Type,
  Vector2,
  type NodeBuilder,
  type NodeFrame,
  type UniformNode,
  type WebGPURenderer,
} from 'three/webgpu';
import { RENDER_STAGES, tagRenderStageResource } from './render-stage-profiler';

const BLOOM_PYRAMID_LEVELS = 5;
const INTERNAL_UPSAMPLE_TARGET_COUNT = BLOOM_PYRAMID_LEVELS - 2;
const BASE_BLOOM_FACTORS = [1.0, 0.8, 0.6, 0.4, 0.2] as const;

interface ExtendedNodeBuilder extends NodeBuilder {
  getSharedContext(): Record<string, unknown>;
}

function evaluateLevelBlendFactor(levelIndex: number, radius: number): number {
  const factor = BASE_BLOOM_FACTORS[levelIndex] ?? 0.2;
  const mirrorFactor = 1.2 - factor;
  return factor + (mirrorFactor - factor) * radius;
}

const sharedQuadMesh = new QuadMesh(new NodeMaterial());
const scratchBufferSize = new Vector2();
let savedRendererState: RendererUtils.RendererState;

export class PhysicalBloomNode extends Node<'vec4'> {
  readonly inputNode: Node<'vec4'>;
  readonly strengthNode: Node<'float'>;
  readonly radius: number;

  private resolutionScale = 0.5;
  private lastFullWidth = 0;
  private lastFullHeight = 0;

  private readonly downTargets: readonly RenderTarget[];
  private readonly upTargets: readonly RenderTarget[];
  private readonly downTexelSizes: readonly UniformNode<'vec2', Vector2>[];
  private readonly upTexelSizes: readonly UniformNode<'vec2', Vector2>[];
  private readonly downMaterials: NodeMaterial[] = [];
  private readonly upMaterials: NodeMaterial[] = [];
  private topCompositeNode: Node<'vec4'> | null = null;
  private materialsBuilt = false;

  constructor(inputNode: Node<'vec4'>, strengthNode: Node<'float'>, radius = 0.46) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.inputNode = inputNode;
    this.strengthNode = strengthNode;
    this.radius = radius;

    const targetOptions = {
      depthBuffer: false,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: false,
    };

    const createdDownTargets: RenderTarget[] = [];
    const createdDownTexelSizes: Array<UniformNode<'vec2', Vector2>> = [];
    for (let level = 0; level < BLOOM_PYRAMID_LEVELS; level++) {
      const target = new RenderTarget(1, 1, targetOptions);
      target.texture.name = `PhysicalBloom.down${level}`;
      target.texture.generateMipmaps = false;
      tagRenderStageResource(target, RENDER_STAGES.bloom);
      createdDownTargets.push(target);
      createdDownTexelSizes.push(uniform(new Vector2(1, 1)));
    }
    this.downTargets = createdDownTargets;
    this.downTexelSizes = createdDownTexelSizes;

    const createdUpTargets: RenderTarget[] = [];
    const createdUpTexelSizes: Array<UniformNode<'vec2', Vector2>> = [];
    for (let level = 0; level < BLOOM_PYRAMID_LEVELS - 1; level++) {
      createdUpTexelSizes.push(uniform(new Vector2(1, 1)));
      if (level === 0) continue;
      const target = new RenderTarget(1, 1, targetOptions);
      target.texture.name = `PhysicalBloom.up${level}`;
      target.texture.generateMipmaps = false;
      tagRenderStageResource(target, RENDER_STAGES.bloom);
      createdUpTargets.push(target);
    }
    this.upTargets = createdUpTargets;
    this.upTexelSizes = createdUpTexelSizes;
  }

  setResolutionScale(scale: number): void {
    const clamped = Math.max(0.125, Math.min(1.0, scale));
    if (clamped !== this.resolutionScale) {
      this.resolutionScale = clamped;
      this.lastFullWidth = 0;
      this.lastFullHeight = 0;
    }
  }

  getResolutionScale(): number {
    return this.resolutionScale;
  }

  getOffscreenTargets(): readonly RenderTarget[] {
    return [...this.downTargets, ...this.upTargets];
  }

  private ensureTargetSizes(fullWidth: number, fullHeight: number): void {
    if (fullWidth === this.lastFullWidth && fullHeight === this.lastFullHeight) {
      return;
    }
    this.lastFullWidth = fullWidth;
    this.lastFullHeight = fullHeight;

    let levelW = Math.max(2, Math.floor(fullWidth * this.resolutionScale));
    let levelH = Math.max(2, Math.floor(fullHeight * this.resolutionScale));

    for (let level = 0; level < BLOOM_PYRAMID_LEVELS; level++) {
      const downTarget = this.downTargets[level];
      const downTexel = this.downTexelSizes[level];
      if (downTarget && downTexel) {
        downTarget.setSize(levelW, levelH);
        downTexel.value.set(1 / levelW, 1 / levelH);
      }
      if (level >= 1 && level <= INTERNAL_UPSAMPLE_TARGET_COUNT) {
        const upTarget = this.upTargets[level - 1];
        if (upTarget) {
          upTarget.setSize(levelW, levelH);
        }
      }
      const nextW = Math.max(1, Math.floor(levelW * 0.5));
      const nextH = Math.max(1, Math.floor(levelH * 0.5));
      if (level < BLOOM_PYRAMID_LEVELS - 1) {
        const upTexel = this.upTexelSizes[level];
        if (upTexel) {
          upTexel.value.set(1 / nextW, 1 / nextH);
        }
      }
      levelW = nextW;
      levelH = nextH;
    }
  }

  override setup(builder: NodeBuilder): Node {
    const renderer = builder.renderer as WebGPURenderer & {
      hasFeature?: (feature: string) => boolean;
    };
    if (renderer.hasFeature?.('rg11b10ufloat-renderable')) {
      for (const target of this.downTargets) {
        target.texture.type = UnsignedInt101111Type;
        target.texture.format = RGBFormat;
      }
      for (const target of this.upTargets) {
        target.texture.type = UnsignedInt101111Type;
        target.texture.format = RGBFormat;
      }
    }

    const sharedCtx = context((builder as ExtendedNodeBuilder).getSharedContext());

    if (!this.materialsBuilt) {
      const prefilterMat = new NodeMaterial();
      prefilterMat.name = 'PhysicalBloom.prefilterDown0';
      prefilterMat.contextNode = sharedCtx;
      prefilterMat.fragmentNode = Fn(() => {
        return vec4(max(vec3(0.0), this.inputNode.rgb), float(1.0));
      })();
      prefilterMat.needsUpdate = true;
      this.downMaterials.push(prefilterMat);

      for (let level = 1; level < BLOOM_PYRAMID_LEVELS; level++) {
        const prevDownTarget = this.downTargets[level - 1];
        const srcTexelSize = this.downTexelSizes[level - 1];
        if (!prevDownTarget || !srcTexelSize) {
          throw new Error(`Missing bloom downsample dependency at level ${level}.`);
        }
        const srcTex = texture(prevDownTarget.texture);
        const downMat = new NodeMaterial();
        downMat.name = `PhysicalBloom.down${level}`;
        downMat.contextNode = sharedCtx;
        downMat.fragmentNode = Fn(() => {
          const centerUv = uv();
          const d = srcTexelSize;
          const a = srcTex.sample(centerUv.add(vec2(-2.0, -2.0).mul(d))).rgb;
          const b = srcTex.sample(centerUv.add(vec2(0.0, -2.0).mul(d))).rgb;
          const c = srcTex.sample(centerUv.add(vec2(2.0, -2.0).mul(d))).rgb;
          const e = srcTex.sample(centerUv.add(vec2(-2.0, 0.0).mul(d))).rgb;
          const f = srcTex.sample(centerUv).rgb;
          const g = srcTex.sample(centerUv.add(vec2(2.0, 0.0).mul(d))).rgb;
          const h = srcTex.sample(centerUv.add(vec2(-2.0, 2.0).mul(d))).rgb;
          const i = srcTex.sample(centerUv.add(vec2(0.0, 2.0).mul(d))).rgb;
          const j = srcTex.sample(centerUv.add(vec2(2.0, 2.0).mul(d))).rgb;
          const k = srcTex.sample(centerUv.add(vec2(-1.0, -1.0).mul(d))).rgb;
          const l = srcTex.sample(centerUv.add(vec2(1.0, -1.0).mul(d))).rgb;
          const m = srcTex.sample(centerUv.add(vec2(-1.0, 1.0).mul(d))).rgb;
          const n = srcTex.sample(centerUv.add(vec2(1.0, 1.0).mul(d))).rgb;

          const innerBox = k.add(l).add(m).add(n).mul(0.125);
          const corners = a.add(c).add(h).add(j).mul(0.03125);
          const edges = b.add(e).add(g).add(i).mul(0.0625);
          const center = f.mul(0.125);
          return vec4(innerBox.add(corners).add(edges).add(center), float(1.0));
        })();
        downMat.needsUpdate = true;
        this.downMaterials.push(downMat);
      }

      const factorWeights = [
        evaluateLevelBlendFactor(0, this.radius),
        evaluateLevelBlendFactor(1, this.radius),
        evaluateLevelBlendFactor(2, this.radius),
        evaluateLevelBlendFactor(3, this.radius),
        evaluateLevelBlendFactor(4, this.radius),
      ];

      for (let level = BLOOM_PYRAMID_LEVELS - 2; level >= 1; level--) {
        const lowerSourceTex =
          level === BLOOM_PYRAMID_LEVELS - 2
            ? this.downTargets[BLOOM_PYRAMID_LEVELS - 1]?.texture
            : this.upTargets[level]?.texture;
        const currentDownTarget = this.downTargets[level];
        const lowerTexelSize = this.upTexelSizes[level];
        if (!lowerSourceTex || !currentDownTarget || !lowerTexelSize) {
          throw new Error(`Missing bloom upsample dependency at level ${level}.`);
        }
        const lowTex = texture(lowerSourceTex);
        const curDownTex = texture(currentDownTarget.texture);
        const currentWeight = factorWeights[level] ?? 0.5;
        const deepestWeight =
          level === BLOOM_PYRAMID_LEVELS - 2
            ? (factorWeights[BLOOM_PYRAMID_LEVELS - 1] ?? 0.2)
            : 1.0;

        const upMat = new NodeMaterial();
        upMat.name = `PhysicalBloom.up${level}`;
        upMat.contextNode = sharedCtx;
        upMat.fragmentNode = Fn(() => {
          const centerUv = uv();
          const d = lowerTexelSize;
          const s0 = lowTex.sample(centerUv.add(vec2(-1.0, -1.0).mul(d))).rgb;
          const s1 = lowTex.sample(centerUv.add(vec2(0.0, -1.0).mul(d))).rgb.mul(2.0);
          const s2 = lowTex.sample(centerUv.add(vec2(1.0, -1.0).mul(d))).rgb;
          const s3 = lowTex.sample(centerUv.add(vec2(-1.0, 0.0).mul(d))).rgb.mul(2.0);
          const s4 = lowTex.sample(centerUv).rgb.mul(4.0);
          const s5 = lowTex.sample(centerUv.add(vec2(1.0, 0.0).mul(d))).rgb.mul(2.0);
          const s6 = lowTex.sample(centerUv.add(vec2(-1.0, 1.0).mul(d))).rgb;
          const s7 = lowTex.sample(centerUv.add(vec2(0.0, 1.0).mul(d))).rgb.mul(2.0);
          const s8 = lowTex.sample(centerUv.add(vec2(1.0, 1.0).mul(d))).rgb;
          const tentFiltered = s0
            .add(s1)
            .add(s2)
            .add(s3)
            .add(s4)
            .add(s5)
            .add(s6)
            .add(s7)
            .add(s8)
            .mul(0.0625 * deepestWeight);
          const combined = curDownTex.sample(centerUv).rgb.mul(currentWeight).add(tentFiltered);
          return vec4(combined, float(1.0));
        })();
        upMat.needsUpdate = true;
        this.upMaterials[level - 1] = upMat;
      }

      const topDownTarget = this.downTargets[0];
      const quarterUpTarget = this.upTargets[0];
      const quarterTexelSize = this.upTexelSizes[0];
      if (!topDownTarget || !quarterUpTarget || !quarterTexelSize) {
        throw new Error('Missing top-level bloom composite dependencies.');
      }
      const topDownTex = texture(topDownTarget.texture);
      const quarterUpTex = texture(quarterUpTarget.texture);
      const topWeight = factorWeights[0] ?? 1.0;
      this.topCompositeNode = Fn(() => {
        const centerUv = screenUV;
        const halfD = quarterTexelSize.mul(0.5);
        const s0 = quarterUpTex.sample(centerUv.add(vec2(halfD.x.negate(), halfD.y.negate()))).rgb;
        const s1 = quarterUpTex.sample(centerUv.add(vec2(halfD.x, halfD.y.negate()))).rgb;
        const s2 = quarterUpTex.sample(centerUv.add(vec2(halfD.x.negate(), halfD.y))).rgb;
        const s3 = quarterUpTex.sample(centerUv.add(halfD)).rgb;
        const tentFiltered = s0.add(s1).add(s2).add(s3).mul(0.25);
        const combined = topDownTex.sample(centerUv).rgb.mul(topWeight).add(tentFiltered);
        return vec4(combined.mul(this.strengthNode), float(1.0));
      })();

      this.materialsBuilt = true;
    } else {
      for (const mat of this.downMaterials) mat.contextNode = sharedCtx;
      for (const mat of this.upMaterials) {
        if (mat) mat.contextNode = sharedCtx;
      }
    }

    if (!this.topCompositeNode) {
      throw new Error('PhysicalBloomNode top composite expression was not initialized.');
    }
    return this.topCompositeNode;
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null;
    if (!renderer || !this.materialsBuilt) return undefined;

    const fullSize = renderer.getDrawingBufferSize(scratchBufferSize);
    this.ensureTargetSizes(Math.max(2, fullSize.width), Math.max(2, fullSize.height));

    savedRendererState = RendererUtils.resetRendererState(renderer, savedRendererState);

    for (let level = 0; level < BLOOM_PYRAMID_LEVELS; level++) {
      const target = this.downTargets[level];
      const material = this.downMaterials[level];
      if (!target || !material) continue;
      renderer.setRenderTarget(target);
      sharedQuadMesh.material = material;
      sharedQuadMesh.name = material.name;
      sharedQuadMesh.render(renderer);
    }

    for (let idx = INTERNAL_UPSAMPLE_TARGET_COUNT - 1; idx >= 0; idx--) {
      const target = this.upTargets[idx];
      const material = this.upMaterials[idx];
      if (!target || !material) continue;
      renderer.setRenderTarget(target);
      sharedQuadMesh.material = material;
      sharedQuadMesh.name = material.name;
      sharedQuadMesh.render(renderer);
    }

    renderer.setRenderTarget(null);
    RendererUtils.restoreRendererState(renderer, savedRendererState);
    return undefined;
  }

  override dispose(): void {
    super.dispose();
    for (const target of this.downTargets) target.dispose();
    for (const target of this.upTargets) target.dispose();
    for (const mat of this.downMaterials) mat.dispose();
    for (const mat of this.upMaterials) {
      if (mat) mat.dispose();
    }
  }
}

export function physicalBloom(
  inputNode: Node<'vec4'>,
  strengthNode: Node<'float'>,
  radius = 0.46,
): PhysicalBloomNode {
  return new PhysicalBloomNode(inputNode, strengthNode, radius);
}

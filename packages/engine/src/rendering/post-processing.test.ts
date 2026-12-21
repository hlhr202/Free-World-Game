import { NoToneMapping, PerspectiveCamera, SRGBColorSpace, Texture } from 'three/webgpu';
import { texture, vec4 } from 'three/tsl';
import { describe, expect, it } from 'vite-plus/test';
import {
  PostProcessingSystem,
  type GiSsrAttachmentContext,
  type PostAaBloomAttachmentContext,
} from './post-processing';
import { resolveQualityPolicy } from './quality';

function graphContainsNode(root: unknown, target: unknown, visited = new Set<unknown>()): boolean {
  if (!root || typeof root !== 'object') return false;
  if (root === target) return true;
  if (visited.has(root)) return false;
  visited.add(root);

  const record = root as Record<string, unknown>;
  const lazyShaderClosure = record['shaderNode'] as
    | { jsFunc?: (...args: unknown[]) => unknown }
    | undefined;
  if (
    lazyShaderClosure &&
    typeof lazyShaderClosure.jsFunc === 'function' &&
    lazyShaderClosure.jsFunc.length === 0
  ) {
    if (graphContainsNode(lazyShaderClosure.jsFunc(), target, visited)) return true;
  }

  for (const childValue of Object.values(record)) {
    if (Array.isArray(childValue)) {
      for (const element of childValue) {
        if (graphContainsNode(element, target, visited)) return true;
      }
    } else if (childValue && typeof childValue === 'object') {
      if (graphContainsNode(childValue, target, visited)) return true;
    }
  }
  return false;
}

describe('PostProcessingSystem.postAaBloomHook', () => {
  it('freezes bloomSource before reassigning current so bloomInput never cycles back to BloomNode', () => {
    const post = new PostProcessingSystem();
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000);
    const fakeRenderer = { toneMapping: NoToneMapping, outputColorSpace: SRGBColorSpace };
    const fakeRenderPipeline = { outputColorTransform: true };
    const dummyColor = vec4(1, 1, 1, 1);
    const dummyDepth = texture(new Texture());
    const dummyVelocity = texture(new Texture());

    for (const tier of ['low', 'balanced', 'high'] as const) {
      const attachmentContext: PostAaBloomAttachmentContext = {
        quality: resolveQualityPolicy(tier),
        mrt: {
          depthNode: dummyDepth,
          velocityNode: dummyVelocity,
        },
        camera,
        renderer: fakeRenderer,
        renderPipeline: fakeRenderPipeline,
      };

      const output = post.postAaBloomHook(dummyColor, attachmentContext);
      const activeBloom = post.getActiveBloomNode();
      if (!activeBloom) {
        throw new Error(`Expected BloomNode to be active for tier "${tier}"`);
      }

      expect(graphContainsNode(output, activeBloom)).toBe(true);
      expect(graphContainsNode(activeBloom.inputNode, activeBloom)).toBe(false);
      if (tier === 'balanced' || tier === 'high') {
        const activeTraa = post.getActiveTraaNode();
        expect(activeTraa).not.toBeNull();
        expect(activeTraa?.isTRAANode).toBe(true);
        expect(graphContainsNode(output, activeTraa)).toBe(true);
      } else {
        expect(post.getActiveTraaNode()).toBeNull();
      }
    }

    post.dispose();
  });
});

describe('PostProcessingSystem.giSsrHook', () => {
  it('configures world-space bounded SSGI sampling with linear thickness on high tier', () => {
    const post = new PostProcessingSystem();
    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 6000);
    const dummyColor = vec4(0.1, 0.1, 0.1, 1);
    const dummyDepth = texture(new Texture());
    const dummyNormal = texture(new Texture());
    const dummyMetalRoughness = texture(new Texture());

    const highCtx: GiSsrAttachmentContext = {
      quality: resolveQualityPolicy('high'),
      mrt: {
        depthNode: dummyDepth,
        normalNode: dummyNormal,
        metalRoughnessNode: dummyMetalRoughness,
      },
      camera,
    };

    const output = post.giSsrHook(dummyColor, highCtx);
    const activeSsgi = post.getActiveSsgiNode();
    if (!activeSsgi) {
      throw new Error('Expected SSGINode to be active for tier "high"');
    }

    expect(activeSsgi.useScreenSpaceSampling.value).toBe(false);
    expect(activeSsgi.useLinearThickness.value).toBe(true);
    expect(activeSsgi.useTemporalFiltering).toBe(false);
    expect(activeSsgi.sliceCount.value).toBe(3);
    expect(activeSsgi.stepCount.value).toBe(12);
    expect(activeSsgi.radius.value).toBeLessThanOrEqual(8.0);
    expect(graphContainsNode(output, activeSsgi)).toBe(true);
    expect(graphContainsNode(output, activeSsgi.getGINode().value)).toBe(true);
    expect(graphContainsNode(output, activeSsgi.getAONode().value)).toBe(true);

    const balancedCtx: GiSsrAttachmentContext = {
      ...highCtx,
      quality: resolveQualityPolicy('balanced'),
    };
    post.giSsrHook(dummyColor, balancedCtx);
    const balancedGtao = post.getActiveSsgiNode();
    if (!balancedGtao) {
      throw new Error('Expected GTAO SSGINode to be active for tier "balanced"');
    }
    expect(balancedGtao.giIntensity.value).toBe(0);
    expect(balancedGtao.useTemporalFiltering).toBe(false);
    expect(balancedGtao.sliceCount.value).toBe(2);
    expect(balancedGtao.stepCount.value).toBe(8);

    post.dispose();
  });
});

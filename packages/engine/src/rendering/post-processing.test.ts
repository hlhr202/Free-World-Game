import { NoToneMapping, PerspectiveCamera, SRGBColorSpace, Texture } from 'three/webgpu';
import { texture, vec4 } from 'three/tsl';
import { describe, expect, it } from 'vite-plus/test';
import { PostProcessingSystem, type PostAaBloomAttachmentContext } from './post-processing';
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
    }

    post.dispose();
  });
});

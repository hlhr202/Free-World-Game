import { PerspectiveCamera, RenderPipeline } from 'three/webgpu';
import { vec4 } from 'three/tsl';
import { describe, expect, it } from 'vite-plus/test';
import { PostProcessingSystem } from './post-processing';
import { resolveQualityPolicy } from './quality';
import type { PipelineAttachmentContext } from './render-pipeline';

function graphContainsNode(root: unknown, target: unknown, visited = new Set<unknown>()): boolean {
  if (!root || typeof root !== 'object') return false;
  if (root === target) return true;
  if (visited.has(root)) return false;
  visited.add(root);

  const rec = root as Record<string, unknown>;
  // Lazily-evaluated zero-arg TSL Fn(() => ...) closures (such as bloomInput) store their body on shaderNode.jsFunc.
  const shaderNode = rec.shaderNode as { jsFunc?: (...args: unknown[]) => unknown } | undefined;
  if (shaderNode && typeof shaderNode.jsFunc === 'function' && shaderNode.jsFunc.length === 0) {
    if (graphContainsNode(shaderNode.jsFunc(), target, visited)) return true;
  }

  for (const val of Object.values(rec)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (graphContainsNode(item, target, visited)) return true;
      }
    } else if (val && typeof val === 'object') {
      if (graphContainsNode(val, target, visited)) return true;
    }
  }
  return false;
}

describe('PostProcessingSystem.postAaBloomHook', () => {
  it('freezes bloomSource before reassigning current so bloomInput never cycles back to BloomNode', () => {
    const post = new PostProcessingSystem();
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000);
    const fakeRenderer = { toneMapping: 0, outputColorSpace: 'srgb' };
    const fakeRenderPipeline = { outputColorTransform: true } as unknown as RenderPipeline;
    const dummyColor = vec4(1, 1, 1, 1);
    const dummyDepth = vec4(0.5, 0, 0, 1);
    const dummyVelocity = vec4(0, 0, 0, 1);

    for (const tier of ['low', 'balanced', 'high'] as const) {
      const ctx = {
        quality: resolveQualityPolicy(tier),
        mrt: {
          colorNode: dummyColor,
          depthNode: dummyDepth,
          normalNode: dummyColor,
          metalRoughnessNode: dummyColor,
          velocityNode: dummyVelocity,
        },
        camera,
        renderer: fakeRenderer,
        renderPipeline: fakeRenderPipeline,
      } as unknown as PipelineAttachmentContext;

      const output = post.postAaBloomHook(dummyColor as never, ctx);
      const activeBloom = (post as unknown as { activeBloomNode: { inputNode: unknown } | null })
        .activeBloomNode;

      expect(activeBloom).not.toBeNull();
      // Output graph must reference BloomNode, while BloomNode.inputNode must NEVER reference BloomNode.
      expect(graphContainsNode(output, activeBloom)).toBe(true);
      expect(graphContainsNode(activeBloom!.inputNode, activeBloom)).toBe(false);
    }

    post.dispose();
  });
});

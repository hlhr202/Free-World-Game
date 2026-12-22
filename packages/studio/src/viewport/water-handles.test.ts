import { describe, expect, it } from 'vite-plus/test';
import {
  BufferGeometry,
  LineBasicMaterial,
  LineSegments,
  type BufferAttribute,
  type Object3D,
} from 'three/webgpu';
import { createDocumentStore } from '@free-world/shared';
import { EditorWaterOverlaySystem, updateSegmentLinePositions } from './water-handles';

function sampleTestTerrainHeight(x: number, z: number): number {
  return Math.max(-25, 18 - Math.hypot(x, z) * 0.025);
}

function collectLineSegments(root: Object3D): LineSegments[] {
  const collected: LineSegments[] = [];
  root.traverse((node) => {
    if ((node as { readonly isLineSegments?: boolean }).isLineSegments === true) {
      collected.push(node as LineSegments);
    }
  });
  return collected;
}

describe('EditorWaterOverlaySystem dynamic chevron buffers and zero-vertex draw prevention', () => {
  it('never exposes visible zero-vertex or zero-byte LineSegments and reuses GPUBuffer attributes across animation ticks', () => {
    const store = createDocumentStore();
    const overlay = new EditorWaterOverlaySystem(store, sampleTestTerrainHeight);
    overlay.rebuild(null);

    const initialSegments = collectLineSegments(overlay.group);
    expect(initialSegments.length).toBeGreaterThan(0);

    const initialAttributes = new Map<LineSegments, BufferAttribute>();
    for (const seg of initialSegments) {
      const posAttr = seg.geometry.getAttribute('position') as BufferAttribute | undefined;
      expect(posAttr).toBeDefined();
      expect(posAttr?.array.byteLength ?? 0).toBeGreaterThanOrEqual(96 * 4);
      if (seg.visible) {
        expect(seg.geometry.drawRange.count).toBeGreaterThanOrEqual(2);
      } else {
        expect(seg.geometry.drawRange.count).toBe(0);
      }
      if (posAttr) {
        initialAttributes.set(seg, posAttr);
      }
    }

    for (let frameIdx = 1; frameIdx <= 90; frameIdx += 1) {
      overlay.tick(frameIdx * (1 / 60));
    }

    for (const [seg, beforeAttr] of initialAttributes.entries()) {
      const afterAttr = seg.geometry.getAttribute('position') as BufferAttribute | undefined;
      expect(afterAttr).toBe(beforeAttr);
      if (seg.visible) {
        expect(seg.geometry.drawRange.count).toBeGreaterThanOrEqual(2);
      }
    }

    overlay.dispose();
  });

  it('disposes replaced BufferAttribute cleanly when dynamic chevron capacity grows and hides empty buckets', () => {
    const lineMat = new LineBasicMaterial();
    const line = new LineSegments(new BufferGeometry(), lineMat);
    updateSegmentLinePositions(line, []);
    expect(line.visible).toBe(false);
    expect(line.geometry.drawRange.count).toBe(0);

    const smallCoords = Array.from({ length: 12 }, (_, idx) => idx * 0.5);
    updateSegmentLinePositions(line, smallCoords);
    expect(line.visible).toBe(true);
    expect(line.geometry.drawRange.count).toBe(4);

    const firstAttr = line.geometry.getAttribute('position') as BufferAttribute;
    let firstAttrDisposed = false;
    firstAttr.addEventListener('dispose', () => {
      firstAttrDisposed = true;
    });

    const largeCoords = Array.from({ length: 300 }, (_, idx) => idx * 0.25);
    updateSegmentLinePositions(line, largeCoords);
    expect(firstAttrDisposed).toBe(true);
    expect(line.visible).toBe(true);
    expect(line.geometry.drawRange.count).toBe(100);

    updateSegmentLinePositions(line, [1, 2, 3]);
    expect(line.visible).toBe(false);
    expect(line.geometry.drawRange.count).toBe(0);

    line.geometry.dispose();
    lineMat.dispose();
  });
});

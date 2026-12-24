import {
  BoxGeometry,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Texture,
  WebGPUCoordinateSystem,
} from 'three/webgpu';
import { describe, expect, it } from 'vite-plus/test';
import {
  computeMetallicScreenScissorRect,
  isMaterialReflectiveMetallic,
  type MetallicScissorRect,
} from './metallic-ssr-node';

function createTestCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 16 / 9, 0.25, 1000);
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.position.set(0, 2, 10);
  camera.lookAt(0, 2, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

describe('metallic-ssr-node visibility gating and scissor bounds', () => {
  it('classifies reflective metallic materials strictly without dropping dynamic roughness maps', () => {
    const matteGround = new MeshStandardMaterial({ metalness: 0.0, roughness: 0.9 });
    const roughMetal = new MeshStandardMaterial({ metalness: 0.9, roughness: 0.85 });
    const chrome = new MeshStandardMaterial({ metalness: 1.0, roughness: 0.1 });
    const mappedMetal = new MeshStandardMaterial({
      metalness: 0.8,
      roughness: 1.0,
      roughnessMap: new Texture(),
    });

    expect(isMaterialReflectiveMetallic(matteGround, 0.44)).toBe(false);
    expect(isMaterialReflectiveMetallic(roughMetal, 0.44)).toBe(false);
    expect(isMaterialReflectiveMetallic(chrome, 0.44)).toBe(true);
    expect(isMaterialReflectiveMetallic(mappedMetal, 0.44)).toBe(true);
  });

  it('skips SSR when no reflective metallic mesh is visible inside the camera frustum', () => {
    const scene = new Scene();
    const camera = createTestCamera();
    const matteBox = new Mesh(
      new BoxGeometry(4, 4, 4),
      new MeshStandardMaterial({ metalness: 0.0, roughness: 0.2 }),
    );
    matteBox.position.set(0, 2, 0);
    const behindCameraChrome = new Mesh(
      new BoxGeometry(1, 1, 1),
      new MeshStandardMaterial({ metalness: 1.0, roughness: 0.05 }),
    );
    behindCameraChrome.position.set(0, 2, 30);
    scene.add(matteBox, behindCameraChrome);
    scene.updateMatrixWorld(true);

    const rect: MetallicScissorRect = { x: 0, y: 0, width: 0, height: 0 };
    expect(computeMetallicScreenScissorRect(scene, camera, 960, 540, 0.44, rect)).toBe(false);
  });

  it('computes a tight screen-space scissor rect around a visible metallic mesh and falls back to fullscreen near the near plane', () => {
    const scene = new Scene();
    const camera = createTestCamera();
    const chromeSphere = new Mesh(
      new BoxGeometry(1, 1, 1),
      new MeshStandardMaterial({ metalness: 1.0, roughness: 0.05 }),
    );
    chromeSphere.position.set(0, 2, 0);
    scene.add(chromeSphere);
    scene.updateMatrixWorld(true);

    const rect: MetallicScissorRect = { x: 0, y: 0, width: 0, height: 0 };
    expect(computeMetallicScreenScissorRect(scene, camera, 960, 540, 0.44, rect)).toBe(true);
    expect(rect.width).toBeGreaterThan(20);
    expect(rect.height).toBeGreaterThan(20);
    expect(rect.width * rect.height).toBeLessThan(960 * 540 * 0.2);

    chromeSphere.position.set(0, 2, 9.9);
    scene.updateMatrixWorld(true);
    expect(computeMetallicScreenScissorRect(scene, camera, 960, 540, 0.44, rect)).toBe(true);
    expect(rect).toEqual({ x: 0, y: 0, width: 960, height: 540 });
  });
});

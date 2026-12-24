import SSRNode from 'three/addons/tsl/display/SSRNode.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import {
  Box3,
  BufferGeometry,
  Frustum,
  Matrix4,
  Mesh,
  RendererUtils,
  Vector2,
  Vector3,
  Vector4,
  type Camera,
  type Material,
  type Node,
  type NodeFrame,
  type Object3D,
  type RenderTarget,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';

export interface MetallicScissorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const SKINNED_MESH_ANIMATION_PADDING_M = 1.5;
const NEAR_CLIP_PLANE_W_EPSILON = 0.05;
const SCISSOR_PADDING_TEXELS = 6;
const FULLSCREEN_SCISSOR_COVERAGE_THRESHOLD = 0.92;

const scratchViewProjection = new Matrix4();
const scratchFrustum = new Frustum();
const scratchWorldBox = new Box3();
const scratchCornerClip = new Vector4();
const scratchCornerLocal = new Vector3();
const scratchBufferSize = new Vector2();
let savedClearRendererState: RendererUtils.RendererState;

type ReflectiveMaterialCandidate = Material & {
  metalness?: number;
  roughness?: number;
  metalnessMap?: unknown;
  roughnessMap?: unknown;
  metalnessNode?: unknown;
  roughnessNode?: unknown;
};

type RenderableMeshLike = Object3D & {
  material?: Material | Material[];
  geometry?: BufferGeometry;
  isSkinnedMesh?: boolean;
  isInstancedMesh?: boolean;
  count?: number;
  boundingBox?: Box3 | null;
  computeBoundingBox?: () => void;
};

export function isMaterialReflectiveMetallic(material: Material, maxRoughness: number): boolean {
  const candidate = material as ReflectiveMaterialCandidate;
  const hasMetallicChannel =
    (typeof candidate.metalness === 'number' && candidate.metalness > 0) ||
    (candidate.metalnessMap !== null && candidate.metalnessMap !== undefined) ||
    (candidate.metalnessNode !== null && candidate.metalnessNode !== undefined);
  if (!hasMetallicChannel) return false;
  if (
    (candidate.roughnessMap !== null && candidate.roughnessMap !== undefined) ||
    (candidate.roughnessNode !== null && candidate.roughnessNode !== undefined)
  ) {
    return true;
  }
  return typeof candidate.roughness !== 'number' || candidate.roughness <= maxRoughness;
}

function hasReflectiveMetallicMaterial(mesh: RenderableMeshLike, maxRoughness: number): boolean {
  const mat = mesh.material;
  if (!mat) return false;
  if (Array.isArray(mat)) {
    for (let i = 0; i < mat.length; i++) {
      const entry = mat[i];
      if (entry && isMaterialReflectiveMetallic(entry, maxRoughness)) {
        return true;
      }
    }
    return false;
  }
  return isMaterialReflectiveMetallic(mat, maxRoughness);
}

function computeMeshWorldBounds(mesh: RenderableMeshLike, outBox: Box3): boolean {
  if (mesh.isInstancedMesh === true) {
    if ((mesh.count ?? 0) <= 0) return false;
    if (mesh.boundingBox === null || mesh.boundingBox === undefined) {
      mesh.computeBoundingBox?.();
    }
    if (!mesh.boundingBox || mesh.boundingBox.isEmpty()) return false;
    outBox.copy(mesh.boundingBox).applyMatrix4(mesh.matrixWorld);
    return true;
  }
  const geometry = mesh.geometry;
  if (!(geometry instanceof BufferGeometry)) return false;
  if (geometry.boundingBox === null) {
    geometry.computeBoundingBox();
  }
  if (geometry.boundingBox === null || geometry.boundingBox.isEmpty()) return false;
  outBox.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
  if (mesh.isSkinnedMesh === true) {
    outBox.expandByScalar(SKINNED_MESH_ANIMATION_PADDING_M);
  }
  return true;
}

export function computeMetallicScreenScissorRect(
  scene: Scene,
  camera: Camera,
  targetWidth: number,
  targetHeight: number,
  maxRoughness: number,
  outRect: MetallicScissorRect,
): boolean {
  scratchViewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  scratchFrustum.setFromProjectionMatrix(scratchViewProjection, camera.coordinateSystem);

  let foundAny = false;
  let coverFullScreen = false;
  let minU = 1.0;
  let maxU = 0.0;
  let minV = 1.0;
  let maxV = 0.0;

  const visitObject = (node: Object3D): void => {
    if (!node.visible || coverFullScreen) return;
    if (node instanceof Mesh) {
      const meshLike = node as RenderableMeshLike;
      if (
        hasReflectiveMetallicMaterial(meshLike, maxRoughness) &&
        computeMeshWorldBounds(meshLike, scratchWorldBox) &&
        scratchFrustum.intersectsBox(scratchWorldBox)
      ) {
        foundAny = true;
        const bMin = scratchWorldBox.min;
        const bMax = scratchWorldBox.max;
        for (let corner = 0; corner < 8; corner++) {
          scratchCornerLocal.set(
            (corner & 1) !== 0 ? bMax.x : bMin.x,
            (corner & 2) !== 0 ? bMax.y : bMin.y,
            (corner & 4) !== 0 ? bMax.z : bMin.z,
          );
          scratchCornerClip
            .set(scratchCornerLocal.x, scratchCornerLocal.y, scratchCornerLocal.z, 1.0)
            .applyMatrix4(scratchViewProjection);
          if (scratchCornerClip.w <= NEAR_CLIP_PLANE_W_EPSILON) {
            coverFullScreen = true;
            return;
          }
          const invW = 1.0 / scratchCornerClip.w;
          const u = scratchCornerClip.x * invW * 0.5 + 0.5;
          const v = 0.5 - scratchCornerClip.y * invW * 0.5;
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
    }
    const children = node.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child) visitObject(child);
      if (coverFullScreen) return;
    }
  };

  visitObject(scene);
  if (!foundAny) return false;

  if (coverFullScreen) {
    outRect.x = 0;
    outRect.y = 0;
    outRect.width = targetWidth;
    outRect.height = targetHeight;
    return true;
  }

  const clampedMinU = Math.max(0.0, Math.min(1.0, minU));
  const clampedMaxU = Math.max(0.0, Math.min(1.0, maxU));
  const clampedMinV = Math.max(0.0, Math.min(1.0, minV));
  const clampedMaxV = Math.max(0.0, Math.min(1.0, maxV));
  if (clampedMaxU <= clampedMinU || clampedMaxV <= clampedMinV) {
    return false;
  }

  const x0 = Math.max(0, Math.floor(clampedMinU * targetWidth) - SCISSOR_PADDING_TEXELS);
  const y0 = Math.max(0, Math.floor(clampedMinV * targetHeight) - SCISSOR_PADDING_TEXELS);
  const x1 = Math.min(targetWidth, Math.ceil(clampedMaxU * targetWidth) + SCISSOR_PADDING_TEXELS);
  const y1 = Math.min(targetHeight, Math.ceil(clampedMaxV * targetHeight) + SCISSOR_PADDING_TEXELS);
  const width = x1 - x0;
  const height = y1 - y0;
  if (width <= 0 || height <= 0) {
    return false;
  }

  outRect.x = x0;
  outRect.y = y0;
  outRect.width = width;
  outRect.height = height;
  return true;
}

export class GatedMetallicSsrNode extends SSRNode {
  private readonly targetScene: Scene | null;
  private readonly readMaxRoughness: () => number;
  private readonly scissorRect: MetallicScissorRect = { x: 0, y: 0, width: 0, height: 0 };
  private hadActivePixels = false;
  private initializedClearTarget = false;

  constructor(
    colorNode: Node<'vec4'>,
    depthNode: TextureNode,
    normalNode: TextureNode<'vec3'>,
    options: {
      readonly stochastic: boolean;
      readonly metalnessNode: Node<'float'>;
      readonly roughnessNode: Node<'float'>;
      readonly reflectNonMetals: boolean;
      readonly camera: Camera;
      readonly scene: Scene | null;
      readonly readMaxRoughness: () => number;
    },
  ) {
    super(colorNode, depthNode, normalNode, {
      stochastic: options.stochastic,
      metalnessNode: options.metalnessNode,
      roughnessNode: options.roughnessNode,
      reflectNonMetals: options.reflectNonMetals,
      camera: options.camera,
    });
    this.targetScene = options.scene;
    this.readMaxRoughness = options.readMaxRoughness;
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null;
    if (!renderer || this.stochastic || !this.targetScene) {
      super.updateBefore(frame);
      return undefined;
    }

    const size = renderer.getDrawingBufferSize(scratchBufferSize);
    const targetWidth = Math.max(1, Math.round(this.resolutionScale * size.width));
    const targetHeight = Math.max(1, Math.round(this.resolutionScale * size.height));

    const hasVisibleMetallic = computeMetallicScreenScissorRect(
      this.targetScene,
      this.camera,
      targetWidth,
      targetHeight,
      this.readMaxRoughness(),
      this.scissorRect,
    );

    const ssrTarget = (this as SSRNode & { _ssrRenderTarget?: RenderTarget })._ssrRenderTarget;
    if (!hasVisibleMetallic) {
      if ((this.hadActivePixels || !this.initializedClearTarget) && ssrTarget) {
        savedClearRendererState = RendererUtils.resetRendererState(
          renderer,
          savedClearRendererState,
        );
        ssrTarget.scissorTest = false;
        renderer.setMRT(null);
        renderer.setClearColor(0x000000, 0);
        renderer.setRenderTarget(ssrTarget);
        renderer.clear(true, false, false);
        RendererUtils.restoreRendererState(renderer, savedClearRendererState);
        this.hadActivePixels = false;
        this.initializedClearTarget = true;
      }
      return undefined;
    }

    this.hadActivePixels = true;
    this.initializedClearTarget = true;

    this.setSize(size.width, size.height);
    if (ssrTarget) {
      const coverageRatio =
        (this.scissorRect.width * this.scissorRect.height) / (targetWidth * targetHeight);
      if (coverageRatio < FULLSCREEN_SCISSOR_COVERAGE_THRESHOLD) {
        ssrTarget.scissor.set(
          this.scissorRect.x,
          this.scissorRect.y,
          this.scissorRect.width,
          this.scissorRect.height,
        );
        ssrTarget.scissorTest = true;
      } else {
        ssrTarget.scissorTest = false;
      }
    }

    try {
      super.updateBefore(frame);
    } finally {
      if (ssrTarget) {
        ssrTarget.scissorTest = false;
      }
    }
    return undefined;
  }
}

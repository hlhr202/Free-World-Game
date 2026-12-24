import {
  Fn,
  If,
  abs,
  clamp,
  context,
  convertToTexture,
  dot,
  float,
  floor,
  getViewPosition,
  int,
  ivec2,
  max,
  min,
  mix,
  normalize,
  select,
  smoothstep,
  sqrt,
  texture,
  textureLoad,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  viewZToOrthographicDepth,
  viewZToPerspectiveDepth,
} from 'three/tsl';
import {
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Node,
  NodeMaterial,
  NodeUpdateType,
  OrthographicCamera,
  QuadMesh,
  RenderTarget,
  RendererUtils,
  TextureNode,
  Vector2,
  type Camera,
  type NodeBuilder,
  type NodeFrame,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import { RENDER_STAGES, tagRenderStageResource } from './render-stage-profiler';

const REC709_LUMA_WEIGHTS = [0.2126, 0.7152, 0.0722] as const;
const MAX_COMPRESSED_LUMA = 0.9995;
const MIN_DECOMPRESSION_DENOM = 0.0005;
const AABB_EXTENT_EPSILON = 1e-6;
const BASE_STATIONARY_CURRENT_WEIGHT = 0.22;
const MAX_MOTION_CURRENT_WEIGHT = 0.9;
const STATIONARY_VARIANCE_GAMMA = 1.35;
const MOTION_VARIANCE_GAMMA = 0.8;
const NEIGHBOR_OFFSETS_3X3 = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
] as const;

const drawingBufferSizeScratch = new Vector2();
const scratchPreviousViewProjection = new Matrix4();
let savedRendererState: RendererUtils.RendererState;

function encodePerceptualYCoCg(linearRgb: Node<'vec3'>): Node<'vec3'> {
  const positiveRgb = max(linearRgb, vec3(0.0));
  const luma = dot(
    positiveRgb,
    vec3(REC709_LUMA_WEIGHTS[0], REC709_LUMA_WEIGHTS[1], REC709_LUMA_WEIGHTS[2]),
  );
  const compressedRgb = positiveRgb.div(float(1.0).add(luma));
  const yChannel = compressedRgb.r
    .mul(0.25)
    .add(compressedRgb.g.mul(0.5))
    .add(compressedRgb.b.mul(0.25));
  const coChannel = compressedRgb.r.mul(0.5).sub(compressedRgb.b.mul(0.5));
  const cgChannel = compressedRgb.g
    .mul(0.5)
    .sub(compressedRgb.r.mul(0.25))
    .sub(compressedRgb.b.mul(0.25));
  return vec3(yChannel, coChannel, cgChannel);
}

function decodePerceptualYCoCg(yCoCg: Node<'vec3'>): Node<'vec3'> {
  const yMinusCg = yCoCg.x.sub(yCoCg.z);
  const compressedRgb = max(
    vec3(yMinusCg.add(yCoCg.y), yCoCg.x.add(yCoCg.z), yMinusCg.sub(yCoCg.y)),
    vec3(0.0),
  );
  const compressedLuma = min(
    dot(
      compressedRgb,
      vec3(REC709_LUMA_WEIGHTS[0], REC709_LUMA_WEIGHTS[1], REC709_LUMA_WEIGHTS[2]),
    ),
    float(MAX_COMPRESSED_LUMA),
  );
  return compressedRgb.div(max(float(1.0).sub(compressedLuma), float(MIN_DECOMPRESSION_DENOM)));
}

function clipHistoryYCoCgToAabb(
  historyYCoCg: Node<'vec3'>,
  boxMinYCoCg: Node<'vec3'>,
  boxMaxYCoCg: Node<'vec3'>,
): Node<'vec3'> {
  const boxCenter = boxMaxYCoCg.add(boxMinYCoCg).mul(0.5);
  const boxHalfExtent = max(boxMaxYCoCg.sub(boxMinYCoCg).mul(0.5), vec3(AABB_EXTENT_EPSILON));
  const offsetFromCenter = historyYCoCg.sub(boxCenter);
  const normalizedOffset = abs(offsetFromCenter.div(boxHalfExtent));
  const maxAxisRatio = max(normalizedOffset.x, max(normalizedOffset.y, normalizedOffset.z));
  return select(
    maxAxisRatio.greaterThan(1.0),
    boxCenter.add(offsetFromCenter.div(maxAxisRatio)),
    historyYCoCg,
  );
}

function blendWithLuminanceWeight(
  currentColor: Node<'vec4'>,
  historyColor: Node<'vec4'>,
  currentWeight: Node<'float'>,
): Node<'vec4'> {
  const lumaWeights = vec3(REC709_LUMA_WEIGHTS[0], REC709_LUMA_WEIGHTS[1], REC709_LUMA_WEIGHTS[2]);
  const currentLuma = dot(max(currentColor.rgb, vec3(0.0)), lumaWeights);
  const historyLuma = dot(max(historyColor.rgb, vec3(0.0)), lumaWeights);
  const weightedCurrent = currentWeight.div(float(1.0).add(currentLuma));
  const weightedHistory = float(1.0).sub(currentWeight).div(float(1.0).add(historyLuma));
  const weightSum = max(weightedCurrent.add(weightedHistory), float(1e-5));
  const blendedRgb = currentColor.rgb
    .mul(weightedCurrent)
    .add(historyColor.rgb.mul(weightedHistory))
    .div(weightSum);
  return vec4(blendedRgb, currentColor.a);
}

interface BeautyNodeCarrier {
  readonly isRTTNode?: boolean;
  readonly renderTarget?: RenderTarget;
  readonly passNode?: {
    readonly renderTarget?: RenderTarget;
  };
  readonly value?: Texture;
}

interface ExtendedNodeBuilder extends NodeBuilder {
  getNodeProperties(node: Node): Record<string, unknown>;
  getSharedContext(): Record<string, unknown>;
}

class StabilizedResolveTextureNode extends TextureNode {
  readonly isPassTextureNode = true as const;
  readonly passNode: StabilizedTraaNode;

  constructor(ownerNode: StabilizedTraaNode, targetTexture: Texture) {
    super(targetTexture);
    this.passNode = ownerNode;
    this.updateMatrix = false;
  }

  override setup(builder: NodeBuilder): Node | null | undefined {
    const properties = (builder as ExtendedNodeBuilder).getNodeProperties(this);
    properties['passNode'] = this.passNode;
    return super.setup(builder);
  }

  override clone(): this {
    return new StabilizedResolveTextureNode(this.passNode, this.value) as this;
  }
}

export class StabilizedTraaNode extends Node<'vec4'> {
  readonly isTRAANode = true as const;
  renderTarget: RenderTarget;

  beautyNode: TextureNode;
  depthNode: TextureNode;
  velocityNode: TextureNode;
  camera: Camera;

  depthThreshold = 0.0025;
  edgeDepthDiff = 0.0006;
  maxVelocityLength = 8.0;
  useSubpixelCorrection = false;

  private readonly resolutionUniform = uniform(new Vector2(1, 1));
  private readonly cameraNearFarUniform = uniform(new Vector2(0.1, 1000));
  private readonly cameraWorldMatrixInverseUniform = uniform(new Matrix4());
  private readonly currentCameraWorldMatrixUniform = uniform(new Matrix4());
  private readonly currentCameraProjectionMatrixInverseUniform = uniform(new Matrix4());
  private readonly previousCameraWorldMatrixUniform = uniform(new Matrix4());
  private readonly previousCameraProjectionMatrixInverseUniform = uniform(new Matrix4());
  private readonly previousViewProjectionMatrixUniform = uniform(new Matrix4());
  private readonly currentCameraWorldMatrix = new Matrix4();
  private readonly currentCameraWorldMatrixInverse = new Matrix4();
  private readonly currentCameraProjectionMatrix = new Matrix4();
  private readonly currentCameraProjectionMatrixInverse = new Matrix4();
  private hasPreviousCameraMatrices = false;
  private writeToTargetA = true;

  private readonly resolveTargetA: RenderTarget;
  private readonly resolveTargetB: RenderTarget;
  private readonly historyDepthTarget: RenderTarget;
  private readonly resolveMaterial: NodeMaterial;
  private readonly resolveQuadMesh: QuadMesh;
  private readonly outputTextureNode: TextureNode;
  private readonly historyColorNode: TextureNode;
  private readonly previousDepthNode: TextureNode;

  constructor(
    beautyNode: TextureNode,
    depthNode: TextureNode,
    velocityNode: TextureNode,
    camera: Camera,
  ) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.beautyNode = beautyNode;
    this.depthNode = depthNode;
    this.velocityNode = velocityNode;
    this.camera = camera;

    const historyDepthTexture = new DepthTexture(1, 1);
    historyDepthTexture.name = 'StabilizedTraaNode.historyDepth';
    this.historyDepthTarget = new RenderTarget(1, 1, {
      depthBuffer: false,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthTexture: historyDepthTexture,
    });

    const colorTargetOptions = {
      depthBuffer: false,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    };
    this.resolveTargetA = new RenderTarget(1, 1, colorTargetOptions);
    this.resolveTargetA.texture.name = 'StabilizedTraaNode.resolveColorA';
    this.resolveTargetB = new RenderTarget(1, 1, colorTargetOptions);
    this.resolveTargetB.texture.name = 'StabilizedTraaNode.resolveColorB';
    this.renderTarget = this.resolveTargetA;

    tagRenderStageResource(this.historyDepthTarget, RENDER_STAGES.traa);
    tagRenderStageResource(this.resolveTargetA, RENDER_STAGES.traa);
    tagRenderStageResource(this.resolveTargetB, RENDER_STAGES.traa);

    this.resolveMaterial = new NodeMaterial();
    this.resolveMaterial.name = 'StabilizedTraa.resolve';
    this.resolveQuadMesh = new QuadMesh(this.resolveMaterial);
    this.resolveQuadMesh.name = 'StabilizedTRAA';

    this.outputTextureNode = new StabilizedResolveTextureNode(this, this.resolveTargetA.texture);
    this.outputTextureNode.mergeable = false;
    this.historyColorNode = texture(this.resolveTargetB.texture);
    this.historyColorNode.mergeable = false;
    this.previousDepthNode = texture(historyDepthTexture);
  }

  getTextureNode(): TextureNode {
    return this.outputTextureNode;
  }

  setSize(width: number, height: number): void {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    this.historyDepthTarget.setSize(safeWidth, safeHeight);
    this.resolveTargetA.setSize(safeWidth, safeHeight);
    this.resolveTargetB.setSize(safeWidth, safeHeight);
    this.resolutionUniform.value.set(safeWidth, safeHeight);
  }

  private resolveBeautyTextureAndDimensions(renderer: WebGPURenderer): {
    readonly beautyTexture: Texture | null;
    readonly width: number;
    readonly height: number;
  } {
    const carrier = this.beautyNode as TextureNode & BeautyNodeCarrier;
    const target = carrier.isRTTNode ? carrier.renderTarget : carrier.passNode?.renderTarget;
    if (target?.texture && target.texture.width > 0 && target.texture.height > 0) {
      return {
        beautyTexture: target.texture,
        width: target.texture.width,
        height: target.texture.height,
      };
    }
    const directTexture = this.beautyNode.value;
    if (directTexture && directTexture.width > 0 && directTexture.height > 0) {
      return {
        beautyTexture: directTexture,
        width: directTexture.width,
        height: directTexture.height,
      };
    }
    const fallbackSize = renderer.getDrawingBufferSize(drawingBufferSizeScratch);
    return {
      beautyTexture: directTexture ?? null,
      width: Math.max(1, fallbackSize.width),
      height: Math.max(1, fallbackSize.height),
    };
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null;
    if (!renderer) return undefined;

    const nearPlane =
      'near' in this.camera && typeof this.camera.near === 'number' ? this.camera.near : 0.1;
    const farPlane =
      'far' in this.camera && typeof this.camera.far === 'number' ? this.camera.far : 2000;
    this.cameraNearFarUniform.value.set(nearPlane, farPlane);

    if (this.hasPreviousCameraMatrices) {
      this.previousCameraWorldMatrixUniform.value.copy(this.currentCameraWorldMatrix);
      this.previousCameraProjectionMatrixInverseUniform.value.copy(
        this.currentCameraProjectionMatrixInverse,
      );
      scratchPreviousViewProjection.multiplyMatrices(
        this.currentCameraProjectionMatrix,
        this.currentCameraWorldMatrixInverse,
      );
      this.previousViewProjectionMatrixUniform.value.copy(scratchPreviousViewProjection);
    } else {
      this.previousCameraWorldMatrixUniform.value.copy(this.camera.matrixWorld);
      this.previousCameraProjectionMatrixInverseUniform.value.copy(
        this.camera.projectionMatrixInverse,
      );
      scratchPreviousViewProjection.multiplyMatrices(
        this.camera.projectionMatrix,
        this.camera.matrixWorldInverse,
      );
      this.previousViewProjectionMatrixUniform.value.copy(scratchPreviousViewProjection);
      this.hasPreviousCameraMatrices = true;
    }

    this.currentCameraWorldMatrix.copy(this.camera.matrixWorld);
    this.currentCameraWorldMatrixInverse.copy(this.camera.matrixWorldInverse);
    this.currentCameraProjectionMatrix.copy(this.camera.projectionMatrix);
    this.currentCameraProjectionMatrixInverse.copy(this.camera.projectionMatrixInverse);
    this.cameraWorldMatrixInverseUniform.value.copy(this.camera.matrixWorldInverse);
    this.currentCameraWorldMatrixUniform.value.copy(this.camera.matrixWorld);
    this.currentCameraProjectionMatrixInverseUniform.value.copy(
      this.camera.projectionMatrixInverse,
    );

    const { beautyTexture, width, height } = this.resolveBeautyTextureAndDimensions(renderer);
    if (!beautyTexture) return undefined;

    savedRendererState = RendererUtils.resetRendererState(renderer, savedRendererState);

    const activeResolveTarget = this.writeToTargetA ? this.resolveTargetA : this.resolveTargetB;
    const historyColorTarget = this.writeToTargetA ? this.resolveTargetB : this.resolveTargetA;

    const dimensionsChanged =
      this.resolveTargetA.width !== width || this.resolveTargetA.height !== height;
    if (dimensionsChanged) {
      this.setSize(width, height);
      renderer.copyTextureToTexture(beautyTexture, historyColorTarget.texture);
    }

    this.historyColorNode.value = historyColorTarget.texture;
    renderer.setRenderTarget(activeResolveTarget);
    this.resolveQuadMesh.render(renderer);
    renderer.setRenderTarget(null);

    this.renderTarget = activeResolveTarget;
    this.outputTextureNode.value = activeResolveTarget.texture;
    this.writeToTargetA = !this.writeToTargetA;

    const drawingSize = renderer.getDrawingBufferSize(drawingBufferSizeScratch);
    const historyDepthTexture = this.historyDepthTarget.depthTexture;
    const currentDepthTexture = this.depthNode.value;
    if (
      historyDepthTexture &&
      currentDepthTexture &&
      this.historyDepthTarget.width === drawingSize.width &&
      this.historyDepthTarget.height === drawingSize.height
    ) {
      renderer.copyTextureToTexture(currentDepthTexture, historyDepthTexture);
    }

    RendererUtils.restoreRendererState(renderer, savedRendererState);
    return undefined;
  }

  override setup(builder: NodeBuilder): Node {
    this.depthNode.build(builder);
    this.velocityNode.build(builder);
    this.beautyNode.build(builder);

    const historyDepthTexture = this.historyDepthTarget.depthTexture;
    const sourceDepthTexture = this.depthNode.value;
    if (historyDepthTexture && sourceDepthTexture instanceof DepthTexture) {
      historyDepthTexture.format = sourceDepthTexture.format;
      historyDepthTexture.type = sourceDepthTexture.type;
    }

    const historyColorNode = this.historyColorNode;
    const isOrthographic = this.camera instanceof OrthographicCamera;
    const reversedDepthBuffer = Boolean(
      (builder.renderer as { readonly reversedDepthBuffer?: boolean }).reversedDepthBuffer,
    );

    const resolveTemporalColor = Fn((): Node<'vec4'> => {
      const uvNode = uv();
      const maxTexelCoord = max(this.resolutionUniform.sub(vec2(1.0)), vec2(0.0));
      const centerTexel = clamp(
        floor(uvNode.mul(this.resolutionUniform)),
        vec2(0.0),
        maxTexelCoord,
      );

      const closestDepth = float(2.0).toVar();
      const closestTexel = centerTexel.toVar();
      const farthestDepth = float(-1.0).toVar();

      for (let offsetX = -1; offsetX <= 1; offsetX++) {
        for (let offsetY = -1; offsetY <= 1; offsetY++) {
          const neighborTexel = clamp(
            centerTexel.add(vec2(offsetX, offsetY)),
            vec2(0.0),
            maxTexelCoord,
          );
          const rawDepth = textureLoad(this.depthNode, ivec2(neighborTexel), int(0)).r;
          const perspectiveDepth = reversedDepthBuffer ? float(1.0).sub(rawDepth) : rawDepth;
          If(perspectiveDepth.lessThan(closestDepth), () => {
            closestDepth.assign(perspectiveDepth);
            closestTexel.assign(neighborTexel);
          });
          If(perspectiveDepth.greaterThan(farthestDepth), () => {
            farthestDepth.assign(perspectiveDepth);
          });
        }
      }

      const centerRawDepth = textureLoad(this.depthNode, ivec2(centerTexel), int(0)).r;
      const centerDepthNormalized = reversedDepthBuffer
        ? float(1.0).sub(centerRawDepth)
        : centerRawDepth;
      const isSkyBackground = centerDepthNormalized.greaterThanEqual(0.99999);
      const closestVelocityNdc = textureLoad(this.velocityNode, ivec2(closestTexel), int(0)).xy;
      const geometryOffsetUv = closestVelocityNdc.mul(vec2(0.5, -0.5));

      const skyViewNear = getViewPosition(
        uvNode,
        float(0.0),
        this.currentCameraProjectionMatrixInverseUniform,
      );
      const skyViewMid = getViewPosition(
        uvNode,
        float(0.5),
        this.currentCameraProjectionMatrixInverseUniform,
      );
      const skyWorldDir = normalize(
        this.currentCameraWorldMatrixUniform.mul(vec4(skyViewMid.sub(skyViewNear), 0.0)).xyz,
      );
      const prevSkyClip = this.previousViewProjectionMatrixUniform.mul(vec4(skyWorldDir, 0.0));
      const hasValidSkyReprojection = prevSkyClip.w.greaterThan(0.0001);
      const prevSkyNdc = prevSkyClip.xy.div(max(prevSkyClip.w, float(0.0001)));
      const prevSkyUv = vec2(prevSkyNdc.x.mul(0.5).add(0.5), float(0.5).sub(prevSkyNdc.y.mul(0.5)));
      const skyOffsetUv = select(hasValidSkyReprojection, uvNode.sub(prevSkyUv), vec2(0.0));

      const offsetUv = select(isSkyBackground, skyOffsetUv, geometryOffsetUv);
      const historyUv = uvNode.sub(offsetUv);

      const clampedHistoryUv = clamp(historyUv, vec2(0.0), vec2(1.0));
      const historyTexel = clamp(
        floor(clampedHistoryUv.mul(this.resolutionUniform)),
        vec2(0.0),
        maxTexelCoord,
      );
      const rawPreviousDepth = textureLoad(this.previousDepthNode, ivec2(historyTexel), int(0)).r;
      const previousDepthNormalized = reversedDepthBuffer
        ? float(1.0).sub(rawPreviousDepth)
        : rawPreviousDepth;
      const previousViewPosition = getViewPosition(
        clampedHistoryUv,
        rawPreviousDepth,
        this.previousCameraProjectionMatrixInverseUniform,
      );
      const previousWorldPosition = this.previousCameraWorldMatrixUniform.mul(
        vec4(previousViewPosition, 1.0),
      ).xyz;
      const reprojectedCurrentViewZ = this.cameraWorldMatrixInverseUniform.mul(
        vec4(previousWorldPosition, 1.0),
      ).z;
      const reprojectedPreviousDepth = isOrthographic
        ? viewZToOrthographicDepth(
            reprojectedCurrentViewZ,
            this.cameraNearFarUniform.x,
            this.cameraNearFarUniform.y,
          )
        : viewZToPerspectiveDepth(
            reprojectedCurrentViewZ,
            this.cameraNearFarUniform.x,
            this.cameraNearFarUniform.y,
          );

      const isValidHistoryUv = historyUv
        .greaterThanEqual(vec2(0.0))
        .all()
        .and(historyUv.lessThanEqual(vec2(1.0)).all());
      const isDepthEdge = farthestDepth.sub(closestDepth).greaterThan(this.edgeDepthDiff);
      const isGeometryDisoccluded = closestDepth
        .sub(reprojectedPreviousDepth)
        .greaterThan(this.depthThreshold);
      const isSkyDisoccluded = previousDepthNormalized
        .lessThan(0.99999)
        .or(hasValidSkyReprojection.not());
      const isDisoccluded = select(isSkyBackground, isSkyDisoccluded, isGeometryDisoccluded);
      const hasValidHistory = isValidHistoryUv.and(
        select(isSkyBackground, isSkyDisoccluded.not(), isDepthEdge.or(isDisoccluded.not())),
      );

      const currentColor = max(textureLoad(this.beautyNode, ivec2(centerTexel), int(0)), vec4(0.0));
      const historyColor = max(historyColorNode.sample(clampedHistoryUv), vec4(0.0));

      const motionLengthPixels = offsetUv.mul(this.resolutionUniform).length();
      const motionFactor = clamp(
        motionLengthPixels.div(max(this.maxVelocityLength, 0.001)),
        0.0,
        1.0,
      );

      const currentYCoCg = encodePerceptualYCoCg(currentColor.rgb);
      const moment1YCoCg = currentYCoCg.toVar();
      const moment2YCoCg = currentYCoCg.mul(currentYCoCg).toVar();

      for (const [offsetX, offsetY] of NEIGHBOR_OFFSETS_3X3) {
        const neighborTexel = clamp(
          centerTexel.add(vec2(offsetX, offsetY)),
          vec2(0.0),
          maxTexelCoord,
        );
        const neighborColor = max(
          textureLoad(this.beautyNode, ivec2(neighborTexel), int(0)).rgb,
          vec3(0.0),
        );
        const neighborYCoCg = encodePerceptualYCoCg(neighborColor);
        moment1YCoCg.addAssign(neighborYCoCg);
        moment2YCoCg.addAssign(neighborYCoCg.mul(neighborYCoCg));
      }

      const sampleCount = float(NEIGHBOR_OFFSETS_3X3.length + 1);
      const meanYCoCg = moment1YCoCg.div(sampleCount);
      const varianceGamma = mix(
        float(STATIONARY_VARIANCE_GAMMA),
        float(MOTION_VARIANCE_GAMMA),
        motionFactor,
      );
      const stdDevYCoCg = sqrt(
        max(moment2YCoCg.div(sampleCount).sub(meanYCoCg.mul(meanYCoCg)), vec3(0.0)),
      ).mul(varianceGamma);

      const rawMinYCoCg = meanYCoCg.sub(stdDevYCoCg);
      const rawMaxYCoCg = meanYCoCg.add(stdDevYCoCg);
      const stationaryInclusion = float(1.0).sub(smoothstep(0.35, 2.5, motionLengthPixels));
      const boxMinYCoCg = mix(rawMinYCoCg, min(rawMinYCoCg, currentYCoCg), stationaryInclusion);
      const boxMaxYCoCg = mix(rawMaxYCoCg, max(rawMaxYCoCg, currentYCoCg), stationaryInclusion);

      const historyYCoCg = encodePerceptualYCoCg(historyColor.rgb);
      const clippedHistoryRgb = decodePerceptualYCoCg(
        clipHistoryYCoCgToAabb(historyYCoCg, boxMinYCoCg, boxMaxYCoCg),
      );
      const clippedHistoryColor = vec4(clippedHistoryRgb, currentColor.a);

      const responsiveCurrentWeight = mix(
        float(BASE_STATIONARY_CURRENT_WEIGHT),
        float(MAX_MOTION_CURRENT_WEIGHT),
        motionFactor,
      );
      const effectiveCurrentWeight = select(hasValidHistory, responsiveCurrentWeight, float(1.0));

      return blendWithLuminanceWeight(currentColor, clippedHistoryColor, effectiveCurrentWeight);
    });

    const sharedContext = (builder as ExtendedNodeBuilder).getSharedContext();
    this.resolveMaterial.contextNode = context(sharedContext);
    this.resolveMaterial.colorNode = resolveTemporalColor();

    return this.outputTextureNode;
  }

  override dispose(): void {
    super.dispose();
    this.historyDepthTarget.dispose();
    this.resolveTargetA.dispose();
    this.resolveTargetB.dispose();
    this.resolveMaterial.dispose();
  }
}

export function stabilizedTraa(
  beautyNode: Node<'vec4'>,
  depthNode: TextureNode,
  velocityNode: TextureNode,
  camera: Camera,
): StabilizedTraaNode {
  return new StabilizedTraaNode(convertToTexture(beautyNode), depthNode, velocityNode, camera);
}

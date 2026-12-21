import {
  Box3,
  DoubleSide,
  FrontSide,
  Mesh,
  MeshStandardNodeMaterial,
  RepeatWrapping,
  Vector3,
  type BufferGeometry,
  type Group,
  type InstancedMesh,
  type Matrix4,
  type Node,
  type NodeBuilder,
  type StorageBufferAttribute,
  type Texture,
  type UniformNode,
  type Vector4,
} from 'three/webgpu';
import * as tsl from 'three/tsl';

export interface RockInstanceMetadata {
  id: string;
  position: [number, number, number];
  yawRadians: number;
  scaleXZ: number;
  scaleY: number;
  variantIndex: number;
  boundingRadiusM: number;
  halfExtents: [number, number, number];
}

export interface SparseFoliageDiagnostics {
  loaded: boolean;
  foliageInstanceCount: number;
  rockInstanceCount: number;
  meshBatchCount: number;
  densityScale: number;
}

export interface PrototypeVariant {
  geometry: BufferGeometry;
  midGeometry: BufferGeometry | null;
  baseHalfExtents: [number, number, number];
  baseRadius: number;
  instancedMesh: InstancedMesh | null;
  farInstancedMesh: InstancedMesh | null;
  matrices: Matrix4[];
  positions: Vector3[];
}

export function extractFirstMeshGeometry(root: Group): BufferGeometry | null {
  let found: BufferGeometry | null = null;
  root.traverse((obj) => {
    if (!found && (obj as Mesh).isMesh && (obj as Mesh).geometry) found = (obj as Mesh).geometry;
  });
  return found;
}

export function buildSparsePrototypeVariants(
  scenes: Group[],
  midScenes?: Group[],
): PrototypeVariant[] {
  const [box, size] = [new Box3(), new Vector3()];
  return scenes.map((scene, idx) => {
    const src = extractFirstMeshGeometry(scene);
    const geometry = src ? src.clone() : new Mesh().geometry;
    const midSrc = midScenes?.[idx] ? extractFirstMeshGeometry(midScenes[idx]!) : null;
    const midGeometry = midSrc ? midSrc.clone() : null;
    geometry.computeBoundingBox();
    box.copy(
      geometry.boundingBox ?? new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1, 0.5)),
    );
    box.getSize(size);
    const [hx, hy, hz] = [
      Math.max(0.2, size.x * 0.5),
      Math.max(0.2, size.y * 0.5),
      Math.max(0.2, size.z * 0.5),
    ];
    return {
      geometry,
      midGeometry,
      baseHalfExtents: [hx, hy, hz],
      baseRadius: Math.hypot(hx, hy, hz),
      instancedMesh: null,
      farInstancedMesh: null,
      matrices: [],
      positions: [],
    };
  });
}

const {
  Fn,
  If,
  attribute,
  clamp,
  cos,
  dot,
  float,
  instanceIndex,
  max,
  mix,
  normalize,
  positionGeometry,
  positionLocal,
  positionPrevious,
  select,
  sin,
  smoothstep,
  sqrt,
  storage,
  texture,
  transformNormalByViewMatrix,
  uint,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} = tsl;

export class SparseFoliageNodeMaterial extends MeshStandardNodeMaterial {
  currDisplacementNode: Node<'vec3'> | null = null;
  prevDisplacementNode: Node<'vec3'> | null = null;
  previousWorldPositionNode: Node<'vec3'> | null = null;
  staticWorldPrevious = false;
  transmissionStrength = 0;
  bladeHeightNode: Node<'float'> | null = null;

  override setupPosition(builder: NodeBuilder): Node {
    const pos = super.setupPosition(builder);
    if ((builder as NodeBuilder & { needsPreviousData?: () => boolean }).needsPreviousData?.()) {
      if (this.previousWorldPositionNode) positionPrevious.assign(this.previousWorldPositionNode);
      else if (this.staticWorldPrevious) positionPrevious.assign(pos);
      else if (this.currDisplacementNode && this.prevDisplacementNode)
        positionPrevious.assign(
          (pos as Node<'vec3'>).sub(this.currDisplacementNode).add(this.prevDisplacementNode),
        );
      else if (this.prevDisplacementNode) positionPrevious.addAssign(this.prevDisplacementNode);
    }
    return pos;
  }

  override setupLightingModel() {
    const model = super.setupLightingModel() as unknown as {
      direct: (
        input: {
          lightDirection: Node<'vec3'>;
          lightColor: Node<'vec3'>;
          reflectedLight: { directDiffuse: Node<'vec3'>; directSpecular: Node<'vec3'> };
        },
        b: unknown,
      ) => void;
    };
    if (this.transmissionStrength <= 0) {
      return model as unknown as ReturnType<MeshStandardNodeMaterial['setupLightingModel']>;
    }
    const origDirect = model.direct.bind(model);
    const transStrength = this.transmissionStrength;
    const hNode = this.bladeHeightNode ?? float(0.6);
    model.direct = (input, b) => {
      origDirect(input, b);
      const nDotL = tsl.normalView.dot(input.lightDirection);
      const wrapBack = clamp(nDotL.negate().add(0.3), 0.0, 1.0);
      const viewDir = tsl.positionViewDirection.negate();
      const viewAlign = viewDir.dot(input.lightDirection).saturate();
      const scatter = wrapBack.mul(0.38).add(tsl.pow(viewAlign, 2.8).mul(0.88)).mul(hNode);
      const lum = dot(tsl.diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      const transTint = mix(vec3(lum), tsl.diffuseColor.rgb, 0.9).mul(vec3(1.22, 1.03, 0.52));
      const rawTrans = transTint
        .mul(transStrength / Math.PI)
        .mul(scatter)
        .mul(input.lightColor);
      const tLum = dot(rawTrans, vec3(0.2126, 0.7152, 0.0722));
      input.reflectedLight.directDiffuse.addAssign(rawTrans.div(float(1.0).add(tLum.mul(0.4))));

      const fresnel = tsl.pow(float(1.0).sub(tsl.normalView.dot(viewDir).abs().saturate()), 2.5);
      const halfVec = input.lightDirection.add(viewDir).normalize();
      const frontSpec = tsl
        .pow(max(0.0, tsl.normalView.dot(halfVec)), 24.0)
        .mul(max(0.0, nDotL))
        .mul(0.36);
      const backRim = fresnel.mul(tsl.pow(viewAlign, 4.2)).mul(0.68);
      const rawSheen = input.lightColor
        .mul(vec3(1.24, 0.92, 0.36))
        .mul(frontSpec.add(backRim))
        .mul(hNode);
      const sLum = dot(rawSheen, vec3(0.2126, 0.7152, 0.0722));
      input.reflectedLight.directSpecular.addAssign(rawSheen.div(float(1.0).add(sLum.mul(0.36))));
    };
    return model as unknown as ReturnType<MeshStandardNodeMaterial['setupLightingModel']>;
  }
}

export function createStaticRockMaterial(
  diffTex: Texture,
  norTex: Texture,
  roughTex: Texture,
): SparseFoliageNodeMaterial {
  for (const t of [diffTex, norTex, roughTex]) {
    t.flipY = false;
    t.wrapS = t.wrapT = RepeatWrapping;
    t.needsUpdate = true;
  }
  const mat = new SparseFoliageNodeMaterial({
    side: FrontSide,
    metalness: 0.0,
    map: diffTex,
    normalMap: norTex,
    roughnessMap: roughTex,
    roughness: 1.0,
  });
  mat.aoNode = mix(float(0.56), float(1.0), smoothstep(-0.08, 0.28, positionGeometry.y));
  mat.staticWorldPrevious = true;
  return mat;
}

export function createWindSparseFoliageMaterial(
  albedoTex: Texture,
  normRoughTex: Texture,
  windScale: number,
  uWind: UniformNode<'vec4', Vector4>,
  uTime: UniformNode<'float', number>,
  uPrevTime: UniformNode<'float', number>,
): SparseFoliageNodeMaterial {
  const mat = new SparseFoliageNodeMaterial({
    side: DoubleSide,
    metalness: 0.0,
    normalMap: normRoughTex,
  });

  const texUv = uv();
  const alb = texture(albedoTex, texUv);
  const nr = texture(normRoughTex, texUv);
  const bladeHeight = float(1.0).sub(clamp(texUv.y, 0.0, 1.0));

  const lum = dot(alb.rgb, vec3(0.2126, 0.7152, 0.0722));
  const calibrated = mix(vec3(lum), alb.rgb, 0.96).mul(vec3(0.98, 1.05, 0.88));
  const rootTip = mix(0.84, 1.12, bladeHeight);
  mat.colorNode = vec4(calibrated.mul(rootTip), alb.a);
  mat.roughnessNode = clamp(nr.a, 0.38, 0.9);
  mat.aoNode = mix(0.46, 1.0, smoothstep(0.0, 0.42, bladeHeight));
  mat.maskNode = alb.a.greaterThanEqual(0.38);
  mat.transmissionStrength = 0.5;
  mat.bladeHeightNode = bladeHeight;

  const evalWindDisp = (timeNode: Node<'float'>, worldXZ: Node<'vec2'>) => {
    const groundWind = attribute('_ground_wind', 'vec4');
    const bend = clamp(groundWind.x, 0.0, 1.0).mul(clamp(positionGeometry.y.mul(2.0), 0.0, 1.0));
    const phase = dot(worldXZ, uWind.xy)
      .mul(0.55)
      .add(groundWind.z.mul(Math.PI * 2));
    const sway = sin(timeNode.mul(uWind.w).add(phase)).mul(uWind.z).mul(windScale).mul(bend);
    return vec3(uWind.x.mul(sway), float(0.0), uWind.y.mul(sway));
  };

  const currDisp = Fn(() => evalWindDisp(uTime, positionLocal.xz))();
  mat.positionNode = Fn(() => positionLocal.add(currDisp))();
  mat.currDisplacementNode = currDisp;
  mat.prevDisplacementNode = Fn(() => evalWindDisp(uPrevTime, positionLocal.xz))();
  return mat;
}

export function createWildflowerClusterMaterial(
  albedoTex: Texture,
  normRoughTex: Texture,
  instanceAttr: StorageBufferAttribute,
  ringTag: number,
  uWind: UniformNode<'vec4', Vector4>,
  uTime: UniformNode<'float', number>,
  uPrevTime: UniformNode<'float', number>,
  uFocusTrack?: UniformNode<'vec4', Vector4>,
  directCount?: { storage: StorageBufferAttribute; index: number },
): SparseFoliageNodeMaterial {
  albedoTex.wrapS = albedoTex.wrapT = RepeatWrapping;
  normRoughTex.wrapS = normRoughTex.wrapT = RepeatWrapping;
  const mat = new SparseFoliageNodeMaterial({ side: DoubleSide, metalness: 0.0 });
  const instBuf = storage<'vec4'>(instanceAttr, 'vec4', instanceAttr.count).toReadOnly();
  const countBuf = directCount
    ? storage<'uint'>(directCount.storage, 'uint', directCount.storage.count).toReadOnly()
    : null;
  const countIdx = directCount?.index ?? 0;

  const vUv = varying(vec2(0, 0), `vWfUv_${ringTag}`);
  const vPal = varying(float(0), `vWfPal_${ringTag}`);
  const vTint = varying(float(1), `vWfTint_${ringTag}`);
  const vHgt = varying(float(0), `vWfHgt_${ringTag}`);
  const vWN = varying(vec3(0, 1, 0), `vWfN_${ringTag}`);

  const evalWorldPos = (timeNode: Node<'float'>, srcPos: Node<'vec3'>, writeVaryings: boolean) => {
    const base = instanceIndex.mul(2);
    const d0 = instBuf.element(base);
    const d1 = instBuf.element(base.add(1));
    const meta = attribute('aFlowerMeta', 'vec4');
    const [wx, wy, wz, yaw] = [d0.x, d0.y, d0.z, d0.w];
    const [sXZ, sY, palette, seedPhase] = [d1.x, d1.y, d1.z, d1.w];
    // In LOD 1 (19..44m), smoothly tuck secondary companion stems (slots 1 & 3, meta.z >= 1.5) down to 0 before 44m handoff to 2-stem LOD 2
    let stemFade: Node<'float'> = float(1.0);
    if (ringTag === 1 && uFocusTrack) {
      const fXZ = writeVaryings ? uFocusTrack.xy : uFocusTrack.zw;
      const fDist = tsl.length(vec2(wx, wz).sub(fXZ));
      stemFade = select(
        meta.z.greaterThanEqual(1.5),
        float(1.0).sub(smoothstep(35.5, 44.0, fDist)),
        float(1.0),
      );
    }
    const [cy, sy] = [cos(yaw), sin(yaw)];
    const lx = srcPos.x.mul(sXZ).mul(stemFade);
    const ly = srcPos.y.mul(sY).mul(stemFade);
    const lz = srcPos.z.mul(sXZ).mul(stemFade);
    const rx = lx.mul(cy).add(lz.mul(sy));
    const rz = lz.mul(cy).sub(lx.mul(sy));
    const phase = wx.mul(uWind.x).add(wz.mul(uWind.y)).mul(0.48).add(seedPhase).add(meta.y);
    const gust = float(0.75).add(sin(timeNode.mul(0.7).add(seedPhase)).mul(0.28));
    const sway = sin(timeNode.mul(uWind.w).add(phase))
      .mul(uWind.z)
      .mul(0.36)
      .mul(gust)
      .mul(meta.x)
      .mul(stemFade);
    if (writeVaryings) {
      vUv.assign(uv());
      vPal.assign(tsl.fract(palette.add(tsl.fract(meta.z).mul(0.08))));
      vTint.assign(mix(float(0.9), float(1.12), tsl.fract(seedPhase.mul(0.3183))));
      vHgt.assign(meta.w);
      const ln = tsl.normalLocal;
      const wnx = ln.x.mul(cy).add(ln.z.mul(sy));
      const wnz = ln.z.mul(cy).sub(ln.x.mul(sy));
      vWN.assign(normalize(vec3(wnx, ln.y.add(meta.w.mul(0.55)), wnz)));
    }
    return vec3(
      wx.add(rx).add(uWind.x.mul(sway)),
      wy.add(ly).sub(sway.abs().mul(0.12)),
      wz.add(rz).add(uWind.y.mul(sway)),
    );
  };

  const evalGuardedPos = (timeNode: Node<'float'>, srcPos: Node<'vec3'>, writeVaryings: boolean) =>
    Fn((): Node<'vec3'> => {
      if (!countBuf) return evalWorldPos(timeNode, srcPos, writeVaryings);
      const outPos = vec3(0.0, -10000.0, 0.0).toVar();
      If(instanceIndex.lessThan(countBuf.element(uint(countIdx))), () => {
        outPos.assign(evalWorldPos(timeNode, srcPos, writeVaryings));
      });
      return outPos;
    })();

  mat.positionNode = evalGuardedPos(uTime, positionLocal, true);
  mat.previousWorldPositionNode = evalGuardedPos(uPrevTime, positionGeometry, false);

  const alb = texture(albedoTex, vUv);
  const nr = texture(normRoughTex, vUv);
  // Isolate flower petals (R >= G, upper crown) from green stem/leaf texels (G > max(R,B))
  const greenExcess = alb.g.sub(max(alb.r, alb.b));
  const petalByTex = float(1.0).sub(smoothstep(-0.015, 0.065, greenExcess));
  const petalMask = petalByTex.mul(smoothstep(0.42, 0.62, vHgt));

  const leafLum = dot(alb.rgb, vec3(0.2126, 0.7152, 0.0722));
  const stemLeafCol = mix(vec3(leafLum), alb.rgb, 0.9)
    .mul(vec3(0.86, 0.98, 0.78))
    .mul(mix(0.76, 1.06, vHgt));

  const petalLum = clamp(dot(alb.rgb, vec3(0.38, 0.5, 0.12)), 0.08, 1.0);
  const petalTone = mix(float(0.62), float(1.18), sqrt(petalLum));
  const throatMask = clamp(alb.r.sub(alb.g).mul(2.8), 0.0, 0.85);

  const palGold = vec3(1.16, 0.8, 0.06).mul(petalTone);
  const palIvory = mix(vec3(1.04, 1.0, 0.9).mul(petalTone), vec3(1.08, 0.72, 0.08), throatMask);
  const palViolet = mix(
    vec3(0.42, 0.32, 1.08).mul(petalTone),
    vec3(1.0, 0.82, 0.22),
    throatMask.mul(0.75),
  );
  const palCoral = mix(
    vec3(1.14, 0.34, 0.13).mul(petalTone),
    vec3(1.06, 0.78, 0.12),
    throatMask.mul(0.65),
  );
  const blossomCol = select(
    vPal.lessThan(0.3),
    palGold,
    select(vPal.lessThan(0.56), palIvory, select(vPal.lessThan(0.8), palViolet, palCoral)),
  ).mul(vTint);

  const finalRgb = mix(stemLeafCol, blossomCol, petalMask);
  const worldN = normalize(mix(vWN, vec3(0, 1, 0), petalMask.mul(0.42)));
  const viewN = transformNormalByViewMatrix(worldN, tsl.cameraViewMatrix);
  // Derivative mip-coverage boost + Kaplanyan normal-variance specular AA prevents sub-pixel petal shimmer under TRAA jitter
  const uvFw = max(tsl.fwidth(vUv.x), tsl.fwidth(vUv.y));
  const mipAlpha = alb.a.mul(float(1.0).add(clamp(uvFw.mul(10.0), 0.0, 0.72)));
  const [nDx, nDy] = [tsl.dFdx(viewN), tsl.dFdy(viewN)];
  const nVar = tsl.min(float(0.28), dot(nDx, nDx).add(dot(nDy, nDy))).mul(0.85);
  const baseRough = mix(clamp(nr.a, 0.48, 0.9), float(0.44), petalMask);
  mat.colorNode = vec4(finalRgb, alb.a);
  mat.normalNode = viewN;
  mat.roughnessNode = sqrt(clamp(baseRough.mul(baseRough).add(nVar), 0.28, 0.96));
  mat.aoNode = mix(float(0.52), float(1.0), smoothstep(0.05, 0.55, vHgt));
  mat.maskNode = mipAlpha.greaterThanEqual(0.28);
  mat.transmissionStrength = 0.58;
  mat.bladeHeightNode = mix(vHgt.mul(0.55), float(1.0), petalMask);
  return mat;
}

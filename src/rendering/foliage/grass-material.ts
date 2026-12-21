import {
  DoubleSide,
  MeshStandardNodeMaterial,
  StorageBufferAttribute,
  Vector4,
  type Node,
  type NodeBuilder,
} from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { GrassTemplateBank } from './meadow-tuft-geo';

export type CloudShadowNodeInput =
  | Node<'float'>
  | ((worldPos: Node<'vec3'>) => Node<'float'>)
  | null;

export interface ActorContactProvider {
  /** Writes up to 4 actor spheres `(x, y, z, radius)` into `out` (length >= 16) and returns active count (0..4). */
  writeContacts(out: Float32Array): number;
}

export interface GrassSharedUniformState {
  /** `(dirX, dirZ, windAmp, freqRadPerSec)` */
  wind: Vector4;
  /** `(timeSec, gustStrength, rootTintScale, tipTintScale)` */
  params: Vector4;
  /** `(prevTimeSec, hasPrev, focusX, focusZ)` */
  motion: Vector4;
  /** `(prevFocusX, prevFocusZ, 0, 0)` */
  focusPrev: Vector4;
  /** Up to 4 actor spheres `(x, y, z, radius)` */
  contacts: [Vector4, Vector4, Vector4, Vector4];
}

export function createGrassSharedUniformState(): GrassSharedUniformState {
  const rad = (38 * Math.PI) / 180;
  return {
    wind: new Vector4(Math.cos(rad), Math.sin(rad), 0.42, 0.16 * Math.PI * 2),
    params: new Vector4(0, 0.18, 0.44, 1.12),
    motion: new Vector4(0, 0, 0, 0),
    focusPrev: new Vector4(0, 0, 0, 0),
    contacts: [
      new Vector4(0, 0, 0, 0),
      new Vector4(0, 0, 0, 0),
      new Vector4(0, 0, 0, 0),
      new Vector4(0, 0, 0, 0),
    ],
  };
}

export interface GrassMaterialOptions {
  templateBank: GrassTemplateBank;
  instanceStorage: StorageBufferAttribute;
  sharedState?: GrassSharedUniformState;
  diffuseTransmission?: number;
  activeCountStorage?: StorageBufferAttribute;
  activeCountIndex?: number;
}

export interface GrassMaterialHandle {
  material: MeshStandardNodeMaterial;
  sharedState: GrassSharedUniformState;
  setContactProvider: (provider: ActorContactProvider | null) => void;
  setCloudShadowNode: (nodeOrFn: CloudShadowNodeInput) => void;
  setWind: (
    directionDeg: number,
    strength: number,
    gustStrength: number,
    frequencyHz: number,
  ) => void;
  update: (elapsedSec: number, focusX?: number, focusZ?: number) => void;
  dispose: () => void;
}

type N2 = Node<'vec2'>;
type N3 = Node<'vec3'>;
type N4 = Node<'vec4'>;
type NF = Node<'float'>;

const {
  Fn,
  If,
  abs,
  clamp,
  dot,
  faceDirection,
  float,
  floor,
  fract,
  fwidth,
  instanceIndex,
  inverseSqrt,
  max,
  mix,
  pow,
  select,
  smoothstep,
  sqrt,
  storage,
  transformNormalToView,
  uint,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
} = tsl;

class GrassLeafStandardMaterial extends MeshStandardNodeMaterial {
  readonly transmissionStrength: number;
  previousPositionNode: N3 | null = null;
  bladeHeightNode: NF | null = null;

  constructor(transmissionStrength: number) {
    super({
      side: DoubleSide,
      metalness: 0.0,
      roughness: 0.68,
    });
    this.transmissionStrength = transmissionStrength;
  }

  override setupPosition(builder: NodeBuilder): Node {
    const pos = super.setupPosition(builder);
    if ((builder as NodeBuilder & { needsPreviousData?: () => boolean }).needsPreviousData?.()) {
      tsl.positionPrevious.assign(this.previousPositionNode ?? pos);
    }
    return pos;
  }

  override setupLightingModel() {
    const model = super.setupLightingModel() as unknown as {
      direct: (
        input: {
          lightDirection: N3;
          lightColor: N3;
          reflectedLight: { directDiffuse: N3; directSpecular: N3 };
        },
        b: unknown,
      ) => void;
    };
    const origDirect = model.direct.bind(model);
    const transStrength = this.transmissionStrength;
    const hNode = this.bladeHeightNode ?? float(0.65);
    model.direct = (input, b) => {
      origDirect(input, b);
      // Warm golden thin-blade translucency + directional sun-aligned tip highlight for glowing sunlit meadow waves
      const nDotL = tsl.normalView.dot(input.lightDirection);
      const wrapBack = clamp(nDotL.negate().add(0.3), 0.0, 1.0);
      const viewDir = tsl.positionViewDirection.negate();
      const viewAlign = viewDir.dot(input.lightDirection).saturate();
      const tipMask = smoothstep(0.16, 0.96, hNode);
      const scatter = wrapBack
        .mul(0.34)
        .add(pow(viewAlign, 2.8).mul(0.94))
        .mul(mix(float(0.2), float(1.24), tipMask));
      const lum = dot(tsl.diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      const transBase = mix(vec3(lum), tsl.diffuseColor.rgb, 0.9).mul(vec3(1.26, 1.0, 0.38));
      const rawTrans = transBase
        .mul(transStrength / Math.PI)
        .mul(scatter)
        .mul(input.lightColor);
      const tLum = dot(rawTrans, vec3(0.2126, 0.7152, 0.0722));
      input.reflectedLight.directDiffuse.addAssign(rawTrans.div(float(1.0).add(tLum.mul(0.38))));

      const halfVec = input.lightDirection.add(viewDir).normalize();
      const frontSpec = pow(max(0.0, tsl.normalView.dot(halfVec)), 20.0)
        .mul(max(0.0, nDotL))
        .mul(0.34);
      const rimGrazing = pow(float(1.0).sub(tsl.normalView.dot(viewDir).abs().saturate()), 2.2)
        .mul(pow(viewAlign, 3.0))
        .mul(0.68);
      const tipHighlight = smoothstep(0.28, 1.0, hNode);
      const rawSpec = input.lightColor
        .mul(vec3(1.28, 0.92, 0.32))
        .mul(frontSpec.add(rimGrazing))
        .mul(tipHighlight);
      const sLum = dot(rawSpec, vec3(0.2126, 0.7152, 0.0722));
      input.reflectedLight.directSpecular.addAssign(rawSpec.div(float(1.0).add(sLum.mul(0.34))));
    };
    return model as unknown as ReturnType<MeshStandardNodeMaterial['setupLightingModel']>;
  }
}

export function createGrassMaterial(options: GrassMaterialOptions): GrassMaterialHandle {
  const sharedState = options.sharedState ?? createGrassSharedUniformState();
  const transmissionStrength = options.diffuseTransmission ?? 0.54;

  const uWind = uniform(sharedState.wind);
  const uParams = uniform(sharedState.params);
  const uMotion = uniform(sharedState.motion);
  const uFocusPrev = uniform(sharedState.focusPrev);
  const lodIdx = options.templateBank.lod;
  const uContact0 = uniform(sharedState.contacts[0]);
  const uContact1 = uniform(sharedState.contacts[1]);
  const uContact2 = uniform(sharedState.contacts[2]);
  const uContact3 = uniform(sharedState.contacts[3]);

  const templateBuf = storage(
    options.templateBank.templateStorage,
    'vec4',
    options.templateBank.templateStorage.count,
  ).toReadOnly();

  const instanceBuf = storage(
    options.instanceStorage,
    'vec4',
    options.instanceStorage.count,
  ).toReadOnly();
  const activeCountBuf =
    options.activeCountStorage !== undefined && options.activeCountIndex !== undefined
      ? storage(options.activeCountStorage, 'uint', options.activeCountStorage.count).toReadOnly()
      : null;
  const activeCountIdx = options.activeCountIndex ?? 0;

  const vertexCount = options.templateBank.vertexCount;

  const fastWindWave = Fn(([radians]: [NF]): NF => {
    const pi = Math.PI;
    const wrapped = fract(radians.div(pi * 2).add(0.5))
      .mul(pi * 2)
      .sub(pi);
    const wave = float(4.0 / pi)
      .mul(wrapped)
      .sub(
        float(4.0 / (pi * pi))
          .mul(wrapped)
          .mul(abs(wrapped)),
      );
    return float(0.225)
      .mul(wave.mul(abs(wave)).sub(wave))
      .add(wave);
  });

  const evalContact = Fn(([p, c]: [N3, N4]): N2 => {
    const bend = vec2(0.0).toVar();
    If(c.w.greaterThan(0.0).and(abs(p.y.sub(c.y)).lessThan(1.5)), () => {
      const delta = p.xz.sub(c.xz);
      const d2 = dot(delta, delta);
      If(d2.lessThan(c.w.mul(c.w)), () => {
        const falloff = float(1.0).sub(smoothstep(0.0, c.w, sqrt(d2)));
        const core = c.w.mul(0.18);
        bend.assign(delta.mul(falloff.mul(0.22).mul(inverseSqrt(d2.add(core.mul(core))))));
      });
    });
    return bend;
  });

  const rotateLeafVector = Fn(([v, axisSin, cosine]: [N3, N3, NF]): N3 => {
    const turn = tsl.cross(axisSin, v);
    return v.add(turn).add(tsl.cross(axisSin, turn).div(float(1.0).add(cosine)));
  });

  const vColor = varying(vec3(0.15, 0.28, 0.08), 'vGrassColor');
  const vUv = varying(vec2(0.5, 0.5), 'vGrassUv');
  const vWorldNormal = varying(vec3(0, 1, 0), 'vGrassWorldNormal');
  const vFarSmooth = varying(float(0.0), 'vGrassFarSmooth');

  const computeGrassVertex = (timeNode: NF, writeVaryings: boolean): N3 => {
    const instBase = instanceIndex.mul(4);
    const rowX = instanceBuf.element(instBase);
    const rowY = instanceBuf.element(instBase.add(1));
    const rowZ = instanceBuf.element(instBase.add(2));
    const meta = instanceBuf.element(instBase.add(3));

    const variant = uint(floor(meta.w));
    const tplBase = variant.mul(vertexCount).add(vertexIndex).mul(5);
    const tpl0 = templateBuf.element(tplBase);
    const tpl1 = templateBuf.element(tplBase.add(1));
    const tpl2 = templateBuf.element(tplBase.add(2));
    const tpl3 = templateBuf.element(tplBase.add(3));
    const tpl4 = templateBuf.element(tplBase.add(4));

    const tuftRoot = vec3(rowX.w, rowY.w, rowZ.w);
    const focusXZ = writeVaryings ? uMotion.zw : uFocusPrev.xy;
    const focusDist = tsl.length(tuftRoot.xz.sub(focusXZ));
    // Smoothly collapse dropping blade tier to 0 at LOD handoff radii (21m for LOD0->1, 54m for LOD1->2)
    const bladeFade =
      lodIdx === 0
        ? select(
            tpl1.w.greaterThan(1.5),
            float(1.0).sub(smoothstep(15.0, 21.0, focusDist)),
            float(1.0),
          )
        : lodIdx === 1
          ? select(
              tpl1.w.greaterThan(0.5),
              float(1.0).sub(smoothstep(43.0, 54.0, focusDist)),
              float(1.0),
            )
          : float(1.0);

    const p4 = vec4(tpl0.xyz.mul(bladeFade), 1.0);
    const restWorld = vec3(dot(rowX, p4), dot(rowY, p4), dot(rowZ, p4));

    const dir = uWind.xy;
    const phase = dot(tuftRoot.xz, dir).mul(0.47).add(tpl2.w.mul(0.42));
    const wPrimary = fastWindWave(timeNode.mul(uWind.w).add(phase));
    const wGust = fastWindWave(timeNode.mul(uWind.w.mul(1.73)).add(phase.mul(0.61)).add(1.37));
    const windAmp = uWind.z.mul(wPrimary).add(uParams.y.mul(wGust));

    const rawContact = evalContact(tuftRoot, uContact0)
      .add(evalContact(tuftRoot, uContact1))
      .add(evalContact(tuftRoot, uContact2))
      .add(evalContact(tuftRoot, uContact3));
    const cLen2 = dot(rawContact, rawContact);
    const contactBend = select(
      cLen2.greaterThan(0.24 * 0.24),
      rawContact.mul(float(0.24).mul(inverseSqrt(cLen2))),
      rawContact,
    );
    const force = dir.mul(windAmp).add(contactBend);

    const radialLocal = tpl3.xyz.mul(bladeFade);
    const reachLocal = tpl4.xyz.mul(bladeFade);
    const radial = vec3(
      dot(rowX.xyz, radialLocal),
      dot(rowY.xyz, radialLocal),
      dot(rowZ.xyz, radialLocal),
    );
    const reach = vec3(
      dot(rowX.xyz, reachLocal),
      dot(rowY.xyz, reachLocal),
      dot(rowZ.xyz, reachLocal),
    );

    const response = tpl3.w;
    const r2 = dot(radial, radial);
    const reach2 = max(dot(reach, reach).mul(0.95 * 0.95), 1e-6);
    const invSum = float(1.0).div(reach2.add(r2));
    const gain = response.mul(float(0.6).add(r2.mul(0.24).mul(invSum)));
    const axis = vec3(force.y, 0.0, force.x.negate());
    const force2 = dot(force, force);
    const invLen = inverseSqrt(reach2.add(force2.mul(gain).mul(gain)));
    const cosine = sqrt(reach2).mul(invLen);
    const sineAxis = axis.mul(gain.mul(invLen));
    const disp = rotateLeafVector(radial, sineAxis, cosine).sub(radial);

    if (writeVaryings) {
      const sn = tpl1.xyz;
      const ny = sn.y.sub(meta.y.mul(sn.x).add(meta.z.mul(sn.z))).mul(meta.x);
      const localN = vec3(sn.x.sub(meta.y.mul(ny)), ny, sn.z.sub(meta.z.mul(ny)));
      const restNormal = tsl.normalize(
        vec3(dot(rowX.xyz, localN), dot(rowY.xyz, localN), dot(rowZ.xyz, localN)),
      );
      const gradScale = float(0.48)
        .mul(response)
        .mul(reach2)
        .mul(invSum)
        .mul(invSum)
        .mul(cosine)
        .mul(invLen);
      const tangentVel = tsl.cross(axis, radial);
      const preN = restNormal.sub(radial.mul(gradScale.mul(dot(restNormal, tangentVel))));
      const rotN = tsl.normalize(rotateLeafVector(preN, sineAxis, cosine));
      const tint01 = fract(meta.w);
      const tint = mix(vec3(0.82, 0.88, 0.76), vec3(1.18, 1.12, 0.9), tint01);

      vColor.assign(tpl2.rgb.mul(tint));
      vUv.assign(vec2(tpl0.w, tpl4.w));
      vWorldNormal.assign(rotN);
      const camDist = tsl.length(tuftRoot.sub(tsl.cameraPosition));
      vFarSmooth.assign(smoothstep(16.0, 66.0, camDist).mul(0.72));
    }

    return restWorld.add(disp);
  };

  const evalGrassPos = (timeNode: NF, writeVaryings: boolean) =>
    Fn((): N3 => {
      if (!activeCountBuf) return computeGrassVertex(timeNode, writeVaryings);
      const outPos = vec3(0.0, -10000.0, 0.0).toVar();
      If(instanceIndex.lessThan(activeCountBuf.element(uint(activeCountIdx))), () => {
        outPos.assign(computeGrassVertex(timeNode, writeVaryings));
      });
      return outPos;
    });

  const evalFragmentColor = Fn((): N4 => {
    const lateral = vUv.x;
    const bladeHeight = clamp(vUv.y, 0.0, 1.0);
    const footprint = fwidth(lateral);
    const fibreVis = float(1.0).sub(smoothstep(0.04, 0.12, footprint));
    const phase = lateral.mul(5.0).add(bladeHeight.mul(bladeHeight.oneMinus()).mul(0.6));
    const vein = float(1.0).sub(abs(fract(phase).mul(2.0).sub(1.0)));
    const rib = float(1.0).sub(smoothstep(0.015, max(0.055, footprint), abs(lateral.sub(0.5))));
    const fibre = vein.sub(0.5).mul(0.1).add(rib.mul(0.07)).mul(fibreVis);

    const rootTipTint = mix(uParams.z, uParams.w, bladeHeight);
    // Match grass blade value & botanical chroma closely with tree leaves (rich grounded green without pale gray or neon lime)
    const baseLum = dot(vColor, vec3(0.2126, 0.7152, 0.0722));
    const calColor = mix(vec3(baseLum), vColor, 0.9).mul(vec3(0.82, 0.88, 0.78));
    const tipChroma = mix(vec3(0.9, 0.94, 0.88), vec3(1.0, 1.06, 0.86), bladeHeight);
    const rgb = calColor.mul(rootTipTint).mul(tipChroma).mul(float(1.0).add(fibre));
    return vec4(rgb, 1.0);
  });

  const evalShadingViewNormal = Fn((): N3 => {
    // Flip only horizontal (x, z) across DoubleSide backfaces so vertical sky-facing +Y never inverts underground into dark streaks,
    // and smoothly converge mid/far blades toward a velvety meadow canopy normal.
    const horizFlip = vec3(
      vWorldNormal.x.mul(faceDirection),
      abs(vWorldNormal.y).mul(0.68).add(0.42),
      vWorldNormal.z.mul(faceDirection),
    );
    const worldN = tsl.normalize(mix(tsl.normalize(horizFlip), vec3(0.0, 1.0, 0.0), vFarSmooth));
    return transformNormalToView(worldN).normalize();
  });

  const evalRoughness = Fn((): NF => {
    const lateral = vUv.x;
    const bladeHeight = clamp(vUv.y, 0.0, 1.0);
    const footprint = fwidth(lateral);
    const fibreVis = float(1.0).sub(smoothstep(0.04, 0.12, footprint));
    const phase = lateral.mul(5.0).add(bladeHeight.mul(bladeHeight.oneMinus()).mul(0.6));
    const vein = float(1.0).sub(abs(fract(phase).mul(2.0).sub(1.0)));
    const rib = float(1.0).sub(smoothstep(0.015, max(0.055, footprint), abs(lateral.sub(0.5))));
    const fibre = vein.sub(0.5).mul(0.1).add(rib.mul(0.07)).mul(fibreVis);
    const tipSmooth = mix(float(0.64), float(0.36), smoothstep(0.25, 0.95, bladeHeight));
    const baseR = clamp(tipSmooth.sub(fibre.mul(0.16)), 0.34, 0.92);
    const viewN = evalShadingViewNormal();
    const nDx = tsl.dFdx(viewN);
    const nDy = tsl.dFdy(viewN);
    const nVar = tsl.min(float(0.28), dot(nDx, nDx).add(dot(nDy, nDy))).mul(0.8);
    return sqrt(clamp(baseR.mul(baseR).add(nVar), 0.24, 0.96));
  });

  const evalRootAo = Fn((): NF => {
    const bladeHeight = clamp(vUv.y, 0.0, 1.0);
    return mix(0.24, 1.0, smoothstep(0.0, 0.54, bladeHeight));
  });

  const material = new GrassLeafStandardMaterial(transmissionStrength);
  material.bladeHeightNode = clamp(vUv.y, 0.0, 1.0);
  material.positionNode = evalGrassPos(uParams.x, true)();
  material.previousPositionNode = evalGrassPos(uMotion.x, false)();
  material.normalNode = evalShadingViewNormal();
  material.colorNode = evalFragmentColor();
  material.roughnessNode = evalRoughness();
  material.aoNode = evalRootAo();

  let contactProvider: ActorContactProvider | null = null;
  const contactScratch = new Float32Array(16);

  return {
    material,
    sharedState,
    setContactProvider: (provider) => {
      contactProvider = provider;
    },
    setCloudShadowNode: (_nodeOrFn) => {},
    setWind: (directionDeg, strength, gustStrength, frequencyHz) => {
      const rad = (directionDeg * Math.PI) / 180;
      sharedState.wind.set(Math.cos(rad), Math.sin(rad), strength, frequencyHz * Math.PI * 2);
      sharedState.params.y = gustStrength;
    },
    update: (elapsedSec, focusX = 0, focusZ = 0) => {
      const hasPrev = sharedState.motion.y > 0;
      sharedState.motion.x = hasPrev ? sharedState.params.x : elapsedSec;
      sharedState.focusPrev.set(
        hasPrev ? sharedState.motion.z : focusX,
        hasPrev ? sharedState.motion.w : focusZ,
        0,
        0,
      );
      sharedState.motion.z = focusX;
      sharedState.motion.w = focusZ;
      sharedState.motion.y = 1;
      sharedState.params.x = elapsedSec;
      if (contactProvider) {
        contactScratch.fill(0);
        const count = Math.min(4, Math.max(0, contactProvider.writeContacts(contactScratch)));
        for (let i = 0; i < 4; i++) {
          if (i < count) {
            const o = i * 4;
            sharedState.contacts[i]!.set(
              contactScratch[o]!,
              contactScratch[o + 1]!,
              contactScratch[o + 2]!,
              contactScratch[o + 3]!,
            );
          } else {
            sharedState.contacts[i]!.set(0, 0, 0, 0);
          }
        }
      }
    },
    dispose: () => {
      material.dispose();
    },
  };
}

import type * as THREE from 'three/webgpu';
import type { Vector3, Vector4 } from 'three/webgpu';
import * as tsl from 'three/tsl';
import type { TexVec4 } from './terrain-hex-sampling';

type N3 = THREE.Node<'vec3'>;
type NF = THREE.Node<'float'>;

const { Fn, If, abs, clamp, float, max, mix, positionView, smoothstep, texture, vec2 } = tsl;

/**
 * Builds a single-tap world-locked far-field direct sun visibility sampler combining:
 * 1. Dual-altitude sun-projected canopy shadows from `vegMacro513.b` across the CSM view-Z fade band
 * 2. Single bilinear tap from the 112-step GPU-baked `512x512` `horizonShadowTexNode`
 *    `(maxShadowRayY, halfPenumbraM, groundH, valid)` — exact 3D altitude occlusion at ~1/176th shader cost.
 */
export function createFarCanopyHorizonShadowSampler(opts: {
  horizonShadowTexNode: TexVec4;
  vegMacroTexNode: TexVec4;
  uDomain: THREE.UniformNode<'vec4', Vector4>;
  uCameraPos: THREE.UniformNode<'vec3', Vector3>;
  uSunDir: THREE.UniformNode<'vec3', Vector3>;
  uFarShadowParams: THREE.UniformNode<'vec4', Vector4>;
}): (worldPos: N3) => NF {
  const { horizonShadowTexNode, vegMacroTexNode, uDomain, uCameraPos, uSunDir, uFarShadowParams } =
    opts;

  const evalShadow = Fn(([worldPos]: [N3]): NF => {
    const activeGate = uFarShadowParams.z.mul(uFarShadowParams.w);
    const camDist = worldPos.distance(uCameraPos);
    const viewDist = positionView.z.negate();
    const horizonWeight = activeGate.mul(
      smoothstep(uFarShadowParams.y.mul(0.52), uFarShadowParams.y.mul(0.72), camDist),
    );
    const canopyWeight = activeGate.mul(
      smoothstep(uFarShadowParams.x, uFarShadowParams.y, viewDist),
    );
    const vis = float(1.0).toVar();

    If(max(horizonWeight, canopyWeight).greaterThan(0.005), () => {
      const domUv = clamp(worldPos.xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0));
      const hData = texture(horizonShadowTexNode, domUv).level(float(0.0));
      const groundH = hData.b;
      const aboveGround = max(worldPos.y.sub(groundH), 0.0);
      const canopyVis = float(1.0).toVar();

      If(canopyWeight.greaterThan(0.005), () => {
        const belowCrown = float(1.0).sub(smoothstep(1.8, 5.8, aboveGround));
        const tanInv = float(1.0).div(max(uSunDir.y, 0.14));
        const dh1 = max(float(5.2).sub(aboveGround), 0.35);
        const dh2 = max(float(8.6).sub(aboveGround), 0.75);
        const uv1 = clamp(
          worldPos.xz
            .add(uSunDir.xz.mul(dh1.mul(tanInv)))
            .sub(uDomain.xy)
            .div(uDomain.zw),
          vec2(0.0),
          vec2(1.0),
        );
        const uv2 = clamp(
          worldPos.xz
            .add(uSunDir.xz.mul(dh2.mul(tanInv)))
            .sub(uDomain.xy)
            .div(uDomain.zw),
          vec2(0.0),
          vec2(1.0),
        );
        const cov1 = texture(vegMacroTexNode, uv1).level(float(0.0)).b;
        const cov2 = texture(vegMacroTexNode, uv2).level(float(0.0)).b;
        const canopyCov = cov1.mul(0.56).add(cov2.mul(0.44));
        canopyVis.assign(
          mix(float(1.0), float(1.0).sub(canopyCov.mul(belowCrown).mul(0.76)), canopyWeight),
        );
      });

      const horizonVis = float(1.0).toVar();
      If(horizonWeight.greaterThan(0.005).and(hData.a.greaterThan(0.5)), () => {
        const surfBlend = smoothstep(0.6, 2.4, abs(worldPos.y.sub(groundH)));
        const rayOriginY = mix(groundH, max(worldPos.y, groundH), surfBlend);
        const halfPen = max(hData.g, float(0.68));
        const occ = smoothstep(halfPen.negate(), halfPen, hData.r.sub(rayOriginY));
        horizonVis.assign(mix(float(1.0), float(1.0).sub(occ), horizonWeight));
      });

      vis.assign(canopyVis.mul(horizonVis));
    });

    return vis;
  });

  return (worldPos: N3) => evalShadow(worldPos);
}

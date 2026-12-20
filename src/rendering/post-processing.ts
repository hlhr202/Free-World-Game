import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type BloomNode from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import type SSGINode from 'three/addons/tsl/display/SSGINode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import type SSRNode from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import type TRAANode from 'three/addons/tsl/display/TRAANode.js';
import {
  Fn,
  clamp,
  convertToTexture,
  dot,
  float,
  isBackgroundDepth,
  max,
  min,
  mix,
  pow,
  renderOutput,
  saturation,
  screenSize,
  screenUV,
  select,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { Vector4, type Node, type PerspectiveCamera } from 'three/webgpu';
import type { CelestialLightingState } from './atmosphere/time-of-day';
import { computeExposureFromEv100, type PipelineAttachmentContext } from './render-pipeline';

export class PostProcessingSystem {
  private readonly uBloomStrength = uniform(0.05);
  private readonly uExposure = uniform(1.0);
  private readonly uGoldenFactor = uniform(0.0);
  private readonly uGradingParams = uniform(new Vector4(0.0, 0.0, 1.165, 1.0));
  private readonly uSsrMaxRoughness = uniform(0.45);

  private activeSsgiNode: SSGINode | null = null;
  private activeSsrNode: SSRNode | null = null;
  private activeTraaNode: TRAANode | null = null;
  private activeBloomNode: BloomNode | null = null;
  private disposed = false;

  readonly giSsrHook = (colorNode: Node<'vec4'>, ctx: PipelineAttachmentContext): Node<'vec4'> => {
    this.disposeGiSsrNodes();
    if (this.disposed) return colorNode;

    const { quality, mrt, camera } = ctx;
    const hasGi = quality.gi.mode !== 'none';
    const hasSsr = quality.ssr.enabled;
    if (!hasGi && !hasSsr) return colorNode;

    let aoNode: Node<'float'> | null = null;
    let giNode: Node<'vec3'> | null = null;
    let ssrNode: Node<'vec4'> | null = null;

    if (quality.gi.mode === 'ssgi') {
      // Pass mrt.colorNode directly so convertToTexture() is a zero-pass no-op; clamp HDR GI outliers in the denoiser
      const ssgiPass = ssgi(colorNode, mrt.depthNode, mrt.normalNode, camera as PerspectiveCamera);
      ssgiPass.sliceCount.value = quality.gi.sliceCount;
      ssgiPass.stepCount.value = quality.gi.stepCount;
      ssgiPass.resolutionScale = quality.gi.resolutionScale;
      ssgiPass.useTemporalFiltering = quality.post.antiAliasing === 'traa';
      ssgiPass.aoIntensity.value = 1.0;
      ssgiPass.giIntensity.value = 2.0;
      this.activeSsgiNode = ssgiPass;

      const rawAoTex = ssgiPass.getAONode();
      const rawGiTex = ssgiPass.getGINode();
      const lumaW = vec3(0.2126, 0.7152, 0.0722);
      const toneClampGi = (g: Node<'vec3'>) => g.div(float(1.0).add(dot(g, lumaW).mul(0.85)));
      // Bilinear diagonal normal-aware half-res denoiser + neighborhood outlier clamp eliminates single-ray SSGI fireflies
      const filtered = Fn(() => {
        const uvC = screenUV;
        const step = vec2(1.5).div(screenSize);
        const nC = mrt.normalNode.sample(uvC).xyz;
        const offsets = [step, step.negate()] as const;
        const nSum = vec3(0.0).toVar();
        const aoSum = float(0.0).toVar();
        const wSum = float(0.0001).toVar();
        for (const off of offsets) {
          const uvN = clamp(uvC.add(off), vec2(0.001), vec2(0.999));
          const nN = mrt.normalNode.sample(uvN).xyz;
          const w = pow(max(float(0.0), dot(nC, nN)), 4.0).add(0.05);
          nSum.addAssign(toneClampGi(rawGiTex.sample(uvN).rgb).mul(w));
          aoSum.addAssign(rawAoTex.sample(uvN).r.mul(w));
          wSum.addAssign(w);
        }
        const neighGi = nSum.div(wSum);
        const centerGi = toneClampGi(rawGiTex.sample(uvC).rgb);
        const cGi = min(centerGi, neighGi.mul(1.25).add(vec3(0.025)));
        const giClean = cGi.mul(0.42).add(neighGi.mul(0.58));
        const aoClean = rawAoTex.sample(uvC).r.mul(0.44).add(aoSum.div(wSum).mul(0.56));
        return vec4(giClean, aoClean);
      })();
      aoNode = filtered.w;
      giNode = filtered.xyz;
    } else if (quality.gi.mode === 'gtao') {
      // Use SSGINode's NaN-safe bitmask horizon GTAO at half-res (avoids Three r187 GTAONode unclamped acos NaN blackouts on Metal WebGPU)
      const gtaoPass = ssgi(colorNode, mrt.depthNode, mrt.normalNode, camera as PerspectiveCamera);
      gtaoPass.sliceCount.value = 1;
      gtaoPass.stepCount.value = quality.gi.stepCount;
      gtaoPass.resolutionScale = 0.5;
      gtaoPass.useTemporalFiltering = quality.post.antiAliasing === 'traa';
      gtaoPass.aoIntensity.value = 1.0;
      gtaoPass.giIntensity.value = 0.0;
      this.activeSsgiNode = gtaoPass;

      aoNode = gtaoPass.getAONode().r;
    }

    if (hasSsr) {
      this.uSsrMaxRoughness.value = quality.ssr.maxRoughness;
      // Non-stochastic SSR weights output by vec3(metalness): reflectNonMetals=false activates line-1 discard() on 99.8% non-metal pixels
      const roughnessNode = quality.ssr.stochastic
        ? Fn(() => {
            const r = mrt.metalRoughnessNode.g;
            r.greaterThan(this.uSsrMaxRoughness).discard();
            return r;
          })()
        : float(0.0);
      const ssrPass = ssr(
        colorNode,
        mrt.depthNode as unknown as Node<'float'>,
        mrt.normalNode as unknown as Node<'vec3'>,
        {
          stochastic: quality.ssr.stochastic,
          metalnessNode: mrt.metalRoughnessNode.r,
          roughnessNode,
          reflectNonMetals: false,
          camera,
        },
      );
      ssrPass.resolutionScale = quality.ssr.resolutionScale;
      ssrPass.quality.value = quality.tier === 'high' ? 0.55 : 0.42;
      ssrPass.maxDistance.value = 24;
      ssrPass.thickness.value = 0.25;
      ssrPass.maxLuminance.value = 1.6;
      const ssrInternals = ssrPass as unknown as {
        _textureNode?: Node<'vec4'>;
        _blurRenderTarget?: { texture: { mipmaps: unknown[] } };
      };
      if (!quality.ssr.stochastic && ssrInternals._blurRenderTarget) {
        ssrInternals._blurRenderTarget.texture.mipmaps = [];
      }
      this.activeSsrNode = ssrPass;

      ssrNode = (!quality.ssr.stochastic && ssrInternals._textureNode
        ? ssrInternals._textureNode
        : ssrPass.getTextureNode()) as unknown as Node<'vec4'>;
    }

    return Fn(() => {
      const isBg = isBackgroundDepth(mrt.depthNode.r);
      const lit = colorNode.rgb.toVar();

      if (aoNode && giNode) {
        const safeGi = min(giNode, lit.mul(0.85).add(vec3(0.12)));
        lit.assign(lit.mul(aoNode).add(safeGi));
      } else if (aoNode) {
        lit.assign(lit.mul(aoNode));
      }

      if (ssrNode) {
        const roughFade = float(1.0).sub(
          smoothstep(
            this.uSsrMaxRoughness.mul(0.5),
            this.uSsrMaxRoughness,
            mrt.metalRoughnessNode.g,
          ),
        );
        // Karis HDR tone-clamp on half-res SSR reflections prevents bright white specular dot fireflies
        const ssrLum = dot(ssrNode.rgb, vec3(0.2126, 0.7152, 0.0722));
        const safeSsr = ssrNode.rgb.div(float(1.0).add(ssrLum.mul(0.45)));
        lit.addAssign(safeSsr.mul(roughFade));
      }

      return vec4(select(isBg, colorNode.rgb, lit), colorNode.a);
    })() as unknown as Node<'vec4'>;
  };

  readonly postAaBloomHook = (
    colorNode: Node<'vec4'>,
    ctx: PipelineAttachmentContext,
  ): Node<'vec4'> => {
    this.disposePostNodes();
    if (this.disposed) return colorNode;

    const { quality, mrt, camera, renderer, renderPipeline } = ctx;
    // Manage tone mapping + sRGB conversion explicitly so FXAA (sRGB input) and
    // TRAA (HDR linear input) both sit at their exact required pipeline stages.
    renderPipeline.outputColorTransform = false;

    let current: Node<'vec4'> = colorNode;

    if (quality.post.antiAliasing === 'traa') {
      const traaPass = traa(current, mrt.depthNode, mrt.velocityNode, camera);
      this.activeTraaNode = traaPass;
      current = traaPass as unknown as Node<'vec4'>;
    } else if (quality.post.bloom || quality.post.antiAliasing === 'fxaa') {
      // Bake procedural upstream passes (AerialPerspective + CloudComposite) into an RTT once
      // so Bloom and FXAA multi-tap sampling do not re-execute atmosphere raymarching multiple times.
      current = convertToTexture(current) as unknown as Node<'vec4'>;
    }

    if (quality.post.bloom) {
      // Freeze the pre-bloom HDR node before reassigning `current` below: TSL Fn()
      // evaluates its body lazily during WGSLNodeBuilder.build(), so capturing the
      // mutable `current` binding created a self-cycle back through `bloomPass`,
      // triggering BloomNode/RTTNode/SSGINode/SSRNode full shader rebuilds every frame.
      const bloomSource = current;
      // Extract exposure-normalized foreground specular & backlit foliage highlights for warm golden glow while suppressing sky/sun-disk glare
      const bloomInput = Fn(() => {
        const isBg = isBackgroundDepth(mrt.depthNode.r);
        const c = max(vec3(0.0), bloomSource.rgb);
        const expLum = dot(c, vec3(0.2126, 0.7152, 0.0722)).mul(this.uExposure);
        const thresh = select(isBg, float(2.15), mix(float(1.18), float(0.72), this.uGoldenFactor));
        const excess = max(float(0.0), expLum.sub(thresh));
        const softW = excess.mul(excess).div(excess.add(0.38)).div(max(expLum, 0.0001));
        const bgSuppress = select(isBg, float(0.14), float(1.0));
        const cappedW = min(softW, float(3.0).div(max(expLum, 0.0001))).mul(bgSuppress);
        const goldBloomTint = mix(vec3(1.0), vec3(1.3, 0.92, 0.36), this.uGoldenFactor);
        return vec4(c.mul(cappedW).mul(goldBloomTint), bloomSource.a);
      })();
      const bloomPass = bloom(bloomInput, this.uBloomStrength, 0.46, 0.0);
      bloomPass.setResolutionScale(0.5);
      this.activeBloomNode = bloomPass;
      current = vec4(bloomSource.rgb.add(bloomPass.rgb), bloomSource.a);
    }

    const temp = this.uGradingParams.x;
    const tint = this.uGradingParams.y;
    const sat = this.uGradingParams.z;
    const balance = clamp(
      vec3(
        float(1.0).add(temp.mul(0.28)).add(tint.mul(0.04)),
        float(1.0).add(temp.mul(0.055)).sub(tint.mul(0.08)),
        float(1.0).sub(temp.mul(0.32)).add(tint.mul(0.04)),
      ),
      0.18,
      2.0,
    );
    const balancedRgb = max(vec3(0.0), current.rgb.mul(balance));
    // Filmic midtone S-contrast around 0.18 middle-gray (with 0.68 shadow floor) + golden highlight chroma retention
    const bLum = dot(balancedRgb, vec3(0.2126, 0.7152, 0.0722));
    const expBLum = max(bLum.mul(this.uExposure), 0.0001);
    const contrastPow = mix(float(1.02), float(1.13), this.uGoldenFactor);
    const targetExpLum = float(0.18).mul(pow(expBLum.div(0.18), contrastPow));
    const contrastScale = clamp(targetExpLum.div(expBLum), 0.68, 1.48);
    const contrastedRgb = balancedRgb.mul(contrastScale);
    const hiMask = smoothstep(0.52, 1.65, targetExpLum).mul(this.uGoldenFactor);
    const goldHiTint = mix(vec3(1.0), vec3(1.22, 0.93, 0.44), hiMask.mul(0.78));
    const gradedRgb = max(vec3(0.0), saturation(contrastedRgb.mul(goldHiTint), sat));
    current = vec4(gradedRgb, current.a);

    const displayOut = renderOutput(
      current,
      renderer.toneMapping,
      renderer.outputColorSpace,
    ) as unknown as Node<'vec4'>;

    if (quality.post.antiAliasing === 'fxaa') {
      return fxaa(displayOut) as unknown as Node<'vec4'>;
    }

    return displayOut;
  };

  update(
    celestial: Pick<
      CelestialLightingState,
      | 'bloomIntensity'
      | 'exposureEv100'
      | 'gradingTemperature'
      | 'gradingTint'
      | 'gradingSaturation'
      | 'sunElevationDeg'
      | 'sunHorizonVisibility'
    >,
  ): void {
    if (this.disposed) return;
    this.uBloomStrength.value = Math.max(0, celestial.bloomIntensity);
    this.uExposure.value = computeExposureFromEv100(celestial.exposureEv100);
    const lowSun = Math.max(0, Math.min(1, (24 - celestial.sunElevationDeg) / 15));
    const warmGrade = Math.max(0, Math.min(1, celestial.gradingTemperature / 0.36));
    this.uGoldenFactor.value = lowSun * warmGrade * celestial.sunHorizonVisibility;
    this.uGradingParams.value.set(
      celestial.gradingTemperature,
      celestial.gradingTint,
      celestial.gradingSaturation,
      1.0,
    );
  }

  private disposeGiSsrNodes(): void {
    this.activeSsgiNode?.dispose();
    this.activeSsgiNode = null;
    this.activeSsrNode?.dispose();
    this.activeSsrNode = null;
  }

  private disposePostNodes(): void {
    this.activeTraaNode?.dispose();
    this.activeTraaNode = null;
    this.activeBloomNode?.dispose();
    this.activeBloomNode = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeGiSsrNodes();
    this.disposePostNodes();
  }
}

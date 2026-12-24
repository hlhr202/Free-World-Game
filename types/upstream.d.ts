import type { RenderTarget } from 'three/webgpu';

export interface WebGPUAdapterInfo {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly description?: string;
  readonly device?: string;
  readonly isFallbackAdapter?: boolean;
}

export interface WebGPUAdapterLimits {
  readonly maxStorageBuffersPerShaderStage: number;
  readonly maxComputeWorkgroupsPerDimension: number;
  readonly maxSampledTexturesPerShaderStage?: number | undefined;
}

export interface WebGPUAdapter {
  readonly features: ReadonlySet<string>;
  readonly limits: WebGPUAdapterLimits;
  readonly info?: WebGPUAdapterInfo;
  requestAdapterInfo?: () => Promise<WebGPUAdapterInfo>;
}

export interface WebGPUSystem {
  requestAdapter(options?: {
    readonly powerPreference?: 'low-power' | 'high-performance';
  }): Promise<WebGPUAdapter | null>;
}

export interface WebGPURenderPassEncoder {
  drawIndexed(...args: unknown[]): void;
  drawIndexedIndirect(...args: unknown[]): void;
}

declare global {
  interface Navigator {
    readonly gpu?: WebGPUSystem;
  }

  interface Window {
    __TERRAIN_REBUILT__?: boolean;
  }

  const GPURenderPassEncoder:
    | {
        prototype: WebGPURenderPassEncoder;
      }
    | undefined;
}

declare module 'three/webgpu' {
  interface DirectionalLight {
    colorNode?: MeshStandardNodeMaterial['colorNode'];
  }

  interface LightingModelDirectInput {
    lightDirection: NonNullable<MeshStandardNodeMaterial['positionNode']>;
    lightColor: NonNullable<MeshStandardNodeMaterial['positionNode']>;
    reflectedLight: {
      directDiffuse: NonNullable<MeshStandardNodeMaterial['positionNode']>;
      directSpecular: NonNullable<MeshStandardNodeMaterial['positionNode']>;
    };
  }

  interface LightingModel {
    direct(input: LightingModelDirectInput, builder: unknown): void;
  }
}

declare module 'three/addons/csm/CSMShadowNode.js' {
  interface CSMShadowNode {
    _shadowNodes?: Array<{ dispose(): void }>;
  }
}

declare module 'three/addons/tsl/display/SSRNode.js' {
  export default interface SSRNode {
    _textureNode?: ReturnType<SSRNode['getTextureNode']>;
    _ssrRenderTarget?: RenderTarget;
    _blurRenderTarget?: {
      texture: {
        mipmaps: unknown[];
      };
    };
  }
}

declare module '@takram/three-atmosphere/webgpu' {
  interface SkyNode {
    sunNode?: {
      intensity?: {
        value: number;
      };
    };
  }
}

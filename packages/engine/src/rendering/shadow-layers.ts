export const CASCADE_SHADOW_LAYER_BASE = 2;
export const MAX_SHADOW_CASCADES = 4;

export function cascadeShadowLayerMask(cascadeIndex: number): number {
  return 1 | (1 << (CASCADE_SHADOW_LAYER_BASE + cascadeIndex));
}

/**
 * Object3D layer allocation for per-cascade shadow-only geometry.
 * Cascade `i` of the sun CSM renders layer 0 plus `CASCADE_SHADOW_LAYER_BASE + i`, so a shadow proxy
 * that was culled against cascade `i`'s light-space rectangle is only drawn into that cascade.
 */
export const CASCADE_SHADOW_LAYER_BASE = 2;
export const MAX_SHADOW_CASCADES = 4;

export function cascadeShadowLayerMask(cascadeIndex: number): number {
  return 1 | (1 << (CASCADE_SHADOW_LAYER_BASE + cascadeIndex));
}

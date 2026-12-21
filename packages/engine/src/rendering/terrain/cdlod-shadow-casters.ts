import type { CdlodCameraInput, CdlodNode } from './cdlod-quadtree';

/**
 * Bounds for off-screen CDLOD nodes that are kept only as sun shadow casters.
 * Without this every off-screen patch of the 1600 m domain (incl. full-res patches behind the camera)
 * is drawn into the main pass and every CSM cascade.
 */
export interface CdlodShadowCasterBounds {
  /** Unit vector pointing from the ground towards the sun. */
  sunDir: readonly [number, number, number];
  /** Max horizontal distance (camera -> node AABB) at which an off-screen node may still cast into CSM range. */
  rangeM: number;
  /** Length of the shadow sweep along -sunDir tested against the view frustum. 0 = no shadows (sun down). */
  sweepM: number;
}

const GUARD_M = 16;

const axisGap = (v: number, lo: number, hi: number): number =>
  v < lo ? lo - v : v > hi ? v - hi : 0;

/** True when the node's AABB swept along the shadow direction can reach the camera frustum. */
export function isCdlodNodeShadowRelevant(
  node: CdlodNode,
  view: CdlodCameraInput,
  bounds: CdlodShadowCasterBounds,
): boolean {
  const [minX, minZ] = node.originXZ;
  const maxX = minX + node.sizeM;
  const maxZ = minZ + node.sizeM;
  const gx = axisGap(view.position[0], minX, maxX);
  const gz = axisGap(view.position[2], minZ, maxZ);
  if (Math.hypot(gx, gz) > bounds.rangeM) return false;
  const sx = -bounds.sunDir[0] * bounds.sweepM;
  const sy = -bounds.sunDir[1] * bounds.sweepM;
  const sz = -bounds.sunDir[2] * bounds.sweepM;
  for (const p of view.frustumPlanes) {
    const px = p.nx >= 0 ? maxX : minX;
    const py = p.ny >= 0 ? node.maxY : node.minY;
    const pz = p.nz >= 0 ? maxZ : minZ;
    const sweep = Math.max(0, p.nx * sx + p.ny * sy + p.nz * sz);
    if (p.nx * px + p.ny * py + p.nz * pz + p.d + sweep < -GUARD_M) return false;
  }
  return true;
}

import type { CdlodCameraInput, CdlodNode } from './cdlod-quadtree';

export interface CdlodShadowCasterBounds {
  sunDir: readonly [number, number, number];
  rangeM: number;
  sweepM: number;
}

const FRUSTUM_SWEEP_GUARD_M = 16;

const axisGap = (v: number, lo: number, hi: number): number =>
  v < lo ? lo - v : v > hi ? v - hi : 0;

export function isCdlodNodeShadowRelevant(
  node: CdlodNode,
  view: CdlodCameraInput,
  bounds: CdlodShadowCasterBounds,
): boolean {
  const [minX, minZ] = node.originXZ;
  const maxX = minX + node.sizeM;
  const maxZ = minZ + node.sizeM;
  const gapX = axisGap(view.position[0], minX, maxX);
  const gapZ = axisGap(view.position[2], minZ, maxZ);
  if (Math.hypot(gapX, gapZ) > bounds.rangeM) return false;
  const sweepX = -bounds.sunDir[0] * bounds.sweepM;
  const sweepY = -bounds.sunDir[1] * bounds.sweepM;
  const sweepZ = -bounds.sunDir[2] * bounds.sweepM;
  for (const plane of view.frustumPlanes) {
    const px = plane.nx >= 0 ? maxX : minX;
    const py = plane.ny >= 0 ? node.maxY : node.minY;
    const pz = plane.nz >= 0 ? maxZ : minZ;
    const projectedSweep = Math.max(0, plane.nx * sweepX + plane.ny * sweepY + plane.nz * sweepZ);
    if (
      plane.nx * px + plane.ny * py + plane.nz * pz + plane.d + projectedSweep <
      -FRUSTUM_SWEEP_GUARD_M
    ) {
      return false;
    }
  }
  return true;
}

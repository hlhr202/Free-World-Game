import * as THREE from 'three/webgpu';
import type { TerrainWorkerSuccess } from '../../workers/terrain.worker';

export type FoliageTerrainFieldInput = Pick<
  TerrainWorkerSuccess,
  | 'domain'
  | 'heights513'
  | 'normals513'
  | 'semantic513'
  | 'vegMacro513'
  | 'moisture513'
  | 'exposure513'
  | 'gameplayMask513'
> & {
  waterField513?: Float32Array | undefined;
};

export interface FrustumPlaneLike {
  readonly normal: { readonly x: number; readonly y: number; readonly z: number };
  readonly constant: number;
}

export interface RingInstanceBoundInput {
  focusX: number;
  focusZ: number;
  rMin: number;
  rMax: number;
  cellStep: number;
  sphereGuardRad: number;
  yMin: number;
  yMax: number;
  domainMinX: number;
  domainMinZ: number;
  domainMaxX: number;
  domainMaxZ: number;
  planes: readonly FrustumPlaneLike[];
  hardCap: number;
}

export type FoliageFieldTextureTuple = [
  THREE.DataTexture,
  THREE.DataTexture,
  THREE.DataTexture,
  THREE.DataTexture,
  THREE.DataTexture,
];

const QUADRANT_SLOT_HEIGHT_SCALES = [1.04, 0.91, 0.99, 0.87] as const;
const QUADRANT_SLOT_TILT_RAD = [0.065, 0.105, 0.082, 0.118] as const;

function makeNearestTex(
  data: Float32Array | Uint8Array,
  w: number,
  h: number,
  format: typeof THREE.RedFormat | typeof THREE.RGFormat | typeof THREE.RGBAFormat,
  type: typeof THREE.FloatType | typeof THREE.UnsignedByteType,
): THREE.DataTexture {
  const t = new THREE.DataTexture(data, w, h, format, type);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.colorSpace = THREE.NoColorSpace;
  t.generateMipmaps = false;
  t.flipY = false;
  if (type === THREE.UnsignedByteType) t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

export interface FoliageTerrainFields {
  domain: FoliageTerrainFieldInput['domain'];
  textures: FoliageFieldTextureTuple;
  minY: number;
  maxY: number;
}

export function buildFoliageFieldTextures(data: FoliageTerrainFieldInput): FoliageTerrainFields {
  const { samplesX: sx, samplesZ: sz } = data.domain;
  const n = sx * sz;
  const heightWaterRg = new Float32Array(n * 2);
  const norm4 = new Float32Array(n * 4);
  const eco4 = new Uint8Array(n * 4);
  const waterField = data.waterField513;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < n; i++) {
    const h = data.heights513[i] ?? 0;
    if (h < minY) minY = h;
    if (h > maxY) maxY = h;
    heightWaterRg[i * 2] = h;
    heightWaterRg[i * 2 + 1] = waterField ? (waterField[i * 4 + 2] ?? -10000) : -10000;
    const k = i * 3;
    const o = i * 4;
    norm4[o] = data.normals513[k] ?? 0;
    norm4[o + 1] = data.normals513[k + 1] ?? 1;
    norm4[o + 2] = data.normals513[k + 2] ?? 0;
    norm4[o + 3] = 1;
    eco4[o] = data.moisture513[i] ?? 128;
    eco4[o + 1] = data.exposure513[i] ?? 128;
    eco4[o + 2] = data.gameplayMask513[i] ?? 0;
    eco4[o + 3] = 255;
  }

  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    minY = -50;
    maxY = 250;
  }

  const u8 = [THREE.RGBAFormat, THREE.UnsignedByteType] as const;
  return {
    domain: data.domain,
    textures: [
      makeNearestTex(heightWaterRg, sx, sz, THREE.RGFormat, THREE.FloatType),
      makeNearestTex(norm4, sx, sz, THREE.RGBAFormat, THREE.FloatType),
      makeNearestTex(new Uint8Array(data.semantic513), sx, sz, ...u8),
      makeNearestTex(new Uint8Array(data.vegMacro513), sx, sz, ...u8),
      makeNearestTex(eco4, sx, sz, ...u8),
    ],
    minY,
    maxY,
  };
}

export function createPlaceholderFoliageTextures(vegGreen = 0): FoliageFieldTextureTuple {
  const u8Fmt = [THREE.RGBAFormat, THREE.UnsignedByteType] as const;
  return [
    makeNearestTex(new Float32Array([0, -10000]), 1, 1, THREE.RGFormat, THREE.FloatType),
    makeNearestTex(new Float32Array([0, 1, 0, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType),
    makeNearestTex(new Uint8Array([255, 0, 0, 0]), 1, 1, ...u8Fmt),
    makeNearestTex(new Uint8Array([0, vegGreen, 0, 0]), 1, 1, ...u8Fmt),
    makeNearestTex(new Uint8Array([128, 128, 0, 255]), 1, 1, ...u8Fmt),
  ];
}

export function updateDirectRingBatches(options: {
  instancedGeos: readonly THREE.InstancedBufferGeometry[];
  meshes: readonly THREE.Mesh[];
  rings: readonly (readonly [
    rMin: number,
    rMax: number,
    cellStep: number,
    guard: number,
    cap: number,
  ])[];
  focusX: number;
  focusZ: number;
  yMin: number;
  yMax: number;
  domain: THREE.Vector4;
  domainPad: number;
  planes: readonly FrustumPlaneLike[];
}): void {
  const { instancedGeos, meshes, rings, focusX, focusZ, yMin, yMax, domain, domainPad, planes } =
    options;
  const domainMinX = domain.x + domainPad;
  const domainMinZ = domain.y + domainPad;
  const domainMaxX = domain.x + domain.z - domainPad;
  const domainMaxZ = domain.y + domain.w - domainPad;
  for (const [i, ring] of rings.entries()) {
    const [rMin, rMax, cellStep, sphereGuardRad, hardCap] = ring;
    const count = estimateRingMaxInstances({
      focusX,
      focusZ,
      rMin,
      rMax,
      cellStep,
      sphereGuardRad,
      yMin,
      yMax,
      domainMinX,
      domainMinZ,
      domainMaxX,
      domainMaxZ,
      planes,
      hardCap,
    });
    const instGeo = instancedGeos[i];
    const mesh = meshes[i];
    if (instGeo) instGeo.instanceCount = count;
    if (mesh) mesh.visible = count > 0;
  }
}

export function toInstancedGeometry(src: THREE.BufferGeometry): THREE.InstancedBufferGeometry {
  const inst = new THREE.InstancedBufferGeometry();
  inst.index = src.index;
  for (const [name, attr] of Object.entries(src.attributes)) {
    if (attr) inst.setAttribute(name, attr);
  }
  inst.boundingSphere = src.boundingSphere
    ? src.boundingSphere.clone()
    : new THREE.Sphere(new THREE.Vector3(), 2000);
  inst.instanceCount = 0;
  return inst;
}

export function estimateRingMaxInstances(input: RingInstanceBoundInput): number {
  const {
    focusX,
    focusZ,
    rMin,
    rMax,
    cellStep,
    sphereGuardRad,
    yMin,
    yMax,
    domainMinX,
    domainMinZ,
    domainMaxX,
    domainMaxZ,
    planes,
    hardCap,
  } = input;

  if (hardCap <= 0 || rMax <= 0 || rMax <= rMin || cellStep <= 0) return 0;
  if (domainMaxX < domainMinX || domainMaxZ < domainMinZ) return 0;

  const gridDiv = 8;
  const w = (2 * rMax) / gridDiv;
  const maxAxisCells = Math.floor(w / cellStep) + 2;
  const cellsPerSquare = maxAxisCells * maxAxisCells;
  const rMinSq = rMin * rMin;
  const rMaxSq = rMax * rMax;
  let visibleSquares = 0;

  for (let iz = 0; iz < gridDiv; iz++) {
    const z0 = focusZ - rMax + iz * w;
    const z1 = z0 + w;
    if (z1 < domainMinZ || z0 > domainMaxZ) continue;

    const cz = Math.max(z0, Math.min(focusZ, z1)) - focusZ;
    const fz = Math.max(Math.abs(z0 - focusZ), Math.abs(z1 - focusZ));

    for (let ix = 0; ix < gridDiv; ix++) {
      const x0 = focusX - rMax + ix * w;
      const x1 = x0 + w;
      if (x1 < domainMinX || x0 > domainMaxX) continue;

      const cx = Math.max(x0, Math.min(focusX, x1)) - focusX;
      if (cx * cx + cz * cz > rMaxSq) continue;

      const fx = Math.max(Math.abs(x0 - focusX), Math.abs(x1 - focusX));
      if (fx * fx + fz * fz < rMinSq) continue;

      let inFrustum = true;
      for (const pl of planes) {
        const { x: nx, y: ny, z: nz } = pl.normal;
        const px = nx >= 0 ? x1 : x0;
        const py = ny >= 0 ? yMax : yMin;
        const pz = nz >= 0 ? z1 : z0;
        if (nx * px + ny * py + nz * pz + pl.constant < -sphereGuardRad) {
          inFrustum = false;
          break;
        }
      }
      if (inFrustum) visibleSquares++;
    }
  }

  return Math.min(hardCap, visibleSquares * cellsPerSquare);
}

export interface WildflowerStemSlot {
  geo: THREE.BufferGeometry;
  slot: 0 | 1 | 2 | 3;
}

export function buildWildflowerClusterGeometry(
  stems: readonly WildflowerStemSlot[],
  spreadRadiusM: number,
): THREE.BufferGeometry {
  const posList: number[] = [];
  const nrmList: number[] = [];
  const uvList: number[] = [];
  const metaList: number[] = [];
  const idxList: number[] = [];
  let vertOffset = 0;

  for (const { geo: src, slot } of stems) {
    const posAttr = src.getAttribute('position');
    const nrmAttr = src.getAttribute('normal');
    const uvAttr = src.getAttribute('uv');
    const gwAttr = src.getAttribute('_ground_wind');
    if (!posAttr || !uvAttr) continue;

    let maxSrcY = 0.05;
    for (let i = 0; i < posAttr.count; i++) {
      const y = posAttr.getY(i);
      if (y > maxSrcY) maxSrcY = y;
    }

    const quadrantAngle = (slot / 4) * Math.PI * 2 + 0.42;
    const [dirX, dirZ] = [Math.cos(quadrantAngle), Math.sin(quadrantAngle)];
    const [offX, offZ] = [dirX * spreadRadiusM, dirZ * spreadRadiusM];
    const yaw = slot * 2.18 + 0.35;
    const [cy, sy] = [Math.cos(yaw), Math.sin(yaw)];
    const hScale = QUADRANT_SLOT_HEIGHT_SCALES[slot];
    const tiltRad = QUADRANT_SLOT_TILT_RAD[slot];
    const [cosTilt, sinTilt] = [Math.cos(tiltRad), Math.sin(tiltRad)];
    const isSecondary = slot === 1 || slot === 3;

    for (let i = 0; i < posAttr.count; i++) {
      const sx = posAttr.getX(i) * hScale;
      const syVal = posAttr.getY(i) * hScale;
      const sz = posAttr.getZ(i) * hScale;

      const yawX = sx * cy + sz * sy;
      const yawZ = sz * cy - sx * sy;

      const radialProj = yawX * dirX + yawZ * dirZ;
      const tangX = yawX - dirX * radialProj;
      const tangZ = yawZ - dirZ * radialProj;
      const tiltedRadial = radialProj * cosTilt + syVal * sinTilt;
      const tiltedY = syVal * cosTilt - radialProj * sinTilt;

      const rx = tangX + dirX * tiltedRadial + offX;
      const rz = tangZ + dirZ * tiltedRadial + offZ;
      posList.push(rx, tiltedY, rz);

      const [nx, ny, nz] = nrmAttr
        ? [nrmAttr.getX(i), nrmAttr.getY(i), nrmAttr.getZ(i)]
        : [0, 1, 0];
      const rnx = nx * cy + nz * sy;
      const rnz = nz * cy - nx * sy;
      const nRadial = rnx * dirX + rnz * dirZ;
      const nTangX = rnx - dirX * nRadial;
      const nTangZ = rnz - dirZ * nRadial;
      const tnRadial = nRadial * cosTilt + ny * sinTilt;
      const tny = ny * cosTilt - nRadial * sinTilt;
      const tnx = nTangX + dirX * tnRadial;
      const tnz = nTangZ + dirZ * tnRadial;
      const nLen = Math.hypot(tnx, tny, tnz) || 1;
      nrmList.push(tnx / nLen, tny / nLen, tnz / nLen);
      uvList.push(uvAttr.getX(i), uvAttr.getY(i));

      const gwX = gwAttr ? gwAttr.getX(i) : 0.7;
      const gwZ = gwAttr ? gwAttr.getZ(i) : 0.0;
      const hNorm = Math.min(1, Math.max(0, posAttr.getY(i) / maxSrcY));
      const compliance = Math.min(1, Math.max(0, gwX));
      metaList.push(
        compliance,
        slot * 1.7 + gwZ * Math.PI * 2,
        slot * 0.22 + (isSecondary ? 2.0 : 0.0),
        hNorm,
      );
    }

    const index = src.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i++) idxList.push(vertOffset + index.getX(i));
    } else {
      for (let i = 0; i < posAttr.count; i++) idxList.push(vertOffset + i);
    }
    vertOffset += posAttr.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(posList, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrmList, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uvList, 2));
  out.setAttribute('aFlowerMeta', new THREE.Float32BufferAttribute(metaList, 4));
  out.setIndex(
    vertOffset > 65535
      ? new THREE.Uint32BufferAttribute(idxList, 1)
      : new THREE.Uint16BufferAttribute(idxList, 1),
  );
  out.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2000);
  return out;
}

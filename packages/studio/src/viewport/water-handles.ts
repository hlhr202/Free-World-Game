import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  SphereGeometry,
  type Material,
} from 'three/webgpu';
import type {
  DocumentStore,
  LakeWaterBody,
  RiverWaterBody,
  TerrainRecipe,
} from '@free-world/shared';
import { getActiveTerrainRecipeEntry } from '../state/level-actions';
import type { StudioSelection, WaterCreationMode } from '../state/studio-types';
import { detectRiverConfluence, resolveLakeEffectiveElevationM } from '../state/water-mutations';
import { LAKE_ELEVATION_HANDLE_LIFT_M, type SplineHandleTag } from './spline-mutations';
import {
  buildClosedBasinPreviewGeometry,
  buildCoastlineRibbonPreviewGeometry,
  buildOceanAirWallBoundaryLine,
  buildRiverFlowChevrons,
  buildRiverRibbonPreviewGeometry,
  computeNodeLateralNormalXz,
  computePolygonCentroidXz,
  FLOW_COLOR_MODERATE_HEX,
  FLOW_COLOR_RAPID_HEX,
  FLOW_COLOR_SLOW_HEX,
  sampleCentripetalCatmullRom,
  sampleRiverPreviewCurve,
  type SampledRiverPoint,
} from './water-preview-geometry';

const LAKE_COLOR = 0x22d3ee;
const RIVER_COLOR = 0x38bdf8;
const ISLAND_COLOR = 0x34d399;
const COASTLINE_COLOR = 0xfde047;
const ELEVATION_HANDLE_COLOR = 0xfef08a;
const WIDTH_WING_HANDLE_COLOR = 0xfb923c;
const SELECTED_HANDLE_COLOR = 0xffffff;
const DRAFT_COLOR = 0x67e8f9;

const MIN_DYNAMIC_CHEVRON_CAPACITY_FLOATS = 96;

interface AnimatedRiverOverlay {
  readonly samples: readonly SampledRiverPoint[];
  readonly slowLine: LineSegments;
  readonly moderateLine: LineSegments;
  readonly rapidLine: LineSegments;
}

function computeChevronBufferCapacityFloats(requiredFloats: number): number {
  let capacity = MIN_DYNAMIC_CHEVRON_CAPACITY_FLOATS;
  while (capacity < requiredFloats) {
    capacity *= 2;
  }
  return capacity;
}

export function updateSegmentLinePositions(line: LineSegments, positions: readonly number[]): void {
  const geo = line.geometry;
  const vertexCount = Math.floor(positions.length / 6) * 2;
  if (vertexCount < 2) {
    geo.setDrawRange(0, 0);
    line.visible = false;
    return;
  }

  const usedFloats = vertexCount * 3;
  let positionAttr = geo.getAttribute('position') as BufferAttribute | undefined;
  if (!positionAttr || positionAttr.array.length < usedFloats) {
    positionAttr?.dispatchEvent({ type: 'dispose' });
    const nextBuffer = new Float32Array(computeChevronBufferCapacityFloats(usedFloats));
    positionAttr = new BufferAttribute(nextBuffer, 3);
    positionAttr.setUsage(DynamicDrawUsage);
    geo.setAttribute('position', positionAttr);
  }

  const targetArray = positionAttr.array as Float32Array;
  for (let i = 0; i < usedFloats; i += 1) {
    targetArray[i] = positions[i] ?? 0;
  }
  positionAttr.clearUpdateRanges();
  positionAttr.addUpdateRange(0, usedFloats);
  positionAttr.needsUpdate = true;
  geo.setDrawRange(0, vertexCount);
  line.visible = true;
}

function createDynamicChevronLineSegments(
  initialPositions: readonly number[],
  color: number,
  opacity: number,
): LineSegments {
  const geo = new BufferGeometry();
  const initialBuffer = new Float32Array(
    computeChevronBufferCapacityFloats(initialPositions.length),
  );
  const positionAttr = new BufferAttribute(initialBuffer, 3);
  positionAttr.setUsage(DynamicDrawUsage);
  geo.setAttribute('position', positionAttr);
  const mat = new LineBasicMaterial({ color, transparent: true, opacity, depthTest: false });
  const line = new LineSegments(geo, mat);
  line.frustumCulled = false;
  updateSegmentLinePositions(line, initialPositions);
  return line;
}

function disposeMaterial(mat: Material | Material[]): void {
  if (Array.isArray(mat)) {
    for (const item of mat) item.dispose();
    return;
  }
  mat.dispose();
}

export class EditorWaterOverlaySystem {
  readonly group = new Group();
  private readonly handleMeshes: Mesh[] = [];
  private readonly animatedRivers: AnimatedRiverOverlay[] = [];
  private readonly sphereGeo = new SphereGeometry(0.95, 14, 12);
  private readonly elevationGeo = new OctahedronGeometry(1.35, 0);
  private readonly wingGeo = new BoxGeometry(1.15, 0.75, 1.15);
  private lastScrollSec = 0;

  constructor(
    private readonly store: DocumentStore,
    private readonly sampleTerrainHeight: (x: number, z: number) => number,
  ) {
    this.group.name = 'EditorWaterOverlayGroup';
  }

  getHandleMeshes = (): readonly Mesh[] => this.handleMeshes;

  private clearGroup(): void {
    for (
      let child = this.group.children.at(-1);
      child !== undefined;
      child = this.group.children.at(-1)
    ) {
      this.group.remove(child);
      if (child instanceof Line || child instanceof LineSegments) {
        (child.geometry as BufferGeometry).dispose();
        disposeMaterial(child.material as Material | Material[]);
      } else if (child instanceof Mesh) {
        if (
          child.geometry !== this.sphereGeo &&
          child.geometry !== this.elevationGeo &&
          child.geometry !== this.wingGeo
        ) {
          (child.geometry as BufferGeometry).dispose();
        }
        disposeMaterial(child.material as Material | Material[]);
      }
    }
    this.handleMeshes.length = 0;
    this.animatedRivers.length = 0;
  }

  private addLineFromCoords(
    coords: number[],
    color: number,
    opacity: number,
    asSegments = false,
  ): Line | LineSegments | null {
    if (coords.length < 6) return null;
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(coords, 3));
    const mat = new LineBasicMaterial({ color, transparent: true, opacity, depthTest: false });
    const obj = asSegments ? new LineSegments(geo, mat) : new Line(geo, mat);
    this.group.add(obj);
    return obj;
  }

  private addDynamicChevronLine(
    initialPositions: readonly number[],
    color: number,
    opacity: number,
  ): LineSegments {
    const line = createDynamicChevronLineSegments(initialPositions, color, opacity);
    this.group.add(line);
    return line;
  }

  private addHandleMesh(
    geo: BufferGeometry,
    x: number,
    y: number,
    z: number,
    color: number,
    selected: boolean,
    scale: number,
    tag: SplineHandleTag,
  ): void {
    const mesh = new Mesh(
      geo,
      new MeshBasicMaterial({
        color: selected ? SELECTED_HANDLE_COLOR : color,
        transparent: true,
        opacity: selected ? 1 : 0.9,
        depthTest: false,
      }),
    );
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(selected ? scale * 1.25 : scale);
    mesh.userData['splineHandle'] = tag;
    this.group.add(mesh);
    this.handleMeshes.push(mesh);
  }

  private buildLakeOverlay(lake: LakeWaterBody, selection: StudioSelection): void {
    const active = selection?.kind === 'waterBody' && selection.waterBodyId === lake.id;
    const surfaceY = resolveLakeEffectiveElevationM(lake, this.sampleTerrainHeight);

    const previewGeo = buildClosedBasinPreviewGeometry(lake.pointsXzM, surfaceY + 0.14);
    if (previewGeo) {
      const previewMat = new MeshBasicMaterial({
        color: lake.enabled ? LAKE_COLOR : 0x64748b,
        transparent: true,
        opacity: active ? 0.38 : lake.enabled ? 0.2 : 0.08,
        side: DoubleSide,
        depthWrite: false,
      });
      this.group.add(new Mesh(previewGeo, previewMat));
    }

    const ring = sampleCentripetalCatmullRom(lake.pointsXzM, true, 10);
    if (ring.length >= 2) {
      const coords: number[] = [];
      for (const [x, z] of ring) coords.push(x, surfaceY + 0.32, z);
      const first = ring[0];
      if (first) coords.push(first[0], surfaceY + 0.32, first[1]);
      this.addLineFromCoords(coords, lake.enabled ? LAKE_COLOR : 0x64748b, active ? 0.95 : 0.65);
    }

    lake.pointsXzM.forEach(([x, z], pointIndex) => {
      const ptSelected =
        active &&
        (selection.handlePart === undefined || selection.handlePart === 'center') &&
        (selection.pointIndex === undefined
          ? pointIndex === 0
          : selection.pointIndex === pointIndex);
      this.addHandleMesh(this.sphereGeo, x, surfaceY + 0.45, z, LAKE_COLOR, ptSelected, 0.95, {
        kind: 'waterBody',
        waterBodyId: lake.id,
        pointIndex,
        handlePart: 'center',
      });
    });

    if (active) {
      const [cx, cz] = computePolygonCentroidXz(lake.pointsXzM);
      const elevY = surfaceY + LAKE_ELEVATION_HANDLE_LIFT_M;
      this.addLineFromCoords(
        [cx, surfaceY + 0.14, cz, cx, elevY, cz],
        ELEVATION_HANDLE_COLOR,
        0.9,
        true,
      );
      this.addHandleMesh(
        this.elevationGeo,
        cx,
        elevY,
        cz,
        ELEVATION_HANDLE_COLOR,
        selection.handlePart === 'elevation',
        1.0,
        { kind: 'waterBody', waterBodyId: lake.id, pointIndex: 0, handlePart: 'elevation' },
      );
    }
  }

  private buildRiverOverlay(
    river: RiverWaterBody,
    recipe: TerrainRecipe,
    selection: StudioSelection,
  ): void {
    const active = selection?.kind === 'waterBody' && selection.waterBodyId === river.id;
    const confluence = detectRiverConfluence(river, recipe, this.sampleTerrainHeight);
    const samples = sampleRiverPreviewCurve({
      nodes: river.nodes,
      minHydraulicSlope: river.minHydraulicSlope,
      incisionDepthM: river.incisionDepthM,
      flowSpeedScale: river.flowSpeedScale,
      sampleTerrainHeight: this.sampleTerrainHeight,
      confluenceElevationM: confluence?.targetElevationM,
      subdivisionsPerSegment: 10,
    });

    const ribbonGeo = buildRiverRibbonPreviewGeometry(samples, 0.18);
    if (ribbonGeo) {
      const ribbonMat = new MeshBasicMaterial({
        color: river.enabled ? RIVER_COLOR : 0x64748b,
        transparent: true,
        opacity: active ? 0.42 : river.enabled ? 0.22 : 0.08,
        side: DoubleSide,
        depthWrite: false,
      });
      this.group.add(new Mesh(ribbonGeo, ribbonMat));
    }

    if (samples.length >= 2) {
      const centerCoords: number[] = [];
      for (const s of samples) centerCoords.push(s.x, s.y + 0.35, s.z);
      this.addLineFromCoords(
        centerCoords,
        river.enabled ? RIVER_COLOR : 0x64748b,
        active ? 0.95 : 0.65,
      );

      const batch = buildRiverFlowChevrons(samples, this.lastScrollSec);
      const slowLine = this.addDynamicChevronLine(
        batch.slowPositions,
        FLOW_COLOR_SLOW_HEX,
        active ? 0.95 : 0.72,
      );
      const moderateLine = this.addDynamicChevronLine(
        batch.moderatePositions,
        FLOW_COLOR_MODERATE_HEX,
        active ? 0.95 : 0.72,
      );
      const rapidLine = this.addDynamicChevronLine(
        batch.rapidPositions,
        FLOW_COLOR_RAPID_HEX,
        active ? 1.0 : 0.78,
      );
      this.animatedRivers.push({ samples, slowLine, moderateLine, rapidLine });
    }

    const rawPts = river.nodes.map((n) => n.xzM);
    river.nodes.forEach((node, pointIndex) => {
      const sampleIdx = Math.min(samples.length - 1, pointIndex * 10);
      const y =
        samples[sampleIdx]?.y ??
        this.sampleTerrainHeight(node.xzM[0], node.xzM[1]) -
          river.incisionDepthM +
          node.elevationOffsetM;
      const ptSelected =
        active &&
        (selection.handlePart === undefined || selection.handlePart === 'center') &&
        (selection.pointIndex === undefined
          ? pointIndex === 0
          : selection.pointIndex === pointIndex);
      this.addHandleMesh(
        this.sphereGeo,
        node.xzM[0],
        y + 0.55,
        node.xzM[1],
        RIVER_COLOR,
        ptSelected,
        0.95,
        { kind: 'waterBody', waterBodyId: river.id, pointIndex, handlePart: 'center' },
      );

      if (active) {
        const [nx, nz] = computeNodeLateralNormalXz(rawPts, pointIndex);
        const lx = node.xzM[0] + nx * node.halfWidthM;
        const lz = node.xzM[1] + nz * node.halfWidthM;
        const rx = node.xzM[0] - nx * node.halfWidthM;
        const rz = node.xzM[1] - nz * node.halfWidthM;
        this.addLineFromCoords(
          [lx, y + 0.5, lz, rx, y + 0.5, rz],
          WIDTH_WING_HANDLE_COLOR,
          0.75,
          true,
        );
        this.addHandleMesh(
          this.wingGeo,
          lx,
          y + 0.55,
          lz,
          WIDTH_WING_HANDLE_COLOR,
          selection.pointIndex === pointIndex && selection.handlePart === 'widthLeft',
          0.95,
          { kind: 'waterBody', waterBodyId: river.id, pointIndex, handlePart: 'widthLeft' },
        );
        this.addHandleMesh(
          this.wingGeo,
          rx,
          y + 0.55,
          rz,
          WIDTH_WING_HANDLE_COLOR,
          selection.pointIndex === pointIndex && selection.handlePart === 'widthRight',
          0.95,
          { kind: 'waterBody', waterBodyId: river.id, pointIndex, handlePart: 'widthRight' },
        );
      }
    });
  }

  private buildCoastlineOverlay(recipe: TerrainRecipe, selection: StudioSelection): void {
    const ocean = recipe.ocean;
    if (!ocean.enabled || ocean.coastlinePointsXzM.length < 4) return;
    const active = selection?.kind === 'coastline';
    const seaY = ocean.seaLevelM;

    const halfBandM = Math.max(12, ocean.coastalBeachWidthM * 1.4);
    const ribbonGeo = buildCoastlineRibbonPreviewGeometry(
      ocean.coastlinePointsXzM,
      seaY,
      halfBandM,
      0.28,
    );
    if (ribbonGeo) {
      const ribbonMat = new MeshBasicMaterial({
        color: COASTLINE_COLOR,
        transparent: true,
        opacity: active ? 0.34 : 0.16,
        side: DoubleSide,
        depthWrite: false,
      });
      this.group.add(new Mesh(ribbonGeo, ribbonMat));
    }

    const ring = sampleCentripetalCatmullRom(ocean.coastlinePointsXzM, true, 10);
    if (ring.length >= 2) {
      const coords: number[] = [];
      for (const [x, z] of ring) coords.push(x, seaY + 0.45, z);
      const first = ring[0];
      if (first) coords.push(first[0], seaY + 0.45, first[1]);
      this.addLineFromCoords(coords, COASTLINE_COLOR, active ? 0.98 : 0.68);
    }

    ocean.coastlinePointsXzM.forEach(([x, z], pointIndex) => {
      const ptSelected =
        active &&
        (selection.pointIndex === undefined
          ? pointIndex === 0
          : selection.pointIndex === pointIndex);
      this.addHandleMesh(
        this.sphereGeo,
        x,
        seaY + 0.55,
        z,
        COASTLINE_COLOR,
        ptSelected,
        active ? 3.2 : 2.1,
        { kind: 'coastline', pointIndex },
      );
    });
  }

  private buildCreationDraftOverlay(
    mode: WaterCreationMode,
    draftPoints: ReadonlyArray<readonly [number, number]>,
  ): void {
    if (!mode || draftPoints.length === 0) return;
    const closed = mode === 'lake-polygon' && draftPoints.length >= 3;
    const coords: number[] = [];
    for (const [x, z] of draftPoints) {
      coords.push(x, this.sampleTerrainHeight(x, z) + 0.5, z);
    }
    if (closed && draftPoints[0]) {
      const first = draftPoints[0];
      coords.push(first[0], this.sampleTerrainHeight(first[0], first[1]) + 0.5, first[1]);
    }
    if (coords.length >= 6) {
      this.addLineFromCoords(coords, DRAFT_COLOR, 0.95);
    }
    for (const [x, z] of draftPoints) {
      const m = new Mesh(
        this.sphereGeo,
        new MeshBasicMaterial({
          color: DRAFT_COLOR,
          transparent: true,
          opacity: 0.95,
          depthTest: false,
        }),
      );
      m.position.set(x, this.sampleTerrainHeight(x, z) + 0.6, z);
      m.scale.setScalar(0.8);
      this.group.add(m);
    }
  }

  rebuild(
    selection: StudioSelection,
    creationDraft?: {
      mode: WaterCreationMode;
      points: ReadonlyArray<readonly [number, number]>;
    },
    forceOceanBox = false,
  ): void {
    this.clearGroup();
    const { recipe } = getActiveTerrainRecipeEntry(this.store);
    if (!recipe) return;

    const showOceanBox =
      recipe.ocean.enabled &&
      (forceOceanBox ||
        selection?.kind === 'coastline' ||
        (selection?.kind === 'world' && selection.section === 'water'));
    if (showOceanBox) {
      this.group.add(
        buildOceanAirWallBoundaryLine(recipe.ocean.airWallHalfExtentM, recipe.ocean.seaLevelM),
      );
      this.buildCoastlineOverlay(recipe, selection);
    }

    for (const body of recipe.waterBodies) {
      if (body.kind === 'Lake') {
        this.buildLakeOverlay(body, selection);
      } else if (body.kind === 'River') {
        this.buildRiverOverlay(body, recipe, selection);
      } else {
        const active = selection?.kind === 'waterBody' && selection.waterBodyId === body.id;
        const ring = sampleCentripetalCatmullRom(body.pointsXzM, true, 8);
        if (ring.length >= 2) {
          const coords: number[] = [];
          for (const [x, z] of ring) coords.push(x, this.sampleTerrainHeight(x, z) + 0.4, z);
          const first = ring[0];
          if (first)
            coords.push(first[0], this.sampleTerrainHeight(first[0], first[1]) + 0.4, first[1]);
          this.addLineFromCoords(
            coords,
            body.enabled ? ISLAND_COLOR : 0x64748b,
            active ? 0.95 : 0.65,
          );
        }
        body.pointsXzM.forEach(([x, z], pointIndex) => {
          const ptSelected =
            active &&
            (selection.pointIndex === undefined
              ? pointIndex === 0
              : selection.pointIndex === pointIndex);
          this.addHandleMesh(
            this.sphereGeo,
            x,
            this.sampleTerrainHeight(x, z) + 0.5,
            z,
            ISLAND_COLOR,
            ptSelected,
            0.9,
            { kind: 'waterBody', waterBodyId: body.id, pointIndex, handlePart: 'center' },
          );
        });
      }
    }

    if (creationDraft) {
      this.buildCreationDraftOverlay(creationDraft.mode, creationDraft.points);
    }
  }

  tick(elapsedSec: number): void {
    this.lastScrollSec = elapsedSec;
    if (!this.group.visible || this.animatedRivers.length === 0) return;
    for (const item of this.animatedRivers) {
      const batch = buildRiverFlowChevrons(item.samples, elapsedSec);
      updateSegmentLinePositions(item.slowLine, batch.slowPositions);
      updateSegmentLinePositions(item.moderateLine, batch.moderatePositions);
      updateSegmentLinePositions(item.rapidLine, batch.rapidPositions);
    }
  }

  dispose(): void {
    this.clearGroup();
    this.sphereGeo.dispose();
    this.elevationGeo.dispose();
    this.wingGeo.dispose();
  }
}

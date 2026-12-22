import {
  BoxGeometry,
  BufferGeometry,
  DoubleSide,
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
  type Scene,
} from 'three/webgpu';
import type { DocumentStore, TerrainConstraint } from '@free-world/shared';
import { getActiveTerrainRecipeEntry } from '../state/level-actions';
import type { StudioSelection, WaterCreationMode } from '../state/studio-types';
import {
  appendSplinePoint,
  computeSplineSelectionBounds,
  CONSTRAINT_ELEVATION_HANDLE_LIFT_M,
  deleteActiveSplinePoint,
  getActiveSplinePointWorldPos,
  readSplineHandleTag,
  updateSplinePointPosition,
  type SplineHandleTag,
} from './spline-mutations';
import { EditorWaterOverlaySystem } from './water-handles';
import {
  buildConstraintRibbonPreviewGeometry,
  computeNodeLateralNormalXz,
  sampleConstraintRibbonCurve,
} from './water-preview-geometry';

export { readSplineHandleTag, type SplineHandleTag };

const CONSTRAINT_COLORS: Record<TerrainConstraint['kind'], number> = {
  Road: 0xf59e0b,
  Platform: 0x38bdf8,
  Flatten: 0x34d399,
};
const MOUNTAIN_COLOR = 0xa78bfa;
const ELEVATION_HANDLE_COLOR = 0xfef08a;
const WIDTH_WING_HANDLE_COLOR = 0xfb923c;
const SELECTED_HANDLE_COLOR = 0xffffff;

function disposeObjectMaterial(material: Material | Material[]): void {
  if (Array.isArray(material)) {
    for (const item of material) {
      item.dispose();
    }
    return;
  }
  material.dispose();
}

export class EditorSplineSystem {
  readonly group = new Group();
  readonly waterOverlay: EditorWaterOverlaySystem;
  private readonly handleMeshes: Mesh[] = [];
  private readonly handleGeo = new SphereGeometry(0.85, 14, 12);
  private readonly elevationGeo = new OctahedronGeometry(1.15, 0);
  private readonly wingGeo = new BoxGeometry(1.0, 0.65, 1.0);
  private visibleEnabled = true;

  constructor(
    private readonly scene: Scene,
    private readonly store: DocumentStore,
    private readonly sampleTerrainHeight: (x: number, z: number) => number,
  ) {
    this.group.name = 'EditorSplineGroup';
    this.group.visible = false;
    this.waterOverlay = new EditorWaterOverlaySystem(store, sampleTerrainHeight);
    this.waterOverlay.group.visible = false;
    this.scene.add(this.group, this.waterOverlay.group);
  }

  setSplinesVisible(visible: boolean, editActive: boolean): void {
    this.visibleEnabled = visible;
    const shown = editActive && visible;
    this.group.visible = shown;
    this.waterOverlay.group.visible = shown;
  }

  isSplinesVisible = (): boolean => this.visibleEnabled;
  getHandleMeshes = (): readonly Mesh[] => [
    ...this.handleMeshes,
    ...this.waterOverlay.getHandleMeshes(),
  ];

  private clearGroup(): void {
    for (
      let child = this.group.children.at(-1);
      child !== undefined;
      child = this.group.children.at(-1)
    ) {
      this.group.remove(child);
      if (child instanceof Line || child instanceof LineSegments) {
        (child.geometry as BufferGeometry).dispose();
        disposeObjectMaterial(child.material as Material | Material[]);
      } else if (child instanceof Mesh) {
        if (
          child.geometry !== this.handleGeo &&
          child.geometry !== this.elevationGeo &&
          child.geometry !== this.wingGeo
        ) {
          (child.geometry as BufferGeometry).dispose();
        }
        disposeObjectMaterial(child.material as Material | Material[]);
      }
    }
    this.handleMeshes.length = 0;
  }

  private addLineFromCoords(
    coords: number[],
    color: number,
    opacity: number,
    asSegments = false,
  ): void {
    if (coords.length < 6) return;
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(coords, 3));
    const mat = new LineBasicMaterial({ color, transparent: true, opacity, depthTest: false });
    this.group.add(asSegments ? new LineSegments(geo, mat) : new Line(geo, mat));
  }

  private buildConformingLine(
    pointsXz: ReadonlyArray<readonly [number, number]>,
    color: number,
    opacity: number,
    yLift = 0.35,
    closed = false,
  ): Line | null {
    if (pointsXz.length < 2) return null;
    const coords: number[] = [];
    const totalSegs = closed ? pointsXz.length : pointsXz.length - 1;
    for (let i = 0; i < totalSegs; i += 1) {
      const a = pointsXz[i];
      const b = pointsXz[(i + 1) % pointsXz.length];
      if (!a || !b) continue;
      const steps = Math.max(
        1,
        Math.min(48, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2.5)),
      );
      const endStep = i === totalSegs - 1 ? steps : steps - 1;
      for (let s = 0; s <= endStep; s += 1) {
        const t = s / steps;
        const x = a[0] + (b[0] - a[0]) * t;
        const z = a[1] + (b[1] - a[1]) * t;
        coords.push(x, this.sampleTerrainHeight(x, z) + yLift, z);
      }
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(coords, 3));
    return new Line(
      geo,
      new LineBasicMaterial({ color, transparent: true, opacity, depthTest: false }),
    );
  }

  private addRibbonOutlines(
    pointsXz: ReadonlyArray<readonly [number, number]>,
    halfWidthM: number,
    color: number,
    isActive: boolean,
  ): void {
    if (pointsXz.length === 0) return;
    if (pointsXz.length === 1) {
      const singlePoint = pointsXz[0];
      if (!singlePoint) return;
      const [cx, cz] = singlePoint;
      const ringPts: Array<[number, number]> = [];
      for (let i = 0; i < 24; i += 1) {
        const ang = (i / 24) * Math.PI * 2;
        ringPts.push([cx + Math.cos(ang) * halfWidthM, cz + Math.sin(ang) * halfWidthM]);
      }
      const ring = this.buildConformingLine(ringPts, color, isActive ? 0.92 : 0.55, 0.3, true);
      if (ring) this.group.add(ring);
      return;
    }

    const leftPts: Array<[number, number]> = [];
    const rightPts: Array<[number, number]> = [];
    for (let i = 0; i < pointsXz.length; i += 1) {
      const prev = pointsXz[Math.max(0, i - 1)];
      const next = pointsXz[Math.min(pointsXz.length - 1, i + 1)];
      const cur = pointsXz[i];
      if (!prev || !next || !cur) continue;
      const len = Math.hypot(next[0] - prev[0], next[1] - prev[1]) || 1;
      const nx = -(next[1] - prev[1]) / len;
      const nz = (next[0] - prev[0]) / len;
      leftPts.push([cur[0] + nx * halfWidthM, cur[1] + nz * halfWidthM]);
      rightPts.push([cur[0] - nx * halfWidthM, cur[1] - nz * halfWidthM]);
    }

    for (const line of [
      this.buildConformingLine(pointsXz, color, isActive ? 1 : 0.78, 0.38),
      this.buildConformingLine(leftPts, color, isActive ? 0.7 : 0.38, 0.28),
      this.buildConformingLine(rightPts, color, isActive ? 0.7 : 0.38, 0.28),
    ]) {
      if (line) this.group.add(line);
    }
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
        opacity: selected ? 1 : 0.88,
        depthTest: false,
      }),
    );
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(selected ? scale * 1.28 : scale);
    mesh.userData['splineHandle'] = tag;
    this.group.add(mesh);
    this.handleMeshes.push(mesh);
  }

  private buildConstraintOverlay(
    constraint: TerrainConstraint,
    constraintIndex: number,
    selection: StudioSelection,
  ): void {
    const baseColor = CONSTRAINT_COLORS[constraint.kind] ?? 0xf59e0b;
    const active =
      selection?.kind === 'constraint' && selection.constraintIndex === constraintIndex;
    const activeNodeIdx = active ? (selection.pointIndex ?? 0) : -1;

    if (constraint.nodes.length === 1) {
      const single = constraint.nodes[0];
      if (single) {
        const ringCoords: number[] = [];
        for (let i = 0; i <= 24; i += 1) {
          const ang = (i / 24) * Math.PI * 2;
          ringCoords.push(
            single.xzM[0] + Math.cos(ang) * single.halfWidthM,
            single.elevationM + 0.3,
            single.xzM[1] + Math.sin(ang) * single.halfWidthM,
          );
        }
        this.addLineFromCoords(ringCoords, baseColor, active ? 0.92 : 0.55);
      }
    } else if (constraint.nodes.length >= 2) {
      const samples = sampleConstraintRibbonCurve(constraint.nodes, 10);
      const ribbonGeo = buildConstraintRibbonPreviewGeometry(samples, 0.16);
      if (ribbonGeo) {
        const ribbonMat = new MeshBasicMaterial({
          color: baseColor,
          transparent: true,
          opacity: active ? 0.36 : 0.18,
          side: DoubleSide,
          depthWrite: false,
        });
        this.group.add(new Mesh(ribbonGeo, ribbonMat));
      }

      const centerCoords: number[] = [];
      const leftCoords: number[] = [];
      const rightCoords: number[] = [];
      for (const s of samples) {
        const nx = -s.tz;
        const nz = s.tx;
        centerCoords.push(s.x, s.y + 0.36, s.z);
        leftCoords.push(s.x + nx * s.halfWidthM, s.y + 0.26, s.z + nz * s.halfWidthM);
        rightCoords.push(s.x - nx * s.halfWidthM, s.y + 0.26, s.z - nz * s.halfWidthM);
      }
      this.addLineFromCoords(centerCoords, baseColor, active ? 1 : 0.78);
      this.addLineFromCoords(leftCoords, baseColor, active ? 0.78 : 0.42);
      this.addLineFromCoords(rightCoords, baseColor, active ? 0.78 : 0.42);
    }

    const rawPts = constraint.nodes.map((n) => n.xzM);
    constraint.nodes.forEach((node, pointIndex) => {
      const nodeSelected = active && activeNodeIdx === pointIndex;
      const centerSelected =
        nodeSelected && (selection.handlePart === undefined || selection.handlePart === 'center');
      const [x, z] = node.xzM;
      const baseY = node.elevationM + 0.45;
      this.addHandleMesh(this.handleGeo, x, baseY, z, baseColor, centerSelected, 0.95, {
        kind: 'constraint',
        constraintIndex,
        pointIndex,
        handlePart: 'center',
      });

      if (nodeSelected) {
        const elevY = node.elevationM + CONSTRAINT_ELEVATION_HANDLE_LIFT_M;
        this.addLineFromCoords([x, baseY, z, x, elevY, z], ELEVATION_HANDLE_COLOR, 0.92, true);
        this.addHandleMesh(
          this.elevationGeo,
          x,
          elevY,
          z,
          ELEVATION_HANDLE_COLOR,
          selection.handlePart === 'elevation',
          1.0,
          { kind: 'constraint', constraintIndex, pointIndex, handlePart: 'elevation' },
        );

        const [nx, nz] = computeNodeLateralNormalXz(rawPts, pointIndex);
        const lx = x + nx * node.halfWidthM;
        const lz = z + nz * node.halfWidthM;
        const rx = x - nx * node.halfWidthM;
        const rz = z - nz * node.halfWidthM;
        this.addLineFromCoords([lx, baseY, lz, rx, baseY, rz], WIDTH_WING_HANDLE_COLOR, 0.8, true);
        this.addHandleMesh(
          this.wingGeo,
          lx,
          baseY,
          lz,
          WIDTH_WING_HANDLE_COLOR,
          selection.handlePart === 'widthLeft',
          0.95,
          { kind: 'constraint', constraintIndex, pointIndex, handlePart: 'widthLeft' },
        );
        this.addHandleMesh(
          this.wingGeo,
          rx,
          baseY,
          rz,
          WIDTH_WING_HANDLE_COLOR,
          selection.handlePart === 'widthRight',
          0.95,
          { kind: 'constraint', constraintIndex, pointIndex, handlePart: 'widthRight' },
        );
      }
    });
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
    this.waterOverlay.rebuild(selection, creationDraft, forceOceanBox);
    const { recipe } = getActiveTerrainRecipeEntry(this.store);
    if (!recipe) return;

    recipe.constraints.forEach((constraint, constraintIndex) => {
      this.buildConstraintOverlay(constraint, constraintIndex, selection);
    });

    recipe.operators.forEach((op, operatorIndex) => {
      if (op.kind !== 'DirectionalMountainMask') return;
      op.config.chains.forEach((chain, chainIndex) => {
        const active =
          selection?.kind === 'mountainChain' &&
          selection.operatorIndex === operatorIndex &&
          selection.chainIndex === chainIndex;
        this.addRibbonOutlines(
          chain.anchorsXzM,
          Math.min(45, chain.widthM * 0.35),
          MOUNTAIN_COLOR,
          active,
        );
        chain.anchorsXzM.forEach(([x, z], pointIndex) => {
          const ptSel =
            active &&
            (selection.pointIndex === undefined
              ? pointIndex === 0
              : selection.pointIndex === pointIndex);
          this.addHandleMesh(
            this.handleGeo,
            x,
            this.sampleTerrainHeight(x, z) + 0.65,
            z,
            MOUNTAIN_COLOR,
            ptSel,
            0.92,
            {
              kind: 'mountainChain',
              operatorIndex,
              chainIndex,
              pointIndex,
            },
          );
        });
      });
    });
  }

  tick(elapsedSec: number): void {
    this.waterOverlay.tick(elapsedSec);
  }

  getActivePointWorldPos = (sel: StudioSelection) =>
    getActiveSplinePointWorldPos(this.store, sel, this.sampleTerrainHeight);
  updatePointPosition = (sel: StudioSelection, x: number, z: number, y?: number) =>
    updateSplinePointPosition(this.store, sel, x, z, y, this.sampleTerrainHeight);
  appendPoint = (sel: StudioSelection, x: number, z: number) =>
    appendSplinePoint(this.store, sel, x, z, this.sampleTerrainHeight);
  deleteActivePoint = (sel: StudioSelection) => deleteActiveSplinePoint(this.store, sel);
  computeBounds = (sel: StudioSelection) =>
    computeSplineSelectionBounds(this.store, sel, this.sampleTerrainHeight);

  dispose(): void {
    this.clearGroup();
    this.waterOverlay.dispose();
    this.scene.remove(this.group, this.waterOverlay.group);
    this.handleGeo.dispose();
    this.elevationGeo.dispose();
    this.wingGeo.dispose();
  }
}

import {
  Box3,
  Box3Helper,
  BoxGeometry,
  Color,
  GridHelper,
  Group,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  type Raycaster,
  RingGeometry,
  SphereGeometry,
  type Vector2,
  Vector3,
  type Material,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
} from 'three/webgpu';
import type { GameplaySession } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';
import { isInstanceVisibleInLevel } from '../state/level-actions';

const MARKER_COLORS: Record<string, number> = {
  'gameplay/player_spawn': 0x38bdf8,
  'gameplay/enemy_spawn': 0xf87171,
  'gameplay/encounter_trigger': 0xfacc15,
  'gameplay/objective_beacon': 0x34d399,
};

export class StudioSpatialHelpers {
  readonly rootGroup = new Group();
  readonly intentMarkersGroup = new Group();
  private readonly gridGroup = new Group();
  private readonly fineGrid: GridHelper;
  private readonly majorGrid: GridHelper;
  private readonly selectionBox = new Box3();
  private readonly selectionBoxHelper: Box3Helper;
  private readonly ghostGroup = new Group();
  private readonly markerObjects = new Map<string, Group>();
  private gridEnabled = true;

  constructor(private readonly scene: Scene) {
    this.rootGroup.name = 'StudioSpatialHelpers';
    this.intentMarkersGroup.name = 'EditorIntentMarkers';
    this.gridGroup.name = 'EditorReferenceGrid';

    this.fineGrid = new GridHelper(120, 120, 0x525252, 0x333333);
    this.majorGrid = new GridHelper(600, 60, 0x737373, 0x454545);
    this.configureGridMaterial(this.fineGrid, 0.28);
    this.configureGridMaterial(this.majorGrid, 0.42);
    this.gridGroup.add(this.majorGrid, this.fineGrid);

    this.selectionBoxHelper = new Box3Helper(this.selectionBox, new Color(0x38bdf8));
    this.selectionBoxHelper.visible = false;
    const boxMat = this.selectionBoxHelper.material as Material;
    boxMat.depthTest = false;
    boxMat.transparent = true;
    (boxMat as Material & { opacity: number }).opacity = 0.92;

    this.ghostGroup.name = 'EditorAssetDropGhost';
    this.ghostGroup.visible = false;
    const ghostBox = new Mesh(
      new BoxGeometry(1.3, 1.3, 1.3),
      new MeshBasicMaterial({
        color: 0x34d399,
        wireframe: true,
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      }),
    );
    ghostBox.position.y = 0.65;
    const ghostRing = new Mesh(
      new RingGeometry(0.75, 0.98, 28),
      new MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      }),
    );
    ghostRing.rotation.x = -Math.PI / 2;
    ghostRing.position.y = 0.04;
    this.ghostGroup.add(ghostBox, ghostRing);

    this.rootGroup.add(
      this.gridGroup,
      this.intentMarkersGroup,
      this.selectionBoxHelper,
      this.ghostGroup,
    );
    this.rootGroup.visible = false;
    this.scene.add(this.rootGroup);
  }

  private configureGridMaterial(grid: GridHelper, baseOpacity: number): void {
    const rawMaterial = grid.material as Material | Material[];
    const mats = Array.isArray(rawMaterial) ? rawMaterial : [rawMaterial];
    for (const mat of mats) {
      mat.transparent = true;
      mat.depthWrite = false;
      mat.opacity = baseOpacity;
    }
  }

  setEditActive(active: boolean): void {
    this.rootGroup.visible = active;
    if (!active) {
      this.ghostGroup.visible = false;
      this.selectionBoxHelper.visible = false;
    }
  }

  setGridEnabled(enabled: boolean): void {
    this.gridEnabled = enabled;
    this.gridGroup.visible = enabled;
  }

  isGridEnabled(): boolean {
    return this.gridEnabled;
  }

  updateAdaptiveGrid(
    camera: PerspectiveCamera,
    sampleTerrainHeight: (x: number, z: number) => number,
  ): void {
    if (!this.rootGroup.visible || !this.gridEnabled) return;
    const snapX = Math.round(camera.position.x / 10) * 10;
    const snapZ = Math.round(camera.position.z / 10) * 10;
    const groundY = sampleTerrainHeight(snapX, snapZ);
    const heightAboveGround = Math.abs(camera.position.y - groundY);
    this.gridGroup.position.set(snapX, groundY + 0.03, snapZ);

    const fineFade = 1 - MathUtils.smoothstep(heightAboveGround, 25, 95);
    const majorFade = 1 - MathUtils.smoothstep(heightAboveGround, 160, 520);
    this.fineGrid.visible = fineFade > 0.02;
    this.majorGrid.visible = majorFade > 0.02;
    this.configureGridMaterial(this.fineGrid, 0.28 * fineFade);
    this.configureGridMaterial(this.majorGrid, 0.42 * majorFade);
  }

  syncIntentMarkers(
    store: DocumentStore,
    sampleTerrainHeight: (x: number, z: number) => number,
  ): void {
    for (const grp of this.markerObjects.values()) {
      this.intentMarkersGroup.remove(grp);
    }
    this.markerObjects.clear();

    const state = store.getState();
    const level = state.getEffectiveState('level');
    const prefabs = state.getEffectiveState('prefabs');

    for (const inst of level.instances) {
      const def = prefabs.prefabs[inst.prefab];
      if (def?.source.kind !== 'Concrete' || def.source.spec.body.kind !== 'IntentMarker') {
        continue;
      }
      const geo =
        inst.prefab === 'gameplay/encounter_trigger'
          ? new BoxGeometry(1.4, 1.4, 1.4)
          : new SphereGeometry(0.48, 14, 10);
      const mat = new MeshBasicMaterial({
        color: MARKER_COLORS[inst.prefab] ?? 0x34d399,
        wireframe: true,
        transparent: true,
        opacity: 0.9,
      });
      const grp = new Group();
      grp.name = `Marker_${inst.id}`;
      grp.visible = isInstanceVisibleInLevel(inst, level);
      grp.userData['instanceId'] = inst.id;
      const mesh = new Mesh(geo, mat);
      mesh.userData['instanceId'] = inst.id;
      grp.add(mesh);

      const [tx, ty, tz] = inst.transform.translation;
      const yOffset =
        def.source.spec.placement?.kind === 'TerrainGrounded'
          ? def.source.spec.placement.yOffset
          : 0.5;
      const groundY = sampleTerrainHeight(tx, tz) + Math.max(0.45, yOffset);
      grp.position.set(tx, ty === 0 ? groundY : ty, tz);
      const r = inst.transform.rotation;
      grp.quaternion.set(r.x, r.y, r.z, r.w);
      grp.scale.set(...inst.transform.scale);

      this.intentMarkersGroup.add(grp);
      this.markerObjects.set(inst.id, grp);
    }
  }

  getMarkerObject(instanceId: string): Group | undefined {
    return this.markerObjects.get(instanceId);
  }

  updateSelectionBox(
    selectedIds: readonly string[],
    resolveObject: (id: string) => Object3D | null,
  ): Box3 | null {
    if (!this.rootGroup.visible || selectedIds.length === 0) {
      this.selectionBoxHelper.visible = false;
      return null;
    }

    this.selectionBox.makeEmpty();
    const itemBox = new Box3();
    let count = 0;

    for (const id of selectedIds) {
      const obj = resolveObject(id);
      if (!obj || !obj.visible) continue;
      obj.updateMatrixWorld(true);
      itemBox.setFromObject(obj);
      if (itemBox.isEmpty()) {
        const pos = obj.getWorldPosition(new Vector3());
        itemBox.setFromCenterAndSize(pos, new Vector3(1, 1, 1));
      }
      this.selectionBox.union(itemBox);
      count += 1;
    }

    if (count === 0 || this.selectionBox.isEmpty()) {
      this.selectionBoxHelper.visible = false;
      return null;
    }

    this.selectionBox.expandByScalar(0.08);
    this.selectionBoxHelper.visible = true;
    return this.selectionBox.clone();
  }

  setGhostPreview(worldPos: readonly [number, number, number] | null): void {
    if (!worldPos || !this.rootGroup.visible) {
      this.ghostGroup.visible = false;
      return;
    }
    this.ghostGroup.position.set(worldPos[0], worldPos[1], worldPos[2]);
    this.ghostGroup.visible = true;
  }

  dispose(): void {
    this.scene.remove(this.rootGroup);
    this.markerObjects.clear();
  }
}

export function raycastGroundAndProps(params: {
  raycaster: Raycaster;
  camera: PerspectiveCamera;
  ndc: Vector2;
  gameplaySession?: GameplaySession | undefined;
  sampleTerrainHeight: (x: number, z: number) => number;
  includeProps?: boolean | undefined;
}): [number, number, number] | null {
  const { raycaster, camera, ndc, gameplaySession, sampleTerrainHeight, includeProps } = params;
  raycaster.setFromCamera(ndc, camera);
  const ray = raycaster.ray;

  let propHitDist = Infinity;
  let propHitPos: [number, number, number] | null = null;

  if (includeProps && gameplaySession) {
    const hits = raycaster.intersectObjects(gameplaySession.worldProps.group.children, true);
    if (hits[0]) {
      propHitDist = hits[0].distance;
      propHitPos = [hits[0].point.x, hits[0].point.y, hits[0].point.z];
    }
  }

  const p = new Vector3();
  const maxDist = 850;
  const step = 2.5;
  let prevT = 0.4;
  p.copy(ray.origin).addScaledVector(ray.direction, prevT);
  let prevDiff = p.y - sampleTerrainHeight(p.x, p.z);

  for (let t = step; t <= maxDist; t += step) {
    p.copy(ray.origin).addScaledVector(ray.direction, t);
    const diff = p.y - sampleTerrainHeight(p.x, p.z);
    if (prevDiff >= 0 && diff <= 0) {
      let lo = prevT;
      let hi = t;
      for (let iter = 0; iter < 10; iter += 1) {
        const mid = (lo + hi) * 0.5;
        p.copy(ray.origin).addScaledVector(ray.direction, mid);
        if (p.y - sampleTerrainHeight(p.x, p.z) > 0) lo = mid;
        else hi = mid;
      }
      const hitT = (lo + hi) * 0.5;
      if (propHitPos && propHitDist < hitT) return propHitPos;
      p.copy(ray.origin).addScaledVector(ray.direction, hitT);
      return [p.x, sampleTerrainHeight(p.x, p.z), p.z];
    }
    prevT = t;
    prevDiff = diff;
  }

  if (propHitPos) return propHitPos;

  if (Math.abs(ray.direction.y) > 1e-3) {
    const baseH = sampleTerrainHeight(ray.origin.x, ray.origin.z);
    const tPlane = (baseH - ray.origin.y) / ray.direction.y;
    if (tPlane > 0 && tPlane < 1200) {
      p.copy(ray.origin).addScaledVector(ray.direction, tPlane);
      return [p.x, sampleTerrainHeight(p.x, p.z), p.z];
    }
  }
  return null;
}

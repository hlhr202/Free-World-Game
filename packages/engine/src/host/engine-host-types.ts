import { Matrix4, Quaternion, Vector3, type PerspectiveCamera, type Scene } from 'three/webgpu';
import { DEFAULT_GAMEPLAY_CATALOG, type DocumentStore, type RiverNode } from '@free-world/shared';
import type { EditorHandle, EditorMode } from '../core/editor-host';
import type { LiveDebugSnapshot } from '../core/live-debug-bridge';
import type {
  TerrainBuildState,
  TerrainBuildStatus,
  TerrainHotRebuildController,
} from '../core/terrain-hot-rebuild';
import {
  CAMERA_INITIAL_PITCH,
  CAMERA_INITIAL_YAW,
  evaluateCameraRigMath,
} from '../gameplay/camera/camera-rig';
import { resolvePlayerSpawnFromLevel } from '../gameplay/gameplay-session-views';
import type {
  CloudNoiseBuildState,
  CloudNoiseBuildStatus,
} from '../rendering/clouds/cloud-textures';
import type { QualityTier } from '../rendering/quality';

export type { CloudNoiseBuildState, CloudNoiseBuildStatus, TerrainBuildState, TerrainBuildStatus };

export interface EditorCameraPose {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  fov: number;
  orthographic?: boolean | undefined;
  orthoHalfHeight?: number | undefined;
  target?: [number, number, number] | undefined;
}

export type CameraPose = EditorCameraPose;

export interface EngineHostChildElementLike {
  readonly parentElement: unknown;
  readonly style: {
    display: string;
    width: string;
    height: string;
  };
}

export interface EngineHostViewportElementLike<TChild = Node> extends EngineHostChildElementLike {
  readonly isConnected: boolean;
  readonly clientWidth: number;
  readonly clientHeight: number;
  getBoundingClientRect?: () => { readonly width: number; readonly height: number };
  prepend(...nodes: TChild[]): void;
  append(...nodes: TChild[]): void;
}

export interface EngineHostInputPort {
  releasePointerLock(): void;
}

export interface EngineHostGameplayPort<TOverlayNode = HTMLElement> {
  readonly hud: {
    readonly root: TOverlayNode & { readonly style: { display: string } };
  };
  readonly debugGizmos: {
    readonly perfOverlay: TOverlayNode;
    setCombatGizmosVisible(visible: boolean): void;
    isCombatGizmosVisible(): boolean;
    setPhysicsGizmosVisible(visible: boolean): void;
    isPhysicsGizmosVisible(): boolean;
    setPerfOverlayVisible(visible: boolean): void;
    isPerfOverlayVisible(): boolean;
  };
  setEditMode(editMode: boolean): void;
  setPaused(paused: boolean): void;
  syncEditModeActorsFromLevel(): void;
  resetCombatEncounter(options?: { showToast?: boolean; syncCamera?: boolean }): void;
  spawnTestEnemyInFrontOfPlayer(archetypeId?: string, distanceM?: number): string;
}

export interface EngineHostAtmospherePort {
  readonly timeOfDay?: {
    getNormalizedTime?: () => number;
  };
  getCelestialState(): {
    readonly normalizedTime: number;
    readonly activeAnchor: string | null;
  };
  setNormalizedTime(normalizedTime: number): void;
  transitionToAnchor(anchor: string, durationSeconds?: number): unknown;
  update(dt: number): unknown;
}

export interface EngineHostCloudPort {
  getWeatherState(): { readonly targetName: string };
  setProfile(profile: string, durationSeconds?: number): void;
  getNoiseBuildState(): CloudNoiseBuildState;
  subscribeNoiseBuildState(listener: (state: CloudNoiseBuildState) => void): () => void;
}

export interface EngineHostTerrainPort {
  sampleHeightAt(x: number, z: number): number;
  setWadingHeatmapEnabled?: ((enabled: boolean) => void) | undefined;
  isWadingHeatmapEnabled?: (() => boolean) | undefined;
}

export interface EngineHostWaterPort {
  setWadingHeatmapEnabled(enabled: boolean): void;
  isWadingHeatmapEnabled(): boolean;
}

export interface EngineHost<TViewport = HTMLElement, TCanvas = HTMLCanvasElement> {
  isStudioOpen(): boolean;
  setStudioOpen(open: boolean): void;
  getMode(): EditorMode;
  setMode(mode: EditorMode): void;
  subscribe(listener: () => void): () => void;

  mountCanvasTo(
    container: (TViewport & EngineHostViewportElementLike<NoInfer<TViewport | TCanvas>>) | null,
  ): void;
  getViewportElement(): TViewport;
  getCanvas(): TCanvas;
  getViewportSize(): { width: number; height: number };

  getCamera(): PerspectiveCamera;
  getScene(): Scene;
  getEditorCameraPose(): EditorCameraPose;
  setEditorCameraPose(pose: Partial<EditorCameraPose>): void;
  resetEditorCamera(): EditorCameraPose;
  getPlayerSpawnPreviewPose(): EditorCameraPose;

  setTimeScale(scale: number): void;
  getTimeScale(): number;
  stepSingleFrame(fixedDt?: number): void;

  resetCombatEncounter(): void;
  spawnTestEnemyInFrontOfPlayer(archetypeId?: string): string;
  setCombatGizmosVisible(visible: boolean): void;
  isCombatGizmosVisible(): boolean;
  setPhysicsGizmosVisible(visible: boolean): void;
  isPhysicsGizmosVisible(): boolean;
  setPerfOverlayVisible(visible: boolean): void;
  isPerfOverlayVisible(): boolean;

  setTimeOfDay(normalizedTime: number): void;
  setTimeAnchor(anchor: string, durationSeconds?: number): void;
  getTimeOfDay(): number;
  getTimeAnchor(): string | null;
  setCloudProfile(profile: string, durationSeconds?: number): void;
  getCloudProfile(): string;
  getCloudNoiseBuildState(): CloudNoiseBuildState;
  subscribeCloudNoiseBuildState(listener: (state: CloudNoiseBuildState) => void): () => void;
  setQualityTier(tier: QualityTier): void;
  getQualityTier(): QualityTier;

  sampleTerrainHeight(x: number, z: number): number;
  setWadingHeatmapEnabled(enabled: boolean): void;
  isWadingHeatmapEnabled(): boolean;
  traceSpringRiverValley(startX: number, startZ: number): RiverNode[] | null;
  rebuildTerrainNow(): Promise<void>;
  getTerrainBuildState(): TerrainBuildState;
  subscribeTerrainBuildState(listener: (state: TerrainBuildState) => void): () => void;
  setAutoTerrainRebuild(enabled: boolean): void;
  isAutoTerrainRebuildEnabled(): boolean;

  getDiagnosticsSnapshot(): LiveDebugSnapshot | null;
  resetRenderProfilePeaks(): void;
}

export interface EngineHostController<
  TViewport = HTMLElement,
  TCanvas = HTMLCanvasElement,
> extends EngineHost<TViewport, TCanvas> {
  attachEditorHandle(handle: EditorHandle | null): void;
  pollEditorHandle(): void;
  isEditCameraActive(): boolean;
  dispose(): void;
}

export interface CreateEngineHostOptions<TViewport = HTMLElement, TCanvas = HTMLCanvasElement> {
  store: DocumentStore;
  defaultContainer: TViewport & EngineHostViewportElementLike<NoInfer<TViewport | TCanvas>>;
  canvas: TCanvas & EngineHostChildElementLike;
  scene: Scene;
  camera: PerspectiveCamera;
  input: EngineHostInputPort;
  gameplaySession: EngineHostGameplayPort<
    NoInfer<TViewport> & EngineHostViewportElementLike<NoInfer<TViewport | TCanvas>>
  >;
  atmosphere: EngineHostAtmospherePort;
  cloudSystem: EngineHostCloudPort;
  terrainSystem: EngineHostTerrainPort;
  waterSystem?: EngineHostWaterPort | undefined;
  traceSpringRiverValley?: ((startX: number, startZ: number) => RiverNode[] | null) | undefined;
  terrainRebuild: TerrainHotRebuildController;
  resizePipeline: (width: number, height: number, clampedDpr: number) => void;
  getMaxPixelRatio: () => number;
  getQualityTier: () => QualityTier;
  setQualityTier: (tier: QualityTier) => void;
  getDiagnosticsSnapshot: () => LiveDebugSnapshot | null;
  onResetRenderProfilePeaks?: (() => void) | undefined;
  onStepSingleFrame: (fixedDt: number) => void;
}

const UP = new Vector3(0, 1, 0);
const NADIR_FALLBACK_UP = new Vector3(0, 0, -1);
const DEFAULT_OVERVIEW_TARGET_XZ: readonly [number, number] = [0, -6];

export function lookAtQuaternion(
  eye: readonly [number, number, number],
  target: readonly [number, number, number],
): [number, number, number, number] {
  const horizontalSpan = Math.hypot(eye[0] - target[0], eye[2] - target[2]);
  const verticalSpan = Math.abs(eye[1] - target[1]);
  const referenceUp = horizontalSpan < 1e-4 && verticalSpan > 1e-4 ? NADIR_FALLBACK_UP : UP;
  const m = new Matrix4().lookAt(
    new Vector3(eye[0], eye[1], eye[2]),
    new Vector3(target[0], target[1], target[2]),
    referenceUp,
  );
  const q = new Quaternion().setFromRotationMatrix(m).normalize();
  return [q.x, q.y, q.z, q.w];
}

export function normalizeQuatTuple(
  q: readonly [number, number, number, number],
): [number, number, number, number] {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  return len > 1e-8 ? [q[0] / len, q[1] / len, q[2] / len, q[3] / len] : [0, 0, 0, 1];
}

export function cloneCameraPose(p: EditorCameraPose): EditorCameraPose {
  return {
    position: [p.position[0], p.position[1], p.position[2]],
    quaternion: [p.quaternion[0], p.quaternion[1], p.quaternion[2], p.quaternion[3]],
    fov: p.fov,
    orthographic: p.orthographic ?? false,
    orthoHalfHeight: p.orthoHalfHeight,
    target: p.target ? [p.target[0], p.target[1], p.target[2]] : undefined,
  };
}

export function readCameraPose(cam: PerspectiveCamera): EditorCameraPose {
  return {
    position: [cam.position.x, cam.position.y, cam.position.z],
    quaternion: normalizeQuatTuple([
      cam.quaternion.x,
      cam.quaternion.y,
      cam.quaternion.z,
      cam.quaternion.w,
    ]),
    fov: cam.fov,
    orthographic: false,
  };
}

export function buildOverviewCameraPose(terrainSystem: EngineHostTerrainPort): EditorCameraPose {
  const [tx, tz] = DEFAULT_OVERVIEW_TARGET_XZ;
  const groundY = terrainSystem.sampleHeightAt(tx, tz);
  const target: [number, number, number] = [tx, groundY + 1.5, tz];
  const position: [number, number, number] = [16, groundY + 15, -24];
  return {
    position,
    quaternion: lookAtQuaternion(position, target),
    fov: 55,
    orthographic: false,
    orthoHalfHeight: 22,
    target,
  };
}

export function applyPoseToPerspectiveCamera(cam: PerspectiveCamera, pose: EditorCameraPose): void {
  cam.position.set(pose.position[0], pose.position[1], pose.position[2]);
  cam.quaternion.set(
    pose.quaternion[0],
    pose.quaternion[1],
    pose.quaternion[2],
    pose.quaternion[3],
  );
  cam.fov = pose.fov;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
}

export function mergeEditorCameraPose(
  prev: EditorCameraPose,
  patch: Partial<EditorCameraPose>,
): EditorCameraPose {
  const nextPos: [number, number, number] = patch.position
    ? [patch.position[0], patch.position[1], patch.position[2]]
    : prev.position;
  const nextTarget = patch.target
    ? ([patch.target[0], patch.target[1], patch.target[2]] as [number, number, number])
    : prev.target;
  const nextQuat = patch.quaternion
    ? normalizeQuatTuple(patch.quaternion)
    : patch.target
      ? lookAtQuaternion(nextPos, patch.target)
      : prev.quaternion;
  return {
    position: nextPos,
    quaternion: nextQuat,
    fov: patch.fov ?? prev.fov,
    orthographic: patch.orthographic ?? prev.orthographic ?? false,
    orthoHalfHeight: patch.orthoHalfHeight ?? prev.orthoHalfHeight ?? 22,
    target: nextTarget,
  };
}

export function computeSpawnPreviewCameraPose(
  store: DocumentStore,
  terrainSystem: EngineHostTerrainPort,
): EditorCameraPose {
  const state = store.getState();
  const level = state.getEffectiveState('level');
  const gp = state.getEffectiveState('gameplay');
  const profile = gp.profiles[gp.activeProfile] ?? DEFAULT_GAMEPLAY_CATALOG.profiles.default;
  const spawn = resolvePlayerSpawnFromLevel(level);
  const spawnY = terrainSystem.sampleHeightAt(spawn.x, spawn.z);
  const yaw = spawn.hasCustomRotation ? spawn.yaw : CAMERA_INITIAL_YAW;
  const evalRes = evaluateCameraRigMath({
    playerPosition: { x: spawn.x, y: spawnY, z: spawn.z },
    yaw,
    pitch: CAMERA_INITIAL_PITCH,
    aiming: false,
    aimBlend: 0,
    dt: 0,
    config: profile.camera,
  });
  const eye: [number, number, number] = [
    evalRes.position.x,
    evalRes.position.y,
    evalRes.position.z,
  ];
  const target: [number, number, number] = [
    evalRes.lookTarget.x,
    evalRes.lookTarget.y,
    evalRes.lookTarget.z,
  ];
  return {
    position: eye,
    quaternion: lookAtQuaternion(eye, target),
    fov: 55,
    orthographic: false,
    target,
  };
}

import type { EngineHost } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';

export const STUDIO_ASSET_DRAG_MIME = 'application/x-free-world-asset';

export type StudioInspectorTab = 'node' | 'terrain' | 'combat';
export type StudioBottomTab = 'assets' | 'console' | 'profiler';
export type ViewportToolMode = 'hand' | 'translate' | 'rotate' | 'scale' | 'spline';

export type SplineHandlePart = 'center' | 'elevation' | 'widthLeft' | 'widthRight';
export type WaterHandlePart = SplineHandlePart;

export type WaterCreationMode =
  | null
  | 'lake-polygon'
  | 'river-draw'
  | 'spring-valley'
  | 'island-place';

export interface WaterConfluenceSnapInfo {
  targetName: string;
  targetKind: 'Lake' | 'Ocean';
  targetElevationM: number;
  worldX: number;
  worldZ: number;
}

export type StudioSelection =
  | { kind: 'instances'; ids: string[]; primaryId: string }
  | { kind: 'group'; groupId: string }
  | {
      kind: 'constraint';
      constraintIndex: number;
      pointIndex?: number | undefined;
      handlePart?: SplineHandlePart | undefined;
    }
  | {
      kind: 'mountainChain';
      operatorIndex: number;
      chainIndex: number;
      pointIndex?: number | undefined;
    }
  | {
      kind: 'waterBody';
      waterBodyId: string;
      pointIndex?: number | undefined;
      handlePart?: WaterHandlePart | undefined;
    }
  | { kind: 'coastline'; pointIndex?: number | undefined }
  | { kind: 'world'; section: 'terrain' | 'water' | 'combat' | 'sky' }
  | null;

export type StudioDragAssetPayload =
  | { kind: 'prefab'; prefabId: string; label: string }
  | { kind: 'externalModel'; assetPath: string; name: string; category: string };

export interface StudioLogEntry {
  id: string;
  time: string;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

export interface StudioInspectorProps {
  store: DocumentStore;
  engineHost?: EngineHost | undefined;
  mode: 'edit' | 'play';
  activeTab: StudioInspectorTab;
  onTabChange: (tab: StudioInspectorTab) => void;
  selection: StudioSelection;
  onSelect: (selection: StudioSelection) => void;
  onSnapInstancesToGround?: ((instanceIds: string[]) => void) | undefined;
  onFocusSelection?: ((override?: StudioSelection) => void) | undefined;
  onActivateSplineTool?: (() => void) | undefined;
  waterCreationMode?: WaterCreationMode | undefined;
  onStartWaterCreation?: ((mode: WaterCreationMode) => void) | undefined;
  onCreateWaterInFront?: ((kind: 'Lake' | 'Island') => void) | undefined;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}

export interface StudioBottomDockProps {
  store: DocumentStore;
  engineHost?: EngineHost | undefined;
  activeTab: StudioBottomTab;
  onTabChange: (tab: StudioBottomTab) => void;
  logs: readonly StudioLogEntry[];
  onClearLogs?: (() => void) | undefined;
  onPlacePrefab?: ((prefabId: string) => void) | undefined;
  onPlaceExternalModel?:
    | ((payload: { assetPath: string; name: string; category: string }) => void)
    | undefined;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}

export type StudioViewTab = 'scene' | 'game';
export type StudioLayoutPreset = 'default' | 'wide-inspector' | 'minimal-viewport';
export type TransformSpace = 'world' | 'local';
export type ViewAxisDirection = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';

export interface SnapSettings {
  enabled: boolean;
  translateStep: number;
  rotateStepDeg: number;
  scaleStep: number;
}

export interface ViewportHelperVisibility {
  grid: boolean;
  splines: boolean;
  spawnPreview: boolean;
}

export interface MarqueeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_SNAP_SETTINGS: SnapSettings = {
  enabled: false,
  translateStep: 0.5,
  rotateStepDeg: 15,
  scaleStep: 0.1,
};

export const DEFAULT_HELPER_VISIBILITY: ViewportHelperVisibility = {
  grid: true,
  splines: true,
  spawnPreview: false,
};

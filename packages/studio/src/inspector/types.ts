import type { EngineHost } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';

export type StudioInspectorTab = 'node' | 'terrain' | 'combat';
export type StudioBottomTab = 'assets' | 'console' | 'profiler';

export type StudioSelection =
  | { kind: 'instances'; ids: string[]; primaryId: string }
  | { kind: 'group'; groupId: string }
  | { kind: 'constraint'; constraintIndex: number; pointIndex?: number }
  | { kind: 'mountainChain'; operatorIndex: number; chainIndex: number; pointIndex?: number }
  | { kind: 'world'; section: 'terrain' | 'combat' | 'sky' }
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
  engineHost?: EngineHost;
  mode: 'edit' | 'play';
  activeTab: StudioInspectorTab;
  onTabChange: (tab: StudioInspectorTab) => void;
  selection: StudioSelection;
  onSelect: (selection: StudioSelection) => void;
  onSnapInstancesToGround?: (instanceIds: string[]) => void;
  onFocusSelection?: () => void;
  onActivateSplineTool?: () => void;
  onLog?: (message: string, level?: StudioLogEntry['level']) => void;
}

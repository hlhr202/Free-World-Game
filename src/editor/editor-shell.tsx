import { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PerspectiveCamera, Scene } from 'three/webgpu';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { NativeSelect, TabsList, TabsTrigger } from '@/components/ui/input';
import type { DocumentStore } from '../core/document-store';
import type { GameplaySession } from '../gameplay/gameplay-session';
import type { AtmosphereSystem } from '../rendering/atmosphere/atmosphere-system';
import type { CloudSystem } from '../rendering/clouds/cloud-system';
import type { ForestSystem } from '../rendering/foliage/forest-system';
import type { GrassSystem } from '../rendering/foliage/grass-compute';
import type { SparseFoliageSystem } from '../rendering/foliage/sparse-foliage';
import { QUALITY_TIERS, type QualityTier } from '../rendering/quality';
import type { TerrainSystem } from '../rendering/terrain/terrain-system';
import { LevelInstanceSchema, type AuthoringDomain } from '../schemas';
import { DocTree, type EditorSelection } from './doc-tree';
import {
  AGG_TAB,
  ALL_DOMAINS,
  collectDiag,
  isTyping,
  PANEL_KEYS,
  syncRuntimeDomains,
  TABS,
} from './editor-helpers';
import { SchemaForm } from './schema-form';
import { ViewportControls } from './viewport-controls';

export type EditorMode = 'edit' | 'play';
export type EditorTab = 'object' | 'material' | 'world' | 'lookdev' | 'session' | 'diagnostics';
export interface EditorMountContext {
  store: DocumentStore;
  container?: HTMLElement;
  canvas?: HTMLCanvasElement;
  scene?: Scene;
  camera?: PerspectiveCamera;
  gameplaySession?: GameplaySession;
  atmosphere?: AtmosphereSystem;
  cloudSystem?: CloudSystem;
  terrainSystem?: TerrainSystem;
  grassSystem?: GrassSystem;
  forestSystem?: ForestSystem;
  sparseFoliageSystem?: SparseFoliageSystem;
  qualityTier?: QualityTier;
  onQualityTierChange?: (tier: QualityTier) => void;
  onRequestClose?: () => void;
}
export interface EditorHandle {
  destroy: () => void;
  unmount: () => void;
  setMode: (mode: EditorMode) => void;
  getMode: () => EditorMode;
  isOpen: () => boolean;
  toggle: () => void;
}
interface ShellBridge {
  setOpen: (open: boolean) => void;
  setMode: (mode: EditorMode) => void;
  getOpen: () => boolean;
  getMode: () => EditorMode;
  onViewportSelect: (instanceId: string | null) => void;
  onViewportState: () => void;
}

const tbBtn = (label: string, click: () => void, on = false, off = false) => (
  <Button key={label} size="xs" variant={on ? 'active' : 'outline'} disabled={off} onClick={click}>
    {label}
  </Button>
);

function EditorApp({
  host,
  viewport,
  bridge,
}: {
  host: EditorMountContext;
  viewport: ViewportControls | null;
  bridge: ShellBridge;
}) {
  const s = useSyncExternalStore(host.store.subscribe, host.store.getState, host.store.getState);
  const [open, setOpenState] = useState(true);
  const [mode, setModeState] = useState<EditorMode>('edit');
  const [panels, setPanels] = useState({ tree: true, insp: true, con: false });
  const [tab, setTab] = useState<EditorTab>('object');
  const [selection, setSelection] = useState<EditorSelection>(null);
  const [worldSub, setWorldSub] = useState<'terrainRecipe' | 'vegetation'>('terrainRecipe');
  const [sessDom, setSessDom] = useState<AuthoringDomain>('environment');
  const [quality, setQuality] = useState<QualityTier>(host.qualityTier ?? 'balanced');
  const [tod, setTod] = useState(() => host.atmosphere?.getCelestialState().normalizedTime ?? 0.25);
  const [status, setStatus] = useState('Studio Editor Ready (Right-drag + WASD/QE to fly)');
  const [, setTick] = useState(0);
  const [diag, setDiag] = useState('');

  const applyMode = (next: EditorMode, nextOpen = open) => {
    if (next === mode) return viewport?.setEditorActive(nextOpen, next);
    if (next === 'play') host.store.getState().enterPlaySnapshot();
    else host.store.getState().exitPlaySnapshot();
    setStatus(next === 'play' ? 'Play Snapshot active (F5 to return)' : 'Returned to Edit mode');
    setModeState(next);
    viewport?.setEditorActive(nextOpen, next);
  };
  Object.assign(bridge, {
    setOpen: (n: boolean) => {
      setOpenState(n);
      viewport?.setEditorActive(n, mode);
    },
    setMode: (n: EditorMode) => applyMode(n, open),
    getOpen: () => open,
    getMode: () => mode,
    onViewportSelect: (id: string | null) => {
      setSelection(id ? { kind: 'instance', instanceId: id } : null);
      if (id) setTab('object');
    },
    onViewportState: () => setTick((n) => n + 1),
  });
  useEffect(() => {
    viewport?.setEditorActive(open, mode);
    syncRuntimeDomains(host, s);
  }, [host, mode, open, s, viewport]);
  useEffect(() => {
    if (!open || tab !== 'diagnostics') return;
    const poll = () => setDiag(collectDiag(host, host.store.getState()));
    poll();
    const id = window.setInterval(poll, 250);
    return () => window.clearInterval(id);
  }, [host, open, tab]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!open) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.code === 'KeyZ' || e.code === 'KeyY') && !isTyping()) {
        e.preventDefault();
        if (mode === 'play' || s.playSnapshot !== null) {
          setStatus('Undo/Redo disabled during Play snapshot (F5 to exit)');
          return;
        }
        const isRedo = e.code === 'KeyY' || e.shiftKey;
        setStatus(
          (isRedo ? api.redo() : api.undo())
            ? isRedo
              ? 'Redo applied'
              : 'Undo applied'
            : 'Nothing to undo/redo',
        );
      } else if (e.ctrlKey && PANEL_KEYS[e.code]) {
        e.preventDefault();
        togglePanel(PANEL_KEYS[e.code]!);
      } else if (e.code === 'F5') {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!open) return null;

  const onSelect = (next: EditorSelection) => {
    setSelection(next);
    if (next?.kind === 'instance') {
      viewport?.selectInstance(next.instanceId);
      setTab('object');
      return;
    }
    viewport?.selectInstance(null);
    if (!next) return;
    if (next.aggregateId === 'vegetation') setWorldSub('vegetation');
    if (next.aggregateId === 'gameplay') setSessDom('gameplay');
    setTab(AGG_TAB[next.aggregateId]);
  };
  const saveAll = async () => {
    const dirty = ALL_DOMAINS.filter((d) => s.domains[d].dirty);
    const targets = dirty.length ? dirty : (['level'] as AuthoringDomain[]);
    const res = await Promise.all(targets.map((d) => api.saveDomain(d)));
    const fb = res.find((r) => r.status === 'exported-fallback');
    setStatus(fb && fb.status === 'exported-fallback' ? fb.notice : `Saved ${targets.join(', ')}`);
  };
  const exportCur = () => {
    const d =
      tab === 'material'
        ? 'terrainMaterial'
        : tab === 'world'
          ? worldSub
          : tab === 'lookdev'
            ? 'environment'
            : tab === 'session'
              ? sessDom
              : 'level';
    setStatus(`Exported ${api.exportDomainJson(d).filename}`);
  };
  const level = s.getEffectiveState('level');
  const selIdx =
    selection?.kind === 'instance'
      ? level.instances.findIndex((i) => i.id === selection.instanceId)
      : -1;
  const tx = viewport?.getTransformState();
  const dirtyCount = ALL_DOMAINS.filter((d) => s.domains[d].dirty).length;
  const api = host.store.getState();
  const inPlay = mode === 'play' || s.playSnapshot !== null;
  const togglePlay = () => applyMode(mode === 'edit' ? 'play' : 'edit', open);
  const togglePanel = (k: 'tree' | 'insp' | 'con') => setPanels((p) => ({ ...p, [k]: !p[k] }));
  const onAdd = (pid: string) => {
    const id = viewport ? viewport.addPrefabInstance(pid) : `prop_${Date.now()}`;
    setSelection({ kind: 'instance', instanceId: id });
    setTab('object');
  };
  const onDel = (id: string) => {
    viewport?.deleteInstance(id);
    setSelection(null);
  };
  const flip = (fn: () => void) => {
    fn();
    setTick((n) => n + 1);
  };
  const setTxMode = (m: 'translate' | 'rotate' | 'scale') =>
    flip(() => viewport?.setTransformMode(m));

  const renderInspector = () => {
    if (tab === 'object')
      return selIdx >= 0 ? (
        <SchemaForm
          store={host.store}
          domain="level"
          path={['instances', selIdx]}
          schema={LevelInstanceSchema}
          title={level.instances[selIdx]?.id}
        />
      ) : (
        <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          Click an object in the viewport or select a Level Instance on the left.
        </div>
      );
    if (tab === 'material')
      return <SchemaForm store={host.store} domain="terrainMaterial" title="Terrain Material" />;
    if (tab === 'world')
      return (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-1.5">
            {tbBtn(
              'Terrain Recipe',
              () => setWorldSub('terrainRecipe'),
              worldSub === 'terrainRecipe',
            )}
            {tbBtn('Vegetation', () => setWorldSub('vegetation'), worldSub === 'vegetation')}
          </div>
          <SchemaForm store={host.store} domain={worldSub} />
        </div>
      );
    if (tab === 'lookdev')
      return <SchemaForm store={host.store} domain="environment" title="Environment & LookDev" />;
    if (tab === 'session')
      return (
        <div className="flex flex-col gap-2">
          <NativeSelect
            value={sessDom}
            onChange={(e) => setSessDom(e.target.value as AuthoringDomain)}
          >
            {ALL_DOMAINS.map((d) => (
              <option key={d} value={d}>
                Session Override: {d}
              </option>
            ))}
          </NativeSelect>
          <SchemaForm store={host.store} domain={sessDom} mode="session" />
        </div>
      );
    return (
      <pre className="m-0 overflow-x-auto rounded-lg border border-border bg-neutral-950/75 p-2.5 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
        {diag || collectDiag(host, s)}
      </pre>
    );
  };

  return (
    <div
      className="pointer-events-none fixed inset-0 z-[60] flex flex-col text-foreground"
      data-testid="studio-editor-root"
    >
      <div className="pointer-events-auto flex items-center gap-1.5 overflow-x-auto border-b border-border bg-card/94 px-3 py-1.5 shadow-md backdrop-blur-md">
        <Badge variant={mode === 'edit' ? 'default' : 'warning'} className="mr-1 font-mono">
          STUDIO · {mode.toUpperCase()}
        </Badge>
        {tbBtn(
          `Save All${dirtyCount ? ` (${dirtyCount})` : ''}`,
          () => void saveAll(),
          dirtyCount > 0,
        )}
        {tbBtn('Export JSON', exportCur)}
        {tbBtn(
          `Undo (${s.undoStack.length})`,
          () => api.undo(),
          false,
          inPlay || !s.undoStack.length,
        )}
        {tbBtn(
          `Redo (${s.redoStack.length})`,
          () => api.redo(),
          false,
          inPlay || !s.redoStack.length,
        )}
        {tbBtn(mode === 'edit' ? 'Play (F5)' : 'Edit (F5)', togglePlay, mode === 'play')}
        {viewport && mode === 'edit' && (
          <div className="flex items-center gap-1 border-l border-border pl-1.5">
            {tbBtn('Translate (W)', () => setTxMode('translate'), tx?.mode === 'translate')}
            {tbBtn('Rotate (E)', () => setTxMode('rotate'), tx?.mode === 'rotate')}
            {tbBtn('Scale (R)', () => setTxMode('scale'), tx?.mode === 'scale')}
            {tbBtn(
              tx?.space === 'local' ? 'Local (X)' : 'World (X)',
              () => flip(() => viewport.toggleTransformSpace()),
              tx?.space === 'local',
            )}
            {tbBtn('Snap (G)', () => flip(() => viewport.toggleSnap()), Boolean(tx?.snapEnabled))}
          </div>
        )}
        <label className="ml-1 flex items-center gap-1.5 border-l border-border pl-2 text-[11px] text-muted-foreground">
          <span>Quality</span>
          <NativeSelect
            className="h-6 w-24 text-[11px]"
            value={quality}
            onChange={(e) => {
              const n = e.target.value as QualityTier;
              setQuality(n);
              host.onQualityTierChange?.(n);
            }}
          >
            {QUALITY_TIERS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span>ToD</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={tod}
            className="w-20 accent-neutral-200"
            onChange={(e) => {
              const v = Number(e.target.value);
              setTod(v);
              host.atmosphere?.setNormalizedTime(v);
            }}
          />
          <span className="w-8 font-mono text-[11px] text-foreground tabular-nums">
            {tod.toFixed(2)}
          </span>
        </label>
        <div className="ml-auto flex items-center gap-1">
          {tbBtn('Tree ^1', () => togglePanel('tree'), panels.tree)}
          {tbBtn('Insp ^2', () => togglePanel('insp'), panels.insp)}
          {tbBtn('Log ^3', () => togglePanel('con'), panels.con)}
          {tbBtn('Close (F3)', () =>
            host.onRequestClose ? host.onRequestClose() : bridge.setOpen(false),
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 justify-between gap-2.5 p-2.5">
        {panels.tree ? (
          <Card className="pointer-events-auto flex w-[276px] flex-col overflow-hidden">
            <DocTree
              store={host.store}
              selection={selection}
              onSelect={onSelect}
              onAddInstance={onAdd}
              onDeleteInstance={onDel}
            />
          </Card>
        ) : (
          <div />
        )}
        {panels.insp && (
          <Card
            className="pointer-events-auto flex w-[356px] flex-col overflow-hidden"
            data-testid="editor-inspector"
          >
            <div className="border-b border-border p-2">
              <TabsList>
                {TABS.map(([id, lbl]) => (
                  <TabsTrigger key={id} active={tab === id} onClick={() => setTab(id)}>
                    {lbl}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <div className="flex-1 overflow-y-auto p-3">{renderInspector()}</div>
          </Card>
        )}
      </div>

      {panels.con && (
        <div
          className="pointer-events-auto h-28 overflow-y-auto border-t border-border bg-card/94 px-3 py-2 font-mono text-[11px] shadow-md backdrop-blur-md"
          data-testid="editor-console"
        >
          <div className="mb-1 text-foreground">Status: {s.lastNotice ?? status}</div>
          {s.undoStack.slice(-5).map((e, i) => (
            <div key={`${e.timestamp}-${i}`} className="text-muted-foreground">
              [{e.domain}] {e.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function mountEditor(host: EditorMountContext): EditorHandle {
  const parent = host.container ?? document.getElementById('app') ?? document.body;
  const mountEl = document.createElement('div');
  mountEl.dataset.testid = 'studio-editor-host';
  parent.appendChild(mountEl);
  const noop = () => {};
  const bridge: ShellBridge = {
    setOpen: noop,
    setMode: noop,
    getOpen: () => true,
    getMode: () => 'edit',
    onViewportSelect: noop,
    onViewportState: noop,
  };
  const viewport =
    host.canvas && host.scene && host.camera
      ? new ViewportControls({
          store: host.store,
          canvas: host.canvas,
          scene: host.scene,
          camera: host.camera,
          gameplaySession: host.gameplaySession,
          onSelectInstance: (id) => bridge.onViewportSelect(id),
          onStateChange: () => bridge.onViewportState(),
        })
      : null;
  let root: Root | null = createRoot(mountEl);
  root.render(<EditorApp host={host} viewport={viewport} bridge={bridge} />);
  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    if (host.store.getState().playSnapshot !== null) host.store.getState().exitPlaySnapshot();
    viewport?.dispose();
    root?.unmount();
    root = null;
    mountEl.remove();
  };
  return {
    destroy,
    unmount: destroy,
    setMode: (m) => bridge.setMode(m),
    getMode: () => bridge.getMode(),
    isOpen: () => bridge.getOpen(),
    toggle: () => bridge.setOpen(!bridge.getOpen()),
  };
}

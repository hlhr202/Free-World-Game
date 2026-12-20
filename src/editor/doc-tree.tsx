import { useMemo, useState, useSyncExternalStore } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { deepEqual, type DocumentStore } from '../core/document-store';

export type AggregateNodeId = 'terrain' | 'vegetation' | 'atmosphere' | 'gameplay';

export type EditorSelection =
  | { kind: 'instance'; instanceId: string }
  | { kind: 'aggregate'; aggregateId: AggregateNodeId }
  | null;

export interface DocTreeProps {
  store: DocumentStore;
  selection: EditorSelection;
  onSelect: (selection: EditorSelection) => void;
  onAddInstance: (prefabId: string) => void;
  onDeleteInstance?: (instanceId: string) => void;
}

export function DocTree({
  store,
  selection,
  onSelect,
  onAddInstance,
  onDeleteInstance,
}: DocTreeProps) {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const level = state.getEffectiveState('level');
  const savedLevel = state.domains.level.savedSource;
  const prefabs = state.getEffectiveState('prefabs');
  const terrainRecipeCatalog = state.getEffectiveState('terrainRecipe');
  const vegetationCatalog = state.getEffectiveState('vegetation');
  const envCatalog = state.getEffectiveState('environment');
  const gameplayCatalog = state.getEffectiveState('gameplay');

  const [filter, setFilter] = useState('');
  const prefabKeys = useMemo(() => Object.keys(prefabs.prefabs).sort(), [prefabs.prefabs]);
  const [selectedPrefab, setSelectedPrefab] = useState<string>(() =>
    prefabKeys.includes('scene/pillar') ? 'scene/pillar' : (prefabKeys[0] ?? 'editor/cube'),
  );

  const filteredInstances = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return level.instances;
    return level.instances.filter(
      (inst) => inst.id.toLowerCase().includes(q) || inst.prefab.toLowerCase().includes(q),
    );
  }, [filter, level.instances]);

  const savedById = useMemo(
    () => new Map(savedLevel.instances.map((inst) => [inst.id, inst])),
    [savedLevel.instances],
  );

  const activeRecipe =
    terrainRecipeCatalog.recipes[terrainRecipeCatalog.activeRecipe] ??
    Object.values(terrainRecipeCatalog.recipes)[0];
  const activeVeg =
    vegetationCatalog.profiles[vegetationCatalog.activeProfile] ??
    Object.values(vegetationCatalog.profiles)[0];
  const activeBundle = envCatalog.environmentBundles[envCatalog.activeBundle];
  const activeGameplay =
    gameplayCatalog.profiles[gameplayCatalog.activeProfile] ??
    Object.values(gameplayCatalog.profiles)[0];

  const treeBudget = activeVeg?.tree.layers[0]?.value.residentBudget ?? 6144;
  const grassDensity = activeVeg?.dense.layers[0]?.value.densityPerSquareMeter ?? 6.5;

  const aggregates: Array<{ id: AggregateNodeId; label: string; summary: string; dirty: boolean }> =
    [
      {
        id: 'terrain',
        label: 'Terrain Recipe & Material',
        summary: `${activeRecipe?.domain.resolution.join('x') ?? '513x513'} · ${activeRecipe?.operators.length ?? 7} ops`,
        dirty: state.domains.terrainRecipe.dirty || state.domains.terrainMaterial.dirty,
      },
      {
        id: 'vegetation',
        label: 'Dense Grass & Forest Canopy',
        summary: `Cap ${treeBudget.toLocaleString()} trees · ${grassDensity}/m² grass`,
        dirty: state.domains.vegetation.dirty,
      },
      {
        id: 'atmosphere',
        label: 'Atmosphere & Clouds',
        summary: `${activeBundle?.timeOfDayProfile ?? 'day'} · ${activeBundle?.cloudProfile ?? 'fair'}`,
        dirty: state.domains.environment.dirty,
      },
      {
        id: 'gameplay',
        label: 'Gameplay & Combat',
        summary: `${Object.keys(activeGameplay?.weaponArchetypes ?? {}).length} weapons`,
        dirty: state.domains.gameplay.dirty,
      },
    ];

  return (
    <div
      className="flex h-full flex-col overflow-hidden text-xs text-foreground"
      data-testid="editor-doc-tree"
    >
      <div className="flex flex-col gap-2 border-b border-border p-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold tracking-tight text-foreground">
            Scene Hierarchy
          </span>
          <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px]">
            {level.instances.length}
          </Badge>
        </div>
        <Input
          type="search"
          placeholder="Filter instances..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <div className="flex items-center gap-1.5">
          <NativeSelect
            aria-label="Prefab Palette"
            value={selectedPrefab}
            onChange={(e) => setSelectedPrefab(e.target.value)}
            className="flex-1"
          >
            {prefabKeys.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </NativeSelect>
          <Button variant="default" size="sm" onClick={() => onAddInstance(selectedPrefab)}>
            + Add Instance
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-2.5">
        <div className="px-2 pb-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          Level Instances ({filteredInstances.length}/{level.instances.length})
        </div>
        <div className="flex flex-col gap-0.5">
          {filteredInstances.map((inst) => {
            const active = selection?.kind === 'instance' && selection.instanceId === inst.id;
            const saved = savedById.get(inst.id);
            const dirty = !saved || !deepEqual(saved, inst);
            return (
              <div key={inst.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onSelect({ kind: 'instance', instanceId: inst.id })}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-[11.5px] transition-colors cursor-pointer',
                    active
                      ? 'border-neutral-500/60 bg-secondary font-medium text-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                  )}
                >
                  <span className="truncate">{inst.id}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {dirty && (
                      <span
                        title="Modified in draft"
                        className="inline-block size-1.5 rounded-full bg-amber-400"
                      />
                    )}
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {inst.prefab.split('/').pop()}
                    </span>
                  </span>
                </button>
                {active && onDeleteInstance && (
                  <Button
                    variant="destructive"
                    size="xs"
                    title={`Delete ${inst.id}`}
                    onClick={() => onDeleteInstance(inst.id)}
                  >
                    ✕
                  </Button>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-3 px-2 pb-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          World Systems (Bounded)
        </div>
        <div className="flex flex-col gap-1">
          {aggregates.map((agg) => {
            const active = selection?.kind === 'aggregate' && selection.aggregateId === agg.id;
            return (
              <button
                key={agg.id}
                type="button"
                onClick={() => onSelect({ kind: 'aggregate', aggregateId: agg.id })}
                className={cn(
                  'flex w-full flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left transition-colors cursor-pointer',
                  active
                    ? 'border-neutral-500/60 bg-secondary text-foreground'
                    : 'border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                )}
              >
                <div className="flex w-full items-center justify-between">
                  <span className="text-[11.5px] font-medium text-foreground">{agg.label}</span>
                  {agg.dirty && <span className="text-[10px] text-amber-400">*</span>}
                </div>
                <span className="font-mono text-[10px] text-muted-foreground">{agg.summary}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

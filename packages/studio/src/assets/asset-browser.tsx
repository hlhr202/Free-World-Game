import { useCallback, useEffect, useMemo, useState } from 'react';
import { Folder, FolderOpen, RefreshCw, Search } from 'lucide-react';
import type { ColliderMode, DocumentStore } from '@free-world/shared';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  studioToast,
} from '@free-world/ui';
import { useDocumentState } from '../inspector/inspector-utils';
import type { StudioLogEntry } from '../inspector/types';
import { AssetCard, type UnifiedAssetCardItem } from './asset-card';
import {
  ASSET_FOLDERS_CN,
  classifyPrefabFolder,
  fetchExternalModelCatalog,
  registerExternalModelAsPrefab,
  type AssetFolderKey,
  type DiscoveredExternalModel,
} from './asset-catalog';

export interface AssetBrowserProps {
  store: DocumentStore;
  onPlacePrefab?: ((prefabId: string) => void) | undefined;
  onPlaceExternalModel?:
    | ((payload: { assetPath: string; name: string; category: string }) => void)
    | undefined;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}

export function AssetBrowser({
  store,
  onPlacePrefab,
  onPlaceExternalModel,
  onLog,
}: AssetBrowserProps) {
  const state = useDocumentState(store);
  const prefabsMap = state.getEffectiveState('prefabs').prefabs;

  const [activeFolder, setActiveFolder] = useState<AssetFolderKey>('all');
  const [query, setQuery] = useState('');
  const [externalModels, setExternalModels] = useState<readonly DiscoveredExternalModel[]>([]);
  const [isFallbackCatalog, setIsFallbackCatalog] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);

  const [registerTarget, setRegisterTarget] = useState<UnifiedAssetCardItem | null>(null);
  const [registerName, setRegisterName] = useState('');
  const [registerCollider, setRegisterCollider] = useState<ColliderMode>('auto');

  const reloadExternalModels = useCallback(async (signal?: AbortSignal) => {
    setLoadingModels(true);
    const res = await fetchExternalModelCatalog(signal);
    if (!signal?.aborted) {
      setExternalModels(res.assets);
      setIsFallbackCatalog(res.isFallback);
      setLoadingModels(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void reloadExternalModels(controller.signal);
    return () => controller.abort();
  }, [reloadExternalModels]);

  const registeredByAssetPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of Object.values(prefabsMap)) {
      if (p.source.kind === 'Concrete' && p.source.spec.body.kind === 'ExternalScene') {
        map.set(p.source.spec.body.assetPath, p.id);
      }
    }
    return map;
  }, [prefabsMap]);

  const allItems = useMemo((): UnifiedAssetCardItem[] => {
    const prefabItems: UnifiedAssetCardItem[] = Object.values(prefabsMap)
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map((p) => {
        const folder = classifyPrefabFolder(p);
        return {
          key: `prefab:${p.id}`,
          title: p.displayName || p.id,
          subtitle: p.id,
          folder,
          folderLabel: folder === 'gameplay_prefabs' ? '出生点与触发器' : '场景预制体',
          copyPath: p.id,
          registeredPrefabId: p.id,
          payload: { kind: 'prefab', prefabId: p.id, label: p.displayName || p.id },
        };
      });

    const modelItems: UnifiedAssetCardItem[] = externalModels.map((m) => ({
      key: `model:${m.id}`,
      title: m.name,
      subtitle: m.categoryLabel,
      folder: m.category,
      folderLabel: m.categoryLabel,
      copyPath: m.assetPath,
      registeredPrefabId: registeredByAssetPath.get(m.assetPath),
      payload: {
        kind: 'externalModel',
        assetPath: m.assetPath,
        name: m.name,
        category: m.category,
      },
    }));

    return [...prefabItems, ...modelItems];
  }, [prefabsMap, externalModels, registeredByAssetPath]);

  const folderCounts = useMemo(() => {
    const counts: Record<AssetFolderKey, number> = {
      all: allItems.length,
      scene_prefabs: 0,
      gameplay_prefabs: 0,
      medieval: 0,
      prototype: 0,
      characters: 0,
      skeletons: 0,
    };
    for (const item of allItems) counts[item.folder] += 1;
    return counts;
  }, [allItems]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allItems.filter((item) => {
      if (activeFolder !== 'all' && item.folder !== activeFolder) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.copyPath.toLowerCase().includes(q)
      );
    });
  }, [allItems, activeFolder, query]);

  const handlePlaceItem = (item: UnifiedAssetCardItem) => {
    if (item.payload.kind === 'prefab') {
      onPlacePrefab?.(item.payload.prefabId);
      onLog?.(`已在场景放置预制体「${item.title}」`, 'success');
      return;
    }
    onPlaceExternalModel?.({
      assetPath: item.payload.assetPath,
      name: item.payload.name,
      category: item.payload.category,
    });
    onLog?.(`已在场景放置模型「${item.title}」`, 'success');
  };

  const openRegisterDialog = (item: UnifiedAssetCardItem) => {
    setRegisterTarget(item);
    setRegisterName(item.title);
    setRegisterCollider('auto');
  };

  const confirmRegisterPrefab = () => {
    if (!registerTarget || registerTarget.payload.kind !== 'externalModel') return;
    const prefabId = registerExternalModelAsPrefab(store, registerTarget.payload, {
      displayName: registerName,
      colliderMode: registerCollider,
    });
    studioToast.success(`已注册预制体：${prefabId}`);
    onLog?.(`已将外部模型注册为预制体 ${prefabId}`, 'success');
    setRegisterTarget(null);
  };

  return (
    <div className="flex h-full min-h-0 w-full bg-neutral-950/90 text-xs">
      <ScrollArea className="h-full w-46 shrink-0 border-r border-border/75 bg-neutral-950/70">
        <div className="flex flex-col gap-0.5 p-2">
          {ASSET_FOLDERS_CN.map((folder) => {
            const active = activeFolder === folder.key;
            return (
              <button
                key={folder.key}
                type="button"
                onClick={() => setActiveFolder(folder.key)}
                className={`flex cursor-pointer items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors select-none ${
                  active
                    ? 'bg-accent font-medium text-accent-foreground'
                    : 'text-muted-foreground hover:bg-neutral-900 hover:text-foreground'
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {active ? (
                    <FolderOpen className="size-3.5 shrink-0 text-amber-300" />
                  ) : (
                    <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{folder.label}</span>
                </span>
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                  {folderCounts[folder.key]}
                </span>
              </button>
            );
          })}
        </div>
      </ScrollArea>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/75 px-3 py-1.5">
          <div className="relative flex max-w-72 flex-1 items-center">
            <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
            <Input
              aria-label="搜索资源"
              placeholder="搜索预制体或 KayKit 模型名称..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-7 pl-7"
            />
          </div>

          <div className="flex items-center gap-2">
            {isFallbackCatalog && (
              <Badge variant="outline" className="text-[10px]">
                内置模型清单
              </Badge>
            )}
            <span className="text-[11px] text-muted-foreground">
              共 {filteredItems.length} 项（可拖入 3D 视口）
            </span>
            <Button
              size="xs"
              variant="ghost"
              disabled={loadingModels}
              title="重新扫描 models/ 目录"
              onClick={() => void reloadExternalModels()}
            >
              <RefreshCw className={`size-3 ${loadingModels ? 'animate-spin' : ''}`} />
              刷新
            </Button>
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          {filteredItems.length === 0 ? (
            <div className="flex h-36 items-center justify-center p-4 text-xs text-muted-foreground">
              未找到匹配的预制体或模型资源。
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 p-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {filteredItems.map((item) => (
                <AssetCard
                  key={item.key}
                  item={item}
                  onPlace={handlePlaceItem}
                  onRequestRegisterPrefab={openRegisterDialog}
                />
              ))}
            </div>
          )}
        </ScrollArea>
      </div>

      <Dialog
        open={registerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRegisterTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>将外部模型注册为预制体</DialogTitle>
            <DialogDescription>
              注册后可在场景层级与属性检查器中直接复用，并配置碰撞体模式。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">中文显示名称</span>
              <Input
                value={registerName}
                aria-label="预制体中文显示名称"
                onChange={(e) => setRegisterName(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">碰撞体模式</span>
              <Select<ColliderMode>
                value={registerCollider}
                onValueChange={(val) => {
                  if (val) setRegisterCollider(val);
                }}
              >
                <SelectTrigger aria-label="碰撞体模式">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">自动匹配碰撞体</SelectItem>
                  <SelectItem value="none">无碰撞</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => setRegisterTarget(null)}>
              取消
            </Button>
            <Button size="sm" variant="default" onClick={confirmRegisterPrefab}>
              确认注册
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

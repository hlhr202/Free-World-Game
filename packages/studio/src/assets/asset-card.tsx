import type { DragEvent } from 'react';
import { Box, Copy, FilePlus2, MapPin, Package, Plus, Sparkles } from 'lucide-react';
import {
  Badge,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  studioToast,
} from '@free-world/ui';
import {
  STUDIO_ASSET_DRAG_MIME,
  type AssetFolderKey,
  type StudioDragAssetPayload,
} from './asset-catalog';

export interface UnifiedAssetCardItem {
  key: string;
  title: string;
  subtitle: string;
  folder: Exclude<AssetFolderKey, 'all'>;
  folderLabel: string;
  copyPath: string;
  registeredPrefabId?: string | undefined;
  payload: StudioDragAssetPayload;
}

export interface AssetCardProps {
  item: UnifiedAssetCardItem;
  onPlace: (item: UnifiedAssetCardItem) => void;
  onRequestRegisterPrefab: (item: UnifiedAssetCardItem) => void;
}

export function AssetCard({ item, onPlace, onRequestRegisterPrefab }: AssetCardProps) {
  const isGameplay = item.folder === 'gameplay_prefabs';
  const isPrefab = item.payload.kind === 'prefab';

  const handleDragStart = (event: DragEvent<HTMLDivElement>) => {
    const raw = JSON.stringify(item.payload);
    event.dataTransfer.setData(STUDIO_ASSET_DRAG_MIME, raw);
    event.dataTransfer.setData('text/plain', item.copyPath);
    event.dataTransfer.effectAllowed = 'copy';
  };

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard?.writeText(item.copyPath);
      studioToast.success(`已复制路径：${item.copyPath}`);
    } catch {
      studioToast.info(`路径：${item.copyPath}`);
    }
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger>
        <div
          draggable={true}
          onDragStart={handleDragStart}
          onDoubleClick={() => onPlace(item)}
          title={`${item.title}\n${item.copyPath}\n拖拽到 3D 视口或双击直接放置`}
          className="group flex cursor-grab flex-col justify-between gap-2 rounded-lg border border-border/75 bg-neutral-900/65 p-2.5 transition-colors select-none hover:border-neutral-600 hover:bg-neutral-900 active:cursor-grabbing"
        >
          <div className="flex items-start justify-between gap-1.5">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-neutral-950/80 text-muted-foreground">
              {isGameplay ? (
                <MapPin className="size-3.5 text-amber-400" />
              ) : isPrefab ? (
                <Box className="size-3.5 text-sky-400" />
              ) : (
                <Package className="size-3.5 text-emerald-400" />
              )}
            </div>
            <Badge variant="outline" className="h-4 px-1 text-[9.5px]">
              {isPrefab ? '预制体' : 'glTF'}
            </Badge>
          </div>

          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-xs font-medium text-foreground">{item.title}</span>
            <span className="truncate font-mono text-[10px] text-muted-foreground">
              {item.subtitle}
            </span>
          </div>

          <div className="flex items-center justify-between gap-1 pt-0.5">
            {item.registeredPrefabId && !isPrefab ? (
              <span className="inline-flex items-center gap-0.5 truncate text-[10px] text-emerald-300">
                <Sparkles className="size-2.5" />
                已注册
              </span>
            ) : (
              <span className="truncate text-[10px] text-muted-foreground">{item.folderLabel}</span>
            )}
            <Button
              size="xs"
              variant="secondary"
              className="h-5 px-1.5 text-[10.5px]"
              onClick={(e) => {
                e.stopPropagation();
                onPlace(item);
              }}
            >
              <Plus className="size-2.5" />
              放置
            </Button>
          </div>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent>
        <ContextMenuItem onClick={() => onPlace(item)}>
          <Plus className="size-3.5" />
          放置到当前视角前方
        </ContextMenuItem>
        <ContextMenuItem
          disabled={isPrefab}
          onClick={() => {
            if (!isPrefab) onRequestRegisterPrefab(item);
          }}
        >
          <FilePlus2 className="size-3.5" />
          注册为预制体
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => void handleCopyPath()}>
          <Copy className="size-3.5" />
          复制路径
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

import { useState } from 'react';
import { Download, History, Redo2, Save, Terminal, Trash2, Undo2 } from 'lucide-react';
import { DOMAIN_LABELS_CN, type AuthoringDomain, type DocumentStore } from '@free-world/shared';
import { Badge, Button, ScrollArea, studioToast } from '@free-world/ui';
import { useDocumentState } from '../inspector/inspector-utils';
import type { StudioLogEntry } from '../inspector/types';

export interface ConsolePanelProps {
  store: DocumentStore;
  logs: readonly StudioLogEntry[];
  onClearLogs?: () => void;
  onLog?: (message: string, level?: StudioLogEntry['level']) => void;
}

const ALL_DOMAINS: readonly AuthoringDomain[] = [
  'level',
  'prefabs',
  'terrainRecipe',
  'terrainMaterial',
  'vegetation',
  'environment',
  'gameplay',
];

const LEVEL_BADGE_CN: Record<
  StudioLogEntry['level'],
  { label: string; variant: 'secondary' | 'success' | 'warning' | 'destructive' }
> = {
  info: { label: '信息', variant: 'secondary' },
  success: { label: '成功', variant: 'success' },
  warning: { label: '提醒', variant: 'warning' },
  error: { label: '错误', variant: 'destructive' },
};

function formatTimeHmS(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function translateStoreNotice(notice: string | null): string | null {
  if (!notice) return null;
  if (notice.startsWith('Saved ')) {
    const key = notice.replace(/^Saved\s+/, '').replace(/\s+to dev workspace\.$/, '');
    return `已将配置「${key}」写入本地工程文件。`;
  }
  if (notice.includes('exported')) {
    return '开发服务保存接口未连接，已自动导出 JSON 供手动替换保存。';
  }
  return notice;
}

export function ConsolePanel({ store, logs, onClearLogs, onLog }: ConsolePanelProps) {
  const state = useDocumentState(store);
  const [savingDomain, setSavingDomain] = useState<AuthoringDomain | null>(null);

  const dirtyDomains = ALL_DOMAINS.filter(
    (d) => state.domains[d].dirty || state.domains[d].sessionOverride !== null,
  );
  const noticeCn = translateStoreNotice(state.lastNotice);

  const handleSaveOne = async (domain: AuthoringDomain) => {
    setSavingDomain(domain);
    try {
      const res = await store.getState().saveDomain(domain);
      const title = DOMAIN_LABELS_CN[domain];
      if (res.status === 'saved') {
        studioToast.success(`已保存「${title}」配置文件`);
        onLog?.(`已保存「${title}」配置`, 'success');
      } else {
        studioToast.warning(`已导出 ${res.filename}（离线手动保存）`);
        onLog?.(`已导出「${title}」JSON 文件 ${res.filename}`, 'warning');
      }
    } finally {
      setSavingDomain(null);
    }
  };

  const handleSaveAllDirty = async () => {
    for (const d of ALL_DOMAINS) {
      if (store.getState().domains[d].dirty) {
        await handleSaveOne(d);
      }
    }
  };

  return (
    <div className="grid h-full min-h-0 w-full grid-cols-1 divide-y divide-border/75 bg-neutral-950/90 text-xs md:grid-cols-12 md:divide-x md:divide-y-0">
      {/* 左侧：操作日志 */}
      <div className="flex min-h-0 flex-col md:col-span-7">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/75 px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <Terminal className="size-3.5 text-muted-foreground" />
            <span className="font-semibold text-foreground">操作日志 ({logs.length})</span>
          </div>
          <Button
            size="xs"
            variant="ghost"
            disabled={logs.length === 0}
            onClick={() => onClearLogs?.()}
          >
            <Trash2 className="size-3" />
            清空日志
          </Button>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-1 p-2.5">
            {noticeCn && (
              <div className="flex items-center gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
                <Badge variant="outline" className="h-4 px-1 text-[9.5px]">
                  系统通知
                </Badge>
                <span className="truncate">{noticeCn}</span>
              </div>
            )}

            {logs.length === 0 ? (
              <div className="py-8 text-center text-[11px] text-muted-foreground">
                暂无操作日志。编辑场景、生成地形或保存配置后将在此显示记录。
              </div>
            ) : (
              [...logs].reverse().map((entry) => {
                const meta = LEVEL_BADGE_CN[entry.level];
                return (
                  <div
                    key={entry.id}
                    className="flex items-start gap-2 rounded border border-border/50 bg-neutral-900/45 px-2 py-1 text-[11px]"
                  >
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {entry.time}
                    </span>
                    <Badge variant={meta.variant} className="h-4 shrink-0 px-1 text-[9.5px]">
                      {meta.label}
                    </Badge>
                    <span className="min-w-0 flex-1 break-words text-foreground">
                      {entry.message}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </ScrollArea>
      </div>

      {/* 右侧：撤销与修改历史 */}
      <div className="flex min-h-0 flex-col md:col-span-5">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/75 px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <History className="size-3.5 text-muted-foreground" />
            <span className="font-semibold text-foreground">撤销与修改历史</span>
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="xs"
              variant="outline"
              disabled={state.undoStack.length === 0 || state.playSnapshot !== null}
              onClick={() => store.getState().undo()}
            >
              <Undo2 className="size-3" />
              撤销 ({state.undoStack.length})
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={state.redoStack.length === 0 || state.playSnapshot !== null}
              onClick={() => store.getState().redo()}
            >
              <Redo2 className="size-3" />
              重做 ({state.redoStack.length})
            </Button>
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-2.5 p-2.5">
            {/* 配置域未保存 / 保存导出条 */}
            <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-neutral-900/50 p-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-foreground">
                  配置表状态 ({dirtyDomains.length} 项待处理)
                </span>
                {dirtyDomains.some((d) => state.domains[d].dirty) && (
                  <Button
                    size="xs"
                    variant="default"
                    className="h-5 px-2 text-[10.5px]"
                    onClick={() => void handleSaveAllDirty()}
                  >
                    <Save className="size-2.5" />
                    全部保存
                  </Button>
                )}
              </div>

              <div className="flex flex-col gap-1">
                {ALL_DOMAINS.map((d) => {
                  const doc = state.domains[d];
                  const hasTemp = doc.sessionOverride !== null;
                  return (
                    <div
                      key={d}
                      className="flex items-center justify-between gap-1.5 rounded border border-border/50 bg-neutral-950/60 px-2 py-1"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[11px] font-medium text-foreground">
                          {DOMAIN_LABELS_CN[d]}
                        </span>
                        {hasTemp ? (
                          <Badge variant="warning" className="h-4 px-1 text-[9.5px]">
                            试玩临时值
                          </Badge>
                        ) : doc.dirty ? (
                          <Badge variant="warning" className="h-4 px-1 text-[9.5px]">
                            未保存
                          </Badge>
                        ) : (
                          <Badge variant="success" className="h-4 px-1 text-[9.5px]">
                            已保存
                          </Badge>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {doc.dirty && (
                          <Button
                            size="xs"
                            variant="secondary"
                            className="h-5 px-1.5 text-[10px]"
                            disabled={savingDomain === d}
                            onClick={() => void handleSaveOne(d)}
                          >
                            保存此项
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="ghost"
                          className="h-5 px-1.5 text-[10px]"
                          onClick={() => {
                            const { filename } = store.getState().exportDomainJson(d);
                            studioToast.info(`已导出 ${filename}`);
                          }}
                        >
                          <Download className="size-2.5" />
                          导出 JSON
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 撤销栈与重做栈时间线 */}
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold text-foreground">最近编辑记录</span>
              {state.undoStack.length === 0 && state.redoStack.length === 0 ? (
                <div className="rounded border border-dashed border-border/70 py-3 text-center text-[11px] text-muted-foreground">
                  暂无可撤销的历史步骤
                </div>
              ) : (
                <>
                  {[...state.redoStack].reverse().map((entry, idx) => (
                    <div
                      key={`redo-${idx}-${entry.timestamp}`}
                      className="flex items-center justify-between gap-2 rounded border border-border/40 bg-neutral-900/25 px-2 py-1 text-[11px] opacity-60"
                    >
                      <span className="truncate">
                        [待重做] {DOMAIN_LABELS_CN[entry.domain]} · {entry.label}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {formatTimeHmS(entry.timestamp)}
                      </span>
                    </div>
                  ))}
                  {[...state.undoStack].reverse().map((entry, idx) => (
                    <div
                      key={`undo-${idx}-${entry.timestamp}`}
                      className="flex items-center justify-between gap-2 rounded border border-border/60 bg-neutral-900/55 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate text-foreground">
                        {DOMAIN_LABELS_CN[entry.domain]} · {entry.label}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {formatTimeHmS(entry.timestamp)}
                      </span>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}

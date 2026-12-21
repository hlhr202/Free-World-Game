import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import {
  DOMAIN_LABELS_CN,
  lookupFieldMeta,
  type AuthoringDomain,
  type DocumentStore,
} from '@free-world/shared';
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@free-world/ui';
import { useDocumentState } from './inspector-utils';
import {
  cloneTemplateItem,
  isPlainRecord,
  isUnknownArray,
  renderMetadataLeafField,
} from './metadata-primitive-fields';

export interface MetadataFormProps {
  store: DocumentStore;
  initialDomain?: AuthoringDomain;
}

const INSPECTABLE_DOMAINS: readonly AuthoringDomain[] = [
  'prefabs',
  'gameplay',
  'terrainRecipe',
  'terrainMaterial',
  'vegetation',
  'environment',
  'level',
];

export function MetadataForm({ store, initialDomain = 'prefabs' }: MetadataFormProps) {
  const state = useDocumentState(store);
  const [domain, setDomain] = useState<AuthoringDomain>(initialDomain);
  const [selectedRecordKey, setSelectedRecordKey] = useState<string>('');

  const rootValue = useMemo((): Record<string, unknown> => {
    const effectiveDomainState: unknown = state.getEffectiveState(domain);
    return isPlainRecord(effectiveDomainState) ? effectiveDomainState : {};
  }, [domain, state]);

  const recordContainer = useMemo(() => {
    for (const key of ['prefabs', 'profiles', 'recipes', 'materials', 'clouds']) {
      const candidate = rootValue[key];
      if (isPlainRecord(candidate) && Object.keys(candidate).length > 0) {
        return { field: key, entries: candidate };
      }
    }
    return null;
  }, [rootValue]);

  const activeEntryKey = useMemo(() => {
    if (!recordContainer) return '';
    const keys = Object.keys(recordContainer.entries);
    return selectedRecordKey && keys.includes(selectedRecordKey)
      ? selectedRecordKey
      : (keys[0] ?? '');
  }, [recordContainer, selectedRecordKey]);

  const beginTx = (label: string) => {
    if (!store.getState().activeTransaction) store.getState().beginTransaction(label);
  };
  const endTx = () => {
    if (store.getState().activeTransaction) store.getState().commitTransaction();
  };

  const writeAtPath = (path: readonly (string | number)[], nextVal: unknown, label: string) => {
    store.getState().updateDraft(
      domain,
      (draft) => {
        if (path.length === 0) return;
        let cur: unknown = draft;
        for (const seg of path.slice(0, -1)) {
          if (isUnknownArray(cur)) {
            cur = cur[Number(seg)];
          } else if (isPlainRecord(cur)) {
            cur = cur[String(seg)];
          } else {
            return;
          }
          if (cur === null || cur === undefined) return;
        }
        const last = path.at(-1);
        if (last === undefined) return;
        if (isUnknownArray(cur)) {
          cur[Number(last)] = nextVal;
        } else if (isPlainRecord(cur)) {
          cur[String(last)] = nextVal;
        }
      },
      label,
    );
  };

  const renderNode = (
    value: unknown,
    path: readonly (string | number)[],
    depth: number,
  ): ReactNode => {
    if (depth > 6 || value === undefined || value === null) return null;
    const lastSeg = String(path[path.length - 1] ?? '');
    if (lastSeg === 'schemaEpoch' || lastSeg === 'schemaMajor') return null;

    const meta = lookupFieldMeta(domain, path);
    if (meta?.hidden) return null;
    const label = meta?.label ?? lastSeg;
    const keyId = path.join('.');

    const leaf = renderMetadataLeafField({
      keyId,
      label,
      value,
      meta,
      state,
      onWrite: (nextVal) => writeAtPath(path, nextVal, `修改${label}`),
      beginTx: () => beginTx(`修改${label}`),
      endTx,
    });
    if (leaf.handled) return leaf.node;

    if (isUnknownArray(value)) {
      return (
        <div
          key={keyId}
          className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-neutral-900/35 p-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-foreground">
              {label} ({value.length})
            </span>
            {value.length > 0 && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  const nextItem = cloneTemplateItem(value.at(-1));
                  writeAtPath(path, [...value, nextItem], `新增${label}元素`);
                }}
              >
                <Plus className="size-3" />+ 新增
              </Button>
            )}
          </div>
          {value.map((item, idx) => (
            <div
              key={idx}
              className="flex flex-col gap-1.5 rounded border border-border/60 bg-neutral-950/50 p-1.5"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] text-muted-foreground">#{idx + 1}</span>
                <div className="flex items-center gap-0.5">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-5"
                    disabled={idx === 0}
                    title="上移"
                    onClick={() => {
                      const next = [...value];
                      const prevItem = next[idx - 1];
                      next[idx - 1] = next[idx];
                      next[idx] = prevItem;
                      writeAtPath(path, next, `上移${label}项`);
                    }}
                  >
                    <ArrowUp className="size-3" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-5"
                    disabled={idx === value.length - 1}
                    title="下移"
                    onClick={() => {
                      const next = [...value];
                      const nextItem = next[idx + 1];
                      next[idx + 1] = next[idx];
                      next[idx] = nextItem;
                      writeAtPath(path, next, `下移${label}项`);
                    }}
                  >
                    <ArrowDown className="size-3" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-5 text-red-300"
                    disabled={value.length <= 1}
                    title="删除"
                    onClick={() => {
                      const next = value.filter((_, i) => i !== idx);
                      writeAtPath(path, next, `删除${label}项`);
                    }}
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </div>
              </div>
              {renderNode(item, [...path, idx], depth + 1)}
            </div>
          ))}
        </div>
      );
    }

    if (isPlainRecord(value)) {
      const entries = Object.entries(value).filter(
        ([k]) => k !== 'schemaEpoch' && k !== 'schemaMajor',
      );
      return (
        <div
          key={keyId}
          className="flex flex-col gap-2 rounded-md border border-border/60 bg-neutral-900/30 p-2"
        >
          {path.length > 0 && (
            <span className="text-[11px] font-semibold text-foreground">{label}</span>
          )}
          {entries.map(([k, v]) => renderNode(v, [...path, k], depth + 1))}
        </div>
      );
    }

    return null;
  };

  const targetNode =
    recordContainer && activeEntryKey ? recordContainer.entries[activeEntryKey] : rootValue;
  const targetPath =
    recordContainer && activeEntryKey ? [recordContainer.field, activeEntryKey] : [];

  return (
    <div className="flex flex-col gap-2.5 pt-1">
      <div className="grid grid-cols-2 gap-1.5">
        <Select<AuthoringDomain>
          value={domain}
          onValueChange={(next) => {
            if (next) {
              setDomain(next);
              setSelectedRecordKey('');
            }
          }}
        >
          <SelectTrigger aria-label="选择检查配置表">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {INSPECTABLE_DOMAINS.map((d) => (
              <SelectItem key={d} value={d}>
                {DOMAIN_LABELS_CN[d]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {recordContainer && (
          <Select
            value={activeEntryKey}
            onValueChange={(next) => {
              if (next) setSelectedRecordKey(next);
            }}
          >
            <SelectTrigger aria-label="选择子条目">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.keys(recordContainer.entries).map((key) => {
                const entry = recordContainer.entries[key];
                const cnTitle =
                  isPlainRecord(entry) && typeof entry['displayName'] === 'string'
                    ? `${entry['displayName']} (${key})`
                    : key;
                return (
                  <SelectItem key={key} value={key}>
                    {cnTitle}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        )}
      </div>

      {renderNode(targetNode, targetPath, 0)}
    </div>
  );
}

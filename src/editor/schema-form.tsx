import { useState, useSyncExternalStore } from 'react';
import type { z } from 'zod';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import {
  deepEqual,
  type DeepPartial,
  type DocumentStore,
  type DomainMap,
} from '../core/document-store';
import type { AuthoringDomain } from '../schemas';
import {
  buildSessionPatch,
  getAt,
  getDef,
  hexToRgb,
  isColor,
  rgbToHex,
  setAtMut,
  unwrapSchema,
  type PathSegment,
} from './editor-helpers';

export type { PathSegment };
export type EditTargetMode = 'draft' | 'session';

type ChangeFn = (path: readonly PathSegment[], next: unknown, label: string) => void;
interface FieldCtx {
  savedRoot: unknown;
  draftRoot: unknown;
  overrideRoot: unknown;
  onChange: ChangeFn;
}
interface NodeProps {
  label: string;
  schema: z.ZodTypeAny;
  path: readonly PathSegment[];
  value: unknown;
  ctx: FieldCtx;
  depth: number;
}

function StateBadge({ saved, draft, ov }: { saved: unknown; draft: unknown; ov: unknown }) {
  const kind =
    ov !== undefined && ov !== null ? 'session' : !deepEqual(saved, draft) ? 'draft' : 'saved';
  const variant = kind === 'session' ? 'default' : kind === 'draft' ? 'warning' : 'outline';
  const txt = kind === 'session' ? 'Session' : kind === 'draft' ? 'Draft *' : 'Saved';
  return (
    <Badge variant={variant} className="px-1.5 py-0 text-[9.5px]">
      {txt}
    </Badge>
  );
}

function NumberInput({
  label,
  schema,
  path,
  value,
  onChange,
}: Omit<NodeProps, 'ctx' | 'depth'> & { value: number; onChange: ChangeFn }) {
  const fin = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const m = schema as unknown as { minValue?: number; maxValue?: number; isInt?: boolean };
  const [min, max, isInt] = [fin(m.minValue), fin(m.maxValue), Boolean(m.isInt)];
  const bounded = min !== undefined && max !== undefined && max - min <= 100_000 && max > min;
  const step = isInt ? 1 : bounded && max! - min! <= 2 ? 0.01 : 0.1;
  const val = Number.isFinite(value) ? value : 0;
  const onC = (e: { target: { value: string } }) => {
    const raw = Number(e.target.value);
    if (!Number.isFinite(raw)) return;
    let v = isInt ? Math.round(raw) : raw;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    onChange(path, v, `Edit ${label}`);
  };
  const props = { min, max, step, value: val, onChange: onC };
  return (
    <div className="flex items-center gap-2">
      {bounded && <input className="flex-1 accent-neutral-200" type="range" {...props} />}
      <Input
        className={bounded ? 'w-20 font-mono text-[11px]' : 'font-mono text-[11px]'}
        type="number"
        {...props}
      />
    </div>
  );
}

function TupleField({
  label,
  items,
  path,
  value,
  onChange,
}: {
  label: string;
  items: z.ZodTypeAny[];
  path: readonly PathSegment[];
  value: unknown[];
  onChange: ChangeFn;
}) {
  const allNum =
    items.length >= 2 &&
    items.length <= 4 &&
    items.every((it) => getDef(unwrapSchema(it).inner).type === 'number');
  const rawInput = (it: z.ZodTypeAny, i: number) => {
    const num = getDef(unwrapSchema(it).inner).type === 'number';
    const onC = (e: { target: { value: string } }) => {
      const n = [...value];
      n[i] = num ? Number(e.target.value) : e.target.value;
      onChange(path, n, `Edit ${label}[${i}]`);
    };
    return (
      <Input
        key={i}
        className="font-mono text-[11px]"
        type={num ? 'number' : 'text'}
        value={String(value[i] ?? '')}
        onChange={onC}
      />
    );
  };
  if (!allNum) return <div className="flex items-center gap-1.5">{items.map(rawInput)}</div>;
  const colorMode = isColor(label, items.length);
  const axes = colorMode ? ['R', 'G', 'B', 'A'] : ['X', 'Y', 'Z', 'W'];
  const setAxis = (i: number, n: number) => {
    if (!Number.isFinite(n)) return;
    const next = [...value];
    next[i] = n;
    onChange(path, next, `Edit ${label}.${axes[i]}`);
  };
  const setRgb = (hex: string) =>
    onChange(path, [...hexToRgb(hex), ...value.slice(3)], `Edit ${label}`);
  const axisEl = (_: unknown, i: number) => {
    const v = Number.isFinite(Number(value[i])) ? Number(value[i]) : 0;
    return (
      <label key={i} className="flex items-center gap-1 text-[10px] text-muted-foreground">
        <span className="font-mono">{axes[i]}</span>
        <Input
          className="px-1.5 font-mono text-[11px]"
          type="number"
          step={0.05}
          value={v}
          onChange={(e) => setAxis(i, Number(e.target.value))}
        />
      </label>
    );
  };
  return (
    <div className="flex items-center gap-2">
      {colorMode && (
        <input
          type="color"
          aria-label={`${label} color`}
          value={rgbToHex(value.map(Number))}
          className="h-6 w-7 cursor-pointer rounded border border-border bg-transparent p-0"
          onChange={(e) => setRgb(e.target.value)}
        />
      )}
      <div
        className="grid flex-1 gap-1.5"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map(axisEl)}
      </div>
    </div>
  );
}

function CollectionField(p: NodeProps & { kind: 'record' | 'array' }) {
  const { kind, label, schema, path, value, ctx, depth } = p;
  const [selected, setSelected] = useState('0');
  const isRec = kind === 'record';
  const rec = (isRec && value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const arr = !isRec && Array.isArray(value) ? value : [];
  const entries = isRec
    ? Object.keys(rec).map((k) => ({ key: k, opt: k, val: rec[k] }))
    : arr.map((it, i) => {
        const o = it && typeof it === 'object' ? (it as Record<string, unknown>) : null;
        return {
          key: i,
          opt: `[${i}]${o?.id ? ` · ${String(o.id)}` : o?.name ? ` · ${String(o.name)}` : ''}`,
          val: it,
        };
      });
  const act = entries.find((e) => String(e.key) === selected) ?? entries[0];
  const node = (lbl: string, sub: PathSegment, val: unknown) => (
    <FieldNode
      key={String(sub)}
      label={lbl}
      schema={schema}
      path={[...path, sub]}
      value={val}
      ctx={ctx}
      depth={depth + 1}
    />
  );
  return (
    <details
      open={depth < 1 && (isRec || arr.length <= 4)}
      className="mb-1.5 rounded-lg border border-border bg-neutral-900/45 px-2.5 py-2"
    >
      <summary className="flex cursor-pointer items-center justify-between text-[11.5px] font-semibold text-foreground select-none">
        {`${label} ${isRec ? `(${entries.length})` : `[${entries.length}]`}`}
      </summary>
      {!entries.length ? (
        <div className="mt-1 text-[10.5px] text-muted-foreground">Empty</div>
      ) : !isRec && arr.length <= 4 ? (
        <div className="mt-2">{entries.map((e) => node(`#${e.key}`, e.key, e.val))}</div>
      ) : act ? (
        <div className="mt-2 flex flex-col gap-2">
          <NativeSelect value={String(act.key)} onChange={(e) => setSelected(e.target.value)}>
            {entries.map((e) => (
              <option key={e.key} value={String(e.key)}>
                {e.opt}
              </option>
            ))}
          </NativeSelect>
          {node(isRec ? String(act.key) : `${label}[${act.key}]`, act.key, act.val)}
        </div>
      ) : null}
    </details>
  );
}

function FieldNode(p: NodeProps) {
  const { label, schema, path, value, ctx, depth } = p;
  const { inner, isNullable } = unwrapSchema(schema);
  const def = getDef(inner);
  const badge = (
    <StateBadge
      saved={getAt(ctx.savedRoot, path)}
      draft={getAt(ctx.draftRoot, path)}
      ov={getAt(ctx.overrideRoot, path)}
    />
  );
  const child = (l: string, s: z.ZodTypeAny, sub: PathSegment, v: unknown) => (
    <FieldNode
      key={String(sub)}
      label={l}
      schema={s}
      path={[...path, sub]}
      value={v}
      ctx={ctx}
      depth={depth + 1}
    />
  );
  if (value === null && isNullable) {
    return (
      <div className="flex flex-col gap-1 border-b border-border/60 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>{label}</span>
          <span className="flex items-center gap-1.5">
            {badge}
            <span className="font-mono text-[10px] text-muted-foreground">null</span>
          </span>
        </div>
      </div>
    );
  }
  if (def.type === 'object' && def.shape) {
    const objVal = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    return (
      <details
        open={depth < 2}
        className="mb-1.5 rounded-lg border border-border bg-neutral-900/45 px-2.5 py-2"
      >
        <summary className="flex cursor-pointer items-center justify-between text-[11.5px] font-semibold text-foreground select-none">
          <span>{label}</span>
          {badge}
        </summary>
        <div className="mt-2">
          {Object.entries(def.shape).map(([k, cs]) => child(k, cs, k, objVal[k]))}
        </div>
      </details>
    );
  }
  if ((def.type === 'record' && def.valueType) || (def.type === 'array' && def.element)) {
    const sc = (def.type === 'record' ? def.valueType : def.element)!;
    return <CollectionField {...p} kind={def.type === 'record' ? 'record' : 'array'} schema={sc} />;
  }
  if (def.type === 'union' && def.options?.length) {
    const d = def.discriminator;
    const matched =
      (d && value && typeof value === 'object'
        ? def.options.find((opt) =>
            getDef(getDef(opt).shape?.[d] as z.ZodTypeAny).values?.includes(
              (value as Record<string, unknown>)[d],
            ),
          )
        : undefined) ?? def.options.find((opt) => opt.safeParse(value).success);
    if (matched) return <FieldNode {...p} schema={matched} />;
  }
  const onBool = (e: { target: { checked: boolean } }) =>
    ctx.onChange(path, e.target.checked, `Toggle ${label}`);
  const onSel = (e: { target: { value: string } }) =>
    ctx.onChange(path, e.target.value, `Select ${label}`);
  const onStr = (e: { target: { value: string } }) =>
    ctx.onChange(path, e.target.value, `Edit ${label}`);
  const numVal = typeof value === 'number' ? value : 0;
  const arrVal = Array.isArray(value) ? value : [];
  return (
    <div className="flex flex-col gap-1.5 border-b border-border/60 py-2 last:border-b-0">
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-foreground">
        <span className="truncate font-medium">{label}</span>
        {badge}
      </div>
      {def.type === 'number' && (
        <NumberInput
          label={label}
          schema={inner}
          path={path}
          value={numVal}
          onChange={ctx.onChange}
        />
      )}
      {def.type === 'boolean' && (
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            className="accent-neutral-200"
            checked={Boolean(value)}
            onChange={onBool}
          />
          <span>{value ? 'Enabled' : 'Disabled'}</span>
        </label>
      )}
      {def.type === 'enum' && def.entries && (
        <NativeSelect value={String(value ?? '')} onChange={onSel}>
          {Object.values(def.entries).map((e) => (
            <option key={String(e)} value={String(e)}>
              {String(e)}
            </option>
          ))}
        </NativeSelect>
      )}
      {def.type === 'literal' && (
        <div className="font-mono text-[11px] text-muted-foreground">
          {String(def.values?.[0] ?? value ?? '')}
        </div>
      )}
      {def.type === 'string' && (
        <Input type="text" value={typeof value === 'string' ? value : ''} onChange={onStr} />
      )}
      {def.type === 'tuple' && def.items && (
        <TupleField
          label={label}
          items={def.items}
          path={path}
          value={arrVal}
          onChange={ctx.onChange}
        />
      )}
    </div>
  );
}

export interface SchemaFormProps<K extends AuthoringDomain> {
  store: DocumentStore;
  domain: K;
  path?: readonly PathSegment[];
  schema?: z.ZodTypeAny;
  mode?: EditTargetMode;
  title?: string;
}

export function SchemaForm<K extends AuthoringDomain>({
  store,
  domain,
  path = [],
  schema,
  mode = 'draft',
  title,
}: SchemaFormProps<K>) {
  const storeState = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const doc = storeState.domains[domain];
  const effective = storeState.getEffectiveState(domain);
  const actSchema = schema ?? (doc.schema as z.ZodTypeAny);
  const clear = () => store.getState().clearSessionOverride(domain);
  const onChange: ChangeFn = (fullPath, next, label) => {
    try {
      if (mode === 'session') {
        const patch = buildSessionPatch(effective, fullPath, next) as DeepPartial<DomainMap[K]>;
        store.getState().setSessionOverride(domain, patch);
      } else
        store.getState().updateDraft(domain, (draft) => setAtMut(draft, fullPath, next), label);
    } catch (err) {
      console.warn(`[SchemaForm] Rejected invalid value for ${domain}:`, err);
    }
  };
  const ctx: FieldCtx = {
    savedRoot: doc.savedSource,
    draftRoot: doc.draftSource,
    overrideRoot: doc.sessionOverride,
    onChange,
  };
  return (
    <div className="flex flex-col gap-2">
      {mode === 'session' && doc.sessionOverride !== null && (
        <Button variant="secondary" size="xs" className="self-end" onClick={clear}>
          Clear {domain} Session Overrides
        </Button>
      )}
      <FieldNode
        label={title ?? domain}
        schema={actSchema}
        path={path}
        value={getAt(effective, path)}
        ctx={ctx}
        depth={0}
      />
    </div>
  );
}

import { useMemo, useState } from 'react';
import { Swords } from 'lucide-react';
import {
  deepEqual,
  type DeepPartial,
  type EnemyArchetype,
  type GameplayCatalog,
  type GameplayProfile,
} from '@free-world/shared';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  studioToast,
} from '@free-world/ui';
import { AdvancedMetadataDrawer, CombatEnemyAndAdvancedPanel } from './combat-enemy-panel';
import {
  CombatDebugBar,
  CombatSessionBar,
  buildCombatSectionPaths,
  type CombatSectionId,
} from './combat-header-cards';
import { CombatPlayerPanels } from './combat-player-panels';
import { buildCatalogOptions, useDocumentState } from './inspector-utils';
import type { StudioInspectorProps } from './types';
import { WeaponFeelPanel } from './weapon-feel-panel';

function getPathVal(root: unknown, path: readonly (string | number)[]): unknown {
  let cur: unknown = root;
  for (const seg of path) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[String(seg)];
  }
  return cur;
}

export function CombatFeelInspector({ store, engineHost, mode, onLog }: StudioInspectorProps) {
  const state = useDocumentState(store);
  const gameplayDoc = state.domains.gameplay;
  const effective = state.getEffectiveState('gameplay');
  const draft = gameplayDoc.draftSource;

  const profileKey = effective.activeProfile;
  const profile = effective.profiles[profileKey] ?? Object.values(effective.profiles)[0];

  const [selectedEnemyId, setSelectedEnemyId] = useState<string>('placeholder_grunt');

  const hasAnySessionOverride = gameplayDoc.sessionOverride !== null;
  const writeToSession = mode === 'play' || hasAnySessionOverride;

  const enemyOptions = useMemo(() => buildCatalogOptions(state, 'enemyArchetypes'), [state]);
  const sectionPaths = useMemo(() => buildCombatSectionPaths(profileKey), [profileKey]);

  const knownClipsByPack = useMemo(() => {
    const out: Record<string, readonly string[]> = {};
    for (const [packId, pack] of Object.entries(effective.weaponAssets.animationPacks)) {
      out[packId] = pack.knownClips;
    }
    return out;
  }, [effective.weaponAssets.animationPacks]);

  const isSectionOverridden = (sec: CombatSectionId): boolean => {
    if (!hasAnySessionOverride) return false;
    return sectionPaths[sec].some(
      (path) => !deepEqual(getPathVal(effective, path), getPathVal(draft, path)),
    );
  };

  const promoteSection = (sec: CombatSectionId, titleCn: string) => {
    let promoted = false;
    for (const path of sectionPaths[sec]) {
      if (store.getState().promoteSessionToDraft('gameplay', path)) promoted = true;
    }
    if (promoted) {
      studioToast.success(`已将「${titleCn}」临时参数写入正式草稿`);
      onLog?.(`已将「${titleCn}」参数写入正式草稿`, 'success');
    }
  };

  const beginTx = (label: string) => {
    if (!writeToSession && !store.getState().activeTransaction) {
      store.getState().beginTransaction(label);
    }
  };
  const endTx = () => {
    if (!writeToSession && store.getState().activeTransaction) {
      store.getState().commitTransaction();
    }
  };

  const updateProfile = (mutator: (p: GameplayProfile) => void, label: string) => {
    if (writeToSession) {
      const nextCatalog: GameplayCatalog = structuredClone(effective);
      const target =
        nextCatalog.profiles[nextCatalog.activeProfile] ?? Object.values(nextCatalog.profiles)[0];
      if (target) mutator(target);
      store
        .getState()
        .setSessionOverride('gameplay', nextCatalog as unknown as DeepPartial<GameplayCatalog>);
      return;
    }
    store.getState().updateDraft(
      'gameplay',
      (d) => {
        const target = d.profiles[d.activeProfile] ?? Object.values(d.profiles)[0];
        if (target) mutator(target);
      },
      label,
    );
  };

  if (!profile) {
    return <div className="p-3 text-xs text-muted-foreground">未找到角色与战斗手感配置。</div>;
  }

  const activeEnemyKey =
    selectedEnemyId in profile.enemyArchetypes
      ? selectedEnemyId
      : (Object.keys(profile.enemyArchetypes)[0] ?? 'placeholder_grunt');
  const enemy = profile.enemyArchetypes[activeEnemyKey];

  const updateEnemy = (mutator: (e: EnemyArchetype) => void, label: string) => {
    updateProfile((p) => {
      const target = p.enemyArchetypes[activeEnemyKey];
      if (target) mutator(target);
    }, label);
  };

  const renderSectionBadges = (sec: CombatSectionId, titleCn: string) => {
    if (!isSectionOverridden(sec)) return null;
    return (
      <span className="ml-auto flex items-center gap-1.5 pr-1">
        <Badge variant="warning" className="h-4 px-1 text-[9.5px]">
          试玩临时值
        </Badge>
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation();
            promoteSection(sec, titleCn);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.stopPropagation();
              e.preventDefault();
              promoteSection(sec, titleCn);
            }
          }}
          className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/30"
        >
          写入草稿
        </span>
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5">
      <CombatSessionBar
        store={store}
        mode={mode}
        hasAnySessionOverride={hasAnySessionOverride}
        dirty={gameplayDoc.dirty}
        writeToSession={writeToSession}
        onLog={onLog}
      />
      <CombatDebugBar engineHost={engineHost} activeEnemyKey={activeEnemyKey} onLog={onLog} />

      <Accordion
        type="multiple"
        defaultValue={['locomotion', 'dodge', 'camera', 'weapons', 'enemies']}
      >
        <CombatPlayerPanels
          profile={profile}
          renderSectionBadges={renderSectionBadges}
          updateProfile={updateProfile}
          beginTx={beginTx}
          endTx={endTx}
        />

        <AccordionItem value="weapons">
          <AccordionTrigger>
            <span className="flex w-full items-center gap-1.5">
              <Swords className="size-3.5 text-rose-400" />
              <span>1~7 号武器动作手感</span>
              {renderSectionBadges('weapons', '1~7 号武器动作手感')}
            </span>
          </AccordionTrigger>
          <AccordionContent>
            <WeaponFeelPanel
              profile={profile}
              knownClipsByPack={knownClipsByPack}
              updateProfile={updateProfile}
              beginTx={beginTx}
              endTx={endTx}
            />
          </AccordionContent>
        </AccordionItem>

        <CombatEnemyAndAdvancedPanel
          activeEnemyKey={activeEnemyKey}
          onSelectEnemyKey={setSelectedEnemyId}
          enemy={enemy}
          enemyOptions={enemyOptions}
          sectionBadgeNode={renderSectionBadges('enemies', '敌人属性与 AI')}
          updateEnemy={updateEnemy}
          beginTx={beginTx}
          endTx={endTx}
        />
      </Accordion>

      <AdvancedMetadataDrawer store={store} />
    </div>
  );
}

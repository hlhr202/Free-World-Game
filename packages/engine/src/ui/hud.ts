import { Vector3, type Camera } from 'three/webgpu';
import { buttonVariants, shadcnSurface } from './variants';
import type { ObjectivePhase } from '../core/world';
import {
  ENCOUNTER_OBJECTIVE_ACTIVE_TEXT,
  ENCOUNTER_OBJECTIVE_COMPLETED_TEXT,
  ENCOUNTER_RESET_PROMPT_TEXT,
} from '../gameplay/encounter/encounter-system';
import {
  applyHudLayoutMode,
  COMPACT_HUD_MAX_WIDTH,
  computeEnemyBarOpacity,
  createDomHudElement,
  createHudBarRow,
  ENEMY_BAR_FADE_START_M,
  ENEMY_BAR_MAX_DIST_M,
  HUD_LAYOUT_CLASSES,
  hudEl,
  resolveHudLayoutMode,
  setHudVisible as setVisible,
  SLOT_ACTIVE_CLS,
  SLOT_INACTIVE_CLS,
  WEAPON_SLOTS,
  type HudClassListLike,
  type HudCreateElementFn,
  type HudElementLike,
  type HudLayoutMode,
  type HudStyleLike,
  type HudTagName,
} from './hud-layout';

export {
  COMPACT_HUD_MAX_WIDTH,
  computeEnemyBarOpacity,
  ENEMY_BAR_FADE_START_M,
  ENEMY_BAR_MAX_DIST_M,
  resolveHudLayoutMode,
  type HudClassListLike,
  type HudCreateElementFn,
  type HudElementLike,
  type HudLayoutMode,
  type HudStyleLike,
  type HudTagName,
};

export interface HudEnemyBarInput {
  id: string;
  label?: string | undefined;
  hp: number;
  maxHp: number;
  worldPosition: readonly [number, number, number];
}

export interface HudSnapshot {
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  activeSlot: number;
  isRangedWeapon: boolean;
  ammo: number;
  magazine: number;
  reloading: boolean;
  reloadProgress: number;
  chargeProgress: number;
  chargeLabel?: string | undefined;
  aiming: boolean;
  objectivePhase: ObjectivePhase;
  resetHoldProgress: number;
  enemies: readonly HudEnemyBarInput[];
  camera?: Camera | null | undefined;
  viewportWidth?: number | undefined;
  viewportHeight?: number | undefined;
  toastText?: string | null | undefined;
}

export interface HudOptions<TElement extends HudElementLike<TElement> = HTMLElement> {
  container: TElement;
  onResetClick?: (() => void) | undefined;
  createElement?: HudCreateElementFn<TElement> | undefined;
  defaultViewportWidth?: number | undefined;
  defaultViewportHeight?: number | undefined;
}

export class GameHud<TElement extends HudElementLike<TElement> = HTMLElement> {
  readonly root: TElement;
  private readonly createNode: HudCreateElementFn<TElement>;
  private readonly defaultViewportWidth: number | undefined;
  private readonly defaultViewportHeight: number | undefined;
  private readonly objectiveBanner: TElement;
  private readonly centerOverlay: TElement;
  private readonly centerTitle: TElement;
  private readonly centerPrompt: TElement;
  private readonly resetButton: TElement;
  private readonly resetHoldWrap: TElement;
  private readonly resetHoldFill: TElement;
  private readonly crosshair: TElement;
  private readonly toastEl: TElement;
  private readonly hpFill: TElement;
  private readonly hpText: TElement;
  private readonly staminaFill: TElement;
  private readonly staminaText: TElement;
  private readonly ammoBox: TElement;
  private readonly ammoText: TElement;
  private readonly reloadPrompt: TElement;
  private readonly reloadFill: TElement;
  private readonly chargeWrap: TElement;
  private readonly chargeLabel: TElement;
  private readonly chargeFill: TElement;
  private readonly hotbarItems: TElement[] = [];
  private readonly enemyLayer: TElement;
  private readonly enemyBars = new Map<
    string,
    { root: TElement; fill: TElement; label: TElement }
  >();

  private readonly projectedEnemyPos = new Vector3();
  private readonly vitalsBox: TElement;
  private readonly bottomCenterStack: TElement;
  private onResetClick: (() => void) | null;
  private toastTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private lastToastText: string | null = null;
  private touchLayout = false;
  private layoutMode: HudLayoutMode = 'desktop';
  private lastViewportWidth: number | undefined;
  private disposed = false;

  constructor(options: HudOptions<TElement>) {
    this.onResetClick = options.onResetClick ?? null;
    this.createNode = options.createElement ?? createDomHudElement<TElement>;
    this.defaultViewportWidth = options.defaultViewportWidth;
    this.defaultViewportHeight = options.defaultViewportHeight;

    const el = (tag: HudTagName, className: string, text?: string): TElement =>
      hudEl(tag, className, text, this.createNode);

    this.root = el('div', 'pointer-events-none absolute inset-0 z-20 text-foreground select-none');
    this.root.dataset['testid'] = 'player-hud';
    this.root.dataset['hudLayout'] = 'desktop';

    this.objectiveBanner = el(
      'div',
      `${shadcnSurface.hudPanel} absolute left-1/2 hidden -translate-x-1/2 font-semibold tracking-wide whitespace-nowrap ${HUD_LAYOUT_CLASSES.objectiveBanner.desktop.join(' ')}`,
    );
    this.objectiveBanner.dataset['testid'] = 'hud-objective-banner';

    this.toastEl = el(
      'div',
      `${shadcnSurface.hudPanel} absolute left-1/2 hidden -translate-x-1/2 px-3.5 py-1.5 text-xs font-medium text-foreground whitespace-nowrap ${HUD_LAYOUT_CLASSES.toastEl.desktop.join(' ')}`,
    );
    this.toastEl.dataset['testid'] = 'hud-toast';

    this.crosshair = el(
      'div',
      'absolute top-1/2 left-1/2 hidden size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-neutral-100/90 shadow-md',
    );
    this.crosshair.dataset['testid'] = 'hud-crosshair';

    this.centerOverlay = el(
      'div',
      `${shadcnSurface.card} absolute top-[42%] left-1/2 hidden -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3 px-8 py-6 text-center`,
    );
    this.centerOverlay.dataset['testid'] = 'hud-center-overlay';
    this.centerTitle = el('div', 'text-2xl font-bold tracking-tight text-foreground');
    this.centerPrompt = el('div', 'text-xs text-muted-foreground');
    this.resetButton = el(
      'button',
      `${buttonVariants({ variant: 'default', size: 'default' })} pointer-events-auto mt-1`,
      '重新开始 (F8)',
    );
    this.resetButton.dataset['testid'] = 'hud-reset-button';
    this.resetButton.addEventListener('click', this.handleResetClick);
    this.centerOverlay.append(this.centerTitle, this.centerPrompt, this.resetButton);

    this.resetHoldWrap = el(
      'div',
      `${shadcnSurface.hudPanel} absolute top-[62%] left-1/2 hidden w-56 -translate-x-1/2 flex-col gap-1.5 border-destructive/45 px-3 py-2`,
    );
    const holdTrack = el('div', shadcnSurface.progressTrack);
    this.resetHoldFill = el('div', 'h-full w-0 rounded-full bg-destructive');
    holdTrack.append(this.resetHoldFill);
    this.resetHoldWrap.append(
      el('div', 'text-center text-xs text-red-200', '正在重置场景...'),
      holdTrack,
    );

    const vitalsBox = el(
      'div',
      `${shadcnSurface.hudPanel} absolute flex flex-col ${HUD_LAYOUT_CLASSES.vitalsBox.desktop.join(' ')}`,
    );
    vitalsBox.dataset['testid'] = 'hud-vitals-box';
    this.vitalsBox = vitalsBox;
    const hpRow = createHudBarRow('HP', 'bg-red-500', this.createNode);
    this.hpFill = hpRow.fill;
    this.hpText = hpRow.valueText;
    const stamRow = createHudBarRow('STA', 'bg-emerald-500', this.createNode);
    this.staminaFill = stamRow.fill;
    this.staminaText = stamRow.valueText;
    vitalsBox.append(hpRow.container, stamRow.container);

    this.ammoBox = el(
      'div',
      `${shadcnSurface.hudPanel} absolute hidden flex-col gap-2 ${HUD_LAYOUT_CLASSES.ammoBox.desktop.join(' ')}`,
    );
    this.ammoBox.dataset['testid'] = 'hud-ammo-box';
    const ammoTop = el('div', 'flex items-center justify-between gap-2 text-xs font-semibold');
    this.ammoText = el('span', 'font-mono tabular-nums text-foreground');
    this.reloadPrompt = el('span', 'text-[11px] text-muted-foreground');
    ammoTop.append(this.ammoText, this.reloadPrompt);
    const reloadTrack = el('div', `${shadcnSurface.progressTrack} h-1.5`);
    this.reloadFill = el('div', 'h-full w-0 rounded-full bg-primary');
    reloadTrack.append(this.reloadFill);
    this.ammoBox.append(ammoTop, reloadTrack);

    this.chargeWrap = el(
      'div',
      `${shadcnSurface.hudPanel} absolute left-1/2 hidden -translate-x-1/2 flex-col gap-1.5 px-3 py-2 ${HUD_LAYOUT_CLASSES.chargeWrap.desktop.join(' ')}`,
    );
    this.chargeLabel = el('span', 'text-center text-[11px] font-medium text-foreground');
    const chargeTrack = el('div', `${shadcnSurface.progressTrack} h-1.5`);
    this.chargeFill = el('div', 'h-full w-0 rounded-full bg-primary');
    chargeTrack.append(this.chargeFill);
    this.chargeWrap.append(this.chargeLabel, chargeTrack);

    const bottomCenterStack = el(
      'div',
      'absolute bottom-3 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1.5',
    );
    this.bottomCenterStack = bottomCenterStack;
    const hotbar = el('div', `${shadcnSurface.hudPanel} flex items-center gap-1.5 p-1.5`);
    hotbar.dataset['testid'] = 'hud-hotbar';
    for (const weaponSlot of WEAPON_SLOTS) {
      const slotEl = el('div', SLOT_INACTIVE_CLS);
      slotEl.dataset['slot'] = String(weaponSlot.slot);
      const numEl = el('span', 'font-mono text-[10.5px] opacity-75', String(weaponSlot.slot));
      const lblEl = el('span', '', weaponSlot.label);
      slotEl.append(numEl, lblEl);
      this.hotbarItems.push(slotEl);
      hotbar.append(slotEl);
    }

    const studioTip = el(
      'div',
      'inline-flex items-center gap-1.5 rounded-md border border-border bg-neutral-950/80 px-2.5 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur-md',
    );
    studioTip.dataset['testid'] = 'hud-studio-f3-hint';
    const f3Kbd = el('kbd', `${shadcnSurface.kbd} h-4 px-1 text-[10px] text-foreground`, 'F3');
    studioTip.append(el('span', '', '按'), f3Kbd, el('span', '', '呼出编辑 Studio UI'));
    bottomCenterStack.append(hotbar, studioTip);

    this.enemyLayer = el('div', 'pointer-events-none absolute inset-0');
    this.root.append(
      this.enemyLayer,
      this.objectiveBanner,
      this.toastEl,
      this.crosshair,
      this.centerOverlay,
      this.resetHoldWrap,
      vitalsBox,
      this.chargeWrap,
      bottomCenterStack,
      this.ammoBox,
    );
    options.container.append(this.root);
    if (options.container.clientWidth > 0) {
      this.lastViewportWidth = options.container.clientWidth;
      this.syncLayoutMode(this.lastViewportWidth);
    }
  }

  getLayoutMode(): HudLayoutMode {
    return this.layoutMode;
  }

  private syncLayoutMode(viewportWidth?: number): void {
    const nextMode = resolveHudLayoutMode(this.touchLayout, viewportWidth);
    if (nextMode === this.layoutMode) return;
    applyHudLayoutMode(
      {
        root: this.root,
        vitalsBox: this.vitalsBox,
        ammoBox: this.ammoBox,
        objectiveBanner: this.objectiveBanner,
        toastEl: this.toastEl,
        chargeWrap: this.chargeWrap,
        bottomCenterStack: this.bottomCenterStack,
        resetButton: this.resetButton,
      },
      this.layoutMode,
      nextMode,
    );
    this.layoutMode = nextMode;
  }

  setTouchLayout(enabled: boolean): void {
    this.touchLayout = enabled;
    this.syncLayoutMode(this.lastViewportWidth);
  }

  showToast(message: string, durationMs = 2400): void {
    if (this.disposed || !message) return;
    this.toastEl.textContent = message;
    setVisible(this.toastEl, true, 'block');
    if (this.toastTimeoutId !== null) clearTimeout(this.toastTimeoutId);
    this.toastTimeoutId = setTimeout(() => {
      if (!this.disposed) setVisible(this.toastEl, false, 'block');
      this.toastTimeoutId = null;
    }, durationMs);
  }

  update(snap: HudSnapshot): void {
    if (this.disposed) return;

    const fallbackWidth =
      this.defaultViewportWidth ??
      (typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280);
    const vw = snap.viewportWidth ?? fallbackWidth;
    this.lastViewportWidth = vw;
    this.syncLayoutMode(vw);

    const hpPct = snap.maxHp > 0 ? Math.max(0, Math.min(100, (snap.hp / snap.maxHp) * 100)) : 0;
    this.hpFill.style.width = `${hpPct.toFixed(1)}%`;
    this.hpText.textContent = `${Math.ceil(snap.hp)} / ${Math.ceil(snap.maxHp)}`;

    const stamPct =
      snap.maxStamina > 0 ? Math.max(0, Math.min(100, (snap.stamina / snap.maxStamina) * 100)) : 0;
    this.staminaFill.style.width = `${stamPct.toFixed(1)}%`;
    this.staminaText.textContent = `${Math.ceil(snap.stamina)} / ${Math.ceil(snap.maxStamina)}`;

    for (const [index, slotEl] of this.hotbarItems.entries()) {
      slotEl.className = index + 1 === snap.activeSlot ? SLOT_ACTIVE_CLS : SLOT_INACTIVE_CLS;
    }

    if (snap.isRangedWeapon) {
      setVisible(this.ammoBox, true, 'flex');
      this.ammoText.textContent = `弹药 ${snap.ammo} / ${snap.magazine}`;
      if (snap.reloading) {
        this.reloadPrompt.textContent = '装填中...';
        this.reloadFill.style.width = `${Math.max(0, Math.min(100, snap.reloadProgress * 100)).toFixed(1)}%`;
      } else {
        this.reloadPrompt.textContent =
          snap.ammo < snap.magazine ? (this.touchLayout ? '点击装填' : '按 R 装填') : '';
        this.reloadFill.style.width =
          snap.magazine > 0 ? `${(snap.ammo / snap.magazine) * 100}%` : '0%';
      }
    } else {
      setVisible(this.ammoBox, false, 'flex');
    }

    const charging = snap.chargeProgress > 0;
    setVisible(this.chargeWrap, charging, 'flex');
    if (charging) {
      this.chargeLabel.textContent = snap.chargeLabel ?? '蓄力 / 施法';
      this.chargeFill.style.width = `${Math.max(0, Math.min(100, snap.chargeProgress * 100)).toFixed(1)}%`;
    }
    setVisible(this.crosshair, snap.aiming, 'block');

    const bannerText =
      snap.objectivePhase === 'Active'
        ? ENCOUNTER_OBJECTIVE_ACTIVE_TEXT
        : snap.objectivePhase === 'Completed'
          ? ENCOUNTER_OBJECTIVE_COMPLETED_TEXT
          : '';
    this.objectiveBanner.textContent = bannerText;
    setVisible(this.objectiveBanner, Boolean(bannerText), 'block');

    const endPhase = snap.objectivePhase === 'Completed' || snap.objectivePhase === 'Failed';
    setVisible(this.centerOverlay, endPhase, 'flex');
    if (endPhase) {
      this.centerTitle.textContent =
        snap.objectivePhase === 'Completed' ? ENCOUNTER_OBJECTIVE_COMPLETED_TEXT : '你已倒下';
      this.centerTitle.className =
        snap.objectivePhase === 'Completed'
          ? 'text-2xl font-bold tracking-tight text-foreground'
          : 'text-2xl font-bold tracking-tight text-red-400';
      this.centerPrompt.textContent = this.touchLayout
        ? '点击下方按钮重置遭遇战'
        : ENCOUNTER_RESET_PROMPT_TEXT;
    }

    const resetting = snap.resetHoldProgress > 0;
    setVisible(this.resetHoldWrap, resetting, 'flex');
    if (resetting) {
      this.resetHoldFill.style.width = `${Math.min(100, snap.resetHoldProgress * 100).toFixed(1)}%`;
    }

    if (snap.toastText && snap.toastText !== this.lastToastText) {
      this.lastToastText = snap.toastText;
      this.showToast(snap.toastText);
    }
    this.updateEnemyBars(snap);
  }

  private updateEnemyBars(snap: HudSnapshot): void {
    const activeIds = new Set<string>();
    const cam = snap.camera ?? null;
    const fallbackWidth =
      this.defaultViewportWidth ??
      (typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280);
    const fallbackHeight =
      this.defaultViewportHeight ??
      (typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 720);
    const vw = snap.viewportWidth ?? fallbackWidth;
    const vh = snap.viewportHeight ?? fallbackHeight;

    if (cam) {
      for (const enemy of snap.enemies) {
        if (enemy.hp <= 0) continue;
        const opacity = computeEnemyBarOpacity(cam.position, enemy.worldPosition);
        if (opacity <= 0.01) continue;
        this.projectedEnemyPos
          .set(enemy.worldPosition[0], enemy.worldPosition[1] + 2.15, enemy.worldPosition[2])
          .project(cam);
        if (this.projectedEnemyPos.z < -1 || this.projectedEnemyPos.z > 1) continue;
        const sx = (this.projectedEnemyPos.x * 0.5 + 0.5) * vw;
        const sy = (-this.projectedEnemyPos.y * 0.5 + 0.5) * vh;
        if (sx < -60 || sx > vw + 60 || sy < -40 || sy > vh + 40) continue;

        activeIds.add(enemy.id);
        let entry = this.enemyBars.get(enemy.id);
        if (!entry) {
          const root = hudEl(
            'div',
            'absolute flex w-28 -translate-x-1/2 -translate-y-full flex-col gap-1',
            undefined,
            this.createNode,
          );
          const label = hudEl(
            'div',
            'text-center text-[11px] font-medium text-neutral-100 drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]',
            undefined,
            this.createNode,
          );
          const track = hudEl(
            'div',
            'h-1.5 w-full overflow-hidden rounded-full border border-border bg-neutral-950/85',
            undefined,
            this.createNode,
          );
          const fill = hudEl('div', 'h-full w-full bg-red-500', undefined, this.createNode);
          track.append(fill);
          root.append(label, track);
          this.enemyLayer.append(root);
          entry = { root, fill, label };
          this.enemyBars.set(enemy.id, entry);
        }
        entry.root.style.left = `${sx.toFixed(1)}px`;
        entry.root.style.top = `${sy.toFixed(1)}px`;
        entry.root.style.opacity = opacity.toFixed(3);
        entry.root.dataset['testid'] = `hud-enemy-bar-${enemy.id}`;
        setVisible(entry.root, true, 'flex');
        entry.label.textContent = enemy.label ?? '遗迹守卫';
        const pct =
          enemy.maxHp > 0 ? Math.max(0, Math.min(100, (enemy.hp / enemy.maxHp) * 100)) : 0;
        entry.fill.style.width = `${pct.toFixed(1)}%`;
      }
    }

    for (const [id, entry] of this.enemyBars.entries()) {
      if (!activeIds.has(id)) setVisible(entry.root, false, 'flex');
    }
  }

  private readonly handleResetClick = (): void => {
    this.onResetClick?.();
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.toastTimeoutId !== null) clearTimeout(this.toastTimeoutId);
    this.resetButton.removeEventListener('click', this.handleResetClick);
    this.root.remove();
    this.enemyBars.clear();
  }
}

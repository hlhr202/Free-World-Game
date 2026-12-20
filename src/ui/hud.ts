import { Vector3, type Camera } from 'three/webgpu';
import { buttonVariants, shadcnSurface } from '../components/ui/variants';
import type { ObjectivePhase } from '../core/world';
import {
  ENCOUNTER_OBJECTIVE_ACTIVE_TEXT,
  ENCOUNTER_OBJECTIVE_COMPLETED_TEXT,
  ENCOUNTER_RESET_PROMPT_TEXT,
} from '../gameplay/encounter/encounter-system';

export interface HudEnemyBarInput {
  id: string;
  label?: string;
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
  chargeLabel?: string;
  aiming: boolean;
  objectivePhase: ObjectivePhase;
  resetHoldProgress: number;
  enemies: readonly HudEnemyBarInput[];
  camera?: Camera | null;
  viewportWidth?: number;
  viewportHeight?: number;
  toastText?: string | null;
}

export interface HudOptions {
  container: HTMLElement;
  onResetClick?: () => void;
}

export const ENEMY_BAR_FADE_START_M = 24;
export const ENEMY_BAR_MAX_DIST_M = 32;

export function computeEnemyBarOpacity(
  camPos: { readonly x: number; readonly y: number; readonly z: number },
  enemyPos: readonly [number, number, number],
): number {
  const dist = Math.hypot(enemyPos[0] - camPos.x, enemyPos[1] - camPos.y, enemyPos[2] - camPos.z);
  if (dist >= ENEMY_BAR_MAX_DIST_M) return 0;
  if (dist <= ENEMY_BAR_FADE_START_M) return 1;
  return (ENEMY_BAR_MAX_DIST_M - dist) / (ENEMY_BAR_MAX_DIST_M - ENEMY_BAR_FADE_START_M);
}

const WEAPON_SLOTS: ReadonlyArray<{ slot: number; label: string }> = [
  { slot: 1, label: '单手剑' },
  { slot: 2, label: '双手剑' },
  { slot: 3, label: '双匕首' },
  { slot: 4, label: '徒手' },
  { slot: 5, label: '长弓' },
  { slot: 6, label: '重弩' },
  { slot: 7, label: '法杖' },
];

const SLOT_BASE_CLS =
  'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors';
const SLOT_ACTIVE_CLS = `${SLOT_BASE_CLS} border-neutral-300/70 bg-primary text-primary-foreground shadow-xs`;
const SLOT_INACTIVE_CLS = `${SLOT_BASE_CLS} border-border bg-secondary/75 text-muted-foreground`;
const TOUCH_VITALS_CLS = [
  'top-2.5',
  'left-[max(12px,env(safe-area-inset-left))]',
  'w-40',
  'p-2',
  'gap-1.5',
];

function el<K extends 'div' | 'button' | 'span' | 'kbd'>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setVisible(node: HTMLElement, visible: boolean, displayMode: 'block' | 'flex'): void {
  node.classList.toggle('hidden', !visible);
  node.classList.toggle(displayMode, visible);
}

export class GameHud {
  readonly root: HTMLDivElement;
  private readonly objectiveBanner: HTMLDivElement;
  private readonly centerOverlay: HTMLDivElement;
  private readonly centerTitle: HTMLDivElement;
  private readonly centerPrompt: HTMLDivElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly resetHoldWrap: HTMLDivElement;
  private readonly resetHoldFill: HTMLDivElement;
  private readonly crosshair: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly hpFill: HTMLDivElement;
  private readonly hpText: HTMLSpanElement;
  private readonly staminaFill: HTMLDivElement;
  private readonly staminaText: HTMLSpanElement;
  private readonly ammoBox: HTMLDivElement;
  private readonly ammoText: HTMLSpanElement;
  private readonly reloadPrompt: HTMLSpanElement;
  private readonly reloadFill: HTMLDivElement;
  private readonly chargeWrap: HTMLDivElement;
  private readonly chargeLabel: HTMLSpanElement;
  private readonly chargeFill: HTMLDivElement;
  private readonly hotbarItems: HTMLDivElement[] = [];
  private readonly enemyLayer: HTMLDivElement;
  private readonly enemyBars = new Map<
    string,
    { root: HTMLDivElement; fill: HTMLDivElement; label: HTMLDivElement }
  >();

  private readonly tmpVec = new Vector3();
  private readonly vitalsBox: HTMLDivElement;
  private readonly bottomCenterStack: HTMLDivElement;
  private onResetClick: (() => void) | null;
  private toastTimeoutId: number | null = null;
  private lastToastText: string | null = null;
  private touchLayout = false;
  private disposed = false;

  constructor(options: HudOptions) {
    this.onResetClick = options.onResetClick ?? null;
    this.root = el('div', 'pointer-events-none absolute inset-0 z-20 text-foreground select-none');
    this.root.dataset.testid = 'player-hud';

    this.objectiveBanner = el(
      'div',
      `${shadcnSurface.hudPanel} absolute top-6 left-1/2 hidden -translate-x-1/2 px-5 py-2 text-lg font-semibold tracking-wide whitespace-nowrap`,
    );
    this.objectiveBanner.dataset.testid = 'hud-objective-banner';

    this.toastEl = el(
      'div',
      `${shadcnSurface.hudPanel} absolute top-[74px] left-1/2 hidden -translate-x-1/2 px-3.5 py-1.5 text-xs font-medium text-foreground whitespace-nowrap`,
    );
    this.toastEl.dataset.testid = 'hud-toast';

    this.crosshair = el(
      'div',
      'absolute top-1/2 left-1/2 hidden size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-neutral-100/90 shadow-md',
    );
    this.crosshair.dataset.testid = 'hud-crosshair';

    this.centerOverlay = el(
      'div',
      `${shadcnSurface.card} absolute top-[42%] left-1/2 hidden -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3 px-8 py-6 text-center`,
    );
    this.centerOverlay.dataset.testid = 'hud-center-overlay';
    this.centerTitle = el('div', 'text-2xl font-bold tracking-tight text-foreground');
    this.centerPrompt = el('div', 'text-xs text-muted-foreground');
    this.resetButton = el(
      'button',
      `${buttonVariants({ variant: 'default', size: 'default' })} pointer-events-auto mt-1`,
      '重新开始 (F8)',
    );
    this.resetButton.dataset.testid = 'hud-reset-button';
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
      `${shadcnSurface.hudPanel} absolute bottom-4 left-5 flex w-60 flex-col gap-2.5 p-3`,
    );
    this.vitalsBox = vitalsBox;
    const hpRow = this.createBarRow('HP', 'bg-red-500');
    this.hpFill = hpRow.fill;
    this.hpText = hpRow.valueText;
    const stamRow = this.createBarRow('STA', 'bg-emerald-500');
    this.staminaFill = stamRow.fill;
    this.staminaText = stamRow.valueText;
    vitalsBox.append(hpRow.container, stamRow.container);

    this.ammoBox = el(
      'div',
      `${shadcnSurface.hudPanel} absolute right-5 bottom-4 hidden min-w-[160px] flex-col gap-2 p-3`,
    );
    this.ammoBox.dataset.testid = 'hud-ammo-box';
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
      `${shadcnSurface.hudPanel} absolute bottom-24 left-1/2 hidden w-52 -translate-x-1/2 flex-col gap-1.5 px-3 py-2`,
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
    hotbar.dataset.testid = 'hud-hotbar';
    for (const item of WEAPON_SLOTS) {
      const slotEl = el('div', SLOT_INACTIVE_CLS);
      slotEl.dataset.slot = String(item.slot);
      const numEl = el('span', 'font-mono text-[10.5px] opacity-75', String(item.slot));
      const lblEl = el('span', '', item.label);
      slotEl.append(numEl, lblEl);
      this.hotbarItems.push(slotEl);
      hotbar.append(slotEl);
    }

    const studioTip = el(
      'div',
      'inline-flex items-center gap-1.5 rounded-md border border-border bg-neutral-950/80 px-2.5 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur-md',
    );
    studioTip.dataset.testid = 'hud-studio-f3-hint';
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
  }

  /**
   * Touch (landscape mobile) layout: vitals move to the top-left corner so the left thumb owns the
   * joystick area, the keyboard hotbar / F3 hint hide (the touch panel has its own weapon strip), and
   * the ammo box moves above the right-hand action cluster.
   */
  setTouchLayout(enabled: boolean): void {
    this.touchLayout = enabled;
    const swap = (node: HTMLElement, desktop: string[], touch: string[]) => {
      node.classList.remove(...(enabled ? desktop : touch));
      node.classList.add(...(enabled ? touch : desktop));
    };
    swap(this.vitalsBox, ['bottom-4', 'left-5', 'w-60', 'p-3', 'gap-2.5'], TOUCH_VITALS_CLS);
    swap(
      this.ammoBox,
      ['right-5', 'bottom-4', 'min-w-[160px]', 'p-3'],
      [
        'top-14',
        'right-[max(12px,env(safe-area-inset-right))]',
        'min-w-[136px]',
        'px-2.5',
        'py-1.5',
      ],
    );
    swap(
      this.objectiveBanner,
      ['top-6', 'px-5', 'py-2', 'text-lg'],
      ['top-2.5', 'px-3.5', 'py-1', 'text-sm'],
    );
    swap(this.toastEl, ['top-[74px]'], ['top-11']);
    swap(this.chargeWrap, ['bottom-24'], ['bottom-8']);
    this.bottomCenterStack.classList.toggle('hidden', enabled);
    this.resetButton.textContent = enabled ? '重新开始' : '重新开始 (F8)';
  }

  showToast(message: string, durationMs = 2400): void {
    if (this.disposed || !message) return;
    this.toastEl.textContent = message;
    setVisible(this.toastEl, true, 'block');
    if (this.toastTimeoutId !== null) window.clearTimeout(this.toastTimeoutId);
    this.toastTimeoutId = window.setTimeout(() => {
      if (!this.disposed) setVisible(this.toastEl, false, 'block');
      this.toastTimeoutId = null;
    }, durationMs);
  }

  update(snap: HudSnapshot): void {
    if (this.disposed) return;

    const hpPct = snap.maxHp > 0 ? Math.max(0, Math.min(100, (snap.hp / snap.maxHp) * 100)) : 0;
    this.hpFill.style.width = `${hpPct.toFixed(1)}%`;
    this.hpText.textContent = `${Math.ceil(snap.hp)} / ${Math.ceil(snap.maxHp)}`;

    const stamPct =
      snap.maxStamina > 0 ? Math.max(0, Math.min(100, (snap.stamina / snap.maxStamina) * 100)) : 0;
    this.staminaFill.style.width = `${stamPct.toFixed(1)}%`;
    this.staminaText.textContent = `${Math.ceil(snap.stamina)} / ${Math.ceil(snap.maxStamina)}`;

    for (let i = 0; i < this.hotbarItems.length; i++) {
      const slotEl = this.hotbarItems[i]!;
      slotEl.className = i + 1 === snap.activeSlot ? SLOT_ACTIVE_CLS : SLOT_INACTIVE_CLS;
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
    const vw = snap.viewportWidth ?? window.innerWidth;
    const vh = snap.viewportHeight ?? window.innerHeight;

    if (cam) {
      for (const enemy of snap.enemies) {
        if (enemy.hp <= 0) continue;
        const opacity = computeEnemyBarOpacity(cam.position, enemy.worldPosition);
        if (opacity <= 0.01) continue;
        this.tmpVec
          .set(enemy.worldPosition[0], enemy.worldPosition[1] + 2.15, enemy.worldPosition[2])
          .project(cam);
        if (this.tmpVec.z < -1 || this.tmpVec.z > 1) continue;
        const sx = (this.tmpVec.x * 0.5 + 0.5) * vw;
        const sy = (-this.tmpVec.y * 0.5 + 0.5) * vh;
        if (sx < -60 || sx > vw + 60 || sy < -40 || sy > vh + 40) continue;

        activeIds.add(enemy.id);
        let entry = this.enemyBars.get(enemy.id);
        if (!entry) {
          const root = el(
            'div',
            'absolute flex w-28 -translate-x-1/2 -translate-y-full flex-col gap-1',
          );
          const label = el(
            'div',
            'text-center text-[11px] font-medium text-neutral-100 drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]',
          );
          const track = el(
            'div',
            'h-1.5 w-full overflow-hidden rounded-full border border-border bg-neutral-950/85',
          );
          const fill = el('div', 'h-full w-full bg-red-500');
          track.append(fill);
          root.append(label, track);
          this.enemyLayer.append(root);
          entry = { root, fill, label };
          this.enemyBars.set(enemy.id, entry);
        }
        entry.root.style.left = `${sx.toFixed(1)}px`;
        entry.root.style.top = `${sy.toFixed(1)}px`;
        entry.root.style.opacity = opacity.toFixed(3);
        entry.root.dataset.testid = `hud-enemy-bar-${enemy.id}`;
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

  private createBarRow(
    title: string,
    fillClass: string,
  ): { container: HTMLDivElement; fill: HTMLDivElement; valueText: HTMLSpanElement } {
    const container = el('div', 'flex flex-col gap-1');
    const top = el('div', 'flex items-center justify-between text-xs');
    const valueText = el('span', 'font-mono text-[11.5px] text-foreground tabular-nums');
    top.append(el('span', 'font-semibold text-muted-foreground', title), valueText);
    const track = el('div', `${shadcnSurface.progressTrack} h-2`);
    const fill = el(
      'div',
      `h-full w-full rounded-full ${fillClass} transition-[width] duration-75`,
    );
    track.append(fill);
    container.append(top, track);
    return { container, fill, valueText };
  }

  private readonly handleResetClick = (): void => {
    this.onResetClick?.();
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.toastTimeoutId !== null) window.clearTimeout(this.toastTimeoutId);
    this.resetButton.removeEventListener('click', this.handleResetClick);
    this.root.remove();
    this.enemyBars.clear();
  }
}

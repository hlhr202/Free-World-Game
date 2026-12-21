import { shadcnSurface } from './variants';

export const ENEMY_BAR_FADE_START_M = 24;
export const ENEMY_BAR_MAX_DIST_M = 32;
export const COMPACT_HUD_MAX_WIDTH = 1080;

export type HudLayoutMode = 'desktop' | 'compact' | 'touch';

export interface HudRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface HudLayoutNodes {
  root: HTMLElement;
  vitalsBox: HTMLElement;
  ammoBox: HTMLElement;
  objectiveBanner: HTMLElement;
  toastEl: HTMLElement;
  chargeWrap: HTMLElement;
  bottomCenterStack: HTMLElement;
  resetButton: HTMLElement;
}

export function hudEl<K extends 'div' | 'button' | 'span' | 'kbd'>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function setHudVisible(
  node: HTMLElement,
  visible: boolean,
  displayMode: 'block' | 'flex',
): void {
  node.classList.toggle('hidden', !visible);
  node.classList.toggle(displayMode, visible);
}

export function createHudBarRow(
  title: string,
  fillClass: string,
): { container: HTMLDivElement; fill: HTMLDivElement; valueText: HTMLSpanElement } {
  const container = hudEl('div', 'flex flex-col gap-1');
  const top = hudEl('div', 'flex items-center justify-between text-xs');
  const valueText = hudEl('span', 'font-mono text-[11.5px] text-foreground tabular-nums');
  top.append(hudEl('span', 'font-semibold text-muted-foreground', title), valueText);
  const track = hudEl('div', `${shadcnSurface.progressTrack} h-2`);
  const fill = hudEl(
    'div',
    `h-full w-full rounded-full ${fillClass} transition-[width] duration-75`,
  );
  track.append(fill);
  container.append(top, track);
  return { container, fill, valueText };
}

export function computeEnemyBarOpacity(
  camPos: { readonly x: number; readonly y: number; readonly z: number },
  enemyPos: readonly [number, number, number],
): number {
  const dist = Math.hypot(enemyPos[0] - camPos.x, enemyPos[1] - camPos.y, enemyPos[2] - camPos.z);
  if (dist >= ENEMY_BAR_MAX_DIST_M) return 0;
  if (dist <= ENEMY_BAR_FADE_START_M) return 1;
  return (ENEMY_BAR_MAX_DIST_M - dist) / (ENEMY_BAR_MAX_DIST_M - ENEMY_BAR_FADE_START_M);
}

export function resolveHudLayoutMode(touchLayout: boolean, viewportWidth?: number): HudLayoutMode {
  if (touchLayout) return 'touch';
  const vw =
    viewportWidth !== undefined && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : 1280;
  return vw < COMPACT_HUD_MAX_WIDTH ? 'compact' : 'desktop';
}

export const WEAPON_SLOTS: ReadonlyArray<{ slot: number; label: string }> = [
  { slot: 1, label: '单手剑' },
  { slot: 2, label: '双手剑' },
  { slot: 3, label: '双匕首' },
  { slot: 4, label: '徒手' },
  { slot: 5, label: '长弓' },
  { slot: 6, label: '重弩' },
  { slot: 7, label: '法杖' },
];

export const SLOT_BASE_CLS =
  'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors';
export const SLOT_ACTIVE_CLS = `${SLOT_BASE_CLS} border-neutral-300/70 bg-primary text-primary-foreground shadow-xs`;
export const SLOT_INACTIVE_CLS = `${SLOT_BASE_CLS} border-border bg-secondary/75 text-muted-foreground`;

type ResponsiveWidgetKey = 'vitalsBox' | 'ammoBox' | 'objectiveBanner' | 'toastEl' | 'chargeWrap';

export const HUD_LAYOUT_CLASSES: Readonly<
  Record<ResponsiveWidgetKey, Readonly<Record<HudLayoutMode, readonly string[]>>>
> = {
  vitalsBox: {
    desktop: ['bottom-4', 'left-5', 'w-60', 'p-3', 'gap-2.5'],
    compact: ['bottom-24', 'left-3', 'w-52', 'p-2.5', 'gap-2'],
    touch: ['top-2.5', 'left-[max(12px,env(safe-area-inset-left))]', 'w-40', 'p-2', 'gap-1.5'],
  },
  ammoBox: {
    desktop: ['right-5', 'bottom-4', 'min-w-[160px]', 'p-3'],
    compact: ['right-3', 'bottom-24', 'min-w-[148px]', 'p-2.5'],
    touch: [
      'top-14',
      'right-[max(12px,env(safe-area-inset-right))]',
      'min-w-[136px]',
      'px-2.5',
      'py-1.5',
    ],
  },
  objectiveBanner: {
    desktop: ['top-6', 'px-5', 'py-2', 'text-lg'],
    compact: ['top-3.5', 'px-4', 'py-1.5', 'text-base'],
    touch: ['top-2.5', 'px-3.5', 'py-1', 'text-sm'],
  },
  toastEl: {
    desktop: ['top-[74px]'],
    compact: ['top-14'],
    touch: ['top-11'],
  },
  chargeWrap: {
    desktop: ['bottom-24', 'w-52'],
    compact: ['bottom-24', 'w-44'],
    touch: ['bottom-8', 'w-44'],
  },
};

const WIDGET_KEYS: readonly ResponsiveWidgetKey[] = [
  'vitalsBox',
  'ammoBox',
  'objectiveBanner',
  'toastEl',
  'chargeWrap',
];

export function applyHudLayoutMode(
  nodes: HudLayoutNodes,
  prevMode: HudLayoutMode,
  nextMode: HudLayoutMode,
): void {
  for (const key of WIDGET_KEYS) {
    const node = nodes[key];
    node.classList.remove(...HUD_LAYOUT_CLASSES[key][prevMode]);
    node.classList.add(...HUD_LAYOUT_CLASSES[key][nextMode]);
  }
  const isTouch = nextMode === 'touch';
  nodes.bottomCenterStack.classList.toggle('hidden', isTouch);
  nodes.resetButton.textContent = isTouch ? '重新开始' : '重新开始 (F8)';
  nodes.root.dataset.hudLayout = nextMode;
}

export function estimateDesktopHudRects(
  mode: Exclude<HudLayoutMode, 'touch'>,
  viewportWidth: number,
  viewportHeight: number,
): Record<
  'vitalsBox' | 'bottomCenterStack' | 'ammoBox' | 'chargeWrap' | 'objectiveBanner' | 'toastEl',
  HudRect
> {
  const cx = viewportWidth * 0.5;
  const bottomCenterStack: HudRect = {
    left: cx - 245,
    right: cx + 245,
    top: viewportHeight - 12 - 70,
    bottom: viewportHeight - 12,
  };
  if (mode === 'compact') {
    return {
      vitalsBox: {
        left: 12,
        right: 12 + 208,
        top: viewportHeight - 96 - 84,
        bottom: viewportHeight - 96,
      },
      bottomCenterStack,
      ammoBox: {
        left: viewportWidth - 12 - 160,
        right: viewportWidth - 12,
        top: viewportHeight - 96 - 50,
        bottom: viewportHeight - 96,
      },
      chargeWrap: {
        left: cx - 88,
        right: cx + 88,
        top: viewportHeight - 96 - 46,
        bottom: viewportHeight - 96,
      },
      objectiveBanner: { left: cx - 140, right: cx + 140, top: 14, bottom: 50 },
      toastEl: { left: cx - 110, right: cx + 110, top: 56, bottom: 84 },
    };
  }
  return {
    vitalsBox: {
      left: 20,
      right: 20 + 240,
      top: viewportHeight - 16 - 88,
      bottom: viewportHeight - 16,
    },
    bottomCenterStack,
    ammoBox: {
      left: viewportWidth - 20 - 168,
      right: viewportWidth - 20,
      top: viewportHeight - 16 - 54,
      bottom: viewportHeight - 16,
    },
    chargeWrap: {
      left: cx - 104,
      right: cx + 104,
      top: viewportHeight - 96 - 48,
      bottom: viewportHeight - 96,
    },
    objectiveBanner: { left: cx - 160, right: cx + 160, top: 24, bottom: 68 },
    toastEl: { left: cx - 110, right: cx + 110, top: 74, bottom: 104 },
  };
}

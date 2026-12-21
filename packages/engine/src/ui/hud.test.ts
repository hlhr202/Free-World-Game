import { describe, expect, it } from 'vite-plus/test';
import {
  COMPACT_HUD_MAX_WIDTH,
  GameHud,
  resolveHudLayoutMode,
  type HudElementLike,
  type HudSnapshot,
} from './hud';
import { estimateDesktopHudRects, type HudRect } from './hud-layout';

class MockElement implements HudElementLike<MockElement> {
  readonly tagName: string;
  readonly dataset: Record<string, string | undefined> = {};
  readonly style = {
    display: '',
    width: '',
    left: '',
    top: '',
    opacity: '',
  };
  readonly children: MockElement[] = [];
  parentElement: MockElement | null = null;
  textContent: string | null = '';
  clientWidth = 0;
  clientHeight = 0;
  private classSet = new Set<string>();
  private listeners = new Map<string, Set<() => void>>();

  readonly classList = {
    add: (...tokens: string[]) => {
      for (const token of tokens) if (token) this.classSet.add(token);
    },
    remove: (...tokens: string[]) => {
      for (const token of tokens) this.classSet.delete(token);
    },
    toggle: (token: string, force?: boolean) => {
      const next = force ?? !this.classSet.has(token);
      if (next) this.classSet.add(token);
      else this.classSet.delete(token);
      return next;
    },
    contains: (token: string) => this.classSet.has(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return [...this.classSet].join(' ');
  }

  set className(value: string) {
    this.classSet = new Set(value.split(/\s+/).filter(Boolean));
  }

  append(...nodes: MockElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      if (!this.children.includes(node)) this.children.push(node);
    }
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  addEventListener(event: string, fn: () => void): void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(fn);
    this.listeners.set(event, set);
  }

  removeEventListener(event: string, fn: () => void): void {
    this.listeners.get(event)?.delete(fn);
  }

  findByTestId(testId: string): MockElement | null {
    if (this.dataset['testid'] === testId) return this;
    for (const child of this.children) {
      const found = child.findByTestId(testId);
      if (found) return found;
    }
    return null;
  }

  requireByTestId(testId: string): MockElement {
    const found = this.findByTestId(testId);
    if (!found) {
      throw new Error(`Expected HUD element with data-testid="${testId}"`);
    }
    return found;
  }
}

function makeSnapshot(overrides: Partial<HudSnapshot> = {}): HudSnapshot {
  return {
    hp: 100,
    maxHp: 100,
    stamina: 100,
    maxStamina: 100,
    activeSlot: 5,
    isRangedWeapon: true,
    ammo: 7,
    magazine: 8,
    reloading: false,
    reloadProgress: 0,
    chargeProgress: 0.5,
    chargeLabel: '蓄力 / 施法',
    aiming: true,
    objectivePhase: 'Active',
    resetHoldProgress: 0,
    enemies: [],
    viewportWidth: 1440,
    viewportHeight: 900,
    ...overrides,
  };
}

function rectsOverlap(a: HudRect, b: HudRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

describe('GameHud responsive compact / docked Studio Play layout', () => {
  it('resolves layout mode cleanly across desktop (>= 1080px), compact (< 1080px), and touch', () => {
    expect(COMPACT_HUD_MAX_WIDTH).toBe(1080);
    expect(resolveHudLayoutMode(false, 1440)).toBe('desktop');
    expect(resolveHudLayoutMode(false, 1280)).toBe('desktop');
    expect(resolveHudLayoutMode(false, 1080)).toBe('desktop');
    expect(resolveHudLayoutMode(false, 1079)).toBe('compact');
    expect(resolveHudLayoutMode(false, 806)).toBe('compact');
    expect(resolveHudLayoutMode(false, 700)).toBe('compact');
    expect(resolveHudLayoutMode(true, 1440)).toBe('touch');
    expect(resolveHudLayoutMode(true, 806)).toBe('touch');
  });

  it('switches classes cleanly between desktop, docked Studio compact, and touch without stale classes', () => {
    const container = new MockElement('div');
    container.clientWidth = 1440;
    container.clientHeight = 900;
    const hud = new GameHud<MockElement>({
      container,
      createElement: (tag) => new MockElement(tag),
      defaultViewportWidth: 1440,
      defaultViewportHeight: 900,
    });
    const root = hud.root;
    const vitals = root.requireByTestId('hud-vitals-box');
    const ammo = root.requireByTestId('hud-ammo-box');
    const hotbar = root.requireByTestId('hud-hotbar');
    const f3Hint = root.requireByTestId('hud-studio-f3-hint');

    hud.update(makeSnapshot({ viewportWidth: 1440, viewportHeight: 900 }));
    expect(hud.getLayoutMode()).toBe('desktop');
    expect(root.dataset['hudLayout']).toBe('desktop');
    expect(vitals.classList.contains('bottom-4')).toBe(true);
    expect(vitals.classList.contains('left-5')).toBe(true);
    expect(vitals.classList.contains('w-60')).toBe(true);
    expect(ammo.classList.contains('bottom-4')).toBe(true);
    expect(ammo.classList.contains('right-5')).toBe(true);

    hud.update(makeSnapshot({ viewportWidth: 806, viewportHeight: 520 }));
    expect(hud.getLayoutMode()).toBe('compact');
    expect(root.dataset['hudLayout']).toBe('compact');
    expect(vitals.classList.contains('bottom-24')).toBe(true);
    expect(vitals.classList.contains('left-3')).toBe(true);
    expect(vitals.classList.contains('w-52')).toBe(true);
    expect(vitals.classList.contains('bottom-4')).toBe(false);
    expect(ammo.classList.contains('bottom-24')).toBe(true);
    expect(ammo.classList.contains('right-3')).toBe(true);
    expect(ammo.classList.contains('bottom-4')).toBe(false);
    expect(hotbar.parentElement?.classList.contains('hidden')).toBe(false);
    expect(f3Hint.parentElement?.classList.contains('hidden')).toBe(false);

    hud.setTouchLayout(true);
    expect(hud.getLayoutMode()).toBe('touch');
    expect(vitals.classList.contains('top-2.5')).toBe(true);
    expect(vitals.classList.contains('bottom-24')).toBe(false);
    expect(hotbar.parentElement?.classList.contains('hidden')).toBe(true);

    hud.setTouchLayout(false);
    expect(hud.getLayoutMode()).toBe('compact');
    expect(vitals.classList.contains('bottom-24')).toBe(true);
    expect(vitals.classList.contains('top-2.5')).toBe(false);
    expect(hotbar.parentElement?.classList.contains('hidden')).toBe(false);

    hud.update(makeSnapshot({ viewportWidth: 1280, viewportHeight: 720 }));
    expect(hud.getLayoutMode()).toBe('desktop');
    expect(vitals.classList.contains('bottom-4')).toBe(true);
    expect(vitals.classList.contains('bottom-24')).toBe(false);
    expect(ammo.classList.contains('bottom-4')).toBe(true);
    expect(ammo.classList.contains('bottom-24')).toBe(false);

    hud.dispose();
  });

  it('guarantees zero bounding-box overlap across docked (691..1079px) and full-screen (>= 1080px) viewports', () => {
    const testViewports: ReadonlyArray<[number, number]> = [
      [691, 480],
      [700, 480],
      [806, 520],
      [960, 540],
      [1079, 600],
      [1080, 720],
      [1280, 720],
      [1440, 900],
    ];

    for (const [vw, vh] of testViewports) {
      const mode = resolveHudLayoutMode(false, vw);
      expect(mode === 'compact' || mode === 'desktop').toBe(true);
      const rects = estimateDesktopHudRects(mode === 'compact' ? 'compact' : 'desktop', vw, vh);
      const entries = Object.entries(rects);

      for (const [, rect] of entries) {
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(vw);
        expect(rect.top).toBeGreaterThanOrEqual(0);
        expect(rect.bottom).toBeLessThanOrEqual(vh);
      }

      for (const [index, [nameA, rectA]] of entries.entries()) {
        for (const [nameB, rectB] of entries.slice(index + 1)) {
          expect(
            rectsOverlap(rectA, rectB),
            `${nameA} overlapped ${nameB} at ${vw}x${vh} (${mode})`,
          ).toBe(false);
        }
      }
    }
  });
});

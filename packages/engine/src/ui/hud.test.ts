import { afterEach, describe, expect, it } from 'vite-plus/test';
import { COMPACT_HUD_MAX_WIDTH, GameHud, resolveHudLayoutMode, type HudSnapshot } from './hud';
import { estimateDesktopHudRects, type HudRect } from './hud-layout';

class MockElement {
  readonly tagName: string;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly children: MockElement[] = [];
  parentElement: MockElement | null = null;
  textContent = '';
  clientWidth = 0;
  clientHeight = 0;
  private classSet = new Set<string>();
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classSet.add(t);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classSet.delete(t);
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

  addEventListener(event: string, fn: (...args: unknown[]) => void): void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(fn);
    this.listeners.set(event, set);
  }

  removeEventListener(event: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(fn);
  }

  findByTestId(testId: string): MockElement | null {
    if (this.dataset.testid === testId) return this;
    for (const child of this.children) {
      const found = child.findByTestId(testId);
      if (found) return found;
    }
    return null;
  }
}

const origWindow = globalThis.window;
const origDocument = globalThis.document;

afterEach(() => {
  globalThis.window = origWindow;
  globalThis.document = origDocument;
});

function installMockDom(innerWidth = 1440, innerHeight = 900): MockElement {
  globalThis.window = {
    innerWidth,
    innerHeight,
    performance: globalThis.performance,
    setTimeout: ((fn: () => void) => {
      void fn;
      return 1;
    }) as unknown as typeof window.setTimeout,
    clearTimeout: (() => {}) as typeof window.clearTimeout,
  } as unknown as Window & typeof globalThis;

  globalThis.document = {
    createElement: (tag: string) => new MockElement(tag),
  } as unknown as Document;

  const container = new MockElement('div');
  container.clientWidth = innerWidth;
  container.clientHeight = innerHeight;
  return container;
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
    const container = installMockDom(1440, 900);
    const hud = new GameHud({ container: container as unknown as HTMLElement });
    const root = hud.root as unknown as MockElement;
    const vitals = root.findByTestId('hud-vitals-box')!;
    const ammo = root.findByTestId('hud-ammo-box')!;
    const hotbar = root.findByTestId('hud-hotbar')!;
    const f3Hint = root.findByTestId('hud-studio-f3-hint')!;

    // Full-screen (>= 1080px) preserves original bottom-4 layout
    hud.update(makeSnapshot({ viewportWidth: 1440, viewportHeight: 900 }));
    expect(hud.getLayoutMode()).toBe('desktop');
    expect(root.dataset.hudLayout).toBe('desktop');
    expect(vitals.classList.contains('bottom-4')).toBe(true);
    expect(vitals.classList.contains('left-5')).toBe(true);
    expect(vitals.classList.contains('w-60')).toBe(true);
    expect(ammo.classList.contains('bottom-4')).toBe(true);
    expect(ammo.classList.contains('right-5')).toBe(true);

    // Docked inside Studio viewport (~806px x 520px) lifts vitalsBox & ammoBox above hotbar
    hud.update(makeSnapshot({ viewportWidth: 806, viewportHeight: 520 }));
    expect(hud.getLayoutMode()).toBe('compact');
    expect(root.dataset.hudLayout).toBe('compact');
    expect(vitals.classList.contains('bottom-24')).toBe(true);
    expect(vitals.classList.contains('left-3')).toBe(true);
    expect(vitals.classList.contains('w-52')).toBe(true);
    expect(vitals.classList.contains('bottom-4')).toBe(false);
    expect(ammo.classList.contains('bottom-24')).toBe(true);
    expect(ammo.classList.contains('right-3')).toBe(true);
    expect(ammo.classList.contains('bottom-4')).toBe(false);
    expect(hotbar.parentElement?.classList.contains('hidden')).toBe(false);
    expect(f3Hint.parentElement?.classList.contains('hidden')).toBe(false);

    // Touch toggle from compact and back to compact preserves 806px compact classes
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

    // Closing Studio back to 1280x720 restores desktop layout cleanly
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

      for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
          const [nameA, rectA] = entries[i]!;
          const [nameB, rectB] = entries[j]!;
          expect(
            rectsOverlap(rectA, rectB),
            `${nameA} overlapped ${nameB} at ${vw}x${vh} (${mode})`,
          ).toBe(false);
        }
      }
    }
  });
});

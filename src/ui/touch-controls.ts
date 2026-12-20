import type { InputManager } from '../core/input';
import {
  TOUCH_BTN_ACTIVE,
  TOUCH_PILL_BASE,
  TOUCH_PILL_OFF,
  TOUCH_PILL_ON,
  TOUCH_SKILL_META,
  TOUCH_TIER_SHORT,
  buildTouchPanelDom,
  createTouchIcon,
  type TouchButtonId,
  type TouchButtonParts,
  type TouchButtonSpec,
  type TouchIconName,
} from './touch-icons';

const LOOK_SCALE = 1.35;
const AIM_LOOK_MULT = 0.72;
export const STICK_RADIUS = 50;
const STICK_RING_SIZE = STICK_RADIUS * 2 + 16;
export const STICK_DEAD_ZONE = 0.14;
const STICK_ZONE = 0.42;
const DRAG_LOOK_THRESHOLD_PX = 8;

export interface TouchPlayerState {
  dead: boolean;
  weapon: {
    slot: number;
    isRanged: boolean;
    isMagic?: boolean;
    aiming?: boolean;
    ammo?: number;
    magazine?: number;
  };
}

export interface TouchLayoutHost {
  setTouchLayout(enabled: boolean): void;
}

export interface TouchEnvironmentHints {
  coarsePointer?: boolean;
  maxTouchPoints?: number;
}

/** `?touch=1` forces the mobile panel (desktop preview), `?touch=0` disables it. */
export function shouldEnableTouchControls(search: string, hints?: TouchEnvironmentHints): boolean {
  const flag = new URLSearchParams(search).get('touch');
  if (flag === '1') return true;
  if (flag === '0') return false;
  const coarse =
    hints?.coarsePointer ??
    (typeof window !== 'undefined' &&
      Boolean(
        window.matchMedia?.('(pointer: coarse)').matches ||
        window.matchMedia?.('(hover: none)').matches,
      ));
  const pts =
    hints?.maxTouchPoints ??
    (typeof navigator !== 'undefined' ? (navigator.maxTouchPoints ?? 0) : 0);
  return coarse && pts > 0;
}

export interface FloatingStickStep {
  centerX: number;
  centerY: number;
  knobX: number;
  knobY: number;
  forward: number;
  right: number;
}

/** Pure floating-joystick solver: follows thumb beyond `radius` and ramps smoothly past `deadZone`. */
export function computeFloatingStick(
  centerX: number,
  centerY: number,
  fingerX: number,
  fingerY: number,
  radius = STICK_RADIUS,
  deadZone = STICK_DEAD_ZONE,
): FloatingStickStep {
  let cx = centerX;
  let cy = centerY;
  let dx = fingerX - cx;
  let dy = fingerY - cy;
  const len = Math.hypot(dx, dy);
  if (len > radius) {
    const pull = (len - radius) / len;
    cx += dx * pull;
    cy += dy * pull;
    dx = fingerX - cx;
    dy = fingerY - cy;
  }
  const dist = Math.hypot(dx, dy);
  const norm = Math.min(1, dist / radius);
  let forward = 0;
  let right = 0;
  if (norm > deadZone) {
    const ramp = (norm - deadZone) / (1 - deadZone);
    const inv = ramp / Math.max(1e-5, dist);
    forward = -dy * inv;
    right = dx * inv;
  }
  return { centerX: cx, centerY: cy, knobX: dx, knobY: dy, forward, right };
}

interface PointerTrack {
  kind: 'stick' | 'look' | 'button';
  lastX: number;
  lastY: number;
  startX: number;
  startY: number;
  dragging: boolean;
  button?: TouchButtonSpec;
  el?: HTMLElement;
}

/**
 * Genshin Impact / Wuthering Waves style landscape mobile control panel:
 * floating left analog joystick, right-side multi-touch camera swipe, weapon-adaptive
 * fan action cluster, top-right quick-swap weapon capsule, and portrait-to-landscape prompt.
 */
export class TouchControls {
  readonly root: HTMLDivElement;
  private readonly input: InputManager;
  private readonly host: TouchLayoutHost;
  private readonly stickBase: HTMLDivElement;
  private readonly stickKnob: HTMLDivElement;
  private readonly buttons: Map<TouchButtonId, TouchButtonParts>;
  private readonly pills: Map<number, HTMLDivElement>;
  private readonly qualityBtn: HTMLDivElement;
  private readonly rotateOverlay: HTMLDivElement;
  private readonly tracks = new Map<number, PointerTrack>();
  private readonly heldCodes = new Set<string>();
  private stickPointer: number | null = null;
  private stickCenter = { x: 0, y: 0 };
  private aimToggled = false;
  private currentlyAiming = false;
  private lastSlot = -1;
  private emptyAmmoAlert = false;
  private portrait = false;
  private gameplayActive = true;
  private disposed = false;

  constructor(container: HTMLElement, input: InputManager, host: TouchLayoutHost) {
    this.input = input;
    this.host = host;
    const dom = buildTouchPanelDom({
      stickRingSize: STICK_RING_SIZE,
      onButtonDown: (e, spec, el) => this.onButtonDown(e, spec, el),
      onTapCode: (code) => this.tapCode(code),
      onToggleFullscreen: () => void this.toggleFullscreen(),
    });
    this.root = dom.root;
    this.stickBase = dom.stickBase;
    this.stickKnob = dom.stickKnob;
    this.buttons = dom.buttons;
    this.pills = dom.pills;
    this.qualityBtn = dom.qualityBtn;
    this.rotateOverlay = dom.rotateOverlay;

    this.root.addEventListener('pointerdown', this.onZoneDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.root.addEventListener('contextmenu', this.preventDefault);
    window.addEventListener('resize', this.onResize);
    window.addEventListener('blur', this.releaseAll);
    document.addEventListener('visibilitychange', this.releaseAll);

    container.append(this.root, this.rotateOverlay);
    this.resetStickVisual();
    this.syncVisibility();
  }

  update(player: TouchPlayerState, qualityTier: string, gameplayActive = true): void {
    if (this.disposed) return;
    if (gameplayActive !== this.gameplayActive) {
      this.gameplayActive = gameplayActive;
      if (!gameplayActive) this.releaseAll();
      this.syncVisibility();
    }
    const w = player.weapon;
    this.currentlyAiming = Boolean(w.aiming);

    if (w.slot !== this.lastSlot) {
      this.lastSlot = w.slot;
      if (this.aimToggled) this.setAimToggle(false);
      for (const [slot, pill] of this.pills) {
        pill.className = `${TOUCH_PILL_BASE} ${slot === w.slot ? TOUCH_PILL_ON : TOUCH_PILL_OFF}`;
      }
      const isMagic = Boolean(w.isMagic) || w.slot === 7;
      const atkIcon: TouchIconName = w.isRanged
        ? 'attack-ranged'
        : isMagic
          ? 'attack-magic'
          : 'attack-melee';
      this.setButtonVisual('attack', atkIcon, w.isRanged ? '射击' : isMagic ? '法弹' : '普攻', 27);
      const skillMeta = TOUCH_SKILL_META[w.slot];
      this.buttons.get('skill')!.el.classList.toggle('hidden', !skillMeta);
      if (skillMeta) this.setButtonVisual('skill', skillMeta.icon, skillMeta.label, 21);
    }

    if (player.dead && this.aimToggled) this.setAimToggle(false);
    const reloadEl = this.buttons.get('reload')!.el;
    reloadEl.classList.toggle('hidden', !w.isRanged);
    const emptyAmmo = w.isRanged && typeof w.ammo === 'number' && w.ammo <= 0;
    if (emptyAmmo !== this.emptyAmmoAlert) {
      this.emptyAmmoAlert = emptyAmmo;
      reloadEl.classList.toggle('border-amber-300', emptyAmmo);
      reloadEl.classList.toggle('bg-amber-500/30', emptyAmmo);
    }

    if (this.qualityBtn.dataset.tier !== qualityTier) {
      this.qualityBtn.dataset.tier = qualityTier;
      this.qualityBtn.textContent = `画质·${TOUCH_TIER_SHORT[qualityTier] ?? qualityTier}`;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.releaseAll();
    this.disposed = true;
    this.root.removeEventListener('pointerdown', this.onZoneDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.root.removeEventListener('contextmenu', this.preventDefault);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('blur', this.releaseAll);
    document.removeEventListener('visibilitychange', this.releaseAll);
    this.root.remove();
    this.rotateOverlay.remove();
    this.host.setTouchLayout(false);
  }

  private setButtonVisual(
    id: TouchButtonId,
    icon: TouchIconName,
    label: string,
    sizePx: number,
  ): void {
    const parts = this.buttons.get(id);
    if (!parts) return;
    parts.labelEl.textContent = label;
    if (parts.currentIcon !== icon) {
      parts.currentIcon = icon;
      parts.iconSlot.replaceChildren(createTouchIcon(icon, sizePx));
    }
  }

  private tapCode(code: string): void {
    this.input.pressVirtual(code);
    this.input.releaseVirtual(code);
  }

  private holdCode(code: string): void {
    this.heldCodes.add(code);
    this.input.pressVirtual(code);
  }

  private releaseCode(code: string): void {
    if (this.heldCodes.delete(code)) this.input.releaseVirtual(code);
  }

  private tryCapture(pointerId: number): void {
    try {
      this.root.setPointerCapture(pointerId);
    } catch {
      /* synthetic PointerEvent without active hardware pointer */
    }
  }

  private onButtonDown(e: PointerEvent, spec: TouchButtonSpec, el: HTMLElement): void {
    if (this.portrait || !this.gameplayActive) return;
    e.stopPropagation();
    e.preventDefault();
    this.tryCapture(e.pointerId);
    this.tracks.set(e.pointerId, {
      kind: 'button',
      button: spec,
      el,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      dragging: false,
    });
    el.classList.add(...TOUCH_BTN_ACTIVE);
    if (spec.id === 'dodge' && this.aimToggled) this.setAimToggle(false);
    if (spec.id === 'skill' && TOUCH_SKILL_META[this.lastSlot]?.toggle) {
      this.setAimToggle(!this.aimToggled);
      return;
    }
    this.holdCode(spec.code);
  }

  private setAimToggle(on: boolean): void {
    this.aimToggled = on;
    if (on) this.holdCode('Mouse2');
    else this.releaseCode('Mouse2');
    const skillEl = this.buttons.get('skill')?.el;
    skillEl?.classList.toggle('border-amber-300', on);
    skillEl?.classList.toggle('bg-amber-400/25', on);
    skillEl?.classList.toggle('ring-3', on);
    skillEl?.classList.toggle('ring-amber-300/50', on);
  }

  private readonly onZoneDown = (e: PointerEvent): void => {
    if (this.portrait || !this.gameplayActive) return;
    e.preventDefault();
    const rect = this.root.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    this.tryCapture(e.pointerId);
    const base = { startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY };
    if (x < rect.width * STICK_ZONE && this.stickPointer === null) {
      const margin = STICK_RING_SIZE * 0.5 + 8;
      this.stickPointer = e.pointerId;
      this.stickCenter = {
        x: Math.max(margin, Math.min(Math.max(margin, rect.width * STICK_ZONE), x)),
        y: Math.max(margin, Math.min(Math.max(margin, rect.height - margin), y)),
      };
      this.tracks.set(e.pointerId, { kind: 'stick', dragging: true, ...base });
      this.stickBase.classList.replace('opacity-55', 'opacity-95');
      this.stickBase.classList.add('border-amber-200/55');
      this.layoutStick(0, 0);
      return;
    }
    this.tracks.set(e.pointerId, { kind: 'look', dragging: true, ...base });
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const t = this.tracks.get(e.pointerId);
    if (!t) return;
    const dx = e.clientX - t.lastX;
    const dy = e.clientY - t.lastY;
    t.lastX = e.clientX;
    t.lastY = e.clientY;
    if (t.kind === 'stick') {
      const rect = this.root.getBoundingClientRect();
      const step = computeFloatingStick(
        this.stickCenter.x,
        this.stickCenter.y,
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
      this.stickCenter = { x: step.centerX, y: step.centerY };
      this.input.setVirtualMoveAxes(step.forward, step.right);
      this.layoutStick(step.knobX, step.knobY);
      return;
    }
    if (t.kind === 'button') {
      if (!t.button?.dragLook) return;
      if (!t.dragging) {
        if (Math.hypot(e.clientX - t.startX, e.clientY - t.startY) < DRAG_LOOK_THRESHOLD_PX) return;
        t.dragging = true;
      }
    }
    const scale = LOOK_SCALE * (this.currentlyAiming ? AIM_LOOK_MULT : 1);
    this.input.addLookDelta(dx * scale, dy * scale);
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const t = this.tracks.get(e.pointerId);
    if (!t) return;
    this.tracks.delete(e.pointerId);
    if (t.kind === 'stick') {
      this.stickPointer = null;
      this.input.setVirtualMoveAxes(0, 0);
      this.resetStickVisual();
    } else if (t.kind === 'button' && t.button && t.el) {
      t.el.classList.remove(...TOUCH_BTN_ACTIVE);
      if (!(t.button.id === 'skill' && TOUCH_SKILL_META[this.lastSlot]?.toggle)) {
        this.releaseCode(t.button.code);
      }
    }
  };

  private layoutStick(knobX: number, knobY: number): void {
    this.stickBase.style.left = `${this.stickCenter.x - STICK_RING_SIZE / 2}px`;
    this.stickBase.style.top = `${this.stickCenter.y - STICK_RING_SIZE / 2}px`;
    this.stickKnob.style.transform = `translate(${knobX}px, ${knobY}px)`;
  }

  private resetStickVisual(): void {
    const rect = this.root.getBoundingClientRect();
    const h = rect.height || (typeof window !== 'undefined' ? window.innerHeight : 390);
    this.stickCenter = { x: 118, y: Math.max(154, h - 92) };
    this.stickBase.classList.replace('opacity-95', 'opacity-55');
    this.stickBase.classList.remove('border-amber-200/55');
    this.layoutStick(0, 0);
  }

  private readonly releaseAll = (): void => {
    if (this.disposed) return;
    for (const t of this.tracks.values()) t.el?.classList.remove(...TOUCH_BTN_ACTIVE);
    this.tracks.clear();
    if (this.aimToggled) this.setAimToggle(false);
    for (const code of this.heldCodes) this.input.releaseVirtual(code);
    this.heldCodes.clear();
    this.stickPointer = null;
    this.input.setVirtualMoveAxes(0, 0);
    this.resetStickVisual();
  };

  private readonly onResize = (): void => {
    this.syncVisibility();
    if (this.stickPointer === null) this.resetStickVisual();
  };

  private syncVisibility(): void {
    this.portrait = window.innerHeight > window.innerWidth;
    const showRotate = this.gameplayActive && this.portrait;
    const showPanel = this.gameplayActive && !this.portrait;
    this.root.dataset.layout = !this.gameplayActive
      ? 'paused'
      : this.portrait
        ? 'portrait'
        : 'landscape';
    this.rotateOverlay.classList.toggle('hidden', !showRotate);
    this.rotateOverlay.classList.toggle('flex', showRotate);
    this.root.classList.toggle('invisible', !showPanel);
    this.root.classList.toggle('pointer-events-none', !showPanel);
    if (!showPanel) this.releaseAll();
    this.host.setTouchLayout(showPanel);
  }

  private readonly preventDefault = (e: Event): void => e.preventDefault();

  private async toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      const ori = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      await ori?.lock?.('landscape').catch(() => {});
    } catch {
      /* iOS Safari rejects element fullscreen on iPhone; portrait overlay still guides rotation */
    }
  }
}

export interface TouchControlsHandle {
  update(player: TouchPlayerState, qualityTier: string, gameplayActive: boolean): void;
  dispose(): void;
}

export function mountTouchControls(
  container: HTMLElement,
  input: InputManager,
  host: TouchLayoutHost,
): TouchControlsHandle {
  let instance: TouchControls | null = null;
  const sync = () => {
    const want = shouldEnableTouchControls(window.location.search);
    if (want && !instance) instance = new TouchControls(container, input, host);
    else if (!want && instance) {
      instance.dispose();
      instance = null;
    }
  };
  const mq = window.matchMedia?.('(pointer: coarse)') ?? null;
  mq?.addEventListener?.('change', sync);
  sync();
  return {
    update: (player, tier, active) => instance?.update(player, tier, active),
    dispose: () => {
      mq?.removeEventListener?.('change', sync);
      instance?.dispose();
      instance = null;
    },
  };
}

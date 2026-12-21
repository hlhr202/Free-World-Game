export const RESET_HOLD_THRESHOLD_SECONDS = 0.8;

const WEAPON_SLOT_CODES: Record<string, number> = {
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
  Digit6: 6,
  Digit7: 7,
};

const PREVENT_DEFAULT_CODES = new Set([
  'Space',
  'Backspace',
  'F2',
  'F3',
  'F4',
  'F5',
  'F7',
  'F8',
  'F9',
  'AltLeft',
  'AltRight',
]);

const EDITABLE_ELEMENT_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

export interface KeyboardEventLike {
  readonly code: string;
  preventDefault?: () => void;
}

export interface MouseButtonEventLike {
  readonly button: number;
}

export interface MouseMoveEventLike {
  readonly movementX: number;
  readonly movementY: number;
}

export interface WheelEventLike {
  readonly deltaY: number;
}

export interface ContextMenuEventLike {
  preventDefault(): void;
}

export interface InputWindowLike {
  addEventListener(type: 'keydown' | 'keyup', listener: (event: KeyboardEventLike) => void): void;
  addEventListener(type: 'mousemove', listener: (event: MouseMoveEventLike) => void): void;
  addEventListener(type: 'blur', listener: () => void): void;
  removeEventListener(
    type: 'keydown' | 'keyup',
    listener: (event: KeyboardEventLike) => void,
  ): void;
  removeEventListener(type: 'mousemove', listener: (event: MouseMoveEventLike) => void): void;
  removeEventListener(type: 'blur', listener: () => void): void;
}

export interface InputDocumentLike {
  readonly activeElement: unknown;
  readonly pointerLockElement: unknown;
  exitPointerLock?: () => void;
  addEventListener(type: 'pointerlockchange', listener: () => void): void;
  removeEventListener(type: 'pointerlockchange', listener: () => void): void;
}

export interface InputTargetLike {
  requestPointerLock?: () => unknown;
  addEventListener(
    type: 'mousedown' | 'mouseup',
    listener: (event: MouseButtonEventLike) => void,
  ): void;
  addEventListener(
    type: 'wheel',
    listener: (event: WheelEventLike) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(type: 'contextmenu', listener: (event: ContextMenuEventLike) => void): void;
  removeEventListener(
    type: 'mousedown' | 'mouseup',
    listener: (event: MouseButtonEventLike) => void,
  ): void;
  removeEventListener(
    type: 'wheel',
    listener: (event: WheelEventLike) => void,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener(type: 'contextmenu', listener: (event: ContextMenuEventLike) => void): void;
}

export interface InputEnvironment {
  readonly win?: InputWindowLike | undefined;
  readonly doc?: InputDocumentLike | undefined;
}

function isEditableActiveElement(active: unknown): boolean {
  if (typeof HTMLInputElement !== 'undefined' && active instanceof HTMLInputElement) return true;
  if (typeof HTMLTextAreaElement !== 'undefined' && active instanceof HTMLTextAreaElement) {
    return true;
  }
  if (typeof HTMLSelectElement !== 'undefined' && active instanceof HTMLSelectElement) return true;
  if (active !== null && typeof active === 'object' && 'tagName' in active) {
    const tag = (active as { tagName?: unknown }).tagName;
    return typeof tag === 'string' && EDITABLE_ELEMENT_TAGS.has(tag.toUpperCase());
  }
  return false;
}

export class InputManager {
  private readonly target: InputTargetLike;
  private readonly win: InputWindowLike;
  private readonly doc: InputDocumentLike;
  private readonly downCodes = new Set<string>();
  private readonly pressedCodes = new Set<string>();
  private readonly releasedCodes = new Set<string>();

  private pointerDeltaX = 0;
  private pointerDeltaY = 0;
  private wheelDeltaY = 0;
  private pointerLocked = false;
  private virtualForward = 0;
  private virtualRight = 0;

  private backspaceHoldSeconds = 0;
  private backspaceResetConsumed = false;
  private disposed = false;

  constructor(target: InputTargetLike, environment?: InputEnvironment) {
    this.target = target;
    this.win = environment?.win ?? window;
    this.doc = environment?.doc ?? document;
    this.win.addEventListener('keydown', this.onKeyDown);
    this.win.addEventListener('keyup', this.onKeyUp);
    this.win.addEventListener('blur', this.onBlur);
    this.target.addEventListener('mousedown', this.onMouseDown);
    this.target.addEventListener('mouseup', this.onMouseUp);
    this.win.addEventListener('mousemove', this.onMouseMove);
    this.target.addEventListener('wheel', this.onWheel, { passive: true });
    this.target.addEventListener('contextmenu', this.onContextMenu);
    this.doc.addEventListener('pointerlockchange', this.onPointerLockChange);
  }

  isDown(code: string): boolean {
    return this.downCodes.has(code);
  }

  wasPressed(code: string): boolean {
    return this.pressedCodes.has(code);
  }

  wasReleased(code: string): boolean {
    return this.releasedCodes.has(code);
  }

  isAnyDown(codes: readonly string[]): boolean {
    for (const code of codes) {
      if (this.downCodes.has(code)) return true;
    }
    return false;
  }

  getMoveAxes(): { forward: number; right: number } {
    const forward = (this.isDown('KeyW') ? 1 : 0) - (this.isDown('KeyS') ? 1 : 0);
    const right = (this.isDown('KeyD') ? 1 : 0) - (this.isDown('KeyA') ? 1 : 0);
    if (forward === 0 && right === 0) {
      return { forward: this.virtualForward, right: this.virtualRight };
    }
    return { forward, right };
  }

  setVirtualMoveAxes(forward: number, right: number): void {
    this.virtualForward = Math.max(-1, Math.min(1, forward));
    this.virtualRight = Math.max(-1, Math.min(1, right));
  }

  pressVirtual(code: string): void {
    if (!this.downCodes.has(code)) this.pressedCodes.add(code);
    this.downCodes.add(code);
  }

  releaseVirtual(code: string): void {
    if (this.downCodes.delete(code)) this.releasedCodes.add(code);
  }

  addLookDelta(dx: number, dy: number): void {
    this.pointerDeltaX += dx;
    this.pointerDeltaY += dy;
  }

  consumeWeaponSlot(): number | null {
    for (const [code, slot] of Object.entries(WEAPON_SLOT_CODES)) {
      if (this.pressedCodes.has(code)) return slot;
    }
    return null;
  }

  consumeReloadPressed(): boolean {
    return this.wasPressed('KeyR');
  }

  consumeResetHold(dt: number): boolean {
    if (this.wasPressed('F8')) {
      this.backspaceHoldSeconds = 0;
      this.backspaceResetConsumed = false;
      return true;
    }
    if (this.isDown('Backspace')) {
      this.backspaceHoldSeconds += Math.max(0, dt);
      if (
        !this.backspaceResetConsumed &&
        this.backspaceHoldSeconds >= RESET_HOLD_THRESHOLD_SECONDS
      ) {
        this.backspaceResetConsumed = true;
        return true;
      }
    } else {
      this.backspaceHoldSeconds = 0;
      this.backspaceResetConsumed = false;
    }
    return false;
  }

  getResetHoldProgress(): number {
    if (!this.isDown('Backspace')) return 0;
    return Math.min(1, this.backspaceHoldSeconds / RESET_HOLD_THRESHOLD_SECONDS);
  }

  consumePointerDelta(): { dx: number; dy: number } {
    const dx = this.pointerDeltaX;
    const dy = this.pointerDeltaY;
    this.pointerDeltaX = 0;
    this.pointerDeltaY = 0;
    return { dx, dy };
  }

  consumeWheelDelta(): number {
    const dy = this.wheelDeltaY;
    this.wheelDeltaY = 0;
    return dy;
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  requestPointerLock(): void {
    if (this.doc.pointerLockElement !== this.target && this.target.requestPointerLock) {
      void Promise.resolve(this.target.requestPointerLock()).catch(() => undefined);
    }
  }

  releasePointerLock(): void {
    if (this.doc.pointerLockElement === this.target && this.doc.exitPointerLock) {
      this.doc.exitPointerLock();
    }
  }

  endFrame(): void {
    this.pressedCodes.clear();
    this.releasedCodes.clear();
    this.pointerDeltaX = 0;
    this.pointerDeltaY = 0;
    this.wheelDeltaY = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releasePointerLock();
    this.win.removeEventListener('keydown', this.onKeyDown);
    this.win.removeEventListener('keyup', this.onKeyUp);
    this.win.removeEventListener('blur', this.onBlur);
    this.target.removeEventListener('mousedown', this.onMouseDown);
    this.target.removeEventListener('mouseup', this.onMouseUp);
    this.win.removeEventListener('mousemove', this.onMouseMove);
    this.target.removeEventListener('wheel', this.onWheel);
    this.target.removeEventListener('contextmenu', this.onContextMenu);
    this.doc.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.downCodes.clear();
    this.pressedCodes.clear();
    this.releasedCodes.clear();
    this.virtualForward = 0;
    this.virtualRight = 0;
  }

  private readonly onKeyDown = (e: KeyboardEventLike): void => {
    if (
      isEditableActiveElement(this.doc.activeElement) &&
      e.code !== 'F3' &&
      e.code !== 'F5' &&
      e.code !== 'Escape'
    ) {
      return;
    }

    if (PREVENT_DEFAULT_CODES.has(e.code)) {
      e.preventDefault?.();
    }

    if (e.code === 'AltLeft' || e.code === 'AltRight') {
      this.releasePointerLock();
    }

    if (!this.downCodes.has(e.code)) {
      this.pressedCodes.add(e.code);
    }
    this.downCodes.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEventLike): void => {
    if (this.downCodes.delete(e.code)) {
      this.releasedCodes.add(e.code);
    }
    if (e.code === 'Backspace') {
      this.backspaceHoldSeconds = 0;
      this.backspaceResetConsumed = false;
    }
  };

  private readonly onMouseDown = (e: MouseButtonEventLike): void => {
    const code = `Mouse${e.button}`;
    if (!this.downCodes.has(code)) {
      this.pressedCodes.add(code);
    }
    this.downCodes.add(code);
  };

  private readonly onMouseUp = (e: MouseButtonEventLike): void => {
    const code = `Mouse${e.button}`;
    if (this.downCodes.delete(code)) {
      this.releasedCodes.add(code);
    }
  };

  private readonly onMouseMove = (e: MouseMoveEventLike): void => {
    if (this.pointerLocked || this.isDown('Mouse0') || this.isDown('Mouse2')) {
      this.pointerDeltaX += e.movementX;
      this.pointerDeltaY += e.movementY;
    }
  };

  private readonly onWheel = (e: WheelEventLike): void => {
    this.wheelDeltaY += e.deltaY;
  };

  private readonly onContextMenu = (e: ContextMenuEventLike): void => {
    e.preventDefault();
  };

  private readonly onPointerLockChange = (): void => {
    this.pointerLocked = this.doc.pointerLockElement === this.target;
  };

  private readonly onBlur = (): void => {
    this.downCodes.clear();
    this.pressedCodes.clear();
    this.releasedCodes.clear();
    this.backspaceHoldSeconds = 0;
    this.backspaceResetConsumed = false;
    this.virtualForward = 0;
    this.virtualRight = 0;
  };
}

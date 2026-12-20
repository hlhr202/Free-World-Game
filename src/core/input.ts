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

export class InputManager {
  private readonly target: HTMLElement;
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

  constructor(target: HTMLElement) {
    this.target = target;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.target.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    this.target.addEventListener('wheel', this.onWheel, { passive: true });
    this.target.addEventListener('contextmenu', this.onContextMenu);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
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

  /** Virtual stick axes in [-1, 1] (touch joystick). Keyboard input takes precedence when active. */
  setVirtualMoveAxes(forward: number, right: number): void {
    this.virtualForward = Math.max(-1, Math.min(1, forward));
    this.virtualRight = Math.max(-1, Math.min(1, right));
  }

  /** Presses a key/button code from a virtual control so gameplay sees it exactly like a real key. */
  pressVirtual(code: string): void {
    if (!this.downCodes.has(code)) this.pressedCodes.add(code);
    this.downCodes.add(code);
  }

  releaseVirtual(code: string): void {
    if (this.downCodes.delete(code)) this.releasedCodes.add(code);
  }

  /** Adds a camera look delta in mouse-pixel units (touch drag). */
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
    // KeyR is exclusively ranged reload, never encounter reset.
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
    if (document.pointerLockElement !== this.target && this.target.requestPointerLock) {
      void Promise.resolve(this.target.requestPointerLock()).catch(() => {});
    }
  }

  releasePointerLock(): void {
    if (document.pointerLockElement === this.target && document.exitPointerLock) {
      document.exitPointerLock();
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
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.target.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    this.target.removeEventListener('wheel', this.onWheel);
    this.target.removeEventListener('contextmenu', this.onContextMenu);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.downCodes.clear();
    this.pressedCodes.clear();
    this.releasedCodes.clear();
    this.virtualForward = 0;
    this.virtualRight = 0;
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const active = document.activeElement;
    const isTextInput =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      active instanceof HTMLSelectElement;
    if (isTextInput && e.code !== 'F3' && e.code !== 'F5' && e.code !== 'Escape') {
      return;
    }

    if (PREVENT_DEFAULT_CODES.has(e.code)) {
      e.preventDefault();
    }

    if (e.code === 'AltLeft' || e.code === 'AltRight') {
      this.releasePointerLock();
    }

    if (!this.downCodes.has(e.code)) {
      this.pressedCodes.add(e.code);
    }
    this.downCodes.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (this.downCodes.delete(e.code)) {
      this.releasedCodes.add(e.code);
    }
    if (e.code === 'Backspace') {
      this.backspaceHoldSeconds = 0;
      this.backspaceResetConsumed = false;
    }
  };

  private readonly onMouseDown = (e: MouseEvent): void => {
    const code = `Mouse${e.button}`;
    if (!this.downCodes.has(code)) {
      this.pressedCodes.add(code);
    }
    this.downCodes.add(code);
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    const code = `Mouse${e.button}`;
    if (this.downCodes.delete(code)) {
      this.releasedCodes.add(code);
    }
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (this.pointerLocked || this.isDown('Mouse0') || this.isDown('Mouse2')) {
      this.pointerDeltaX += e.movementX;
      this.pointerDeltaY += e.movementY;
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    this.wheelDeltaY += e.deltaY;
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly onPointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.target;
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

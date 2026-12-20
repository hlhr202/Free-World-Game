const SVG_NS = 'http://www.w3.org/2000/svg';

export type TouchIconName =
  | 'attack-melee'
  | 'attack-ranged'
  | 'attack-magic'
  | 'jump'
  | 'dodge'
  | 'skill-spin'
  | 'skill-dash'
  | 'skill-aim'
  | 'skill-cast'
  | 'reload'
  | 'rotate-phone';

export type TouchButtonId = 'attack' | 'jump' | 'dodge' | 'skill' | 'reload';

export interface TouchButtonSpec {
  id: TouchButtonId;
  label: string;
  icon: TouchIconName;
  code: string;
  size: number;
  iconSize: number;
  right: number;
  bottom: number;
  dragLook: boolean;
}

export interface TouchSkillMeta {
  label: string;
  icon: TouchIconName;
  toggle?: boolean;
}

export const TOUCH_SAFE_L = 'max(12px, env(safe-area-inset-left))';
export const TOUCH_SAFE_R = 'max(12px, env(safe-area-inset-right))';
export const TOUCH_SAFE_B = 'max(12px, env(safe-area-inset-bottom))';

export const TOUCH_WEAPONS: ReadonlyArray<{ slot: number; short: string }> = [
  { slot: 1, short: '剑' },
  { slot: 2, short: '巨' },
  { slot: 3, short: '匕' },
  { slot: 4, short: '拳' },
  { slot: 5, short: '弓' },
  { slot: 6, short: '弩' },
  { slot: 7, short: '杖' },
];

export const TOUCH_SKILL_META: Record<number, TouchSkillMeta> = {
  2: { label: '旋风', icon: 'skill-spin' },
  3: { label: '突进', icon: 'skill-dash' },
  5: { label: '瞄准', icon: 'skill-aim', toggle: true },
  6: { label: '瞄准', icon: 'skill-aim', toggle: true },
  7: { label: '吟唱', icon: 'skill-cast' },
};

export const TOUCH_TIER_SHORT: Record<string, string> = { low: '低', balanced: '中', high: '高' };

// Genshin Impact / Wuthering Waves ergonomic right-thumb fan arc.
export const TOUCH_BUTTONS: readonly TouchButtonSpec[] = [
  {
    id: 'attack',
    label: '普攻',
    icon: 'attack-melee',
    code: 'KeyJ',
    size: 82,
    iconSize: 27,
    right: 26,
    bottom: 20,
    dragLook: true,
  },
  {
    id: 'dodge',
    label: '闪避',
    icon: 'dodge',
    code: 'ShiftLeft',
    size: 54,
    iconSize: 20,
    right: 128,
    bottom: 12,
    dragLook: true,
  },
  {
    id: 'skill',
    label: '技能',
    icon: 'skill-spin',
    code: 'Mouse2',
    size: 58,
    iconSize: 21,
    right: 108,
    bottom: 94,
    dragLook: true,
  },
  {
    id: 'jump',
    label: '跳跃',
    icon: 'jump',
    code: 'Space',
    size: 54,
    iconSize: 20,
    right: 14,
    bottom: 118,
    dragLook: true,
  },
  {
    id: 'reload',
    label: '装填',
    icon: 'reload',
    code: 'KeyR',
    size: 46,
    iconSize: 17,
    right: 194,
    bottom: 18,
    dragLook: false,
  },
];

export const TOUCH_BTN_BASE =
  'absolute flex flex-col items-center justify-center gap-0.5 rounded-full border border-white/35 bg-neutral-950/48 text-white/95 shadow-[0_4px_16px_rgba(0,0,0,0.45)] backdrop-blur-md transition-[transform,background-color,border-color] duration-75 select-none';
export const TOUCH_BTN_ACTIVE = ['scale-90', 'bg-amber-100/28', 'border-amber-200/85'];
export const TOUCH_PILL_BASE =
  'flex h-7 min-w-7 items-center justify-center rounded-full px-2 text-[11px] font-semibold transition-colors select-none';
export const TOUCH_PILL_ON = 'bg-amber-50/95 text-neutral-950 shadow-xs';
export const TOUCH_PILL_OFF = 'text-white/80 hover:bg-white/10';
export const TOUCH_UTIL_PILL =
  'flex h-6 items-center justify-center rounded-full border border-white/20 bg-neutral-950/50 px-2 text-[10.5px] font-medium text-white/85 shadow-sm backdrop-blur-md active:scale-95 select-none';

interface PathCmd {
  d: string;
  fill?: boolean;
  width?: number;
}

const ICON_PATHS: Record<TouchIconName, readonly PathCmd[]> = {
  'attack-melee': [
    { d: 'M18.5 4.5L7 16l-2.5.5.5-2.5L16.5 2.5l2 2z', width: 1.8 },
    { d: 'M5.5 15.5l3 3M4 20l2.5-2.5', width: 1.9 },
    { d: 'M14 4.5c3.2 1.2 5.2 4.2 5.2 7.8', width: 1.5 },
  ],
  'attack-ranged': [
    { d: 'M7 4.5c5.5 2.5 5.5 12.5 0 15', width: 1.8 },
    { d: 'M7 4.5L5.5 12 7 19.5', width: 1.3 },
    { d: 'M4.5 12h15M16 8.5l3.5 3.5-3.5 3.5', width: 1.9 },
  ],
  'attack-magic': [
    { d: 'M12 3.2l2.1 6.7 6.7 2.1-6.7 2.1-2.1 6.7-2.1-6.7-6.7-2.1 6.7-2.1z', width: 1.7 },
    { d: 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5z', fill: true },
  ],
  jump: [
    { d: 'M6.5 13.5L12 8l5.5 5.5', width: 2.1 },
    { d: 'M8 18l4-4 4 4', width: 1.8 },
    { d: 'M12 4.5v2', width: 1.8 },
  ],
  dodge: [
    { d: 'M13.5 6.5L19.5 12l-6 5.5', width: 2.1 },
    { d: 'M4 9.5h8.5M3 14.5h7', width: 1.9 },
    { d: 'M9.5 12h9.5', width: 2.0 },
  ],
  'skill-spin': [
    { d: 'M12 4a8 8 0 0 1 7.5 5.2M19.5 5.5v4h-4', width: 1.9 },
    { d: 'M12 20a8 8 0 0 1-7.5-5.2M4.5 18.5v-4h4', width: 1.9 },
    { d: 'M12 9.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 1 0 0-4.4z', fill: true },
  ],
  'skill-dash': [
    { d: 'M4.5 19.5L19.5 4.5M13 4.5h6.5V11', width: 2.0 },
    { d: 'M4 13.5l6.5-6.5M10.5 19.5l6.5-6.5', width: 1.5 },
  ],
  'skill-aim': [
    { d: 'M12 5a7 7 0 1 0 0 14 7 7 0 1 0 0-14z', width: 1.7 },
    { d: 'M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4', width: 1.8 },
    { d: 'M12 10.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 1 0 0-2.8z', fill: true },
  ],
  'skill-cast': [
    { d: 'M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16z', width: 1.5 },
    { d: 'M12 6.2l4.8 8.4H7.2z', width: 1.6 },
    { d: 'M12 17.8l-4.8-8.4h9.6z', width: 1.3 },
  ],
  reload: [
    { d: 'M18.2 9.5A7 7 0 1 0 19 13.5', width: 2.0 },
    { d: 'M19 5v4.8h-4.8', width: 2.0 },
  ],
  'rotate-phone': [
    {
      d: 'M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 15.5z',
      width: 1.7,
    },
    { d: 'M17.5 12v.01', width: 2.4 },
    { d: 'M9 3.2L11.5 1l2.5 2.2', width: 1.5 },
  ],
};

export function createTouchIcon(name: TouchIconName, sizePx = 22): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(sizePx));
  svg.setAttribute('height', String(sizePx));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('pointer-events-none', 'shrink-0', 'drop-shadow-xs');
  for (const cmd of ICON_PATHS[name]) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', cmd.d);
    if (cmd.fill) {
      p.setAttribute('fill', 'currentColor');
    } else {
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', String(cmd.width ?? 1.8));
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(p);
  }
  return svg;
}

export function createJoystickRingSvg(diameterPx: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('width', String(diameterPx));
  svg.setAttribute('height', String(diameterPx));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('pointer-events-none', 'absolute', 'inset-0', 'text-amber-100/55');
  for (const d of [
    'M46 11 L50 6.5 L54 11',
    'M89 46 L93.5 50 L89 54',
    'M46 89 L50 93.5 L54 89',
    'M11 46 L6.5 50 L11 54',
  ]) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '2');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    svg.append(p);
  }
  return svg;
}

export interface TouchButtonParts {
  el: HTMLDivElement;
  iconSlot: HTMLSpanElement;
  labelEl: HTMLSpanElement;
  currentIcon: TouchIconName;
}

export interface TouchPanelDom {
  root: HTMLDivElement;
  stickBase: HTMLDivElement;
  stickKnob: HTMLDivElement;
  buttons: Map<TouchButtonId, TouchButtonParts>;
  pills: Map<number, HTMLDivElement>;
  qualityBtn: HTMLDivElement;
  rotateOverlay: HTMLDivElement;
}

function div(className: string, text?: string): HTMLDivElement {
  const node = document.createElement('div');
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function bindTap(node: HTMLElement, fn: () => void): void {
  node.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    fn();
  });
}

export function buildTouchPanelDom(opts: {
  stickRingSize: number;
  onButtonDown: (e: PointerEvent, spec: TouchButtonSpec, el: HTMLDivElement) => void;
  onTapCode: (code: string) => void;
  onToggleFullscreen: () => void;
}): TouchPanelDom {
  const root = div(
    'absolute inset-0 z-[15] touch-none overflow-hidden select-none [-webkit-touch-callout:none] [-webkit-user-select:none]',
  );
  root.dataset.testid = 'touch-controls';

  const stickBase = div(
    'pointer-events-none absolute flex items-center justify-center rounded-full border border-white/28 bg-neutral-950/28 opacity-55 shadow-[inset_0_0_18px_rgba(255,248,220,0.08)] backdrop-blur-[2px] transition-opacity duration-150',
  );
  stickBase.dataset.testid = 'touch-joystick';
  Object.assign(stickBase.style, {
    width: `${opts.stickRingSize}px`,
    height: `${opts.stickRingSize}px`,
  });
  stickBase.append(createJoystickRingSvg(opts.stickRingSize));
  const stickKnob = div(
    'size-12 rounded-full border border-amber-100/80 bg-gradient-to-b from-white/55 to-amber-100/25 shadow-md will-change-transform',
  );
  stickBase.append(stickKnob);
  root.append(stickBase);

  const buttons = new Map<TouchButtonId, TouchButtonParts>();
  for (const spec of TOUCH_BUTTONS) {
    const btn = div(TOUCH_BTN_BASE);
    btn.dataset.testid = `touch-btn-${spec.id}`;
    Object.assign(btn.style, {
      width: `${spec.size}px`,
      height: `${spec.size}px`,
      right: `calc(${TOUCH_SAFE_R} + ${spec.right}px)`,
      bottom: `calc(${TOUCH_SAFE_B} + ${spec.bottom}px)`,
    });
    if (spec.id === 'attack') {
      btn.classList.add(
        'border-2',
        'border-amber-100/65',
        'ring-1',
        'ring-white/20',
        'ring-offset-2',
        'ring-offset-transparent',
      );
    }
    const iconSlot = document.createElement('span');
    iconSlot.className = 'pointer-events-none flex items-center justify-center';
    iconSlot.append(createTouchIcon(spec.icon, spec.iconSize));
    const labelEl = document.createElement('span');
    labelEl.className =
      'pointer-events-none text-[10px] leading-none font-semibold tracking-tight text-white/90';
    labelEl.textContent = spec.label;
    btn.append(iconSlot, labelEl);
    btn.addEventListener('pointerdown', (e) => opts.onButtonDown(e, spec, btn));
    buttons.set(spec.id, { el: btn, iconSlot, labelEl, currentIcon: spec.icon });
    root.append(btn);
  }

  const pills = new Map<number, HTMLDivElement>();
  const weaponBar = div(
    'absolute top-2.5 flex items-center gap-0.5 rounded-full border border-white/20 bg-neutral-950/55 p-1 shadow-lg backdrop-blur-md',
  );
  weaponBar.dataset.testid = 'touch-weapon-bar';
  weaponBar.style.right = TOUCH_SAFE_R;
  for (const w of TOUCH_WEAPONS) {
    const pill = div(`${TOUCH_PILL_BASE} ${TOUCH_PILL_OFF}`, w.short);
    pill.dataset.slot = String(w.slot);
    bindTap(pill, () => opts.onTapCode(`Digit${w.slot}`));
    pills.set(w.slot, pill);
    weaponBar.append(pill);
  }
  root.append(weaponBar);

  const utilBar = div('absolute top-24 flex items-center gap-1.5');
  utilBar.dataset.testid = 'touch-utility-bar';
  utilBar.style.left = TOUCH_SAFE_L;
  const qualityBtn = div(TOUCH_UTIL_PILL, '画质·中');
  qualityBtn.dataset.testid = 'touch-util-quality';
  bindTap(qualityBtn, () => opts.onTapCode('F9'));
  utilBar.append(qualityBtn);
  for (const [lbl, code] of [
    ['昼夜', 'KeyN'],
    ['天气', 'KeyM'],
    ['重置', 'F8'],
  ] as const) {
    const b = div(TOUCH_UTIL_PILL, lbl);
    bindTap(b, () => opts.onTapCode(code));
    utilBar.append(b);
  }
  if (document.fullscreenEnabled) {
    const fs = div(TOUCH_UTIL_PILL, '全屏');
    bindTap(fs, opts.onToggleFullscreen);
    utilBar.append(fs);
  }
  root.append(utilBar);

  const rotateOverlay = div(
    'fixed inset-0 z-[65] hidden flex-col items-center justify-center gap-3 bg-neutral-950/94 px-6 text-center text-white backdrop-blur-md',
  );
  rotateOverlay.dataset.testid = 'touch-rotate-overlay';
  const iconWrap = div(
    'flex size-16 items-center justify-center rounded-2xl border border-amber-200/30 bg-amber-100/10 text-amber-200',
  );
  iconWrap.append(createTouchIcon('rotate-phone', 34));
  rotateOverlay.append(
    iconWrap,
    div('text-base font-semibold tracking-wide', '请将手机旋转至横屏'),
    div('text-xs text-white/60', '横屏模式下自动启用虚拟摇杆与战斗技能面板'),
  );
  if (document.fullscreenEnabled) {
    const fsBtn = div(
      'mt-2 rounded-full border border-amber-200/45 bg-amber-100/15 px-4 py-1.5 text-xs font-medium text-amber-100 active:scale-95',
      '全屏并锁定横屏',
    );
    bindTap(fsBtn, opts.onToggleFullscreen);
    rotateOverlay.append(fsBtn);
  }

  return { root, stickBase, stickKnob, buttons, pills, qualityBtn, rotateOverlay };
}

import type { WebGPURenderer } from 'three/webgpu';
import { buttonVariants, shadcnSurface } from '../components/ui/variants';
import {
  diagnoseGpu,
  type GpuAdapterSummary,
  type GpuDiagnosis,
} from '../rendering/gpu-diagnostics';
import type { QualityTier } from '../rendering/quality';

const LOW_FPS_THRESHOLD = 20;
const LOW_FPS_SUSTAIN_S = 6;
const OVERLAY_REFRESH_S = 0.5;
const DISMISS_KEY_PREFIX = 'fwg.gpuAdvisory.dismissed:';

export interface GpuAdvisoryOptions {
  container: HTMLElement;
  renderer: WebGPURenderer;
  adapter: GpuAdapterSummary;
  setOverlayLines: (lines: readonly string[]) => void;
  userAgent?: string;
}

export interface GpuAdvisoryFrame {
  dt: number;
  smoothedFps: number;
  qualityTier: QualityTier;
  bootComplete: boolean;
}

interface PipelineLike {
  readonly renderer: WebGPURenderer;
  readonly capabilityReport: { readonly adapter: GpuAdapterSummary };
}

interface OverlayLike {
  setExtraLines(lines: readonly string[]): void;
}

function readDismissed(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeDismissed(key: string): void {
  try {
    window.localStorage.setItem(key, '1');
  } catch {
    /* storage unavailable (private mode) - session-only dismissal */
  }
}

/**
 * Surfaces the WebGPU adapter in the F4 perf overlay and pops a dismissible advisory when the
 * browser is on an integrated/software adapter or when the frame rate stays low after boot.
 */
export class GpuAdvisory {
  readonly diagnosis: GpuDiagnosis;
  private readonly opts: GpuAdvisoryOptions;
  private panel: HTMLDivElement | null = null;
  private overlayTimer = OVERLAY_REFRESH_S;
  private lowFpsSeconds = 0;
  private lowFpsShown = false;
  private disposed = false;

  constructor(container: HTMLElement, pipeline: PipelineLike, overlay: OverlayLike) {
    const opts: GpuAdvisoryOptions = {
      container,
      renderer: pipeline.renderer,
      adapter: pipeline.capabilityReport.adapter,
      setOverlayLines: (lines) => overlay.setExtraLines(lines),
    };
    this.opts = opts;
    const ua = opts.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
    this.diagnosis = diagnoseGpu(opts.adapter, { userAgent: ua });
    const log = this.diagnosis.severity === 'ok' ? console.info : console.warn;
    log('[GPU]', this.diagnosis.label, `class=${this.diagnosis.gpuClass}`, opts.adapter);

    const dismissKey = DISMISS_KEY_PREFIX + this.diagnosis.label;
    if (this.diagnosis.advice && !readDismissed(dismissKey)) {
      this.showPanel(
        this.diagnosis.severity === 'critical' ? 'WebGPU 渲染警告' : '性能提示',
        this.diagnosis.advice,
        dismissKey,
      );
    }
  }

  update(dt: number, smoothedFps: number, qualityTier: QualityTier, bootComplete: boolean): void {
    const frame: GpuAdvisoryFrame = { dt, smoothedFps, qualityTier, bootComplete };
    if (this.disposed) return;
    this.overlayTimer += frame.dt;
    if (this.overlayTimer >= OVERLAY_REFRESH_S) {
      this.overlayTimer = 0;
      this.opts.setOverlayLines(this.buildOverlayLines());
    }

    const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
    if (this.lowFpsShown || !frame.bootComplete || !visible) {
      this.lowFpsSeconds = 0;
      return;
    }
    this.lowFpsSeconds = frame.smoothedFps < LOW_FPS_THRESHOLD ? this.lowFpsSeconds + frame.dt : 0;
    if (this.lowFpsSeconds >= LOW_FPS_SUSTAIN_S) {
      this.lowFpsShown = true;
      this.showLowFpsPanel(frame);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.panel?.remove();
    this.panel = null;
  }

  private buildOverlayLines(): string[] {
    const r = this.opts.renderer;
    const pr = r.getPixelRatio();
    const w = Math.round(r.domElement.clientWidth * pr);
    const h = Math.round(r.domElement.clientHeight * pr);
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const flag = this.diagnosis.severity === 'ok' ? '' : ` [${this.diagnosis.gpuClass}!]`;
    return [
      `GPU: ${this.diagnosis.label}${flag}`,
      `Render: ${w}x${h} @PR ${pr.toFixed(2)} (DPR ${dpr.toFixed(2)})`,
    ];
  }

  private showLowFpsPanel(frame: GpuAdvisoryFrame): void {
    const parts = [`帧率持续偏低（约 ${Math.max(1, Math.round(frame.smoothedFps))} FPS）。`];
    if (frame.qualityTier !== 'low') {
      parts.push(`可按 F9 切换画质（当前 ${frame.qualityTier}），或在网址后加 ?quality=low 启动。`);
    }
    parts.push(`当前显卡：${this.diagnosis.label}。`);
    if (this.diagnosis.gpuClass !== 'discrete' && this.diagnosis.gpuClass !== 'apple') {
      if (this.diagnosis.advice) parts.push(this.diagnosis.advice);
    }
    this.showPanel('帧率偏低', parts.join(''), null);
  }

  private showPanel(title: string, body: string, dismissKey: string | null): void {
    this.panel?.remove();
    const panel = document.createElement('div');
    panel.dataset.testid = 'gpu-advisory';
    panel.className = `${shadcnSurface.hudPanel} pointer-events-auto absolute bottom-24 left-1/2 z-30 w-[min(560px,calc(100vw-32px))] -translate-x-1/2 px-4 py-3 text-sm`;
    const titleEl = document.createElement('div');
    titleEl.className = 'mb-1 font-semibold text-amber-200';
    titleEl.textContent = title;
    const bodyEl = document.createElement('div');
    bodyEl.className = 'text-xs leading-relaxed text-foreground/90 select-text';
    bodyEl.textContent = body;
    const gpuEl = document.createElement('div');
    gpuEl.className = 'mt-1.5 font-mono text-[11px] text-muted-foreground select-text';
    gpuEl.textContent = `GPU: ${this.diagnosis.label}`;
    const actions = document.createElement('div');
    actions.className = 'mt-2.5 flex justify-end gap-2';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = buttonVariants({ variant: 'secondary', size: 'xs' });
    close.textContent = '知道了';
    close.addEventListener('click', () => this.hidePanel(panel));
    if (dismissKey) {
      const never = document.createElement('button');
      never.type = 'button';
      never.className = buttonVariants({ variant: 'ghost', size: 'xs' });
      never.textContent = '不再提示';
      never.addEventListener('click', () => {
        writeDismissed(dismissKey);
        this.hidePanel(panel);
      });
      actions.append(never);
    }
    actions.append(close);
    panel.append(titleEl, bodyEl, gpuEl, actions);
    this.opts.container.append(panel);
    this.panel = panel;
  }

  private hidePanel(panel: HTMLDivElement): void {
    panel.remove();
    if (this.panel === panel) this.panel = null;
  }
}

/**
 * Pure WebGPU adapter classification used by the F4 perf overlay and the boot-time GPU advisory.
 * Chrome on multi-GPU Windows machines frequently ignores `powerPreference: 'high-performance'`
 * and hands back the integrated GPU, so we surface what we actually got instead of trusting it.
 */

export interface GpuAdapterSummary {
  vendor: string;
  architecture: string;
  description: string;
  device: string;
  isFallbackAdapter: boolean;
}

export type GpuClass = 'discrete' | 'integrated' | 'software' | 'apple' | 'unknown';
export type GpuSeverity = 'ok' | 'warn' | 'critical';

export interface GpuDiagnosis {
  label: string;
  gpuClass: GpuClass;
  severity: GpuSeverity;
  /** User-facing advice (zh-CN), or null when nothing is actionable. */
  advice: string | null;
}

export interface GpuPlatformHints {
  userAgent: string;
}

interface AdapterInfoLike {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly description?: string;
  readonly device?: string;
  readonly isFallbackAdapter?: boolean;
}

export const EMPTY_GPU_SUMMARY: GpuAdapterSummary = {
  vendor: '',
  architecture: '',
  description: '',
  device: '',
  isFallbackAdapter: false,
};

export function summarizeAdapterInfo(
  info: AdapterInfoLike | null | undefined,
  adapterIsFallback = false,
): GpuAdapterSummary {
  return {
    vendor: (info?.vendor ?? '').trim(),
    architecture: (info?.architecture ?? '').trim(),
    description: (info?.description ?? '').trim(),
    device: (info?.device ?? '').trim(),
    isFallbackAdapter: Boolean(info?.isFallbackAdapter) || adapterIsFallback,
  };
}

export function formatGpuLabel(s: GpuAdapterSummary): string {
  const head = [s.vendor, s.architecture].filter(Boolean).join(' ');
  const detail = s.description || s.device;
  if (head && detail) return `${head} (${detail})`;
  return head || detail || 'Unknown WebGPU adapter';
}

const SOFTWARE_RE = /swiftshader|llvmpipe|lavapipe|microsoft basic render|\bwarp\b|software/i;
const INTEL_DISCRETE_RE = /\barc\b|alchemist|battlemage|xe-hpg|xe2-hpg|gen-12hp|dg[12]\b/i;
const AMD_INTEGRATED_RE =
  /radeon\(tm\) graphics|radeon graphics|vega \d+ graphics|\b(780|760|890|880)m\b/i;
const BLINK_OR_GECKO_RE = /(?:Headless)?Chrome\/|Chromium\/|Edg\/|OPR\/|Electron\/|Firefox\//i;

export interface IndirectDrawPolicyInput {
  userAgent?: string;
  search?: string;
}

/**
 * Returns true when running on Apple's WebKit engine (macOS/iOS/iPadOS Safari, WKWebView,
 * and iOS WebKit-backed browsers), where `WebGPU.framework`'s `drawIndexedIndirect` index-clamp
 * slow path can deadlock `AGX` Metal command queues.
 */
export function isSafariWebKit(userAgent: string): boolean {
  if (!userAgent) return false;
  return /AppleWebKit\//i.test(userAgent) && !BLINK_OR_GECKO_RE.test(userAgent);
}

/**
 * Determines whether GPU foliage systems should bypass `drawIndexedIndirect` (`geo.setIndirect`)
 * in favor of direct instanced `drawIndexed`:
 * - `?indirect=0` / `?indirect=false` forces direct instancing (used for E2E parity testing).
 * - `?indirect=1` / `?indirect=true` forces indirect drawing.
 * - Otherwise defaults to `true` on Safari / Apple WebKit and `false` on Dawn / wgpu engines.
 */
export function shouldAvoidIndirectDraws(input?: IndirectDrawPolicyInput): boolean {
  const search =
    input?.search ?? (typeof window !== 'undefined' ? (window.location?.search ?? '') : '');
  if (search) {
    const raw = new URLSearchParams(search).get('indirect');
    if (raw === '0' || raw === 'false') return true;
    if (raw === '1' || raw === 'true') return false;
  }
  const ua =
    input?.userAgent ?? (typeof navigator !== 'undefined' ? (navigator.userAgent ?? '') : '');
  return isSafariWebKit(ua);
}

export function classifyGpu(s: GpuAdapterSummary): GpuClass {
  const vendor = s.vendor.toLowerCase();
  const all = `${s.vendor} ${s.architecture} ${s.description} ${s.device}`;
  if (s.isFallbackAdapter || SOFTWARE_RE.test(all) || vendor === 'google') return 'software';
  if (vendor === 'apple') return 'apple';
  if (vendor === 'nvidia') return 'discrete';
  if (vendor === 'intel') return INTEL_DISCRETE_RE.test(all) ? 'discrete' : 'integrated';
  if (vendor === 'amd' || vendor === 'ati') {
    if (AMD_INTEGRATED_RE.test(all)) return 'integrated';
    return s.description ? 'discrete' : 'unknown';
  }
  if (vendor === 'qualcomm' || vendor === 'arm' || vendor === 'imagination') return 'integrated';
  return 'unknown';
}

export function diagnoseGpu(s: GpuAdapterSummary, hints: GpuPlatformHints): GpuDiagnosis {
  const label = formatGpuLabel(s);
  const gpuClass = classifyGpu(s);
  const ua = hints.userAgent;
  const isWindows = /Windows/i.test(ua);
  const isFirefox = /Firefox\//i.test(ua);

  if (gpuClass === 'software') {
    return {
      label,
      gpuClass,
      severity: 'critical',
      advice:
        '浏览器正在用软件（CPU）模拟 WebGPU，帧率会极低。请在浏览器设置中开启「使用图形加速」，更新显卡驱动后完全重启浏览器，并在 chrome://gpu 确认 WebGPU 为 Hardware accelerated。',
    };
  }
  if (gpuClass === 'integrated' && isWindows) {
    return {
      label,
      gpuClass,
      severity: 'warn',
      advice:
        '浏览器当前使用的是集成显卡。如果电脑有独立显卡（如 NVIDIA RTX），请到「Windows 设置 → 系统 → 屏幕(显示) → 显示卡(图形设置)」把浏览器设为「高性能」，台式机请确认显示器接在独立显卡接口上，然后完全退出并重启浏览器。',
    };
  }
  if (gpuClass === 'integrated') {
    return {
      label,
      gpuClass,
      severity: 'warn',
      advice: '当前为集成显卡，若帧率偏低请按 F9 切换到 low 画质。',
    };
  }
  if (isFirefox) {
    return {
      label,
      gpuClass,
      severity: 'warn',
      advice: 'Firefox 的 WebGPU 实现在本项目上明显慢于 Chromium，建议改用最新版 Chrome 或 Edge。',
    };
  }
  return { label, gpuClass, severity: 'ok', advice: null };
}

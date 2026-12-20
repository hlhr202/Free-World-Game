import { describe, expect, it } from 'vite-plus/test';
import {
  classifyGpu,
  diagnoseGpu,
  formatGpuLabel,
  summarizeAdapterInfo,
  type GpuAdapterSummary,
} from './gpu-diagnostics';

const WIN_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WIN_FIREFOX =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:141.0) Gecko/20100101 Firefox/141.0';

const gpu = (p: Partial<GpuAdapterSummary>): GpuAdapterSummary => summarizeAdapterInfo(p);

describe('gpu diagnostics', () => {
  it('classifies NVIDIA Ampere as a healthy discrete GPU', () => {
    const s = gpu({ vendor: 'nvidia', architecture: 'ampere' });
    expect(classifyGpu(s)).toBe('discrete');
    const d = diagnoseGpu(s, { userAgent: WIN_CHROME });
    expect(d.severity).toBe('ok');
    expect(d.advice).toBeNull();
    expect(d.label).toBe('nvidia ampere');
  });

  it('warns when Chrome on Windows hands back an Intel iGPU', () => {
    const d = diagnoseGpu(gpu({ vendor: 'intel', architecture: 'gen-12lp' }), {
      userAgent: WIN_CHROME,
    });
    expect(d.gpuClass).toBe('integrated');
    expect(d.severity).toBe('warn');
    expect(d.advice).toContain('高性能');
  });

  it('treats Intel Arc as discrete', () => {
    expect(classifyGpu(gpu({ vendor: 'intel', architecture: 'xe-hpg' }))).toBe('discrete');
  });

  it('flags software / fallback adapters as critical', () => {
    const fallback = summarizeAdapterInfo({ vendor: 'google', architecture: 'swiftshader' }, true);
    expect(diagnoseGpu(fallback, { userAgent: WIN_CHROME }).severity).toBe('critical');
    const basic = gpu({ vendor: 'microsoft', description: 'Microsoft Basic Render Driver' });
    expect(classifyGpu(basic)).toBe('software');
  });

  it('does not nag Apple Silicon users', () => {
    const d = diagnoseGpu(gpu({ vendor: 'apple', architecture: 'metal-3' }), {
      userAgent: MAC_CHROME,
    });
    expect(d.gpuClass).toBe('apple');
    expect(d.severity).toBe('ok');
  });

  it('recommends Chromium when running Firefox WebGPU', () => {
    const d = diagnoseGpu(gpu({ vendor: 'nvidia', architecture: 'ampere' }), {
      userAgent: WIN_FIREFOX,
    });
    expect(d.severity).toBe('warn');
    expect(d.advice).toContain('Chrome');
  });

  it('formats labels with description when available', () => {
    expect(
      formatGpuLabel(
        gpu({ vendor: 'nvidia', architecture: 'ampere', description: 'NVIDIA GeForce RTX 3060' }),
      ),
    ).toBe('nvidia ampere (NVIDIA GeForce RTX 3060)');
    expect(formatGpuLabel(gpu({}))).toBe('Unknown WebGPU adapter');
  });
});

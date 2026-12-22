import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Group,
  LineBasicMaterial,
  LineSegments,
  SphereGeometry,
  WireframeGeometry,
} from 'three/webgpu';
import type { QualityTier } from '../rendering/quality';
import { shadcnSurface } from './variants';

export interface DebugSphereGizmo {
  center: readonly [number, number, number];
  radius: number;
  kind: 'hitbox' | 'hurtbox';
}

export interface DebugLineGizmo {
  from: readonly [number, number, number];
  to: readonly [number, number, number];
}

export interface PhysicsDebugWireframeBuffer {
  vertices: Float32Array;
  colors?: Float32Array | undefined;
}

export interface PhysicsDebugWireframeProvider {
  getDebugWireframes(): PhysicsDebugWireframeBuffer | null;
}

export interface PerfDiagnosticsSnapshot {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles?: number | undefined;
  activePatches: number;
  grassCount: number;
  treeCount: number;
  qualityTier: QualityTier;
}

export interface DebugOverlayBaseElement {
  className: string;
  textContent: string | null;
  readonly dataset: Record<string, string | undefined>;
  readonly style: { display: string };
  remove(): void;
}

export interface DebugOverlayElementLike<TSelf = unknown> extends DebugOverlayBaseElement {
  append(...nodes: TSelf[]): void;
}

export interface DebugGizmosOptions<
  TElement extends DebugOverlayElementLike<TElement> = HTMLElement,
> {
  container: TElement;
  physics?: PhysicsDebugWireframeProvider | null | undefined;
  createElement?: ((tag: 'div') => TElement) | undefined;
}

function createDomDivElement<TElement extends DebugOverlayElementLike<TElement>>(
  tag: 'div',
): TElement {
  const domDiv: DebugOverlayBaseElement = document.createElement(tag);
  return domDiv as TElement;
}

const MAX_TRACE_LINES = 256;
const RAPIER_RGBA_STRIDE = 4;

export class DebugGizmos<TElement extends DebugOverlayElementLike<TElement> = HTMLElement> {
  readonly group = new Group();
  readonly perfOverlay: TElement;

  private combatVisible = false;
  private perfVisible = false;
  private physicsVisible = false;

  private physics: PhysicsDebugWireframeProvider | null;

  private readonly combatGroup = new Group();
  private readonly sphereWireGeo: WireframeGeometry;
  private readonly hitboxMat: LineBasicMaterial;
  private readonly hurtboxMat: LineBasicMaterial;
  private readonly hitboxPool: LineSegments[] = [];
  private readonly hurtboxPool: LineSegments[] = [];

  private readonly traceGeo: BufferGeometry;
  private readonly tracePosAttr: BufferAttribute;
  private readonly traceLines: LineSegments;

  private readonly physicsGeo: BufferGeometry;
  private readonly physicsMat: LineBasicMaterial;
  private readonly physicsLines: LineSegments;

  private smoothedFps = 60;
  private smoothedFrameMs = 16.67;
  private extraLines: readonly string[] = [];
  private disposed = false;

  constructor(options: DebugGizmosOptions<TElement>) {
    this.group.name = 'DebugGizmos';
    this.physics = options.physics ?? null;

    this.combatGroup.name = 'CombatDebugGizmos';
    this.combatGroup.visible = false;

    const unitSphere = new SphereGeometry(1, 12, 8);
    this.sphereWireGeo = new WireframeGeometry(unitSphere);
    unitSphere.dispose();

    this.hitboxMat = new LineBasicMaterial({
      color: 0xff4d4d,
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    });
    this.hurtboxMat = new LineBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      transparent: true,
      opacity: 0.85,
    });

    this.traceGeo = new BufferGeometry();
    const traceBuf = new Float32Array(MAX_TRACE_LINES * 2 * 3);
    this.tracePosAttr = new BufferAttribute(traceBuf, 3);
    this.tracePosAttr.setUsage(DynamicDrawUsage);
    this.traceGeo.setAttribute('position', this.tracePosAttr);
    this.traceGeo.setDrawRange(0, 0);
    const traceMat = new LineBasicMaterial({
      color: 0xfacc15,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    this.traceLines = new LineSegments(this.traceGeo, traceMat);
    this.traceLines.frustumCulled = false;
    this.traceLines.visible = false;
    this.combatGroup.add(this.traceLines);

    this.physicsGeo = new BufferGeometry();
    this.physicsMat = new LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
    });
    this.physicsLines = new LineSegments(this.physicsGeo, this.physicsMat);
    this.physicsLines.name = 'PhysicsDebugWireframes';
    this.physicsLines.frustumCulled = false;
    this.physicsLines.visible = false;

    this.group.add(this.combatGroup, this.physicsLines);

    const createDiv = options.createElement ?? createDomDivElement<TElement>;
    this.perfOverlay = createDiv('div');
    this.perfOverlay.dataset['testid'] = 'perf-debug-overlay';
    this.perfOverlay.className = `${shadcnSurface.hudPanel} pointer-events-none absolute top-3 left-3 z-[25] px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre text-foreground select-none`;
    this.perfOverlay.style.display = 'none';
    options.container.append(this.perfOverlay);
  }

  setPhysicsProvider(physics: PhysicsDebugWireframeProvider | null): void {
    this.physics = physics;
  }

  toggleCombatGizmos(): boolean {
    this.setCombatGizmosVisible(!this.combatVisible);
    return this.combatVisible;
  }

  setCombatGizmosVisible(visible: boolean): void {
    this.combatVisible = visible;
    this.combatGroup.visible = visible;
  }

  isCombatGizmosVisible(): boolean {
    return this.combatVisible;
  }

  togglePerfOverlay(): boolean {
    this.setPerfOverlayVisible(!this.perfVisible);
    return this.perfVisible;
  }

  setPerfOverlayVisible(visible: boolean): void {
    this.perfVisible = visible;
    this.perfOverlay.style.display = visible ? 'block' : 'none';
  }

  isPerfOverlayVisible(): boolean {
    return this.perfVisible;
  }

  togglePhysicsGizmos(): boolean {
    this.setPhysicsGizmosVisible(!this.physicsVisible);
    return this.physicsVisible;
  }

  setPhysicsGizmosVisible(visible: boolean): void {
    this.physicsVisible = visible;
    this.physicsLines.visible =
      visible && this.physicsGeo.hasAttribute('position') && this.physicsGeo.drawRange.count >= 2;
  }

  isPhysicsGizmosVisible(): boolean {
    return this.physicsVisible;
  }

  updateCombatGizmos(spheres: readonly DebugSphereGizmo[], lines: readonly DebugLineGizmo[]): void {
    if (this.disposed || !this.combatVisible) return;

    let hitboxIdx = 0;
    let hurtboxIdx = 0;

    for (const s of spheres) {
      const isHit = s.kind === 'hitbox';
      const pool = isHit ? this.hitboxPool : this.hurtboxPool;
      const idx = isHit ? hitboxIdx++ : hurtboxIdx++;

      let seg = pool[idx];
      if (!seg) {
        seg = new LineSegments(this.sphereWireGeo, isHit ? this.hitboxMat : this.hurtboxMat);
        seg.frustumCulled = false;
        pool.push(seg);
        this.combatGroup.add(seg);
      }
      seg.visible = true;
      seg.position.set(s.center[0], s.center[1], s.center[2]);
      seg.scale.setScalar(Math.max(0.05, s.radius));
    }

    for (let i = hitboxIdx; i < this.hitboxPool.length; i++) {
      const seg = this.hitboxPool[i];
      if (seg) seg.visible = false;
    }
    for (let i = hurtboxIdx; i < this.hurtboxPool.length; i++) {
      const seg = this.hurtboxPool[i];
      if (seg) seg.visible = false;
    }

    const lineCount = Math.min(lines.length, MAX_TRACE_LINES);
    if (lineCount === 0) {
      this.traceGeo.setDrawRange(0, 0);
      this.traceLines.visible = false;
      return;
    }
    const arr = this.tracePosAttr.array as Float32Array;
    for (let i = 0; i < lineCount; i++) {
      const line = lines[i];
      if (!line) continue;
      const o = i * 6;
      arr[o] = line.from[0];
      arr[o + 1] = line.from[1];
      arr[o + 2] = line.from[2];
      arr[o + 3] = line.to[0];
      arr[o + 4] = line.to[1];
      arr[o + 5] = line.to[2];
    }
    this.tracePosAttr.clearUpdateRanges();
    this.tracePosAttr.addUpdateRange(0, lineCount * 6);
    this.tracePosAttr.needsUpdate = true;
    this.traceGeo.setDrawRange(0, lineCount * 2);
    this.traceLines.visible = true;
  }

  updatePerfDiagnostics(dt: number, diag: Omit<PerfDiagnosticsSnapshot, 'fps' | 'frameMs'>): void {
    if (this.disposed || !this.perfVisible) return;

    const frameMs = dt > 0 ? dt * 1000 : this.smoothedFrameMs;
    const instantFps = dt > 0 ? 1 / dt : this.smoothedFps;
    this.smoothedFrameMs = this.smoothedFrameMs * 0.9 + frameMs * 0.1;
    this.smoothedFps = this.smoothedFps * 0.9 + instantFps * 0.1;

    const triLine = diag.triangles !== undefined ? `  Tris: ${diag.triangles}` : '';
    this.perfOverlay.textContent = [
      `FPS: ${this.smoothedFps.toFixed(1)} | Frame: ${this.smoothedFrameMs.toFixed(2)} ms | Tier: ${diag.qualityTier}`,
      `Draw Calls: ${diag.drawCalls}${triLine} | CDLOD Patches: ${diag.activePatches}`,
      `Grass: ${diag.grassCount} | Trees: ${diag.treeCount}`,
      ...this.extraLines,
    ].join('\n');
  }

  setExtraLines(lines: readonly string[]): void {
    this.extraLines = lines;
  }

  updatePhysicsWireframes(): void {
    if (this.disposed || !this.physicsVisible || !this.physics) return;
    const raw = this.physics.getDebugWireframes();
    if (!raw || raw.vertices.length < 6) {
      this.physicsGeo.setDrawRange(0, 0);
      this.physicsLines.visible = false;
      return;
    }

    const vertCount = Math.floor(raw.vertices.length / 6) * 2;
    const usedPosFloats = vertCount * 3;
    const existingPos = this.physicsGeo.getAttribute('position') as BufferAttribute | undefined;
    if (!existingPos || existingPos.array.length < usedPosFloats) {
      existingPos?.dispatchEvent({ type: 'dispose' });
      const posAttr = new BufferAttribute(
        new Float32Array(raw.vertices.subarray(0, usedPosFloats)),
        3,
      );
      posAttr.setUsage(DynamicDrawUsage);
      this.physicsGeo.setAttribute('position', posAttr);
    } else {
      (existingPos.array as Float32Array).set(raw.vertices.subarray(0, usedPosFloats), 0);
      existingPos.clearUpdateRanges();
      existingPos.addUpdateRange(0, usedPosFloats);
      existingPos.needsUpdate = true;
    }

    const colorLength = vertCount * 3;
    let colorValues: Float32Array;
    if (raw.colors && raw.colors.length >= colorLength) {
      colorValues = raw.colors.subarray(0, colorLength);
    } else if (raw.colors && raw.colors.length >= vertCount * RAPIER_RGBA_STRIDE) {
      colorValues = new Float32Array(colorLength);
      for (let i = 0; i < vertCount; i++) {
        const rgbaOffset = i * RAPIER_RGBA_STRIDE;
        colorValues[i * 3] = raw.colors[rgbaOffset] ?? 0;
        colorValues[i * 3 + 1] = raw.colors[rgbaOffset + 1] ?? 0;
        colorValues[i * 3 + 2] = raw.colors[rgbaOffset + 2] ?? 0;
      }
    } else {
      colorValues = new Float32Array(colorLength);
      for (let i = 0; i < vertCount; i++) {
        colorValues[i * 3] = 0.2;
        colorValues[i * 3 + 1] = 0.9;
        colorValues[i * 3 + 2] = 0.7;
      }
    }

    const existingCol = this.physicsGeo.getAttribute('color') as BufferAttribute | undefined;
    if (!existingCol || existingCol.array.length < colorLength) {
      existingCol?.dispatchEvent({ type: 'dispose' });
      const colAttr = new BufferAttribute(new Float32Array(colorValues), 3);
      colAttr.setUsage(DynamicDrawUsage);
      this.physicsGeo.setAttribute('color', colAttr);
    } else {
      (existingCol.array as Float32Array).set(colorValues, 0);
      existingCol.clearUpdateRanges();
      existingCol.addUpdateRange(0, colorLength);
      existingCol.needsUpdate = true;
    }

    this.physicsGeo.setDrawRange(0, vertCount);
    this.physicsLines.visible = vertCount >= 2;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sphereWireGeo.dispose();
    this.hitboxMat.dispose();
    this.hurtboxMat.dispose();
    this.traceGeo.dispose();
    (this.traceLines.material as LineBasicMaterial).dispose();
    this.physicsGeo.dispose();
    this.physicsMat.dispose();
    this.perfOverlay.remove();
  }
}

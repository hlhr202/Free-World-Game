import { describe, expect, it } from 'vite-plus/test';
import {
  BASAL_LEAF_START,
  BASAL_TIP_RESPONSE,
  CROWN_SPREAD,
  EMERGING_LEAF_START,
  EMERGING_TIP_RESPONSE,
  FOOTPRINT_RADII_M,
  MAX_CROWN_SHEAR,
  MEADOW_BLADE_COUNT,
  MEADOW_VARIANT_COUNT,
  buildCloseTuftGeometry,
  buildFarTuftGeometry,
  buildGrassTemplateBank,
  buildIntermediateTuftGeometry,
  closeTuft,
  crownShear,
  evaluateFlexLeaf,
  meadowTuft,
  sampleMeadowTuft,
} from './meadow-tuft-geo';
import { selectTreeLodCpu } from './forest-system';
import { buildWildflowerClusterGeometry } from './foliage-direct-instancing';

function applyShear(
  p: readonly [number, number, number],
  shear: readonly [number, number, number],
): [number, number, number] {
  return [p[0] + shear[0] * p[1], p[1] + shear[1] * p[1], p[2] + shear[2] * p[1]];
}

function requireAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Expected element at index ${index}`);
  }
  return item;
}

describe('meadow-tuft-geo', () => {
  it('generates 22 blades across 3 tillers and 675 vertices for close near tufts across all 6 variants', () => {
    const refClose = closeTuft(0);
    expect(refClose.blades.length).toBe(MEADOW_BLADE_COUNT);
    expect(refClose.vertices.length).toBe(675);

    const refGeo = buildCloseTuftGeometry(0);
    expect(refGeo.getAttribute('position').count).toBe(675);
    expect(refGeo.getAttribute('aLeafCollar').itemSize).toBe(4);
    expect(refGeo.getAttribute('aLeafReach').itemSize).toBe(3);
    expect(refGeo.getAttribute('aLeafSurface').itemSize).toBe(4);

    const interGeo = buildIntermediateTuftGeometry(0);
    expect(interGeo.getAttribute('position').count).toBeGreaterThan(200);
    expect(interGeo.getAttribute('position').count).toBeLessThan(675);

    const farTuft = meadowTuft(0, 2);
    expect(farTuft.blades.length).toBe(5);
    const farGeo = buildFarTuftGeometry(0);
    expect(farGeo.getAttribute('position').count).toBe(farTuft.vertices.length);

    for (let v = 0; v < MEADOW_VARIANT_COUNT; v++) {
      const tuft = closeTuft(v);
      expect(tuft.blades.length).toBe(MEADOW_BLADE_COUNT);
      expect(tuft.vertices.length).toBe(675);
      expect(tuft.indices).toEqual(refClose.indices);

      let maxRadius = 0;
      let brightestRoot = 0;
      let brightestTip = 0;
      let bladeIdx = 0;

      for (const vert of tuft.vertices) {
        const [px, py, pz] = vert.position;
        expect(Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)).toBe(true);
        maxRadius = Math.max(maxRadius, Math.hypot(px, pz));
        const nLen = Math.hypot(vert.normal[0], vert.normal[1], vert.normal[2]);
        expect(Math.abs(nLen - 1)).toBeLessThan(1e-4);
        if (vert.v === 1) {
          expect(vert.tipResponse).toBe(0);
          brightestRoot = Math.max(brightestRoot, vert.color[1]);
        }
        if (vert.v === 0) {
          const expectedResp =
            bladeIdx >= EMERGING_LEAF_START
              ? EMERGING_TIP_RESPONSE
              : bladeIdx >= BASAL_LEAF_START
                ? BASAL_TIP_RESPONSE
                : 1.0;
          expect(vert.tipResponse).toBe(expectedResp);
          bladeIdx++;
          brightestTip = Math.max(brightestTip, vert.color[1]);
        }
      }
      const expectedRadiusM = requireAt(FOOTPRINT_RADII_M, v);
      expect(Math.abs(maxRadius - expectedRadiusM)).toBeLessThan(1e-5);
      expect(brightestTip).toBeGreaterThan(brightestRoot * 1.3);
    }
  });

  it('preserves > 96% leaf arc length and collar pinning under combined 0.42 wind + contact load', () => {
    const scale: [number, number, number] = [1.25 * CROWN_SPREAD, 4.0, 1.25 * CROWN_SPREAD];
    const slopeRad = (55 * Math.PI) / 180;
    const up: [number, number, number] = [-Math.sin(slopeRad), Math.cos(slopeRad), 0];
    const shear = crownShear(up, [12.3, -4.7]);
    expect(Math.hypot(shear[0], shear[1], shear[2])).toBeLessThanOrEqual(MAX_CROWN_SHEAR + 1e-6);

    for (let v = 0; v < MEADOW_VARIANT_COUNT; v++) {
      const tuft = closeTuft(v);
      for (let dirIdx = 0; dirIdx < 8; dirIdx++) {
        const ang = (Math.PI * 2 * dirIdx) / 8;
        const force: [number, number] = [Math.cos(ang) * 0.42, Math.sin(ang) * 0.42];

        for (const blade of tuft.blades) {
          const firstPos = requireAt(tuft.vertices, blade.first).position;
          const pRight = requireAt(tuft.vertices, blade.first + blade.columns - 1).position;
          const centerRaw: readonly [number, number, number] =
            blade.columns === 3
              ? requireAt(tuft.vertices, blade.first + 1).position
              : [
                  (firstPos[0] + pRight[0]) * 0.5,
                  (firstPos[1] + pRight[1]) * 0.5,
                  (firstPos[2] + pRight[2]) * 0.5,
                ];
          const center: [number, number, number] = [
            centerRaw[0] * scale[0],
            centerRaw[1] * scale[1],
            centerRaw[2] * scale[2],
          ];
          const tipVertex = requireAt(tuft.vertices, blade.tip);
          const tipRaw = tipVertex.position;
          const tip: [number, number, number] = [
            tipRaw[0] * scale[0],
            tipRaw[1] * scale[1],
            tipRaw[2] * scale[2],
          ];
          const response = tipVertex.tipResponse;

          const restSpine: [number, number, number][] = [];
          const bentSpine: [number, number, number][] = [];

          for (let i = blade.first; i <= blade.tip; i += blade.columns) {
            const idx = i === blade.tip ? blade.tip : i;
            const vert = requireAt(tuft.vertices, idx);
            const scaled: [number, number, number] = [
              vert.position[0] * scale[0],
              vert.position[1] * scale[1],
              vert.position[2] * scale[2],
            ];
            const long = Math.round(Math.min(1, Math.max(0, vert.v)) * 255) / 255;
            const rootScaled: [number, number, number] = [
              firstPos[0] * scale[0],
              firstPos[1] * scale[1],
              firstPos[2] * scale[2],
            ];
            const pivot: [number, number, number] = [
              center[0] + (rootScaled[0] - center[0]) * long,
              center[1] + (rootScaled[1] - center[1]) * long,
              center[2] + (rootScaled[2] - center[2]) * long,
            ];
            const radial = applyShear(
              [scaled[0] - pivot[0], scaled[1] - pivot[1], scaled[2] - pivot[2]],
              shear,
            );
            const reach = applyShear(
              [tip[0] - pivot[0], tip[1] - pivot[1], tip[2] - pivot[2]],
              shear,
            );
            const restPos = applyShear(scaled, shear);
            const flexResult = evaluateFlexLeaf(radial, reach, pivot, force, response, vert.normal);

            const radialDistanceFromPivot = Math.hypot(radial[0], radial[1], radial[2]);
            const rotatedDistanceFromPivot = Math.hypot(
              flexResult.position[0] - pivot[0],
              flexResult.position[1] - pivot[1],
              flexResult.position[2] - pivot[2],
            );
            expect(Math.abs(rotatedDistanceFromPivot - radialDistanceFromPivot)).toBeLessThan(1e-5);

            restSpine.push(restPos);
            bentSpine.push([
              restPos[0] + flexResult.displacement[0],
              restPos[1] + flexResult.displacement[1],
              restPos[2] + flexResult.displacement[2],
            ]);
          }

          const restCollar = requireAt(restSpine, 0);
          const bentCollar = requireAt(bentSpine, 0);
          const pinnedCollarDisplacement = Math.hypot(
            bentCollar[0] - restCollar[0],
            bentCollar[1] - restCollar[1],
            bentCollar[2] - restCollar[2],
          );
          expect(pinnedCollarDisplacement).toBeLessThan(1e-5);

          let restArc = 0;
          let bentArc = 0;
          for (let k = 1; k < restSpine.length; k++) {
            const curRest = requireAt(restSpine, k);
            const prevRest = requireAt(restSpine, k - 1);
            const curBent = requireAt(bentSpine, k);
            const prevBent = requireAt(bentSpine, k - 1);
            const rSeg = Math.hypot(
              curRest[0] - prevRest[0],
              curRest[1] - prevRest[1],
              curRest[2] - prevRest[2],
            );
            const bSeg = Math.hypot(
              curBent[0] - prevBent[0],
              curBent[1] - prevBent[1],
              curBent[2] - prevBent[2],
            );
            restArc += rSeg;
            bentArc += bSeg;
          }
          expect(bentArc / restArc).toBeGreaterThan(0.96);
        }
      }
    }
  });

  it('packs 6-variant template bank for all 3 LODs with matching strides', () => {
    for (const lod of [0, 1, 2]) {
      const bank = buildGrassTemplateBank(lod);
      expect(bank.templateStorage.itemSize).toBe(4);
      expect(bank.templateStorage.count).toBe(MEADOW_VARIANT_COUNT * bank.vertexCount * 5);
      bank.geometry.dispose();
    }
  });

  it('selects LOD 0 for near trees and LOD 3 impostor for far trees with hysteresis', () => {
    const focalPx = 1080 / (2 * Math.tan((55 * Math.PI) / 360));
    expect(selectTreeLodCpu(10, 1.0, focalPx, 3)).toBe(0);
    expect(selectTreeLodCpu(10, 1.0, focalPx, 0)).toBe(0);
    expect(selectTreeLodCpu(120, 1.0, focalPx, 1)).toBe(1);
    expect(selectTreeLodCpu(350, 1.0, focalPx, 2)).toBe(2);
    expect(selectTreeLodCpu(800, 1.0, focalPx, 0)).toBe(3);
    expect(selectTreeLodCpu(800, 1.0, focalPx, 3)).toBe(3);
    const hysteresisMidpointBoundaryDist = (focalPx * 0.22) / 0.475;
    expect(selectTreeLodCpu(hysteresisMidpointBoundaryDist, 1.0, focalPx, 3)).toBe(3);
    expect(selectTreeLodCpu(hysteresisMidpointBoundaryDist, 1.0, focalPx, 2)).toBe(2);
  });

  it('keeps shared runtime grass blades and wildflower stems bit-identical across LOD handoffs', () => {
    for (let v = 0; v < MEADOW_VARIANT_COUNT; v++) {
      const l0 = sampleMeadowTuft(v, 0, 1, undefined, true);
      const l1 = sampleMeadowTuft(v, 1, 1, undefined, true);
      const l2 = sampleMeadowTuft(v, 2, 1, undefined, true);
      for (let b = 0; b < 14; b++) {
        const p0 = requireAt(l0.vertices, requireAt(l0.blades, b).first).position;
        const p1 = requireAt(l1.vertices, requireAt(l1.blades, b).first).position;
        expect(p0[0]).toBeCloseTo(p1[0], 6);
        expect(p0[2]).toBeCloseTo(p1[2], 6);
      }
      for (let b = 0; b < 10; b++) {
        const p1 = requireAt(l1.vertices, requireAt(l1.blades, b).first).position;
        const p2 = requireAt(l2.vertices, requireAt(l2.blades, b).first).position;
        expect(p1[0]).toBeCloseTo(p2[0], 6);
        expect(p1[2]).toBeCloseTo(p2[2], 6);
      }
    }

    const stemA = buildFarTuftGeometry(0);
    const stemB = buildFarTuftGeometry(1);
    const c4 = buildWildflowerClusterGeometry(
      [
        { geo: stemA, slot: 0 },
        { geo: stemB, slot: 2 },
        { geo: stemA, slot: 1 },
        { geo: stemB, slot: 3 },
      ],
      0.115,
    );
    const c2 = buildWildflowerClusterGeometry(
      [
        { geo: stemA, slot: 0 },
        { geo: stemB, slot: 2 },
      ],
      0.115,
    );
    const pos4 = c4.getAttribute('position');
    const pos2 = c2.getAttribute('position');
    for (let i = 0; i < pos2.count; i++) {
      expect(pos4.getX(i)).toBeCloseTo(pos2.getX(i), 6);
      expect(pos4.getY(i)).toBeCloseTo(pos2.getY(i), 6);
      expect(pos4.getZ(i)).toBeCloseTo(pos2.getZ(i), 6);
    }
    stemA.dispose();
    stemB.dispose();
    c4.dispose();
    c2.dispose();
  });
});

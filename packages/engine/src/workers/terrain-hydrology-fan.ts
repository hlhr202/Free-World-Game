import type { BoundingBox2D } from './terrain-hydrology-geometry';
import type { PreparedRiver } from './terrain-hydrology-solvers';
import type { OpenSimplex2, TerrainDomainBounds } from './terrain-noise';

const clamp = (value: number, lo: number, hi: number): number =>
  value < lo ? lo : value > hi ? hi : value;
const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);
const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = edge0 === edge1 ? (value < edge0 ? 0 : 1) : clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
const smootherstep = (edge0: number, edge1: number, value: number): number => {
  const t = edge0 === edge1 ? (value < edge0 ? 0 : 1) : clamp01((value - edge0) / (edge1 - edge0));
  return t * t * t * (t * (t * 6 - 15) + 10);
};

export interface PreparedAlluvialFan {
  riverId: string;
  confluenceKind: 'Ocean' | 'Lake';
  apexX: number;
  apexZ: number;
  dirX: number;
  dirZ: number;
  halfAngleRad: number;
  fanRadiusM: number;
  apexWaterY: number;
  apexHalfWidthM: number;
  apexDepthM: number;
  apexTopY: number;
  targetWaterY: number;
  mouthWidthM: number;
  mouthSpeedMps: number;
  presetIndex: number;
  bounds: BoundingBox2D;
}

export function prepareRiverAlluvialFan(river: PreparedRiver): PreparedAlluvialFan | null {
  const fanScale = river.body.alluvialFanScale;
  if (!river.confluence || fanScale <= 0.01 || river.samples.length < 2) return null;
  const lastSample = river.samples[river.samples.length - 1];
  if (!lastSample) return null;

  const isOcean = river.confluence.kind === 'Ocean';
  const mouthWidthM = Math.max(4.0, lastSample.halfWidthM * 2.0);
  const apexUpstreamM = (isOcean ? 4.4 : 2.4) * mouthWidthM * Math.sqrt(fanScale);
  const fanRadiusM = (isOcean ? 6.0 : 3.4) * mouthWidthM * fanScale;
  const halfAngleRad = (isOcean ? 52.0 : 45.0) * (Math.PI / 180);

  const targetApexArcM = Math.max(0, lastSample.arcM - apexUpstreamM);
  let apexSample = river.samples[0] ?? lastSample;
  for (let i = river.samples.length - 1; i >= 0; i--) {
    const sample = river.samples[i];
    if (sample && sample.arcM <= targetApexArcM) {
      apexSample = sample;
      break;
    }
  }

  const rawDx = lastSample.x - apexSample.x;
  const rawDz = lastSample.z - apexSample.z;
  const rawLen = Math.hypot(rawDx, rawDz);
  const dirX = rawLen > 4.0 ? rawDx / rawLen : lastSample.tx;
  const dirZ = rawLen > 4.0 ? rawDz / rawLen : lastSample.tz;

  const targetWaterY = river.confluence.surfaceElevationM;
  const maxHydraulicRiseM = isOcean ? 1.15 : 0.55;
  const apexWaterY = clamp(
    apexSample.waterY,
    targetWaterY + 0.14,
    targetWaterY + maxHydraulicRiseM,
  );
  const apexTopY = apexWaterY + (isOcean ? 0.24 : 0.16);

  const pad = fanRadiusM * 1.15;
  return {
    riverId: river.body.id,
    confluenceKind: river.confluence.kind,
    apexX: apexSample.x,
    apexZ: apexSample.z,
    dirX,
    dirZ,
    halfAngleRad,
    fanRadiusM,
    apexWaterY,
    apexHalfWidthM: Math.max(2.0, apexSample.halfWidthM),
    apexDepthM: Math.max(0.45, apexSample.depthM),
    apexTopY,
    targetWaterY,
    mouthWidthM,
    mouthSpeedMps: Math.max(0.45, lastSample.centerSpeedMps),
    presetIndex: river.presetIndex,
    bounds: {
      minX: apexSample.x - pad,
      minZ: apexSample.z - pad,
      maxX: apexSample.x + pad,
      maxZ: apexSample.z + pad,
    },
  };
}

export function isPointInsideAlluvialFanFootprint(
  wx: number,
  wz: number,
  fan: PreparedAlluvialFan,
): boolean {
  const dx = wx - fan.apexX;
  const dz = wz - fan.apexZ;
  const r = Math.hypot(dx, dz);
  if (r > fan.fanRadiusM * 1.14) return false;
  if (r <= 2.0) return true;
  const along = dx * fan.dirX + dz * fan.dirZ;
  const perp = -dx * fan.dirZ + dz * fan.dirX;
  return Math.abs(Math.atan2(perp, along)) <= fan.halfAngleRad * 1.08;
}

export function applyAlluvialFanToTerrain(params: {
  fan: PreparedAlluvialFan;
  heights: Float32Array;
  postLakeHeights: Float32Array;
  waterSurfaceY: Float32Array;
  flowVx: Float32Array;
  flowVz: Float32Array;
  presetWeights: Float32Array;
  riverInfluenceMask: Float32Array;
  deltaFanMask: Float32Array;
  deltaFanZone: Float32Array;
  fanNoise: OpenSimplex2;
  domain: TerrainDomainBounds;
}): void {
  const {
    fan,
    heights,
    postLakeHeights,
    waterSurfaceY,
    flowVx,
    flowVz,
    presetWeights,
    riverInfluenceMask,
    deltaFanMask,
    deltaFanZone,
    fanNoise,
    domain,
  } = params;
  const { originX: ox, originZ: oz, extentX: ex, extentZ: ez, samplesX: sx, samplesZ: sz } = domain;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);

  const xMin = Math.max(0, Math.floor((fan.bounds.minX - ox) / dxM));
  const xMax = Math.min(sx - 1, Math.ceil((fan.bounds.maxX - ox) / dxM));
  const zMin = Math.max(0, Math.floor((fan.bounds.minZ - oz) / dzM));
  const zMax = Math.min(sz - 1, Math.ceil((fan.bounds.maxZ - oz) / dzM));
  const isOcean = fan.confluenceKind === 'Ocean';
  const maxTheta = fan.halfAngleRad * 1.04;

  for (let z = zMin; z <= zMax; z++) {
    const wz = oz + dzM * z;
    const zC = z * sx;
    for (let x = xMin; x <= xMax; x++) {
      const wx = ox + dxM * x;
      const dx = wx - fan.apexX;
      const dz = wz - fan.apexZ;
      const r = Math.hypot(dx, dz);
      if (r > fan.fanRadiusM * 1.08) continue;

      const along = dx * fan.dirX + dz * fan.dirZ;
      const perp = -dx * fan.dirZ + dz * fan.dirX;
      if (r >= 1.5 && along <= -fan.apexHalfWidthM * 0.65) continue;
      const theta = r < 1.5 ? 0 : Math.atan2(perp, Math.max(0.5, along));
      if (Math.abs(theta) > maxTheta) continue;

      const rimUndulation =
        fanNoise.noise2D(Math.cos(theta) * 2.2 + 4.7, Math.sin(theta) * 2.2 - 3.1) * 0.045 +
        fanNoise.noise2D(Math.cos(theta) * 5.4 - 1.9, Math.sin(theta) * 5.4 + 6.3) * 0.02;
      const effectiveRFan = fan.fanRadiusM * (0.97 + rimUndulation);
      if (r > effectiveRFan) continue;

      const uRadial = clamp01(r / effectiveRFan);
      const angNorm = Math.abs(theta) / fan.halfAngleRad;
      const angEnvelope = 1.0 - smootherstep(0.52, 1.0, angNorm);
      if (angEnvelope <= 1e-4) continue;

      const idx = zC + x;
      const carvedRiverH = heights[idx] ?? 0;
      const preRiverBaseH = postLakeHeights[idx] ?? carvedRiverH;
      const existingWaterY = waterSurfaceY[idx] ?? -10000;

      const waterSlopeT = clamp01(uRadial / 0.62);
      const computedFanWaterY =
        fan.targetWaterY + (fan.apexWaterY - fan.targetWaterY) * Math.pow(1.0 - waterSlopeT, 1.28);
      const upstreamRiverBlend = 1.0 - smoothstep(0.0, 0.34, uRadial);
      const fanWaterY =
        existingWaterY > fan.targetWaterY - 20.0 && upstreamRiverBlend > 1e-3
          ? Math.max(
              fan.targetWaterY,
              computedFanWaterY * (1.0 - upstreamRiverBlend) +
                Math.min(existingWaterY, fan.apexWaterY + 0.35) * upstreamRiverBlend,
            )
          : computedFanWaterY;

      const flankDropM = (isOcean ? 0.66 : 0.28) * Math.pow(angNorm, 1.45);
      const topsetBreakU = 0.72;
      const uTop = clamp01(uRadial / topsetBreakU);
      const topsetOuterY = fan.targetWaterY - (isOcean ? 0.56 : 0.32);
      const microSheetReliefM =
        fanNoise.noise2D(wx / 24.0 + 11.4, wz / 24.0 - 8.2) *
        0.065 *
        smoothstep(0.12, 0.45, uRadial) *
        (1.0 - smoothstep(0.68, 0.92, uRadial));
      const coneTopsetY =
        fan.apexTopY +
        (topsetOuterY - fan.apexTopY) * Math.pow(uTop, 1.06) -
        flankDropM +
        microSheetReliefM;
      const foresetTargetY = fan.targetWaterY - (isOcean ? 3.9 : 2.1);
      const foresetT = smootherstep(0.7, 0.96, uRadial);
      const fanPlainY = coneTopsetY + (foresetTargetY - coneTopsetY) * foresetT;

      const inCarvedTrunk = preRiverBaseH - carvedRiverH > 0.05;
      const radialDepositOnset = inCarvedTrunk
        ? smoothstep(0.32, 0.56, uRadial)
        : smoothstep(0.06, 0.26, uRadial);
      const fanDepositionWeight =
        angEnvelope * radialDepositOnset * (1.0 - smootherstep(0.78, 1.0, uRadial));
      let targetY =
        fanPlainY > carvedRiverH
          ? carvedRiverH + (fanPlainY - carvedRiverH) * fanDepositionWeight
          : carvedRiverH;

      const meanderA = fanNoise.noise2D(wx / 56.0 + 3.1, wz / 56.0 - 5.7);
      const meanderB = fanNoise.noise2D(wx / 26.0 - 8.4, wz / 26.0 + 4.2);
      const lateralMeanderM = (meanderA * 4.0 + meanderB * 1.2) * smoothstep(0.08, 0.42, uRadial);

      const splitPrimary = smootherstep(0.06, 0.62, uRadial);
      const splitSecondary = smootherstep(0.3, 0.8, uRadial);

      const thetaBranchL = -0.28 * splitPrimary;
      const thetaBranchR = 0.26 * smootherstep(0.09, 0.65, uRadial);
      const thetaOuterL = thetaBranchL - 0.16 * splitSecondary;
      const thetaOuterR = thetaBranchR + 0.15 * smootherstep(0.34, 0.82, uRadial);

      const radialRefM = Math.max(10.0, r);
      const evalChannelAndBank = (
        centerTheta: number,
        bedHalfWidthM: number,
        shoulderWidthM: number,
        activeWeight: number,
      ): { bed: number; shoulder: number } => {
        if (activeWeight <= 1e-4) return { bed: 0, shoulder: 0 };
        const arcOffsetM = Math.abs((theta - centerTheta) * radialRefM + lateralMeanderM);
        const safeBedHalfW = Math.max(8.0, bedHalfWidthM);
        const totalHalfW = safeBedHalfW + Math.max(8.0, shoulderWidthM);
        if (arcOffsetM >= totalHalfW) return { bed: 0, shoulder: 0 };
        const bed =
          arcOffsetM < safeBedHalfW
            ? Math.pow(1.0 - Math.pow(arcOffsetM / safeBedHalfW, 2), 1.2) * activeWeight
            : 0;
        const shoulder =
          (1.0 - smootherstep(safeBedHalfW * 0.6, totalHalfW, arcOffsetM)) * activeWeight;
        return { bed, shoulder };
      };

      const mouthFlare = 1.0 + 0.32 * smoothstep(0.46, 0.78, uRadial);
      const trunkMerge = 1.0 - smoothstep(0.0, 0.28, uRadial);
      const primaryHalfWL = Math.max(
        9.5,
        fan.apexHalfWidthM * (0.95 - 0.28 * splitPrimary) * mouthFlare * (isOcean ? 1.0 : 0.84),
      );
      const primaryHalfWR = Math.max(
        9.5,
        fan.apexHalfWidthM * (0.96 - 0.3 * splitPrimary) * mouthFlare * (isOcean ? 1.0 : 0.84),
      );
      const secondaryHalfW = Math.max(8.5, fan.apexHalfWidthM * 0.52 * mouthFlare);

      const chL = evalChannelAndBank(thetaBranchL, primaryHalfWL, 14.0, 1.0);
      const chR = evalChannelAndBank(thetaBranchR, primaryHalfWR, 14.0, isOcean ? 1.0 : 0.7);
      const dryBeachSuppression = 1.0 - smoothstep(0.18, 0.95, targetY - fanWaterY);
      const chOuterL = isOcean
        ? evalChannelAndBank(
            thetaOuterL,
            secondaryHalfW,
            15.0,
            smoothstep(0.3, 0.5, uRadial) * 0.66 * dryBeachSuppression,
          )
        : { bed: 0, shoulder: 0 };
      const chOuterR = isOcean
        ? evalChannelAndBank(
            thetaOuterR,
            secondaryHalfW,
            15.0,
            smoothstep(0.34, 0.54, uRadial) * 0.62 * dryBeachSuppression,
          )
        : { bed: 0, shoulder: 0 };

      const channelMask = clamp01(Math.max(chL.bed, chR.bed, chOuterL.bed, chOuterR.bed));
      const shoulderMask = clamp01(
        Math.max(chL.shoulder, chR.shoulder, chOuterL.shoulder, chOuterR.shoulder),
      );

      if (shoulderMask > 1e-3 && targetY > fanWaterY + 0.14) {
        const gentleBeachRimY = fanWaterY + 0.14;
        targetY += (gentleBeachRimY - targetY) * shoulderMask * angEnvelope * 0.88;
      }

      const evalSpindleBar = (
        centerU: number,
        halfLenU: number,
        centerTheta: number,
        halfWidthM: number,
      ): number => {
        const du = (uRadial - centerU) / halfLenU;
        if (Math.abs(du) >= 1.0) return 0;
        const skewedDu = du < 0 ? du * 1.08 : du * 0.94;
        if (Math.abs(skewedDu) >= 1.0) return 0;
        const latM = (theta - centerTheta) * radialRefM + lateralMeanderM * 0.2;
        const safeHalfW = Math.max(16.0, halfWidthM);
        const taperHalfW = safeHalfW * Math.sqrt(Math.max(0, 1.0 - skewedDu * skewedDu));
        const dLat = Math.abs(latM) / Math.max(4.5, taperHalfW);
        if (dLat >= 1.0) return 0;
        const distSq = skewedDu * skewedDu + dLat * dLat;
        if (distSq >= 1.0) return 0;
        const cosineDome = 0.5 + 0.5 * Math.cos(Math.PI * Math.sqrt(distSq));
        return cosineDome;
      };

      const centralSpindle = isOcean
        ? evalSpindleBar(0.63, 0.2, 0.0, Math.max(22.0, fan.apexHalfWidthM * 1.18))
        : 0;
      const flankSpindleL = isOcean
        ? evalSpindleBar(0.58, 0.15, -0.35, Math.max(16.0, fan.apexHalfWidthM * 0.85))
        : 0;
      const rawBarMask = Math.max(centralSpindle, flankSpindleL * 0.52);
      const barMask = clamp01(rawBarMask);

      const channelSuppressedByBar = channelMask * (1.0 - smoothstep(0.12, 0.55, centralSpindle));
      const channelFadeOut = 1.0 - smootherstep(0.82, 0.98, uRadial);
      const localDepthScale =
        fan.apexDepthM * (1.0 - 0.56 * smootherstep(0.0, 0.68, uRadial)) * (isOcean ? 1.0 : 0.78);
      const distributaryDepthM =
        Math.max(0.52, localDepthScale) * channelSuppressedByBar * channelFadeOut;
      if (distributaryDepthM > 1e-3) {
        const distributaryBedY = fanWaterY - distributaryDepthM;
        const carveWeight = clamp01(smoothstep(0.02, 0.24, channelSuppressedByBar) * angEnvelope);
        if (distributaryBedY < targetY) {
          targetY += (distributaryBedY - targetY) * carveWeight;
        }
      }

      if (barMask > 0.01) {
        const shoalBaseY = fanWaterY - 0.42;
        const barCrestY = fanWaterY + (centralSpindle >= flankSpindleL * 0.52 ? 0.26 : 0.04);
        const barSurfaceY = shoalBaseY + (barCrestY - shoalBaseY) * barMask;
        const barBlend = clamp01(
          smoothstep(0.01, 0.35, barMask) * angEnvelope * (1.0 - trunkMerge),
        );
        if (barSurfaceY > targetY) {
          targetY += (barSurfaceY - targetY) * barBlend;
        }
      }

      if (trunkMerge > 1e-3 && carvedRiverH < targetY) {
        targetY = carvedRiverH * trunkMerge + targetY * (1.0 - trunkMerge);
      }

      heights[idx] = targetY;

      const sedWeight =
        angEnvelope * smoothstep(0.0, 0.14, uRadial) * (1.0 - smootherstep(0.94, 1.0, uRadial));
      const sedStrength =
        sedWeight * (0.58 + 0.42 * Math.max(channelMask, barMask, foresetT, 1.0 - foresetT));
      if (sedStrength > (deltaFanMask[idx] ?? 0)) {
        deltaFanMask[idx] = sedStrength;
        deltaFanZone[idx] = uRadial;
      }

      if (targetY < fanWaterY - 0.01) {
        const prevW = waterSurfaceY[idx] ?? -10000;
        waterSurfaceY[idx] =
          prevW > fan.targetWaterY - 20.0 && trunkMerge > 1e-3
            ? Math.max(fan.targetWaterY, prevW * trunkMerge + fanWaterY * (1.0 - trunkMerge))
            : Math.max(prevW, fanWaterY);

        const waterDepthM = Math.max(0, (waterSurfaceY[idx] ?? fanWaterY) - targetY);
        const safeR = Math.max(1.0, r);
        const radX = r >= 1.0 ? dx / safeR : fan.dirX;
        const radZ = r >= 1.0 ? dz / safeR : fan.dirZ;
        const deflectSign = theta >= 0 ? 1 : -1;
        const deflectStrength = centralSpindle * 0.42 * (1.0 - channelMask);
        const flowDirX = radX - radZ * deflectSign * deflectStrength;
        const flowDirZ = radZ + radX * deflectSign * deflectStrength;
        const fLen = Math.hypot(flowDirX, flowDirZ) || 1;
        const depthFactor = smoothstep(0.05, 0.48, waterDepthM);
        const channelSpeedBoost = 0.24 + 0.76 * channelMask;
        const radialDecay = 1.0 - smootherstep(0.74, 1.0, uRadial);
        const fanSpeed =
          fan.mouthSpeedMps * 0.86 * depthFactor * channelSpeedBoost * radialDecay * angEnvelope;
        const existingSpeed = Math.hypot(flowVx[idx] ?? 0, flowVz[idx] ?? 0);
        if (fanSpeed > existingSpeed * 0.82) {
          flowVx[idx] = (flowDirX / fLen) * fanSpeed;
          flowVz[idx] = (flowDirZ / fLen) * fanSpeed;
        }
        presetWeights[idx * 4 + fan.presetIndex] =
          (presetWeights[idx * 4 + fan.presetIndex] ?? 0) +
          sedStrength * (1.0 - foresetT) * (isOcean ? 0.55 : 0.9);
        riverInfluenceMask[idx] = Math.max(
          riverInfluenceMask[idx] ?? 0,
          channelMask * radialDecay * angEnvelope,
        );
      }
    }
  }
}

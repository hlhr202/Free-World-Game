import {
  Fn,
  If,
  abs,
  asin,
  atan,
  clamp,
  computeKernel,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  fract,
  fwidth,
  globalId,
  int,
  length,
  max,
  mix,
  pow,
  sin,
  smoothstep,
  storageTexture,
  texture,
  textureStore,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  StorageTexture,
  Vector3,
  Vector4,
  type ComputeNode,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';
import { applySmoothStep, type CelestialLightingState } from './time-of-day';

type NF = Node<'float'>;
type N3 = Node<'vec3'>;

const MILKY_WAY_TEX_WIDTH = 2048;
const MILKY_WAY_TEX_HEIGHT = 1024;
const MILKY_WAY_BAKE_WORKGROUP_XY = 8;

const STAR_TWILIGHT_START_SUN_ELEV_DEG = 1.0;
const STAR_TWILIGHT_FULL_SUN_ELEV_DEG = -8.5;
const GALAXY_TWILIGHT_START_SUN_ELEV_DEG = -1.0;
const GALAXY_TWILIGHT_FULL_SUN_ELEV_DEG = -9.5;
const AIRGLOW_TWILIGHT_START_SUN_ELEV_DEG = 1.0;
const AIRGLOW_TWILIGHT_FULL_SUN_ELEV_DEG = -6.0;

const GALACTIC_CORE_AZIMUTH_RAD = (22.0 * Math.PI) / 180;
const GALACTIC_CORE_ELEVATION_RAD = (34.0 * Math.PI) / 180;
const CELESTIAL_POLE_LATITUDE_RAD = (42.0 * Math.PI) / 180;
const SIDEREAL_CYCLE_RADIANS = Math.PI * 2.0;

const METEOR_CYCLE_SECONDS = 12.0;
const METEOR_ACTIVE_DURATION_SECONDS = 0.85;

const TWO_PI = Math.PI * 2.0;

const BASE_GALACTIC_ROW_X = new Vector3(
  Math.cos(GALACTIC_CORE_ELEVATION_RAD) * Math.sin(GALACTIC_CORE_AZIMUTH_RAD),
  Math.sin(GALACTIC_CORE_ELEVATION_RAD),
  Math.cos(GALACTIC_CORE_ELEVATION_RAD) * Math.cos(GALACTIC_CORE_AZIMUTH_RAD),
).normalize();

const BASE_GALACTIC_ARM_HINT = new Vector3(-0.74, 0.64, -0.18);
const BASE_GALACTIC_ROW_Z = BASE_GALACTIC_ARM_HINT.clone()
  .addScaledVector(BASE_GALACTIC_ROW_X, -BASE_GALACTIC_ARM_HINT.dot(BASE_GALACTIC_ROW_X))
  .normalize();
const BASE_GALACTIC_ROW_Y = new Vector3()
  .crossVectors(BASE_GALACTIC_ROW_Z, BASE_GALACTIC_ROW_X)
  .normalize();

const CELESTIAL_POLE_AXIS = new Vector3(
  0,
  Math.sin(CELESTIAL_POLE_LATITUDE_RAD),
  Math.cos(CELESTIAL_POLE_LATITUDE_RAD),
).normalize();

export interface NightSkyVisibilityState {
  readonly starVisibility: number;
  readonly milkyWayVisibility: number;
  readonly midnightAirglowVisibility: number;
}

export interface GalacticBasisRows {
  readonly rowX: Vector3;
  readonly rowY: Vector3;
  readonly rowZ: Vector3;
}

export function computeNightSkyVisibility(sunElevationDeg: number): NightSkyVisibilityState {
  const starVisibility = applySmoothStep(
    (STAR_TWILIGHT_START_SUN_ELEV_DEG - sunElevationDeg) /
      (STAR_TWILIGHT_START_SUN_ELEV_DEG - STAR_TWILIGHT_FULL_SUN_ELEV_DEG),
  );
  const milkyWayVisibility = applySmoothStep(
    (GALAXY_TWILIGHT_START_SUN_ELEV_DEG - sunElevationDeg) /
      (GALAXY_TWILIGHT_START_SUN_ELEV_DEG - GALAXY_TWILIGHT_FULL_SUN_ELEV_DEG),
  );
  const midnightAirglowVisibility = applySmoothStep(
    (AIRGLOW_TWILIGHT_START_SUN_ELEV_DEG - sunElevationDeg) /
      (AIRGLOW_TWILIGHT_START_SUN_ELEV_DEG - AIRGLOW_TWILIGHT_FULL_SUN_ELEV_DEG),
  );
  return {
    starVisibility,
    milkyWayVisibility,
    midnightAirglowVisibility,
  };
}

export function computeGalacticBasis(
  normalizedTime: number,
  out?: GalacticBasisRows,
): GalacticBasisRows {
  const target: GalacticBasisRows = out ?? {
    rowX: new Vector3(),
    rowY: new Vector3(),
    rowZ: new Vector3(),
  };
  const siderealAngleRad = normalizedTime * SIDEREAL_CYCLE_RADIANS;
  target.rowX
    .copy(BASE_GALACTIC_ROW_X)
    .applyAxisAngle(CELESTIAL_POLE_AXIS, siderealAngleRad)
    .normalize();
  target.rowY
    .copy(BASE_GALACTIC_ROW_Y)
    .applyAxisAngle(CELESTIAL_POLE_AXIS, siderealAngleRad)
    .normalize();
  target.rowZ.crossVectors(target.rowX, target.rowY).normalize();
  return target;
}

const hash31 = Fn(([p]: [N3]): NF => {
  const q = fract(p.mul(vec3(0.1031, 0.103, 0.0973)));
  const r = q.add(dot(q, q.yzx.add(33.33)));
  return fract(r.x.add(r.y).mul(r.z));
});

const hash33 = Fn(([p]: [N3]): N3 => {
  const q = fract(p.mul(vec3(0.1031, 0.103, 0.0973)));
  const r = q.add(dot(q, q.yxz.add(33.33)));
  return fract(vec3(r.x.add(r.y), r.x.add(r.z), r.y.add(r.z)).mul(r.zyx));
});

const valueNoise3D = Fn(([p]: [N3]): NF => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));

  const n000 = hash31(i.add(vec3(0, 0, 0)));
  const n100 = hash31(i.add(vec3(1, 0, 0)));
  const n010 = hash31(i.add(vec3(0, 1, 0)));
  const n110 = hash31(i.add(vec3(1, 1, 0)));
  const n001 = hash31(i.add(vec3(0, 0, 1)));
  const n101 = hash31(i.add(vec3(1, 0, 1)));
  const n011 = hash31(i.add(vec3(0, 1, 1)));
  const n111 = hash31(i.add(vec3(1, 1, 1)));

  const nx00 = mix(n000, n100, u.x);
  const nx10 = mix(n010, n110, u.x);
  const nx01 = mix(n001, n101, u.x);
  const nx11 = mix(n011, n111, u.x);

  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
});

const fbm6 = Fn(([pIn]: [N3]): NF => {
  const p = pIn.toVar();
  const sum = float(0.0).toVar();
  const amp = float(0.5).toVar();
  sum.addAssign(valueNoise3D(p).mul(amp));
  p.assign(p.mul(2.04).add(vec3(17.3, 9.1, 23.7)));
  amp.mulAssign(0.5);
  sum.addAssign(valueNoise3D(p).mul(amp));
  p.assign(p.mul(2.06).add(vec3(7.9, 31.4, 13.2)));
  amp.mulAssign(0.5);
  sum.addAssign(valueNoise3D(p).mul(amp));
  p.assign(p.mul(2.03).add(vec3(29.1, 5.7, 19.6)));
  amp.mulAssign(0.5);
  sum.addAssign(valueNoise3D(p).mul(amp));
  p.assign(p.mul(2.05).add(vec3(11.6, 21.8, 3.9)));
  amp.mulAssign(0.5);
  sum.addAssign(valueNoise3D(p).mul(amp));
  p.assign(p.mul(2.07).add(vec3(3.4, 15.2, 27.9)));
  amp.mulAssign(0.5);
  sum.addAssign(valueNoise3D(p).mul(amp));
  return sum;
});

const ridgedFbm5 = Fn(([pIn]: [N3]): NF => {
  const p = pIn.toVar();
  const sum = float(0.0).toVar();
  const amp = float(0.54).toVar();
  const r0 = float(1.0).sub(abs(valueNoise3D(p).mul(2.0).sub(1.0)));
  sum.addAssign(r0.mul(r0).mul(amp));
  p.assign(p.mul(2.11).add(vec3(13.7, 27.2, 5.4)));
  amp.mulAssign(0.5);
  const r1 = float(1.0).sub(abs(valueNoise3D(p).mul(2.0).sub(1.0)));
  sum.addAssign(r1.mul(r1).mul(amp));
  p.assign(p.mul(2.07).add(vec3(4.3, 19.8, 31.1)));
  amp.mulAssign(0.5);
  const r2 = float(1.0).sub(abs(valueNoise3D(p).mul(2.0).sub(1.0)));
  sum.addAssign(r2.mul(r2).mul(amp));
  p.assign(p.mul(2.09).add(vec3(22.9, 8.5, 14.7)));
  amp.mulAssign(0.5);
  const r3 = float(1.0).sub(abs(valueNoise3D(p).mul(2.0).sub(1.0)));
  sum.addAssign(r3.mul(r3).mul(amp));
  p.assign(p.mul(2.13).add(vec3(9.1, 16.4, 28.6)));
  amp.mulAssign(0.5);
  const r4 = float(1.0).sub(abs(valueNoise3D(p).mul(2.0).sub(1.0)));
  sum.addAssign(r4.mul(r4).mul(amp));
  return sum;
});

const starBlackbodyColor = Fn(([tempSample]: [NF]): N3 => {
  const t = clamp(tempSample, 0.0, 1.0);
  const sapphireGiant = vec3(0.46, 0.8, 1.46);
  const glacialCyanWhite = vec3(0.72, 0.98, 1.36);
  const diamondWhite = vec3(1.0, 1.04, 1.16);
  const paleIceGold = vec3(1.22, 1.04, 0.78);
  const warmChampagne = vec3(1.34, 0.88, 0.58);
  const c01 = mix(sapphireGiant, glacialCyanWhite, smoothstep(0.0, 0.34, t));
  const c02 = mix(c01, diamondWhite, smoothstep(0.34, 0.68, t));
  const c03 = mix(c02, paleIceGold, smoothstep(0.68, 0.88, t));
  return mix(c03, warmChampagne, smoothstep(0.88, 1.0, t));
});

const evaluateMicroStarPowder = Fn(([gDir, gridScale, densityThreshold]: [N3, NF, NF]): N3 => {
  const scaled = gDir.mul(gridScale);
  const cell = floor(scaled);
  const local = fract(scaled);
  const rnd = hash33(cell);
  const center = rnd.mul(0.52).add(0.24);
  const dist = length(local.sub(center));
  const radius = float(0.038).add(rnd.y.mul(0.042));
  const spot = smoothstep(radius, float(0.0), dist);
  const present = smoothstep(densityThreshold, float(1.0), rnd.x);
  const mag = pow(present, float(2.1)).mul(spot.mul(spot));
  return starBlackbodyColor(fract(rnd.z.mul(7.13))).mul(mag);
});

const evaluateLiveStarLayer = Fn(
  ([
    gDir,
    gridScale,
    densityThreshold,
    pixelAngularWidth,
    elapsedSec,
    twinkleStrength,
    crossSparkleStrength,
    horizonReddening,
  ]: [N3, NF, NF, NF, NF, NF, NF, NF]): N3 => {
    const scaled = gDir.mul(gridScale);
    const cell = floor(scaled);
    const local = fract(scaled);
    const rndA = hash33(cell);
    const rndB = hash33(cell.add(vec3(19.7, 43.1, 71.3)));

    const starCenter = rndA.mul(0.46).add(0.27);
    const starWorldDir = cell.add(starCenter).normalize();
    const tangentDelta = gDir.sub(starWorldDir.mul(dot(gDir, starWorldDir)));
    const angularDist = length(tangentDelta);
    const distCell = length(local.sub(starCenter));

    const presence = smoothstep(densityThreshold, float(1.0), rndA.x);
    const magnitude = pow(presence, float(2.25));

    const cellWindow = smoothstep(0.3, 0.14, distCell);
    const coreAngle = pixelAngularWidth.mul(float(0.19).add(magnitude.mul(0.14)));
    const normalizedDist = angularDist.div(max(coreAngle, 0.00011));
    const core = exp(normalizedDist.mul(normalizedDist).mul(-2.85));
    const softHalo = exp(normalizedDist.mul(-1.15)).mul(0.1).mul(magnitude);

    const refUp = vec3(0.0, 1.0, 0.0);
    const tangentU = cross(starWorldDir, refUp);
    const tangentULen = length(tangentU);
    const fallbackU = cross(starWorldDir, vec3(1.0, 0.0, 0.0));
    const rawU = mix(fallbackU, tangentU, smoothstep(0.02, 0.12, tangentULen)).normalize();
    const rawV = cross(starWorldDir, rawU).normalize();
    const basisU = rawU.mul(0.966).add(rawV.mul(0.259));
    const basisV = rawV.mul(0.966).sub(rawU.mul(0.259));
    const uCoord = abs(dot(tangentDelta, basisU));
    const vCoord = abs(dot(tangentDelta, basisV));
    const spikeWidth = coreAngle.mul(0.11);
    const spikeLen = coreAngle.mul(7.0);
    const spikeH = exp(vCoord.div(max(spikeWidth, 0.00006)).negate()).mul(
      exp(uCoord.div(max(spikeLen, 0.0005)).negate()),
    );
    const spikeV = exp(uCoord.div(max(spikeWidth, 0.00006)).negate()).mul(
      exp(vCoord.div(max(spikeLen, 0.0005)).negate()),
    );
    const crossSparkle = spikeH
      .add(spikeV)
      .mul(0.24)
      .mul(smoothstep(0.84, 0.98, magnitude))
      .mul(crossSparkleStrength);

    const freqA = float(0.62).add(rndB.x.mul(0.9));
    const freqB = float(1.05).add(rndB.y.mul(1.1));
    const phaseA = rndB.z.mul(TWO_PI);
    const phaseB = rndA.y.mul(TWO_PI);
    const rawWave = sin(elapsedSec.mul(freqA).add(phaseA))
      .mul(0.6)
      .add(sin(elapsedSec.mul(freqB).add(phaseB)).mul(0.4));
    const wave01 = clamp(rawWave.mul(0.5).add(0.5), 0.0, 1.0);
    const brightFlash = pow(wave01, float(2.7));
    const dimFloor = float(0.12).add(wave01.mul(0.22));
    const starTwinkleSelect = smoothstep(
      float(0.28),
      float(0.68),
      fract(rndB.x.mul(7.31).add(rndB.y.mul(13.17))),
    );
    const perStarFactor = float(0.16).add(starTwinkleSelect.mul(0.84));
    const scintAmp = clamp(
      twinkleStrength.mul(perStarFactor).mul(float(0.88).add(horizonReddening.mul(0.18))),
      0.0,
      1.0,
    );
    const twinkle = mix(float(1.0), dimFloor.add(brightFlash.mul(2.85)), scintAmp);
    const pulsedCrossSparkle = crossSparkle.mul(
      mix(float(1.0), float(0.28).add(brightFlash.mul(1.9)), starTwinkleSelect),
    );

    const baseColor = starBlackbodyColor(rndA.z);
    const horizonTinted = mix(
      baseColor,
      baseColor.mul(vec3(1.08, 0.92, 0.78)),
      horizonReddening.mul(0.32),
    );

    const coreColor = mix(horizonTinted, vec3(1.0, 1.02, 1.08), float(0.55));
    const totalRgb = coreColor
      .mul(core)
      .add(horizonTinted.mul(softHalo.add(pulsedCrossSparkle)))
      .mul(cellWindow)
      .mul(magnitude)
      .mul(twinkle);
    return totalRgb;
  },
);

const evaluateShootingStar = Fn(([viewDirWorld, elapsedSec]: [N3, NF]): N3 => {
  const cycleIndex = floor(elapsedSec.div(METEOR_CYCLE_SECONDS));
  const cycleTime = fract(elapsedSec.div(METEOR_CYCLE_SECONDS)).mul(METEOR_CYCLE_SECONDS);
  const seed = hash33(
    vec3(cycleIndex, cycleIndex.mul(1.37).add(7.1), cycleIndex.mul(0.73).add(3.9)),
  );
  const launchDelay = float(1.5).add(seed.x.mul(METEOR_CYCLE_SECONDS - 3.0));
  const localT = cycleTime.sub(launchDelay).div(METEOR_ACTIVE_DURATION_SECONDS);
  const activeMask = smoothstep(0.0, 0.1, localT).mul(smoothstep(1.0, 0.64, localT));

  const startAzim = seed.y.mul(TWO_PI);
  const startElev = float(0.42).add(seed.z.mul(0.5));
  const startDir = vec3(
    cos(startElev).mul(sin(startAzim)),
    sin(startElev),
    cos(startElev).mul(cos(startAzim)),
  );
  const seed2 = hash33(vec3(cycleIndex.add(11.3), seed.x.mul(13.7), seed.y.mul(9.2)));
  const tangentRaw = vec3(
    seed2.x.sub(0.5).mul(2.0),
    float(-0.46).sub(seed2.y.mul(0.44)),
    seed2.z.sub(0.5).mul(2.0),
  );
  const tangentOrtho = tangentRaw.sub(startDir.mul(dot(tangentRaw, startDir)));
  const tangentDir = tangentOrtho.div(max(length(tangentOrtho), 0.001));

  const travelRad = float(0.32).add(seed2.z.mul(0.2));
  const headDist = clamp(localT, 0.0, 1.0).mul(travelRad);
  const tailLen = float(0.11).mul(smoothstep(0.0, 0.28, localT));
  const tailDist = max(headDist.sub(tailLen), float(0.0));

  const headDir = startDir.add(tangentDir.mul(headDist)).normalize();
  const tailDir = startDir.add(tangentDir.mul(tailDist)).normalize();
  const segVec = headDir.sub(tailDir);
  const segLenSq = max(dot(segVec, segVec), 1e-6);
  const projT = clamp(dot(viewDirWorld.sub(tailDir), segVec).div(segLenSq), 0.0, 1.0);
  const closest = tailDir.add(segVec.mul(projT));
  const perpDist = length(viewDirWorld.sub(closest));

  const coreWidth = mix(float(0.00042), float(0.00145), projT);
  const coreBeam = exp(perpDist.div(coreWidth).negate().mul(2.8));
  const headGlow = exp(length(viewDirWorld.sub(headDir)).div(0.0036).negate().mul(2.5)).mul(1.45);
  const tailProfile = pow(projT, float(2.1));
  const meteorColor = mix(
    vec3(0.42, 0.84, 1.38),
    vec3(1.05, 0.98, 1.25),
    smoothstep(0.45, 0.98, projT),
  );

  return meteorColor
    .mul(coreBeam.mul(tailProfile).add(headGlow))
    .mul(activeMask)
    .mul(smoothstep(0.06, 0.22, viewDirWorld.y))
    .mul(1.85);
});

export interface MilkyWayComputeRendererLike {
  compute?: WebGPURenderer['compute'] | undefined;
}

export class MilkyWaySkySystem {
  readonly galacticTexture: StorageTexture;
  readonly bakeComputeNode: ComputeNode;

  private readonly uGalacticRowX = uniform(BASE_GALACTIC_ROW_X.clone());
  private readonly uGalacticRowY = uniform(BASE_GALACTIC_ROW_Y.clone());
  private readonly uGalacticRowZ = uniform(BASE_GALACTIC_ROW_Z.clone());
  private readonly uNightSkyParams = uniform(new Vector4(0.0, 0.0, 0.0, 0.0));
  private readonly uNightSkyMoonParams = uniform(new Vector4(0.0, 0.0, 0.0, 0.0));
  private readonly basisScratch: GalacticBasisRows = {
    rowX: new Vector3(),
    rowY: new Vector3(),
    rowZ: new Vector3(),
  };

  private baked = false;
  private disposed = false;

  constructor() {
    this.galacticTexture = new StorageTexture(MILKY_WAY_TEX_WIDTH, MILKY_WAY_TEX_HEIGHT);
    this.galacticTexture.name = 'MilkyWayGalacticHDR';
    this.galacticTexture.type = HalfFloatType;
    this.galacticTexture.format = RGBAFormat;
    this.galacticTexture.colorSpace = NoColorSpace;
    this.galacticTexture.minFilter = LinearFilter;
    this.galacticTexture.magFilter = LinearFilter;
    this.galacticTexture.wrapS = RepeatWrapping;
    this.galacticTexture.wrapT = ClampToEdgeWrapping;
    this.galacticTexture.generateMipmaps = false;

    const bakeKernel = Fn(() => {
      const gx = int(globalId.x);
      const gy = int(globalId.y);
      If(gx.lessThan(int(MILKY_WAY_TEX_WIDTH)).and(gy.lessThan(int(MILKY_WAY_TEX_HEIGHT))), () => {
        const uv = vec2(float(gx).add(0.5), float(gy).add(0.5)).div(
          vec2(float(MILKY_WAY_TEX_WIDTH), float(MILKY_WAY_TEX_HEIGHT)),
        );
        const lon = uv.x.sub(0.5).mul(TWO_PI);
        const lat = uv.y.sub(0.5).mul(Math.PI);
        const cosLat = cos(lat);
        const gDir = vec3(cosLat.mul(cos(lon)), sin(lat), cosLat.mul(sin(lon)));

        const streamCoord = vec3(gDir.x, gDir.y.mul(2.35), gDir.z);
        const warpX = fbm6(streamCoord.mul(2.6).add(vec3(3.1, 1.7, 8.4))).sub(0.5);
        const warpY = fbm6(streamCoord.mul(2.9).add(vec3(14.2, 6.9, 2.5))).sub(0.5);
        const warpZ = fbm6(streamCoord.mul(2.7).add(vec3(5.8, 19.3, 11.1))).sub(0.5);
        const warpedStream = streamCoord.add(vec3(warpX, warpY, warpZ).mul(0.32));

        const latWarped = gDir.y.add(warpY.mul(0.062)).add(sin(lon.mul(2.0).add(0.65)).mul(0.018));
        const absLat = abs(latWarped);

        const outerVeil = exp(absLat.mul(absLat).div(0.032).negate());
        const mainRibbon = exp(absLat.mul(absLat).div(0.0085).negate());
        const innerSpine = exp(absLat.mul(absLat).div(0.0026).negate());

        const coreAlignment = clamp(dot(gDir, vec3(1.0, 0.0, 0.0)), -1.0, 1.0);
        const coreLonAngle = abs(lon);
        const bulgeEnvelope = exp(
          coreLonAngle.mul(coreLonAngle).div(0.32).add(absLat.mul(absLat).div(0.011)).negate(),
        );
        const innerCoreHeart = exp(
          coreLonAngle.mul(coreLonAngle).div(0.085).add(absLat.mul(absLat).div(0.0038)).negate(),
        );
        const cygnusJewel = exp(
          abs(lon.sub(0.88))
            .mul(abs(lon.sub(0.88)))
            .div(0.16)
            .add(absLat.mul(absLat).div(0.0055))
            .negate(),
        );
        const perseusJewel = exp(
          abs(lon.add(0.95))
            .mul(abs(lon.add(0.95)))
            .div(0.22)
            .add(absLat.mul(absLat).div(0.0068))
            .negate(),
        );
        const antiCenterFade = mix(float(0.45), float(1.0), smoothstep(-0.9, 0.35, coreAlignment));

        const silkMacro = fbm6(warpedStream.mul(3.8).add(vec3(2.4, 7.1, 4.9)));
        const silkRibbons = ridgedFbm5(warpedStream.mul(7.6).add(vec3(11.3, 3.2, 16.5)));
        const crispFiligree = fbm6(warpedStream.mul(16.0).add(vec3(6.7, 15.2, 2.8)));
        const clusterCells = fbm6(warpedStream.mul(10.5).add(vec3(19.4, 8.2, 14.1)));

        const gossamerMist = pow(
          clamp(silkMacro.mul(0.62).add(silkRibbons.mul(0.38)).sub(0.3), 0.0, 1.0),
          float(1.9),
        );
        const clusterKnots = pow(
          clamp(
            clusterCells.mul(0.58).add(crispFiligree.mul(0.32)).add(silkMacro.mul(0.2)).sub(0.42),
            0.0,
            1.0,
          ),
          float(2.3),
        );

        const dustWarp = vec3(
          fbm6(streamCoord.mul(5.2).add(vec3(21.4, 3.7, 9.8))).sub(0.5),
          fbm6(streamCoord.mul(5.8).add(vec3(8.2, 17.5, 25.1))).sub(0.5),
          fbm6(streamCoord.mul(5.0).add(vec3(13.9, 29.4, 4.3))).sub(0.5),
        );
        const dustDir = streamCoord.add(dustWarp.mul(0.24));
        const riftPrimary = ridgedFbm5(dustDir.mul(6.5).add(vec3(4.1, 12.6, 8.9)));
        const riftFilaments = ridgedFbm5(dustDir.mul(15.5).add(vec3(18.7, 6.2, 22.4)));
        const riftLatCenter = latWarped.sub(warpX.mul(0.032)).sub(sin(lon.mul(3.0)).mul(0.01));
        const riftCoreEnv = exp(riftLatCenter.mul(riftLatCenter).div(0.0028).negate());

        const riftDensity = smoothstep(
          0.48,
          0.88,
          riftPrimary.mul(0.58).add(riftFilaments.mul(0.42)),
        ).mul(riftCoreEnv);

        const dustOpticalDepth = riftDensity.mul(1.1);
        const dustRgbTransmittance = vec3(
          exp(dustOpticalDepth.mul(-1.15)),
          exp(dustOpticalDepth.mul(-1.0)),
          exp(dustOpticalDepth.mul(-0.85)),
        );
        const dustScalarTransmittance = clamp(exp(dustOpticalDepth.mul(-0.85)), 0.38, 1.0);

        const royalCobaltVeil = vec3(0.04, 0.13, 0.82);
        const azureMist = vec3(0.08, 0.44, 1.54);
        const electricCyan = vec3(0.15, 1.06, 2.28);
        const glacialIceCore = vec3(1.16, 1.62, 2.46);
        const amethystViolet = vec3(0.56, 0.28, 1.62);
        const orchidNebula = vec3(1.42, 0.36, 1.08);
        const champagneHeart = vec3(1.48, 1.12, 0.84);

        const orchidPocketMask = smoothstep(
          0.56,
          0.84,
          fbm6(warpedStream.mul(9.2).add(vec3(27.4, 6.8, 15.2))),
        )
          .mul(mainRibbon)
          .mul(float(0.35).add(clusterKnots.mul(1.2)));
        const aquaPocketMask = smoothstep(
          0.54,
          0.82,
          fbm6(warpedStream.mul(10.6).add(vec3(8.5, 24.1, 11.7))),
        )
          .mul(mainRibbon)
          .mul(float(0.4).add(clusterKnots.mul(1.15)));

        const armTint = mix(azureMist, amethystViolet, smoothstep(0.42, 0.8, silkMacro));
        const bandRadiance = royalCobaltVeil
          .mul(outerVeil)
          .mul(float(0.05).add(gossamerMist.mul(0.18)))
          .add(armTint.mul(mainRibbon).mul(gossamerMist).mul(0.3).mul(antiCenterFade))
          .add(electricCyan.mul(mainRibbon).mul(clusterKnots).mul(1.38).mul(antiCenterFade))
          .add(
            mix(glacialIceCore, champagneHeart, bulgeEnvelope.mul(0.36))
              .mul(innerSpine)
              .mul(clusterKnots)
              .mul(float(1.1).add(bulgeEnvelope.mul(0.95)))
              .mul(antiCenterFade),
          )
          .add(
            mix(electricCyan, champagneHeart, 0.28)
              .mul(bulgeEnvelope)
              .mul(float(0.12).add(clusterKnots.mul(1.35)))
              .mul(0.6),
          )
          .add(
            mix(glacialIceCore, champagneHeart, 0.32)
              .mul(innerCoreHeart)
              .mul(float(0.14).add(clusterKnots.mul(1.6)))
              .mul(0.72),
          )
          .add(
            mix(electricCyan, glacialIceCore, 0.45)
              .mul(cygnusJewel)
              .mul(float(0.16).add(clusterKnots.mul(1.5)))
              .mul(0.82),
          )
          .add(
            mix(amethystViolet, electricCyan, 0.55)
              .mul(perseusJewel)
              .mul(float(0.15).add(clusterKnots.mul(1.35)))
              .mul(0.72),
          )
          .add(orchidNebula.mul(orchidPocketMask).mul(0.34))
          .add(vec3(0.12, 1.18, 1.92).mul(aquaPocketMask).mul(0.32));

        const starPowderA = evaluateMicroStarPowder(gDir, float(220.0), float(0.36));
        const starPowderB = evaluateMicroStarPowder(
          gDir.add(vec3(0.17, 0.29, 0.11)),
          float(350.0),
          float(0.4),
        );
        const starPowderC = evaluateMicroStarPowder(
          gDir.add(vec3(0.41, 0.13, 0.57)),
          float(520.0),
          float(0.44),
        );
        const starPowderD = evaluateMicroStarPowder(
          gDir.add(vec3(0.63, 0.37, 0.23)),
          float(720.0),
          float(0.48),
        );
        const galacticPowderWeight = outerVeil
          .mul(0.32)
          .add(mainRibbon.mul(float(1.85).add(gossamerMist.mul(3.2)).add(clusterKnots.mul(6.5))))
          .add(innerSpine.mul(3.2))
          .add(bulgeEnvelope.mul(2.4))
          .add(cygnusJewel.mul(2.2))
          .add(perseusJewel.mul(1.8));
        const powderRadiance = starPowderA
          .mul(1.65)
          .add(starPowderB.mul(1.35))
          .add(starPowderC.mul(1.1))
          .add(starPowderD.mul(0.88))
          .mul(galacticPowderWeight);

        const attenuatedGalaxy = bandRadiance.add(powderRadiance).mul(dustRgbTransmittance);

        textureStore(
          storageTexture(this.galacticTexture),
          globalId.xy,
          vec4(attenuatedGalaxy, dustScalarTransmittance),
        ).toWriteOnly();
      });
    });

    this.bakeComputeNode = computeKernel(bakeKernel(), [
      MILKY_WAY_BAKE_WORKGROUP_XY,
      MILKY_WAY_BAKE_WORKGROUP_XY,
      1,
    ]);
    tagRenderStageResource(this.bakeComputeNode, RENDER_STAGES.nightSkyBake);
  }

  createRadianceNode(viewDirWorldNode: N3, moonDirWorldNode: N3): N3 {
    const galacticTex = this.galacticTexture;
    const uRowX = this.uGalacticRowX;
    const uRowY = this.uGalacticRowY;
    const uRowZ = this.uGalacticRowZ;
    const uParams = this.uNightSkyParams;
    const uMoonParams = this.uNightSkyMoonParams;

    return Fn((): N3 => {
      const viewDir = viewDirWorldNode.normalize();
      const pixelAngularWidth = clamp(length(fwidth(viewDir)), 0.00042, 0.003);
      const result = vec3(0.0).toVar();

      const totalActive = uParams.x.add(uParams.y).add(uParams.z);
      If(totalActive.greaterThan(0.001), () => {
        const starVis = uParams.x;
        const galaxyVis = uParams.y;
        const airglowVis = uParams.z;
        const elapsedSec = uParams.w;

        const elevSin = clamp(viewDir.y, -1.0, 1.0);
        const aboveHorizon = smoothstep(-0.015, 0.035, elevSin);

        const airmassExtinction = smoothstep(0.0, 0.18, elevSin);
        const horizonReddening = float(1.0).sub(smoothstep(0.02, 0.24, elevSin));
        const extinctionRgb = mix(vec3(0.58, 0.62, 0.85), vec3(1.0, 1.0, 1.0), airmassExtinction);

        const zenithTint = vec3(0.001, 0.0038, 0.0155);
        const midSkyTint = vec3(0.0036, 0.012, 0.038);
        const horizonAuraCool = vec3(0.016, 0.052, 0.125);
        const horizonRoseMist = vec3(0.044, 0.034, 0.062);
        const lowBand = exp(max(elevSin, 0.0).div(0.16).negate());
        const ridgeKissBand = exp(max(elevSin, 0.0).div(0.045).negate());
        const coreHorizAlign = max(
          dot(vec2(viewDir.x, viewDir.z).normalize(), vec2(uRowX.x, uRowX.z).normalize()),
          0.0,
        );
        const auraAzimuthBoost = float(0.72).add(pow(coreHorizAlign, float(2.5)).mul(0.62));
        const baseNightSky = mix(midSkyTint, zenithTint, smoothstep(0.12, 0.68, elevSin))
          .add(horizonAuraCool.mul(lowBand).mul(auraAzimuthBoost))
          .add(horizonRoseMist.mul(ridgeKissBand).mul(0.62))
          .mul(airglowVis)
          .mul(aboveHorizon);

        const gDir = vec3(
          dot(viewDir, uRowX),
          dot(viewDir, uRowY),
          dot(viewDir, uRowZ),
        ).normalize();

        const lon = atan(gDir.z, gDir.x);
        const lat = asin(clamp(gDir.y, -1.0, 1.0));
        const galUv = vec2(lon.div(TWO_PI).add(0.5), lat.div(Math.PI).add(0.5));
        const galSample = texture(galacticTex, galUv).level(float(0.0));

        const moonCos = max(dot(viewDir, moonDirWorldNode.normalize()), 0.0);
        const moonStrength = uMoonParams.x;
        const moonWashoutGalaxy = float(1.0).sub(
          pow(moonCos, float(6.0)).mul(0.48).mul(moonStrength),
        );
        const moonWashoutFaintStars = float(1.0).sub(
          pow(moonCos, float(7.5)).mul(0.62).mul(moonStrength),
        );
        const moonWashoutHeroStars = float(1.0).sub(
          pow(moonCos, float(18.0)).mul(0.35).mul(moonStrength),
        );

        const galRaw = galSample.rgb;
        const galLuma = max(dot(galRaw, vec3(0.2126, 0.7152, 0.0722)), float(0.0001));
        const contrastLuma = pow(galLuma.div(0.32), float(1.42)).mul(0.32);
        const contrastRgb = galRaw.mul(contrastLuma.div(galLuma));
        const vividGalRgb = max(mix(vec3(contrastLuma), contrastRgb, float(1.28)), vec3(0.0));

        const milkyWayRadiance = vividGalRgb
          .mul(0.26)
          .mul(galaxyVis)
          .mul(aboveHorizon)
          .mul(extinctionRgb)
          .mul(moonWashoutGalaxy);

        const dustTrans = galSample.a;
        const galacticPlaneBoost = exp(gDir.y.mul(gDir.y).div(0.015).negate());
        const galacticTightCoreBoost = exp(gDir.y.mul(gDir.y).div(0.0045).negate());

        const heroStars = evaluateLiveStarLayer(
          gDir,
          float(56.0),
          float(0.86),
          pixelAngularWidth,
          elapsedSec,
          float(0.92),
          float(1.0),
          horizonReddening,
        )
          .mul(3.1)
          .mul(mix(float(0.8), float(1.0), dustTrans))
          .mul(moonWashoutHeroStars);

        const fieldStars = evaluateLiveStarLayer(
          gDir.add(vec3(0.31, 0.17, 0.43)),
          float(110.0),
          float(0.68),
          pixelAngularWidth,
          elapsedSec.mul(0.94),
          float(0.9),
          float(0.0),
          horizonReddening,
        )
          .mul(2.15)
          .mul(float(0.92).add(galacticPlaneBoost.mul(1.75)))
          .mul(mix(float(0.55), float(1.0), dustTrans))
          .mul(moonWashoutFaintStars);

        const galaxySparkleStars = evaluateLiveStarLayer(
          gDir.add(vec3(0.73, 0.59, 0.19)),
          float(164.0),
          float(0.46),
          pixelAngularWidth,
          elapsedSec.mul(0.88),
          float(0.86),
          float(0.0),
          horizonReddening,
        )
          .mul(2.05)
          .mul(float(0.24).add(galacticPlaneBoost.mul(2.4)).add(galacticTightCoreBoost.mul(3.2)))
          .mul(dustTrans)
          .mul(moonWashoutFaintStars);

        const microDiamondStars = evaluateLiveStarLayer(
          gDir.add(vec3(0.19, 0.83, 0.47)),
          float(242.0),
          float(0.48),
          pixelAngularWidth,
          elapsedSec.mul(0.82),
          float(0.78),
          float(0.0),
          horizonReddening,
        )
          .mul(1.38)
          .mul(float(0.16).add(galacticPlaneBoost.mul(2.4)).add(galacticTightCoreBoost.mul(3.6)))
          .mul(dustTrans)
          .mul(moonWashoutFaintStars);

        const starsRadiance = heroStars
          .add(fieldStars)
          .add(galaxySparkleStars)
          .add(microDiamondStars)
          .mul(starVis)
          .mul(aboveHorizon)
          .mul(airmassExtinction);

        const meteorRadiance = evaluateShootingStar(viewDir, elapsedSec)
          .mul(galaxyVis)
          .mul(moonWashoutHeroStars);

        result.assign(baseNightSky.add(milkyWayRadiance).add(starsRadiance).add(meteorRadiance));
      });

      return result;
    })();
  }

  createReflectionRadianceNode(reflDirWorldNode: N3, moonDirWorldNode: N3): N3 {
    const galacticTex = this.galacticTexture;
    const uParams = this.uNightSkyParams;
    const uMoonParams = this.uNightSkyMoonParams;
    const uRowX = this.uGalacticRowX;
    const uRowY = this.uGalacticRowY;
    const uRowZ = this.uGalacticRowZ;

    return Fn((): N3 => {
      const result = vec3(0.0).toVar();
      const totalActive = uParams.x.add(uParams.y).add(uParams.z);

      If(totalActive.greaterThan(0.001), () => {
        const reflDir = reflDirWorldNode.normalize();
        const starVis = uParams.x;
        const galaxyVis = uParams.y;
        const airglowVis = uParams.z;
        const elapsedSec = uParams.w;

        const elevSin = clamp(reflDir.y, -1.0, 1.0);
        const aboveHorizon = smoothstep(-0.02, 0.04, elevSin);
        const airmassExtinction = smoothstep(0.0, 0.18, elevSin);
        const horizonReddening = float(1.0).sub(smoothstep(0.02, 0.24, elevSin));
        const extinctionRgb = mix(vec3(0.58, 0.62, 0.85), vec3(1.0, 1.0, 1.0), airmassExtinction);

        const zenithTint = vec3(0.0009, 0.0028, 0.0115);
        const midSkyTint = vec3(0.0028, 0.0085, 0.029);
        const horizonAuraCool = vec3(0.018, 0.058, 0.125);
        const horizonAuraMist = vec3(0.028, 0.082, 0.145);
        const lowBand = exp(max(elevSin, 0.0).div(0.16).negate());
        const ridgeKissBand = exp(max(elevSin, 0.0).div(0.06).negate());
        const coreHorizAlign = max(
          dot(vec2(reflDir.x, reflDir.z).normalize(), vec2(uRowX.x, uRowX.z).normalize()),
          0.0,
        );
        const auraAzimuthBoost = float(0.72).add(pow(coreHorizAlign, float(2.5)).mul(0.62));
        const baseNightSky = mix(midSkyTint, zenithTint, smoothstep(0.12, 0.68, elevSin))
          .add(horizonAuraCool.mul(lowBand).mul(auraAzimuthBoost))
          .add(horizonAuraMist.mul(ridgeKissBand).mul(0.58))
          .mul(airglowVis)
          .mul(aboveHorizon);

        const gDir = vec3(
          dot(reflDir, uRowX),
          dot(reflDir, uRowY),
          dot(reflDir, uRowZ),
        ).normalize();
        const lon = atan(gDir.z, gDir.x);
        const lat = asin(clamp(gDir.y, -1.0, 1.0));
        const galUv = vec2(lon.div(TWO_PI).add(0.5), lat.div(Math.PI).add(0.5));
        const galSample = texture(galacticTex, galUv).level(float(0.0));

        const moonDir = moonDirWorldNode.normalize();
        const moonCos = max(dot(reflDir, moonDir), 0.0);
        const moonStrength = uMoonParams.x;
        const moonWashoutGalaxy = float(1.0).sub(
          pow(moonCos, float(6.0)).mul(0.42).mul(moonStrength),
        );
        const moonWashoutStars = float(1.0).sub(
          pow(moonCos, float(10.0)).mul(0.45).mul(moonStrength),
        );

        const reflGalRaw = galSample.rgb;
        const reflGalLuma = max(dot(reflGalRaw, vec3(0.2126, 0.7152, 0.0722)), float(0.0001));
        const reflContrastLuma = pow(reflGalLuma.div(0.34), float(1.32)).mul(0.34);
        const reflContrastRgb = reflGalRaw.mul(reflContrastLuma.div(reflGalLuma));
        const reflVividGal = max(
          mix(vec3(reflContrastLuma), reflContrastRgb, float(1.22)),
          vec3(0.0),
        );

        const milkyWayRadiance = reflVividGal
          .mul(0.35)
          .mul(galaxyVis)
          .mul(aboveHorizon)
          .mul(extinctionRgb)
          .mul(moonWashoutGalaxy);

        const dustTrans = galSample.a;
        const reflAngularWidth = float(0.0028);
        const starsRadiance = evaluateLiveStarLayer(
          gDir,
          float(56.0),
          float(0.88),
          reflAngularWidth,
          elapsedSec,
          float(0.9),
          float(0.0),
          horizonReddening,
        )
          .mul(1.8)
          .mul(mix(float(0.72), float(1.0), dustTrans))
          .mul(starVis)
          .mul(aboveHorizon)
          .mul(airmassExtinction)
          .mul(moonWashoutStars);

        const moonDiskMask = smoothstep(float(0.99958), float(0.99976), moonCos)
          .mul(moonStrength)
          .mul(smoothstep(float(0.0), float(0.06), moonDir.y));
        const moonDiskRefl = vec3(0.82, 0.92, 1.08).mul(moonDiskMask).mul(2.4);

        result.assign(baseNightSky.add(milkyWayRadiance).add(starsRadiance).add(moonDiskRefl));
      });

      return result;
    })();
  }

  update(
    renderer: MilkyWayComputeRendererLike,
    state: CelestialLightingState,
    elapsedSeconds: number,
  ): boolean {
    if (this.disposed) return false;
    const vis = computeNightSkyVisibility(state.sunElevationDeg);
    this.uNightSkyParams.value.set(
      vis.starVisibility,
      vis.milkyWayVisibility,
      vis.midnightAirglowVisibility,
      elapsedSeconds,
    );
    const moonGlare = state.moonHorizonVisibility * state.moonPhase;
    this.uNightSkyMoonParams.value.set(moonGlare, 0, 0, 0);

    const basis = computeGalacticBasis(state.normalizedTime, this.basisScratch);
    this.uGalacticRowX.value.copy(basis.rowX);
    this.uGalacticRowY.value.copy(basis.rowY);
    this.uGalacticRowZ.value.copy(basis.rowZ);

    if (!this.baked && vis.starVisibility > 0.001 && typeof renderer.compute === 'function') {
      this.baked = true;
      const groupsX = Math.ceil(MILKY_WAY_TEX_WIDTH / MILKY_WAY_BAKE_WORKGROUP_XY);
      const groupsY = Math.ceil(MILKY_WAY_TEX_HEIGHT / MILKY_WAY_BAKE_WORKGROUP_XY);
      void renderer.compute(this.bakeComputeNode, [groupsX, groupsY, 1]);
      return true;
    }
    return false;
  }

  isBaked(): boolean {
    return this.baked;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.bakeComputeNode.dispose();
    this.galacticTexture.dispose();
  }
}

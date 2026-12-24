import {
  cameraProjectionMatrix,
  clamp,
  dot,
  float,
  floor,
  Fn,
  fract,
  length,
  max,
  mix,
  modelViewMatrix,
  normalLocal,
  normalView,
  normalWorld,
  positionLocal,
  positionViewDirection,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import {
  Mesh,
  MeshBasicNodeMaterial,
  SphereGeometry,
  Vector3,
  type Node,
  type NodeBuilder,
} from 'three/webgpu';
import type { CelestialLightingState } from './time-of-day';

export const MOON_DISK_DISTANCE_M = 500.0;
export const MOON_DISK_ANGULAR_RADIUS_DEG = 1.35;

export function moonDiskRadiusM(distanceM = MOON_DISK_DISTANCE_M): number {
  return distanceM * Math.tan((MOON_DISK_ANGULAR_RADIUS_DEG * Math.PI) / 180);
}

const hash31 = Fn(([p]: [Node<'vec3'>]): Node<'float'> => {
  const q = fract(p.mul(vec3(0.1031, 0.103, 0.0973)));
  const r = q.add(dot(q, q.yzx.add(33.33)));
  return fract(r.x.add(r.y).mul(r.z));
});

const hash33 = Fn(([p]: [Node<'vec3'>]): Node<'vec3'> => {
  const q = fract(p.mul(vec3(0.1031, 0.103, 0.0973)));
  const r = q.add(dot(q, q.yxz.add(33.33)));
  return fract(vec3(r.x.add(r.y), r.x.add(r.z), r.y.add(r.z)).mul(r.zyx));
});

const valueNoise3D = Fn(([p]: [Node<'vec3'>]): Node<'float'> => {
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

const craterField = Fn(([p, scale]: [Node<'vec3'>, Node<'float'>]): Node<'float'> => {
  const scaled = p.mul(scale);
  const cell = floor(scaled);
  const local = fract(scaled);
  const rnd = hash33(cell);
  const center = rnd.mul(0.52).add(0.24);
  const offset = local.sub(center);
  const dist = length(offset);
  const radius = rnd.x.mul(0.2).add(0.16);
  const bowl = smoothstep(radius.mul(0.88), radius.mul(0.18), dist).mul(-0.26);
  const rim = smoothstep(radius.mul(1.24), radius, dist)
    .mul(smoothstep(radius.mul(0.74), radius, dist))
    .mul(0.2);
  const directionalRelief = offset.x
    .mul(0.7)
    .add(offset.y.mul(0.7))
    .div(max(dist, float(0.001)))
    .mul(smoothstep(radius.mul(1.15), radius.mul(0.35), dist))
    .mul(0.08);
  return bowl.add(rim).add(directionalRelief);
});

export class PrimaryMoonDisk {
  readonly mesh: Mesh;
  readonly material: MeshBasicNodeMaterial;
  readonly distanceM: number;

  private readonly uSunDirection = uniform(new Vector3(0.4, 0.7, 0.5).normalize());
  private readonly uMoonTint = uniform(new Vector3(0.7, 0.82, 1.0));
  private readonly uMoonPhase = uniform(1.0);
  private readonly uVisibility = uniform(1.0);

  constructor(distanceM = MOON_DISK_DISTANCE_M) {
    this.distanceM = distanceM;
    const geometry = new SphereGeometry(moonDiskRadiusM(distanceM), 48, 32);

    const material = new MeshBasicNodeMaterial();
    material.name = 'PrimaryMoonDiskMaterial';
    material.depthWrite = false;
    material.depthTest = true;
    material.transparent = true;
    material.fog = false;

    material.vertexNode = Fn((_: unknown, builder: NodeBuilder) => {
      const clipPos = cameraProjectionMatrix.mul(modelViewMatrix).mul(vec4(positionLocal, 1.0));
      const farZ = builder.renderer.reversedDepthBuffer
        ? clipPos.w.mul(1e-6)
        : clipPos.w.mul(0.999999);
      return vec4(clipPos.x, clipPos.y, farZ, clipPos.w);
    })();

    material.colorNode = Fn(() => {
      const nLocal = normalLocal.normalize();
      const warpVec = vec3(
        valueNoise3D(nLocal.mul(2.8).add(vec3(4.1, 2.3, 9.7))).sub(0.5),
        valueNoise3D(nLocal.mul(2.8).add(vec3(11.6, 7.2, 1.8))).sub(0.5),
        valueNoise3D(nLocal.mul(2.8).add(vec3(2.9, 13.4, 6.5))).sub(0.5),
      );
      const warpedLocal = nLocal.add(warpVec.mul(0.28)).normalize();
      const mariaLow = valueNoise3D(warpedLocal.mul(2.4).add(vec3(1.7, 0.4, 2.9)));
      const mariaMid = valueNoise3D(warpedLocal.mul(5.8).add(vec3(11.4, 4.2, 7.8)));
      const mariaFine = valueNoise3D(warpedLocal.mul(13.5).add(vec3(6.3, 15.1, 3.2)));
      const microRegolith = valueNoise3D(nLocal.mul(28.0));
      const mareSignal = mariaLow.mul(0.56).add(mariaMid.mul(0.3)).add(mariaFine.mul(0.14));
      const mareMask = smoothstep(0.36, 0.66, mareSignal);

      const basinWest = smoothstep(0.68, 0.16, length(nLocal.sub(vec3(-0.32, 0.18, 0.93))));
      const basinEast = smoothstep(0.54, 0.14, length(nLocal.sub(vec3(0.34, 0.12, 0.93))));
      const basinNorth = smoothstep(0.46, 0.12, length(nLocal.sub(vec3(0.06, 0.42, 0.9))));
      const sculptMaria = clamp(
        mareMask.sub(basinWest.mul(0.52)).sub(basinEast.mul(0.44)).sub(basinNorth.mul(0.34)),
        0.0,
        1.0,
      );

      const macroCraters = craterField(nLocal, float(4.8));
      const midCraters = craterField(nLocal.add(vec3(3.7, 8.1, 1.9)), float(10.5)).mul(0.68);
      const microCraters = craterField(nLocal.add(vec3(9.2, 2.4, 6.1)), float(21.0)).mul(0.36);
      const craters = macroCraters.add(midCraters).add(microCraters);

      const tychoCenter = vec3(0.18, -0.44, 0.88).normalize();
      const tychoDist = length(nLocal.sub(tychoCenter));
      const tychoSplash = smoothstep(0.28, 0.03, tychoDist).mul(
        float(0.5).add(valueNoise3D(nLocal.mul(18.0)).mul(0.5)),
      );

      const highlandColor = vec3(0.9, 0.92, 0.96);
      const mareColor = vec3(0.26, 0.3, 0.37);
      const baseAlbedo = clamp(
        mix(mareColor, highlandColor, sculptMaria)
          .add(microRegolith.sub(0.5).mul(0.14))
          .add(craters.mul(0.75))
          .add(vec3(0.26, 0.27, 0.29).mul(tychoSplash)),
        0.1,
        1.18,
      );

      const viewAlign = max(dot(normalView.normalize(), positionViewDirection.normalize()), 0.0);
      const limbShading = float(0.74).add(smoothstep(0.0, 0.55, viewAlign).mul(0.26));

      const nWorld = normalWorld.normalize();
      const sunLit = max(dot(nWorld, this.uSunDirection), 0.0);
      const phaseFactor = clamp(this.uMoonPhase, 0.0, 1.0);
      const terminator = smoothstep(0.0, 0.16, sunLit);
      const litWeight = mix(float(0.05), float(1.0), terminator);
      const fullMoonTint = mix(vec3(0.88, 0.93, 1.0), this.uMoonTint, float(0.45));
      const phaseRadiance = float(0.26).add(phaseFactor.mul(0.46));
      return clamp(
        baseAlbedo.mul(fullMoonTint).mul(limbShading).mul(litWeight).mul(phaseRadiance),
        0.0,
        1.4,
      );
    })();

    material.opacityNode = Fn(() => {
      const edge = smoothstep(
        0.0,
        0.08,
        max(dot(normalView.normalize(), positionViewDirection.normalize()), 0.0),
      );
      return edge.mul(this.uVisibility);
    })();

    this.material = material;
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'PrimaryMoonDisk';
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.renderOrder = -10;
  }

  update(cameraPosition: Vector3, state: CelestialLightingState): void {
    this.mesh.position.copy(state.moonDirection).multiplyScalar(this.distanceM).add(cameraPosition);
    this.mesh.lookAt(cameraPosition);

    this.uSunDirection.value.copy(state.sunDirection);
    this.uMoonTint.value.set(state.moonTint[0], state.moonTint[1], state.moonTint[2]);
    this.uMoonPhase.value = Math.max(0, Math.min(1, state.moonPhase));
    this.uVisibility.value = state.moonHorizonVisibility;
    this.mesh.visible = state.moonHorizonVisibility > 0 && state.moonPhase > 0.001;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

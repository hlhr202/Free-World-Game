import {
  AnimationMixer,
  Color,
  Euler,
  Group,
  LoopOnce,
  LoopRepeat,
  MathUtils,
  type Mesh,
  PropertyBinding,
  Vector3,
  type AnimationAction,
  type AnimationClip,
  type Material,
  type Object3D,
} from 'three/webgpu';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import type { GltfAssetLoader } from '../../core/asset-registry';
import { DEFAULT_GAMEPLAY_CATALOG } from '@free-world/shared';
import type { WeaponArchetype } from '@free-world/shared';
import type { WeaponGripPhase } from '../weapons/weapon-types';

export const KNIGHT_MODEL_URI = '/models/KayKit_Adventurers_2.0_FREE/Characters/gltf/Knight.glb';

export const RIG_MEDIUM_PACK_URIS = [
  '/models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/Rig_Medium_General.glb',
  '/models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/Rig_Medium_MovementBasic.glb',
  '/models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/Rig_Medium_MovementAdvanced.glb',
  '/models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/Rig_Medium_CombatMelee.glb',
  '/models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/Rig_Medium_CombatRanged.glb',
] as const;

export const ARROW_BOW_URI = '/models/KayKit_Adventurers_2.0_FREE/Assets/gltf/arrow_bow.gltf';
export const ARROW_CROSSBOW_URI =
  '/models/KayKit_Adventurers_2.0_FREE/Assets/gltf/arrow_crossbow.gltf';

export interface PlayActionOptions {
  fadeIn?: number | undefined;
  startFrac?: number | undefined;
  speed?: number | undefined;
  clampAtFrac?: number | undefined;
  loop?: boolean | undefined;
  reverse?: boolean | undefined;
  restart?: boolean | undefined;
}

export interface LoadedKayKitWeaponBank {
  scenes: ReadonlyMap<string, Object3D>;
  arrowBow: Object3D | null;
  arrowCrossbow: Object3D | null;
}

export function findBoneSocket(root: Object3D, rawName: string): Object3D | null {
  const sanitized = PropertyBinding.sanitizeNodeName(rawName);
  const direct = root.getObjectByName(rawName) ?? root.getObjectByName(sanitized);
  if (direct) return direct;

  const targetLower = sanitized.toLowerCase();
  let found: Object3D | null = null;
  root.traverse((obj) => {
    if (found) return;
    const objSanitized = PropertyBinding.sanitizeNodeName(obj.name).toLowerCase();
    if (objSanitized === targetLower) {
      found = obj;
    }
  });
  return found;
}

export function applyGripEulerDeg(
  obj: Object3D,
  eulerDeg: readonly [number, number, number],
  scratchEuler: Euler,
): void {
  scratchEuler.set(
    MathUtils.degToRad(eulerDeg[0]),
    MathUtils.degToRad(eulerDeg[1]),
    MathUtils.degToRad(eulerDeg[2]),
    'XYZ',
  );
  obj.rotation.copy(scratchEuler);
}

export async function loadRigMediumClips(
  assets: GltfAssetLoader,
): Promise<Map<string, AnimationClip>> {
  const packs = await Promise.all(RIG_MEDIUM_PACK_URIS.map((uri) => assets.loadGltf(uri)));
  const clips = new Map<string, AnimationClip>();
  for (const gltf of packs) {
    for (const clip of gltf.animations) {
      if (clip.name && !clips.has(clip.name)) {
        clips.set(clip.name, clip);
      }
    }
  }
  return clips;
}

export async function loadKayKitWeaponBank(
  assets: GltfAssetLoader,
): Promise<LoadedKayKitWeaponBank> {
  const uris = new Set<string>([
    ...DEFAULT_GAMEPLAY_CATALOG.weaponAssets.sceneUris,
    ARROW_BOW_URI,
    ARROW_CROSSBOW_URI,
  ]);
  const entries = await Promise.all(
    [...uris].map(async (uri) => {
      const gltf = await assets.loadGltf(uri);
      return [uri, gltf.scene] as const;
    }),
  );
  const scenes = new Map<string, Object3D>(entries);
  return {
    scenes,
    arrowBow: scenes.get(ARROW_BOW_URI) ?? null,
    arrowCrossbow: scenes.get(ARROW_CROSSBOW_URI) ?? null,
  };
}

interface MaterialEmissiveRecord {
  material: { emissive?: Color; emissiveIntensity?: number };
  originalEmissive: Color;
  originalIntensity: number;
}

export class KayKitRig {
  readonly root: Object3D;
  readonly mixer: AnimationMixer;
  readonly clips: ReadonlyMap<string, AnimationClip>;
  readonly handSlotL: Object3D | null;
  readonly handSlotR: Object3D | null;
  readonly backMountSlot: Object3D;
  readonly headBone: Object3D | null;

  private readonly actions = new Map<string, AnimationAction>();
  private readonly emissiveRecords: MaterialEmissiveRecord[] = [];
  private readonly scratchEuler = new Euler();
  private readonly scratchTipLocal = new Vector3(0, 0.85, 0);
  private currentClipName: string | null = null;
  private currentAction: AnimationAction | null = null;
  private clampTimeSec: number | null = null;
  private hitFlashActive = false;
  private weaponSheathed = false;
  private swimPitchRad = 0;
  private swimBobOffsetYM = 0;
  private swimHeadCounterPitchRad = 0;

  private mainHandMount: Object3D | null = null;
  private offHandMount: Object3D | null = null;
  private mountedArchetype: WeaponArchetype | null = null;
  private weaponBank: LoadedKayKitWeaponBank | null = null;
  private lastGripPhase: WeaponGripPhase = 'idle';

  constructor(
    sourceScene: Object3D,
    clips: ReadonlyMap<string, AnimationClip>,
    weaponBank: LoadedKayKitWeaponBank | null = null,
    useSkeletonClone = true,
  ) {
    this.root = useSkeletonClone ? cloneSkeleton(sourceScene) : sourceScene.clone(true);
    this.root.name = sourceScene.name || 'KayKitRig';
    this.clips = clips;
    this.weaponBank = weaponBank;

    this.root.traverse((obj) => {
      const mesh = obj as Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map((materialItem) =>
          this.cloneAndTrackMaterial(materialItem),
        );
      } else if (mesh.material) {
        mesh.material = this.cloneAndTrackMaterial(mesh.material);
      }
    });

    this.mixer = new AnimationMixer(this.root);
    this.handSlotL = findBoneSocket(this.root, 'handslot.l');
    this.handSlotR = findBoneSocket(this.root, 'handslot.r');
    this.headBone = findBoneSocket(this.root, 'head') ?? findBoneSocket(this.root, 'neck') ?? null;
    const chestAnchor =
      findBoneSocket(this.root, 'chest') ??
      findBoneSocket(this.root, 'spine.002') ??
      findBoneSocket(this.root, 'spine.001') ??
      findBoneSocket(this.root, 'body') ??
      this.root;
    this.backMountSlot = new Group();
    this.backMountSlot.name = 'BackWeaponSheatheMount';
    this.backMountSlot.position.set(0, 0.14, -0.22);
    this.backMountSlot.rotation.set(0, 0, MathUtils.degToRad(36));
    chestAnchor.add(this.backMountSlot);
  }

  private cloneAndTrackMaterial(materialItem: Material): Material {
    const cloned = materialItem.clone();
    const emissiveMat = cloned as { emissive?: Color; emissiveIntensity?: number };
    if (emissiveMat.emissive instanceof Color) {
      this.emissiveRecords.push({
        material: emissiveMat,
        originalEmissive: emissiveMat.emissive.clone(),
        originalIntensity: emissiveMat.emissiveIntensity ?? 1,
      });
    }
    return cloned;
  }

  static async loadPlayerRig(assets: GltfAssetLoader): Promise<{
    rig: KayKitRig;
    weaponBank: LoadedKayKitWeaponBank;
    clips: Map<string, AnimationClip>;
  }> {
    const [knightGltf, clips, weaponBank] = await Promise.all([
      assets.loadGltf(KNIGHT_MODEL_URI),
      loadRigMediumClips(assets),
      loadKayKitWeaponBank(assets),
    ]);
    const rig = new KayKitRig(knightGltf.scene, clips, weaponBank, true);
    rig.playAction('Idle_A', { loop: true, fadeIn: 0 });
    return { rig, weaponBank, clips };
  }

  setWeaponBank(bank: LoadedKayKitWeaponBank): void {
    this.weaponBank = bank;
  }

  getActiveClipName(): string | null {
    return this.currentClipName;
  }

  playAction(clipName: string, options: PlayActionOptions = {}): boolean {
    const clip = this.clips.get(clipName) ?? this.clips.get('Idle_A');
    if (!clip) return false;

    const resolvedName = clip.name || clipName;
    if (
      this.currentClipName === resolvedName &&
      this.currentAction &&
      !options.restart &&
      options.loop !== false
    ) {
      if (options.speed !== undefined) {
        const speedMag = Math.max(0.05, Math.abs(options.speed));
        this.currentAction.timeScale = options.reverse ? -speedMag : speedMag;
      }
      return true;
    }

    let action = this.actions.get(resolvedName);
    if (!action) {
      action = this.mixer.clipAction(clip);
      this.actions.set(resolvedName, action);
    }

    const fadeIn = options.fadeIn ?? 0.1;
    const loop = options.loop ?? false;
    const reverse = options.reverse ?? false;
    const speedMag = Math.max(0.05, Math.abs(options.speed ?? 1.0));
    const startFrac = Math.max(0, Math.min(0.98, options.startFrac ?? 0));

    action.reset();
    action.enabled = true;
    action.setLoop(loop ? LoopRepeat : LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = !loop;
    action.timeScale = reverse ? -speedMag : speedMag;
    action.time = reverse ? clip.duration * (1 - startFrac) : clip.duration * startFrac;
    action.paused = false;

    if (options.clampAtFrac !== undefined) {
      const clampedFrac = Math.max(0, Math.min(1, options.clampAtFrac));
      this.clampTimeSec = clip.duration * clampedFrac;
    } else {
      this.clampTimeSec = null;
    }

    if (this.currentAction && this.currentAction !== action) {
      action.play();
      this.currentAction.crossFadeTo(action, fadeIn, false);
    } else {
      action.fadeIn(fadeIn).play();
    }

    this.currentAction = action;
    this.currentClipName = resolvedName;
    return true;
  }

  equipWeapon(archetype: WeaponArchetype): void {
    if (this.mainHandMount && this.mainHandMount.parent) {
      this.mainHandMount.parent.remove(this.mainHandMount);
    }
    if (this.offHandMount && this.offHandMount.parent) {
      this.offHandMount.parent.remove(this.offHandMount);
    }
    this.mainHandMount = null;
    this.offHandMount = null;
    this.mountedArchetype = archetype;

    if (!this.weaponBank) return;

    if (archetype.meshes.mainHand && this.handSlotR) {
      const src = this.weaponBank.scenes.get(archetype.meshes.mainHand);
      if (src) {
        const clone = src.clone(true);
        clone.traverse((childObj) => {
          const mesh = childObj as Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
          }
        });
        this.handSlotR.add(clone);
        this.mainHandMount = clone;
      }
    }

    if (archetype.meshes.offHand && this.handSlotL) {
      const src = this.weaponBank.scenes.get(archetype.meshes.offHand);
      if (src) {
        const clone = src.clone(true);
        clone.traverse((childObj) => {
          const mesh = childObj as Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
          }
        });
        this.handSlotL.add(clone);
        this.offHandMount = clone;
      }
    }

    this.attachMountedWeaponsToActiveSlots();
    this.updateGripPose('idle');
  }

  setWeaponSheathed(sheathed: boolean): void {
    if (this.weaponSheathed === sheathed) return;
    this.weaponSheathed = sheathed;
    this.attachMountedWeaponsToActiveSlots();
    if (!sheathed) {
      this.updateGripPose(this.lastGripPhase);
    }
  }

  isWeaponSheathed(): boolean {
    return this.weaponSheathed;
  }

  setActiveActionSpeed(speedScale: number): void {
    if (!this.currentAction) return;
    const clampedSpeed = Math.max(0.05, Math.abs(speedScale));
    this.currentAction.timeScale = this.currentAction.timeScale < 0 ? -clampedSpeed : clampedSpeed;
  }

  setSwimPose(pitchRad: number, bobOffsetYM: number, headCounterPitchRad: number): void {
    this.swimPitchRad = pitchRad;
    this.swimBobOffsetYM = bobOffsetYM;
    this.swimHeadCounterPitchRad = headCounterPitchRad;
    this.root.rotation.x = pitchRad;
    this.root.position.y = bobOffsetYM;
  }

  private attachMountedWeaponsToActiveSlots(): void {
    if (this.mainHandMount) {
      this.mainHandMount.parent?.remove(this.mainHandMount);
      if (this.weaponSheathed) {
        this.mainHandMount.position.set(0, 0, 0);
        this.mainHandMount.rotation.set(0, 0, 0);
        this.backMountSlot.add(this.mainHandMount);
      } else if (this.handSlotR) {
        this.mainHandMount.position.set(0, 0, 0);
        this.handSlotR.add(this.mainHandMount);
      }
    }
    if (this.offHandMount) {
      this.offHandMount.parent?.remove(this.offHandMount);
      if (this.weaponSheathed) {
        this.offHandMount.position.set(-0.08, -0.04, -0.04);
        this.offHandMount.rotation.set(0, 0, MathUtils.degToRad(-24));
        this.backMountSlot.add(this.offHandMount);
      } else if (this.handSlotL) {
        this.offHandMount.position.set(0, 0, 0);
        this.handSlotL.add(this.offHandMount);
      }
    }
  }

  updateGripPose(phase: WeaponGripPhase): void {
    this.lastGripPhase = phase;
    if (this.weaponSheathed) return;
    const grip = this.mountedArchetype?.grip;
    if (!grip) return;
    const eulerDeg =
      phase === 'aim' ? grip.aimEulerDeg : phase === 'fire' ? grip.fireEulerDeg : grip.idleEulerDeg;

    if (this.mountedArchetype?.meshes.offHand && this.offHandMount) {
      applyGripEulerDeg(this.offHandMount, eulerDeg, this.scratchEuler);
    }
    if (this.mountedArchetype?.meshes.mainHand && this.mainHandMount) {
      applyGripEulerDeg(this.mainHandMount, eulerDeg, this.scratchEuler);
    }
  }

  getMuzzleWorldPosition(out: Vector3): boolean {
    const active = this.mainHandMount ?? this.offHandMount;
    if (!active) return false;
    active.updateWorldMatrix(true, false);
    active.getWorldPosition(out);
    return true;
  }

  getWeaponTipWorldPosition(out: Vector3): boolean {
    if (this.weaponSheathed) return false;
    const active = this.mainHandMount ?? this.offHandMount;
    if (!active) return false;
    active.updateWorldMatrix(true, false);
    this.scratchTipLocal.set(0, 0.85, 0);
    out.copy(this.scratchTipLocal).applyMatrix4(active.matrixWorld);
    return true;
  }

  setHitFlash(active: boolean): void {
    if (this.hitFlashActive === active) return;
    this.hitFlashActive = active;
    for (const rec of this.emissiveRecords) {
      if (active) {
        rec.material.emissive?.setRGB(1.0, 0.25, 0.2);
        rec.material.emissiveIntensity = 1.6;
      } else {
        rec.material.emissive?.copy(rec.originalEmissive);
        rec.material.emissiveIntensity = rec.originalIntensity;
      }
    }
  }

  update(dt: number): void {
    const clampedDt = Math.max(0, dt);
    this.mixer.update(clampedDt);

    if (this.currentAction && this.clampTimeSec !== null) {
      const reverse = this.currentAction.timeScale < 0;
      if (
        (!reverse && this.currentAction.time >= this.clampTimeSec) ||
        (reverse && this.currentAction.time <= this.clampTimeSec)
      ) {
        this.currentAction.time = this.clampTimeSec;
        this.currentAction.paused = true;
      }
    }

    this.root.rotation.x = this.swimPitchRad;
    this.root.position.y = this.swimBobOffsetYM;
    if (this.headBone && Math.abs(this.swimHeadCounterPitchRad) > 1e-5) {
      this.headBone.rotation.x += this.swimHeadCounterPitchRad;
    }
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.actions.clear();
    for (const rec of this.emissiveRecords) {
      const mat = rec.material as { dispose?: () => void };
      mat.dispose?.();
    }
    this.emissiveRecords.length = 0;
  }
}

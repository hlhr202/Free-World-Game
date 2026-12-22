import {
  Box3,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  FrontSide,
  Group,
  Mesh,
  MeshPhysicalMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Object3D,
} from 'three/webgpu';
import type { PrefabMaterialSpec, PrimitiveMeshSpec } from '@free-world/shared';
import type { RockInstanceMetadata } from '../rendering/foliage/sparse-foliage';
import type { BeaconMaterialLike } from './encounter/encounter-system';
import {
  BROKEN_WALL_MODEL_URL,
  COLLISION_GROUP_STATIC_ENV,
  PILLAR_MODEL_URL,
  ROCK_MODEL_URL,
  cloneTransformSpec,
  collectExternalSceneUrls,
  computePrefabStructureSignature,
  isInstanceEffectivelyVisible,
  normalizeExternalAssetUrl,
  resolvePrefabTree,
  transformsNearlyEqual,
  type ColliderBlueprint,
  type ExternalGltfEntry,
  type ResolvedPrefabNode,
  type StaticColliderDesc,
  type WorldPropsPhysicsBridge,
} from './world-props-diff';

export {
  BROKEN_WALL_MODEL_URL,
  COLLISION_GROUP_STATIC_ENV,
  PILLAR_MODEL_URL,
  ROCK_MODEL_URL,
  cloneTransformSpec,
  collectExternalSceneUrls,
  computePrefabStructureSignature,
  isInstanceEffectivelyVisible,
  normalizeExternalAssetUrl,
  resolvePrefabTree,
  transformsNearlyEqual,
  type ColliderBlueprint,
  type ExternalGltfEntry,
  type ResolvedPrefabNode,
  type StaticColliderDesc,
  type WorldPropsPhysicsBridge,
};

export function registerRockStaticColliders(
  rocks: readonly RockInstanceMetadata[],
  physics: WorldPropsPhysicsBridge,
  outHandles: number[],
): void {
  const quat = new Quaternion();
  const up = new Vector3(0, 1, 0);
  for (const rock of rocks) {
    quat.setFromAxisAngle(up, rock.yawRadians);
    outHandles.push(
      physics.registerStaticCollider(
        rock.id,
        {
          kind: 'cuboid',
          halfExtents: [...rock.halfExtents],
          position: [
            rock.position[0],
            rock.position[1] + rock.halfExtents[1] * 0.5,
            rock.position[2],
          ],
          rotation: [quat.x, quat.y, quat.z, quat.w],
        },
        COLLISION_GROUP_STATIC_ENV,
      ),
    );
  }
}

function buildPrimitiveGeometry(mesh: PrimitiveMeshSpec): BufferGeometry {
  if (mesh.kind === 'Box') return new BoxGeometry(...mesh.size);
  if (mesh.kind === 'Cylinder') {
    return new CylinderGeometry(mesh.radius, mesh.radius, mesh.height, 20);
  }
  if (mesh.kind === 'Sphere') return new SphereGeometry(mesh.radius, 24, 16);
  const geo = new PlaneGeometry(...mesh.size);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function buildPrefabMaterial(spec: PrefabMaterialSpec): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    color: new Color(spec.baseColorSrgba.red, spec.baseColorSrgba.green, spec.baseColorSrgba.blue),
    roughness: spec.roughness,
    metalness: spec.metallic,
    clearcoat: spec.clearcoat,
    clearcoatRoughness: spec.clearcoatRoughness,
    reflectivity: spec.reflectance,
    side: spec.baseColorSrgba.alpha < 1 ? DoubleSide : FrontSide,
    transparent: spec.baseColorSrgba.alpha < 1,
    opacity: spec.baseColorSrgba.alpha,
  });
  if (spec.emissiveLinearRgba) {
    mat.emissive.setRGB(
      spec.emissiveLinearRgba[0],
      spec.emissiveLinearRgba[1],
      spec.emissiveLinearRgba[2],
    );
    mat.emissiveIntensity = 1.0;
  }
  return mat;
}

function getPrimitiveExtents(mesh: PrimitiveMeshSpec): [number, number, number] {
  if (mesh.kind === 'Box') return [...mesh.size];
  if (mesh.kind === 'Cylinder') return [mesh.radius * 2, mesh.height, mesh.radius * 2];
  if (mesh.kind === 'Plane') return [mesh.size[0], 0.04, mesh.size[1]];
  return [mesh.radius * 2, mesh.radius * 2, mesh.radius * 2];
}

function tagSubtreeForPicking(root: Object3D, nodeId: string, rootInstanceId: string): void {
  root.userData['instanceId'] = nodeId;
  root.userData['levelInstanceId'] = rootInstanceId;
  root.traverse((obj) => {
    obj.userData['instanceId'] = nodeId;
    obj.userData['levelInstanceId'] = rootInstanceId;
    obj.updateMatrix();
    obj.matrixAutoUpdate = false;
    const m = obj as Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
}

function fitModelToExtents(
  model: Object3D,
  targetSize: [number, number, number],
  nodeId: string,
  rootInstanceId: string,
): Object3D {
  const wrapper = new Group();
  const clone = model.clone(true);
  clone.updateMatrixWorld(true);
  const box = new Box3().setFromObject(clone);
  const size = box.getSize(new Vector3());
  const center = box.getCenter(new Vector3());
  const sx = size.x > 1e-4 ? targetSize[0] / size.x : 1;
  const sy = size.y > 1e-4 ? targetSize[1] / size.y : 1;
  const sz = size.z > 1e-4 ? targetSize[2] / size.z : 1;
  clone.scale.set(sx, sy, sz);
  clone.position.set(-center.x * sx, -center.y * sy, -center.z * sz);
  tagSubtreeForPicking(clone, nodeId, rootInstanceId);
  wrapper.add(clone);
  wrapper.updateMatrix();
  wrapper.matrixAutoUpdate = false;
  return wrapper;
}

export interface PropNodeBuildContext {
  rootInstanceId: string;
  usePrimitiveFallback: boolean;
  getBuiltinModel: (prefabId: string) => Object3D | undefined;
  getExternalScene: (normalizedUrl: string, sceneIndex?: number) => Object3D | undefined;
  blueprints: ColliderBlueprint[];
  beaconMaterials: BeaconMaterialLike[];
}

export function buildPropNodeHierarchy(
  nodeId: string,
  node: ResolvedPrefabNode,
  parentGroup: Group,
  relPos: Vector3,
  relQuat: Quaternion,
  relScale: Vector3,
  ctx: PropNodeBuildContext,
): void {
  const body = node.spec.body;
  if (body.kind === 'Primitive') {
    const modelScene = !ctx.usePrimitiveFallback ? ctx.getBuiltinModel(node.prefabId) : undefined;
    if (modelScene) {
      parentGroup.add(
        fitModelToExtents(modelScene, getPrimitiveExtents(body.mesh), nodeId, ctx.rootInstanceId),
      );
    } else {
      const mat = buildPrefabMaterial(body.material);
      const mesh = new Mesh(buildPrimitiveGeometry(body.mesh), mat);
      mesh.castShadow = body.mesh.kind !== 'Plane';
      mesh.receiveShadow = true;
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      mesh.userData['proceduralOwned'] = true;
      mesh.userData['instanceId'] = nodeId;
      mesh.userData['levelInstanceId'] = ctx.rootInstanceId;
      parentGroup.add(mesh);
      if (
        node.spec.semantic?.kind === 'SceneElement' &&
        node.spec.semantic.role === 'EmissiveBeacon'
      ) {
        ctx.beaconMaterials.push(mat);
      }
    }
    if (node.colliderMode !== 'none') {
      ctx.blueprints.push({
        nodeId,
        relPos: relPos.clone(),
        relQuat: relQuat.clone(),
        relScale: relScale.clone(),
        shape: { kind: 'primitive', mesh: body.mesh },
      });
    }
  } else if (body.kind === 'ExternalScene') {
    const url = normalizeExternalAssetUrl(body.assetPath);
    const extScene = !ctx.usePrimitiveFallback
      ? ctx.getExternalScene(url, body.sceneIndex)
      : undefined;
    if (extScene) {
      const clone = extScene.clone(true);
      clone.updateMatrixWorld(true);
      const localBox = new Box3().setFromObject(clone);
      tagSubtreeForPicking(clone, nodeId, ctx.rootInstanceId);
      parentGroup.add(clone);

      if (node.colliderMode !== 'none') {
        let center: [number, number, number] = [0, 0.5, 0];
        let halfExtents: [number, number, number] = [0.5, 0.5, 0.5];
        if (!localBox.isEmpty()) {
          const c = localBox.getCenter(new Vector3());
          const sz = localBox.getSize(new Vector3());
          center = [c.x, c.y, c.z];
          halfExtents = [
            Math.max(0.02, sz.x * 0.5),
            Math.max(0.02, sz.y * 0.5),
            Math.max(0.02, sz.z * 0.5),
          ];
        }
        ctx.blueprints.push({
          nodeId,
          relPos: relPos.clone(),
          relQuat: relQuat.clone(),
          relScale: relScale.clone(),
          shape: { kind: 'localBox', center, halfExtents },
        });
      }
    }
  }

  for (const child of node.children) {
    const childGroup = new Group();
    childGroup.name = `${nodeId}/${child.id}`;
    childGroup.position.set(...child.transform.translation);
    childGroup.quaternion.set(
      child.transform.rotation.x,
      child.transform.rotation.y,
      child.transform.rotation.z,
      child.transform.rotation.w,
    );
    childGroup.scale.set(...child.transform.scale);
    childGroup.updateMatrix();
    childGroup.matrixAutoUpdate = false;
    childGroup.userData['instanceId'] = `${nodeId}/${child.id}`;
    childGroup.userData['levelInstanceId'] = ctx.rootInstanceId;
    parentGroup.add(childGroup);

    const cRelPos = childGroup.position
      .clone()
      .multiply(relScale)
      .applyQuaternion(relQuat)
      .add(relPos);
    const cRelQuat = relQuat.clone().multiply(childGroup.quaternion);
    const cRelScale = relScale.clone().multiply(childGroup.scale);
    buildPropNodeHierarchy(
      `${nodeId}/${child.id}`,
      child.node,
      childGroup,
      cRelPos,
      cRelQuat,
      cRelScale,
      ctx,
    );
  }
}

export function evaluateColliderBlueprint(
  bp: ColliderBlueprint,
  rootWorldPos: Vector3,
  rootQuat: Quaternion,
  rootScale: Vector3,
): StaticColliderDesc {
  const nodePos = bp.relPos.clone().multiply(rootScale).applyQuaternion(rootQuat).add(rootWorldPos);
  const nodeQuat = rootQuat.clone().multiply(bp.relQuat);
  const nodeScale = rootScale.clone().multiply(bp.relScale);
  const sx = Math.abs(nodeScale.x);
  const sy = Math.abs(nodeScale.y);
  const sz = Math.abs(nodeScale.z);
  const rotation: [number, number, number, number] = [
    nodeQuat.x,
    nodeQuat.y,
    nodeQuat.z,
    nodeQuat.w,
  ];

  if (bp.shape.kind === 'localBox') {
    const worldCenter = new Vector3(...bp.shape.center)
      .multiply(nodeScale)
      .applyQuaternion(nodeQuat)
      .add(nodePos);
    return {
      kind: 'cuboid',
      halfExtents: [
        Math.max(0.02, bp.shape.halfExtents[0] * sx),
        Math.max(0.02, bp.shape.halfExtents[1] * sy),
        Math.max(0.02, bp.shape.halfExtents[2] * sz),
      ],
      position: [worldCenter.x, worldCenter.y, worldCenter.z],
      rotation,
    };
  }

  const mesh = bp.shape.mesh;
  const position: [number, number, number] = [nodePos.x, nodePos.y, nodePos.z];
  if (mesh.kind === 'Box') {
    return {
      kind: 'cuboid',
      halfExtents: [mesh.size[0] * 0.5 * sx, mesh.size[1] * 0.5 * sy, mesh.size[2] * 0.5 * sz],
      position,
      rotation,
    };
  }
  if (mesh.kind === 'Cylinder') {
    return {
      kind: 'cylinder',
      radius: mesh.radius * Math.max(sx, sz),
      halfHeight: mesh.height * 0.5 * sy,
      position,
      rotation,
    };
  }
  if (mesh.kind === 'Sphere') {
    return { kind: 'ball', radius: mesh.radius * Math.max(sx, sy, sz), position };
  }
  return {
    kind: 'cuboid',
    halfExtents: [mesh.size[0] * 0.5 * sx, 0.02 * sy, mesh.size[1] * 0.5 * sz],
    position,
    rotation,
  };
}

export function disposeProceduralSubtree(root: Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (mesh.isMesh && mesh.userData['proceduralOwned'] === true) {
      mesh.geometry?.dispose();
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) m.dispose();
      } else {
        mesh.material?.dispose();
      }
    }
  });
}

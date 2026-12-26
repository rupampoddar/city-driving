import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";

/** The resources that are replaced together when the player leaves a place. */
export class Place {
  readonly scene = new THREE.Scene();
  readonly world: RAPIER.World;

  constructor(rapier: typeof RAPIER, dt: number) {
    this.world = new rapier.World({ x: 0, y: -9.81, z: 0 });
    this.world.integrationParameters.dt = dt;
  }

  /** Detach the player's objects before releasing the scene. */
  *release(): Generator<void> {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    const instances: THREE.InstancedMesh[] = [];
    this.scene.traverse((object) => {
      if (object instanceof THREE.InstancedMesh) instances.push(object);
      if (object instanceof THREE.Sprite) {
        materials.add(object.material);
        return;
      }
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Line)) return;
      geometries.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        materials.add(material);
      }
    });
    this.scene.clear();
    for (const material of materials) {
      for (const texture of materialTextures(material)) textures.add(texture);
      material.dispose();
      yield;
    }
    for (const geometry of geometries) {
      geometry.dispose();
      yield;
    }
    for (const mesh of instances) {
      mesh.dispose();
      yield;
    }
    for (const texture of textures) {
      texture.dispose();
      yield;
    }
    this.world.free();
  }
}


export function* materialTextures(material: THREE.Material): Generator<THREE.Texture> {
  for (const value of Object.values(material)) {
    if (value instanceof THREE.Texture) yield value;
  }
  if (material.userData.bakedShadow instanceof THREE.Texture) yield material.userData.bakedShadow;
  if (material instanceof THREE.ShaderMaterial) {
    for (const { value } of Object.values(material.uniforms)) {
      if (value instanceof THREE.Texture) yield value;
    }
  }
}

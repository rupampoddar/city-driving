import * as THREE from "three";
import { materialTextures } from "./place";

/** Touch the GPU resources visible from the exit while the tunnel is still on screen. */
export function* warmView(currentRenderer: () => THREE.WebGLRenderer, scene: THREE.Scene, eye: THREE.PerspectiveCamera): Generator<void> {
  const layer = 1;
  const lights: THREE.Light[] = [];
  const objects: (THREE.Mesh | THREE.Line | THREE.Sprite)[] = [];
  const visible: typeof objects = [];
  const textures = new Set<THREE.Texture>();
  const lods: THREE.LOD[] = [];
  scene.updateMatrixWorld();
  eye.updateMatrixWorld();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse),
  );
  scene.traverseVisible((object) => {
    if (object instanceof THREE.Light) lights.push(object);
    if (object instanceof THREE.LOD) {
      object.update(eye);
      if (object.autoUpdate) lods.push(object);
    }
    if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Sprite) objects.push(object);
  });
  for (const [i, object] of objects.entries()) {
    if (i % 12 === 0) yield;
    const inView = object instanceof THREE.Sprite ? frustum.intersectsSprite(object) :
      !object.frustumCulled || frustum.intersectsObject(object);
    if (!inView) continue;
    visible.push(object);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      for (const texture of materialTextures(material)) textures.add(texture);
    }
  }
  for (const texture of textures) {
    currentRenderer().initTexture(texture);
    yield;
  }

  const viewport = new THREE.Vector4();
  const scissor = new THREE.Vector4();
  eye.layers.set(layer);

  for (let start = 0; start < visible.length; start += 4) {
    const renderer = currentRenderer();
    renderer.getViewport(viewport);
    renderer.getScissor(scissor);
    const scissorTest = renderer.getScissorTest();
    const batch = visible.slice(start, start + 4);
    const members = [...lights, ...batch];
    const ranges = new Map<THREE.BufferGeometry, { start: number; count: number }>();
    for (const { geometry } of batch) {
      if (ranges.has(geometry)) continue;
      ranges.set(geometry, { ...geometry.drawRange });
      geometry.setDrawRange(0, 0);
    }
    for (const object of members) object.layers.enable(layer);
    for (const lod of lods) lod.autoUpdate = false;
    try {
      // The renderer uploads the arrays and binds the on-screen shader
      // variants without running the destination's vertices or filling pixels.
      renderer.setViewport(0, 0, 1, 1);
      renderer.setScissor(0, 0, 1, 1);
      renderer.setScissorTest(true);
      renderer.render(scene, eye);
    } finally {
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
      for (const [geometry, { start, count }] of ranges) geometry.setDrawRange(start, count);
      for (const object of members) object.layers.disable(layer);
      for (const lod of lods) lod.autoUpdate = true;
    }
    yield;
  }
}

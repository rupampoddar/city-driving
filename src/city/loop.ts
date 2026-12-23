import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";

/**
 * The harbour loop-the-loop: oriented frames sampled along a centreline and laid
 * as overlapping deck boxes, so a wheel ray never falls through a seam.
 *
 * Curvature eases in and out rather than switching on, and the track drifts
 * sideways through the loop so the way down clears the way up. Rails carry the
 * car along with that drift.
 */

const RADIUS = 9;
const WIDTH = 8;
const THICKNESS = 0.5;
const STEP = 1.2;
const RUN_IN = 26;
const RUN_OUT = 26;
const RAIL = 0.35;
const DRIFT = WIDTH + RAIL * 2 + 1;

export function buildLoop(
  scene: THREE.Scene,
  rapier: typeof RAPIER,
  world: RAPIER.World,
  x: number,
  zStart: number,
): void {
  const kappaMax = 1 / RADIUS;
  const ease = RADIUS * 1.6;
  const arc = (Math.PI * 2) / kappaMax - ease;
  const loop = ease * 2 + arc;
  const total = RUN_IN + loop + RUN_OUT;

  const frames: { position: THREE.Vector3; quaternion: THREE.Quaternion }[] = [];
  const position = new THREE.Vector3(x, 0.03, zStart);
  const forward = new THREE.Vector3();
  const up = new THREE.Vector3();
  const right = new THREE.Vector3();
  const back = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  let theta = 0;

  for (let s = 0; s <= total; s += STEP) {
    const along = s - RUN_IN;
    let kappa = 0;
    if (along > 0 && along < ease) kappa = (kappaMax * (1 - Math.cos((Math.PI * along) / ease))) / 2;
    else if (along >= ease && along < ease + arc) kappa = kappaMax;
    else if (along >= ease + arc && along < loop) {
      kappa = (kappaMax * (1 + Math.cos((Math.PI * (along - ease - arc)) / ease))) / 2;
    }
    theta += kappa * STEP;
    const inLoop = along > 0 && along < loop;
    const sideways = inLoop ? (DRIFT / loop) * (1 - Math.cos((2 * Math.PI * along) / loop)) : 0;
    forward.set(sideways, Math.sin(theta), -Math.cos(theta)).normalize();
    up.set(0, Math.cos(theta), Math.sin(theta));
    back.copy(forward).negate();
    right.crossVectors(up, back).normalize();
    up.crossVectors(back, right).normalize();
    basis.makeBasis(right, up, back);
    frames.push({ position: position.clone(), quaternion: new THREE.Quaternion().setFromRotationMatrix(basis) });
    position.addScaledVector(forward, STEP);
  }

  const deck = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    frames.length,
  );
  const body = world.createRigidBody(rapier.RigidBodyDesc.fixed());
  const matrix = new THREE.Matrix4();
  const centre = new THREE.Vector3();
  const scale = new THREE.Vector3(WIDTH, THICKNESS, STEP * 1.4);
  const color = new THREE.Color();
  const rails = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color: 0x3f6f78 }),
    frames.length * 2,
  );
  const railScale = new THREE.Vector3(RAIL, 1.3, STEP * 1.4);
  frames.forEach((f, i) => {
    centre.set(0, -THICKNESS / 2, 0).applyQuaternion(f.quaternion).add(f.position);
    matrix.compose(centre, f.quaternion, scale);
    deck.setMatrixAt(i, matrix);
    deck.setColorAt(i, color.setHex(i % 6 < 3 ? 0xd25a36 : 0xe8dcc6));
    world.createCollider(
      rapier.ColliderDesc.cuboid(WIDTH / 2, THICKNESS / 2, scale.z / 2)
        .setTranslation(centre.x, centre.y, centre.z)
        .setRotation(f.quaternion)
        .setFriction(1),
      body,
    );
    [-1, 1].forEach((side, k) => {
      centre.set(side * (WIDTH / 2 + RAIL / 2), 0.35, 0).applyQuaternion(f.quaternion).add(f.position);
      rails.setMatrixAt(i * 2 + k, matrix.compose(centre, f.quaternion, railScale));
    });
  });
  deck.frustumCulled = false;
  // One continuous surface per side: separate boxes would catch the car at every joint.
  for (const side of [-1, 1]) {
    const vertices: number[] = [];
    const indices: number[] = [];
    frames.forEach((f, i) => {
      for (const height of [-0.3, 1.6]) {
        centre.set((side * WIDTH) / 2, height, 0).applyQuaternion(f.quaternion).add(f.position);
        vertices.push(centre.x, centre.y, centre.z);
      }
      if (i > 0) {
        const k = i * 2;
        indices.push(k - 2, k, k - 1, k - 1, k, k + 1);
      }
    });
    world.createCollider(
      rapier.ColliderDesc.trimesh(
        new Float32Array(vertices),
        new Uint32Array(indices),
        rapier.TriMeshFlags.FIX_INTERNAL_EDGES,
      )
        .setFriction(0)
        .setFrictionCombineRule(rapier.CoefficientCombineRule.Min),
      body,
    );
  }
  rails.frustumCulled = false;
  scene.add(deck, rails);
}

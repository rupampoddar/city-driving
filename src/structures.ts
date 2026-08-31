import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";

/**
 * Gravity-defying structures: a full-size loop and a banked wall of death.
 *
 * Both are built from one primitive: a "ribbon" — oriented frames sampled
 * along a centerline, instanced as overlapping deck boxes. Overlap matters:
 * a wheel raycast through a segment seam would drop the car mid-loop.
 * Colliders are cuboids pinned to a single fixed body per structure, so the
 * broad phase pays for them once at load and never again.
 *
 * The vehicle needs no special support to drive these: suspension rays,
 * contact normals and tyre forces are already body- and contact-frame, and
 * downforce presses toward the surface — very handy inverted.
 */

interface Frame {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

const _basis = new THREE.Matrix4();
const _xAxis = new THREE.Vector3();
const _yAxis = new THREE.Vector3();
const _zAxis = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _identity = new THREE.Quaternion();

/** Build a frame quaternion from a forward vector and a (possibly leaning) up hint. */
function orient(forward: THREE.Vector3, upHint: THREE.Vector3, position: THREE.Vector3): Frame {
  _zAxis.copy(forward).negate().normalize();
  _xAxis.crossVectors(upHint, _zAxis).normalize();
  _yAxis.crossVectors(_zAxis, _xAxis).normalize();
  _basis.makeBasis(_xAxis, _yAxis, _zAxis);
  return { position: position.clone(), quaternion: new THREE.Quaternion().setFromRotationMatrix(_basis) };
}

interface DeckOptions {
  width: number;
  thickness: number;
  /** Centerline sampling spacing; boxes are cut ~35% longer to overlap. */
  step: number;
  color: number;
}

/**
 * Instances the deck and registers one cuboid collider per segment on one
 * fixed body. Frames describe the driving surface; the slab hangs just under
 * it so the top face meets the sampled path.
 */
function buildDeck(
  scene: THREE.Scene,
  rapier: typeof RAPIER,
  world: RAPIER.World,
  frames: Frame[],
  opts: DeckOptions,
): void {
  const { width, thickness, step, color } = opts;
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color, flatShading: true }),
    frames.length,
  );
  const body = world.createRigidBody(rapier.RigidBodyDesc.fixed());
  const hx = width / 2;
  const hy = thickness / 2;
  const depth = step * 1.35;
  _scale.set(width, thickness, depth);

  frames.forEach((f, i) => {
    _pos.set(0, -hy, 0).applyQuaternion(f.quaternion).add(f.position);
    _matrix.compose(_pos, f.quaternion, _scale);
    mesh.setMatrixAt(i, _matrix);
    world.createCollider(
      rapier.ColliderDesc.cuboid(hx, hy, depth / 2)
        .setTranslation(_pos.x, _pos.y, _pos.z)
        .setRotation({
          x: f.quaternion.x,
          y: f.quaternion.y,
          z: f.quaternion.z,
          w: f.quaternion.w,
        })
        .setFriction(1),
      body,
    );
  });
  mesh.instanceMatrix.needsUpdate = true;
  scene.add(mesh);
}

/** Decorative ground-to-deck columns; no colliders. */
function buildStruts(scene: THREE.Scene, frames: Frame[], every: number): void {
  const elevated = frames.filter((f) => f.position.y > 2.5);
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color: 0x59606b, flatShading: true }),
    Math.floor(elevated.length / every) + 1,
  );
  let n = 0;
  for (let i = 0; i < elevated.length; i += every) {
    const p = elevated[i].position;
    _pos.set(p.x, (p.y - 0.5) / 2, p.z);
    _scale.set(0.9, Math.max(p.y - 0.5, 0.1), 0.9);
    _matrix.compose(_pos, _identity, _scale);
    mesh.setMatrixAt(n++, _matrix);
  }
  mesh.count = n;
  scene.add(mesh);
}

/**
 * The loop: a straight run-in, cosine-eased curvature up to 1/R, a full 2π
 * sweep, then the mirrored ease. The symmetric profile guarantees the car
 * returns exactly level at ground height — the exit straight needs no ramp.
 */
function loopFrames(zStart: number, radius: number, ds: number): Frame[] {
  const kappaMax = 1 / radius;
  const ease = radius * 1.6; // each transition's arc length
  const loopArc = (Math.PI * 2) / kappaMax - ease; // constant-curvature length
  const runIn = 40;
  const runOut = 60;
  const total = runIn + ease + loopArc + ease + runOut;

  const frames: Frame[] = [];
  const position = new THREE.Vector3(0, 0, zStart);
  const forward = new THREE.Vector3();
  const upHint = new THREE.Vector3();
  let theta = 0;

  for (let s = 0; s <= total; s += ds) {
    const along = s - runIn;
    let kappa = 0;
    if (along > 0 && along < ease) {
      kappa = (kappaMax * (1 - Math.cos((Math.PI * along) / ease))) / 2;
    } else if (along >= ease && along < ease + loopArc) {
      kappa = kappaMax;
    } else if (along >= ease + loopArc && along < 2 * ease + loopArc) {
      kappa = (kappaMax * (1 + Math.cos((Math.PI * (along - ease - loopArc)) / ease))) / 2;
    }
    theta += kappa * ds;
    // Pitched path in the Z-Y plane: forward -Z, curving up as theta grows.
    forward.set(0, Math.sin(theta), -Math.cos(theta));
    upHint.set(0, Math.cos(theta), Math.sin(theta));
    frames.push(orient(forward, upHint, position));
    position.addScaledVector(forward, ds);
  }
  return frames;
}

/**
 * The wall of death: a climbing entry ramp that meets a constant-height
 * circle whose deck leans `bankDeg` into the centre — a cone frustum standing
 * in the infield. The holding speed is sqrt(g R / tan(π/2 − bank)); 56° at
 * R=26 asks for roughly 70 km/h, which the pad's straight line easily reaches.
 */
function wallFrames(
  cx: number,
  cz: number,
  radius: number,
  bankDeg: number,
  deckY: number,
  ds: number,
): Frame[] {
  const bank = THREE.MathUtils.degToRad(bankDeg);
  const rampPitch = THREE.MathUtils.degToRad(9);
  const rampLen = deckY / Math.sin(rampPitch);
  const rampRun = rampLen * Math.cos(rampPitch);
  const frames: Frame[] = [];

  // Entry ramp: heading +X while climbing, ending at the ring's south point.
  const forward = new THREE.Vector3(1, Math.sin(rampPitch), 0).normalize();
  const position = new THREE.Vector3(cx - rampRun, 0, cz - radius);
  for (let s = 0; s < rampLen - ds; s += ds) {
    frames.push(orient(forward, new THREE.Vector3(0, 1, 0), position));
    position.addScaledVector(forward, ds);
  }

  // Ring: constant height; deck leans toward the centre (CCW travel).
  const steps = Math.ceil((Math.PI * 2 * radius) / ds);
  for (let i = 0; i <= steps; i++) {
    const t = -Math.PI / 2 + (i / steps) * Math.PI * 2;
    const pos = new THREE.Vector3(cx + radius * Math.cos(t), deckY, cz + radius * Math.sin(t));
    const tangent = new THREE.Vector3(-Math.sin(t), 0, Math.cos(t));
    const toCenter = new THREE.Vector3(-Math.cos(t), 0, -Math.sin(t));
    const upHint = new THREE.Vector3(0, Math.cos(bank), 0).addScaledVector(toCenter, Math.sin(bank));
    frames.push(orient(tangent, upHint, pos));
  }
  return frames;
}

/** Adds every structure to the scene and the physics world. */
export function buildStructures(
  scene: THREE.Scene,
  rapier: typeof RAPIER,
  world: RAPIER.World,
): void {
  const ds = 1.3;

  // Loop: on the main line, entry straight starting 40 m before the rise.
  const loop = loopFrames(-370, 13, ds);
  buildDeck(scene, rapier, world, loop, { width: 11, thickness: 0.5, step: ds, color: 0x6f7683 });
  buildStruts(scene, loop, 14);

  // Wall of death: far side of the pad, ramped entry from the infield edge.
  const wall = wallFrames(190, -700, 26, 56, 8, ds);
  buildDeck(scene, rapier, world, wall, { width: 13, thickness: 0.5, step: ds, color: 0x7d6f5f });
  buildStruts(scene, wall, 18);
}

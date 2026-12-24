import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { RIVER, type Street } from "./layout";
import { Batch } from "./geometry";

/**
 * The Central Avenue drawbridge.
 *
 * Two kinematic leaves hinge at the banks. It is never closed to you: raised, the
 * near leaf is a ramp and the far one is somewhere to land.
 */

const DOWN_SECONDS = 22;
const UP_SECONDS = 16;
const MOVE_SECONDS = 4;
const CYCLE = DOWN_SECONDS + UP_SECONDS + MOVE_SECONDS * 2;
const MAX_ANGLE = 0.21; // about 12 degrees
const THICKNESS = 0.9;

const X_AXIS = new THREE.Vector3(1, 0, 0);

interface Leaf {
  body: RAPIER.RigidBody;
  mesh: THREE.Group;
  sign: number;
}

export class Drawbridge {
  private readonly leaves: Leaf[] = [];
  private readonly lamps: THREE.MeshBasicMaterial;
  private readonly quaternion = new THREE.Quaternion();
  private clock = 6;
  private angle = 0;

  constructor(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World, street: Street) {
    const half = street.width / 2;
    const span = (RIVER.z1 - RIVER.z0) / 2;
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });

    for (const [z, dir] of [[RIVER.z0, 1], [RIVER.z1, -1]] as const) {
      const body = world.createRigidBody(
        rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(street.at, 0, z),
      );
      const length = span - 0.05;
      world.createCollider(
        rapier.ColliderDesc.cuboid(half, THICKNESS / 2, length / 2)
          .setTranslation(0, -THICKNESS / 2, (dir * length) / 2)
          .setFriction(1),
        body,
      );
      const batch = new Batch();
      const far = dir * length;
      const lo = Math.min(0, far);
      const hi = Math.max(0, far);
      batch.box(-half, -THICKNESS, lo, half, 0, hi, 0x5d6269, 0x3f6f78);
      for (let k = 1; k < 10; k++) {
        const at = lo + ((hi - lo) * k) / 10;
        batch.flat(-half + 0.6, at - 0.08, half - 0.6, at + 0.08, 0.012, 0x787d84);
      }
      // Hazard stripe at the lip.
      const lip = far - dir * 1.1;
      for (let x = -half; x < half - 0.1; x += 2) {
        batch.flat(x, Math.min(lip, far), x + 1, Math.max(lip, far), 0.02, 0xe0ac3a);
      }
      for (const x of [-half - 0.5, half]) {
        batch.box(x, -THICKNESS, lo, x + 0.5, 1.2, hi, 0x3f6f78);
        world.createCollider(
          rapier.ColliderDesc.cuboid(0.25, 0.8, length / 2).setTranslation(x + 0.25, 0.4, (dir * length) / 2),
          body,
        );
      }
      const mesh = new THREE.Group();
      mesh.add(new THREE.Mesh(batch.build(), material));
      mesh.position.set(street.at, 0, z);
      scene.add(mesh);
      this.leaves.push({ body, mesh, sign: -dir });
    }

    // Bridge towers and warning lamps.
    const towers = new Batch();
    this.lamps = new THREE.MeshBasicMaterial({ color: 0x3a0c08 });
    const lampGeometry = new THREE.SphereGeometry(0.4, 8, 6);
    for (const z of [RIVER.z0 - 3, RIVER.z1 + 3]) {
      for (const side of [-1, 1]) {
        const x = street.at + side * (half + 2.4);
        towers.box(x - 1.6, 0, z - 1.8, x + 1.6, 13, z + 1.8, 0xb8ab95);
        towers.box(x - 2, 13, z - 2.2, x + 2, 14, z + 2.2, 0x3f6f78);
        world.createCollider(rapier.ColliderDesc.cuboid(1.6, 7, 1.8).setTranslation(x, 7, z));
        const lamp = new THREE.Mesh(lampGeometry, this.lamps);
        lamp.position.set(x - side * 1.7, 4.2, z + (z < 0 ? -1.9 : 1.9));
        scene.add(lamp);
      }
    }
    scene.add(new THREE.Mesh(towers.build(), material));
  }

  get raised(): boolean {
    return this.angle > 0.02;
  }

  /** Current cycle clock in seconds (`DOWN_SECONDS = 22`, then raises for `4 + 16 + 4` s). */
  get cycleClock(): number {
    return this.clock;
  }

  /** Seconds until the drawbridge starts raising (0 while raising or already up). */
  get secondsToRaise(): number {
    return this.clock < DOWN_SECONDS ? DOWN_SECONDS - this.clock : 0;
  }

  step(dt: number): void {
    this.clock = (this.clock + dt) % CYCLE;
    const t = this.clock;
    let k = 0;
    if (t > DOWN_SECONDS && t <= DOWN_SECONDS + MOVE_SECONDS) k = (t - DOWN_SECONDS) / MOVE_SECONDS;
    else if (t > DOWN_SECONDS && t <= CYCLE - MOVE_SECONDS) k = 1;
    else if (t > CYCLE - MOVE_SECONDS) k = (CYCLE - t) / MOVE_SECONDS;
    this.angle = MAX_ANGLE * k * k * (3 - 2 * k);
    for (const leaf of this.leaves) {
      this.quaternion.setFromAxisAngle(X_AXIS, leaf.sign * this.angle);
      leaf.body.setNextKinematicRotation(this.quaternion);
    }
  }

  render(seconds: number): void {
    for (const leaf of this.leaves) {
      leaf.mesh.quaternion.setFromAxisAngle(X_AXIS, leaf.sign * this.angle);
    }
    // Lamps start flashing just before the leaves move.
    const warning = this.clock > DOWN_SECONDS - 4;
    this.lamps.color.setHex(warning && Math.floor(seconds * 3) % 2 === 0 ? 0xff4a30 : 0x3a0c08);
  }
}

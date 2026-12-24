import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Everything you can knock over.
 *
 * Each prop is a real rigid body that starts asleep, so a thousand of them cost
 * nothing until you hit one. One instanced mesh per kind, and only awake bodies
 * rewrite their matrix. Anything you have scattered quietly puts itself back once
 * you are far enough away not to see it happen.
 */

export type PropKind =
  | "lamp"
  | "bin"
  | "crate"
  | "hydrant"
  | "bench"
  | "table"
  | "mailbox"
  | "drum";

export interface PropSpawn {
  kind: PropKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface KindSpec {
  mass: number;
  /** Half extents of the box collider; the body origin is its centre. */
  half: [number, number, number];
  geometry: () => THREE.BufferGeometry;
}

const RESTORE_DISTANCE = 170;

/** Collision groups: everything, and everything but the player's car (group 1). */
const SOLID = 0xffffffff;
const SOLID_BUT_FOR_CAR = 0xfffffffe;
/** Far enough, in metres, for any car to have cleared a prop it was sitting on. */
const CLEAR_OF_CAR = 8;

function part(geometry: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.deleteAttribute("uv");
  g.translate(x, y, z);
  const c = new THREE.Color(color);
  const colors = new Float32Array(g.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const tube = (r0: number, r1: number, h: number, n = 7) => new THREE.CylinderGeometry(r0, r1, h, n);

const KINDS: Record<PropKind, KindSpec> = {
  lamp: {
    mass: 55,
    half: [0.12, 3, 0.12],
    // Arm reaches over the street: local -Z is the kerb side.
    geometry: () =>
      mergeGeometries([
        part(tube(0.06, 0.1, 6, 6), 0x3f474e),
        part(box(0.08, 0.08, 1.7), 0x3f474e, 0, 2.95, -0.8),
        part(box(0.3, 0.12, 0.7), 0xf4e7bf, 0, 2.88, -1.5),
        part(box(0.3, 0.5, 0.3), 0x3f474e, 0, -2.75, 0),
      ]),
  },
  bin: {
    mass: 18,
    half: [0.32, 0.5, 0.32],
    geometry: () =>
      mergeGeometries([part(tube(0.32, 0.27, 0.86, 8), 0x3e6b4f, 0, -0.07), part(tube(0.35, 0.35, 0.12, 8), 0x2b3a31, 0, 0.43)]),
  },
  crate: {
    mass: 9,
    half: [0.4, 0.4, 0.4],
    geometry: () =>
      mergeGeometries([part(box(0.8, 0.8, 0.8), 0xc29a64), part(box(0.82, 0.1, 0.82), 0xa67f4c), part(box(0.18, 0.81, 0.81), 0xd9bd8c)]),
  },
  hydrant: {
    mass: 45,
    half: [0.18, 0.42, 0.18],
    geometry: () =>
      mergeGeometries([
        part(tube(0.15, 0.18, 0.7, 8), 0xc23a2b, 0, -0.07),
        part(tube(0.05, 0.17, 0.16, 8), 0xe0dfd8, 0, 0.35),
        part(box(0.5, 0.14, 0.14), 0xe0dfd8, 0, 0.1),
      ]),
  },
  bench: {
    mass: 32,
    half: [0.9, 0.42, 0.3],
    geometry: () =>
      mergeGeometries([
        part(box(1.8, 0.08, 0.5), 0x9b6b43, 0, 0.02),
        part(box(1.8, 0.42, 0.07), 0x9b6b43, 0, 0.24, 0.24),
        part(box(0.1, 0.44, 0.5), 0x33383d, -0.7, -0.2),
        part(box(0.1, 0.44, 0.5), 0x33383d, 0.7, -0.2),
      ]),
  },
  table: {
    mass: 11,
    half: [0.45, 0.38, 0.45],
    geometry: () =>
      mergeGeometries([
        part(tube(0.5, 0.5, 0.05, 9), 0xf0ebe0, 0, 0.35),
        part(tube(0.05, 0.05, 0.7, 5), 0x3a3f45),
        part(tube(0.28, 0.3, 0.05, 7), 0x3a3f45, 0, -0.35),
        part(tube(0.05, 1.25, 0.5, 8), 0xd2553a, 0, 1.75),
        part(tube(0.03, 0.03, 1.4, 5), 0xe6e0d2, 0, 1.05),
      ]),
  },
  mailbox: {
    mass: 40,
    half: [0.3, 0.6, 0.27],
    geometry: () =>
      mergeGeometries([part(box(0.6, 0.95, 0.54), 0x2c5a9c, 0, 0.12), part(box(0.44, 0.24, 0.4), 0x22303f, 0, -0.48), part(box(0.4, 0.05, 0.56), 0xdfe5ec, 0, 0.36)]),
  },
  drum: {
    mass: 24,
    half: [0.29, 0.44, 0.29],
    geometry: () =>
      mergeGeometries([part(tube(0.29, 0.29, 0.88, 9), 0xd97b28), part(tube(0.3, 0.3, 0.16, 9), 0xf0ece2, 0, 0.12)]),
  },
};

interface Prop {
  kind: PropKind;
  index: number;
  body: RAPIER.RigidBody;
  home: THREE.Vector3;
  yaw: number;
  moved: boolean;
}

const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

export class Props {
  /** Pieces knocked from their place this session. */
  toppled = 0;

  private readonly meshes = new Map<PropKind, THREE.InstancedMesh>();
  private readonly byHandle = new Map<number, Prop>();
  private readonly moved = new Set<Prop>();
  /** Props a car got stuck on top of, which it now passes through. */
  private readonly under = new Set<Prop>();
  /** Bodies restored one step ago so Rapier updates their broadphase AABB before sleeping. */
  private readonly toSleep = new Set<Prop>();
  private readonly dirty = new Set<PropKind>();

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
    spawns: PropSpawn[],
  ) {
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    for (const kind of Object.keys(KINDS) as PropKind[]) {
      const spec = KINDS[kind];
      const mine = spawns.filter((s) => s.kind === kind);
      if (mine.length === 0) continue;
      const mesh = new THREE.InstancedMesh(spec.geometry(), material, mine.length);
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(mesh);
      this.meshes.set(kind, mesh);

      mine.forEach((spawn, index) => {
        const home = new THREE.Vector3(spawn.x, spawn.y + spec.half[1] + 0.005, spawn.z);
        _quaternion.setFromAxisAngle(Y_AXIS, spawn.yaw);
        const body = world.createRigidBody(
          rapier.RigidBodyDesc.dynamic()
            .setTranslation(home.x, home.y, home.z)
            .setRotation(_quaternion)
            .setAngularDamping(0.6)
            .setLinearDamping(0.15)
            .setSleeping(true),
        );
        world.createCollider(
          rapier.ColliderDesc.cuboid(...spec.half).setMass(spec.mass).setFriction(0.55).setRestitution(0.25),
          body,
        );
        const prop: Prop = { kind, index, body, home, yaw: spawn.yaw, moved: false };
        this.byHandle.set(body.handle, prop);
        mesh.setMatrixAt(index, _matrix.compose(home, _quaternion, _one));
      });
    }
  }

  /** After the world step: follow whatever is awake. Returns how many were newly hit. */
  step(player: THREE.Vector3): number {
    for (const prop of this.toSleep) {
      prop.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      prop.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      prop.body.sleep();
    }
    this.toSleep.clear();
    let fresh = 0;
    this.world.forEachActiveRigidBody((body) => {
      const prop = this.byHandle.get(body.handle);
      if (!prop) return;
      const t = body.translation();
      const r = body.rotation();
      _position.set(t.x, t.y, t.z);
      this.meshes.get(prop.kind)!.setMatrixAt(
        prop.index,
        _matrix.compose(_position, _quaternion.set(r.x, r.y, r.z, r.w), _one),
      );
      this.dirty.add(prop.kind);
      if (!prop.moved && _position.distanceToSquared(prop.home) > 0.06) {
        prop.moved = true;
        this.moved.add(prop);
        this.toppled++;
        fresh++;
      }
    });
    for (const prop of this.moved) {
      const t = prop.body.translation();
      const far = Math.hypot(t.x - player.x, t.z - player.z) > RESTORE_DISTANCE;
      if (far && prop.home.distanceTo(player) > RESTORE_DISTANCE) this.restore(prop);
    }
    for (const prop of this.under) {
      const t = prop.body.translation();
      if (Math.hypot(t.x - player.x, t.z - player.z) > CLEAR_OF_CAR) this.solidify(prop);
    }
    return fresh;
  }

  /** Drops a car back on its wheels when it is sitting on a table or a crate. */
  slipOutFromUnder(car: RAPIER.Collider): void {
    this.world.contactPairsWith(car, (other) => {
      const prop = this.byHandle.get(other.parent()?.handle ?? -1);
      if (!prop || this.under.has(prop)) return;
      this.world.contactPair(car, other, (manifold, flipped) => {
        const up = manifold.normal().y * (flipped ? 1 : -1);
        if (manifold.numSolverContacts() > 0 && up > 0.5) this.under.add(prop);
      });
    });
    for (const prop of this.under) prop.body.collider(0).setCollisionGroups(SOLID_BUT_FOR_CAR);
  }

  private solidify(prop: Prop): void {
    prop.body.collider(0).setCollisionGroups(SOLID);
    this.under.delete(prop);
  }

  /** Uploads changed matrices; called once per rendered frame. */
  render(): void {
    for (const kind of this.dirty) this.meshes.get(kind)!.instanceMatrix.needsUpdate = true;
    this.dirty.clear();
  }

  private restore(prop: Prop): void {
    if (this.under.has(prop)) this.solidify(prop);
    _quaternion.setFromAxisAngle(Y_AXIS, prop.yaw);
    // Wake for one step so Rapier updates the broadphase AABB at `home`, then sleep on the next step.
    prop.body.setTranslation(prop.home, true);
    prop.body.setRotation(_quaternion, true);
    prop.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
    prop.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
    this.toSleep.add(prop);
    prop.moved = false;
    this.moved.delete(prop);
    this.meshes.get(prop.kind)!.setMatrixAt(prop.index, _matrix.compose(prop.home, _quaternion, _one));
    this.dirty.add(prop.kind);
  }
}

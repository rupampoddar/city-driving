import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { NIGHT_UNIFORM, RAIN_UNIFORM } from "./geometry";

/**
 * Everything you can knock over.
 *
 * Each prop is a real rigid body that starts asleep, so a thousand of them cost
 * nothing until you hit one. Only awake bodies rewrite their matrix. There is one
 * instanced mesh per kind, refilled every frame with just the pieces that are near
 * and in view, so the number of props in the city doesn't decide what a frame costs.
 * Anything you have scattered quietly puts itself back once you are far enough away
 * not to see it happen.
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

/** How far away small props and street lamps are drawn, in metres. */
const DRAW_DISTANCE = 210;
const LAMP_DRAW_DISTANCE = 340;
/** Props grow from nothing over this last share of the distance, so none pops up. */
const GROW_IN = 0.18;
/** Roomy enough for the largest prop lying in any direction. */
const CULL_RADIUS = 3.6;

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

/** Every prop of one kind, and the mesh that shows those worth drawing. */
interface Pool {
  mesh: THREE.InstancedMesh;
  /** All transforms, 16 numbers each. The mesh gets a copy of the visible ones. */
  matrices: Float32Array;
  count: number;
  distance: number;
  /** Half the standing height, to keep a shrunken prop on the ground. */
  halfHeight: number;
}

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
const _poolQuat = new THREE.Quaternion();
const _poolNormal = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _lampScale = new THREE.Vector3(1, 1, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _frustum = new THREE.Frustum();
const _viewProjection = new THREE.Matrix4();

let lampPoolTexture: THREE.Texture | null = null;
function getLampPoolTexture(): THREE.Texture {
  if (lampPoolTexture) return lampPoolTexture;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, 2, half, half, half);
  g.addColorStop(0, "rgba(255, 224, 152, 0.92)");
  g.addColorStop(0.28, "rgba(255, 206, 126, 0.56)");
  g.addColorStop(0.62, "rgba(255, 186, 98, 0.18)");
  g.addColorStop(1, "rgba(255, 170, 80, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  lampPoolTexture = new THREE.CanvasTexture(canvas);
  lampPoolTexture.colorSpace = THREE.SRGBColorSpace;
  return lampPoolTexture;
}

export class Props {
  /** Pieces knocked from their place this session. */
  toppled = 0;

  private readonly pools = new Map<PropKind, Pool>();
  private readonly byHandle = new Map<number, Prop>();
  private readonly moved = new Set<Prop>();
  /** Props a car got stuck on top of, which it now passes through. */
  private readonly under = new Set<Prop>();
  /** Bodies restored one step ago so Rapier updates their broadphase AABB before sleeping. */
  private readonly toSleep = new Set<Prop>();
  /** Nighttime street-lamp emissive bulbs and warm road light pools (0 draw calls by day). */
  private lampBulbs: THREE.InstancedMesh | null = null;
  private lampPools: THREE.InstancedMesh | null = null;
  private lampBulbMat: THREE.MeshBasicMaterial | null = null;
  private lampPoolMat: THREE.MeshBasicMaterial | null = null;
  private lampBulbMatrices: Float32Array | null = null;
  private lampPoolMatrices: Float32Array | null = null;
  private lampProps: Prop[] = [];

  constructor(private readonly world: RAPIER.World) {}

  *build(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    spawns: PropSpawn[],
    groundAt?: (x: number, z: number) => number,
  ): Generator<void> {
    const { world } = this;
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    for (const kind of Object.keys(KINDS) as PropKind[]) {
      const spec = KINDS[kind];
      const mine = spawns.filter((s) => s.kind === kind);
      if (mine.length === 0) continue;
      const mesh = new THREE.InstancedMesh(spec.geometry(), material, mine.length);
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(mesh);
      const pool: Pool = {
        mesh,
        matrices: new Float32Array(mine.length * 16),
        count: mine.length,
        distance: kind === "lamp" ? LAMP_DRAW_DISTANCE : DRAW_DISTANCE,
        halfHeight: spec.half[1],
      };
      this.pools.set(kind, pool);

      if (kind === "lamp") {
        this.lampBulbMat = new THREE.MeshBasicMaterial({
          color: 0xffe4a8,
          transparent: true,
          opacity: 0,
        });
        const bulbGeo = new THREE.BoxGeometry(0.36, 0.16, 0.78);
        this.lampBulbs = new THREE.InstancedMesh(bulbGeo, this.lampBulbMat, mine.length);
        this.lampBulbs.frustumCulled = false;
        this.lampBulbs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.lampBulbs.visible = false;
        scene.add(this.lampBulbs);

        this.lampPoolMat = new THREE.MeshBasicMaterial({
          map: getLampPoolTexture(),
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          opacity: 0,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        });
        const poolGeo = new THREE.PlaneGeometry(19, 19).rotateX(-Math.PI / 2);
        this.lampPools = new THREE.InstancedMesh(poolGeo, this.lampPoolMat, mine.length);
        this.lampPools.frustumCulled = false;
        this.lampPools.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.lampPools.renderOrder = 2;
        this.lampPools.visible = false;
        scene.add(this.lampPools);

        this.lampBulbMatrices = new Float32Array(mine.length * 16);
        this.lampPoolMatrices = new Float32Array(mine.length * 16);
        this.lampProps = new Array(mine.length);
      }

      for (const [index, spawn] of mine.entries()) {
        if (index % 32 === 0) yield;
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
        _matrix.compose(home, _quaternion, _one).toArray(pool.matrices, index * 16);

        if (kind === "lamp" && this.lampBulbMatrices && this.lampPoolMatrices) {
          this.lampProps[index] = prop;
          // Arm overhangs local -Z by 1.5 m; bulb sits under arm, pool projects onto road ~2.3 m out.
          const sinY = Math.sin(spawn.yaw);
          const cosY = Math.cos(spawn.yaw);
          const bx = spawn.x - sinY * 1.5;
          const bz = spawn.z - cosY * 1.5;
          _position.set(bx, home.y + 2.84, bz);
          _matrix.compose(_position, _quaternion, _one).toArray(this.lampBulbMatrices, index * 16);

          const px = spawn.x - sinY * 3.8;
          const pz = spawn.z - cosY * 3.8;
          if (groundAt) {
            const c = groundAt(px, pz);
            const h = 4.0;
            const hx0 = groundAt(px - h, pz);
            const hx1 = groundAt(px + h, pz);
            const hz0 = groundAt(px, pz - h);
            const hz1 = groundAt(px, pz + h);
            _poolNormal.set((hx0 - hx1) / (2 * h), 1, (hz0 - hz1) / (2 * h)).normalize();
            _poolQuat.setFromUnitVectors(Y_AXIS, _poolNormal);
            // Extra slight lift on curved slopes so the road never slices through the pool.
            const curvature = Math.max(0, (hx0 + hx1 + hz0 + hz1) * 0.25 - c);
            _position.set(px, c + 0.14 + Math.min(0.28, curvature), pz);
          } else {
            _poolQuat.copy(_quaternion);
            _position.set(px, spawn.y + 0.12, pz);
          }
          _matrix.compose(_position, _poolQuat, _lampScale).toArray(this.lampPoolMatrices, index * 16);
        }
      }
    }
  }

  /** After the world step: follow whatever is awake. Returns how many were newly hit (total and near player). */
  step(player: THREE.Vector3): { fresh: number; nearPlayer: number } {
    for (const prop of this.toSleep) {
      prop.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      prop.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      prop.body.sleep();
    }
    this.toSleep.clear();
    let fresh = 0;
    let nearPlayer = 0;
    this.world.forEachActiveRigidBody((body) => {
      const prop = this.byHandle.get(body.handle);
      if (!prop) return;
      const t = body.translation();
      const r = body.rotation();
      _position.set(t.x, t.y, t.z);
      this.setMatrix(prop, _position, _quaternion.set(r.x, r.y, r.z, r.w));
      if (!prop.moved && _position.distanceToSquared(prop.home) > 0.06) {
        prop.moved = true;
        this.moved.add(prop);
        this.toppled++;
        fresh++;
        if (_position.distanceToSquared(player) < 9.5 * 9.5) nearPlayer++;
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
    return { fresh, nearPlayer };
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

  private setMatrix(prop: Prop, position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    _matrix.compose(position, quaternion, _one).toArray(this.pools.get(prop.kind)!.matrices, prop.index * 16);
  }

  /** Picks what to draw this frame; call once the camera is in place. */
  render(camera: THREE.PerspectiveCamera): void {
    camera.updateMatrixWorld();
    _viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // The far plane is left out: the draw distance is much shorter.
    const planes = _frustum.setFromProjectionMatrix(_viewProjection, camera.coordinateSystem).planes;
    const { x: cx, y: cy, z: cz } = camera.position;
    for (const { mesh, matrices, count, distance, halfHeight } of this.pools.values()) {
      const out = mesh.instanceMatrix.array as Float32Array;
      const limit = distance * distance;
      const full = distance * (1 - GROW_IN);
      let shown = 0;
      for (let i = 0; i < count; i++) {
        const o = i * 16;
        const x = matrices[o + 12];
        const y = matrices[o + 13];
        const z = matrices[o + 14];
        const d2 = (x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2;
        if (d2 > limit) continue;
        let inside = true;
        for (let k = 0; k < 4 && inside; k++) {
          const { normal, constant } = planes[k];
          inside = normal.x * x + normal.y * y + normal.z * z + constant > -CULL_RADIUS;
        }
        if (!inside) continue;
        const to = shown++ * 16;
        for (let k = 0; k < 16; k++) out[to + k] = matrices[o + k];
        if (d2 > full * full) {
          const scale = (distance - Math.sqrt(d2)) / (distance - full);
          for (let k = 0; k < 11; k++) out[to + k] *= scale;
          out[to + 13] -= halfHeight * (1 - scale);
        }
      }
      mesh.count = shown;
      mesh.visible = shown > 0;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, shown * 16);
      if (shown > 0) mesh.instanceMatrix.needsUpdate = true;
    }

    // --- Street lamp glow & warm road light pools (only at dusk/night) -----
    if (this.lampBulbs && this.lampPools && this.lampBulbMat && this.lampPoolMat && this.lampBulbMatrices && this.lampPoolMatrices) {
      const nightAmt = NIGHT_UNIFORM.value;
      if (nightAmt < 0.08) {
        this.lampBulbs.visible = false;
        this.lampPools.visible = false;
        this.lampBulbs.count = 0;
        this.lampPools.count = 0;
        return;
      }
      const glow = THREE.MathUtils.smoothstep(nightAmt, 0.08, 0.72);
      this.lampBulbMat.opacity = glow;
      this.lampPoolMat.opacity = glow * (RAIN_UNIFORM.value > 0.5 ? 0.68 : 0.60);

      const lampPool = this.pools.get("lamp")!;
      const limit = LAMP_DRAW_DISTANCE * LAMP_DRAW_DISTANCE;
      const poolLimit = 220 * 220;
      const bulbOut = this.lampBulbs.instanceMatrix.array as Float32Array;
      const poolOut = this.lampPools.instanceMatrix.array as Float32Array;
      let bulbsShown = 0;
      let poolsShown = 0;

      for (let i = 0; i < lampPool.count; i++) {
        if (this.lampProps[i]?.moved) continue;
        const o = i * 16;
        const x = this.lampBulbMatrices[o + 12];
        const y = this.lampBulbMatrices[o + 13];
        const z = this.lampBulbMatrices[o + 14];
        const d2 = (x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2;
        if (d2 > limit) continue;
        let inside = true;
        for (let k = 0; k < 4 && inside; k++) {
          const { normal, constant } = planes[k];
          inside = normal.x * x + normal.y * y + normal.z * z + constant > -9.5;
        }
        if (!inside) continue;

        const bTo = bulbsShown++ * 16;
        for (let k = 0; k < 16; k++) bulbOut[bTo + k] = this.lampBulbMatrices[o + k];

        if (d2 < poolLimit) {
          const pTo = poolsShown++ * 16;
          for (let k = 0; k < 16; k++) poolOut[pTo + k] = this.lampPoolMatrices[o + k];
        }
      }

      this.lampBulbs.count = bulbsShown;
      this.lampBulbs.visible = bulbsShown > 0;
      this.lampBulbs.instanceMatrix.clearUpdateRanges();
      this.lampBulbs.instanceMatrix.addUpdateRange(0, bulbsShown * 16);
      if (bulbsShown > 0) this.lampBulbs.instanceMatrix.needsUpdate = true;

      this.lampPools.count = poolsShown;
      this.lampPools.visible = poolsShown > 0;
      this.lampPools.instanceMatrix.clearUpdateRanges();
      this.lampPools.instanceMatrix.addUpdateRange(0, poolsShown * 16);
      if (poolsShown > 0) this.lampPools.instanceMatrix.needsUpdate = true;
    }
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
    this.setMatrix(prop, prop.home, _quaternion);
  }
}

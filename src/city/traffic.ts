import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { EDGES, NODES, clamp, makeRandom, type Edge, type Node } from "./layout";
import { NIGHT_UNIFORM, RAIN_UNIFORM } from "./geometry";
import { makeHeadlightTexture } from "../weather";
import {
  STRETCHES,
  exitAt,
  roadAt,
  roadWithin,
  type Junction,
  type RoadSpot,
  type Stretch,
} from "./roads";

/**
 * Traffic: a fixed pool of cars kept in a ring around the player.
 *
 * On its lane a car is a kinematic body following a curve, which is cheap and
 * never wrong. The instant you are about to touch one it becomes an ordinary
 * dynamic body carrying its own momentum, so shunting a taxi feels like hitting
 * a taxi rather than a wall. Wrecks are recycled once out of sight.
 */

const COUNT = 44;
const SPAWN_MIN = 110;
const SPAWN_MAX = 260;
const RECYCLE = 300;
/** Out on the open roads you can see further, so cars come and go further off. */
const OPEN_SPAWN_MIN = 190;
const OPEN_SPAWN_MAX = 320;
const OPEN_RECYCLE = 370;
/** Most cars on the curved roads at once, and how far apart they are put down. */
const OPEN_COUNT = 20;
const OPEN_GAP = 32;
/** Cars with nowhere to be wait here. */
const PARKED = 1e4;
const SIGNAL_CYCLE = 22;
const GREEN = 9;
const YELLOW = 1.8;

type Phase = "green" | "yellow" | "red";

interface ModelSpec {
  half: [number, number, number];
  /**
   * What it weighs in a crash, well under the real figure. A light car takes the
   * hit and goes spinning off; a real one would stop you dead.
   */
  mass: number;
  share: number;
  speed: number;
  colors: number[];
  geometry: () => THREE.BufferGeometry;
}

function part(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.deleteAttribute("uv");
  g.translate(x, y, z);
  const c = new THREE.Color(color);
  const colors = new Float32Array(g.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

/** Wheels (with alloy hubs), bumpers, grilles and lamps every traffic model shares. `y` 0 is the road. */
function running(halfWidth: number, halfLength: number, axle: number): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const wheel = new THREE.CylinderGeometry(0.34, 0.34, 0.22, 9).rotateZ(Math.PI / 2).toNonIndexed();
      wheel.deleteAttribute("uv");
      wheel.translate(sx * (halfWidth - 0.07), 0.34, sz * axle);
      const colors = new Float32Array(wheel.getAttribute("position").count * 3).fill(0.015);
      wheel.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      parts.push(wheel);

      const hub = new THREE.CylinderGeometry(0.19, 0.19, 0.24, 7).rotateZ(Math.PI / 2).toNonIndexed();
      hub.deleteAttribute("uv");
      hub.translate(sx * (halfWidth - 0.07), 0.34, sz * axle);
      const hubCol = new Float32Array(hub.getAttribute("position").count * 3).fill(0.56);
      hub.setAttribute("color", new THREE.BufferAttribute(hubCol, 3));
      parts.push(hub);
    }
    parts.push(part(0.36, 0.15, 0.06, sx * (halfWidth - 0.32), 0.66, -halfLength - 0.01, 0xfff4cf));
    parts.push(part(0.38, 0.15, 0.06, sx * (halfWidth - 0.32), 0.72, halfLength + 0.01, 0x9c1712));
  }
  // Dark front/rear bumpers & front grille
  parts.push(part(halfWidth * 1.98, 0.18, 0.18, 0, 0.36, -halfLength + 0.04, 0x1e2228));
  parts.push(part(halfWidth * 1.98, 0.18, 0.18, 0, 0.36, halfLength - 0.04, 0x1e2228));
  parts.push(part(halfWidth * 1.05, 0.18, 0.06, 0, 0.64, -halfLength - 0.01, 0x181c22));
  return parts;
}

const GLASS = 0x182a38;
const MODELS: Record<"car" | "taxi" | "van" | "bus", ModelSpec> = {
  car: {
    half: [0.9, 0.68, 2.15],
    mass: 230,
    share: 0.58,
    speed: 12.5,
    colors: [0xd8d9d6, 0x262b32, 0x8f979e, 0xa82e27, 0x2d5385, 0x3b6854, 0xc9b48a, 0xe5e2da],
    geometry: () =>
      mergeGeometries([
        part(1.76, 0.52, 4.3, 0, 0.62, 0, 0xffffff),
        part(1.70, 0.12, 1.32, 0, 0.90, -1.35, 0xffffff),
        part(1.48, 0.46, 2.08, 0, 1.12, 0.2, GLASS),
        part(1.42, 0.07, 1.72, 0, 1.37, 0.25, 0xffffff),
        part(1.52, 0.44, 0.11, 0, 1.12, 0.18, 0x1d2128), // B-pillar
        part(0.14, 0.1, 0.1, -0.93, 0.95, -0.45, 0x22262d), // mirrors
        part(0.14, 0.1, 0.1, 0.93, 0.95, -0.45, 0x22262d),
        ...running(0.88, 2.15, 1.32),
      ]),
  },
  taxi: {
    half: [0.9, 0.7, 2.2],
    mass: 250,
    share: 0.2,
    speed: 14,
    colors: [0xe9a820],
    geometry: () =>
      mergeGeometries([
        part(1.78, 0.54, 4.4, 0, 0.63, 0, 0xffffff),
        part(1.72, 0.12, 1.36, 0, 0.91, -1.38, 0xffffff),
        part(1.50, 0.48, 2.18, 0, 1.15, 0.2, GLASS),
        part(1.44, 0.07, 1.82, 0, 1.41, 0.25, 0xffffff),
        part(1.54, 0.46, 0.11, 0, 1.15, 0.18, 0x1d2128),
        part(0.7, 0.2, 0.26, 0, 1.54, 0.1, 0xfff3c4),
        part(1.8, 0.12, 4.0, 0, 0.62, 0, 0x202225),
        part(0.14, 0.1, 0.1, -0.94, 0.97, -0.46, 0x22262d),
        part(0.14, 0.1, 0.1, 0.94, 0.97, -0.46, 0x22262d),
        ...running(0.89, 2.2, 1.36),
      ]),
  },
  van: {
    half: [1, 1.1, 2.6],
    mass: 420,
    share: 0.14,
    speed: 11.5,
    colors: [0xe8e6df, 0x5a7d8c, 0xb05a3c, 0x6e6a5e],
    geometry: () =>
      mergeGeometries([
        part(1.96, 1.65, 3.7, 0, 1.24, 0.72, 0xffffff),
        part(1.9, 0.75, 1.5, 0, 0.78, -1.85, 0xffffff),
        part(1.7, 0.68, 0.5, 0, 1.45, -1.3, GLASS),
        ...running(0.98, 2.6, 1.65),
      ]),
  },
  bus: {
    half: [1.25, 1.5, 5.2],
    mass: 2600,
    share: 0.08,
    speed: 10,
    colors: [0xb8352a, 0x2f6d6a],
    geometry: () =>
      mergeGeometries([
        part(2.5, 2.4, 10.4, 0, 1.62, 0, 0xffffff),
        part(2.54, 0.86, 9.6, 0, 2.06, 0.1, GLASS),
        part(2.2, 1.1, 0.08, 0, 1.9, -5.2, GLASS),
        part(1.7, 0.3, 0.1, 0, 2.62, -5.22, 0xf0c04a),
        ...running(1.24, 5.2, 3.4),
      ]),
  },
};
type ModelName = keyof typeof MODELS;

/** One stretch of curved road, driven one way. */
interface Run {
  stretch: Stretch;
  way: 1 | -1;
  /** Metres along the road where this leg starts and ends. */
  from: number;
  to: number;
  /** Set when others go first at the far end. */
  giveWay: boolean;
}

interface Leg {
  p0: THREE.Vector2;
  p1: THREE.Vector2;
  p2: THREE.Vector2;
  length: number;
  /** Set on street legs: where it is headed, so it can obey the signal. */
  to: Node | null;
  /** The old street it is on or turning into; null when that is a curved road. */
  edge: Edge | null;
  /** The curved road it is on. */
  run?: Run;
  /** On a turn, the curved road it is turning into. */
  next?: Run;
}

interface Car {
  model: ModelName;
  slot: number;
  body: RAPIER.RigidBody;
  leg: Leg;
  /** Lane offset from the centreline. */
  lane: number;
  s: number;
  speed: number;
  cruise: number;
  loose: boolean;
  waiting: number;
  honked: number;
  /** Lateral pull-over toward the right kerb when an emergency vehicle approaches. */
  yieldOffset: number;
  position: THREE.Vector3;
  heading: THREE.Vector2;
  /** Nose-up angle on a slope. */
  pitch: number;
  /** When to look for somewhere to be again, after finding nowhere. */
  retry: number;
}

const _matrix = new THREE.Matrix4();
const _quaternion = new THREE.Quaternion();
const _position = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _color = new THREE.Color();
const _point = new THREE.Vector2();
const _tangent = new THREE.Vector2();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);
const _pitch = new THREE.Quaternion();
const _spot: RoadSpot = { x: 0, y: 0, z: 0, dx: 0, dz: 0 };
const _local = new THREE.Vector3();

export interface PlayerProbe {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  heading: THREE.Vector3;
  /** Half-width and half-length of the car you are in. */
  reach: readonly [number, number];
}

export interface TrafficObstacle {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly heading: THREE.Vector2;
  readonly reach: readonly [number, number];
  readonly early: boolean;
  /** True for a stationary kerb-lane roadworks zone so outer-lane traffic merges left around it. */
  readonly roadblock?: boolean;
}

export class Traffic {
  readonly cars: Car[] = [];
  /** Fired when a car sounds its horn, with the distance to the player. */
  onHonk: (distance: number) => void = () => {};

  private readonly random = makeRandom(99);
  private readonly meshes = new Map<ModelName, THREE.InstancedMesh>();
  private readonly shadows: THREE.InstancedMesh;
  private readonly headLamps: THREE.InstancedMesh;
  private readonly tailLamps: THREE.InstancedMesh;
  private readonly headPools: THREE.InstancedMesh;
  private readonly headPoolMat: THREE.MeshBasicMaterial;
  private readonly signalHeads: { node: Node; ns: number; ew: number }[] = [];
  private readonly lampsNs: THREE.InstancedMesh;
  private readonly lampsEw: THREE.InstancedMesh;
  private clock = 0;
  private lastPhase = "";
  /** Streets and stretches close enough to put a car on, and where that was worked out. */
  private nearby: (Edge | Stretch)[] = [];
  private readonly nearbyAt = new THREE.Vector2(1e9, 0);

  constructor(
    scene: THREE.Scene,
    private readonly rapier: typeof RAPIER,
    world: RAPIER.World,
    private readonly groundAt: (x: number, z: number) => number,
  ) {
    const material = new THREE.MeshPhongMaterial({
      vertexColors: true,
      shininess: 68,
      specular: new THREE.Color(0x4b5663),
    });
    const names = Object.keys(MODELS) as ModelName[];
    let made = 0;
    names.forEach((model, m) => {
      const spec = MODELS[model];
      const count = m === names.length - 1 ? COUNT - made : Math.round(COUNT * spec.share);
      const mesh = new THREE.InstancedMesh(spec.geometry(), material, count);
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(mesh);
      this.meshes.set(model, mesh);
      for (let slot = 0; slot < count; slot++) {
        const body = world.createRigidBody(
          rapier.RigidBodyDesc.kinematicPositionBased()
            .setTranslation(0, -50 - made * 5, 0)
            .setLinearDamping(0.35)
            .setAngularDamping(1.2),
        );
        world.createCollider(
          rapier.ColliderDesc.cuboid(...spec.half)
            .setTranslation(0, spec.half[1] + 0.02, 0)
            .setMass(spec.mass)
            // Low on purpose: a shunted car should skate off, not anchor you.
            .setFriction(0.22)
            .setFrictionCombineRule(rapier.CoefficientCombineRule.Min)
            .setRestitution(0.12),
          body,
        );
        mesh.setColorAt(slot, _color.setHex(spec.colors[Math.floor(this.random() * spec.colors.length)]));
        this.cars.push({
          model,
          slot,
          body,
          leg: null as unknown as Leg,
          lane: 4,
          s: 0,
          speed: 0,
          cruise: spec.speed,
          loose: false,
          waiting: 0,
          honked: 0,
          yieldOffset: 0,
          position: new THREE.Vector3(0, -50, 0),
          heading: new THREE.Vector2(0, -1),
          pitch: 0,
          retry: 0,
        });
        made++;
      }
    });

    this.shadows = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, opacity: 0.5, polygonOffset: true, polygonOffsetFactor: -3 }),
      COUNT,
    );
    this.shadows.frustumCulled = false;
    this.shadows.renderOrder = -1;
    scene.add(this.shadows);

    // Night/rain traffic headlights, red taillights & road headlight pools (0 draw calls on clear day).
    const lampGeo = new THREE.BoxGeometry(0.38, 0.17, 0.08);
    this.headLamps = new THREE.InstancedMesh(
      lampGeo,
      new THREE.MeshBasicMaterial({ color: 0xfff4d2 }),
      COUNT * 2,
    );
    this.headLamps.frustumCulled = false;
    this.headLamps.visible = false;
    scene.add(this.headLamps);

    this.tailLamps = new THREE.InstancedMesh(
      lampGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      COUNT * 2,
    );
    this.tailLamps.frustumCulled = false;
    this.tailLamps.visible = false;
    scene.add(this.tailLamps);

    const poolGeo = new THREE.PlaneGeometry(9.0, 16).rotateX(-Math.PI / 2);
    poolGeo.translate(0, 0, -8.8);
    this.headPoolMat = new THREE.MeshBasicMaterial({
      map: makeHeadlightTexture(),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.45,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.headPools = new THREE.InstancedMesh(poolGeo, this.headPoolMat, COUNT);
    this.headPools.frustumCulled = false;
    this.headPools.renderOrder = 2;
    this.headPools.visible = false;
    scene.add(this.headPools);

    // Signals: a dark housing over each junction, and a lamp pair per axis.
    const nodes = NODES.filter((n) => n.signal);
    const housing = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.62, 1.05, 0.62),
      new THREE.MeshLambertMaterial({ color: 0x23272b }),
      nodes.length,
    );
    const lampMaterial = new THREE.MeshBasicMaterial();
    const nsLamp = mergeGeometries([
      new THREE.BoxGeometry(0.42, 0.6, 0.04).translate(0, 0, 0.32),
      new THREE.BoxGeometry(0.42, 0.6, 0.04).translate(0, 0, -0.32),
    ]);
    this.lampsNs = new THREE.InstancedMesh(nsLamp, lampMaterial, nodes.length);
    this.lampsEw = new THREE.InstancedMesh(nsLamp.clone().rotateY(Math.PI / 2), lampMaterial, nodes.length);
    nodes.forEach((node, i) => {
      _matrix.makeTranslation(node.x, 6.3, node.z);
      housing.setMatrixAt(i, _matrix);
      this.lampsNs.setMatrixAt(i, _matrix);
      this.lampsEw.setMatrixAt(i, _matrix);
      this.signalHeads.push({ node, ns: 0, ew: 0 });
    });
    for (const mesh of [housing, this.lampsNs, this.lampsEw]) {
      mesh.frustumCulled = false;
      scene.add(mesh);
    }
    this.paintSignals();
  }

  /** Places every car around the player; used at start and after a respawn. */
  populate(player: THREE.Vector3): void {
    for (const car of this.cars) if (!this.place(car, player, 45)) this.park(car);
  }

  /** Moves traffic off a spot the player is about to be put down on. */
  clear(at: THREE.Vector3, radius: number): void {
    for (const car of this.cars) {
      const close = Math.hypot(car.position.x - at.x, car.position.z - at.z) < radius;
      if (close && !this.place(car, at, 60)) this.park(car);
    }
  }

  /** True when no traffic car sits within `radius` (plus its own half-length) of (x, z). */
  isClear(x: number, z: number, radius: number): boolean {
    for (const car of this.cars) {
      const margin = radius + MODELS[car.model].half[2];
      if (Math.hypot(car.position.x - x, car.position.z - z) < margin) return false;
    }
    return true;
  }

  /** Closest clear gap ahead of a moving vehicle in its corridor, or Infinity if clear. */
  aheadGap(
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    halfW: number,
    halfL: number,
    look: number,
  ): number {
    let gap = Infinity;
    for (const car of this.cars) {
      const dx = car.position.x - x;
      const dz = car.position.z - z;
      const ahead = dx * dirX + dz * dirZ;
      if (ahead <= -halfL || ahead > look + halfL + 6) continue;
      const side = Math.abs(dx * -dirZ + dz * dirX);
      const spec = MODELS[car.model];
      const dot = Math.abs(dirX * car.heading.x + dirZ * car.heading.y);
      const cross = Math.abs(dirX * car.heading.y - dirZ * car.heading.x);
      const projW = spec.half[0] * dot + spec.half[2] * cross;
      const projL = spec.half[2] * dot + spec.half[0] * cross;
      if (side > halfW + projW + 0.35) continue;
      const free = ahead - halfL - projL;
      if (free < gap) gap = free;
    }
    return gap;
  }

  /** True when a same-direction traffic car sits in or yielding beside the corridor. */
  hasSameLaneTraffic(
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    halfW: number,
    halfL: number,
    back: number,
    look: number,
  ): boolean {
    for (const car of this.cars) {
      if (car.loose) continue;
      if (dirX * car.heading.x + dirZ * car.heading.y < 0.5) continue;
      const dx = car.position.x - x;
      const dz = car.position.z - z;
      const ahead = dx * dirX + dz * dirZ;
      const spec = MODELS[car.model];
      if (ahead < -(halfL + spec.half[2] + back) || ahead > look + halfL + spec.half[2]) continue;
      const right = dx * -dirZ + dz * dirX;
      if (right > -(halfW + spec.half[0] + 0.6) && right < halfW + spec.half[0] + 3.4) return true;
    }
    return false;
  }

  step(
    dt: number,
    player: PlayerProbe,
    extra: TrafficObstacle | null = null,
    rivals: readonly PlayerProbe[] = [],
  ): number {
    this.clock += dt;
    this.paintSignals();
    let playerHits = 0;

    for (const car of this.cars) {
      const distance = Math.hypot(car.position.x - player.position.x, car.position.z - player.position.z);
      if (distance > (car.leg?.edge ? RECYCLE : OPEN_RECYCLE) || car.position.y < -8) {
        if (this.clock >= car.retry && !this.place(car, player.position, SPAWN_MIN, extra)) this.park(car);
        continue;
      }
      if (car.loose) {
        this.followBody(car);
        // A wreck tidies itself away once you have driven off.
        if (distance > 130 && !this.place(car, player.position, SPAWN_MIN, extra)) this.park(car);
        continue;
      }
      if (distance < 22 && this.aboutToTouch(car, player)) {
        this.letGo(car);
        playerHits++;
        continue;
      }
      if (rivals.length > 0 && rivals.some((r) => Math.hypot(car.position.x - r.position.x, car.position.z - r.position.z) < 22 && this.aboutToTouch(car, r))) {
        this.letGo(car);
        continue;
      }
      this.drive(car, dt, player, distance, extra);
    }
    return playerHits;
  }

  render(): void {
    const nightAmt = NIGHT_UNIFORM.value;
    const lightsOn = nightAmt > 0.12 || RAIN_UNIFORM.value > 0.5;
    let i = 0;
    let headIdx = 0;
    let tailIdx = 0;
    let poolIdx = 0;
    for (const car of this.cars) {
      const spec = MODELS[car.model];
      const mesh = this.meshes.get(car.model)!;
      let ground = car.position.y;
      if (car.loose) {
        const r = car.body.rotation();
        _quaternion.set(r.x, r.y, r.z, r.w);
        ground = this.groundAt(car.position.x, car.position.z);
      } else this.face(car);
      mesh.setMatrixAt(car.slot, _matrix.compose(car.position, _quaternion, _one));

      if (lightsOn && car.position.x < PARKED * 0.5) {
        const hw = spec.half[0] - 0.32;
        const hl = spec.half[2];
        const braking = car.speed < 2.2 || car.waiting > 0.1;
        _color.setHex(braking ? 0xff2b1f : 0xc41a14);
        for (const sx of [-1, 1]) {
          _local.set(sx * hw, 0.68, -hl - 0.03).applyQuaternion(_quaternion).add(car.position);
          this.headLamps.setMatrixAt(headIdx++, _matrix.compose(_local, _quaternion, _one));
          _local.set(sx * hw, 0.72, hl + 0.03).applyQuaternion(_quaternion).add(car.position);
          this.tailLamps.setMatrixAt(tailIdx, _matrix.compose(_local, _quaternion, _one));
          this.tailLamps.setColorAt(tailIdx++, _color);
        }
        if (nightAmt > 0.16 && !car.loose) {
          _position.set(car.position.x, ground + 0.14, car.position.z);
          this.face(car);
          this.headPools.setMatrixAt(poolIdx++, _matrix.compose(_position, _quaternion, _one));
        }
      }

      const lift = clamp(1 - (car.position.y - ground) * 0.6, 0, 1);
      _position.set(car.position.x, ground + (ground === 0 ? 0.02 : 0.07), car.position.z);
      this.face(car);
      _local.set(spec.half[0] * 2 * 1.55 * lift, 1, spec.half[2] * 2 * 1.25 * lift);
      this.shadows.setMatrixAt(i++, _matrix.compose(_position, _quaternion, _local));
    }
    for (const mesh of this.meshes.values()) mesh.instanceMatrix.needsUpdate = true;
    this.shadows.instanceMatrix.needsUpdate = true;

    this.headLamps.count = headIdx;
    this.headLamps.visible = headIdx > 0;
    if (headIdx > 0) this.headLamps.instanceMatrix.needsUpdate = true;

    this.tailLamps.count = tailIdx;
    this.tailLamps.visible = tailIdx > 0;
    if (tailIdx > 0) {
      this.tailLamps.instanceMatrix.needsUpdate = true;
      if (this.tailLamps.instanceColor) this.tailLamps.instanceColor.needsUpdate = true;
    }

    this.headPoolMat.opacity = Math.min(0.28, nightAmt * (RAIN_UNIFORM.value > 0.5 ? 0.28 : 0.22));
    this.headPools.count = poolIdx;
    this.headPools.visible = poolIdx > 0;
    if (poolIdx > 0) this.headPools.instanceMatrix.needsUpdate = true;
  }

  // --- Signals --------------------------------------------------------------

  phase(node: Node, axis: "x" | "z"): Phase {
    // Neighbouring junctions run half a cycle apart.
    const offset = ((node.i + node.j) % 2) * (SIGNAL_CYCLE / 2);
    const t = (this.clock + offset + (axis === "x" ? SIGNAL_CYCLE / 2 : 0)) % SIGNAL_CYCLE;
    return t < GREEN ? "green" : t < GREEN + YELLOW ? "yellow" : "red";
  }

  private paintSignals(): void {
    const sample = NODES[0];
    const odd = { ...sample, i: 1, j: 0 } as Node;
    const even = { ...sample, i: 0, j: 0 } as Node;
    const key = this.phase(even, "x") + this.phase(even, "z") + this.phase(odd, "x") + this.phase(odd, "z");
    if (key === this.lastPhase) return;
    this.lastPhase = key;
    const hex = { green: 0x35e07a, yellow: 0xffc23d, red: 0xff3b2d };
    this.signalHeads.forEach(({ node }, i) => {
      this.lampsNs.setColorAt(i, _color.setHex(hex[this.phase(node, "z")]));
      this.lampsEw.setColorAt(i, _color.setHex(hex[this.phase(node, "x")]));
    });
    this.lampsNs.instanceColor!.needsUpdate = true;
    this.lampsEw.instanceColor!.needsUpdate = true;
  }

  // --- Driving --------------------------------------------------------------

  private drive(car: Car, dt: number, player: PlayerProbe, distance: number, extra: TrafficObstacle | null): void {
    const spec = MODELS[car.model];
    let target = car.cruise;
    const { run } = car.leg;
    if (run) {
      if (run.stretch.road.kind === "highway") target *= 1.55;
      target = Math.min(target, this.minding(car, run, spec.half[2], player, distance));
    } else if (!car.leg.to) target = Math.min(target, car.leg.length < 11 ? 5 : 7.5);

    // Signals: stop at the line, but never brake for a yellow already reached.
    if (car.leg.to?.signal) {
      const remaining = car.leg.length - car.s - spec.half[2] - 5;
      const phase = this.phase(car.leg.to, car.leg.edge!.axis);
      if (phase !== "green" && remaining > -1.5) {
        const stopping = (car.speed * car.speed) / (2 * 5);
        if (phase === "red" || remaining > stopping) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 4 * remaining)));
      }
    }

    // Whatever is in the lane ahead.
    let gap = Infinity;
    const look = 8 + car.speed * 1.5;
    const scan = (x: number, z: number, extra: number): boolean => {
      const dx = x - car.position.x;
      const dz = z - car.position.z;
      const ahead = dx * car.heading.x + dz * car.heading.y;
      if (ahead <= 0 || ahead > look + spec.half[2]) return false;
      const side = Math.abs(dx * -car.heading.y + dz * car.heading.x);
      if (side > spec.half[0] + 1.1) return false;
      const free = ahead - spec.half[2] - extra;
      if (free >= gap) return false;
      gap = free;
      return true;
    };
    for (const other of this.cars) {
      if (other !== car) scan(other.position.x, other.position.z, MODELS[other.model].half[2]);
    }
    const playerAhead = distance < 40 && scan(player.position.x, player.position.z, player.reach[1] + 0.1);
    if (extra) {
      // Project the event vehicle's oriented footprint so crossing trucks/engines are seen at full length.
      const edx = extra.position.x - car.position.x;
      const edz = extra.position.z - car.position.z;
      const eahead = edx * car.heading.x + edz * car.heading.y;
      const eside = Math.abs(edx * -car.heading.y + edz * car.heading.x);
      const dot = Math.abs(car.heading.x * extra.heading.x + car.heading.y * extra.heading.y);
      const cross = Math.abs(car.heading.x * extra.heading.y - car.heading.y * extra.heading.x);
      const projW = extra.reach[0] * dot + extra.reach[1] * cross;
      const projL = extra.reach[1] * dot + extra.reach[0] * cross;
      const free = eahead - spec.half[2] - projL - 0.8;
      if (eahead > -projL && eahead <= look + spec.half[2] + projL + 2 && eside <= spec.half[0] + projW + 0.8) {
        if (free < gap) gap = free;
      }
      // Hold at the stop line when a screaming emergency vehicle is crossing the upcoming junction.
      if (extra.early && car.leg.to) {
        const jdist = Math.hypot(extra.position.x - car.leg.to.x, extra.position.z - car.leg.to.z);
        const remaining = car.leg.length - car.s - spec.half[2] - 5;
        if (jdist < 52 && remaining > -1.5 && remaining < 32) {
          target = Math.min(target, Math.sqrt(Math.max(0, 2 * 5 * remaining)));
        }
      }
    }
    if (gap < Infinity) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 5 * (gap - 2.2))));

    // Pull over to the right kerb for an emergency vehicle, or merge left around kerb-lane roadworks.
    let wantYield = 0;
    if (extra?.roadblock && car.leg.to && car.lane > 5) {
      const ex = extra.heading.x;
      const ez = extra.heading.y;
      const dx = extra.position.x - car.position.x;
      const dz = extra.position.z - car.position.z;
      const ahead = dx * car.heading.x + dz * car.heading.y;
      const sameWay = ex * car.heading.x + ez * car.heading.y > 0.5;
      if (sameWay && ahead > -(extra.reach[1] + spec.half[2] + 6) && ahead < 62) {
        // Check lateral distance from the car's nominal outer lane so it stays merged while passing.
        const nomX = car.position.x + car.heading.y * car.yieldOffset;
        const nomZ = car.position.z - car.heading.x * car.yieldOffset;
        const nomSide = Math.abs((extra.position.x - nomX) * -car.heading.y + (extra.position.z - nomZ) * car.heading.x);
        if (nomSide < extra.reach[0] + spec.half[0] + 1.4) {
          wantYield = -(car.lane - 3.2); // smoothly merge from outer lane (8.8) into inner lane (3.2)
        }
      }
    } else if (extra?.early && car.leg.to) {
      const ex = extra.heading.x;
      const ez = extra.heading.y;
      const dx = car.position.x - extra.position.x;
      const dz = car.position.z - extra.position.z;
      const along = dx * ex + dz * ez;
      const side = Math.abs(dx * -ez + dz * ex);
      const sameWay = ex * car.heading.x + ez * car.heading.y > 0.5;
      const unyieldedSide = Math.max(0, side - car.yieldOffset);
      if (
        sameWay &&
        along > -(extra.reach[1] + spec.half[2] + 3) &&
        along < 68 &&
        unyieldedSide < extra.reach[0] + spec.half[0] + 3.6
      ) {
        const room = Math.max(0, car.leg.edge!.width / 2 - spec.half[0] - car.lane - 0.35);
        wantYield = Math.min(3.4, room);
        const remaining = car.leg.length - car.s - spec.half[2] - 5;
        target = Math.min(target, remaining < 8 ? 0 : 1.5);
      }
    }
    const yieldRate = Math.abs(wantYield) > Math.abs(car.yieldOffset) ? 4.4 : 2.2;
    car.yieldOffset += clamp(wantYield - car.yieldOffset, -yieldRate * dt, yieldRate * dt);

    const rate = target < car.speed ? 9 : 3.4;
    car.speed += clamp(target - car.speed, -rate * dt, rate * dt);

    if (car.speed < 0.3 && gap < 5) {
      car.waiting += dt;
      if (playerAhead && car.waiting > 1.4 && this.clock - car.honked > 4) {
        car.honked = this.clock;
        this.onHonk(distance);
      }
      // Gridlock behind a wreck clears itself out of sight.
      if (car.waiting > 14 && distance > (car.leg.edge ? 70 : 150)) {
        if (!this.place(car, player.position, SPAWN_MIN, extra)) this.park(car);
        return;
      }
    } else {
      car.waiting = 0;
    }

    car.s += car.speed * dt;
    if (car.s >= car.leg.length) {
      car.s -= car.leg.length;
      car.leg = this.nextLeg(car);
    }
    this.pose(car);
    car.body.setNextKinematicTranslation(car.position);
    this.face(car);
    car.body.setNextKinematicRotation(_quaternion);
  }

  /** Its orientation on the ground, into `_quaternion`. */
  private face(car: Car): void {
    _quaternion.setFromAxisAngle(Y_AXIS, Math.atan2(-car.heading.x, -car.heading.y));
    if (car.pitch !== 0 && !car.loose) _quaternion.multiply(_pitch.setFromAxisAngle(X_AXIS, car.pitch));
  }

  /** How fast it may go, for whoever goes first where its curved road ends. */
  private minding(car: Car, run: Run, half: number, player: PlayerProbe, distance: number): number {
    const remaining = car.leg.length - car.s - half;
    if (remaining > 34 || remaining < -1.5) return Infinity;
    const j = run.way > 0 ? run.stretch.b : run.stretch.a;
    if (j.city?.signal) {
      const phase = this.phase(j.city, Math.abs(car.heading.x) > Math.abs(car.heading.y) ? "x" : "z");
      if (phase === "yellow" && remaining < (car.speed * car.speed) / 10) return Infinity;
      // Green is shared with the traffic coming the other way, which was here first.
      if (phase === "green" && this.isOpen(car, j, player, distance)) return Infinity;
    } else if (!run.giveWay || this.isOpen(car, j, player, distance)) return Infinity;
    return Math.sqrt(Math.max(0, 2 * 4 * remaining));
  }

  /** Nobody in the junction, and nobody bearing down on it. */
  private isOpen(car: Car, j: Junction, player: PlayerProbe, distance: number): boolean {
    const comes = (x: number, z: number, vx: number, vz: number): boolean => {
      const dx = j.x - x;
      const dz = j.z - z;
      const away = Math.hypot(dx, dz);
      if (away < 13) return true;
      const closing = (vx * dx + vz * dz) / away;
      return closing > 2 && away - 13 < closing * 3.2;
    };
    if (distance < 90 && comes(player.position.x, player.position.z, player.velocity.x, player.velocity.z)) return false;
    for (const o of this.cars) {
      if (o === car || Math.abs(o.position.x - j.x) > 90 || Math.abs(o.position.z - j.z) > 90) continue;
      // Of two giving way to each other, whoever has waited longer goes.
      const outside = Math.hypot(o.position.x - j.x, o.position.z - j.z) >= 13;
      if (outside && o.leg.run?.giveWay && o.waiting < car.waiting) continue;
      if (comes(o.position.x, o.position.z, o.heading.x * o.speed, o.heading.y * o.speed)) return false;
    }
    return true;
  }

  private nextLeg(car: Car): Leg {
    const { to, run, next, edge } = car.leg;
    if (to) return this.turn(car, to, exitAt(to));
    if (run) {
      const j = run.way > 0 ? run.stretch.b : run.stretch.a;
      return this.turn(car, j.city, j);
    }
    if (next) return this.runLeg(next);
    return this.street(car.lane, edge!, this.exitNode(car));
  }

  private runOn(stretch: Stretch, way: 1 | -1): Run {
    const { road, s0, s1, a, b } = stretch;
    const end = way > 0 ? b : a;
    // The road that carries on through a junction has priority there.
    const through = end.arms.filter((arm) => arm.road === road).length > 1;
    return {
      stretch,
      way,
      from: way > 0 ? s0 : s1,
      to: way > 0 ? s1 : s0,
      giveWay: end.city ? !end.city.signal : !through && end.arms.length > 2,
    };
  }

  private runLeg(run: Run): Leg {
    const p = new THREE.Vector2();
    return { p0: p, p1: p, p2: p, length: Math.abs(run.to - run.from), to: null, edge: null, run };
  }

  /** A point in the lane of a curved road, with the direction of travel in `_tangent`. */
  private runPoint(run: Run, s: number, lane: number): THREE.Vector2 {
    roadAt(run.stretch.road, s, _spot);
    _tangent.set(_spot.dx * run.way, _spot.dz * run.way);
    return new THREE.Vector2(_spot.x - _tangent.y * lane, _spot.z + _tangent.x * lane);
  }

  private pose(car: Car): void {
    if (car.leg.run) {
      const { run } = car.leg;
      roadAt(run.stretch.road, run.from + run.way * car.s, _spot);
      car.heading.set(_spot.dx * run.way, _spot.dz * run.way);
      car.yieldOffset = 0;
      car.position.set(_spot.x - car.heading.y * car.lane, 0, _spot.z + car.heading.x * car.lane);
      this.settle(car);
      return;
    }
    const { p0, p1, p2, length } = car.leg;
    const t = clamp(car.s / length, 0, 1);
    const u = 1 - t;
    _point.set(u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y);
    _tangent.set(u * (p1.x - p0.x) + t * (p2.x - p1.x), u * (p1.y - p0.y) + t * (p2.y - p1.y)).normalize();
    // Shift toward the right kerb when yielding to an emergency vehicle.
    car.position.set(_point.x - _tangent.y * car.yieldOffset, 0, _point.y + _tangent.x * car.yieldOffset);
    car.heading.copy(_tangent);
    // The old streets are all level.
    if (!car.leg.to && Math.max(Math.abs(car.position.x), Math.abs(car.position.z)) > 536) this.settle(car);
    else car.pitch = 0;
  }

  /** Stands a car on the ground under its axles. */
  private settle(car: Car): void {
    const reach = MODELS[car.model].half[2] * 0.62;
    const { x, z } = car.position;
    const front = this.groundAt(x + car.heading.x * reach, z + car.heading.y * reach);
    const rear = this.groundAt(x - car.heading.x * reach, z - car.heading.y * reach);
    car.position.y = (front + rear) / 2;
    car.pitch = Math.atan2(front - rear, reach * 2);
  }

  /** The node a just-finished turn leads away from. */
  private exitNode(car: Car): Node {
    const { p2 } = car.leg;
    const edge = car.leg.edge!;
    const da = Math.hypot(edge.a.x - p2.x, edge.a.z - p2.y);
    const db = Math.hypot(edge.b.x - p2.x, edge.b.z - p2.y);
    return da < db ? edge.a : edge.b;
  }

  private laneFor(width: number, preferred: number): number {
    if (width > 20) return preferred > 5 ? 8.8 : 3.2;
    return width / 4;
  }

  /** Where the lane meets the junction box at `node`, travelling away from or into it. */
  private lanePoint(edge: Edge, node: Node, lane: number, leaving: boolean): THREE.Vector2 {
    const other = edge.a === node ? edge.b : edge.a;
    const sx = Math.sign(other.x - node.x);
    const sz = Math.sign(other.z - node.z);
    // Travel direction, and the kerb side to its right.
    const dx = leaving ? sx : -sx;
    const dz = leaving ? sz : -sz;
    return new THREE.Vector2(
      node.x + sx * (node.hx + 1) - dz * lane,
      node.z + sz * (node.hz + 1) + dx * lane,
    );
  }

  private street(lane: number, edge: Edge, from: Node): Leg {
    const to = edge.a === from ? edge.b : edge.a;
    const p0 = this.lanePoint(edge, from, lane, true);
    const p2 = this.lanePoint(edge, to, lane, false);
    return { p0, p1: p0.clone().lerp(p2, 0.5), p2, length: p0.distanceTo(p2), to, edge };
  }

  /** Picks a way out of a junction, onto an old street or a curved road, and curves into it. */
  private turn(car: Car, node: Node | null, junction: Junction | undefined): Leg {
    const { run } = car.leg;
    const from = car.leg.edge;
    const p0 = run ? this.runPoint(run, run.to, car.lane) : car.leg.p2.clone();
    const d0 = car.heading.clone();
    if (car.lane !== 3.2 && car.lane !== 8.8) car.lane = this.random() < 0.5 ? 3.2 : 8.8;

    const streets = (node?.edges ?? []).filter((e) => e !== from && e.traffic);
    const runs = (junction?.arms ?? [])
      .filter((arm) => arm !== run?.stretch)
      .map((arm) => this.runOn(arm, arm.a === junction ? 1 : -1));
    const straight = from ? streets.find((e) => e.axis === from.axis) : runs.find((r) => r.stretch.road === run?.stretch.road);
    const options: (Edge | Run)[] = [...streets, ...runs];
    let next: Edge | Run | null = from;
    if (straight && this.random() < 0.6) next = straight;
    else if (options.length > 0) next = options[Math.floor(this.random() * options.length)];
    // Nowhere else to go: back the way it came.
    next ??= this.runOn(run!.stretch, run!.way > 0 ? -1 : 1);

    if ("stretch" in next) {
      if (run && next.stretch.road === run.stretch.road && next.way === run.way) {
        // Straight on along the same road: carry on through the junction.
        return this.runLeg({ ...next, from: run.to });
      }
      car.lane = this.laneFor(next.stretch.road.half * 2, car.lane);
      const p2 = this.runPoint(next, next.from, car.lane);
      const p1 = corner(p0, d0, p2, _tangent);
      return { p0, p1, p2, length: along(p0, p1, p2), to: null, edge: null, next };
    }
    car.lane = this.laneFor(next.width, car.lane);
    const p2 = this.lanePoint(next, node!, car.lane, true);
    // Corner control point: where the two lanes would intersect.
    let p1: THREE.Vector2;
    if (!from) {
      const other = next.a === node ? next.b : next.a;
      p1 = corner(p0, d0, p2, _tangent.set(Math.sign(other.x - node!.x), Math.sign(other.z - node!.z)));
    } else if (next.axis === from.axis) p1 = p0.clone().lerp(p2, 0.5);
    else p1 = from.axis === "x" ? new THREE.Vector2(p2.x, p0.y) : new THREE.Vector2(p0.x, p2.y);
    return { p0, p1, p2, length: along(p0, p1, p2), to: null, edge: next };
  }

  // --- Contact --------------------------------------------------------------

  /** Footprint test with enough margin to switch before the solver sees contact. */
  private aboutToTouch(car: Car, player: PlayerProbe): boolean {
    if (Math.abs(player.position.y - car.position.y - 0.8) > 2.4) return false;
    const spec = MODELS[car.model];
    const relative = Math.hypot(
      player.velocity.x - car.heading.x * car.speed,
      player.velocity.z - car.heading.y * car.speed,
    );
    const margin = 0.12 + relative * (2 / 60);
    const dx = player.position.x - car.position.x;
    const dz = player.position.z - car.position.z;
    const px = player.heading.x;
    const pz = player.heading.z;
    const hx = car.heading.x;
    const hz = car.heading.y;
    const dot = Math.abs(px * hx + pz * hz);
    const cross = Math.abs(px * hz - pz * hx);
    const [w, , l] = spec.half;
    const [pw, pl] = player.reach;
    return (
      Math.abs(dx * hx + dz * hz) < l + pl * dot + pw * cross + margin &&
      Math.abs(dx * -hz + dz * hx) < w + pl * cross + pw * dot + margin &&
      Math.abs(dx * px + dz * pz) < pl + l * dot + w * cross + margin &&
      Math.abs(dx * -pz + dz * px) < pw + l * cross + w * dot + margin
    );
  }

  private letGo(car: Car): void {
    car.loose = true;
    car.body.setBodyType(this.rapier.RigidBodyType.Dynamic, true);
    car.body.setLinvel({ x: car.heading.x * car.speed, y: 0, z: car.heading.y * car.speed }, true);
    car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  private followBody(car: Car): void {
    const t = car.body.translation();
    const r = car.body.rotation();
    car.position.set(t.x, t.y, t.z);
    _local.set(0, 0, -1).applyQuaternion(_quaternion.set(r.x, r.y, r.z, r.w));
    if (Math.hypot(_local.x, _local.z) > 0.2) car.heading.set(_local.x, _local.z).normalize();
  }

  // --- Pool -----------------------------------------------------------------

  /** Out of the world until there is room for it somewhere. */
  private park(car: Car): void {
    this.fix(car);
    car.position.set(PARKED, 0, 0);
    car.speed = 0;
    car.pitch = 0;
    car.retry = this.clock + 0.4 + (car.slot % 7) * 0.05;
    car.body.setTranslation(car.position, true);
  }

  /** Back on rails after having been knocked loose. */
  private fix(car: Car): void {
    if (!car.loose) return;
    car.loose = false;
    car.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
    car.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
    car.body.setBodyType(this.rapier.RigidBodyType.KinematicPositionBased, false);
  }

  private lookAround(player: THREE.Vector3): void {
    if (Math.hypot(this.nearbyAt.x - player.x, this.nearbyAt.y - player.z) < 40) return;
    this.nearbyAt.set(player.x, player.z);
    this.nearby = EDGES.filter((e) => {
      if (!e.traffic) return false;
      const dx = player.x - clamp(player.x, e.a.x, e.b.x);
      const dz = player.z - clamp(player.z, e.a.z, e.b.z);
      return Math.hypot(dx, dz) < SPAWN_MAX + 40;
    });
    for (const stretch of STRETCHES) {
      if (!roadWithin(stretch.road, stretch.s0, stretch.s1, player.x, player.z, OPEN_SPAWN_MAX + 40)) continue;
      // Long roads get more tickets in the draw.
      for (let n = Math.ceil((stretch.s1 - stretch.s0) / 90); n > 0; n--) this.nearby.push(stretch);
    }
  }

  /** Puts a car on a road near the player; false when there is no room on any. */
  private place(car: Car, player: THREE.Vector3, min: number, extra: TrafficObstacle | null = null): boolean {
    const spec = MODELS[car.model];
    this.lookAround(player);
    if (this.nearby.length === 0) return false;
    const full = this.cars.filter((o) => o !== car && o.leg && !o.leg.edge && o.position.x !== PARKED).length >= OPEN_COUNT;
    for (let attempt = 0; attempt < 40; attempt++) {
      const pick = this.nearby[Math.floor(this.random() * this.nearby.length)];
      const forth = this.random() < 0.5;
      const preferred = this.random() < 0.5 ? 3.2 : 8.8;
      const open = "road" in pick;
      if (open && full) continue;
      let leg: Leg;
      let s: number;
      let lane: number;
      if (open) {
        const run = this.runOn(pick, forth ? 1 : -1);
        lane = this.laneFor(pick.road.half * 2, preferred);
        leg = this.runLeg(run);
        s = leg.length * (0.05 + this.random() * 0.8);
        _point.copy(this.runPoint(run, run.from + run.way * s, lane));
      } else {
        lane = this.laneFor(pick.width, preferred);
        leg = this.street(lane, pick, forth ? pick.a : pick.b);
        s = leg.length * (0.1 + this.random() * 0.7);
        _point.copy(leg.p0).lerp(leg.p2, s / leg.length);
      }
      const { x, y: z } = _point;
      const distance = Math.hypot(x - player.x, z - player.z);
      const least = open && min === SPAWN_MIN ? OPEN_SPAWN_MIN : min;
      if (distance < least || distance > (open ? OPEN_SPAWN_MAX : SPAWN_MAX)) continue;
      const room = open ? OPEN_GAP : 14;
      if (this.cars.some((o) => o !== car && Math.hypot(o.position.x - x, o.position.z - z) < room)) continue;
      if (extra && Math.hypot(extra.position.x - x, extra.position.z - z) < extra.reach[1] + 16) continue;

      car.lane = lane;
      car.leg = leg;
      car.s = s;
      car.cruise = spec.speed * (0.85 + this.random() * 0.35);
      car.speed = car.cruise;
      car.waiting = 0;
      car.yieldOffset = 0;
      this.fix(car);
      this.pose(car);
      car.body.setTranslation(car.position, true);
      this.face(car);
      car.body.setRotation(_quaternion, true);
      return true;
    }
    return false;
  }
}

/** Where a car leaving `p0` along `d0` meets the line it should join at `p2`. */
function corner(p0: THREE.Vector2, d0: THREE.Vector2, p2: THREE.Vector2, d2: THREE.Vector2): THREE.Vector2 {
  const cross = d0.x * d2.y - d0.y * d2.x;
  const dx = p2.x - p0.x;
  const dz = p2.y - p0.y;
  if (Math.abs(cross) > 0.15) {
    const ahead = (dx * d2.y - dz * d2.x) / cross;
    const behind = (dx * d0.y - dz * d0.x) / cross;
    if (ahead > 0 && behind < 0) return new THREE.Vector2(p0.x + d0.x * ahead, p0.y + d0.y * ahead);
  }
  // Nearly straight, or the lines meet behind one of them: head for the middle.
  return p0.clone().lerp(p2, 0.5);
}

/** Close enough to the length of the curve through a corner. */
function along(p0: THREE.Vector2, p1: THREE.Vector2, p2: THREE.Vector2): number {
  return Math.max((p0.distanceTo(p1) + p1.distanceTo(p2) + p0.distanceTo(p2)) / 2, 0.5);
}

function blobTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(0,0,0,1)");
  g.addColorStop(0.6, "rgba(0,0,0,0.75)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

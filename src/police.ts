import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { FIRST_CAR, type CarSpec } from "./cars";
import { CarMesh } from "./car-mesh";
import { ROOF_MOUNT } from "./taxi";
import { EDGES, NODES, clamp, makeRandom, type Edge, type Node } from "./city/layout";
import { nearestAnyRoad } from "./city/roads";
import type { Drawbridge } from "./city/drawbridge";
import type { PedestrianHazard } from "./city/pedestrians";
import type { PlayerProbe, Traffic } from "./city/traffic";
import type { InputState } from "./input";
import type { RacePoint } from "./races";
import { Vehicle } from "./vehicle";

/**
 * Toggleable police chases (Step 13 / T256).
 *
 * When enabled (L key or map panel), repeated traffic infractions spawn two
 * real-physics police cruisers that route through the street graph, flank
 * across intersections, and can be shaken through alleys, hidden tunnels,
 * jumps or clean distance. When off or idle, cruisers are disabled at zero
 * physics and draw cost.
 */

const STORAGE_KEY = "city-driving.police.v1";
const PARK_Y = -140;
const TRIGGER_HEAT = 180; // e.g. hitting a car ($150) + prop/red light, or two red lights
const SIGHT_RANGE = 95;
const ESCAPE_SECONDS = 9.0;
const BUST_RANGE = 8.5;
const BUST_SPEED = 2.8; // m/s (~10 km/h)
const BUST_SECONDS = 2.8;
const RELOCATE_RANGE = 250;

export type PolicePhase = "idle" | "chasing" | "cooldown";

export interface PoliceStatus {
  readonly enabled: boolean;
  readonly phase: PolicePhase;
  readonly escapeProgress: number; // 0..1 while cooling down
  readonly bustProgress: number; // 0..1 when pinned
  readonly spotted: boolean;
  readonly nearestDistance: number | null;
}

export interface MapPoliceMarker {
  readonly x: number;
  readonly z: number;
  readonly flashBlue: boolean;
}

interface Cruiser {
  readonly index: number;
  readonly vehicle: Vehicle;
  readonly mesh: CarMesh;
  readonly redLamp: THREE.MeshBasicMaterial;
  readonly blueLamp: THREE.MeshBasicMaterial;
  readonly velocity: THREE.Vector3;
  readonly heading: THREE.Vector3;
  readonly probe: PlayerProbe;
  path: RacePoint[];
  pathIndex: number;
  replanTimer: number;
  stuckSeconds: number;
  upendedSeconds: number;
  resets: number;
  edgeWeights: Float32Array;
  lastBraking: boolean;
}

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _rayFrom = new THREE.Vector3();
const _rayTo = new THREE.Vector3();

export class Police {
  enabled: boolean;
  phase: PolicePhase = "idle";
  escapeProgress = 0;
  bustProgress = 0;
  spotted = false;
  nearestDistance: number | null = null;
  escapes = 0;
  busts = 0;

  onStart?: () => void;
  onEscape?: () => void;
  onBust?: () => void;
  onJumpShake?: () => void;

  private readonly cruisers: Cruiser[] = [];
  private readonly ray: RAPIER.Ray;
  private readonly rand = makeRandom(9013);
  private clock = 0;
  private jumpBlindTimer = 0;
  private cooldownAfterEnd = 0;

  constructor(
    scene: THREE.Scene,
    private readonly rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
    private readonly heightAt: (x: number, z: number) => number,
    private readonly isWater: (x: number, y: number, z: number) => boolean,
    kerbGroup: number,
  ) {
    const saved = readStorage(STORAGE_KEY);
    this.enabled = saved === null ? true : saved !== "0";
    this.ray = new rapier.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });

    const spec: CarSpec = FIRST_CAR;
    for (let index = 0; index < 2; index++) {
      const spawn = new THREE.Vector3(-40 - index * 16, PARK_Y, 0);
      const vehicle = new Vehicle(rapier, world, spec, { ...spec.tuning }, spawn, kerbGroup);
      vehicle.setEnabled(false);

      const mesh = new CarMesh(spec);
      mesh.repaint(0x1b2636); // classic dark police cruiser body with light roof
      const { group: bar, redLamp, blueLamp } = buildLightbar(spec);
      mesh.attachRoof(bar);
      mesh.root.visible = false;
      scene.add(mesh.root);

      const velocity = new THREE.Vector3();
      const heading = new THREE.Vector3(0, 0, -1);
      const edgeWeights = new Float32Array(EDGES.length);
      for (let e = 0; e < EDGES.length; e++) {
        edgeWeights[e] = index === 0 ? 1 : 0.78 + this.rand() * 0.48;
      }

      this.cruisers.push({
        index,
        vehicle,
        mesh,
        redLamp,
        blueLamp,
        velocity,
        heading,
        probe: { position: vehicle.position, velocity, heading, reach: spec.shape.reach },
        path: [],
        pathIndex: 0,
        replanTimer: 0,
        stuckSeconds: 0,
        upendedSeconds: 0,
        resets: 0,
        edgeWeights,
        lastBraking: false,
      });
    }
  }

  get active(): boolean {
    return this.phase !== "idle";
  }

  get status(): PoliceStatus {
    return {
      enabled: this.enabled,
      phase: this.phase,
      escapeProgress: this.escapeProgress,
      bustProgress: this.bustProgress,
      spotted: this.spotted,
      nearestDistance: this.nearestDistance,
    };
  }

  /** Enables or disables police chases; turning off clears any active chase immediately. */
  setEnabled(on: boolean): boolean {
    this.enabled = on;
    writeStorage(STORAGE_KEY, on ? "1" : "0");
    if (!on && this.active) this.clear();
    return this.enabled;
  }

  toggle(): boolean {
    return this.setEnabled(!this.enabled);
  }

  probes(): readonly PlayerProbe[] {
    return this.active ? this.cruisers.map((c) => c.probe) : [];
  }

  pedestrianHazards(): readonly PedestrianHazard[] {
    return this.active ? this.cruisers.map((c) => c.probe) : [];
  }

  mapMarkers(): MapPoliceMarker[] {
    if (!this.active) return [];
    const flashBlue = Math.floor(this.clock * 6) % 2 === 0;
    return this.cruisers.map((c, i) => ({
      x: c.vehicle.position.x,
      z: c.vehicle.position.z,
      flashBlue: i % 2 === 0 ? flashBlue : !flashBlue,
    }));
  }

  /** Summary for automated tests / verification. */
  summary() {
    return {
      enabled: this.enabled,
      phase: this.phase,
      escapeProgress: +this.escapeProgress.toFixed(2),
      bustProgress: +this.bustProgress.toFixed(2),
      spotted: this.spotted,
      escapes: this.escapes,
      busts: this.busts,
      cruisers: this.cruisers.map((c) => ({
        x: +c.vehicle.position.x.toFixed(1),
        z: +c.vehicle.position.z.toFixed(1),
        speedKmh: Math.round(c.vehicle.telemetry.speed * 3.6),
        resets: c.resets,
      })),
    };
  }

  /** Starts a chase right away (used by heat threshold or dev tests). */
  startChase(playerPos: THREE.Vector3, traffic: Traffic): boolean {
    if (!this.enabled || this.active) return false;
    this.phase = "chasing";
    this.escapeProgress = 0;
    this.bustProgress = 0;
    this.spotted = true;
    this.jumpBlindTimer = 0;

    const chosen: Node[] = [];
    for (const c of this.cruisers) {
      const spot = this.pickSpawn(playerPos, chosen);
      if (spot.node) chosen.push(spot.node);
      const gy = this.heightAt(spot.x, spot.z) + c.vehicle.spec.rideHeight;
      c.vehicle.setEnabled(true);
      c.vehicle.place({ x: spot.x, y: gy, z: spot.z }, spot.yaw);
      traffic.clear(c.vehicle.position, 14);
      c.mesh.root.visible = true;
      c.velocity.set(0, 0, 0);
      c.heading.set(Math.sin(spot.yaw), 0, -Math.cos(spot.yaw));
      c.path = [];
      c.pathIndex = 0;
      c.replanTimer = 0;
      c.stuckSeconds = 0;
      c.upendedSeconds = 0;
      c.resets = 0;
      c.lastBraking = false;
      this.replan(c, playerPos);
      // Align spawned cruiser down the first street segment rather than diagonally into a corner.
      if (c.path.length > 1) {
        const next = c.path[1];
        const streetYaw = Math.atan2(next.x - spot.x, -(next.z - spot.z));
        c.vehicle.place({ x: spot.x, y: gy, z: spot.z }, streetYaw);
        c.heading.set(Math.sin(streetYaw), 0, -Math.cos(streetYaw));
      }
    }
    this.onStart?.();
    return true;
  }

  /** Landing a big jump while pursued breaks visual lock and boosts escape progress. */
  onPlayerJump(metres: number): void {
    if (!this.active || metres < 14) return;
    this.jumpBlindTimer = 3.5;
    this.spotted = false;
    this.phase = "cooldown";
    this.escapeProgress = Math.min(0.95, this.escapeProgress + 0.28);
    this.bustProgress = 0;
    this.onJumpShake?.();
  }

  /** Parks cruisers out of the world and disables physics. */
  clear(): void {
    this.phase = "idle";
    this.escapeProgress = 0;
    this.bustProgress = 0;
    this.spotted = false;
    this.nearestDistance = null;
    this.jumpBlindTimer = 0;
    for (const c of this.cruisers) {
      c.vehicle.place({ x: -40 - c.index * 16, y: PARK_Y, z: 0 }, 0);
      c.vehicle.setEnabled(false);
      c.mesh.root.visible = false;
      c.velocity.set(0, 0, 0);
      c.path = [];
    }
  }

  /** Pre-world.step(): trigger chase on high heat and drive active cruisers. */
  preStep(
    dt: number,
    roaming: boolean,
    heat: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    inHiddenTunnel: boolean,
    traffic: Traffic,
    drawbridge: Drawbridge,
  ): void {
    this.clock += dt;
    if (this.cooldownAfterEnd > 0) this.cooldownAfterEnd = Math.max(0, this.cooldownAfterEnd - dt);

    if (!this.enabled || !roaming) {
      if (this.active) this.clear();
      return;
    }

    if (!this.active) {
      if (heat >= TRIGGER_HEAT && this.cooldownAfterEnd <= 0) {
        this.startChase(playerPos, traffic);
      }
      return;
    }

    if (this.jumpBlindTimer > 0) this.jumpBlindTimer = Math.max(0, this.jumpBlindTimer - dt);

    // Check line of sight & distance from each cruiser to the player.
    let minDist = Infinity;
    let seen = false;
    for (const c of this.cruisers) {
      const dist = Math.hypot(c.vehicle.position.x - playerPos.x, c.vehicle.position.z - playerPos.z);
      if (dist < minDist) minDist = dist;
      if (!inHiddenTunnel && this.jumpBlindTimer <= 0 && dist < SIGHT_RANGE && this.hasLineOfSight(c.vehicle.position, playerPos)) {
        seen = true;
      }
    }
    this.nearestDistance = Number.isFinite(minDist) ? minDist : null;
    this.spotted = seen;

    if (seen) {
      this.phase = "chasing";
      this.escapeProgress = Math.max(0, this.escapeProgress - dt * 0.4);
    } else {
      this.phase = "cooldown";
      // Hidden tunnels & alleys shake pursuers faster.
      const rate = inHiddenTunnel ? 2.0 : minDist > 120 ? 1.35 : 1.0;
      this.escapeProgress = Math.min(1, this.escapeProgress + (dt * rate) / ESCAPE_SECONDS);
      if (this.escapeProgress >= 1) {
        this.escapes++;
        this.cooldownAfterEnd = 6;
        this.clear();
        this.onEscape?.();
        return;
      }
    }

    // Pull-over check: pinned very slow right beside a cruiser.
    const playerSpeed = Math.hypot(playerVel.x, playerVel.z);
    if (minDist < BUST_RANGE && playerSpeed < BUST_SPEED && !inHiddenTunnel) {
      this.bustProgress = Math.min(1, this.bustProgress + dt / BUST_SECONDS);
      if (this.bustProgress >= 1) {
        this.busts++;
        this.cooldownAfterEnd = 6;
        this.clear();
        this.onBust?.();
        return;
      }
    } else {
      this.bustProgress = Math.max(0, this.bustProgress - dt * 0.65);
    }

    for (const c of this.cruisers) {
      c.replanTimer -= dt;
      if (c.replanTimer <= 0 || c.path.length === 0) {
        c.replanTimer = 0.85 + c.index * 0.2;
        this.replan(c, playerPos);
      }
      const input = this.driveCruiser(c, playerPos, playerVel, inHiddenTunnel, traffic, drawbridge);
      c.lastBraking = input.brake > 0.08;
      c.vehicle.update(input, dt);
    }
  }

  /** Post-world.step(): sync cruiser transforms and recover stuck/flipped/distant cars. */
  postStep(dt: number, playerPos: THREE.Vector3, traffic: Traffic): void {
    if (!this.active) return;

    for (const c of this.cruisers) {
      c.vehicle.syncTransform();
      const lv = c.vehicle.body.linvel();
      c.velocity.set(lv.x, lv.y, lv.z);
      _fwd.set(0, 0, -1).applyQuaternion(c.vehicle.quaternion).setY(0);
      if (_fwd.lengthSq() > 1e-4) c.heading.copy(_fwd).normalize();

      const { x, y, z } = c.vehicle.position;
      const speed = c.vehicle.telemetry.speed;
      const upright = 1 - 2 * (c.vehicle.quaternion.x ** 2 + c.vehicle.quaternion.z ** 2);
      c.upendedSeconds = upright < 0.35 && speed < 4 ? c.upendedSeconds + dt : 0;
      c.stuckSeconds = speed < 1.8 ? c.stuckSeconds + dt : 0;

      const distToPlayer = Math.hypot(x - playerPos.x, z - playerPos.z);
      const fell = y < this.heightAt(x, z) - 10;
      const wet = this.isWater(x, y, z);
      const tooFar = this.phase === "chasing" && distToPlayer > RELOCATE_RANGE;

      if (c.upendedSeconds > 1.2 || c.stuckSeconds > 2.2 || fell || wet || tooFar) {
        this.recover(c, playerPos, traffic);
      }
    }
  }

  /** Interpolates cruiser meshes and flashes roof lightbars. */
  render(alpha: number, night = false): void {
    if (!this.active) return;
    const step = Math.floor(this.clock * 12) % 4;
    for (const c of this.cruisers) {
      _pos.lerpVectors(c.vehicle.prevPosition, c.vehicle.position, alpha);
      _quat.slerpQuaternions(c.vehicle.prevQuaternion, c.vehicle.quaternion, alpha);
      c.mesh.update(_pos, _quat, c.vehicle.wheels, c.lastBraking, night);
      const phase = (step + c.index * 2) % 4;
      c.redLamp.color.setHex(phase === 0 || phase === 1 ? 0xff2b38 : 0x3b0b10);
      c.blueLamp.color.setHex(phase === 2 || phase === 3 ? 0x2e8eff : 0x0b1f3b);
    }
  }

  // --- Pursuit AI & Recovery -----------------------------------------------

  private driveCruiser(
    c: Cruiser,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    inHiddenTunnel: boolean,
    traffic: Traffic,
    drawbridge: Drawbridge,
  ): InputState {
    const pos = c.vehicle.position;
    const speed = c.vehicle.telemetry.speed;
    const fx = c.heading.x;
    const fz = c.heading.z;
    const rx = -fz;
    const rz = fx;

    const distToPlayer = Math.hypot(playerPos.x - pos.x, playerPos.z - pos.z);
    let aimX: number;
    let aimZ: number;
    let cornerFactor = 0;

    if (!inHiddenTunnel && distToPlayer < 44 && this.hasLineOfSight(pos, playerPos)) {
      // Direct intercept close up.
      const lead = clamp(distToPlayer / 35, 0.1, 0.55);
      aimX = playerPos.x + playerVel.x * lead;
      aimZ = playerPos.z + playerVel.z * lead;
    } else {
      // Follow street-graph Dijkstra waypoints.
      while (c.pathIndex < c.path.length - 1) {
        const wp = c.path[c.pathIndex];
        if (Math.hypot(wp.x - pos.x, wp.z - pos.z) < 11) c.pathIndex++;
        else break;
      }
      const lookahead = clamp(9 + speed * 0.55, 10, 26);
      let idx = c.pathIndex;
      while (idx < c.path.length - 1) {
        const wp = c.path[idx];
        if (Math.hypot(wp.x - pos.x, wp.z - pos.z) >= lookahead) break;
        idx++;
      }
      const target = c.path[idx] ?? { x: playerPos.x, z: playerPos.z };
      aimX = target.x;
      aimZ = target.z;
      if (idx + 1 < c.path.length) {
        const next = c.path[idx + 1];
        const a1x = target.x - pos.x;
        const a1z = target.z - pos.z;
        const a2x = next.x - target.x;
        const a2z = next.z - target.z;
        const l1 = Math.hypot(a1x, a1z) || 1;
        const l2 = Math.hypot(a2x, a2z) || 1;
        const dot = clamp((a1x * a2x + a1z * a2z) / (l1 * l2), -1, 1);
        cornerFactor = clamp((1 - dot) * 1.4, 0, 1);
      }
    }

    const dx = aimX - pos.x;
    const dz = aimZ - pos.z;
    const ahead = dx * fx + dz * fz;
    const right = dx * rx + dz * rz;
    const angle = Math.atan2(right, Math.max(ahead, 1));

    // Gentle lane weave around slower traffic ahead.
    let avoid = 0;
    const gap = traffic.aheadGap(pos.x, pos.z, fx, fz, 1.4, 2.5, 22);
    if (gap < 16) avoid = (c.index === 0 ? 1 : -1) * clamp((16 - gap) / 14, 0, 0.55);

    // Avoid crowding the other cruiser.
    const mate = this.cruisers[1 - c.index];
    const mdx = mate.vehicle.position.x - pos.x;
    const mdz = mate.vehicle.position.z - pos.z;
    const mDist = Math.hypot(mdx, mdz);
    if (mDist < 7 && mDist > 0.1) {
      const mRight = (mdx * rx + mdz * rz) / mDist;
      avoid -= Math.sign(mRight || 1) * clamp((7 - mDist) / 7, 0, 0.4);
    }

    // Reverse briefly if nose is pointed away from target at low speed.
    if (ahead < -2 && speed < 4) {
      return { steer: right >= 0 ? -0.8 : 0.8, throttle: 0, brake: 0.75, handbrake: 0, analog: true };
    }

    const steer = clamp(angle * 1.55 + avoid, -1, 1);

    // Target speed: brisk pursuit on straights, controlled through corners and near player.
    let targetSpeed = 38.5 - cornerFactor * 23 - Math.min(Math.abs(angle), 1) * 16;
    if (distToPlayer < 12 && Math.hypot(playerVel.x, playerVel.z) < 4) {
      targetSpeed = Math.min(targetSpeed, 9); // pin gently instead of launching player away
    }
    if (gap < 8) targetSpeed = Math.min(targetSpeed, 12);

    // Respect raised drawbridge so cruisers never plunge into the river.
    if (drawbridge.raised && Math.abs(pos.x) < 16 && Math.abs(pos.z - 10) < 42) {
      targetSpeed = 0;
    }

    const throttle = speed < targetSpeed ? clamp((targetSpeed - speed) / 6, 0.25, 1) : 0;
    const brake = speed > targetSpeed + 2.5 ? clamp((speed - targetSpeed) / 12, 0.2, 1) : 0;
    return { steer, throttle, brake, handbrake: 0, analog: true };
  }

  private hasLineOfSight(from: THREE.Vector3, to: THREE.Vector3): boolean {
    _rayFrom.set(from.x, from.y + 1.35, from.z);
    _rayTo.set(to.x, to.y + 1.2, to.z);
    const len = _rayFrom.distanceTo(_rayTo);
    if (len < 1) return true;
    this.ray.origin.x = _rayFrom.x;
    this.ray.origin.y = _rayFrom.y;
    this.ray.origin.z = _rayFrom.z;
    this.ray.dir.x = (_rayTo.x - _rayFrom.x) / len;
    this.ray.dir.y = (_rayTo.y - _rayFrom.y) / len;
    this.ray.dir.z = (_rayTo.z - _rayFrom.z) / len;
    const hit = this.world.castRay(this.ray, len - 0.8, true, this.rapier.QueryFilterFlags.ONLY_FIXED);
    return hit === null;
  }

  private pickSpawn(
    playerPos: THREE.Vector3,
    taken: readonly Node[],
  ): { x: number; z: number; yaw: number; node: Node | null } {
    let best: Node | null = null;
    let bestScore = Infinity;
    for (const n of NODES) {
      if (n.edges.length === 0) continue;
      if (taken.some((t) => Math.hypot(t.x - n.x, t.z - n.z) < 40)) continue;
      const d = Math.hypot(n.x - playerPos.x, n.z - playerPos.z);
      if (d < 55 || d > 170) continue;
      const score = Math.abs(d - 92) + this.rand() * 25;
      if (score < bestScore) {
        bestScore = score;
        best = n;
      }
    }
    if (best) {
      const yaw = Math.atan2(playerPos.x - best.x, -(playerPos.z - best.z));
      return { x: best.x, z: best.z, yaw, node: best };
    }
    // Outer roads fallback: place ~80 m back along the nearest road.
    const road = nearestAnyRoad(playerPos.x, playerPos.z, false);
    const side = taken.length === 0 ? 1 : -1;
    const x = road.x + road.dx * 75 * side;
    const z = road.z + road.dz * 75 * side;
    const near = nearestAnyRoad(x, z, false);
    const yaw = Math.atan2(playerPos.x - near.x, -(playerPos.z - near.z));
    return { x: near.x, z: near.z, yaw, node: null };
  }

  private recover(c: Cruiser, playerPos: THREE.Vector3, traffic: Traffic): void {
    c.resets++;
    c.stuckSeconds = 0;
    c.upendedSeconds = 0;
    const dist = Math.hypot(c.vehicle.position.x - playerPos.x, c.vehicle.position.z - playerPos.z);
    if (dist > RELOCATE_RANGE) {
      const spot = this.pickSpawn(playerPos, []);
      const gy = this.heightAt(spot.x, spot.z) + c.vehicle.spec.rideHeight;
      c.vehicle.place({ x: spot.x, y: gy, z: spot.z }, spot.yaw);
    } else {
      const road = nearestAnyRoad(c.vehicle.position.x, c.vehicle.position.z, false);
      const yaw = Math.atan2(playerPos.x - road.x, -(playerPos.z - road.z));
      const gy = this.heightAt(road.x, road.z) + c.vehicle.spec.rideHeight;
      c.vehicle.place({ x: road.x, y: gy, z: road.z }, yaw);
    }
    traffic.clear(c.vehicle.position, 14);
    this.replan(c, playerPos);
    if (c.path.length > 1) {
      const p = c.vehicle.position;
      const next = c.path[1];
      const streetYaw = Math.atan2(next.x - p.x, -(next.z - p.z));
      c.vehicle.place({ x: p.x, y: p.y, z: p.z }, streetYaw);
      c.heading.set(Math.sin(streetYaw), 0, -Math.cos(streetYaw));
    }
  }

  private replan(c: Cruiser, target: THREE.Vector3): void {
    const startNode = nearestNode(c.vehicle.position.x, c.vehicle.position.z);
    const goalNode = nearestNode(target.x, target.z);
    const route = dijkstra(startNode, goalNode, c.edgeWeights);
    const pts: RacePoint[] = route.map((n) => ({ x: n.x, z: n.z }));
    pts.push({ x: target.x, z: target.z });
    c.path = pts;
    c.pathIndex = pts.length > 1 ? 1 : 0;
  }
}

function buildLightbar(spec: CarSpec): {
  group: THREE.Group;
  redLamp: THREE.MeshBasicMaterial;
  blueLamp: THREE.MeshBasicMaterial;
} {
  const group = new THREE.Group();
  const [, roofY, roofZ] = ROOF_MOUNT[spec.id];
  const bar = new THREE.Mesh(
    new THREE.BoxGeometry(1.16, 0.12, 0.24),
    new THREE.MeshLambertMaterial({ color: 0x20252b }),
  );
  bar.position.set(0, roofY, roofZ);
  const redLamp = new THREE.MeshBasicMaterial({ color: 0xff2b38 });
  const blueLamp = new THREE.MeshBasicMaterial({ color: 0x2e8eff });
  const red = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.28), redLamp);
  red.position.set(-0.32, roofY + 0.05, roofZ);
  const blue = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.28), blueLamp);
  blue.position.set(0.32, roofY + 0.05, roofZ);
  group.add(bar, red, blue);
  return { group, redLamp, blueLamp };
}

function nearestNode(x: number, z: number): Node {
  let best = NODES[0];
  let bestD = Infinity;
  for (const n of NODES) {
    if (n.edges.length === 0) continue;
    const d = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z);
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  return best;
}

function dijkstra(start: Node, goal: Node, weights: Float32Array): Node[] {
  if (start === goal) return [start];
  const n = NODES.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const used = new Uint8Array(n);
  dist[start.id] = 0;

  for (let step = 0; step < n; step++) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      if (!used[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u === -1 || u === goal.id) break;
    used[u] = 1;
    const node = NODES[u];
    for (const edge of node.edges) {
      const other = edge.a === node ? edge.b : edge.a;
      if (used[other.id]) continue;
      const len = Math.hypot(other.x - node.x, other.z - node.z);
      const w = weights[edgeIndex(edge)] ?? 1;
      const alt = best + len * w;
      if (alt < dist[other.id]) {
        dist[other.id] = alt;
        prev[other.id] = u;
      }
    }
  }

  const path: Node[] = [];
  let cur = goal.id;
  while (cur !== -1) {
    path.push(NODES[cur]);
    if (cur === start.id) break;
    cur = prev[cur];
  }
  path.reverse();
  return path.length > 0 ? path : [start, goal];
}

const EDGE_INDICES = new Map<Edge, number>(EDGES.map((e, i) => [e, i]));
function edgeIndex(edge: Edge): number {
  return EDGE_INDICES.get(edge) ?? 0;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

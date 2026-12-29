import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { FIRST_CAR, type CarSpec } from "./cars";
import { CarMesh } from "./car-mesh";
import { CLIMB } from "./city/hill";
import { EDGES, NODES, makeRandom, type Edge, type Node } from "./city/layout";
import { AVENUES } from "./city/plan";
import { nearestAnyRoad } from "./city/roads";
import type { Drawbridge } from "./city/drawbridge";
import type { PedestrianHazard } from "./city/pedestrians";
import type { PlayerProbe, Traffic } from "./city/traffic";
import type { InputState } from "./input";
import type { RaceDef, RacePoint } from "./races";
import { Vehicle } from "./vehicle";

/**
 * Four rival drivers who line up with you at every race start, pick distinct
 * routes through the street graph, make small mistakes and obey the same
 * physics so they can be shoved.
 */

export interface RivalProfile {
  readonly name: string;
  readonly color: number;
  readonly hex: string;
  readonly topSpeed: number;
  readonly cornerSpeed: number;
  readonly brakeRate: number;
  readonly mistakeRate: number;
  readonly laneBias: number;
}

const PROFILES: readonly RivalProfile[] = [
  { name: "Maya", color: 0x267be0, hex: "#4a9eff", topSpeed: 36.5, cornerSpeed: 13.8, brakeRate: 15.5, mistakeRate: 0.06, laneBias: 1.8 },
  { name: "Leo", color: 0x24a35f, hex: "#45d483", topSpeed: 35.0, cornerSpeed: 13.4, brakeRate: 14.5, mistakeRate: 0.03, laneBias: -1.6 },
  { name: "Priya", color: 0x8b46c4, hex: "#b878f5", topSpeed: 37.5, cornerSpeed: 12.9, brakeRate: 14.0, mistakeRate: 0.08, laneBias: 1.4 },
  { name: "Sam", color: 0xe09a1e, hex: "#ffc046", topSpeed: 34.5, cornerSpeed: 13.1, brakeRate: 13.5, mistakeRate: 0.09, laneBias: -1.4 },
];

const HOLD: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: 1, analog: true };
const PARK_Y = -120;
const DIFFICULTY_KEY = "city-driving.difficulty.v1";

export type RivalDifficulty = "easy" | "normal" | "hard";
const DIFF_ORDER: readonly RivalDifficulty[] = ["easy", "normal", "hard"];
const DIFF_PACE: Record<RivalDifficulty, number> = { easy: 0.86, normal: 1.0, hard: 1.14 };

function classPaceFor(car?: CarSpec): number {
  switch (car?.id) {
    case "hypercar": return 1.5;
    case "supercar": return 1.4;
    case "gt": return 1.28;
    case "coupe": return 1.18;
    case "muscle": return 1.08;
    default: return 1.0;
  }
}

export interface RaceStanding {
  readonly name: string;
  readonly isPlayer: boolean;
  readonly hex: string;
  readonly finished: boolean;
  readonly time: number | null;
  readonly checkpoints: number;
  readonly total: number;
  readonly place: number;
}

export interface MapRivalMarker {
  readonly x: number;
  readonly z: number;
  readonly hex: string;
}

interface RivalCar {
  readonly index: number;
  readonly profile: RivalProfile;
  readonly vehicle: Vehicle;
  readonly mesh: CarMesh;
  readonly velocity: THREE.Vector3;
  readonly heading: THREE.Vector3;
  readonly probe: PlayerProbe;
  collected: boolean[];
  order: number[];
  orderCursor: number;
  path: RacePoint[];
  pathIndex: number;
  finishTime: number | null;
  stuckSeconds: number;
  /** Held at the raised drawbridge, which is not the same as being stuck. */
  waiting: boolean;
  upendedSeconds: number;
  resets: number;
  mistakeTimer: number;
  mistakeSteer: number;
  mistakeCooldown: number;
  paceJitter: number;
  edgeWeights: Float32Array;
  lastBraking: boolean;
}

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _fwd = new THREE.Vector3();

export class Rivals {
  difficulty: RivalDifficulty = loadDifficulty();
  private readonly cars: RivalCar[] = [];
  private race: RaceDef | null = null;
  private active = false;
  private runSeed = 1;
  private seconds = 0;
  private classPace = 1;

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
    private readonly heightAt: (x: number, z: number) => number,
    private readonly isWater: (x: number, y: number, z: number) => boolean,
    kerbGroup: number,
  ) {
    const spec: CarSpec = FIRST_CAR;
    PROFILES.forEach((profile, index) => {
      const spawn = new THREE.Vector3(index * 15, PARK_Y, 0);
      const vehicle = new Vehicle(rapier, world, spec, { ...spec.tuning }, spawn, kerbGroup);
      vehicle.setEnabled(false);
      const mesh = new CarMesh(spec);
      mesh.repaint(profile.color);
      mesh.root.visible = false;
      scene.add(mesh.root);
      const velocity = new THREE.Vector3();
      const heading = new THREE.Vector3(0, 0, -1);
      this.cars.push({
        index,
        profile,
        vehicle,
        mesh,
        velocity,
        heading,
        probe: { position: vehicle.position, velocity, heading, reach: spec.shape.reach },
        collected: [],
        order: [],
        orderCursor: 0,
        path: [],
        pathIndex: 0,
        finishTime: null,
        stuckSeconds: 0,
        waiting: false,
        upendedSeconds: 0,
        resets: 0,
        mistakeTimer: 0,
        mistakeSteer: 0,
        mistakeCooldown: 4 + index * 2,
        paceJitter: 1,
        edgeWeights: new Float32Array(EDGES.length).fill(1),
        lastBraking: false,
      });
    });
  }

  get isActive(): boolean {
    return this.active;
  }

  cycleDifficulty(): RivalDifficulty {
    const next = DIFF_ORDER[(DIFF_ORDER.indexOf(this.difficulty) + 1) % DIFF_ORDER.length];
    this.difficulty = next;
    try {
      localStorage.setItem(DIFFICULTY_KEY, next);
    } catch {}
    return next;
  }

  /** Probes for Traffic and Pedestrians while a race is active. */
  probes(): readonly PlayerProbe[] {
    return this.active ? this.cars.map((c) => c.probe) : [];
  }

  pedestrianHazards(): readonly PedestrianHazard[] {
    return this.active ? this.cars.map((c) => c.probe) : [];
  }

  mapMarkers(): MapRivalMarker[] {
    if (!this.active) return [];
    return this.cars.map((c) => ({
      x: c.vehicle.position.x,
      z: c.vehicle.position.z,
      hex: c.profile.hex,
    }));
  }

  /** Line all four rivals up on a compact grid inside Traffic.clear's 34 m radius. */
  begin(race: RaceDef, seedOffset?: number, playerCar?: CarSpec): void {
    this.race = race;
    this.active = true;
    this.seconds = 0;
    this.classPace = classPaceFor(playerCar);
    const run = seedOffset ?? this.runSeed++;
    const rand = makeRandom(7109 + run * 977 + hashStr(race.id));

    const fwdX = Math.sin(race.start.yaw);
    const fwdZ = -Math.cos(race.start.yaw);
    const rightX = Math.cos(race.start.yaw);
    const rightZ = Math.sin(race.start.yaw);

    // Compact 2-wide staggered grid aligned to the inside of the right-hand lane
    // so every rival starts squarely on flat asphalt inside Traffic.clear's 34 m radius.
    const slots: readonly [number, number][] = [
      [-3.4, 0.8],
      [0.0, 7.4],
      [-3.4, 8.2],
      [0.0, 14.8],
    ];

    this.cars.forEach((car, i) => {
      const [side, back] = slots[i];
      const gx = race.start.x + rightX * side - fwdX * back;
      const gz = race.start.z + rightZ * side - fwdZ * back;
      const gy = this.heightAt(gx, gz) + car.vehicle.spec.rideHeight;

      car.vehicle.setEnabled(true);
      car.vehicle.place({ x: gx, y: gy, z: gz }, race.start.yaw);
      car.mesh.root.visible = true;
      car.velocity.set(0, 0, 0);
      car.heading.set(fwdX, 0, fwdZ);
      car.collected = race.checkpoints.map(() => false);
      car.finishTime = null;
      car.stuckSeconds = 0;
      car.upendedSeconds = 0;
      car.resets = 0;
      car.mistakeTimer = 0;
      car.mistakeSteer = 0;
      car.mistakeCooldown = 5 + rand() * 7;
      car.paceJitter = 0.94 + rand() * 0.12;
      car.lastBraking = false;

      // Per-rival edge weights so they choose genuinely distinct routes through the city.
      for (let e = 0; e < EDGES.length; e++) {
        car.edgeWeights[e] = 0.86 + rand() * 0.34;
      }

      car.order = pickOrder(race, gx, gz, rand, i);
      car.orderCursor = 0;
      car.path = [];
      car.pathIndex = 0;
      this.planLeg(car);
    });
  }

  /** Park rivals out of the world and disable physics when leaving a race. */
  clear(): void {
    this.active = false;
    this.race = null;
    for (const car of this.cars) {
      car.vehicle.place({ x: car.index * 15, y: PARK_Y, z: 0 }, 0);
      car.vehicle.setEnabled(false);
      car.mesh.root.visible = false;
      car.velocity.set(0, 0, 0);
    }
  }

  /** Pre-world.step(): feed each rival's Vehicle an InputState. */
  preStep(
    dt: number,
    phase: "countdown" | "racing" | "finished",
    playerPos: THREE.Vector3,
    playerDone: number,
    traffic: Traffic,
    drawbridge: Drawbridge,
  ): void {
    if (!this.active || !this.race) return;
    if (phase === "racing" || phase === "finished") this.seconds += dt;

    for (const car of this.cars) {
      if (phase === "countdown") {
        car.vehicle.update(HOLD, dt);
        car.lastBraking = true;
        continue;
      }
      if (car.finishTime !== null) {
        // Coast smoothly to a stop after crossing the finish line.
        car.vehicle.update(HOLD, dt);
        car.lastBraking = true;
        continue;
      }
      const input = this.driveControl(car, dt, playerPos, playerDone, traffic, drawbridge);
      const engineScale = Math.min(2.0, this.classPace * DIFF_PACE[this.difficulty]);
      car.vehicle.update(input, dt, 1 + Math.max(0, this.classPace - 1) * 0.45, engineScale);
      car.lastBraking = input.brake > 0.05 || input.handbrake > 0.5;
    }
  }

  /** Post-world.step(): sync transforms, collect checkpoints, recover stuck cars. */
  postStep(dt: number, phase: "countdown" | "racing" | "finished"): void {
    if (!this.active || !this.race) return;
    const race = this.race;

    for (const car of this.cars) {
      car.vehicle.syncTransform();
      const lv = car.vehicle.body.linvel();
      car.velocity.set(lv.x, lv.y, lv.z);
      _fwd.set(0, 0, -1).applyQuaternion(car.vehicle.quaternion).setY(0);
      if (_fwd.lengthSq() > 1e-4) _fwd.normalize();
      car.heading.copy(_fwd);

      if (phase === "countdown" || car.finishTime !== null) continue;

      const p = car.vehicle.position;
      // Check checkpoint collection (any-order checks any open checkpoint; ordered checks next).
      let collectedAny = false;
      const nextOrd = car.order[car.orderCursor];
      for (let idx = 0; idx < race.checkpoints.length; idx++) {
        if (car.collected[idx]) continue;
        if (!race.anyOrder && idx !== nextOrd) continue;
        const cp = race.checkpoints[idx];
        if (Math.hypot(cp.x - p.x, cp.z - p.z) <= race.radius + 1.5) {
          car.collected[idx] = true;
          collectedAny = true;
          break;
        }
      }
      if (collectedAny) {
        while (car.orderCursor < car.order.length && car.collected[car.order[car.orderCursor]]) {
          car.orderCursor++;
        }
        if (car.collected.every(Boolean)) {
          car.finishTime = this.seconds;
          continue;
        }
        this.planLeg(car);
      }

      // Advance waypoints along the planned street path.
      while (car.pathIndex < car.path.length - 1) {
        const wp = car.path[car.pathIndex];
        const reach = race.id === "climb" ? 13 : 16;
        if (Math.hypot(wp.x - p.x, wp.z - p.z) < reach) car.pathIndex++;
        else break;
      }

      // Stuck / flipped / water recovery so no rival ever gets stuck for good.
      const upright = 1 - 2 * (car.vehicle.quaternion.x ** 2 + car.vehicle.quaternion.z ** 2);
      const speed = car.vehicle.telemetry.speed;
      car.stuckSeconds = speed < 1.3 && !car.waiting ? car.stuckSeconds + dt : 0;
      car.upendedSeconds = upright < 0.35 && speed < 4 ? car.upendedSeconds + dt : 0;
      const wet = this.isWater(p.x, p.y, p.z);
      const fallen = p.y < this.heightAt(p.x, p.z) - 10;

      if (wet || fallen || car.stuckSeconds > 2.8 || car.upendedSeconds > 1.2) {
        this.recover(car);
      }
    }
  }

  render(alpha: number, night = false): void {
    if (!this.active) return;
    for (const car of this.cars) {
      _pos.lerpVectors(car.vehicle.prevPosition, car.vehicle.position, alpha);
      _quat.slerpQuaternions(car.vehicle.prevQuaternion, car.vehicle.quaternion, alpha);
      car.mesh.update(_pos, _quat, car.vehicle.wheels, car.lastBraking, night);
    }
  }

  /** Live standings combining the player and all four rivals. */
  standings(
    playerPos: THREE.Vector3,
    playerCollected: readonly boolean[],
    playerFinishTime: number | null,
  ): RaceStanding[] {
    const race = this.race;
    if (!race) return [];
    const total = race.checkpoints.length;

    const playerDone = playerCollected.filter(Boolean).length;
    const playerDist = remainingDistance(race, playerPos, playerCollected);

    type Row = {
      name: string;
      isPlayer: boolean;
      hex: string;
      finished: boolean;
      time: number | null;
      checkpoints: number;
      dist: number;
    };

    const rows: Row[] = [
      {
        name: "You",
        isPlayer: true,
        hex: "#ffffff",
        finished: playerFinishTime !== null,
        time: playerFinishTime,
        checkpoints: playerDone,
        dist: playerDist,
      },
      ...this.cars.map((car) => {
        const done = car.collected.filter(Boolean).length;
        return {
          name: car.profile.name,
          isPlayer: false,
          hex: car.profile.hex,
          finished: car.finishTime !== null,
          time: car.finishTime,
          checkpoints: done,
          dist: remainingDistance(race, car.vehicle.position, car.collected),
        };
      }),
    ];

    rows.sort((a, b) => {
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished && b.finished) return (a.time ?? 0) - (b.time ?? 0);
      if (a.checkpoints !== b.checkpoints) return b.checkpoints - a.checkpoints;
      return a.dist - b.dist;
    });

    return rows.map((r, i) => ({
      name: r.name,
      isPlayer: r.isPlayer,
      hex: r.hex,
      finished: r.finished,
      time: r.time,
      checkpoints: r.checkpoints,
      total,
      place: i + 1,
    }));
  }

  /** Summary for automated race verification. */
  summary() {
    return this.cars.map((c) => ({
      name: c.profile.name,
      finished: c.finishTime !== null,
      time: c.finishTime !== null ? +c.finishTime.toFixed(2) : null,
      checkpoints: c.collected.filter(Boolean).length,
      resets: c.resets,
    }));
  }

  get allFinished(): boolean {
    return this.cars.every((c) => c.finishTime !== null);
  }

  // --- Driver AI -----------------------------------------------------------

  private driveControl(
    car: RivalCar,
    dt: number,
    playerPos: THREE.Vector3,
    playerDone: number,
    traffic: Traffic,
    drawbridge: Drawbridge,
  ): InputState {
    const p = car.vehicle.position;
    const speed = car.vehicle.telemetry.speed;
    const yaw = Math.atan2(car.heading.x, -car.heading.z);

    // Occasional subtle human mistake (slight late brake or wide drift).
    car.mistakeCooldown -= dt;
    if (car.mistakeTimer > 0) {
      car.mistakeTimer = Math.max(0, car.mistakeTimer - dt);
    } else if (car.mistakeCooldown <= 0) {
      car.mistakeCooldown = 9 + ((car.index * 3.7 + this.seconds * 1.3) % 9);
      const trigger = ((Math.sin(this.seconds * 4.1 + car.index * 11.7) + 1) * 0.5) < car.profile.mistakeRate * 4;
      if (trigger && speed > 14) {
        car.mistakeTimer = 0.42;
        car.mistakeSteer = Math.sin(this.seconds * 7 + car.index) >= 0 ? 0.22 : -0.22;
      }
    }

    const wp = car.path[car.pathIndex] ?? this.currentTarget(car);
    if (!wp) return HOLD;

    const dx = wp.x - p.x;
    const dz = wp.z - p.z;
    const distance = Math.hypot(dx, dz) || 1;
    const bearing = Math.atan2(dx, -dz);
    let error = wrapAngle(bearing - yaw);

    // Subtle rubber-banding capped strictly at +/- 5%.
    const myDone = car.collected.filter(Boolean).length;
    const gapCp = playerDone - myDone;
    const paceScale = gapCp > 0 ? Math.min(1.05, 1 + gapCp * 0.025) : gapCp < 0 ? Math.max(0.96, 1 + gapCp * 0.015) : 1;

    const isClimb = this.race?.id === "climb";
    const scale = paceScale * DIFF_PACE[this.difficulty] * this.classPace;
    let want = (isClimb ? car.profile.topSpeed * 0.58 : car.profile.topSpeed) * scale * car.paceJitter;

    // Look ahead to next turn and brake smoothly before corners.
    const after = car.path[car.pathIndex + 1];
    if (after) {
      const nextBearing = Math.atan2(after.x - wp.x, -(after.z - wp.z));
      const turn = Math.abs(wrapAngle(nextBearing - bearing));
      const baseCorner = (isClimb ? car.profile.cornerSpeed * 0.88 : car.profile.cornerSpeed) * Math.min(1.25, 0.85 + this.classPace * 0.15) * (0.9 + DIFF_PACE[this.difficulty] * 0.1);
      const through = turn > 0.75 ? baseCorner : turn > 0.3 ? baseCorner * 1.45 : want;
      const decel = car.mistakeTimer > 0 ? car.profile.brakeRate * 1.35 : car.profile.brakeRate;
      want = Math.min(want, Math.sqrt(through * through + 2 * decel * Math.max(0, distance - 12)));
    }
    if (Math.abs(error) > 0.55) want = Math.min(want, 11.5);
    if (Math.abs(error) > 1.1) want = Math.min(want, 7.5);

    car.waiting = false;
    // Drawbridge check: brake before the gap if the leaves are raised.
    if (Math.abs(p.x) < 16 && Math.abs(p.z - 10) < 58 && drawbridge.raised) {
      const movingToward = (p.z < 10 && car.heading.z > 0.3) || (p.z > 10 && car.heading.z < -0.3);
      if (movingToward && Math.abs(p.z - 10) > 22) {
        want = 0;
        car.waiting = true;
      }
    }

    // Obstacle avoidance: steer gently around traffic, other rivals, and the player.
    let avoidSteer = 0;
    const checkAvoid = (ox: number, oz: number, radius: number) => {
      const rx = ox - p.x;
      const rz = oz - p.z;
      const ahead = rx * car.heading.x + rz * car.heading.z;
      if (ahead < 1 || ahead > 20) return;
      const side = rx * -car.heading.z + rz * car.heading.x; // +right, -left
      if (Math.abs(side) > radius + 1.5) return;
      const urgency = 1 - ahead / 20;
      avoidSteer += (side >= 0 ? -1 : 1) * urgency * 0.65;
      if (ahead < 8 && Math.abs(side) < radius + 0.5) want = Math.min(want, Math.max(6, speed * 0.55));
    };

    for (const tc of traffic.cars) {
      if (tc.position.y < -10) continue;
      if (Math.abs(tc.position.x - p.x) > 24 || Math.abs(tc.position.z - p.z) > 24) continue;
      checkAvoid(tc.position.x, tc.position.z, 1.5);
    }
    for (const other of this.cars) {
      if (other === car || other.finishTime !== null) continue;
      checkAvoid(other.vehicle.position.x, other.vehicle.position.z, 1.3);
    }
    if (Math.hypot(playerPos.x - p.x, playerPos.z - p.z) < 22) {
      checkAvoid(playerPos.x, playerPos.z, 1.4);
    }

    if (car.mistakeTimer > 0) error += car.mistakeSteer;
    const steer = Math.max(-1, Math.min(1, error * 2.15 + avoidSteer));
    const throttle = speed < want ? 1 : 0;
    const brake = speed > want + 2.2 ? Math.min(1, (speed - want) / 8) : 0;
    return { steer, throttle, brake, handbrake: 0, analog: true };
  }

  private currentTarget(car: RivalCar): RacePoint | null {
    if (!this.race || car.orderCursor >= car.order.length) return null;
    return this.race.checkpoints[car.order[car.orderCursor]] ?? null;
  }

  private planLeg(car: RivalCar): void {
    const race = this.race;
    const target = this.currentTarget(car);
    if (!race || !target) {
      car.path = [];
      car.pathIndex = 0;
      return;
    }

    const pos = car.vehicle.position;

    // Lookout Climb follows Hill Park's spiral dirt track directly.
    if (race.id === "climb") {
      car.path = climbPath(pos.x, pos.z, target.x, target.z, car.profile.laneBias * 0.55);
      car.pathIndex = 0;
      return;
    }

    const inGrid = (x: number, z: number) => Math.abs(x) <= 545 && Math.abs(z) <= 545;
    if (inGrid(pos.x, pos.z) && inGrid(target.x, target.z)) {
      // Still on a bridge: the next leg can only start from the far bank, never with a U-turn on the deck.
      const deck = Math.abs(pos.z - 10) < 56 ? AVENUES.find((a) => Math.abs(a.at - pos.x) < a.width / 2 + 3) : undefined;
      if (deck) {
        const bank = car.heading.z > 0 ? 70 : -50;
        const rest = gridPath(deck.at, bank, target.x, target.z, car.edgeWeights, car.profile.laneBias);
        // The first street corner is the end of the bridge itself; twice would hide the turn after it.
        if (rest.length > 1 && Math.hypot(rest[0].x - deck.at, rest[0].z - bank) < 8) rest.shift();
        car.path = [{ x: deck.at, z: bank }, ...rest];
      } else {
        car.path = gridPath(pos.x, pos.z, target.x, target.z, car.edgeWeights, car.profile.laneBias);
      }
      car.pathIndex = 0;
      return;
    }

    // Outer-land or custom race: direct waypoint to target.
    car.path = [target];
    car.pathIndex = 0;
  }

  private recover(car: RivalCar): void {
    car.resets++;
    car.stuckSeconds = 0;
    car.upendedSeconds = 0;
    const p = car.vehicle.position;
    const target = car.path[car.pathIndex] ?? this.currentTarget(car);

    if (this.race?.id === "climb") {
      // Snap back onto CLIMB facing uphill toward the next point.
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < CLIMB.length; i++) {
        const d = Math.hypot(CLIMB[i].x - p.x, CLIMB[i].z - p.z);
        if (d < bestD) { bestD = d; best = i; }
      }
      const cur = CLIMB[best];
      const nxt = CLIMB[Math.min(CLIMB.length - 1, best + 4)];
      const yaw = Math.atan2(nxt.x - cur.x, -(nxt.z - cur.z));
      car.vehicle.place({ x: cur.x, y: this.heightAt(cur.x, cur.z) + car.vehicle.spec.rideHeight, z: cur.z }, yaw);
      this.planLeg(car);
      return;
    }

    const road = nearestAnyRoad(p.x, p.z, false);
    const tx = target ? target.x - road.x : road.dx;
    const tz = target ? target.z - road.z : road.dz;
    const way = tx * road.dx + tz * road.dz >= 0 ? 1 : -1;
    const dx = road.dx * way;
    const dz = road.dz * way;
    const lane = Math.min(3, road.half * 0.35);
    const rx = road.x - dz * lane;
    const rz = road.z + dx * lane;
    car.vehicle.place({ x: rx, y: this.heightAt(rx, rz) + car.vehicle.spec.rideHeight, z: rz }, Math.atan2(dx, -dz));
    this.planLeg(car);
  }
}

function pickOrder(race: RaceDef, startX: number, startZ: number, rand: () => number, rivalIdx: number): number[] {
  const n = race.checkpoints.length;
  const indices = Array.from({ length: n }, (_, i) => i);
  if (!race.anyOrder) return indices;

  // Greedy nearest-neighbor with rival-specific perturbation so opponents fan out.
  const remaining = new Set(indices);
  const order: number[] = [];
  let cx = startX, cz = startZ;

  // Give each rival a distinct opening choice among the 3 closest checkpoints.
  const scoredFirst = [...remaining]
    .map((i) => ({ i, d: Math.hypot(race.checkpoints[i].x - cx, race.checkpoints[i].z - cz) }))
    .sort((a, b) => a.d - b.d);
  const firstPick = scoredFirst[rivalIdx % Math.min(3, scoredFirst.length)].i;
  order.push(firstPick);
  remaining.delete(firstPick);
  cx = race.checkpoints[firstPick].x;
  cz = race.checkpoints[firstPick].z;

  while (remaining.size > 0) {
    let best = -1;
    let bestScore = Infinity;
    for (const i of remaining) {
      const cp = race.checkpoints[i];
      const score = Math.hypot(cp.x - cx, cp.z - cz) * (0.82 + rand() * 0.36);
      if (score < bestScore) { bestScore = score; best = i; }
    }
    order.push(best);
    remaining.delete(best);
    cx = race.checkpoints[best].x;
    cz = race.checkpoints[best].z;
  }
  return order;
}

function nearestNode(x: number, z: number, preferSideZ?: number): Node {
  let best = NODES[0];
  let bestD = Infinity;
  for (const node of NODES) {
    if (node.edges.length === 0) continue;
    let d = Math.hypot(node.x - x, node.z - z);
    if (preferSideZ !== undefined && Math.sign(node.z - 10) !== Math.sign(preferSideZ - 10)) d += 80;
    if (d < bestD) { bestD = d; best = node; }
  }
  return best;
}

function dijkstra(from: Node, to: Node, edgeWeights: Float32Array): Node[] {
  if (from === to) return [from];
  const n = NODES.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const visited = new Uint8Array(n);
  dist[from.id] = 0;

  // Edge index map built once lazily.
  const edgeIdx = edgeIndexMap();

  for (let step = 0; step < n; step++) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      if (!visited[i] && dist[i] < best) { best = dist[i]; u = i; }
    }
    if (u < 0 || u === to.id) break;
    visited[u] = 1;
    const node = NODES[u];
    for (const edge of node.edges) {
      const v = edge.a === node ? edge.b : edge.a;
      if (visited[v.id]) continue;
      const len = Math.hypot(v.x - node.x, v.z - node.z);
      const w = edgeWeights[edgeIdx.get(edge) ?? 0] ?? 1;
      // Slightly prefer wider ring roads/avenues.
      const widthFactor = edge.width >= 24 ? 0.92 : 1.0;
      const alt = dist[u] + len * w * widthFactor;
      if (alt < dist[v.id]) {
        dist[v.id] = alt;
        prev[v.id] = u;
      }
    }
  }

  const out: Node[] = [];
  let cur = to.id;
  while (cur >= 0) {
    out.push(NODES[cur]);
    if (cur === from.id) break;
    cur = prev[cur];
  }
  out.reverse();
  return out.length && out[0] === from ? out : [to];
}

let cachedEdgeIndex: Map<Edge, number> | null = null;
function edgeIndexMap(): Map<Edge, number> {
  if (!cachedEdgeIndex) {
    cachedEdgeIndex = new Map();
    EDGES.forEach((e, i) => cachedEdgeIndex!.set(e, i));
  }
  return cachedEdgeIndex;
}

function gridPath(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  edgeWeights: Float32Array,
  laneBias: number,
): RacePoint[] {
  const startNode = nearestNode(fromX, fromZ, fromZ);
  // Bridge checkpoints sit at z = 10; route to the approach node on our side, then straight across the bridge.
  const isBridgeCp = Math.abs(toZ - 10) < 18;
  const endNode = isBridgeCp ? nearestNode(toX, fromZ < 10 ? -50 : 70) : nearestNode(toX, toZ);
  const nodes = dijkstra(startNode, endNode, edgeWeights);

  const pts: RacePoint[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    // Skip the starting node if it's behind us relative to the second node.
    if (i === 0 && nodes.length > 1) {
      const nxt = nodes[1];
      const dot = (nxt.x - n.x) * (n.x - fromX) + (nxt.z - n.z) * (n.z - fromZ);
      if (dot < 0 && Math.hypot(n.x - fromX, n.z - fromZ) < 60) continue;
    }
    // Slight lane bias on non-bridge straightaways so rivals run side-by-side cleanly.
    const prev = i > 0 ? nodes[i - 1] : { x: fromX, z: fromZ };
    const dx = n.x - prev.x, dz = n.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    const offset = isBridgeCp ? 0 : laneBias * 0.6;
    pts.push({ x: n.x - (dz / len) * offset, z: n.z + (dx / len) * offset });
  }
  if (isBridgeCp) {
    // Align straight onto the bridge deck before crossing so parapets are never clipped.
    pts.push({ x: toX, z: fromZ < 10 ? -36 : 56 });
  }
  pts.push({ x: toX, z: toZ });
  if (isBridgeCp) {
    // Carry momentum cleanly across the bridge onto the far quay.
    pts.push({ x: toX, z: fromZ < 10 ? 70 : -50 });
  }
  return pts;
}

function climbPath(fromX: number, fromZ: number, toX: number, toZ: number, offset: number): RacePoint[] {
  const findNearest = (x: number, z: number) => {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < CLIMB.length; i++) {
      const d = Math.hypot(CLIMB[i].x - x, CLIMB[i].z - z);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };
  const i0 = findNearest(fromX, fromZ);
  const i1 = findNearest(toX, toZ);
  const pts: RacePoint[] = [];
  if (fromZ < 85 && i0 < 6) {
    // Enter through the Hill Park gate cleanly.
    pts.push({ x: 300, z: 76 }, { x: 300, z: 96 });
  }
  const step = Math.max(1, Math.round((i1 - i0) / Math.max(1, Math.ceil((i1 - i0) / 8))));
  for (let i = Math.min(i0 + 4, i1); i < i1; i += step) {
    const a = CLIMB[Math.max(0, i - 1)];
    const b = CLIMB[Math.min(CLIMB.length - 1, i + 1)];
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    pts.push({ x: CLIMB[i].x - (dz / len) * offset, z: CLIMB[i].z + (dx / len) * offset });
  }
  pts.push({ x: toX, z: toZ });
  return pts;
}

function remainingDistance(race: RaceDef, pos: THREE.Vector3, collected: readonly boolean[]): number {
  let best = Infinity;
  const next = collected.indexOf(false);
  for (let i = 0; i < race.checkpoints.length; i++) {
    if (collected[i] || (!race.anyOrder && i !== next)) continue;
    const d = Math.hypot(race.checkpoints[i].x - pos.x, race.checkpoints[i].z - pos.z);
    if (d < best) best = d;
  }
  return best === Infinity ? 0 : best;
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function loadDifficulty(): RivalDifficulty {
  try {
    const v = localStorage.getItem(DIFFICULTY_KEY);
    if (v === "easy" || v === "normal" || v === "hard") return v;
  } catch {}
  return "normal";
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function ordinal(n: number): string {
  return n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;
}

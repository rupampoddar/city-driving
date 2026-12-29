import * as THREE from "three";
import { AVENUES, BRIDGES, CROSS_STREETS } from "./city/layout";
import { TRACKS } from "./city/plan";
import { type Track } from "./city/edits";
import { CLIMB, LOOKOUT } from "./city/hill";
import { nearestRoadIncludingClimb } from "./city/roads";
import { FIRST_CAR, type CarSpec } from "./cars";

/**
 * Races are places. Each one is a beacon somewhere in the city; pull up, press a
 * key, and it starts from where you are. Ignore it and nothing happens.
 */

export interface RacePoint {
  x: number;
  z: number;
}

export interface RaceDef {
  id: string;
  name: string;
  blurb: string;
  start: RacePoint & { yaw: number };
  /** Any order: collect them all however you like. Otherwise in sequence. */
  anyOrder: boolean;
  checkpoints: RacePoint[];
  radius: number;
  /** Gold, silver, bronze, in seconds. */
  medals: [number, number, number];
}

const at = (i: number, j: number): RacePoint => ({ x: AVENUES[i].at, z: CROSS_STREETS[j].at });
const climb = (t: number): RacePoint => {
  const p = CLIMB[Math.round((CLIMB.length - 1) * t)];
  return { x: p.x, z: p.z };
};
const EAST = Math.PI / 2;

export const BUILT_IN_RACES: readonly RaceDef[] = [
  {
    id: "scramble",
    name: "Downtown Scramble",
    blurb: "Six checkpoints, any order. Find the quickest line between them.",
    start: { x: -50, z: -234, yaw: EAST },
    anyOrder: true,
    checkpoints: [at(6, 2), at(7, 1), at(4, 1), at(3, 4), at(5, 5), at(7, 4)],
    radius: 13,
    medals: [78, 95, 125],
  },
  {
    id: "ring",
    name: "Ring Road",
    blurb: "One flat-out lap around the edge of the city, over both ring bridges.",
    start: { x: 526, z: -100, yaw: 0 },
    anyOrder: false,
    checkpoints: [at(9, 0), at(5, 0), at(0, 0), at(0, 5), at(0, 10), at(5, 10), at(9, 10), at(9, 5)],
    radius: 17,
    medals: [124, 140, 170],
  },
  {
    id: "climb",
    name: "Lookout Climb",
    blurb: "The dirt road from South Quay to the top of Hill Park.",
    start: { x: 262, z: 74, yaw: EAST },
    anyOrder: false,
    checkpoints: [climb(0.08), climb(0.24), climb(0.4), climb(0.56), climb(0.74), climb(0.9), { x: LOOKOUT.x, z: LOOKOUT.z }],
    radius: 11,
    medals: [58, 70, 92],
  },
  {
    id: "bridges",
    name: "Five Bridges",
    blurb: "Cross all five bridges, any order. The drawbridge may be up. Don't stop.",
    start: { x: -60, z: 75, yaw: EAST },
    anyOrder: true,
    checkpoints: BRIDGES.map((i) => ({ x: AVENUES[i].at, z: 10 })),
    radius: 13,
    medals: [93, 110, 140],
  },
];

function customRace(track: Track): RaceDef {
  const point = ([x, z]: readonly number[]): RacePoint => ({ x, z });
  const start = point(track.start);
  const checkpoints = track.checkpoints.map(point);
  const first = checkpoints[0];
  const dx = first.x - start.x;
  const dz = first.z - start.z;
  // At a junction, sample a metre toward the first gate to prefer the exit
  // going that way. The start marker itself stays where the player set it.
  const reach = Math.hypot(dx, dz) || 1;
  const road = nearestRoadIncludingClimb(start.x + dx / reach, start.z + dz / reach);
  const direction = dx * road.dx + dz * road.dz < 0 ? -1 : 1;
  const yaw = Math.atan2(direction * road.dx, -direction * road.dz);
  if (track.lap) checkpoints.push(start);
  let length = 0;
  let last = start;
  for (const next of checkpoints) {
    length += Math.hypot(next.x - last.x, next.z - last.z);
    last = next;
  }
  // Straight-line legs understate bends. Allow time to get moving and take turns.
  const goal = Math.max(8, Math.ceil(5 + length / 28 + checkpoints.length * 1.5));
  return {
    // The ID also keys ghosts. Every edit gets fresh records for all cars.
    id: `custom-${track.id}-${track.revision}`,
    name: track.name,
    blurb: track.lap ? "Pass the checkpoints in order, then return to the start." : "Pass the checkpoints in order to finish.",
    start: { ...start, yaw },
    anyOrder: false,
    checkpoints,
    radius: 11,
    medals: [goal, Math.ceil(goal * 1.25), Math.ceil(goal * 1.6)],
  };
}

export const RACES: readonly RaceDef[] = [
  ...BUILT_IN_RACES,
  ...TRACKS.filter((track) => track.checkpoints.length > 0).map(customRace),
];

export type RacePhase = "roam" | "countdown" | "racing" | "finished";
export type Medal = "gold" | "silver" | "bronze" | null;

export interface RaceResult {
  race: RaceDef;
  seconds: number;
  previousBest: number | null;
  isBest: boolean;
  medal: Medal;
}

const COUNTDOWN = 3;
const NOTICE_RADIUS = 13;
const BEST_KEY = "city-driving.best.v1";
const SPLITS_KEY = "city-driving.splits.v1";
const START_COLOR = 0xffb020;
const NEXT_COLOR = 0x28d7c4;

/** Class-scaled medal multiplier so faster supercars chase tighter target times. */
export function carMedalScale(car: CarSpec): number {
  switch (car.id) {
    case "hypercar": return 0.68;
    case "supercar": return 0.74;
    case "gt": return 0.81;
    case "coupe": return 0.87;
    case "muscle": return 0.94;
    default: return 1;
  }
}

export function medalsFor(race: RaceDef, car: CarSpec = FIRST_CAR): [number, number, number] {
  const s = carMedalScale(car);
  if (s === 1) return race.medals;
  return [
    Math.max(8, Math.round(race.medals[0] * s)),
    Math.max(10, Math.round(race.medals[1] * s)),
    Math.max(12, Math.round(race.medals[2] * s)),
  ];
}

export const medalFor = (race: RaceDef, seconds: number, car: CarSpec = FIRST_CAR): Medal => {
  const m = medalsFor(race, car);
  return seconds <= m[0] ? "gold" : seconds <= m[1] ? "silver" : seconds <= m[2] ? "bronze" : null;
};

export class Races {
  phase: RacePhase = "roam";
  current: RaceDef | null = null;
  /** The race whose start you are parked at. */
  nearby: RaceDef | null = null;
  collected: boolean[] = [];
  countdown = 0;
  seconds = 0;
  result: RaceResult | null = null;

  onCount: (n: number) => void = () => {};
  onCheckpoint: (left: number, splitDelta: number | null) => void = () => {};
  onFinish: (result: RaceResult, samples: Float32Array) => void = () => {};

  /** What you are driving. Best times and PB splits are kept for each car. */
  car: CarSpec = FIRST_CAR;

  private readonly best: Record<string, number> = loadBest();
  private readonly bestSplits: Record<string, number[]> = loadSplits();
  private readonly startBeacons: Beacon[] = [];
  private readonly gates: Beacon[] = [];
  private samples: number[] = [];
  private runSplits: number[] = [];

  constructor(scene: THREE.Scene, private readonly heightAt: (x: number, z: number) => number) {
    for (const race of RACES) {
      const beacon = new Beacon(START_COLOR, 6, 46);
      beacon.place(race.start.x, heightAt(race.start.x, race.start.z), race.start.z);
      this.startBeacons.push(beacon);
      scene.add(beacon.group);
    }
    const most = Math.max(...RACES.map((r) => r.checkpoints.length));
    for (let i = 0; i < most; i++) {
      const gate = new Beacon(NEXT_COLOR, 9, 70);
      gate.group.visible = false;
      this.gates.push(gate);
      scene.add(gate.group);
    }
  }

  bestFor(race: RaceDef): number | null {
    return this.best[this.bestId(race)] ?? null;
  }

  private bestId(race: RaceDef): string {
    return this.car === FIRST_CAR ? race.id : `${race.id}.${this.car.id}`;
  }

  begin(race: RaceDef): void {
    this.current = race;
    this.phase = "countdown";
    this.countdown = COUNTDOWN;
    this.seconds = 0;
    this.collected = race.checkpoints.map(() => false);
    this.result = null;
    this.nearby = null;
    this.samples = [];
    this.runSplits = [];
    this.gates.forEach((gate, i) => {
      const p = race.checkpoints[i];
      if (p) gate.place(p.x, this.heightAt(p.x, p.z), p.z);
    });
    this.refreshGates();
    this.onCount(COUNTDOWN);
  }

  /** Back to driving around, wherever you happen to be. */
  leave(): void {
    this.phase = "roam";
    this.current = null;
    this.result = null;
    this.refreshGates();
  }

  /** The checkpoint to head for: next in sequence, or the closest one left. */
  target(position: THREE.Vector3): RacePoint | null {
    if (!this.current || (this.phase !== "racing" && this.phase !== "countdown")) return null;
    const open = this.current.checkpoints.filter((_, i) => !this.collected[i]);
    if (open.length === 0) return null;
    if (!this.current.anyOrder) return open[0];
    return open.reduce((a, b) =>
      Math.hypot(a.x - position.x, a.z - position.z) <= Math.hypot(b.x - position.x, b.z - position.z) ? a : b,
    );
  }

  step(dt: number, position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    if (this.phase === "roam") {
      let closest = NOTICE_RADIUS;
      this.nearby = null;
      for (const race of RACES) {
        const distance = Math.hypot(race.start.x - position.x, race.start.z - position.z);
        if (distance >= closest) continue;
        closest = distance;
        this.nearby = race;
      }
      return;
    }
    if (this.phase === "countdown") {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      const now = Math.ceil(this.countdown);
      if (this.countdown <= 0) {
        this.phase = "racing";
        this.onCount(0);
      } else if (now < before) {
        this.onCount(now);
      }
      return;
    }
    if (this.phase !== "racing" || !this.current) return;

    this.seconds += dt;
    this.samples.push(position.x, position.y, position.z, quaternion.x, quaternion.y, quaternion.z, quaternion.w);

    const race = this.current;
    const next = this.collected.indexOf(false);
    for (let i = 0; i < race.checkpoints.length; i++) {
      if (this.collected[i] || (!race.anyOrder && i !== next)) continue;
      const p = race.checkpoints[i];
      if (Math.hypot(p.x - position.x, p.z - position.z) > race.radius) continue;
      this.collected[i] = true;
      const doneIdx = this.runSplits.length;
      this.runSplits.push(this.seconds);
      const saved = this.bestSplits[this.bestId(race)];
      const delta = saved && typeof saved[doneIdx] === "number" ? this.seconds - saved[doneIdx] : null;
      const left = this.collected.filter((c) => !c).length;
      this.refreshGates();
      if (left === 0) this.finish();
      else this.onCheckpoint(left, delta);
      return;
    }
  }

  render(seconds: number, camera: THREE.Vector3): void {
    this.startBeacons.forEach((b) => {
      b.group.visible = this.phase === "roam";
      b.animate(seconds, camera);
    });
    this.gates.forEach((g) => g.animate(seconds, camera));
  }

  private finish(): void {
    const race = this.current!;
    const previousBest = this.bestFor(race);
    const isBest = previousBest === null || this.seconds < previousBest;
    if (isBest) {
      this.best[this.bestId(race)] = this.seconds;
      this.bestSplits[this.bestId(race)] = [...this.runSplits];
      try {
        localStorage.setItem(BEST_KEY, JSON.stringify(this.best));
        localStorage.setItem(SPLITS_KEY, JSON.stringify(this.bestSplits));
      } catch {
        // Private mode: the time just won't be remembered.
      }
    }
    this.phase = "finished";
    this.result = { race, seconds: this.seconds, previousBest, isBest, medal: medalFor(race, this.seconds, this.car) };
    this.refreshGates();
    this.onFinish(this.result, new Float32Array(this.samples));
  }

  private refreshGates(): void {
    const race = this.current;
    const active = race !== null && (this.phase === "racing" || this.phase === "countdown");
    const next = this.collected.indexOf(false);
    this.gates.forEach((gate, i) => {
      const open = active && i < race!.checkpoints.length && !this.collected[i];
      gate.group.visible = open && (race!.anyOrder || i <= next + 1);
      gate.setStrength(open && (race!.anyOrder || i === next) ? 1 : 0.35);
    });
  }
}

/** A column of light with a ring at its foot. */
class Beacon {
  readonly group = new THREE.Group();
  private readonly material: THREE.ShaderMaterial;
  private readonly ring: THREE.Mesh;
  private strength = 1;

  constructor(color: number, radius: number, height: number) {
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { color: { value: new THREE.Color(color) }, strength: { value: 1 }, time: { value: 0 } },
      vertexShader: `
        varying float vUp;
        varying float vAngle;
        void main() {
          vUp = uv.y;
          vAngle = uv.x;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 color; uniform float strength; uniform float time;
        varying float vUp; varying float vAngle;
        void main() {
          float fade = pow(1.0 - vUp, 2.2);
          float bands = 0.72 + 0.28 * sin(vAngle * 50.0 + time * 1.5);
          float rise = 0.85 + 0.15 * sin(vUp * 40.0 - time * 4.0);
          gl_FragColor = vec4(color, fade * bands * rise * 0.62 * strength);
          #include <colorspace_fragment>
        }`,
    });
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, height, 28, 1, true).translate(0, height / 2, 0),
      this.material,
    );
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.86, radius, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -5 }),
    );
    this.ring.position.y = 0.16;
    this.group.add(column, this.ring);
  }

  place(x: number, y: number, z: number): void {
    this.group.position.set(x, y, z);
  }

  setStrength(value: number): void {
    this.strength = value;
  }

  animate(seconds: number, camera: THREE.Vector3): void {
    // From inside, the column would wash out the view.
    const distance = Math.hypot(camera.x - this.group.position.x, camera.z - this.group.position.z);
    const near = THREE.MathUtils.clamp((distance - 8) / 14, 0.12, 1);
    this.material.uniforms.time.value = seconds;
    this.material.uniforms.strength.value = this.strength * near;
    const pulse = 1 + Math.sin(seconds * 3) * 0.03;
    this.ring.scale.set(pulse, 1, pulse);
  }
}

function loadBest(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(BEST_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1])),
    );
  } catch {
    return {};
  }
}

function loadSplits(): Record<string, number[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(SPLITS_KEY) ?? "{}") as Record<string, unknown>;
    const out: Record<string, number[]> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (Array.isArray(v) && v.every((n) => typeof n === "number" && Number.isFinite(n))) {
        out[k] = v as number[];
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  return `${m}:${(seconds - m * 60).toFixed(2).padStart(5, "0")}`;
}

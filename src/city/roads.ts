import { CITY_HALF, KERB_HEIGHT, NODES, RIVER, clamp, nearestRoad, type Node } from "./layout";

/**
 * Everything outside the old square, as pure data: the shape of the coast, how
 * high the ground would be without roads, and the curved roads that cross it.
 *
 * The square's streets stay on their grid in `layout.ts`. A road here is a smooth
 * line sampled every couple of metres, each sample with its own height. The land
 * (see `land.ts`) is then pressed to fit the roads, so a road and the ground
 * beside it are one surface.
 */

/** Edges of the land you can drive on, past which a wall or the sea stops you. */
export const LAND_EAST = 938;
export const LAND_NORTH = -CITY_HALF;

// --- Coast -----------------------------------------------------------------

type Point = readonly [number, number];

/** Runs down the west, along the south and off to the east; the rest is far out of sight. */
const COAST_POINTS: readonly Point[] = [
  [-1100, -2600], [-1010, -1900], [-960, -1300], [-900, -1040], [-840, -900], [-770, -800], [-800, -690],
  [-745, -590], [-760, -470], [-725, -360], [-765, -250], [-740, -130], [-790, -44], [-600, -26], [-552, -22],
  [-552, 42], [-600, 46], [-770, 72], [-735, 170], [-750, 300], [-790, 410], [-755, 520], [-770, 640],
  [-690, 740], [-540, 735], [-430, 705], [-310, 725], [-210, 800], [-90, 850], [10, 930], [110, 992],
  [195, 955], [225, 850], [330, 745], [470, 715], [590, 765], [730, 835], [880, 855], [1010, 960],
  [1300, 1150], [1800, 1300], [2900, 1500], [2900, -2600],
];

/** A smooth line through `points`, `per` samples to each stretch. */
function spline(points: readonly Point[], per: number, closed = false): [number, number][] {
  const out: [number, number][] = [];
  const n = points.length;
  const at = (k: number) => (closed ? points[(k + n) % n] : points[clamp(k, 0, n - 1)]);
  for (let i = 0; i < n - (closed ? 0 : 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const f = (j: 0 | 1) =>
        0.5 *
        (2 * b[j] +
          (c[j] - a[j]) * t +
          (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t +
          (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      out.push([f(0), f(1)]);
    }
  }
  if (!closed) out.push([points[n - 1][0], points[n - 1][1]]);
  return out;
}

export const COAST: readonly (readonly [number, number])[] = spline(COAST_POINTS.slice(0, -3), 5).concat(
  COAST_POINTS.slice(-3).map(([x, z]) => [x, z]),
);

/** Metres in from the water's edge; negative out at sea and in the river. */
export function shoreDistance(x: number, z: number): number {
  let best = Infinity;
  let inside = false;
  for (let i = 0, j = COAST.length - 1; i < COAST.length; j = i++) {
    const [x0, z0] = COAST[j];
    const [x1, z1] = COAST[i];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const t = clamp(((x - x0) * dx + (z - z0) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    best = Math.min(best, (x - x0 - dx * t) ** 2 + (z - z0 - dz * t) ** 2);
    if (z0 > z !== z1 > z && x < x0 + ((z - z0) / (z1 - z0)) * dx) inside = !inside;
  }
  let distance = Math.sqrt(best) * (inside ? 1 : -1);
  // East of the square the river still runs in its straight channel.
  if (x > 0) distance = Math.min(distance, z > 10 ? z - RIVER.z1 : RIVER.z0 - z);
  return distance;
}

// --- Bare ground -------------------------------------------------------------

export const smooth = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Gentle rolls between -1 and 1, no two hollows alike. */
export function rolls(x: number, z: number): number {
  return (
    0.6 * Math.sin(x * 0.0113 + z * 0.0061 + 1) * Math.sin(z * 0.0131 - x * 0.0042) +
    0.4 * Math.sin(x * 0.0271 + 0.4) * Math.sin(z * 0.0233 + 2)
  );
}

/** Metres outside the old square. */
export function outsideCity(x: number, z: number): number {
  return Math.hypot(Math.max(0, Math.abs(x) - CITY_HALF), Math.max(0, Math.abs(z) - CITY_HALF));
}

/** The ground as it would be if nobody had built a road on it. */
export function bareHeight(x: number, z: number, shore = shoreDistance(x, z)): number {
  const out = outsideCity(x, z);
  let land = KERB_HEIGHT + smooth(out / 140) * (3.8 + 4 * rolls(x, z));
  // Level where the northern wall stands, then up into the hills behind it.
  if (x < -CITY_HALF) land = mix(KERB_HEIGHT, land, smooth(Math.abs(z - LAND_NORTH) / 80));
  const far = Math.max(LAND_NORTH - 230 - z, x - LAND_EAST - 60);
  land += smooth(far / 650) * (62 + 40 * rolls(x * 0.6, z * 0.6));
  const beach = shore <= 0 ? Math.max(RIVER.waterY + shore * 0.17, RIVER.waterY - 8) : RIVER.waterY + shore * 0.1;
  const y = mix(beach, land, smooth(shore / 62));
  // Meet the edge of the square dead level, except where the river runs out of it.
  const channel = z > RIVER.z0 && z < RIVER.z1;
  return channel ? y : mix(KERB_HEIGHT, y, smooth(out / 26));
}

// --- Roads -------------------------------------------------------------------

export type RoadKind = "highway" | "street" | "dirt";

export interface Road {
  readonly name: string;
  readonly kind: RoadKind;
  readonly half: number;
  /** Samples `STEP` metres apart: position, height, and unit direction. */
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly y: Float64Array;
  readonly dx: Float64Array;
  readonly dz: Float64Array;
  readonly count: number;
  readonly step: number;
  readonly length: number;
  /** The stretch carried by a bridge, in metres along the road. */
  readonly bridge: readonly [number, number] | null;
}

export interface Junction {
  readonly x: number;
  readonly z: number;
  readonly y: number;
  /** Set where a road leaves the old square. */
  readonly city: Node | null;
  readonly arms: Stretch[];
}

/** A piece of road between two junctions, trimmed to leave room for the turn. */
export interface Stretch {
  readonly road: Road;
  readonly s0: number;
  readonly s1: number;
  readonly a: Junction;
  readonly b: Junction;
}

const STEP = 2;
/** How far traffic stops short of the middle of a junction. */
const JUNCTION_GAP = 15;

export const ROADS: Road[] = [];
export const JUNCTIONS: Junction[] = [];
export const STRETCHES: Stretch[] = [];

/** Evenly spaced samples, rounded off by averaging each with its neighbours. */
function trace(points: readonly Point[], softness: number): { x: Float64Array; z: Float64Array; step: number; length: number } {
  let line = spline(points, 24);
  const resample = (path: [number, number][], spacing: number): { path: [number, number][]; step: number; length: number } => {
    const at = [0];
    for (let i = 1; i < path.length; i++) {
      at.push(at[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    }
    const length = at[at.length - 1];
    const n = Math.round(length / spacing);
    const step = length / n;
    const out: [number, number][] = [];
    let k = 0;
    for (let i = 0; i <= n; i++) {
      const s = Math.min(i * step, length);
      while (k < at.length - 2 && at[k + 1] < s) k++;
      const t = (s - at[k]) / (at[k + 1] - at[k] || 1);
      out.push([mix(path[k][0], path[k + 1][0], t), mix(path[k][1], path[k + 1][1], t)]);
    }
    return { path: out, step, length };
  };
  line = resample(line, STEP).path;
  if (softness > 0) line = zip(soften(line.map((p) => p[0]), softness), soften(line.map((p) => p[1]), softness));
  const { path, step, length } = resample(line, STEP);
  return { x: Float64Array.from(path, (p) => p[0]), z: Float64Array.from(path, (p) => p[1]), step, length };
}

const zip = (a: number[], b: number[]): [number, number][] => a.map((v, i) => [v, b[i]]);

/** Weighted average over about `reach` samples each way. The ends stay put. */
function soften(values: number[], reach: number): number[] {
  const n = values.length;
  return values.map((_, i) => {
    const r = Math.min(Math.round(reach * 2), i, n - 1 - i);
    let sum = 0;
    let weight = 0;
    for (let k = -r; k <= r; k++) {
      const w = Math.exp(-((k / reach) ** 2) / 1.2);
      sum += values[i + k] * w;
      weight += w;
    }
    return sum / weight;
  });
}

interface RoadPlan {
  name: string;
  kind: RoadKind;
  half: number;
  points: Point[];
  softness: number;
  /** Lowest the road may lie, so it clears the beach. */
  floor?: number;
}

/** Height of whatever this road starts or ends on, or null where it just stops. */
type Pin = { x: number; z: number; y: number; road: Road | null; at: number; city: Node | null } | null;

function pinFor([x, z]: Point): Pin {
  const node = NODES.find((n) => n.x === x && n.z === z);
  if (node) return { x, z, y: 0, road: null, at: 0, city: node };
  let best: Pin = null;
  let nearest = 24;
  for (const road of ROADS) {
    for (let i = 0; i < road.count; i++) {
      const d = Math.hypot(road.x[i] - x, road.z[i] - z);
      if (d < nearest) {
        nearest = d;
        best = { x: road.x[i], z: road.z[i], y: road.y[i], road, at: i * road.step, city: null };
      }
    }
  }
  return best;
}

const joins: { road: Road; at: number; pin: NonNullable<Pin> }[] = [];

function lay(plan: RoadPlan): void {
  const points = [...plan.points];
  const last = points.length - 1;
  const pins = [pinFor(points[0]), pinFor(points[last])];
  if (pins[0]) points[0] = [pins[0].x, pins[0].z];
  if (pins[1]) points[last] = [pins[1].x, pins[1].z];
  const { x, z, step, length } = trace(points, plan.softness);
  const count = x.length;

  // Heights: follow the ground, but ease over its bumps and lift clear of water.
  const wet = (i: number) => x[i] < -CITY_HALF && Math.abs(z[i] - 10) < 118;
  const floor = plan.floor ?? 1.5;
  const reach = plan.kind === "highway" ? 34 : 17;
  let y = Array.from({ length: count }, (_, i) =>
    plan.kind === "highway" && wet(i) ? 4.4 : Math.max(bareHeight(x[i], z[i]), floor * smooth(outsideCity(x[i], z[i]) / 90)),
  );
  y = soften(soften(y, reach), reach / 2);
  pins.forEach((pin, end) => {
    if (!pin) return;
    // A street has to leave the square level for as long as it crosses the verge.
    const hold = pin.city ? 34 : pin.road!.half + 6;
    const ease = 85;
    const from = end === 0 ? 0 : count - 1;
    for (let i = 0; i < count; i++) {
      const d = Math.abs(i - from) * step;
      y[i] = mix(pin.y, y[i], smooth((d - hold) / Math.min(ease, length * 0.45)));
    }
  });

  let bridge: [number, number] | null = null;
  if (plan.kind === "highway") {
    const over = y.map((_, i) => i).filter((i) => wet(i) && shoreDistance(x[i], z[i]) < 16);
    if (over.length > 0) bridge = [over[0] * step, over[over.length - 1] * step];
  }

  const dx = new Float64Array(count);
  const dz = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(count - 1, i + 1);
    const l = Math.hypot(x[b] - x[a], z[b] - z[a]);
    dx[i] = (x[b] - x[a]) / l;
    dz[i] = (z[b] - z[a]) / l;
  }
  const road: Road = {
    name: plan.name, kind: plan.kind, half: plan.half, x, z, y: Float64Array.from(y), dx, dz, count, step, length, bridge,
  };
  ROADS.push(road);
  pins.forEach((pin, end) => {
    if (pin) joins.push({ road, at: end === 0 ? 0 : length, pin });
  });
}

const street = (name: string, points: Point[]): RoadPlan => ({ name, kind: "street", half: 7.5, points, softness: 7 });

// The order matters: a road can only join one that is already there.
lay({
  name: "Coast Highway",
  kind: "highway",
  half: 12,
  softness: 26,
  points: [
    [-665, -250], [-654, -130], [-660, 10], [-652, 140], [-655, 280], [-684, 410], [-668, 530], [-600, 625],
    [-470, 640], [-330, 632], [-200, 690], [-85, 748], [40, 772], [165, 738], [285, 668], [430, 632],
    [590, 672], [715, 655], [795, 560], [800, 440], [810, 330],
  ],
});
lay(street("Grand Street West", [[-520, -240], [-590, -237], [-665, -250]]));
lay(street("Harbour Road", [[-520, 520], [-590, 530], [-668, 530]]));
lay(street("Shore Road", [[0, 520], [-14, 610], [18, 690], [40, 772]]));
lay(street("Meadow Road", [[520, 310], [580, 316], [660, 344], [740, 338], [810, 330]]));
lay(street("Heron Lane", [[-520, -420], [-585, -428], [-640, -370], [-665, -250]]));
lay(street("Dune Lane", [[-520, 190], [-575, 198], [-604, 262], [-582, 335], [-604, 398], [-684, 410]]));
lay(street("Willow Lane", [[-300, 520], [-292, 580], [-210, 612], [-100, 596], [-10, 600]]));
lay(street("Orchard Bend", [[110, 520], [126, 580], [200, 606], [290, 586], [362, 582], [370, 520]]));
lay(street("Park Lane", [[520, 190], [590, 172], [676, 196], [704, 270], [660, 344]]));
lay(street("Barley Lane", [[520, 520], [600, 558], [684, 520], [694, 428], [660, 344]]));
lay({
  name: "Lighthouse Track", kind: "dirt", half: 5, softness: 8, floor: 2.2,
  points: [[40, 772], [78, 846], [104, 900], [118, 928]],
});

/** Level, paved ground kept free beside a road, for the repair shops to come. */
export const PLOTS: readonly { x: number; z: number; hw: number; hd: number; y: number }[] = [
  { x: -592, z: -213, hw: 18, hd: 15 },
  { x: 15, z: 632, hw: 18, hd: 14 },
].map((plot) => {
  let near = Infinity;
  let y = 0;
  for (const road of ROADS) {
    for (let i = 0; i < road.count; i++) {
      const d = Math.hypot(road.x[i] - plot.x, road.z[i] - plot.z);
      if (d < near) [near, y] = [d, road.y[i]];
    }
  }
  return { ...plot, y };
});

// --- Junctions ---------------------------------------------------------------

{
  const findOrAdd = (x: number, z: number, y: number, city: Node | null): Junction => {
    let junction = JUNCTIONS.find((j) => Math.hypot(j.x - x, j.z - z) < 12);
    if (!junction) JUNCTIONS.push((junction = { x, z, y, city, arms: [] }));
    return junction;
  };
  const stops = new Map<Road, { at: number; junction: Junction }[]>(ROADS.map((r) => [r, []]));
  for (const { road, at, pin } of joins) {
    const junction = findOrAdd(pin.x, pin.z, pin.y, pin.city);
    stops.get(road)!.push({ at, junction });
    if (pin.road && !stops.get(pin.road)!.some((s) => s.junction === junction)) {
      stops.get(pin.road)!.push({ at: pin.at, junction });
    }
  }
  for (const [road, list] of stops) {
    list.sort((a, b) => a.at - b.at);
    if (road.kind === "dirt") continue; // nobody drives up there but you
    for (let i = 0; i + 1 < list.length; i++) {
      const [from, to] = [list[i], list[i + 1]];
      const stretch: Stretch = { road, s0: from.at + JUNCTION_GAP, s1: to.at - JUNCTION_GAP, a: from.junction, b: to.junction };
      if (stretch.s1 - stretch.s0 < 12) continue;
      STRETCHES.push(stretch);
      from.junction.arms.push(stretch);
      to.junction.arms.push(stretch);
    }
  }
}

/** The junction at an old street corner, if a road leaves the square there. */
const exits = new Map<Node, Junction>();
for (const junction of JUNCTIONS) if (junction.city) exits.set(junction.city, junction);
export const exitAt = (node: Node): Junction | undefined => exits.get(node);

// --- Lookups -----------------------------------------------------------------

export interface RoadSpot {
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
}

/** The middle of the road `s` metres along it. */
export function roadAt(road: Road, s: number, out: RoadSpot): RoadSpot {
  const u = clamp(s / road.step, 0, road.count - 1.001);
  const i = Math.floor(u);
  const t = u - i;
  out.x = mix(road.x[i], road.x[i + 1], t);
  out.y = mix(road.y[i], road.y[i + 1], t);
  out.z = mix(road.z[i], road.z[i + 1], t);
  out.dx = mix(road.dx[i], road.dx[i + 1], t);
  out.dz = mix(road.dz[i], road.dz[i + 1], t);
  const l = Math.hypot(out.dx, out.dz);
  out.dx /= l;
  out.dz /= l;
  return out;
}

/** Height of a bridge deck over this spot, or null where there is none. */
export function deckAt(x: number, z: number): number | null {
  for (const { bridge, half, step, x: xs, z: zs, y: ys } of ROADS) {
    if (!bridge) continue;
    const from = Math.floor((bridge[0] - 12) / step);
    const to = Math.ceil((bridge[1] + 12) / step);
    if (Math.hypot(xs[from] - x, zs[from] - z) > (to - from) * step + half) continue;
    for (let i = from; i <= to; i++) {
      if (Math.abs(zs[i] - z) <= step && Math.abs(xs[i] - x) < half + 1) return ys[i];
    }
  }
  return null;
}

/** Whether any of this road, between two points along it, is within `reach`. */
export function roadWithin(road: Road, s0: number, s1: number, x: number, z: number, reach: number): boolean {
  const last = Math.min(road.count - 1, Math.floor(s1 / road.step));
  for (let i = Math.max(0, Math.floor(s0 / road.step)); i <= last; i += 10) {
    if (Math.hypot(road.x[i] - x, road.z[i] - z) < reach) return true;
  }
  return false;
}

export interface NearRoad extends RoadSpot {
  name: string;
  half: number;
  distance: number;
}

/** Closest road of any kind, in the square or out of it, leaving out bridges on request. */
export function nearestAnyRoad(x: number, z: number, allowBridges = true): NearRoad {
  const old = nearestRoad(x, z, allowBridges);
  const alongX = old.edge.axis === "x";
  let best: NearRoad = {
    name: old.edge.street.name, half: old.edge.width / 2, distance: old.distance,
    x: old.x, y: 0, z: old.z, dx: alongX ? 1 : 0, dz: alongX ? 0 : 1,
  };
  if (outsideCity(x, z) === 0 && old.distance < 60) return best;
  let nearest = best.distance;
  let found: { road: Road; i: number } | null = null;
  for (const road of ROADS) {
    for (let i = 0; i < road.count; i++) {
      const d = Math.hypot(road.x[i] - x, road.z[i] - z);
      if (d >= nearest) continue;
      // Inside the square the old streets have the say.
      if (outsideCity(road.x[i], road.z[i]) === 0) continue;
      const s = i * road.step;
      if (!allowBridges && road.bridge && s > road.bridge[0] - 14 && s < road.bridge[1] + 14) continue;
      nearest = d;
      found = { road, i };
    }
  }
  if (found) {
    const { road, i } = found;
    best = {
      name: road.name, half: road.half, distance: nearest,
      x: road.x[i], y: road.y[i], z: road.z[i], dx: road.dx[i], dz: road.dz[i],
    };
  }
  return best;
}

/** Metres from the middle of the nearest curved road, less its half-width. */
export function clearOfRoads(x: number, z: number): number {
  let best = Infinity;
  for (const road of ROADS) {
    for (let i = 0; i < road.count; i += 2) {
      best = Math.min(best, Math.hypot(road.x[i] - x, road.z[i] - z) - road.half);
    }
  }
  return best;
}

/** What people call the land outside the square. */
export function areaAt(x: number, z: number): string | null {
  if (outsideCity(x, z) === 0) return null;
  if (x < -CITY_HALF) return z < -60 ? "North Beach" : z < 470 ? "West Beach" : "Harbour Point";
  if (x > CITY_HALF) return "The Meadows";
  if (z > 800 && x > -20 && x < 240) return "Lighthouse Point";
  return "South Shore";
}

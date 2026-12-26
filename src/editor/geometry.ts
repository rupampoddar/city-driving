import { EDGES, NODES, AVENUES, CROSS_STREETS } from "../city/layout";
import { trace, spline } from "../city/roads";
import { CLIMB } from "../city/hill";
import { BUILT_IN_RACES } from "../races";
import { insideBuilding, toBuildingSpace, type PlacedBuilding } from "../city/edits";
import { carsCutOff } from "../hidden-cars";
import { surprisesCutOff } from "../surprises";
import { distance, hasTrackLegs, validRoad, inMap, type Plan, type Route } from "./rules";

export type P = number[];
export type Line = {
  points: P[];
  width: number;
  route?: Route;
  street?: Plan["AVENUES"][number];
};
export const xy = ({ x, z }: { x: number; z: number }) => [x, z];
export const pair = (p: P) => p as [number, number];
export const ends = (r: Route) => [r.points[0], r.points.at(-1)!];
export function closest(p: P, lines: Line[], limit = Infinity) {
  let hit: { line: Line; p: P; d: number; index: number } | undefined;
  for (const line of lines) {
    const a = line.points;
    for (let i = 1; i < a.length; i++) {
      const [x, z] = a[i - 1],
        dx = a[i][0] - x,
        dz = a[i][1] - z;
      const t = Math.max(
        0,
        Math.min(
          1,
          ((p[0] - x) * dx + (p[1] - z) * dz) / (dx * dx + dz * dz || 1),
        ),
      );
      const q = [x + t * dx, z + t * dz],
        d = distance(p, q);
      if (d < limit) {
        limit = d;
        hit = { line, p: q, d, index: i };
      }
    }
  }
  return hit;
}
export function geometry(m: Plan) {
  const node = ({ i, j }: { i: number; j: number }) => [
    m.AVENUES[i].at,
    m.CROSS_STREETS[j].at,
  ];
  const nodes = NODES.map(node);
  const grid: Line[] = EDGES.map(({ a, b, axis, width }) => ({
    points: [node(a), node(b)],
    width,
    street: axis === "x" ? m.CROSS_STREETS[a.j] : m.AVENUES[a.i],
  }));
  const coast = [
    ...spline(m.COAST_POINTS.slice(0, -3).map(pair), 5),
    ...m.COAST_POINTS.slice(-3),
  ];
  const roads: Line[] = [];
  // Key by the original control point so coincident ends keep their own pins.
  const joined = new Set<P>();
  const parents = new Map<P, Route>();
  for (const route of m.ROUTES) {
    const control = route.points.slice();
    if (control.length >= 2) {
      for (const i of [0, control.length - 1]) {
        const p = control[i];
        if (nodes.some((n) => !distance(n, p))) {
          joined.add(p);
          continue;
        }
        // pinFor chooses a sampled vertex, even on the inside of a bend.
        let nearest = 24;
        for (const line of roads)
          for (const q of line.points) {
            const d = distance(p, q);
            if (d < nearest) {
              nearest = d;
              control[i] = q;
              parents.set(p, line.route!);
            }
          }
        const parent = parents.get(p);
        if (parent) {
          joined.add(p);
          // A later branch can complete an earlier road at its loose end.
          for (const end of ends(parent)) {
            if (distance(end, control[i]) < 24) joined.add(end);
          }
        }
      }
    }
    let points = control.slice(0, 1);
    if (control.some((p) => distance(p, control[0]) >= 2)) {
      const { x, z } = trace(control.map(pair), route.softness);
      points = Array.from(x, (v, i) => [v, z[i]]);
    }
    roads.push({ points, route, width: route.half * 2 });
  }
  const lines = [...grid, ...roads, { points: CLIMB.map(xy), width: 10 }];
  return {
    nodes,
    joined,
    parents,
    grid,
    coast,
    roads,
    lines,
  };
}

// Move a newly attached road after its host, keeping its own branches with it.
export function attach(
  m: Plan,
  road: Route,
  host: Route,
  parents: Map<P, Route>,
) {
  const routes = m.ROUTES;
  const start = routes.indexOf(road);
  const stop = routes.indexOf(host);
  if (stop <= start) return;
  const moving = new Set([road]);
  // Only branches we would overtake need moving. Follow actual pins, including
  // ones between control points. Any loop left open is reported after relaying.
  for (const child of routes.slice(start + 1, stop)) {
    if (child.fixed) continue;
    if (
      ends(child).some((p) => {
        const parent = parents.get(p);
        return parent && moving.has(parent);
      })
    )
      moving.add(child);
  }
  m.ROUTES = routes.filter((r) => !moving.has(r));
  m.ROUTES.splice(m.ROUTES.indexOf(host) + 1, 0, ...moving);
}

// Index short road segments for warnings on large groups of planted trees.
function roadSegments(lines: Line[]) {
  type Segment = { a: P; b: P; half: number };
  const tiles = new Map<string, Segment[]>();
  const tile = (m: number) => Math.floor(m / 64);
  for (const { points, width } of lines) {
    const half = width / 2;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const segment = { a, b, half };
      for (let x = tile(Math.min(a[0], b[0]) - half); x <= tile(Math.max(a[0], b[0]) + half); x++) {
        for (let z = tile(Math.min(a[1], b[1]) - half); z <= tile(Math.max(a[1], b[1]) + half); z++) {
          const key = `${x},${z}`;
          if (!tiles.has(key)) tiles.set(key, []);
          tiles.get(key)!.push(segment);
        }
      }
    }
  }
  return ([x, z]: P, radius: number) => {
    const hits = new Set<Segment>();
    for (let u = tile(x - radius); u <= tile(x + radius); u++)
      for (let v = tile(z - radius); v <= tile(z + radius); v++)
        for (const segment of tiles.get(`${u},${v}`) ?? []) hits.add(segment);
    return hits;
  };
}

function crossesBuilding(b: PlacedBuilding, a: P, c: P, margin = 0) {
  const from = toBuildingSpace(b, a), to = toBuildingSpace(b, c);
  let lo = 0, hi = 1;
  for (const [i, half] of [b.w / 2 + margin, b.d / 2 + margin].entries()) {
    const delta = to[i] - from[i];
    if (!delta) {
      if (Math.abs(from[i]) > half) return false;
      continue;
    }
    const t0 = (-half - from[i]) / delta, t1 = (half - from[i]) / delta;
    lo = Math.max(lo, Math.min(t0, t1));
    hi = Math.min(hi, Math.max(t0, t1));
    if (lo > hi) return false;
  }
  return true;
}

export type Problem = { message: string; p?: P; block?: boolean };
export function problems(
  m: Plan,
  g: ReturnType<typeof geometry>,
  base: ReturnType<typeof geometry>,
) {
  const list: Problem[] = [];
  const land = new Path2D();
  g.coast.forEach(([x, z]) => land.lineTo(x, z));
  const ctx = document.createElement("canvas").getContext("2d")!;
  const sea = ([x, z]: P) => !ctx.isPointInPath(land, x, z);
  for (const { route: r, points } of g.roads) {
    if (!r) continue;
    const p = r.points[0];
    if (!validRoad(r) || points.length < 2 || !points.every(inMap)) {
      list.push({
        message:
          (r.name || "Road") +
          " needs a name and at least two distinct points inside the map.",
        p,
        block: true,
      });
      continue;
    }
    for (const end of ends(r)) {
      if (!g.joined.has(end))
        list.push({ message: r.name + " has a loose end", p: end });
    }
    const wet = points.find(
      (q, i) => i % 4 === 0 && sea(q) && Math.abs(q[1] - 10) > 40,
    );
    if (wet) list.push({ message: r.name + " runs into the sea", p: wet });
    const bend = r.points.find(
      (b, i, a) =>
        i &&
        i < a.length - 1 &&
        distance(a[i - 1], a[i + 1]) ** 2 <
          distance(a[i - 1], b) ** 2 + distance(a[i + 1], b) ** 2,
    );
    if (bend) list.push({ message: r.name + " bends sharply", p: bend });
  }
  for (const s of [
    ...m.AVENUES,
    ...m.CROSS_STREETS,
    ...m.GRID_DISTRICTS,
    ...m.OUTER_DISTRICTS,
  ]) {
    if (!s.name.trim())
      list.push({
        block: true,
        message: "Enter a street or district name",
        p:
          "label" in s
            ? s.label
            : m.AVENUES.includes(s)
              ? [s.at, 0]
              : [0, s.at],
      });
  }
  for (const race of BUILT_IN_RACES)
    for (const c of [race.start, ...race.checkpoints]) {
      const i = AVENUES.findIndex((a) => a.at === c.x),
        j = CROSS_STREETS.findIndex((a) => a.at === c.z);
      const p =
        c !== race.start && i >= 0 && j >= 0
          ? [m.AVENUES[i].at, m.CROSS_STREETS[j].at]
          : xy(c);
      const hit = closest(p, g.lines);
      if (!hit || hit.d > hit.line.width / 2 + 1)
        list.push({ message: race.name + " has a checkpoint off the road", p });
    }
  const buildings = m.BUILDINGS ?? [];
  const trees = m.TREES ?? [];
  if (buildings.length || trees.length) {
    const nearby = roadSegments(g.lines);
    for (const b of buildings) {
      const p = xy(b);
      if ([...nearby(p, Math.hypot(b.w, b.d) / 2)].some(({ a, b: end, half }) => crossesBuilding(b, a, end, half)))
        list.push({ message: "A placed building stands on a road", p });
      if (sea(p) || (p[0] > -552 && p[0] < 548 && p[1] > -20 && p[1] < 40))
        list.push({ message: "A placed building stands in water", p });
    }
    let first: P | undefined;
    let count = 0;
    for (const t of trees) {
      const p = xy(t);
      if (sea(p) || (p[0] > -552 && p[0] < 548 && p[1] > -20 && p[1] < 40) ||
          [...nearby(p, 2)].some(({ a, b, half }) => closest(p, [{ points: [a, b], width: 2 * half }], half + 2))) {
        first ??= p;
        count++;
      }
    }
    if (first) list.push({ message: count === 1 ? "A planted tree is too close to a road or in water" : `${count} planted trees are too close to roads or in water`, p: first });
  }
  for (const track of m.TRACKS ?? []) {
    const message = !track.checkpoints.length ? "Add at least one checkpoint."
      : !track.name.trim() ? "Enter a track name."
      : !hasTrackLegs(track) ? "Leave at least 24 m between successive markers."
      : undefined;
    if (message) {
      list.push({ message, p: track.start, block: true });
      continue;
    }
    for (const p of [track.start, ...track.checkpoints]) {
      const hit = closest(p, g.lines);
      if (!hit || hit.d > hit.line.width / 2 + 1)
        list.push({ message: track.name + " has a marker off the road", p });
      if (buildings.some((b) => insideBuilding(b, p, 2)))
        list.push({ message: track.name + " has a marker inside a building", p });
    }
  }
  const blocked = (spot: { x: number; z: number }) => {
    const p = xy(spot);
    const road = closest(p, g.lines);
    return (
      sea(p) ||
      buildings.some((b) => insideBuilding(b, p, 3) || (road && crossesBuilding(b, p, road.p, 2))) ||
      m.TOWER_SITES.some((t) => distance(xy(t), p) < 12) ||
      (road?.d ?? Infinity) >
        (closest(p, base.lines)?.d ?? Infinity) + 20
    );
  };
  if (carsCutOff(blocked) || surprisesCutOff(blocked))
    list.push({ message: "Something hidden can no longer be reached." });
  return list;
}

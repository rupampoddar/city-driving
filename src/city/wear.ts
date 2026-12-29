import * as THREE from "three";
import { EDGES, clamp, makeRandom } from "./layout";
import { ROADS, outsideCity, roadAt, type RoadSpot } from "./roads";
import { Batch } from "./geometry";
import type { Land } from "./land";

/**
 * Light road surface character on city and country streets.
 *
 * Highways, bridges and inter-place corridors stay glass-smooth with zero
 * potholes or patches; local streets keep subtle visual wear without jarring
 * holes, and `roadBump` eases smoothly to zero over 25 m as you join a highway.
 */

interface Flaw {
  x: number;
  z: number;
  /** Direction of the road here. */
  dx: number;
  dz: number;
  /** Half its length along the road and half its width across. */
  along: number;
  across: number;
  /** How far the middle stands above the road; negative for a dip. */
  height: number;
}

type Kind = "patch" | "crack" | "cover" | "hump" | "fray";

interface Mark extends Flaw {
  kind: Kind;
  /** Which way is off the road, for frayed edges. */
  side: number;
}

const TAR = 0x45484d;
const TAR_OLD = 0x5c6066;
const CRACK = 0x3b3e42;
const IRON = 0x4a4540;
const HUMP = 0x3a3c40;
const HUMP_STRIPE = 0xe0ac3a;
const VERGE = 0x8f9150;

const marks: Mark[] = [];
const random = makeRandom(5519);
const between = (a: number, b: number) => a + random() * (b - a);

/** Adds subtle, pothole-free road character to one local street. */
function wearOut(length: number, half: number, at: (s: number) => RoadSpot, humps: number, country: boolean): void {
  const put = (kind: Kind, s: number, across: number, size: Pick<Flaw, "along" | "across" | "height">, side = 0) => {
    const p = at(s);
    marks.push({ kind, side, x: p.x - p.dz * across, z: p.z + p.dx * across, dx: p.dx, dz: p.dz, ...size });
  };
  const state = between(0.45, 1.15);
  const lane = () => between(-half + 1.3, half - 1.3);
  const each = (gap: number, make: (s: number) => void) => {
    for (let s = between(6, gap); s < length - 6; s += between(0.6, 1.5) * gap) make(s);
  };
  // Sparse, flat resurfacing patches (visual texture only, zero wheel jolt).
  each(88 / state, (s) => {
    put("patch", s, lane(), { along: between(1.2, 2.8), across: between(0.6, 1.25), height: 0 });
  });
  // Light hair-line cracks.
  each(68 / state, (s) => put("crack", s, lane(), { along: between(1.4, 3.6), across: between(0.18, 0.9), height: 0 }));
  // Flush utility covers on city streets.
  if (!country) each(82, (s) => put("cover", s, lane(), { along: 0.4, across: 0.4, height: -between(0.004, 0.012) }));
  // Gentle speed humps only on narrower local streets.
  for (let k = 0; k < humps; k++) {
    put("hump", length * ((k + 0.7) / (humps + 0.4)), 0, { along: 0.7, across: half - 0.5, height: 0.055 });
  }
  if (country) {
    for (const side of [-1, 1]) {
      each(18, (s) => {
        const w = between(0.2, 0.65);
        put("fray", s, side * half, { along: between(1.1, 2.8), across: w, height: 0 }, side);
      });
    }
  }
}

for (const edge of EDGES) {
  if (edge.bridge) continue;
  const alongX = edge.axis === "x";
  const start = alongX ? edge.a.x + edge.a.hx + 6 : edge.a.z + edge.a.hz + 6;
  const end = alongX ? edge.b.x - edge.b.hx - 6 : edge.b.z - edge.b.hz - 6;
  const at = (s: number): RoadSpot =>
    alongX
      ? { x: start + s, y: 0, z: edge.a.z, dx: 1, dz: 0 }
      : { x: edge.a.x, y: 0, z: start + s, dx: 0, dz: 1 };
  wearOut(end - start, edge.width / 2, at, edge.width < 17 && random() < 0.14 ? 1 : 0, false);
}
for (const road of ROADS) {
  // Highways and dirt tracks stay free of wear marks (highways are freshly paved).
  if (road.kind === "dirt" || road.kind === "highway") continue;
  const at = (s: number) => roadAt(road, s, { x: 0, y: 0, z: 0, dx: 0, dz: 0 });
  wearOut(road.length, road.half, at, road.kind === "street" && !road.inCity ? Math.round(road.length / 240) : 0, !road.inCity);
}

// Broad-phase sections for highways so wear placement & roadBump can stay cleanly off them.
const highwaySections = ROADS.filter((r) => r.kind === "highway").flatMap((road) => {
  const parts: { road: typeof road; start: number; end: number; x0: number; x1: number; z0: number; z1: number }[] = [];
  for (let start = 0; start < road.count; start += 40) {
    const end = Math.min(start + 40, road.count);
    const xs = road.x.subarray(start, end);
    const zs = road.z.subarray(start, end);
    parts.push({ road, start, end, x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) });
  }
  return parts;
});

/** Distance past the edge of the nearest highway (<= 0 means right on the highway). */
function distanceFromHighway(x: number, z: number): number {
  let best = Infinity;
  for (const s of highwaySections) {
    const reach = best + s.road.half;
    if (x < s.x0 - reach || x > s.x1 + reach || z < s.z0 - reach || z > s.z1 + reach) continue;
    for (let i = s.start; i < s.end; i++) {
      const d = Math.hypot(s.road.x[i] - x, s.road.z[i] - z) - s.road.half;
      if (d < best) best = d;
    }
  }
  return best;
}

/** Nothing on a bridge, on/near a highway, or on the ring road where a curved road starts. */
const placed = marks.filter(({ x, z, kind }) => {
  if (distanceFromHighway(x, z) < 6) return false;
  if (outsideCity(x, z) > 0) {
    return !ROADS.some(
      ({ bridge, step, x: xs, z: zs }) =>
        bridge &&
        [bridge[0] - 14, (bridge[0] + bridge[1]) / 2, bridge[1] + 14].some((s) => {
          const i = Math.round(s / step);
          return Math.hypot(xs[i] - x, zs[i] - z) < (bridge[1] - bridge[0]) / 4 + 14;
        }),
    );
  }
  return kind !== "fray" && Math.max(Math.abs(x), Math.abs(z)) < 531;
});

// --- For the wheels ----------------------------------------------------------

const CELL = 8;
const cells = new Map<number, Flaw[]>();
const key = (i: number, j: number) => (i + 5000) * 10007 + (j + 5000);
for (const mark of placed) {
  if (mark.height === 0) continue;
  const reach = Math.max(mark.along, mark.across);
  for (let i = Math.floor((mark.x - reach) / CELL); i <= Math.floor((mark.x + reach) / CELL); i++) {
    for (let j = Math.floor((mark.z - reach) / CELL); j <= Math.floor((mark.z + reach) / CELL); j++) {
      const k = key(i, j);
      const list = cells.get(k);
      if (list) list.push(mark);
      else cells.set(k, [mark]);
    }
  }
}

const smoothstep = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/** How far the road surface is above (or below) flat ground, in metres.
 *  Smoothly fades to 0 on all highways and inter-place corridors over 25 m. */
export function roadBump(x: number, z: number): number {
  // Inter-place highways, desert, mountain town and tunnels: glass-smooth.
  if (x > 1360 || z < -1340) return 0;
  let fade = 1;
  if (x > 1330) fade = Math.min(fade, smoothstep((1360 - x) / 30));
  if (z < -1310) fade = Math.min(fade, smoothstep((z + 1340) / 30));
  const hwyDist = distanceFromHighway(x, z);
  if (hwyDist <= 2) return 0;
  if (hwyDist < 28) fade = Math.min(fade, smoothstep((hwyDist - 2) / 26));
  if (fade <= 0) return 0;

  // Very gentle micro-surface variation on local streets (no jarring highway chatter).
  const rough = 0.75 + 0.35 * Math.sin(x * 0.021 + 1.3) * Math.sin(z * 0.017 + 0.4);
  let y =
    fade *
    rough *
    (0.008 * Math.sin(x * 0.47 + z * 0.31) * Math.sin(z * 0.41 - x * 0.19 + 2) +
      0.003 * Math.sin(x * 1.37 - z * 0.83 + 0.7) * Math.sin(z * 1.21 + x * 0.52));
  const list = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (!list) return y;
  for (const f of list) {
    const ox = x - f.x;
    const oz = z - f.z;
    const u = Math.abs(ox * f.dx + oz * f.dz) / f.along;
    const v = Math.abs(oz * f.dx - ox * f.dz) / f.across;
    if (u >= 1 || v >= 1) continue;
    y += fade * f.height * (0.5 + 0.5 * Math.cos(Math.PI * u)) * Math.min(1, (1 - v) * 3);
  }
  return y;
}

// --- For the eyes ------------------------------------------------------------

/** Drawn in squares this big, so what is out of view or too far to make out is skipped. */
const TILE = 340;
const WEAR_RANGE = 120;

export function* buildWear(scene: THREE.Scene, land: Land, shaded: (material: THREE.Material) => void): Generator<void, THREE.Mesh[]> {
  const tiles = new Map<string, Batch>();
  const looks = makeRandom(811);
  const vary = (a: number, b: number) => a + looks() * (b - a);

  let painted = 0;
  for (const m of placed) {
    if (++painted % 32 === 0) yield;
    const name = `${Math.floor(m.x / TILE)},${Math.floor(m.z / TILE)}`;
    let batch = tiles.get(name);
    if (!batch) tiles.set(name, (batch = new Batch()));
    const to = batch;
    const outside = outsideCity(m.x, m.z) > 0;
    const spot = (u: number, v: number): [number, number] => [m.x + m.dx * u - m.dz * v, m.z + m.dz * u + m.dx * v];
    /** A flat convex shape on the road, from offsets along and across it. */
    const shape = (points: [number, number][], color: number, lift: number) => {
      const fan = (piece: number[][]) => {
        for (let i = 1; i + 1 < piece.length; i += 2) {
          to.quad(piece[0], piece[i], piece[i + 1], piece[Math.min(i + 2, piece.length - 1)], [0, 1, 0], color);
        }
      };
      // Counter-clockwise from above, whichever way it was drawn.
      const flat = points.map(([u, v]) => spot(u, v)).reverse();
      if (!outside) fan(flat.map(([x, z]) => [x, 0.016 + lift, z]));
      else {
        land.drape(flat, (piece) => {
          for (const p of piece) p[1] += 0.052 + lift;
          fan(piece);
        });
      }
    };
    const blob = (scale: number, sides: number, rough: number): [number, number][] =>
      Array.from({ length: sides }, (_, i) => {
        const a = (i / sides) * Math.PI * 2;
        const r = scale * vary(1 - rough, 1);
        return [Math.cos(a) * m.along * r, Math.sin(a) * m.across * r];
      });

    if (m.kind === "patch") {
      const skew = vary(-0.15, 0.15);
      const [l, w] = [m.along, m.across];
      shape([[-l, -w], [l + skew, -w], [l, w], [-l - skew, w]], looks() < 0.65 ? TAR : TAR_OLD, 0);
    } else if (m.kind === "crack") {
      let [u, v] = [-m.along, vary(-m.across, m.across)];
      while (u < m.along) {
        const [u1, v1] = [u + vary(0.4, 1.1), clamp(v + vary(-0.5, 0.5), -m.across, m.across)];
        const w = vary(0.02, 0.05);
        shape([[u, v - w], [u1, v1 - w], [u1, v1 + w], [u, v + w]], CRACK, 0.001);
        [u, v] = [u1, v1];
      }
    } else if (m.kind === "cover") {
      shape(blob(1.2, 8, 0), TAR, 0.001);
      shape(blob(1, 8, 0), IRON, 0.003);
    } else if (m.kind === "fray") {
      // The verge creeping in: a flat wedge from the edge of the road.
      const [l, w, s] = [m.along, m.across, m.side];
      const bite: [number, number][] = [[-l, 0.15 * s], [l, 0.15 * s], [l * vary(0.1, 0.6), -w * s], [-l * vary(0.1, 0.6), -w * s * vary(0.6, 1)]];
      shape(s > 0 ? bite.reverse() : bite, VERGE, 0);
    } else {
      const n = Math.round((m.across * 2) / 0.9);
      for (let i = 0; i < n; i++) {
        const [v0, v1] = [-m.across + (2 * m.across * i) / n, -m.across + (2 * m.across * (i + 1)) / n];
        const color = i % 2 ? HUMP_STRIPE : HUMP;
        const ground = outside ? land.heightAt(m.x, m.z) + 0.035 : 0;
        const p = (u: number, v: number, y: number) => {
          const [x, z] = spot(u, v);
          return [x, (outside ? land.heightAt(x, z) + 0.035 : ground) + y, z];
        };
        const rows: [number, number][] = [[-m.along, 0.01], [-m.along * 0.4, m.height], [m.along * 0.4, m.height], [m.along, 0.01]];
        for (let k = 0; k < 3; k++) {
          const [[u0, y0], [u1, y1]] = [rows[k], rows[k + 1]];
          const slope = (y0 - y1) / (u1 - u0);
          to.quad(p(u0, v1, y0), p(u1, v1, y1), p(u1, v0, y1), p(u0, v0, y0), [m.dx * slope * 3, 1, m.dz * slope * 3], color);
        }
      }
    }
  }

  const material = new THREE.MeshLambertMaterial({
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -10,
  });
  shaded(material);
  const meshes: THREE.Mesh[] = [];
  for (const batch of tiles.values()) {
    const mesh = new THREE.Mesh(batch.build(), material);
    mesh.geometry.computeBoundingSphere();
    scene.add(mesh);
    meshes.push(mesh);
    yield;
  }
  return meshes;
}

export function showWearNear(tiles: readonly THREE.Mesh[], eye: THREE.Vector3): void {
  for (const mesh of tiles) {
    const { center, radius } = mesh.geometry.boundingSphere!;
    mesh.visible = Math.hypot(center.x - eye.x, center.z - eye.z) - radius < WEAR_RANGE;
  }
}

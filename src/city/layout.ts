/**
 * The city plan: pure data and lookups, no rendering or physics.
 *
 * Streets sit on an irregular grid. Two places drop the grid entirely — the
 * harbour yard and the hill park — so the map has somewhere to drive that is
 * not a street. A river splits the city, and only five streets cross it.
 *
 * World axes: +X is east, +Z is south, so the car's -Z forward faces north.
 */

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface Street {
  at: number;
  width: number;
  name: string;
}

export type District = "Downtown" | "Old Town" | "Eastside" | "Riverside" | "Harbour" | "Hill Park";

/** North-south streets, by x. */
export const AVENUES: readonly Street[] = [
  { at: -520, width: 24, name: "West Ring" },
  { at: -400, width: 16, name: "Lantern Street" },
  { at: -300, width: 16, name: "Foundry Street" },
  { at: -200, width: 16, name: "Long Drop" },
  { at: -100, width: 16, name: "Mercer Street" },
  { at: 0, width: 24, name: "Central Avenue" },
  { at: 110, width: 16, name: "Exchange Street" },
  { at: 220, width: 16, name: "Garden Street" },
  { at: 370, width: 16, name: "Orchard Street" },
  { at: 520, width: 24, name: "East Ring" },
];

/** East-west streets, by z. */
export const CROSS_STREETS: readonly Street[] = [
  { at: -520, width: 24, name: "North Ring" },
  { at: -420, width: 16, name: "Station Road" },
  { at: -330, width: 16, name: "Theatre Row" },
  { at: -240, width: 24, name: "Grand Street" },
  { at: -150, width: 16, name: "Market Street" },
  { at: -50, width: 18, name: "North Quay" },
  { at: 70, width: 18, name: "South Quay" },
  { at: 190, width: 16, name: "Mill Lane" },
  { at: 310, width: 16, name: "Cooper Road" },
  { at: 410, width: 16, name: "Kiln Road" },
  { at: 520, width: 24, name: "South Ring" },
];

export const CITY_HALF = 548; // the perimeter wall
export const WORLD_HALF = 620; // how far the ground slabs reach
export const RIVER = { z0: -20, z1: 40, waterY: -5 };
export const KERB_HEIGHT = 0.12;
export const SIDEWALK = 5;

/** Avenue indices that cross the river. Central Avenue is the drawbridge. */
export const BRIDGES: readonly number[] = [0, 2, 5, 7, 9];
export const DRAWBRIDGE = 5;
/** Long Drop has no bridge — it has ramps. */
export const RIVER_JUMP = 3;

const RIVER_ROW = 5; // cell row between North Quay and South Quay

interface CellRegion {
  i0: number;
  i1: number;
  j0: number;
  j1: number;
}

// Cell ranges (inclusive) that are merged into one open space.
const HARBOUR_CELLS: CellRegion = { i0: 0, i1: 1, j0: 7, j1: 9 };
const PARK_CELLS: CellRegion = { i0: 7, i1: 8, j0: 6, j1: 9 };

const inCells = (r: CellRegion, i: number, j: number) =>
  i >= r.i0 && i <= r.i1 && j >= r.j0 && j <= r.j1;

function mergedRect(r: CellRegion): Rect {
  return {
    x0: AVENUES[r.i0].at + AVENUES[r.i0].width / 2,
    x1: AVENUES[r.i1 + 1].at - AVENUES[r.i1 + 1].width / 2,
    z0: CROSS_STREETS[r.j0].at + CROSS_STREETS[r.j0].width / 2,
    z1: CROSS_STREETS[r.j1 + 1].at - CROSS_STREETS[r.j1 + 1].width / 2,
  };
}

export const HARBOUR = mergedRect(HARBOUR_CELLS);
export const PARK = mergedRect(PARK_CELLS);

// --- Street graph ----------------------------------------------------------

export interface Node {
  id: number;
  i: number;
  j: number;
  x: number;
  z: number;
  /** Half-extents of the junction box. */
  hx: number;
  hz: number;
  edges: Edge[];
  signal: boolean;
}

export interface Edge {
  a: Node;
  b: Node;
  axis: "x" | "z";
  width: number;
  street: Street;
  /** Bridge deck rather than ground. */
  bridge: boolean;
  /** Traffic stays off the drawbridge. */
  traffic: boolean;
}

export const NODES: Node[] = [];
export const EDGES: Edge[] = [];

const nodeGrid: Node[][] = AVENUES.map((avenue, i) =>
  CROSS_STREETS.map((street, j) => {
    const node: Node = {
      id: NODES.length,
      i,
      j,
      x: avenue.at,
      z: street.at,
      hx: avenue.width / 2,
      hz: street.width / 2,
      edges: [],
      signal: false,
    };
    NODES.push(node);
    return node;
  }),
);

function link(a: Node, b: Node, axis: "x" | "z", street: Street, bridge: boolean, traffic: boolean) {
  const edge: Edge = { a, b, axis, width: street.width, street, bridge, traffic };
  a.edges.push(edge);
  b.edges.push(edge);
  EDGES.push(edge);
}

// A street segment disappears when the cells on both sides belong to one region.
const swallowed = (i0: number, j0: number, i1: number, j1: number) =>
  [HARBOUR_CELLS, PARK_CELLS].some((r) => inCells(r, i0, j0) && inCells(r, i1, j1));

for (let i = 0; i < AVENUES.length; i++) {
  for (let j = 0; j < CROSS_STREETS.length - 1; j++) {
    const crossing = j === RIVER_ROW;
    if (crossing && !BRIDGES.includes(i)) continue;
    if (swallowed(i - 1, j, i, j)) continue;
    link(nodeGrid[i][j], nodeGrid[i][j + 1], "z", AVENUES[i], crossing, !(crossing && i === DRAWBRIDGE));
  }
}
for (let j = 0; j < CROSS_STREETS.length; j++) {
  for (let i = 0; i < AVENUES.length - 1; i++) {
    if (swallowed(i, j - 1, i, j)) continue;
    link(nodeGrid[i][j], nodeGrid[i + 1][j], "x", CROSS_STREETS[j], false, true);
  }
}
for (const node of NODES) node.signal = node.edges.length >= 3;

export const nodeAt = (i: number, j: number): Node => nodeGrid[i][j];

// --- Blocks ----------------------------------------------------------------

export interface Block extends Rect {
  district: District;
}

export const BLOCKS: Block[] = [];
for (let i = 0; i < AVENUES.length - 1; i++) {
  for (let j = 0; j < CROSS_STREETS.length - 1; j++) {
    if (j === RIVER_ROW || inCells(HARBOUR_CELLS, i, j) || inCells(PARK_CELLS, i, j)) continue;
    const rect = mergedRect({ i0: i, i1: i, j0: j, j1: j });
    BLOCKS.push({ ...rect, district: districtAt((rect.x0 + rect.x1) / 2, (rect.z0 + rect.z1) / 2) });
  }
}

export function districtAt(x: number, z: number): District {
  if (z > 10) {
    if (x > 220 && z > 60) return "Hill Park";
    if (x < -200) return "Harbour";
    return "Riverside";
  }
  if (x < -200) return "Old Town";
  if (x > 220) return "Eastside";
  return "Downtown";
}

// --- Lookups ---------------------------------------------------------------

export interface RoadPoint {
  edge: Edge;
  x: number;
  z: number;
  distance: number;
}

/** Closest point on any street centreline. */
export function nearestRoad(x: number, z: number, allowBridges = true): RoadPoint {
  let best: RoadPoint | null = null;
  for (const edge of EDGES) {
    if (edge.bridge && !allowBridges) continue;
    const px = edge.axis === "x" ? clamp(x, edge.a.x, edge.b.x) : edge.a.x;
    const pz = edge.axis === "z" ? clamp(z, edge.a.z, edge.b.z) : edge.a.z;
    const distance = Math.hypot(x - px, z - pz);
    if (!best || distance < best.distance) best = { edge, x: px, z: pz, distance };
  }
  return best!;
}

/** Seeded generator: the same city every time. */
export function makeRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

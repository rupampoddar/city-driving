import {
  AVENUES, BRIDGES, CROSS_STREETS, DRAWBRIDGE, GRID_DISTRICTS, HARBOUR_CELLS, OUTER_DISTRICTS, PARK_CELLS, RIVER_ROW,
  type CellRegion, type District, type Street,
} from "./plan";
export {
  AVENUES, BRIDGES, CITY_HALF, CROSS_STREETS, DRAWBRIDGE, KERB_HEIGHT, RIVER, RIVER_JUMP,
  SIDEWALK, WORLD_HALF, type District, type Street,
} from "./plan";

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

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

function covers(x: number, z: number) {
  return ({ bounds: [x0, z0, x1, z1] }: { bounds: readonly number[] }) => x >= x0 && z >= z0 && x <= x1 && z <= z1;
}

export function outerDistrictAt(x: number, z: number): string {
  return OUTER_DISTRICTS.find(covers(x, z))?.name ?? "Pine Ridge";
}

/** The six original districts also select the architecture inside the grid. */
export function districtAt(x: number, z: number): District {
  return GRID_DISTRICTS.find(covers(x, z))?.name ?? "Downtown";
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

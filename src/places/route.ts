/** Coordinates shared by the game, editor and every inter-place corridor. */
export type Point = readonly [number, number];
export type PlaceKind = "city" | "desert" | "mountain";

export const MOUTH_CITY = 2780;
export const MOUTH_DESERT = MOUTH_CITY + 450;
export const TUNNEL_Z = -240;
export const TUNNEL_Y = 64;
export const TUNNEL_HALF = 8;
export const REPEAT = 24;
export const MIDPOINT = (MOUTH_CITY + MOUTH_DESERT) / 2;

export const CITY_NAME = "The city";
export const DESERT_NAME = "Redrock Flats";
export const MOUNTAIN_NAME = "Highcrest";

export const DESERT_BOUNDS = { x0: MOUTH_DESERT - 30, x1: 5980, z0: -1040, z1: 650 };
export const MOUNTAIN_BOUNDS = { x0: 260, x1: 2180, z0: -5680, z1: -3506 };

export const HC_TUNNEL_CITY_Z = -3050;
export const HC_TUNNEL_MOUNTAIN_Z = HC_TUNNEL_CITY_Z - 456;
export const HC_TUNNEL_X = 1420;
export const HC_TUNNEL_Y = 148;

export const PASS_GALLERY_CITY_Z = -3360;
export const PASS_GALLERY_MOUNTAIN_Z = PASS_GALLERY_CITY_Z - 228;
export const PASS_GALLERY_X = 560;
export const PASS_GALLERY_Y = 214;
export const PASS_HALF = 6.2;

export interface RoadPoint { x: number; y: number; z: number }
export type Route = readonly RoadPoint[];
export const ease = (t: number) => t * t * (3 - 2 * t);

export type CorridorId = "redrock" | "highcrest-freeway" | "pine-ridge-pass";

export interface Corridor {
  readonly id: CorridorId;
  readonly name: string;
  readonly roadName: string;
  readonly from: PlaceKind;
  readonly to: PlaceKind;
  readonly axis: "x" | "z";
  /** Sign of movement along `axis` when travelling `from` -> `to`. */
  readonly dir: 1 | -1;
  readonly startCoord: number;
  readonly endCoord: number;
  readonly midCoord: number;
  readonly hideHalf: number;
  readonly repeat: number;
  readonly y: number;
  readonly half: number;
  readonly height: number;
  readonly style: "tunnel" | "gallery";
  readonly route: Route;
}

export const tunnel: Route = Array.from({ length: 76 }, (_, i) => {
  const s = i * 6;
  const bendLength = 126;
  const bendAt = (distance: number) => 23 * (1 + Math.cos(Math.PI * distance / bendLength));
  const remaining = MOUTH_DESERT - MOUTH_CITY - s;
  const bend = s < bendLength ? -bendAt(s) : remaining < bendLength ? bendAt(remaining) : 0;
  return { x: MOUTH_CITY + s, y: TUNNEL_Y, z: TUNNEL_Z + bend };
});

export const highcrestTunnel: Route = Array.from({ length: 77 }, (_, i) => {
  const s = i * 6;
  const length = HC_TUNNEL_CITY_Z - HC_TUNNEL_MOUNTAIN_Z;
  const bendLength = 126;
  const bendAt = (distance: number) => 23 * (1 + Math.cos(Math.PI * distance / bendLength));
  const remaining = length - s;
  const bend = s < bendLength ? -bendAt(s) : remaining < bendLength ? bendAt(remaining) : 0;
  return { x: HC_TUNNEL_X + bend, y: HC_TUNNEL_Y, z: HC_TUNNEL_CITY_Z - s };
});

export const pineRidgeGallery: Route = Array.from({ length: 39 }, (_, i) => {
  const s = i * 6;
  const length = PASS_GALLERY_CITY_Z - PASS_GALLERY_MOUNTAIN_Z;
  const bendLength = 90;
  const bendAt = (distance: number) => 24 * (1 + Math.cos(Math.PI * distance / bendLength));
  const dipAt = (distance: number) => 1.6 * (1 + Math.cos(Math.PI * distance / bendLength));
  const remaining = length - s;
  const bend = s < bendLength ? -bendAt(s) : remaining < bendLength ? bendAt(remaining) : 0;
  const dip = s < bendLength ? dipAt(s) : remaining < bendLength ? dipAt(remaining) : 0;
  return { x: PASS_GALLERY_X + bend, y: PASS_GALLERY_Y - dip, z: PASS_GALLERY_CITY_Z - s };
});

export const REDROCK_CORRIDOR: Corridor = {
  id: "redrock",
  name: "Redrock Tunnel",
  roadName: "Redrock Highway",
  from: "city",
  to: "desert",
  axis: "x",
  dir: 1,
  startCoord: MOUTH_CITY,
  endCoord: MOUTH_DESERT,
  midCoord: MIDPOINT,
  hideHalf: 76,
  repeat: REPEAT,
  y: TUNNEL_Y,
  half: TUNNEL_HALF,
  height: 8,
  style: "tunnel",
  route: tunnel,
};

export const HIGHCREST_TUNNEL_CORRIDOR: Corridor = {
  id: "highcrest-freeway",
  name: "Highcrest Tunnel",
  roadName: "Highcrest Freeway",
  from: "city",
  to: "mountain",
  axis: "z",
  dir: -1,
  startCoord: HC_TUNNEL_CITY_Z,
  endCoord: HC_TUNNEL_MOUNTAIN_Z,
  midCoord: (HC_TUNNEL_CITY_Z + HC_TUNNEL_MOUNTAIN_Z) / 2,
  hideHalf: 76,
  repeat: 24,
  y: HC_TUNNEL_Y,
  half: TUNNEL_HALF,
  height: 8,
  style: "tunnel",
  route: highcrestTunnel,
};

export const PINE_RIDGE_GALLERY_CORRIDOR: Corridor = {
  id: "pine-ridge-pass",
  name: "Pine Ridge Gallery",
  roadName: "Pine Ridge Pass",
  from: "city",
  to: "mountain",
  axis: "z",
  dir: -1,
  startCoord: PASS_GALLERY_CITY_Z,
  endCoord: PASS_GALLERY_MOUNTAIN_Z,
  midCoord: (PASS_GALLERY_CITY_Z + PASS_GALLERY_MOUNTAIN_Z) / 2,
  hideHalf: 22,
  repeat: 12,
  y: PASS_GALLERY_Y,
  half: PASS_HALF,
  height: 6.8,
  style: "gallery",
  route: pineRidgeGallery,
};

export const CORRIDORS: readonly Corridor[] = [
  REDROCK_CORRIDOR,
  HIGHCREST_TUNNEL_CORRIDOR,
  PINE_RIDGE_GALLERY_CORRIDOR,
];

export function corridorsFor(kind: PlaceKind): Corridor[] {
  return CORRIDORS.filter((c) => c.from === kind || c.to === kind);
}

export function placeLabel(kind: PlaceKind): string {
  return kind === "city" ? CITY_NAME : kind === "desert" ? DESERT_NAME : MOUNTAIN_NAME;
}

const exit = tunnel[tunnel.length - 1];
const loopX = MOUTH_DESERT + 2355;
const loopRadius = 54;
function highwayPoint(t: number): RoadPoint {
  return {
    x: exit.x + (loopX - exit.x) * t,
    y: exit.y + 24 * Math.sin(Math.PI * t) ** 2 * Math.cos(t * Math.PI * 2) + 33 * Math.sin(Math.PI * t) ** 2 * Math.exp(-((t - 0.28) ** 2) / 0.013),
    z: exit.z + 64 * Math.sin(t * Math.PI * 2) ** 3,
  };
}
const mergeStart = 0.94;
export const desertHighway: Route = [
  ...Array.from({ length: 60 }, (_, i) => highwayPoint(i / 59)),
  ...Array.from({ length: 20 }, (_, i) => {
    const angle = (i + 1) * Math.PI / 20;
    return {
      x: loopX + loopRadius * Math.sin(angle),
      z: exit.z + loopRadius * (1 - Math.cos(angle)),
      y: exit.y,
    };
  }),
  ...Array.from({ length: 18 }, (_, i) => {
    const progress = (i + 1) / 18;
    const road = highwayPoint(1 - (1 - mergeStart) * progress);
    return { ...road, z: road.z + loopRadius * 2 * ease(1 - progress) };
  }),
];

export interface RoadSpot extends RoadPoint {
  dx: number;
  dz: number;
  distance: number;
  half: number;
  name: string;
}

export function nearestOn(route: Route, x: number, z: number, half = TUNNEL_HALF, name = "Redrock Highway"): RoadSpot {
  let closest = Infinity;
  let segment = 1;
  let along = 0;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1], b = route[i];
    const dx = b.x - a.x, dz = b.z - a.z;
    const denom = dx * dx + dz * dz || 1;
    const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / denom));
    const ex = x - (a.x + dx * t), ez = z - (a.z + dz * t);
    const d = ex * ex + ez * ez;
    if (d >= closest) continue;
    closest = d;
    segment = i;
    along = t;
  }
  const a = route[segment - 1], b = route[segment];
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = Math.hypot(dx, dz) || 1;
  return {
    x: a.x + dx * along, y: a.y + (b.y - a.y) * along, z: a.z + dz * along,
    dx: dx / length, dz: dz / length, distance: Math.sqrt(closest), half, name,
  };
}

export function tunnelRoad(x: number, z: number): RoadSpot {
  return nearestOn(tunnel, x, z, TUNNEL_HALF, "Redrock Tunnel");
}

export function corridorRoad(corridor: Corridor, x: number, z: number): RoadSpot {
  return nearestOn(corridor.route, x, z, corridor.half, corridor.name);
}

/** Find the corridor the player is currently inside, if any. */
export function activeCorridorAt(kind: PlaceKind, x: number, y: number, z: number): Corridor | undefined {
  for (const corridor of corridorsFor(kind)) {
    const coord = corridor.axis === "x" ? x : z;
    const pastStart = (coord - corridor.startCoord) * corridor.dir > 0;
    const beforeEnd = (corridor.endCoord - coord) * corridor.dir > 0;
    if (!pastStart || !beforeEnd) continue;
    if (Math.abs(y - corridor.y) > 7) continue;
    if (corridorRoad(corridor, x, z).distance < corridor.half + 1.2) return corridor;
  }
  return undefined;
}

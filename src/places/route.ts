/** Coordinates shared by the game, editor and both sides of the tunnel. */
export type Point = readonly [number, number];
export const MOUTH_CITY = 2780;
export const MOUTH_DESERT = MOUTH_CITY + 450;
export const TUNNEL_Z = -240;
export const TUNNEL_Y = 64;
export const TUNNEL_HALF = 8;
export const REPEAT = 24;
export const MIDPOINT = (MOUTH_CITY + MOUTH_DESERT) / 2;
export const DESERT_NAME = "Redrock Flats";
export const CITY_NAME = "The city";

export interface DesertPlan {
  rocks: { x: number; z: number; size: number }[];
}

export const DESERT_BOUNDS = { x0: MOUTH_DESERT - 30, x1: 5980, z0: -1040, z1: 650 };
export interface RoadPoint { x: number; y: number; z: number }
export type Route = readonly RoadPoint[];
export const ease = (t: number) => t * t * (3 - 2 * t);

export const tunnel: Route = Array.from({ length: 76 }, (_, i) => {
  const s = i * 6;
  const bendLength = 126;
  const bendAt = (distance: number) => 23 * (1 + Math.cos(Math.PI * distance / bendLength));
  const remaining = MOUTH_DESERT - MOUTH_CITY - s;
  const bend = s < bendLength ? -bendAt(s) : remaining < bendLength ? bendAt(remaining) : 0;
  return { x: MOUTH_CITY + s, y: TUNNEL_Y, z: TUNNEL_Z + bend };
});

const exit = tunnel[tunnel.length - 1];
const loopX = MOUTH_DESERT + 2355;
const loopRadius = 54;
function highwayPoint(t: number): RoadPoint {
  return {
    x: exit.x + (loopX - exit.x) * t,
    y: exit.y + 8 * Math.sin(Math.PI * t) ** 2 * Math.cos(t * Math.PI * 2),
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
    const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
    const ex = x - (a.x + dx * t), ez = z - (a.z + dz * t);
    const d = ex * ex + ez * ez;
    if (d >= closest) continue;
    closest = d;
    segment = i;
    along = t;
  }
  const a = route[segment - 1], b = route[segment];
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = Math.hypot(dx, dz);
  return {
    x: a.x + dx * along, y: a.y + (b.y - a.y) * along, z: a.z + dz * along,
    dx: dx / length, dz: dz / length, distance: Math.sqrt(closest), half, name,
  };
}

export function tunnelRoad(x: number, z: number): RoadSpot {
  return nearestOn(tunnel, x, z, TUNNEL_HALF, "Redrock Tunnel");
}

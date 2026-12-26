import plan from "./highcrest.json";
import { PASS_HALF, TUNNEL_HALF, highcrestTunnel, nearestOn, pineRidgeGallery, type RoadPoint, type RoadSpot, type Route } from "./route";

export interface Chalet {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  yaw: number;
}

export interface AlpineRock {
  x: number;
  z: number;
  size: number;
}

export interface MountainPlan {
  chalets: Chalet[];
  rocks: AlpineRock[];
}

export const mountainPlan = plan as MountainPlan;

export const LAKE = { x: 970, z: -5175, rx: 310, rz: 185, y: 98 };

export const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
export const smooth = (t: number) => {
  const u = clamp01(t);
  return u * u * (3 - 2 * u);
};

/** Smooth Catmull-Rom interpolation in 3D, resampled to roughly `spacing` metres. */
export function buildSplineRoute(control: readonly RoadPoint[], spacing = 10, closed = false): Route {
  const n = control.length;
  const at = (k: number) => (closed ? control[(k + n) % n] : control[Math.max(0, Math.min(n - 1, k))]);
  const dense: RoadPoint[] = [];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
    const per = 20;
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const interp = (v0: number, v1: number, v2: number, v3: number) =>
        0.5 * (
          2 * v1 +
          (v2 - v0) * t +
          (2 * v0 - 5 * v1 + 4 * v2 - v3) * t * t +
          (3 * v1 - v0 - 3 * v2 + v3) * t ** 3
        );
      dense.push({
        x: interp(a.x, b.x, c.x, d.x),
        y: interp(a.y, b.y, c.y, d.y),
        z: interp(a.z, b.z, c.z, d.z),
      });
    }
  }
  dense.push(closed ? control[0] : control[n - 1]);

  const dists = [0];
  for (let i = 1; i < dense.length; i++) {
    dists.push(dists[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].z - dense[i - 1].z));
  }
  const total = dists[dists.length - 1];
  const steps = Math.max(2, Math.round(total / spacing));
  const out: RoadPoint[] = [];
  let j = 0;
  for (let i = 0; i <= steps; i++) {
    if (i === steps) {
      out.push(closed ? out[0] : control[n - 1]);
      continue;
    }
    const target = (total * i) / steps;
    while (j < dists.length - 2 && dists[j + 1] < target) j++;
    const span = dists[j + 1] - dists[j] || 1;
    const t = (target - dists[j]) / span;
    out.push({
      x: dense[j].x + (dense[j + 1].x - dense[j].x) * t,
      y: dense[j].y + (dense[j + 1].y - dense[j].y) * t,
      z: dense[j].z + (dense[j + 1].z - dense[j].z) * t,
    });
  }
  return out;
}

const tunnelMouth = highcrestTunnel[highcrestTunnel.length - 1]; // (1466, 148, -3506)
const galleryMouth = pineRidgeGallery[pineRidgeGallery.length - 1]; // (608, 210.8, -3588)

/** Key shared town junctions so every street meets flush with zero steps. */
export const TOWN_SQUARE = { x: 1340, y: 138, z: -4875 };
export const LOWER_WEST = { x: 1180, y: 140, z: -4848 };
export const UPPER_WEST = { x: 1080, y: 176, z: -4475 };
export const UPPER_MID = { x: 1245, y: 174, z: -4462 };
export const BELLTOWER = { x: 1385, y: 189, z: -4315 };
export const PIER_SPOT = { x: 965, y: 103, z: -5392 };

/** Fast mountain-side freeway (~1.65 km) from Highcrest Tunnel to Town Square. */
export const mountainFreeway: Route = buildSplineRoute([
  tunnelMouth,
  { x: tunnelMouth.x, y: tunnelMouth.y, z: tunnelMouth.z - 42 },
  { x: 1515, y: 151, z: -3720 },
  { x: 1640, y: 155, z: -4020 },
  { x: 1700, y: 154, z: -4350 },
  { x: 1625, y: 147, z: -4660 },
  { x: 1485, y: 140, z: -4840 },
  TOWN_SQUARE,
], 12);

/** Slow twisty pass (~1.25 km) from Pine Ridge Gallery down to Upper Terrace. */
export const mountainPass: Route = buildSplineRoute([
  galleryMouth,
  { x: galleryMouth.x, y: galleryMouth.y, z: galleryMouth.z - 36 },
  { x: 625, y: 206, z: -3730 },
  { x: 750, y: 198, z: -3895 },
  { x: 665, y: 190, z: -4085 },
  { x: 805, y: 184, z: -4255 },
  { x: 955, y: 179, z: -4385 },
  UPPER_WEST,
], 10);

/** Steep, twisting alpine switchbacks stepping down Upper -> Mid -> Lower Terrace. */
export const terraceStreet: Route = buildSplineRoute([
  UPPER_WEST,
  UPPER_MID,
  { x: 1415, y: 171, z: -4510 },
  { x: 1535, y: 164, z: -4585 },
  { x: 1470, y: 160, z: -4635 },
  { x: 1320, y: 156, z: -4658 },
  { x: 1150, y: 151, z: -4702 },
  { x: 1035, y: 145, z: -4772 },
  { x: 1085, y: 142, z: -4825 },
  LOWER_WEST,
  TOWN_SQUARE,
], 9);

/** Lakeside loop dropping from Town Square around Lake Highcrest and back to Lower Terrace. */
export const lakeLoop: Route = buildSplineRoute([
  TOWN_SQUARE,
  { x: 1435, y: 129, z: -4985 },
  { x: 1412, y: 117, z: -5145 },
  { x: 1305, y: 106, z: -5295 },
  { x: 1145, y: 103, z: -5385 },
  PIER_SPOT,
  { x: 785, y: 103, z: -5350 },
  { x: 645, y: 104, z: -5235 },
  { x: 635, y: 105, z: -5085 },
  { x: 750, y: 111, z: -4965 },
  { x: 925, y: 122, z: -4910 },
  { x: 1075, y: 132, z: -4872 },
  LOWER_WEST,
], 10);

/** Short scenic climb from Upper Terrace to Belltower Overlook. */
export const overlookSpur: Route = buildSplineRoute([
  UPPER_MID,
  { x: 1272, y: 179, z: -4395 },
  { x: 1335, y: 185, z: -4348 },
  BELLTOWER,
], 9);

export interface MountainRoadDef {
  readonly name: string;
  readonly route: Route;
  readonly half: number;
  readonly guard: boolean;
  readonly guide: boolean;
}

export const MOUNTAIN_ROADS: readonly MountainRoadDef[] = [
  { name: "Highcrest Freeway", route: mountainFreeway, half: TUNNEL_HALF, guard: true, guide: true },
  { name: "Pine Ridge Pass", route: mountainPass, half: PASS_HALF, guard: true, guide: true },
  { name: "Terrace Way", route: terraceStreet, half: 6, guard: false, guide: false },
  { name: "Lakefront Road", route: lakeLoop, half: 6, guard: false, guide: false },
  { name: "Belltower Lane", route: overlookSpur, half: 5.5, guard: false, guide: false },
];

export const mountainMarkers = [
  { name: "Town Square", x: TOWN_SQUARE.x, z: TOWN_SQUARE.z },
  { name: "Panorama Ridge", x: UPPER_MID.x, z: UPPER_MID.z },
  { name: "Belltower Overlook", x: BELLTOWER.x, z: BELLTOWER.z },
  { name: "Lake Highcrest", x: LAKE.x, z: LAKE.z },
  { name: "Lakeside Pier", x: PIER_SPOT.x, z: PIER_SPOT.z },
] as const;

/** Normalized distance from the lake's shoreline (< 1 is water). */
export function lakeRadius(x: number, z: number): number {
  const dx = (x - LAKE.x) / LAKE.rx;
  const dz = (z - LAKE.z) / LAKE.rz;
  const angle = Math.atan2(dz, dx);
  const wobble = 1 + 0.08 * Math.sin(angle * 3 + 0.5) + 0.05 * Math.cos(angle * 2 - 0.8);
  return Math.hypot(dx, dz) / wobble;
}

export function nearestMountainRoad(x: number, z: number): RoadSpot {
  let best = nearestOn(MOUNTAIN_ROADS[0].route, x, z, MOUNTAIN_ROADS[0].half, MOUNTAIN_ROADS[0].name);
  for (let i = 1; i < MOUNTAIN_ROADS.length; i++) {
    const def = MOUNTAIN_ROADS[i];
    const spot = nearestOn(def.route, x, z, def.half, def.name);
    if (spot.distance < best.distance) best = spot;
  }
  return best;
}

/** Alpine peaks framing the north, west, and east skyline. */
export interface Peak { x: number; z: number; rx: number; rz: number; height: number }
export const PEAKS: readonly Peak[] = [
  { x: 520, z: -5560, rx: 320, rz: 240, height: 175 },
  { x: 1020, z: -5650, rx: 380, rz: 210, height: 195 },
  { x: 1580, z: -5560, rx: 360, rz: 250, height: 185 },
  { x: 1990, z: -5120, rx: 310, rz: 360, height: 165 },
  { x: 2040, z: -4350, rx: 310, rz: 420, height: 175 },
  { x: 1960, z: -3720, rx: 280, rz: 310, height: 145 },
  { x: 355, z: -4820, rx: 230, rz: 340, height: 155 },
  { x: 360, z: -4180, rx: 240, rz: 320, height: 135 },
  { x: 1060, z: -3850, rx: 290, rz: 280, height: 118 },
];

export const clockTower = { x: 1335, z: -4840 };
export const overLookJump = { x: 1388, z: -4312, yaw: 0.42, name: "Belltower Leap" };

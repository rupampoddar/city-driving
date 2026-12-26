import {
  LAKE,
  PEAKS,
  TOWN_SQUARE,
  lakeRadius,
  nearestMountainRoad,
  smooth,
} from "./mountain-features";
import {
  HIGHCREST_TUNNEL_CORRIDOR,
  MOUNTAIN_BOUNDS,
  PINE_RIDGE_GALLERY_CORRIDOR,
  corridorRoad,
} from "./route";

export const M_GRID_X = 224;
export const M_GRID_Z = 256;
export const M_DX = (MOUNTAIN_BOUNDS.x1 - MOUNTAIN_BOUNDS.x0) / M_GRID_X;
export const M_DZ = (MOUNTAIN_BOUNDS.z1 - MOUNTAIN_BOUNDS.z0) / M_GRID_Z;

/** Continuous alpine elevation for Highcrest, graded cleanly to every terraced street and lake basin. */
export function alpineHeight(x: number, z: number): number {
  // General alpine slope: higher in the south (pass & upper terraces), dropping down toward Lake Highcrest in the north.
  const northSlope = smooth((-z - 3950) / 1150);
  const westTilt = smooth((980 - x) / 620);
  let y = 178 - northSlope * 68 + westTilt * 32;

  // Natural mountain undulation.
  y += 9 * Math.sin(x * 0.0085 + 0.6) * Math.cos(z * 0.0092 - 0.3)
    + 4.5 * Math.sin(x * 0.021 - z * 0.017);

  // Framing granite & snow peaks around the basin rim.
  for (const peak of PEAKS) {
    const dx = (x - peak.x) / peak.rx;
    const dz = (z - peak.z) / peak.rz;
    const r = Math.hypot(dx, dz);
    if (r >= 1.15) continue;
    const profile = (1 - smooth(r / 1.15)) ** 1.35;
    y += profile * peak.height;
  }

  // Carve the alpine lake basin cleanly below LAKE.y.
  const lr = lakeRadius(x, z);
  if (lr < 1.38) {
    const basin = 1 - smooth((lr - 0.84) / 0.54);
    const depth = lr < 0.85 ? LAKE.y - 11 * (1 - lr / 0.85) - 2 : LAKE.y - 2 + (lr - 0.85) * 14;
    y += (depth - y) * basin;
  }

  // Town Square gentle plaza shelf.
  const sqDist = Math.hypot((x - TOWN_SQUARE.x) / 54, (z - TOWN_SQUARE.z) / 42);
  if (sqDist < 1.4) {
    const pad = 1 - smooth((sqDist - 0.65) / 0.75);
    y += (TOWN_SQUARE.y - 0.22 - y) * pad;
  }

  // Press the mountainside to meet every road smoothly, with wide shoulders for chalets.
  const road = nearestMountainRoad(x, z);
  const margin = road.distance - road.half;
  if (margin < 48) {
    const flat = 1 - smooth((margin - 8) / 40);
    // Keep ground cleanly under the road strip so coarse terrain triangles never poke through asphalt.
    const inset = margin < 6 ? 0.65 : 0.65 * (1 - smooth((margin - 6) / 14));
    const target = road.y - inset;
    y += (target - y) * flat;
  }

  // Ensure the mountain roads never get buried by steep slopes.
  if (road.distance < road.half + 5) {
    y = Math.min(y, road.y - 0.55);
  }

  // Keep alpine terrain clear of both tunnel and snow-shed gallery interiors.
  for (const corridor of [HIGHCREST_TUNNEL_CORRIDOR, PINE_RIDGE_GALLERY_CORRIDOR]) {
    if (z < corridor.endCoord - 24) continue;
    const spot = corridorRoad(corridor, x, z);
    if (spot.distance < corridor.half + 24) {
      const clear = 1 - smooth((spot.distance - corridor.half - 8) / 16);
      y += (Math.min(y, spot.y - 1.5) - y) * clear;
    }
  }

  return y;
}

/** Exact barycentric match for the rendered/physics terrain PlaneGeometry triangles. */
export function mountainGroundHeight(x: number, z: number): number {
  const { x0, z0 } = MOUNTAIN_BOUNDS;
  const gx = Math.max(0, Math.min(M_GRID_X - 0.001, (x - x0) / M_DX));
  const gz = Math.max(0, Math.min(M_GRID_Z - 0.001, (z - z0) / M_DZ));
  const ix = Math.floor(gx), iz = Math.floor(gz);
  const u = gx - ix, v = gz - iz;
  const a = x0 + ix * M_DX, b = z0 + iz * M_DZ;
  const topRight = alpineHeight(a + M_DX, b), bottomLeft = alpineHeight(a, b + M_DZ);
  return u + v <= 1
    ? alpineHeight(a, b) * (1 - u - v) + topRight * u + bottomLeft * v
    : alpineHeight(a + M_DX, b + M_DZ) * (u + v - 1) + topRight * (1 - v) + bottomLeft * (1 - u);
}

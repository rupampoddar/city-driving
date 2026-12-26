import { lakeRadius, nearestMountainRoad, type AlpineRock, type Chalet, type MountainPlan } from "../places/mountain-features";
import { MOUNTAIN_BOUNDS } from "../places/route";

const inside = (x: number, z: number, margin = 25) => {
  const { x0, x1, z0, z1 } = MOUNTAIN_BOUNDS;
  return x >= x0 + margin && x <= x1 - margin && z >= z0 + margin && z <= z1 - margin;
};

export function validAlpineRock({ x, z, size }: AlpineRock): boolean {
  if (!inside(x, z) || !Number.isFinite(size) || size < 2 || size > 30) return false;
  if (lakeRadius(x, z) < 1.08) return false;
  const road = nearestMountainRoad(x, z);
  return road.distance > road.half + size + 3;
}

export function validChalet({ x, z, w, d, h, yaw }: Chalet): boolean {
  if (!inside(x, z, 35)) return false;
  if (![w, d, h, yaw].every(Number.isFinite)) return false;
  if (w < 8 || w > 36 || d < 7 || d > 24 || h < 5 || h > 20) return false;
  if (lakeRadius(x, z) < 1.12) return false;
  const reach = Math.hypot(w, d) / 2;
  const road = nearestMountainRoad(x, z);
  return road.distance > road.half + reach * 0.8 + 2;
}

export function validateMountain(plan: MountainPlan): boolean {
  return !!plan && typeof plan === "object" &&
    Object.keys(plan).every((key) => ["chalets", "rocks"].includes(key)) &&
    Array.isArray(plan.chalets) && plan.chalets.length <= 120 &&
    plan.chalets.every((c) => !!c && typeof c === "object" && Object.keys(c).length === 6 && validChalet(c)) &&
    Array.isArray(plan.rocks) && plan.rocks.length <= 120 &&
    plan.rocks.every((r) => !!r && typeof r === "object" && Object.keys(r).length === 3 && validAlpineRock(r));
}

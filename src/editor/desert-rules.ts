import { DESERT_BOUNDS, desertHighway, nearestOn, type DesertPlan } from "../places/route";

export function validRock({ x, z, size }: DesertPlan["rocks"][number]): boolean {
  const { x0, x1, z0, z1 } = DESERT_BOUNDS;
  return Number.isFinite(x) && x >= x0 && x <= x1 &&
    Number.isFinite(z) && z >= z0 && z <= z1 &&
    Number.isFinite(size) && size >= 1 && size <= 30 &&
    nearestOn(desertHighway, x, z).distance > 9 + size;
}

export function validateDesert(plan: DesertPlan): boolean {
  return !!plan && typeof plan === "object" && Object.keys(plan).length === 1 &&
    Array.isArray(plan.rocks) && plan.rocks.length <= 160 &&
    plan.rocks.every((rock) => !!rock && typeof rock === "object" && Object.keys(rock).length === 3 && validRock(rock));
}

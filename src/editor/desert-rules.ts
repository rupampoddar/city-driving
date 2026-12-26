import { bowl, jump, jumpMesas, rest, salt, town, type DesertPlan, type Mesa, type SaltSize } from "../places/desert-features";
import { DESERT_BOUNDS, desertHighway, nearestOn } from "../places/route";

const inside = (x: number, z: number, margin = 0) => {
  const { x0, x1, z0, z1 } = DESERT_BOUNDS;
  return x >= x0 + margin && x <= x1 - margin && z >= z0 + margin && z <= z1 - margin;
};

export function validRock({ x, z, size }: DesertPlan["rocks"][number]): boolean {
  return inside(x, z) && Number.isFinite(size) && size >= 1 && size <= 30 &&
    nearestOn(desertHighway, x, z).distance > 9 + size;
}

export function validMesa({ x, z, size, height }: Mesa): boolean {
  const clear = (cx: number, cz: number, rx: number, rz: number) =>
    Math.abs(x - cx) > rx + size || Math.abs(z - cz) > rz + size * 0.78;
  return size >= 30 && size <= 175 && height >= 8 && height <= 120 && inside(x, z, size) &&
    nearestOn(desertHighway, x, z).distance > size + 16 &&
    clear(salt.x, salt.z, 580, 285) &&
    clear(bowl.x, bowl.z, 339, 188) &&
    clear(town.x, town.z, 102, 125) &&
    clear(rest.x, rest.z - 38, 53, 19) &&
    clear(4315, jump.z, 135, 30) &&
    jumpMesas.every((mesa) => clear(mesa.x, mesa.z, mesa.size, 45));
}

export function validSalt({ rx, rz }: SaltSize): boolean {
  return rx >= 440 && rx <= 580 && rz >= 190 && rz <= 285;
}

export function validateDesert(plan: DesertPlan): boolean {
  return !!plan && typeof plan === "object" && Object.keys(plan).every((key) => ["rocks", "mesas", "salt"].includes(key)) &&
    Array.isArray(plan.rocks) && plan.rocks.length <= 160 &&
    plan.rocks.every((rock) => !!rock && typeof rock === "object" && Object.keys(rock).length === 3 && validRock(rock)) &&
    (plan.mesas === undefined || (Array.isArray(plan.mesas) && plan.mesas.length <= 48 &&
      plan.mesas.every((mesa) => !!mesa && typeof mesa === "object" && Object.keys(mesa).length === 4 && validMesa(mesa)))) &&
    (plan.salt === undefined || (!!plan.salt && typeof plan.salt === "object" &&
      Object.keys(plan.salt).length === 2 && validSalt(plan.salt)));
}

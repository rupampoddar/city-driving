import raw from "./desert.json" with { type: "json" };
import { desertHighway, ease, nearestOn, TUNNEL_Y, type RoadPoint } from "./route";

export interface Mesa { x: number; z: number; size: number; height: number }
export interface SaltSize { rx: number; rz: number }
export interface DesertPlan {
  rocks: { x: number; z: number; size: number }[];
  mesas?: Mesa[];
  salt?: SaltSize;
}

export const desertPlan: DesertPlan = raw;
export const salt = { x: 5000, z: 327, rx: 540, rz: 263, ...desertPlan.salt, name: "Salt Flat" };
export const bowl = { x: 5200, z: -702, straight: 152, radius: 157, half: 16, name: "Speedbowl" };
export const town = { x: 5505, z: -194, name: "Crossroads" };
export const rest = { x: 4750, z: -238, name: "Rest Stop" };
export const trap = { x: 4310, name: "Redrock Speed Trap" };
export const jump = { x: 4434, z: -574, name: "Mesa Gap" };
export const jumpMesas: Mesa[] = [
  { x: 4390, z: jump.z, size: 69, height: 22 },
  { x: 4525, z: jump.z, size: 73, height: 16 },
];

export const smooth = (t: number) => ease(Math.max(0, Math.min(1, t)));
export const saltRadius = (x: number, z: number) =>
  (Math.abs(x - salt.x) ** 4 / salt.rx ** 4 + Math.abs(z - salt.z) ** 4 / salt.rz ** 4) ** 0.25;
export const onSalt = (x: number, z: number) => saltRadius(x, z) < 0.98;
export const bowlOffset = (x: number, z: number) =>
  Math.hypot(Math.max(0, Math.abs(x - bowl.x) - bowl.straight), z - bowl.z) - bowl.radius;
export const bowlTrackX = (x: number, offset: number) => {
  const center = bowl.x + Math.max(-bowl.straight, Math.min(bowl.straight, x - bowl.x));
  return center + (x - center) * bowl.radius / Math.max(1, bowl.radius + offset);
};
const bowlBank = (x: number) => 0.36 * smooth((Math.abs(x - bowl.x) - bowl.straight + 44) / 80);
export const bowlHeight = (x: number, offset: number) => TUNNEL_Y + 6 + offset * bowlBank(x);
export const bowlShoulder = 24;

export function bowlApproach(x: number, offset: number): number {
  const edge = Math.max(-bowl.half, Math.min(bowl.half, offset));
  const t = Math.min(1, Math.abs(offset - edge) / 18);
  // Carry the banking through the edge, then level off into the wide verge.
  return bowlHeight(x, edge + Math.sign(offset) * 18 * (t - t * t / 2));
}

function makeOval(): RoadPoint[] {
  const path: RoadPoint[] = [];
  const point = (x: number, z: number) => ({ x, z, y: bowlHeight(x, 0) });
  for (const side of [1, -1]) {
    for (let i = 0; i < 76; i++) {
      path.push(point(bowl.x + side * bowl.straight * (2 * i / 76 - 1), bowl.z + side * bowl.radius));
    }
    for (let i = 0; i < 120; i++) {
      const angle = i * Math.PI / 120;
      path.push(point(bowl.x + side * (bowl.straight + bowl.radius * Math.sin(angle)), bowl.z + side * bowl.radius * Math.cos(angle)));
    }
  }
  return [...path, path[0]];
}
export const oval = makeOval();

export const townRoad = Array.from({ length: 31 }, (_, i) => {
  const t = (i - 15) / 15;
  const x = town.x - 24 * t * t;
  const z = town.z + 114 * t;
  return { x, z, y: nearestOn(desertHighway, x, z).y };
});
export const desertMarkers = [
  salt, bowl, town, rest, jump,
  { ...nearestOn(desertHighway, trap.x, -194), name: trap.name },
];

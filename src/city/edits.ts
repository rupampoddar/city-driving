/** Player-authored additions. Older maps may omit any of these lists. */
export const BUILDING_LOOKS = {
  house: "House",
  brick: "Brick block",
  glass: "Glass offices",
  metal: "Metal workshop",
} as const;
export type BuildingLook = keyof typeof BUILDING_LOOKS;

export interface PlacedBuilding {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  turn: number;
  look: BuildingLook;
}

export interface PlantedTree {
  x: number;
  z: number;
  scale: number;
}

export interface Clearing {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface Track {
  id: string;
  revision: string;
  name: string;
  lap: boolean;
  start: [number, number];
  checkpoints: [number, number][];
}

export interface MapEdits {
  BUILDINGS?: PlacedBuilding[];
  TREES?: PlantedTree[];
  CLEARINGS?: Clearing[];
  TRACKS?: Track[];
}

export const EDIT_LIMITS = { BUILDINGS: 512, TREES: 2500, CLEARINGS: 128, TRACKS: 32 };
export const MAX_CHECKPOINTS = 40;

export function cleared(areas: readonly Clearing[], x: number, z: number) {
  return areas.some((a) => x >= a.x0 && x <= a.x1 && z >= a.z0 && z <= a.z1);
}

export function buildingCorners(x: number, z: number, w: number, d: number, yaw: number): [number, number][] {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]
    .map(([u, v]) => [x + u * cos + v * sin, z - u * sin + v * cos]);
}

export function toBuildingSpace(b: PlacedBuilding, [x, z]: readonly number[]): [number, number] {
  const yaw = b.turn * Math.PI / 180;
  const dx = x - b.x;
  const dz = z - b.z;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return [dx * cos - dz * sin, dx * sin + dz * cos];
}

export function insideBuilding(b: PlacedBuilding, p: readonly number[], margin = 0) {
  const [x, z] = toBuildingSpace(b, p);
  return Math.abs(x) <= b.w / 2 + margin && Math.abs(z) <= b.d / 2 + margin;
}

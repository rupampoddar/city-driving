import { bowl, bowlApproach, bowlOffset, bowlShoulder, bowlTrackX, desertPlan, jump, jumpMesas, rest, saltRadius, smooth, town, townRoad, type Mesa } from "./desert-features";
import { DESERT_BOUNDS, TUNNEL_Y, desertHighway, nearestOn } from "./route";

export const GRID_X = 348;
export const GRID_Z = 216;
export const DX = (DESERT_BOUNDS.x1 - DESERT_BOUNDS.x0) / GRID_X;
export const DZ = (DESERT_BOUNDS.z1 - DESERT_BOUNDS.z0) / GRID_Z;

export function mesaRadius(mesa: Mesa, x: number, z: number): number {
  const dx = (x - mesa.x) / mesa.size;
  const dz = (z - mesa.z) / (mesa.size * 0.78);
  return (dx ** 4 + dz ** 4) ** 0.25;
}

const restY = nearestOn(desertHighway, rest.x, rest.z).y - 1.6;

export function sandHeight(x: number, z: number): number {
  const road = nearestOn(desertHighway, x, z);
  const rises = 7 * Math.sin(x * 0.008 + 0.4) * Math.cos(z * 0.012) + 4 * Math.sin(x * 0.019 + z * 0.008);
  const verge = smooth((road.distance - 22) / 58);
  const base = road.y + (TUNNEL_Y - road.y) * smooth((road.distance - 34) / 98);
  let y = base - 0.22 + verge * (rises - 4);
  for (const mesa of desertPlan.mesas ?? []) {
    if (Math.abs(x - mesa.x) > mesa.size || Math.abs(z - mesa.z) > mesa.size) continue;
    const profile = 1 - smooth((mesaRadius(mesa, x, z) - 0.59) / 0.41);
    y += profile * mesa.height;
  }

  const saltBlend = 1 - smooth((saltRadius(x, z) - 0.99) / 0.22);
  y += (61 - y) * saltBlend;
  if (Math.abs(x - bowl.x) < 420 && Math.abs(z - bowl.z) < 270) {
    const offset = bowlOffset(x, z);
    const pastEdge = Math.abs(offset) - bowl.half;
    const grade = bowlApproach(bowlTrackX(x, offset), offset);
    const inset = 0.55 * (1 - smooth((pastEdge - 8) / (bowlShoulder - 8)));
    y += (grade - inset - y) * (1 - smooth((pastEdge - 24) / 72));
  }
  const southStraight = z - (bowl.z + bowl.radius);
  const acrossApron = Math.abs(x - bowl.x);
  if (acrossApron < 80 && southStraight > -206 && southStraight < 212) {
    const corridor = (1 - smooth((acrossApron - 24) / 56)) *
      smooth((southStraight + 206) / 34) * (1 - smooth((southStraight - 156) / 56));
    // Give the south straight a long drive-up from the highway side and the infield.
    const grade = TUNNEL_Y + 6 - 9 * smooth((southStraight - 40) / 126) -
      5 * smooth((-southStraight - 42) / 130);
    const inset = 0.55 * (1 - smooth((Math.abs(southStraight) - bowl.half - 8) / (bowlShoulder - 8)));
    y += (grade - inset - y) * corridor;
  }
  if (Math.abs(x - town.x) < 150 && Math.abs(z - town.z) < 172) {
    const cross = nearestOn(townRoad, x, z);
    const pad = (1 - smooth((Math.abs(x - town.x) - 86) / 57)) *
      (1 - smooth((Math.abs(z - town.z) - 124) / 44));
    const highwayVerge = 1 - smooth((road.distance - 11) / 16);
    const grade = cross.y + (road.y - cross.y) * highwayVerge;
    const reach = Math.max(0, (Math.abs(z - town.z) - 94) / 20);
    y += (grade - 0.21 + 0.15 * smooth(reach) * (1 - highwayVerge) - y) * pad;
  }
  if (Math.abs(x - rest.x) < 86 && Math.abs(z - rest.z + 38) < 46) {
    const pad = (1 - smooth((Math.abs(x - rest.x) - 53) / 32)) *
      (1 - smooth((Math.abs(z - rest.z + 38) - 19) / 26));
    y += (restY - y) * pad * smooth((road.distance - 13) / 16);
  }

  for (const mesa of jumpMesas) {
    const profile = 1 - smooth((mesaRadius(mesa, x, z) - 0.67) / 0.33);
    y += (TUNNEL_Y + mesa.height - y) * profile;
  }
  // A long drive-up meets the west mesa's level top. The last few metres kick up
  // before the terrain drops into the gap.
  if (x > 4180 && x < 4450 && Math.abs(z - jump.z) < 30) {
    const climb = TUNNEL_Y + jumpMesas[0].height * smooth((x - 4188) / 158);
    const lip = 5.2 * Math.max(0, (x - 4402) / 33) ** 1.65;
    const runway = (climb + lip - y) * (1 - smooth((Math.abs(z - jump.z) - 12) / 18));
    y += Math.max(0, runway) * (1 - smooth((x - jump.x) / 12));
  }
  return y;
}

/** Match PlaneGeometry's two triangles when spawning or resetting off-road. */
export function groundHeight(x: number, z: number): number {
  const { x0, z0 } = DESERT_BOUNDS;
  const gx = (x - x0) / DX, gz = (z - z0) / DZ;
  const ix = Math.floor(gx), iz = Math.floor(gz);
  const u = gx - ix, v = gz - iz;
  const a = x0 + ix * DX, b = z0 + iz * DZ;
  const topRight = sandHeight(a + DX, b), bottomLeft = sandHeight(a, b + DZ);
  return u + v <= 1
    ? sandHeight(a, b) * (1 - u - v) + topRight * u + bottomLeft * v
    : sandHeight(a + DX, b + DZ) * (u + v - 1) + topRight * (1 - v) + bottomLeft * (1 - u);
}

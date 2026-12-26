import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { Batch } from "./geometry";
import type { GroundCut } from "./land";
import type { Rect } from "./layout";
import { buildSplineRoute } from "../places/mountain-features";
import { nearestOn, type RoadSpot, type Route } from "../places/route";

/**
 * Hidden underground tunnels beneath the city and northern ridge.
 *
 * SPOILERS: tunnel coordinates live in this file. They never appear on the map
 * until the player drives into them, and discoveries persist in localStorage.
 */

export type HiddenTunnelId = "harbour-beach" | "river-crossing" | "ridge-shortcut";

export interface HiddenTunnelDef {
  readonly id: HiddenTunnelId;
  readonly name: string;
  readonly area: string;
  readonly half: number;
  readonly ceiling: number;
  readonly route: Route;
  /** Rectangular holes cut into flat city ground/block slabs where ramps descend. */
  readonly cityHoles: readonly Rect[];
  /** Rectangular holes cut into the Hill Park heightfield mesh at an exit portal. */
  readonly hillHoles: readonly Rect[];
  /** Rectangular holes cut into the outer Land heightfield mesh at a portal face. */
  readonly landHoles: readonly Rect[];
  /** Optional portal trench cut in Land just outside a portal face. */
  readonly landCut?: GroundCut;
}

export interface FoundTunnel {
  readonly id: HiddenTunnelId;
  readonly name: string;
  readonly route: Route;
}

const STORAGE_KEY = "city-driving.tunnels.v1";
const smooth = (t: number) => {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
};

// 1. Behind Harbour containers, under South Ring & Coast Highway, out onto the beach.
const harbourRoute: Route = buildSplineRoute([
  { x: -435, y: 0.02, z: 416 },
  { x: -435, y: -3.2, z: 444 },
  { x: -435, y: -7.6, z: 478 },
  { x: -435, y: -9.4, z: 504 },
  { x: -435, y: -9.4, z: 560 },
  { x: -435, y: -9.4, z: 610 },
  { x: -435, y: -6.4, z: 636 },
  { x: -435, y: -2.4, z: 662 },
  { x: -435, y: -0.35, z: 678 },
], 6);

const harbourLandCut: GroundCut = {
  x0: -454,
  x1: -416,
  z0: 656,
  z1: 694,
  height(x, z, ground) {
    if (x < -454 || x > -416 || z < 656 || z > 694) return ground;
    const dx = Math.abs(x - -435);
    if (dx > 18) return ground;
    const across = 1 - smooth((dx - 6) / 12);
    const along = smooth((z - 658) / 8) * (1 - smooth((z - 678) / 14));
    const target = nearestOn(harbourRoute, x, z, 4.5, "Smuggler's Passage").y - 0.06;
    return ground + (target - ground) * across * along;
  },
  clears(x, z, radius) {
    return Math.abs(x - -435) < 6.5 + radius && z > 654 - radius && z < 692 + radius;
  },
};

// 2. From an Eastside alley north of North Quay, under the river, out at Hill Park's north edge.
const riverRoute: Route = buildSplineRoute([
  { x: 242, y: 0.12, z: -100.5 },
  { x: 268, y: -3.2, z: -100.5 },
  { x: 296, y: -7.2, z: -100.5 },
  { x: 318, y: -10.2, z: -98.5 },
  { x: 336, y: -11.8, z: -86 },
  { x: 345, y: -12.4, z: -64 },
  { x: 345, y: -12.4, z: -12 },
  { x: 345, y: -12.4, z: 36 },
  { x: 345, y: -11.4, z: 58 },
  { x: 345, y: -8.6, z: 80 },
  { x: 345, y: -3.2, z: 106 },
  { x: 345, y: 2.8, z: 130 },
  { x: 345, y: 8.5, z: 150 },
], 6);

// 3. Side door inside the northern Ridge Highway tunnel, climbing up to Pine Ridge Trail.
const ridgeControlXZ: [number, number][] = [
  [18, -1089],
  [18, -1126],
  [-45, -1165],
  [-118, -1148],
  [-142, -1188],
  [-92, -1218],
  [-24, -1200],
  [18, -1198],
  [22, -1224],
  [22, -1238],
];
const ridgeFlat = buildSplineRoute(ridgeControlXZ.map(([x, z]) => ({ x, y: 0, z })), 8);
const ridgeDists = [0];
for (let i = 1; i < ridgeFlat.length; i++) {
  ridgeDists.push(ridgeDists[i - 1] + Math.hypot(ridgeFlat[i].x - ridgeFlat[i - 1].x, ridgeFlat[i].z - ridgeFlat[i - 1].z));
}
const ridgeTotal = ridgeDists[ridgeDists.length - 1];
const ridgeRoute: Route = ridgeFlat.map((p, i) => {
  const t = ridgeDists[i] / ridgeTotal;
  const blend = 0.65 * t + 0.35 * smooth(t);
  return { x: p.x, y: 12.0 + (70.5 - 12.0) * blend, z: p.z };
});

const ridgeLandCut: GroundCut = {
  x0: 4,
  x1: 40,
  z0: -1248,
  z1: -1196,
  height(x, z, ground) {
    if (x < 4 || x > 40 || z < -1248 || z > -1196) return ground;
    const dx = Math.abs(x - 22);
    if (dx > 16) return ground;
    const across = 1 - smooth((dx - 5.5) / 10.5);
    const along = smooth((z - -1244) / 8) * (1 - smooth((z - -1208) / 10));
    const target = 66.8 + (70.5 - 66.8) * smooth((-1206 - z) / 32) - 0.08;
    return ground + (target - ground) * across * along;
  },
  clears(x, z, radius) {
    return Math.abs(x - 22) < 6 + radius && z > -1244 - radius && z < -1198 + radius;
  },
};

export const HIDDEN_TUNNELS: readonly HiddenTunnelDef[] = [
  {
    id: "harbour-beach",
    name: "Smuggler's Passage",
    area: "the Harbour",
    half: 4.5,
    ceiling: 5.4,
    route: harbourRoute,
    cityHoles: [{ x0: -439.5, x1: -430.5, z0: 416, z1: 492 }],
    hillHoles: [],
    landHoles: [{ x0: -439.5, x1: -430.5, z0: 652, z1: 666 }],
    landCut: harbourLandCut,
  },
  {
    id: "river-crossing",
    name: "Eastside Undercrossing",
    area: "Eastside",
    half: 3.6,
    ceiling: 5.0,
    route: riverRoute,
    cityHoles: [
      { x0: 242, x1: 314, z0: -104.1, z1: -96.9 },
      { x0: 341.4, x1: 348.6, z0: 80, z1: 150 },
    ],
    hillHoles: [{ x0: 341.4, x1: 348.6, z0: 96, z1: 148 }],
    landHoles: [],
  },
  {
    id: "ridge-shortcut",
    name: "Ridge Service Bore",
    area: "Pine Ridge",
    half: 4.2,
    ceiling: 5.4,
    route: ridgeRoute,
    cityHoles: [],
    hillHoles: [],
    landHoles: [
      { x0: 12.5, x1: 23.5, z0: -1115, z1: -1088 },
      { x0: 17.8, x1: 26.2, z0: -1218, z1: -1198 },
    ],
    landCut: ridgeLandCut,
  },
];

/** Side doorway gap in the northern wall of the Ridge Highway tunnel. */
export const RIDGE_TUNNEL_DOOR: readonly [number, number] = [12, 24];

export function hiddenTunnelCityHoles(): Rect[] {
  return HIDDEN_TUNNELS.flatMap((t) => t.cityHoles);
}

export function hiddenTunnelHillHoles(): Rect[] {
  return HIDDEN_TUNNELS.flatMap((t) => t.hillHoles);
}

export function hiddenTunnelLandHoles(): Rect[] {
  return HIDDEN_TUNNELS.flatMap((t) => t.landHoles);
}

export function hiddenTunnelLandCuts(): GroundCut[] {
  return HIDDEN_TUNNELS.flatMap((t) => (t.landCut ? [t.landCut] : []));
}

/** Keeps procedural alley crates/trees clear of hidden tunnel entrances. */
export function clearOfHiddenTunnels(p: { x: number; z: number }): boolean {
  for (const t of HIDDEN_TUNNELS) {
    const start = t.route[0];
    const end = t.route[t.route.length - 1];
    if (Math.hypot(p.x - start.x, p.z - start.z) < 16) return false;
    if (Math.hypot(p.x - end.x, p.z - end.z) < 16) return false;
    for (const h of [...t.cityHoles, ...t.hillHoles, ...t.landHoles]) {
      if (p.x > h.x0 - 3 && p.x < h.x1 + 3 && p.z > h.z0 - 3 && p.z < h.z1 + 3) return false;
    }
  }
  return true;
}

export interface TunnelSpot extends RoadSpot {
  readonly tunnel: HiddenTunnelDef;
}

type XYZ = [number, number, number];

function acrossAt(route: Route, i: number): readonly [number, number] {
  const a = route[Math.max(0, i - 1)];
  const b = route[Math.min(route.length - 1, i + 1)];
  const dx = b.x - a.x, dz = b.z - a.z;
  const len = Math.hypot(dx, dz) || 1;
  return [-dz / len, dx / len];
}

export class HiddenTunnels {
  onDiscover: (tunnel: HiddenTunnelDef, foundCount: number, total: number) => void = () => {};
  private readonly found: Set<HiddenTunnelId>;

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
  ) {
    this.found = loadFound();
    this.buildAll(scene, rapier, world);
  }

  private buildAll(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World): void {
    const batch = new Batch();
    const positions: number[] = [];
    const indices: number[] = [];

    function quad(a: XYZ, b: XYZ, c: XYZ, d: XYZ, color: number, solid = true): void {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      batch.quad(a, b, c, d, [nx / len, ny / len, nz / len], color);
      if (!solid) return;
      const base = positions.length / 3;
      positions.push(...a, ...b, ...c, ...d);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }

    for (const def of HIDDEN_TUNNELS) {
      const { route, half, ceiling } = def;
      const pt = (i: number, offset: number, up: number): XYZ => {
        const p = route[i];
        const [nx, nz] = acrossAt(route, i);
        return [p.x + nx * offset, p.y + up, p.z + nz * offset];
      };

      for (let i = 0; i < route.length - 1; i++) {
        const j = i + 1;
        // Floor
        quad(pt(i, half, 0), pt(j, half, 0), pt(j, -half, 0), pt(i, -half, 0), 0x42464c);
        // Edge lines
        for (const side of [-1, 1]) {
          const [lo, hi] = side > 0 ? [half - 0.05, half - 0.22] : [-half + 0.22, -half + 0.05];
          quad(pt(i, lo, 0.025), pt(j, lo, 0.025), pt(j, hi, 0.025), pt(i, hi, 0.025), 0xd0d2c8, false);
        }
        // Subtle dashed centre guide
        if (i % 2 === 0) {
          quad(pt(i, 0.09, 0.025), pt(j, 0.09, 0.025), pt(j, -0.09, 0.025), pt(i, -0.09, 0.025), 0xe6b553, false);
        }

        // Open-top approach ramps at city surface pits keep low concrete retaining walls
        // until the tunnel dives underground, then close into a full roofed tube.
        const midY = (route[i].y + route[j].y) / 2;
        const openPit =
          (def.id === "harbour-beach" && i < 10) ||
          (def.id === "river-crossing" && (i < 9 || i > route.length - 7));
        const wallH = openPit ? Math.max(1.2, 0.2 - midY + 0.9) : ceiling;

        for (const side of [-1, 1]) {
          const a = pt(i, side * half, 0);
          const b = pt(j, side * half, 0);
          const c = pt(j, side * half, wallH);
          const d = pt(i, side * half, wallH);
          const wallColor = i % 3 === 0 ? 0x5d6268 : 0x6b7075;
          if (side > 0) quad(b, a, d, c, wallColor);
          else quad(a, b, c, d, wallColor);
        }

        if (!openPit) {
          // Ceiling (facing down into tunnel)
          quad(pt(i, -half, ceiling), pt(j, -half, ceiling), pt(j, half, ceiling), pt(i, half, ceiling), 0x474c52);
          // Warm overhead tunnel lamp strip every 3 segments
          if (i % 3 === 1) {
            const w = Math.min(0.65, half * 0.22);
            quad(
              pt(i, -w, ceiling - 0.06),
              pt(j, -w, ceiling - 0.06),
              pt(j, w, ceiling - 0.06),
              pt(i, w, ceiling - 0.06),
              0xffe6b3,
              false,
            );
          }
        }
      }

      // Portal frame hoods at entrances/exits for clear visual landmarks once spotted.
      for (const endIdx of [0, route.length - 1]) {
        const p = route[endIdx];
        const [nx, nz] = acrossAt(route, endIdx);
        const dir = endIdx === 0 ? 1 : -1;
        const nIdx = endIdx === 0 ? 1 : route.length - 2;
        const dx = (route[nIdx].x - p.x) * dir;
        const dz = (route[nIdx].z - p.z) * dir;
        const len = Math.hypot(dx, dz) || 1;
        const fx = dx / len, fz = dz / len;
        // Skip open-pit start where a low kerb is nicer than an overhead hood.
        if (endIdx === 0 && (def.id === "harbour-beach" || def.id === "river-crossing")) continue;
        const w = half + 1.4;
        const h = ceiling + 1.2;
        const b0: XYZ = [p.x - nx * w - fx * 1.5, p.y - 0.4, p.z - nz * w - fz * 1.5];
        const b1: XYZ = [p.x + nx * w - fx * 1.5, p.y - 0.4, p.z + nz * w - fz * 1.5];
        const t0: XYZ = [b0[0], p.y + h, b0[2]];
        const t1: XYZ = [b1[0], p.y + h, b1[2]];
        const i0: XYZ = [p.x - nx * half - fx * 1.5, p.y + ceiling, p.z - nz * half - fz * 1.5];
        const i1: XYZ = [p.x + nx * half - fx * 1.5, p.y + ceiling, p.z + nz * half - fz * 1.5];
        // Lintel beam above mouth (visual only).
        quad(i0, i1, t1, t0, 0x7e7a72, false);
        quad(t0, t1, i1, i0, 0x7e7a72, false);
      }
    }

    const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    scene.add(new THREE.Mesh(batch.build(), material));
    world.createCollider(
      rapier.ColliderDesc.trimesh(
        new Float32Array(positions),
        new Uint32Array(indices),
        rapier.TriMeshFlags.FIX_INTERNAL_EDGES,
      ).setFriction(1),
    );
  }

  /** Returns the hidden tunnel & centerline spot if the car is inside one. */
  inside(x: number, y: number, z: number): TunnelSpot | null {
    for (const tunnel of HIDDEN_TUNNELS) {
      const spot = nearestOn(tunnel.route, x, z, tunnel.half, tunnel.name);
      if (spot.distance > tunnel.half + 1.5) continue;
      if (y < spot.y - 2.2 || y > spot.y + tunnel.ceiling + 0.8) continue;
      // Ignore surface cars driving on top of a buried tunnel.
      if (y > spot.y + tunnel.ceiling - 0.4) continue;
      return { ...spot, tunnel };
    }
    return null;
  }

  /** Check whether the player has entered far enough into a hidden tunnel to discover it. */
  step(position: THREE.Vector3): TunnelSpot | null {
    const hit = this.inside(position.x, position.y, position.z);
    if (!hit) return null;
    const { tunnel } = hit;
    if (!this.found.has(tunnel.id)) {
      const start = tunnel.route[0];
      const end = tunnel.route[tunnel.route.length - 1];
      const pastMouth =
        Math.hypot(position.x - start.x, position.z - start.z) > 14 &&
        Math.hypot(position.x - end.x, position.z - end.z) > 14;
      if (pastMouth) {
        this.found.add(tunnel.id);
        saveFound(this.found);
        this.onDiscover(tunnel, this.found.size, HIDDEN_TUNNELS.length);
      }
    }
    return hit;
  }

  foundTunnels(): FoundTunnel[] {
    return HIDDEN_TUNNELS
      .filter((t) => this.found.has(t.id))
      .map((t) => ({ id: t.id, name: t.name, route: t.route }));
  }

  get foundCount(): number {
    return this.found.size;
  }

  get total(): number {
    return HIDDEN_TUNNELS.length;
  }
}

function loadFound(): Set<HiddenTunnelId> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(raw)) return new Set();
    const valid = new Set<string>(HIDDEN_TUNNELS.map((t) => t.id));
    return new Set(raw.filter((id): id is HiddenTunnelId => typeof id === "string" && valid.has(id)));
  } catch {
    return new Set();
  }
}

function saveFound(found: Set<HiddenTunnelId>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...found]));
  } catch {
    // Private mode: discoveries won't persist across reloads.
  }
}

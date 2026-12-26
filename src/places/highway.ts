import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { GroundCut } from "../city/land";
import { Batch } from "../city/geometry";
import { LAND_EAST, ROADS, bareHeight, clearOfRoads, roadAt } from "../city/roads";
import type { Place } from "./place";
import { DESERT_NAME, CITY_NAME, MOUTH_CITY, MOUTH_DESERT, REPEAT, TUNNEL_HALF, TUNNEL_Y, ease, nearestOn, tunnel, type Route } from "./route";

export function cityHighway(): { route: Route; gate: readonly [number, number] } {
  // Look for an eastbound paved stretch near the works instead of pinning the
  // ramp to a plan vertex that can move in the editor.
  let best = Infinity;
  let join = { x: 1280, y: 14, z: -230, dx: 1, dz: 0 };
  for (const road of ROADS) {
    if (road.inCity || road.kind === "dirt") continue;
    for (let i = 2; i < road.count - 2; i++) {
      const x = road.x[i], z = road.z[i];
      if (x >= LAND_EAST - 105 || z >= -65) continue;
      const score = Math.hypot(x - 1290, z + 240) + 90 * (1 - Math.abs(road.dx[i]));
      if (score >= best) continue;
      best = score;
      const at = roadAt(road, i * road.step, { ...join });
      const heading = Math.sign(at.dx) || 1;
      join = { ...at, dx: at.dx * heading, dz: at.dz * heading };
    }
  }
  const mouth = tunnel[0];
  const gateZ = join.z + 22 * join.dz;
  const length = MOUTH_CITY - join.x;
  const ramp = Math.max(1100, Math.abs(TUNNEL_Y - join.y) * 1.5 / 0.09);
  const count = Math.ceil(length / 8);
  const route = Array.from({ length: count + 1 }, (_, i) => {
    const distance = length * (i / count);
    const x = join.x + distance;
    const z = join.z + (gateZ - join.z) * (1 - Math.exp(-distance / 35))
      + (mouth.z - gateZ) * ease(Math.max(0, x - LAND_EAST) / (MOUTH_CITY - LAND_EAST));
    return { x, y: join.y + (TUNNEL_Y - join.y) * ease(Math.min(1, distance / ramp)), z };
  });
  const zAtWall = nearestOn(route, LAND_EAST, gateZ).z;
  return { route, gate: [zAtWall - TUNNEL_HALF - 2, zAtWall + TUNNEL_HALF + 2] };
}

/** Cut a corridor only where the original ground rises above the deck. */
export function highwayCut(route: Route): GroundCut {
  const x0 = route[0].x + 12;
  const z1 = Math.max(...route.map((p) => p.z)) + 52;
  const z0 = Math.min(...route.map((p) => p.z)) - 52;
  return {
    x0, z0, z1,
    height(x, z, ground) {
      if (x <= x0 || z < z0 || z > z1) return ground;
      const road = nearestOn(route, x, z);
      let blend = 1 - ease(Math.max(0, Math.min(1, (road.distance - 22) / 23)));
      // Leave neighbouring streets at their original height outside the tie-in.
      if (x < LAND_EAST && road.distance > 12 && blend > 0) {
        const besideStreet = ease(Math.max(0, Math.min(1, clearOfRoads(x, z, 12) / 12)));
        const awayFromDeck = ease(Math.min(1, (road.distance - 12) / 7));
        blend *= 1 - awayFromDeck * (1 - besideStreet);
      }
      const entry = ease(Math.min(1, (x - x0) / 25));
      return ground - Math.max(0, ground - road.y + 1.4) * blend * entry;
    },
  };
}

type XYZ = [number, number, number];
const across = (route: Route, i: number): readonly [number, number] => {
  const a = route[Math.max(0, i - 1)], b = route[Math.min(route.length - 1, i + 1)];
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = Math.hypot(dx, dz);
  return [-dz / length, dx / length];
};

/** All road and wall collisions come from the same strip drawn on screen. */
export function* buildStrip(
  place: Place,
  rapier: typeof RAPIER,
  route: Route,
  { enclosed = false, openStart = false, openFrom = Infinity, visuals }: {
    enclosed?: boolean; openStart?: boolean; openFrom?: number; visuals?: THREE.Group;
  } = {},
): Generator<void> {
  const material = enclosed
    ? (visuals && new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    : new THREE.MeshLambertMaterial({ vertexColors: true });
  const point = (i: number, offset: number, up: number): XYZ => {
    const p = route[i], [nx, nz] = across(route, i);
    return [p.x + nx * offset, p.y + up, p.z + nz * offset];
  };
  for (let start = 0; start < route.length - 1; start += 12) {
    const end = Math.min(start + 12, route.length - 1);
    const batch = new Batch();
    const positions: number[] = [];
    const indices: number[] = [];
    function panel(a: XYZ, b: XYZ, c: XYZ, d: XYZ, color: number, solid = true): void {
      const [ux, uy, uz] = b.map((v, i) => v - a[i]);
      const [vx, vy, vz] = c.map((v, i) => v - a[i]);
      const normal = new THREE.Vector3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx).normalize();
      if (material) batch.quad(a, b, c, d, normal.toArray(), color);
      if (!solid) return;
      const base = positions.length / 3;
      positions.push(...a, ...b, ...c, ...d);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const half = TUNNEL_HALF;
    for (let i = start; i < end; i++) {
      const j = i + 1;
      panel(point(i, half, 0), point(j, half, 0), point(j, -half, 0), point(i, -half, 0), enclosed ? 0x41444a : 0x555960);
      for (const side of [-1, 1]) {
        const [lo, hi] = side > 0 ? [half, half - 0.18] : [-half + 0.18, -half];
        panel(point(i, lo, 0.02), point(j, lo, 0.02), point(j, hi, 0.02), point(i, hi, 0.02), 0xd9dacd, false);
        const height = enclosed ? 8 : 1.15;
        if ((!openStart || i >= 4) && i < openFrom) {
          const a = point(i, side * half, enclosed ? 0 : -0.05);
          const b = point(j, side * half, enclosed ? 0 : -0.05);
          const c = point(j, side * half, height);
          const d = point(i, side * half, height);
          if (side > 0) panel(b, a, d, c, enclosed ? 0x777b7c : 0xa1a29a);
          else panel(a, b, c, d, enclosed ? 0x777b7c : 0xa1a29a);
        }
      }
      // Paint and lamps in the straight section have the exact repeat pitch.
      if (enclosed ? (i % (REPEAT / 6) === 0) : i % 2 === 0) {
        panel(point(i, 0.11, 0.025), point(j, 0.11, 0.025), point(j, -0.11, 0.025), point(i, -0.11, 0.025), 0xe9bd66, false);
        if (enclosed) {
          for (const offset of [-4.7, 4.7]) {
            panel(point(i, offset - 0.23, 7.91), point(j, offset - 0.23, 7.91), point(j, offset + 0.23, 7.91), point(i, offset + 0.23, 7.91), 0xffe5b5, false);
          }
        }
      }
      if (enclosed) {
        panel(point(i, -half, 8), point(j, -half, 8), point(j, half, 8), point(i, half, 8), 0x55595e);
      } else {
        panel(point(i, -half, -0.35), point(j, -half, -0.35), point(j, half, -0.35), point(i, half, -0.35), 0x7b7770, false);
      }
    }
    if (material) (visuals ?? place.scene).add(new THREE.Mesh(batch.build(), material));
    place.world.createCollider(rapier.ColliderDesc.trimesh(
      new Float32Array(positions), new Uint32Array(indices), rapier.TriMeshFlags.FIX_INTERNAL_EDGES,
    ).setFriction(1));
    yield;
  }
}

export function highwaySupports(place: Place, route: Route): void {
  const supports = new Batch();
  for (let i = 10; i + 1 < route.length; i += 4) {
    const { x, y, z } = route[i];
    const base = bareHeight(x, z) - 8;
    if (y - base < 6) continue;
    for (const side of [-1, 1]) {
      const pz = z + side * 4.5;
      supports.box(x - 1.2, base, pz - 1.2, x + 1.2, y - 0.3, pz + 1.2, 0x969087);
    }
    supports.box(x - 2, y - 2, z - 7, x + 2, y - 0.3, z + 7, 0x969087);
  }
  place.scene.add(new THREE.Mesh(supports.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));
}

/** A simple roadside sign, facing traffic coming along the road. */
export function sign(place: Place, x: number, y: number, z: number, eastbound: boolean, name: string): void {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#235b50";
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = "white";
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, 496, 112);
  ctx.font = "bold 46px system-ui";
  ctx.fillStyle = "white";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(name, 256, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(8, 2), new THREE.MeshBasicMaterial({ map: texture }));
  face.position.set(x, y + 4, z);
  face.rotation.y = eastbound ? -Math.PI / 2 : Math.PI / 2;
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 4, 0.16), new THREE.MeshLambertMaterial({ color: 0x777a7a }));
  post.position.set(x, y + 2, z);
  place.scene.add(face, post);
}

export function tunnelSign(place: Place, fromCity: boolean): void {
  const end = fromCity ? tunnel[0] : tunnel[tunnel.length - 1];
  const depth = fromCity ? 3 : -3;
  const a = Math.min(end.x, end.x + depth), b = Math.max(end.x, end.x + depth);
  const portal = new Batch();
  portal.box(a, end.y - 1, end.z - 12, b, end.y + 11, end.z - TUNNEL_HALF, 0x878179);
  portal.box(a, end.y - 1, end.z + TUNNEL_HALF, b, end.y + 11, end.z + 12, 0x878179);
  portal.box(a, end.y + 8, end.z - TUNNEL_HALF, b, end.y + 11, end.z + TUNNEL_HALF, 0x878179);
  place.scene.add(new THREE.Mesh(portal.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));
  sign(place, fromCity ? MOUTH_CITY - 12 : MOUTH_DESERT + 12, end.y, end.z + (fromCity ? 11 : -11), fromCity, fromCity ? DESERT_NAME : CITY_NAME);
}

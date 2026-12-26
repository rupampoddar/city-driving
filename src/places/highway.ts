import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { GroundCut, Land } from "../city/land";
import { Batch } from "../city/geometry";
import { LAND_EAST, ROADS, bareHeight, clearOfRoads, roadAt, type Road } from "../city/roads";
import type { Place } from "./place";
import { DESERT_NAME, CITY_NAME, MOUTH_CITY, MOUTH_DESERT, REPEAT, TUNNEL_HALF, TUNNEL_Y, ease, nearestOn, tunnel, type Route } from "./route";

export function cityHighway() {
  // Meet the quarry spur where it runs north, so the new road can leave at a T.
  // Pick a point on the current plan, since roads can be moved in the editor.
  let best = Infinity;
  let junction: { road: Road; at: number } | undefined;
  let join = { x: 1370, y: 14, z: -310, dx: 0, dz: -1 };
  for (const road of ROADS) {
    if (road.inCity || road.kind === "dirt" || road.bridge) continue;
    for (let i = 2; i < road.count - 2; i++) {
      const x = road.x[i], z = road.z[i];
      if (x > LAND_EAST - 60 || z >= -65) continue;
      const score = Math.hypot(x - 1390, z + 305) + 75 * Math.abs(road.dx[i]);
      if (score >= best) continue;
      best = score;
      junction = { road, at: i * road.step };
      join = roadAt(road, junction.at, { ...join });
    }
  }

  const mouth = tunnel[0];
  const length = MOUTH_CITY - join.x;
  const ramp = Math.min(length, Math.max(1050, Math.abs(TUNNEL_Y - join.y) * 1.5 / 0.09));
  const point = (x: number) => ({
    x,
    y: join.y + (TUNNEL_Y - join.y) * ease(Math.min(1, (x - join.x) / ramp)),
    z: join.z + (mouth.z - join.z) * ease(Math.max(0, x - LAND_EAST) / (MOUTH_CITY - LAND_EAST)),
  });
  const deckStart = LAND_EAST - 14;
  const apronSteps = Math.ceil((deckStart - join.x) / 5);
  const deckSteps = Math.ceil((MOUTH_CITY - deckStart) / 8);
  const apron = Array.from({ length: apronSteps }, (_, i) => point(join.x + (deckStart - join.x) * i / apronSteps));
  const deck = Array.from({ length: deckSteps + 1 }, (_, i) => point(deckStart + (MOUTH_CITY - deckStart) * i / deckSteps));
  const route = [...apron, ...deck];
  const gate = [join.z - TUNNEL_HALF - 2, join.z + TUNNEL_HALF + 2] as const;
  return { route, apron: [...apron, deck[0]], deck, gate, junction };
}

/** Shape the new approach while retaining the ground triangles under existing roads. */
export function highwayCut(highway: ReturnType<typeof cityHighway>): GroundCut {
  const { route, deck } = highway;
  const x0 = route[0].x;
  const z1 = Math.max(...route.map((p) => p.z)) + 52;
  const z0 = Math.min(...route.map((p) => p.z)) - 52;
  return {
    x0, z0, z1,
    height(x, z, ground) {
      if (x <= x0 || z < z0 || z > z1) return ground;
      const road = nearestOn(route, x, z);
      const blend = 1 - ease(Math.max(0, Math.min(1, (road.distance - 17) / 28)));
      if (!blend) return ground;
      if (x < LAND_EAST) {
        // Preserve the vertices of every triangle that can reach existing asphalt.
        const verge = clearOfRoads(x, z, 14);
        const away = ease(Math.max(0, Math.min(1, (verge - 10) / 4)));
        const floor = road.y - 1.4 * ease(Math.max(0, Math.min(1, (x - deck[0].x) / 14)));
        return ground + (floor - ground) * blend * away;
      }
      return ground - Math.max(0, ground - road.y + 1.4) * blend;
    },
    clears(x, z, radius) {
      if (x + radius < x0 || z + radius < z0 || z - radius > z1) return false;
      return nearestOn(route, x, z).distance < TUNNEL_HALF + 1 + radius;
    },
  };
}

/** The turnoff shares the terrain collider with the existing road. */
export function buildApron(place: Place, land: Land, apron: Route): void {
  const asphalt = new Batch();
  const paint = new Batch();
  const stamp = (batch: Batch, shape: [number, number][], color: number, lift: number) => {
    land.drape(shape, (piece) => {
      for (const p of piece) p[1] += lift;
      for (let i = 1; i + 1 < piece.length; i += 2) {
        batch.quad(piece[0], piece[i], piece[i + 1], piece[Math.min(i + 2, piece.length - 1)], [0, 1, 0], color);
      }
    }, true);
  };
  for (let i = 1; i < apron.length; i++) {
    const a = apron[i - 1], b = apron[i];
    const width = (x: number) => TUNNEL_HALF + 4 * (1 - Math.min(1, (x - apron[0].x) / 16));
    stamp(asphalt, [[a.x, a.z + width(a.x)], [b.x, b.z + width(b.x)],
      [b.x, b.z - width(b.x)], [a.x, a.z - width(a.x)]], 0x55585e, 0.039);
    if (a.x - apron[0].x < 17 || i % 2 === 0) continue;
    stamp(paint, [[a.x, a.z + 0.11], [b.x, b.z + 0.11], [b.x, b.z - 0.11], [a.x, a.z - 0.11]], 0xe9bd66, 0.06);
  }
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  place.scene.add(new THREE.Mesh(asphalt.build(), material), new THREE.Mesh(paint.build(), material));
}

type XYZ = [number, number, number];
const across = (route: Route, i: number): readonly [number, number] => {
  const { x } = route[i];
  // Both strips share the same cross-section at each east-west tunnel mouth.
  if ((i === 0 || i === route.length - 1) && (x === MOUTH_CITY || x === MOUTH_DESERT)) return [0, 1];
  const closed = route[0] === route[route.length - 1];
  const a = route[i === 0 && closed ? route.length - 2 : Math.max(0, i - 1)];
  const b = route[i === route.length - 1 && closed ? 1 : Math.min(route.length - 1, i + 1)];
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = Math.hypot(dx, dz);
  return [-dz / length, dx / length];
};

/** All road and wall collisions come from the same strip drawn on screen. */
export function* buildStrip(
  place: Place,
  rapier: typeof RAPIER,
  route: Route,
  { enclosed = false, openFrom = Infinity, visuals, half = TUNNEL_HALF, bank, guide = true, shoulder, crossing = false }: {
    enclosed?: boolean; openFrom?: number; visuals?: THREE.Group;
    half?: number; bank?: (x: number, offset: number) => number; guide?: boolean;
    shoulder?: { width: number; height: (centerX: number, offset: number, x: number, z: number) => number };
    crossing?: boolean;
  } = {},
): Generator<void> {
  const material = enclosed
    ? (visuals && new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    : new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: crossing, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const point = (i: number, offset: number, up: number): XYZ => {
    const p = route[i], [nx, nz] = across(route, i);
    const x = p.x + nx * offset, z = p.z + nz * offset;
    const y = shoulder && Math.abs(offset) > half ? shoulder.height(p.x, offset, x, z) : bank ? bank(p.x, offset) : p.y;
    return [x, y + up, z];
  };
  const sections = bank ? 8 : 1;
  const edges = Array.from({ length: sections + 1 }, (_, i) => half * (1 - 2 * i / sections));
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
    for (let i = start; i < end; i++) {
      const j = i + 1;
      for (let k = 0; k < sections; k++) {
        const a = edges[k], b = edges[k + 1];
        panel(point(i, a, 0), point(j, a, 0), point(j, b, 0), point(i, b, 0), enclosed ? 0x41444a : 0x555960);
      }
      for (const side of [-1, 1]) {
        if (shoulder) {
          for (let k = 0; k < 4; k++) {
            const a = side * (half + k * shoulder.width / 4), b = a + side * shoulder.width / 4;
            const lo = Math.max(a, b), hi = Math.min(a, b);
            panel(point(i, lo, 0), point(j, lo, 0), point(j, hi, 0), point(i, hi, 0), 0xa27457);
          }
        }
        const [lo, hi] = side > 0 ? [half, half - 0.18] : [-half + 0.18, -half];
        panel(point(i, lo, 0.02), point(j, lo, 0.02), point(j, hi, 0.02), point(i, hi, 0.02), 0xd9dacd, false);
        const height = enclosed ? 8 : 1.15;
        if (i < openFrom) {
          const a = point(i, side * half, enclosed ? 0 : -0.05);
          const b = point(j, side * half, enclosed ? 0 : -0.05);
          const c = point(j, side * half, height);
          const d = point(i, side * half, height);
          if (side > 0) panel(b, a, d, c, enclosed ? 0x777b7c : 0xa1a29a);
          else panel(a, b, c, d, enclosed ? 0x777b7c : 0xa1a29a);
        }
      }
      // Paint and lamps in the straight section have the exact repeat pitch.
      if (guide && (enclosed ? i % (REPEAT / 6) === 0 : i % 2 === 0)) {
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

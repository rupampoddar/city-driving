import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { GroundCut, Land } from "../city/land";
import { ROAD_STRIP } from "../city/night-lights";
import { Batch } from "../city/geometry";
import { LAND_EAST, LAND_NORTH, ROADS, bareHeight, clearOfRoads, roadAt, type Road } from "../city/roads";
import type { Place } from "./place";
import {
  CITY_NAME,
  DESERT_NAME,
  HIGHCREST_TUNNEL_CORRIDOR,
  MOUNTAIN_NAME,
  MOUTH_CITY,
  MOUTH_DESERT,
  PASS_HALF,
  PINE_RIDGE_GALLERY_CORRIDOR,
  REPEAT,
  TUNNEL_HALF,
  TUNNEL_Y,
  ease,
  highcrestTunnel,
  nearestOn,
  pineRidgeGallery,
  placeLabel,
  tunnel,
  type Corridor,
  type RoadPoint,
  type Route,
} from "./route";
import { buildSplineRoute } from "./mountain-features";

export interface CityApproach {
  readonly name: string;
  readonly half: number;
  readonly route: Route;
  readonly apron: Route;
  readonly deck: Route;
  readonly axis: "east" | "north";
  readonly gate: readonly [number, number];
  readonly junction?: { road: Road; at: number };
}

export function cityHighway(): CityApproach {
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
  return { name: "Redrock Highway", half: TUNNEL_HALF, route, apron: [...apron, deck[0]], deck, axis: "east", gate, junction };
}

/** Fast freeway leaving Highgate north-east across LAND_NORTH to Highcrest Tunnel. */
export function highcrestFreeway(): CityApproach {
  let best = Infinity;
  let junction: { road: Road; at: number } | undefined;
  let join = { x: 1312, y: 20, z: -790, dx: -0.35, dz: -0.94 };
  for (const road of ROADS) {
    if (road.inCity || road.kind === "dirt" || road.bridge) continue;
    for (let i = 2; i < road.count - 2; i++) {
      const x = road.x[i], z = road.z[i];
      if (x < 1160 || x > LAND_EAST - 70 || z > -680 || z < -1040) continue;
      const score = Math.hypot(x - 1310, z + 795);
      if (score >= best) continue;
      best = score;
      junction = { road, at: i * road.step };
      join = roadAt(road, junction.at, { ...join });
    }
  }

  const mouth = highcrestTunnel[0]; // (1374, 148, -3050)
  const gateX = 1385;
  const deckZ = join.z - 56;
  const startY = join.y;
  const yAt = (z: number) => {
    const t = Math.max(0, Math.min(1, (join.z - z) / (join.z - mouth.z)));
    const blend = 0.55 * t + 0.45 * ease(t);
    return startY + (mouth.y - startY) * blend;
  };
  const apronSteps = Math.max(8, Math.ceil((join.z - deckZ) / 5));
  const apron: RoadPoint[] = Array.from({ length: apronSteps + 1 }, (_, i) => {
    const t = i / apronSteps;
    const z = join.z + (deckZ - join.z) * t;
    const x = join.x + (gateX - join.x) * (t * 0.28);
    return { x, y: yAt(z), z };
  });
  const deckJoin = apron[apron.length - 1];
  const deckControl: RoadPoint[] = [
    deckJoin,
    { x: join.x + (gateX - join.x) * 0.65, y: yAt((deckZ + LAND_NORTH) * 0.5), z: (deckZ + LAND_NORTH) * 0.5 },
    { x: gateX, y: yAt(LAND_NORTH), z: LAND_NORTH },
    { x: 1412, y: yAt(-1860), z: -1860 },
    { x: 1348, y: yAt(-2260), z: -2260 },
    { x: 1418, y: yAt(-2640), z: -2640 },
    { x: mouth.x, y: yAt(mouth.z + 110), z: mouth.z + 110 },
    { x: mouth.x, y: mouth.y, z: mouth.z + 36 },
    mouth,
  ];
  const deck = buildSplineRoute(deckControl, 10);
  const route = [...apron.slice(0, -1), ...deck];
  const gate = [gateX - TUNNEL_HALF - 4, gateX + TUNNEL_HALF + 4] as const;
  return { name: "Highcrest Freeway", half: TUNNEL_HALF, route, apron, deck, axis: "north", gate, junction };
}

/** Slow twisty alpine pass leaving Pine Ridge north across LAND_NORTH to Pine Ridge Gallery. */
export function pineRidgePass(): CityApproach {
  let best = Infinity;
  let junction: { road: Road; at: number } | undefined;
  let join = { x: 194, y: 88, z: -1330, dx: 0.9, dz: 0.2 };
  for (const road of ROADS) {
    if (road.inCity || road.bridge) continue;
    for (let i = 2; i < road.count - 2; i++) {
      const x = road.x[i], z = road.z[i];
      if (z > -1180 || x < -320 || x > 500) continue;
      // Prefer Pine Ridge Trail's northern bend near (194, -1330).
      const score = Math.hypot(x - 194, z + 1330) + 45 * Math.abs(road.dz[i]);
      if (score >= best) continue;
      best = score;
      junction = { road, at: i * road.step };
      join = roadAt(road, junction.at, { ...join });
    }
  }

  const mouth = pineRidgeGallery[0]; // (512, 210.8, -3360)
  const gateX = join.x;
  const deckZ = Math.max(LAND_NORTH + 44, join.z - 54);
  const apronSteps = Math.max(8, Math.ceil((join.z - deckZ) / 5));

  // Build horizontal plan first, then assign smoothly rising elevation by arc length
  // so sustained grades stay gentle and climbable by every car including the bus.
  const controlXZ: [number, number][] = [
    [gateX, deckZ],
    [gateX, LAND_NORTH],
    [gateX - 18, -1700],
    [gateX + 108, -1890],
    [gateX + 195, -2080],
    [gateX + 75, -2280],
    [gateX + 45, -2480],
    [gateX + 195, -2670],
    [gateX + 275, -2870],
    [gateX + 195, -3070],
    [mouth.x - 10, -3230],
    [mouth.x, mouth.z + 44],
    [mouth.x, mouth.z],
  ];
  const rawDeck = buildSplineRoute(controlXZ.map(([x, z]) => ({ x, y: 0, z })), 10);
  const dists = [0];
  for (let i = 1; i < rawDeck.length; i++) {
    dists.push(dists[i - 1] + Math.hypot(rawDeck[i].x - rawDeck[i - 1].x, rawDeck[i].z - rawDeck[i - 1].z));
  }
  const deckLen = dists[dists.length - 1];
  const apronLen = join.z - deckZ;
  const totalLen = apronLen + deckLen;
  const yAtDist = (d: number) => {
    const t = Math.max(0, Math.min(1, d / totalLen));
    return join.y + (mouth.y - join.y) * (0.55 * t + 0.45 * ease(t));
  };

  const apron: RoadPoint[] = Array.from({ length: apronSteps + 1 }, (_, i) => {
    const t = i / apronSteps;
    const d = apronLen * t;
    return { x: gateX, y: yAtDist(d), z: join.z - d };
  });
  const deck: RoadPoint[] = rawDeck.map((p, i) => ({
    x: p.x,
    y: i === rawDeck.length - 1 ? mouth.y : yAtDist(apronLen + dists[i]),
    z: p.z,
  }));
  const route = [...apron.slice(0, -1), ...deck];
  const gate = [gateX - PASS_HALF - 4, gateX + PASS_HALF + 4] as const;
  return { name: "Pine Ridge Pass", half: PASS_HALF, route, apron, deck, axis: "north", gate, junction };
}

/** Shape the new approach while retaining the ground triangles under existing roads. */
export function highwayCut(approach: CityApproach): GroundCut {
  const { route, deck, half, axis } = approach;
  if (axis === "east") {
    const x0 = route[0].x;
    const z1 = Math.max(...route.map((p) => p.z)) + 52;
    const z0 = Math.min(...route.map((p) => p.z)) - 52;
    return {
      x0, z0, z1,
      height(x, z, ground) {
        if (x <= x0 || z < z0 || z > z1) return ground;
        const road = nearestOn(route, x, z, half, approach.name);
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
        return nearestOn(route, x, z, half, approach.name).distance < half + 1 + radius;
      },
    };
  }

  const x0 = Math.min(...route.map((p) => p.x)) - 56;
  const x1 = Math.max(...route.map((p) => p.x)) + 56;
  const z0 = Math.min(...route.map((p) => p.z)) - 56;
  const z1 = route[0].z;
  const deckStartZ = deck[0].z;
  return {
    x0, x1, z0, z1,
    height(x, z, ground) {
      if (x < x0 || x > x1 || z < z0 || z >= z1) return ground;
      const road = nearestOn(route, x, z, half, approach.name);
      const blend = 1 - ease(Math.max(0, Math.min(1, (road.distance - (half + 10)) / 32)));
      if (!blend) return ground;
      if (z > LAND_NORTH) {
        const verge = clearOfRoads(x, z, 14);
        const away = ease(Math.max(0, Math.min(1, (verge - 10) / 4)));
        const pastDeck = ease(Math.max(0, Math.min(1, (deckStartZ - z) / 18)));
        const floor = road.y - 1.5 * pastDeck;
        return ground + (floor - ground) * blend * away;
      }
      return ground - Math.max(0, ground - road.y + 1.6) * blend;
    },
    clears(x, z, radius) {
      if (x + radius < x0 || x - radius > x1 || z + radius < z0 || z - radius > z1) return false;
      return nearestOn(route, x, z, half, approach.name).distance < half + 2 + radius;
    },
  };
}

/** The turnoff shares the terrain collider with the existing road. */
export function buildApron(place: Place, land: Land, apron: Route, half = TUNNEL_HALF): void {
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
  let dist = 0;
  for (let i = 1; i < apron.length; i++) {
    const a = apron[i - 1], b = apron[i];
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    const [nax, naz] = across(apron, i - 1);
    const [nbx, nbz] = across(apron, i);
    const wA = half + 3.5 * (1 - Math.min(1, dist / 16));
    const wB = half + 3.5 * (1 - Math.min(1, (dist + segLen) / 16));
    stamp(asphalt, [
      [a.x + nax * wA, a.z + naz * wA],
      [b.x + nbx * wB, b.z + nbz * wB],
      [b.x - nbx * wB, b.z - nbz * wB],
      [a.x - nax * wA, a.z - naz * wA],
    ], 0x55585e, 0.039);
    if (dist >= 16 && i % 2 === 1) {
      stamp(paint, [
        [a.x + nax * 0.11, a.z + naz * 0.11],
        [b.x + nbx * 0.11, b.z + nbz * 0.11],
        [b.x - nbx * 0.11, b.z - nbz * 0.11],
        [a.x - nax * 0.11, a.z - naz * 0.11],
      ], 0xe9bd66, 0.06);
    }
    dist += segLen;
  }
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  material.defines = ROAD_STRIP;
  place.scene.add(new THREE.Mesh(asphalt.build(), material), new THREE.Mesh(paint.build(), material));
}

type XYZ = [number, number, number];
const across = (
  route: Route,
  i: number,
  startNormal?: readonly [number, number],
  endNormal?: readonly [number, number],
): readonly [number, number] => {
  if (i === 0 && startNormal) return startNormal;
  if (i === route.length - 1 && endNormal) return endNormal;
  const { x } = route[i];
  // Both strips share the same cross-section at each east-west tunnel mouth.
  if ((i === 0 || i === route.length - 1) && (x === MOUTH_CITY || x === MOUTH_DESERT)) return [0, 1];
  const closed = route[0] === route[route.length - 1];
  const a = route[i === 0 && closed ? route.length - 2 : Math.max(0, i - 1)];
  const b = route[i === route.length - 1 && closed ? 1 : Math.min(route.length - 1, i + 1)];
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = Math.hypot(dx, dz) || 1;
  return [-dz / length, dx / length];
};

export interface StripOptions {
  enclosed?: boolean;
  openFrom?: number;
  visuals?: THREE.Group;
  half?: number;
  height?: number;
  repeat?: number;
  gallery?: boolean;
  startNormal?: readonly [number, number];
  endNormal?: readonly [number, number];
  bank?: (x: number, offset: number) => number;
  guide?: boolean;
  shoulder?: { width: number; height: (centerX: number, offset: number, x: number, z: number) => number };
  crossing?: boolean;
  colliders?: boolean;
}

/** All road and wall collisions come from the same strip drawn on screen. */
export function* buildStrip(
  place: Place | null,
  rapier: typeof RAPIER | null,
  route: Route,
  {
    enclosed = false,
    openFrom = Infinity,
    visuals,
    half = TUNNEL_HALF,
    height = 8,
    repeat = REPEAT,
    gallery = false,
    startNormal,
    endNormal,
    bank,
    guide = true,
    shoulder,
    crossing = false,
    colliders = true,
  }: StripOptions = {},
): Generator<void> {
  const material = enclosed
    ? (visuals && new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    : new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: crossing, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  if (material instanceof THREE.MeshLambertMaterial) material.defines = ROAD_STRIP;
  const point = (i: number, offset: number, up: number): XYZ => {
    const p = route[i], [nx, nz] = across(route, i, startNormal, endNormal);
    const x = p.x + nx * offset, z = p.z + nz * offset;
    const y = shoulder && Math.abs(offset) > half ? shoulder.height(p.x, offset, x, z) : bank ? bank(p.x, offset) : p.y;
    return [x, y + up, z];
  };
  const sections = bank ? 8 : 1;
  const edges = Array.from({ length: sections + 1 }, (_, i) => half * (1 - 2 * i / sections));
  const lampPitch = Math.max(1, Math.round(repeat / 6));
  const roadColor = enclosed ? (gallery ? 0x454950 : 0x41444a) : 0x555960;
  const wallColor = enclosed ? (gallery ? 0x6f685f : 0x777b7c) : 0xa1a29a;
  const roofColor = gallery ? 0x5b4a3d : 0x55595e;
  const lampOffset = Math.min(4.7, half * 0.58);

  const batch = material ? new Batch() : null;
  for (let start = 0; start < route.length - 1; start += 12) {
    const end = Math.min(start + 12, route.length - 1);
    const positions: number[] = [];
    const indices: number[] = [];
    function panel(a: XYZ, b: XYZ, c: XYZ, d: XYZ, color: number, solid = true): void {
      const [ux, uy, uz] = b.map((v, i) => v - a[i]);
      const [vx, vy, vz] = c.map((v, i) => v - a[i]);
      const normal = new THREE.Vector3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx).normalize();
      if (batch) batch.quad(a, b, c, d, normal.toArray(), color);
      if (!solid || !colliders) return;
      const base = positions.length / 3;
      positions.push(...a, ...b, ...c, ...d);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    for (let i = start; i < end; i++) {
      const j = i + 1;
      for (let k = 0; k < sections; k++) {
        const a = edges[k], b = edges[k + 1];
        panel(point(i, a, 0), point(j, a, 0), point(j, b, 0), point(i, b, 0), roadColor);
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
        const wallH = enclosed ? height : 1.15;
        if (i < openFrom) {
          const a = point(i, side * half, enclosed ? 0 : -0.05);
          const b = point(j, side * half, enclosed ? 0 : -0.05);
          const c = point(j, side * half, wallH);
          const d = point(i, side * half, wallH);
          const shade = gallery && i % lampPitch === 0 ? 0x5c4b3c : wallColor;
          if (side > 0) panel(b, a, d, c, shade);
          else panel(a, b, c, d, shade);
        }
      }
      // Paint and lamps in the straight section have the exact repeat pitch.
      if (guide && (enclosed ? i % lampPitch === 0 : i % 2 === 0)) {
        panel(point(i, 0.11, 0.025), point(j, 0.11, 0.025), point(j, -0.11, 0.025), point(i, -0.11, 0.025), 0xe9bd66, false);
        if (enclosed) {
          for (const offset of [-lampOffset, lampOffset]) {
            panel(point(i, offset - 0.23, height - 0.09), point(j, offset - 0.23, height - 0.09), point(j, offset + 0.23, height - 0.09), point(i, offset + 0.23, height - 0.09), 0xffe5b5, false);
          }
        }
      }
      if (enclosed) {
        panel(point(i, -half, height), point(j, -half, height), point(j, half, height), point(i, half, height), roofColor);
      } else {
        panel(point(i, -half, -0.35), point(j, -half, -0.35), point(j, half, -0.35), point(i, half, -0.35), 0x7b7770, false);
      }
    }
    if (colliders && place && rapier && positions.length) {
      place.world.createCollider(rapier.ColliderDesc.trimesh(
        new Float32Array(positions), new Uint32Array(indices), rapier.TriMeshFlags.FIX_INTERNAL_EDGES,
      ).setFriction(1));
    }
    yield;
  }
  const target = visuals ?? place?.scene;
  if (batch && material && target) target.add(new THREE.Mesh(batch.build(), material));
}

/** Build the persistent visual mesh group for an inter-place tunnel or gallery once. */
export function buildCorridorVisuals(corridor: Corridor): THREE.Group {
  const group = new THREE.Group();
  const normal: readonly [number, number] = corridor.axis === "x" ? [0, 1] : [1, 0];
  for (const _ of buildStrip(null, null, corridor.route, {
    enclosed: true,
    visuals: group,
    half: corridor.half,
    height: corridor.height,
    repeat: corridor.repeat,
    gallery: corridor.style === "gallery",
    startNormal: normal,
    endNormal: normal,
    colliders: false,
  })) { /* build synchronously once at boot */ }
  return group;
}

/** Build only the Rapier colliders for a corridor inside a Place. */
export function* buildCorridorColliders(place: Place, rapier: typeof RAPIER, corridor: Corridor): Generator<void> {
  const normal: readonly [number, number] = corridor.axis === "x" ? [0, 1] : [1, 0];
  yield* buildStrip(place, rapier, corridor.route, {
    enclosed: true,
    half: corridor.half,
    height: corridor.height,
    repeat: corridor.repeat,
    gallery: corridor.style === "gallery",
    startNormal: normal,
    endNormal: normal,
    colliders: true,
  });
}

export function highwaySupports(place: Place, route: Route, half = TUNNEL_HALF): void {
  const supports = new Batch();
  const offset = Math.max(2.6, half - 3.2);
  for (let i = 8; i + 1 < route.length; i += 4) {
    const { x, y, z } = route[i];
    const base = bareHeight(x, z) - 10;
    if (y - base < 5.5) continue;
    const [nx, nz] = across(route, i);
    for (const side of [-1, 1]) {
      const px = x + nx * side * offset;
      const pz = z + nz * side * offset;
      supports.box(px - 1.2, base, pz - 1.2, px + 1.2, y - 0.3, pz + 1.2, 0x969087);
    }
    const cap = half - 1;
    const x0 = Math.min(x - nx * cap, x + nx * cap) - 1.4;
    const x1 = Math.max(x - nx * cap, x + nx * cap) + 1.4;
    const z0 = Math.min(z - nz * cap, z + nz * cap) - 1.4;
    const z1 = Math.max(z - nz * cap, z + nz * cap) + 1.4;
    supports.box(x0, y - 2, z0, x1, y - 0.3, z1, 0x969087);
  }
  place.scene.add(new THREE.Mesh(supports.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));
}

/** A roadside sign oriented by yaw (`0` faces +Z / oncoming traffic going -Z). */
export function roadSign(place: Place, x: number, y: number, z: number, yaw: number, name: string): void {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#235b50";
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = "white";
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, 496, 112);
  ctx.font = "bold 44px system-ui";
  ctx.fillStyle = "white";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(name, 256, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(8, 2), new THREE.MeshBasicMaterial({ map: texture }));
  face.position.set(x, y + 4, z);
  face.rotation.y = yaw;
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 4, 0.16), new THREE.MeshLambertMaterial({ color: 0x777a7a }));
  post.position.set(x, y + 2, z);
  place.scene.add(face, post);
}

/** A simple east-west roadside sign, facing traffic coming along the road. */
export function sign(place: Place, x: number, y: number, z: number, eastbound: boolean, name: string): void {
  roadSign(place, x, y, z, eastbound ? -Math.PI / 2 : Math.PI / 2, name);
}

/** Concrete tunnel or alpine snow-shed portal frame + destination sign at a corridor mouth. */
export function corridorPortal(place: Place, corridor: Corridor, fromStart: boolean): void {
  const end = fromStart ? corridor.route[0] : corridor.route[corridor.route.length - 1];
  const color = corridor.style === "gallery" ? 0x725943 : 0x878179;
  const topH = corridor.height + 2.8;
  const portal = new Batch();
  const half = corridor.half;
  const depth = (fromStart ? 3 : -3) * corridor.dir;
  const label = fromStart ? placeLabel(corridor.to) : placeLabel(corridor.from);

  if (corridor.axis === "x") {
    const a = Math.min(end.x, end.x + depth), b = Math.max(end.x, end.x + depth);
    portal.box(a, end.y - 1, end.z - half - 4, b, end.y + topH, end.z - half, color);
    portal.box(a, end.y - 1, end.z + half, b, end.y + topH, end.z + half + 4, color);
    portal.box(a, end.y + corridor.height, end.z - half, b, end.y + topH, end.z + half, color);
    const signX = end.x - 12 * (fromStart ? corridor.dir : -corridor.dir);
    sign(place, signX, end.y, end.z + (fromStart ? half + 3 : -(half + 3)), fromStart ? corridor.dir > 0 : corridor.dir < 0, label);
  } else {
    const a = Math.min(end.z, end.z + depth), b = Math.max(end.z, end.z + depth);
    portal.box(end.x - half - 4, end.y - 1, a, end.x - half, end.y + topH, b, color);
    portal.box(end.x + half, end.y - 1, a, end.x + half + 4, end.y + topH, b, color);
    portal.box(end.x - half, end.y + corridor.height, a, end.x + half, end.y + topH, b, color);
    // Going north (-Z): approaching from south (fromStart) looks toward -Z, so sign faces +Z (yaw 0).
    // Going south (+Z): approaching from north (!fromStart) looks toward +Z, so sign faces -Z (yaw PI).
    const approachDir = fromStart ? corridor.dir : -corridor.dir;
    const signZ = end.z - 12 * approachDir;
    const signX = end.x + (approachDir < 0 ? half + 3 : -(half + 3));
    roadSign(place, signX, end.y, signZ, approachDir < 0 ? 0 : Math.PI, label);
  }
  place.scene.add(new THREE.Mesh(portal.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));
}

export function tunnelSign(place: Place, fromCity: boolean): void {
  corridorPortal(place, {
    id: "redrock",
    name: "Redrock Tunnel",
    roadName: "Redrock Highway",
    from: "city",
    to: "desert",
    axis: "x",
    dir: 1,
    startCoord: MOUTH_CITY,
    endCoord: MOUTH_DESERT,
    midCoord: (MOUTH_CITY + MOUTH_DESERT) / 2,
    hideHalf: 76,
    repeat: REPEAT,
    y: TUNNEL_Y,
    half: TUNNEL_HALF,
    height: 8,
    style: "tunnel",
    route: tunnel,
  }, fromCity);
}

export { CITY_NAME, DESERT_NAME, HIGHCREST_TUNNEL_CORRIDOR, MOUNTAIN_NAME, PINE_RIDGE_GALLERY_CORRIDOR };

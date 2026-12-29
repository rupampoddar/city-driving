import { ROAD_PAINT } from "./night-lights";
import { CIRCLE, CLEARINGS, LIGHTHOUSE, TOWER_PLAZA, TUNNEL } from "./plan";
import { buildingCorners, cleared, type BuildingLook, type PlacedBuilding } from "./edits";
import { NORTH_TOWERS, towerHeight } from "./towers";
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { CITY_HALF, RIVER, outerDistrictAt, clamp, makeRandom } from "./layout";
import { Batch, STYLE, type ShadowCaster } from "./geometry";
import {
  JUNCTIONS,
  LAND_EAST,
  LAND_NORTH,
  PLOTS,
  ROADS,
  clearOfRoads,
  outsideCity,
  roadAt,
  rolls,
  shoreDistance,
  type Road,
  type RoadSpot,
} from "./roads";
import { RIDGE_TUNNEL_DOOR } from "./hidden-tunnels";
import { beside, type Land } from "./land";
import type { PropSpawn } from "./props";

/**
 * What stands on the land outside the square: road surfaces and their paint, the
 * bridge over the river mouth, houses along the lanes, woods, and the lighthouse.
 *
 * It has its own random numbers, so nothing here can move anything in the city.
 */

const ASPHALT = 0x55585e;
const DIRT = 0xb08a5a;
const PAINT = 0xe4e2da;
const PAINT_YELLOW = 0xe0ac3a;
const STONE = 0xa79f91;
/** Road surfaces lie this far above the ground they follow. */
const LIFT = 0.035;
// Flush city links sit between the paving (0.008) and wear marks (0.016).
const roadLift = (road: Road) => road.inCity ? 0.012 : LIFT;
/** Roads are drawn in squares this big, so the ones out of view are skipped. */
const TILE = 440;

const WALLS = [0xe0b27a, 0xe8d3a6, 0xd9e0dc, 0x9fb4bd, 0xe3c3b0, 0xc9b79c, 0xb9c4a3, 0xefe9dc, 0xc98f6b];
const ROOFS = [0xc96a4c, 0xbd5c42, 0x94786a, 0x6f7a80, 0x8a5a48];

const LOOKS: Record<BuildingLook, { color: number; roof: number; style: number }> = {
  house: { color: 0xe8d3a6, roof: 0xc96a4c, style: STYLE.punched },
  brick: { color: 0xa65b45, roof: 0x94786a, style: STYLE.plain },
  glass: { color: 0x5b7f9d, roof: 0x6f7a80, style: STYLE.curtain },
  metal: { color: 0x969592, roof: 0x6f7a80, style: STYLE.corrugated },
};

interface House {
  x: number;
  z: number;
  y: number;
  w: number;
  d: number;
  h: number;
  yaw: number;
  color: number;
  roof: number;
  style: number;
  hidden: boolean;
  shadowHeight: number;
  radius: number;
  placed?: boolean;
}

export interface CountryTree {
  x: number;
  z: number;
  scale: number;
}

const spot: RoadSpot = { x: 0, y: 0, z: 0, dx: 0, dz: 0 };

function tile(tiles: Map<string, Batch>, x: number, z: number): Batch {
  const key = `${Math.floor(x / TILE)},${Math.floor(z / TILE)}`;
  let batch = tiles.get(key);
  if (!batch) tiles.set(key, (batch = new Batch()));
  return batch;
}

export interface RoadTurnoff {
  road: Road;
  at: number;
}

export interface BoundaryGates {
  east?: readonly (readonly [number, number])[];
  north?: readonly (readonly [number, number])[];
}

export class Country {
  readonly casters: ShadowCaster[] = [];
  readonly trees: CountryTree[] = [];
  readonly propSpawns: PropSpawn[] = [];
  /** Outlines of the houses, for the map. */
  readonly outlines: (readonly [number, number])[][] = [];
  readonly placedOutlines: (readonly [number, number])[][] = [];
  private readonly houses: House[] = [];
  private readonly random = makeRandom(9127);
  private readonly surface = new Map<string, Batch>();
  private readonly paint = new Map<string, Batch>();
  private readonly solid = new Batch();
  private readonly details: { mesh: THREE.Mesh; range: number }[] = [];

  constructor(
    private readonly rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
    private readonly land: Land,
  ) {}

  *build(gates?: BoundaryGates, turnoffs: readonly RoadTurnoff[] = []): Generator<void> {
    for (const road of ROADS) {
      yield* this.pave(road);
      yield;
    }
    for (const road of ROADS) {
      const roadTurnoffs = turnoffs.filter((t) => t.road === road).map((t) => t.at);
      yield* this.mark(road, roadTurnoffs);
      yield;
    }
    yield* this.paveCorners();
    this.pavePlots();
    this.buildBridge();
    this.buildHighwayDelineators();
    this.buildTunnel();
    this.buildPlaza();
    this.buildWalls(gates);
    yield;
    yield* this.placeHouses();
    yield;
    yield* this.plantTrees();
    yield;
    yield* this.placeLamps();
    this.buildLighthouse();
    this.furnishBeaches();
    // Houses and woods must see the full original set during generation.
    for (const house of this.houses) {
      if (!house.hidden) this.installHouse(house);
      yield;
    }
  }

  // --- Roads ----------------------------------------------------------------

  /** Lays a flat convex shape on the ground. */
  private lay(tiles: Map<string, Batch>, shape: readonly (readonly [number, number])[], color: number, lift: number): void {
    const batch = tile(tiles, shape[0][0], shape[0][1]);
    this.land.drape(shape, (piece) => {
      for (const p of piece) p[1] += lift;
      for (let i = 1; i + 1 < piece.length; i += 2) {
        batch.quad(piece[0], piece[i], piece[i + 1], piece[Math.min(i + 2, piece.length - 1)], [0, 1, 0], color);
      }
    });
  }

  /** A length of road or paint, on the ground or up on the bridge. */
  private strip(tiles: Map<string, Batch>, road: Road, s0: number, s1: number, c0: number, c1: number, color: number, lift: number): void {
    const corners = [beside(road, s0, c0), beside(road, s0, c1), beside(road, s1, c1), beside(road, s1, c0)];
    const middle = (s0 + s1) / 2;
    if (road.inCity || (road.bridge && middle > road.bridge[0] - 12 && middle < road.bridge[1] + 12)) {
      const [a, b, c, d] = corners.map((p) => [p.x, p.y + lift, p.z]);
      tile(tiles, a[0], a[2]).quad(a, b, c, d, [0, 1, 0], color);
    } else this.lay(tiles, corners.map((p) => [p.x, p.z] as const), color, lift);
  }

  /** Where the drawn road starts and stops: outside the ring road it leaves from. */
  private span(road: Road): [number, number] {
    const ends: [number, number] = [0, road.length];
    if (road.inCity) return ends;
    roadAt(road, 0, spot);
    if (outsideCity(spot.x, spot.z) === 0) ends[0] = 12;
    roadAt(road, road.length, spot);
    if (outsideCity(spot.x, spot.z) === 0) ends[1] -= 12;
    return ends;
  }

  private *pave(road: Road): Generator<void> {
    const [from, to] = this.span(road);
    const color = road.kind === "dirt" ? DIRT : ASPHALT;
    const n = Math.ceil((to - from) / 8);
    for (let i = 0; i < n; i++) {
      if (i % 32 === 0) yield;
      const s0 = from + ((to - from) * i) / n;
      const s1 = from + ((to - from) * (i + 1)) / n;
      this.strip(this.surface, road, s0, s1, -road.half, road.half, color, roadLift(road));
    }
  }

  private *mark(road: Road, turnoffs: readonly number[] = []): Generator<void> {
    if (road.kind === "dirt") return;
    const [from, to] = this.span(road);
    const gaps: number[] = road.inCity ? [0, road.length] : [];
    gaps.push(...turnoffs);
    for (const { x, z, city } of JUNCTIONS) {
      if (city) continue;
      let near = 30;
      let at = -1;
      for (let i = 0; i < road.count; i++) {
        const dx = road.x[i] - x, dz = road.z[i] - z;
        if (Math.abs(dx) >= near || Math.abs(dz) >= near) continue;
        const d = Math.hypot(dx, dz);
        if (d < near) [near, at] = [d, i * road.step];
      }
      if (near < 6) gaps.push(at);
      yield;
    }
    const open = (s: number) => gaps.every((g) => Math.abs(s - g) > 17);
    const lift = roadLift(road) + 0.012;
    const wide = road.kind === "highway";
    const gap = 9;
    let marked = 0;
    for (let s = from + 1; s < to - gap; s += gap) {
      if (++marked % 16 === 0) yield;
      if (!open(s) || !open(s + gap)) continue;
      // One dash to every gap's length; unbroken lines take it in two halves, to follow the curve.
      for (const c of wide ? [-6.1, 5.9] : [-0.12]) this.strip(this.paint, road, s, s + 4, c, c + (wide ? 0.2 : 0.24), wide ? PAINT : PAINT_YELLOW, lift);
      for (const half of [s, s + gap / 2]) {
        if (wide) for (const c of [-0.35, 0.17]) this.strip(this.paint, road, half, half + gap / 2, c, c + 0.18, PAINT_YELLOW, lift);
        for (const c of [-road.half + 0.5, road.half - 0.65]) this.strip(this.paint, road, half, half + gap / 2, c, c + 0.18, PAINT, lift);
      }
    }
  }

  /** Rounds off the corners where roads meet at an angle. */
  private *paveCorners(): Generator<void> {
    for (const j of JUNCTIONS) {
      if (j.city) continue;
      const wide = ROADS.some((r) => r.kind === "highway" && this.touches(r, j.x, j.z));
      this.disc(j.x, j.z, wide ? 15 : 12.5);
      yield;
    }
  }

  private touches(road: Road, x: number, z: number): boolean {
    for (let i = 0; i < road.count; i++) {
      const dx = road.x[i] - x, dz = road.z[i] - z;
      if (Math.abs(dx) < 5 && Math.abs(dz) < 5 && Math.hypot(dx, dz) < 5) return true;
    }
    return false;
  }

  private disc(x: number, z: number, radius: number): void {
    const rim = Array.from({ length: 20 }, (_, i): [number, number] => {
      const a = (i / 20) * Math.PI * 2;
      return [x + Math.cos(a) * radius, z + Math.sin(a) * radius];
    });
    this.lay(this.surface, rim.reverse(), ASPHALT, LIFT);
  }

  private pavePlots(): void {
    for (const { x, z, hw, hd } of PLOTS) {
      this.lay(this.surface, [[x - hw, z + hd], [x + hw, z + hd], [x + hw, z - hd], [x - hw, z - hd]], 0x6b6d70, LIFT);
    }
  }

  private buildBridge(): void {
    for (const road of ROADS) {
      if (!road.bridge) continue;
      const from = road.bridge[0] - 12;
      const to = road.bridge[1] + 12;
      const n = Math.round((to - from) / 6);
      const hulls = (s0: number, s1: number, c0: number, c1: number, low: number, high: number, color: number) => {
        const corner = (s: number, c: number, dy: number) => {
          const p = beside(road, s, c);
          return [p.x, p.y + dy, p.z];
        };
        const [a, b, c, d] = [corner(s0, c0, high), corner(s0, c1, high), corner(s1, c1, high), corner(s1, c0, high)];
        const under = (v: number[]) => [v[0], v[1] - (high - low), v[2]];
        roadAt(road, (s0 + s1) / 2, spot);
        const right = [-spot.dz, 0, spot.dx];
        this.solid.quad(a, b, c, d, [0, 1, 0], color);
        this.solid.quad(b, under(b), under(c), c, right, color);
        this.solid.quad(d, under(d), under(a), a, right.map((v) => -v), color);
        this.solid.quad(under(a), under(d), under(c), under(b), [0, -1, 0], color);
        const hull = this.rapier.ColliderDesc.convexHull(
          new Float32Array([a, b, c, d, under(a), under(b), under(c), under(d)].flat()),
        );
        if (hull) this.world.createCollider(hull.setFriction(1));
      };
      for (let i = 0; i < n; i++) {
        const s0 = from + ((to - from) * i) / n;
        const s1 = from + ((to - from) * (i + 1)) / n;
        hulls(s0, s1, -road.half - 0.9, road.half + 0.9, -1.2, 0, 0x77736b);
        for (const c of [-road.half - 0.9, road.half + 0.2]) hulls(s0, s1, c, c + 0.7, 0, 1.1, STONE);
      }
      // Piers either side of the channel, which boats use.
      for (let s = from; s < to; s++) {
        roadAt(road, s, spot);
        for (const z of [-15, 36]) {
          if (Math.abs(spot.z - z) > 0.51) continue;
          this.solid.box(spot.x - 11, RIVER.waterY - 9, z - 1.5, spot.x + 11, spot.y - 1.1, z + 1.5, 0x8d877c);
        }
      }
    }
  }

  /** Crisp roadside delineator posts along highways so fast sweeping curves read early. */
  private buildHighwayDelineators(): void {
    for (const road of ROADS) {
      if (road.kind !== "highway") continue;
      for (let s = 30; s < road.length - 30; s += 34) {
        if (road.bridge && s > road.bridge[0] - 18 && s < road.bridge[1] + 18) continue;
        roadAt(road, s, spot);
        if (spot.x > TUNNEL.x0 - 20 && spot.x < TUNNEL.x1 + 20 && Math.abs(spot.z - TUNNEL.z) < 40) continue;
        for (const side of [-1, 1]) {
          const p = beside(road, s, side * (road.half + 1.35));
          if (outsideCity(p.x, p.z) < 4 || clearOfRoads(p.x, p.z, 1.5) < 0.9) continue;
          const y = this.land.heightAt(p.x, p.z);
          this.solid.box(p.x - 0.08, y - 0.1, p.z - 0.08, p.x + 0.08, y + 0.92, p.z + 0.08, 0xe8edf2);
          this.solid.box(p.x - 0.1, y + 0.64, p.z - 0.1, p.x + 0.1, y + 0.84, p.z + 0.1, side > 0 ? 0xffae34 : 0xeff4f8);
        }
      }
    }
  }

  // --- Edges ----------------------------------------------------------------

  private slab(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    this.world.createCollider(
      this.rapier.ColliderDesc.cuboid((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2).setTranslation(
        (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2,
      ),
    );
  }

  /** The slopes at the far edge back onto a final invisible stop. */
  private buildWalls(gates?: BoundaryGates): void {
    const span = (
      lo: number,
      hi: number,
      gaps: readonly (readonly [number, number])[] | undefined,
      put: (a: number, b: number) => void,
    ) => {
      let from = lo;
      const sorted = [...(gaps ?? [])].sort((a, b) => a[0] - b[0]);
      for (const [a, b] of sorted) {
        if (b <= lo || a >= hi) continue;
        if (a > from) put(from, a);
        from = Math.max(from, b);
      }
      if (hi > from) put(from, hi);
    };
    span(-1100, LAND_EAST, gates?.north, (x0, x1) => this.slab(x0, -12, LAND_NORTH, x1, 260, LAND_NORTH + 1));
    span(LAND_NORTH, 1300, gates?.east, (z0, z1) => this.slab(LAND_EAST - 1, -12, z0, LAND_EAST, 260, z1));
  }

  private buildTunnel(): void {
    const { x0, x1, floor, z } = TUNNEL;
    const ceiling = floor + 9;
    const top = ceiling + 3;
    const [door0, door1] = RIDGE_TUNNEL_DOOR;
    // A cut-and-cover tunnel. The earth banks overlap the roof on both sides,
    // with one hidden side doorway cut into the north wall.
    for (const side of [-1, 1]) {
      const a = z + side * 13;
      const b = z + side * 28;
      const zMin = Math.min(a, b), zMax = Math.max(a, b);
      const spans: [number, number][] = side === -1 ? [[x0, door0], [door1, x1]] : [[x0, x1]];
      for (const [sx0, sx1] of spans) {
        this.solid.box(sx0, floor - 1, zMin, sx1, ceiling, zMax, 0x64656a);
        this.slab(sx0, floor - 1, zMin, sx1, ceiling, zMax);
        const stripe = a - side * 0.05;
        this.solid.box(sx0, floor + 1, stripe - 0.05, sx1, floor + 1.4, stripe + 0.05, 0xf3b94e);
      }
      if (side === -1) {
        // Lintel above the side doorway.
        this.solid.box(door0, floor + 5.5, zMin, door1, ceiling, zMax, 0x64656a);
        this.slab(door0, floor + 5.5, zMin, door1, ceiling, zMax);
      }
      for (let x = x0 + 4; x < x1; x += 13) {
        const light = z + side * 7;
        this.solid.box(x, ceiling - 0.22, light - 0.36, x + 5, ceiling, light + 0.36, 0xffedbe);
        const lamp = (u: number, v: number) => [x + u, ceiling - 0.22, light + v];
        this.solid.quad(lamp(0, -0.36), lamp(5, -0.36), lamp(5, 0.36), lamp(0, 0.36), [0, -1, 0], 0xffedbe);
      }
    }
    this.solid.box(x0, ceiling, z - 32, x1, top, z + 32, 0x648a45, STONE);
    this.solid.quad([x0, ceiling, z - 13], [x1, ceiling, z - 13], [x1, ceiling, z + 13], [x0, ceiling, z + 13], [0, -1, 0], 0x333944);
    this.slab(x0, ceiling, z - 32, x1, top, z + 32);
    this.casters.push({ x0, x1, z0: z - 14, z1: z + 14, height: 1 });
  }

  private buildPlaza(): void {
    const { x, z, hw, hd } = TOWER_PLAZA;
    this.lay(this.surface, [[x - hw, z + hd], [x + hw, z + hd], [x + hw, z - hd], [x - hw, z - hd]], 0xbab5ab, LIFT);
    for (const tower of NORTH_TOWERS) {
      const { x, z } = tower;
      const { w, d } = tower.tiers[0];
      const [a, b, c, e] = [x - w / 2, x + w / 2, z - d / 2, z + d / 2];
      this.slab(a, 0, c, b, towerHeight(tower), e);
      this.outlines.push([[a, c], [b, c], [b, e], [a, e]]);
    }
    // A stand of trees in the middle of the roundabout.
    for (let i = 0; i < 9; i++) {
      const angle = i * Math.PI * 2 / 9;
      this.trees.push({ x: CIRCLE.x + 13 * Math.cos(angle), z: CIRCLE.z + 13 * Math.sin(angle), scale: 1.3 });
    }
  }

  private reserved(x: number, z: number, room: number): boolean {
    return [...PLOTS, TOWER_PLAZA].some((q) => Math.abs(q.x - x) < q.hw + room && Math.abs(q.z - z) < q.hd + room)
      || Math.hypot(x - CIRCLE.x, z - CIRCLE.z) < CIRCLE.radius + room
      || (x > TUNNEL.x0 - room && x < TUNNEL.x1 + room && Math.abs(z - TUNNEL.z) < 36 + room);
  }

  // --- Houses ---------------------------------------------------------------

  private *placeHouses(): Generator<void> {
    const r = this.random;
    for (const road of ROADS) {
      if (road.kind !== "street" || road.inCity) continue;
      for (const side of [-1, 1]) {
        yield;
        let s = 24 + r() * 8;
        while (s < road.length - 18) {
          roadAt(road, s, spot);
          const area = outerDistrictAt(spot.x, spot.z);
          const works = area === "Eastbank Works";
          const urban = area === "Spire District" || area === "Highgate";
          const shop = road.length > 310 && !works && r() < 0.48;
          const w = works ? 25 + r() * 16 : urban ? 17 + r() * 9 : 10 + r() * 6;
          const d = works ? 20 : urban ? 15 : 9 + r() * 3;
          const back = road.half + (shop ? 5 : 7 + r() * 4) + d / 2;
          const p = beside(road, s, side * back);
          s += w + 3 + r() * 5;
          const radius = Math.hypot(w, d) / 2;
          if (outsideCity(p.x, p.z) < radius || shoreDistance(p.x, p.z) < 38 || this.reserved(p.x, p.z, radius)) continue;
          if (clearOfRoads(p.x, p.z, radius + 2) < radius + 1) continue;
          if (this.nearHouse(p.x, p.z, radius)) continue;
          const yaw = Math.atan2(-spot.dz, spot.dx) + (side > 0 ? Math.PI : 0);
          const h = works ? 9 + r() * 6 : urban ? 14 + r() * 38 : shop ? 5 + r() * 4 : 3.8 + (r() < 0.55 ? 3 : 0);
          const style = works ? STYLE.corrugated : urban || shop ? STYLE.curtain : STYLE.punched;
          const house = this.addHouse(p.x, p.z, w, d, h, yaw, works ? 0x878c91 : undefined, undefined, style);
          if (shop) {
            const color = this.pickAwning();
            if (house.hidden) continue;
            const base = this.land.heightAt(p.x, p.z);
            const awning = tile(this.surface, p.x, p.z);
            const point = (u: number, v: number) => [
              p.x + u * Math.cos(yaw) + v * Math.sin(yaw),
              base + 3.5 - (v - d / 2) * 0.32,
              p.z - u * Math.sin(yaw) + v * Math.cos(yaw),
            ];
            const a = point(-w / 2, d / 2 + 2);
            const b = point(w / 2, d / 2 + 2);
            const c = point(w / 2, d / 2);
            const e = point(-w / 2, d / 2);
            awning.quad(a, b, c, e, [0, 1, 0], color);
            awning.quad(e, c, b, a, [0, -1, 0], color);
          }
        }
      }
    }
  }

  private pickAwning(): number {
    return [0xd34d37, 0x16837b, 0xf4ae38, 0x417098][Math.floor(this.random() * 4)];
  }

  private addHouse(
    x: number, z: number, w: number, d: number, h: number, yaw: number,
    color = WALLS[Math.floor(this.random() * WALLS.length)],
    roof = ROOFS[Math.floor(this.random() * ROOFS.length)],
    style: number = STYLE.punched,
  ): House {
    return this.storeHouse(x, z, w, d, h, yaw, color, roof, style, (x, z) => this.land.heightAt(x, z), false);
  }

  addPlacedBuilding(b: PlacedBuilding, ground: (x: number, z: number) => number): ShadowCaster | undefined {
    const { color, roof, style } = LOOKS[b.look];
    const house = this.storeHouse(b.x, b.z, b.w, b.d, b.h, b.turn * Math.PI / 180, color, roof, style, ground, true);
    return house.hidden ? undefined : this.installHouse(house);
  }

  private storeHouse(
    x: number, z: number, w: number, d: number, h: number, yaw: number,
    color: number, roof: number, style: number, ground: (x: number, z: number) => number,
    placed: boolean,
  ): House {
    const corners = buildingCorners(x, z, w, d, yaw);
    const heights = corners.map(([x, z]) => ground(x, z));
    const radius = Math.hypot(w, d) / 2;
    const inCutting = this.land.clearsScenery(x, z, radius) || corners.some(([x, z]) => Math.abs(this.land.groundShift(x, z)) > 0.5);
    const low = Math.min(...heights) - 0.3;
    const top = Math.max(...heights) + h;
    const house = {
      x, z, y: low, w, d, h: top - low, yaw, color, roof, style, placed,
      shadowHeight: (placed ? top - low : h) + 2,
      radius,
      hidden: inCutting || (!placed && cleared(CLEARINGS, x, z)),
    };
    this.houses.push(house);
    return house;
  }

  private installHouse({ x, z, y, w, d, h, yaw, placed, shadowHeight }: House): ShadowCaster {
    const corners = buildingCorners(x, z, w, d, yaw);
    (placed ? this.placedOutlines : this.outlines).push(corners);
    const caster = { x0: 0, z0: 0, x1: 0, z1: 0, height: shadowHeight, corners };
    if (!placed) this.casters.push(caster);
    this.world.createCollider(
      this.rapier.ColliderDesc.cuboid(w / 2, h / 2, d / 2)
        .setTranslation(x, y + h / 2, z)
        .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })
        .setFriction(1),
    );
    return caster;
  }

  // --- Woods and furniture ----------------------------------------------------

  private nearHouse(x: number, z: number, padding: number): boolean {
    for (const house of this.houses) {
      const dx = house.x - x, dz = house.z - z;
      const reach = house.radius + padding;
      if (Math.abs(dx) < reach && Math.abs(dz) < reach && Math.hypot(dx, dz) < reach) return true;
    }
    return false;
  }

  private free(x: number, z: number, room: number): boolean {
    return (
      clearOfRoads(x, z, room + 1) > room &&
      !this.nearHouse(x, z, 2) &&
      !this.reserved(x, z, 4)
    );
  }

  private *plantTrees(): Generator<void> {
    const r = this.random;
    for (let k = 0; k < 14500 && this.trees.length < 2450; k++) {
      if (k % 80 === 0) yield;
      const x = -960 + r() * (LAND_EAST + 950);
      const z = LAND_NORTH + 6 + r() * (1110 - LAND_NORTH);
      if (outsideCity(x, z) < 5 || !this.land.contains(x, z)) continue;
      if (x < 1090 && z > -960 && r() < 0.47) continue;
      // Groves with open ground between them, and none on the sand.
      if (rolls(x * 2.4 + 300, z * 2.4) < -0.02 + r() * 0.25) continue;
      if (shoreDistance(x, z) < 52 || !this.free(x, z, 4.5)) continue;
      this.trees.push({ x, z, scale: 1 + r() * 0.75 });
    }
  }

  private *placeLamps(): Generator<void> {
    for (const road of ROADS) {
      if (road.kind === "dirt") continue;
      yield;
      const gap = road.kind === "highway" ? 58 : 44;
      let side = 1;
      for (let s = 42; s < road.length - 24; s += gap) {
        side = -side;
        if (road.bridge && s > road.bridge[0] - 14 && s < road.bridge[1] + 14) continue;
        const p = beside(road, s, side * (road.half + 1.7));
        if (outsideCity(p.x, p.z) < 2 || this.reserved(p.x, p.z, 1) || clearOfRoads(p.x, p.z, 2) < 1.2) continue;
        roadAt(road, s, spot);
        // The arm reaches back over the road.
        this.propSpawns.push({
          kind: "lamp", x: p.x, y: this.land.heightAt(p.x, p.z), z: p.z, yaw: Math.atan2(-spot.dz * side, spot.dx * side),
        });
      }
    }
  }

  private buildLighthouse(): void {
    const { x, z } = LIGHTHOUSE;
    const y = this.land.heightAt(x, z) - 0.5;
    const rings: [number, number, number][] = [[0, 3.6, 0xf3efe6], [6, 3.2, 0xc8352a], [12, 2.8, 0xf3efe6], [18, 2.45, 0xc8352a], [24, 2.1, 0xf3efe6]];
    const n = 14;
    const ring = (r0: number, y0: number, r1: number, y1: number, color: number) => {
      for (let i = 0; i < n; i++) {
        const [a0, a1] = [(i / n) * Math.PI * 2, ((i + 1) / n) * Math.PI * 2];
        const p = (a: number, r: number, h: number) => [x + Math.cos(a) * r, y + h, z + Math.sin(a) * r];
        const m = (a0 + a1) / 2;
        this.solid.quad(p(a1, r0, y0), p(a0, r0, y0), p(a0, r1, y1), p(a1, r1, y1), [Math.cos(m), 0.1, Math.sin(m)], color);
      }
    };
    rings.forEach(([h, r, color], i) => ring(r, h, rings[i + 1]?.[1] ?? 1.85, h + 6, color));
    ring(3, 30, 3, 30.5, 0x3b4046);
    ring(0.01, 30.5, 3, 30.501, 0x3b4046);
    ring(1.5, 30.5, 1.5, 33.4, 0xfff1b8);
    ring(2, 33.4, 0.1, 35.4, 0xc8352a);
    this.world.createCollider(this.rapier.ColliderDesc.cylinder(15.5, 3.5).setTranslation(x, y + 15.5, z));
    this.casters.push({ x0: x - 3.4, x1: x + 3.4, z0: z - 3.4, z1: z + 3.4, height: 33 });
    this.addHouse(x + 9, z - 13, 9, 7, 3.6, 0.2, 0xf3efe6, 0xc96a4c);
  }

  private furnishBeaches(): void {
    const r = this.random;
    const colors = [0xd9483b, 0xf2c14e, 0x2f8f9d, 0xf4efe4];
    let made = 0;
    for (let k = 0; k < 900 && made < 34; k++) {
      const x = -790 + r() * 1700;
      const z = -420 + r() * 1370;
      if (outsideCity(x, z) === 0 || !this.land.contains(x, z) || (x > CITY_HALF && z < 400)) continue;
      const shore = shoreDistance(x, z);
      if (shore < 21 || shore > 33) continue;
      made++;
      const y = this.land.heightAt(x, z);
      this.propSpawns.push({ kind: "bench", x: x + 1.6, y, z, yaw: r() * 6 });
      // A parasol: a pole and four sloping panels.
      this.solid.box(x - 0.05, y, z - 0.05, x + 0.05, y + 2.3, z + 0.05, 0xe8e2d5);
      const color = colors[made % colors.length];
      const w = 1.5;
      const peak = [x, y + 2.7, z];
      const rim = [[-w, -w], [w, -w], [w, w], [-w, w]].map(([a, b]) => [x + a, y + 2.1, z + b]);
      rim.forEach((p, i) => {
        const q = rim[(i + 1) % 4];
        this.solid.quad(q, p, peak, peak, [(p[0] + q[0]) / 2 - x, 1.6, (p[2] + q[2]) / 2 - z], i % 2 ? color : 0xf4efe4);
      });
    }
    // Sails out on the water.
    for (const [x, z, yaw] of [[-905, 120, 0.4], [-960, 330, 2], [-870, -160, 1.2], [-420, 850, 0.8], [-560, 960, 2.4], [430, 900, 1.6], [640, 980, 0.2], [-120, 1080, 1]]) {
      const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
      const p = (u: number, h: number, v: number) => [x + u * c + v * s, RIVER.waterY + h, z - u * s + v * c];
      const side = [s, 0, c];
      this.solid.quad(p(-4, 0, 1.1), p(4.5, 0, 0), p(4.5, 1.3, 0), p(-4, 1.1, 1.1), side, 0xf4efe4);
      this.solid.quad(p(4.5, 0, 0), p(-4, 0, -1.1), p(-4, 1.1, -1.1), p(4.5, 1.3, 0), side.map((v) => -v), 0xf4efe4);
      this.solid.quad(p(-4, 1.1, 1.1), p(4.5, 1.3, 0), p(4.5, 1.3, 0), p(-4, 1.1, -1.1), [0, 1, 0], 0xb98a5a);
      for (const [a, b] of [[side, 1], [side.map((v) => -v), -1]] as const) {
        const main = [p(-3.4, 2, 0), p(0.2, 2, 0), p(0.3, 11, 0)];
        const jib = [p(0.7, 2, 0), p(4.2, 1.6, 0), p(0.6, 9.4, 0)];
        for (const sail of [main, jib]) {
          const [u, v, w] = b > 0 ? sail : [sail[1], sail[0], sail[2]];
          this.solid.quad(u, v, w, w, a as number[], 0xfbf8ef);
        }
      }
    }
  }

  // --- Meshes ---------------------------------------------------------------

  render(camera: THREE.Vector3): void {
    for (const { mesh, range } of this.details) {
      const { center, radius } = mesh.geometry.boundingSphere!;
      mesh.visible = Math.hypot(camera.x - center.x, camera.z - center.z) < range + radius;
    }
  }

  *finish(scene: THREE.Scene, shaded: (m: THREE.Material) => void, facade: THREE.Material, box: THREE.BufferGeometry, roof: THREE.BufferGeometry): Generator<void> {
    const flat = function* (this: Country, tiles: Map<string, Batch>, offset: number) {
      const material = new THREE.MeshLambertMaterial({
        vertexColors: true, polygonOffset: true, polygonOffsetFactor: offset, polygonOffsetUnits: offset * 2,
      });
      if (tiles === this.paint) material.defines = ROAD_PAINT;
      shaded(material);
      for (const batch of tiles.values()) {
        const mesh = new THREE.Mesh(batch.build(), material);
        mesh.geometry.computeBoundingSphere();
        this.details.push({ mesh, range: tiles === this.paint ? 170 : 240 });
        scene.add(mesh);
        yield;
      }
      tiles.clear();
    };
    yield* flat.call(this, this.surface, -2);
    yield* flat.call(this, this.paint, -4);
    scene.add(new THREE.Mesh(this.solid.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));

    // Group the houses by neighbourhood so whole streets can be culled together.
    const neighbourhoods = new Map<string, House[]>();
    for (const h of this.houses) {
      const key = Math.floor((h.x + 1100) / 920) + "," + Math.floor((h.z + 1510) / 920);
      if (!neighbourhoods.has(key)) neighbourhoods.set(key, []);
      neighbourhoods.get(key)!.push(h);
    }
    const tiles = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    // Roofs are a small subset of the boxes, so one shared batch is enough.
    const roofs = new THREE.InstancedMesh(roof, tiles, this.houses.length);
    let n = 0;
    for (const group of neighbourhoods.values()) {
      // Consume each generated facade's seed before filtering the visible houses.
      const visible = group.map((h) => ({ h, seed: h.placed ? 0.4 : this.random() })).filter(({ h }) => !h.hidden);
      if (!visible.length) continue;
      const walls = box.clone();
      const look = new Float32Array(visible.length * 3);
      visible.forEach(({ h, seed }, i) => look.set([h.style, seed, h.style === STYLE.curtain ? 0 : 1], i * 3));
      walls.setAttribute("aFacade", new THREE.InstancedBufferAttribute(look, 3));
      const bodies = new THREE.InstancedMesh(walls, facade, visible.length);
      const matrix = new THREE.Matrix4();
      const turn = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const color = new THREE.Color();
      visible.forEach(({ h }, i) => {
        turn.setFromAxisAngle(up, h.yaw);
        bodies.setMatrixAt(i, matrix.compose(new THREE.Vector3(h.x, h.y, h.z), turn, new THREE.Vector3(h.w, h.h, h.d)));
        bodies.setColorAt(i, color.setHex(h.color));
        if (h.style !== STYLE.punched) return;
        const rise = clamp(h.d * 0.3, 2.2, 4);
        roofs.setMatrixAt(n, matrix.compose(new THREE.Vector3(h.x, h.y + h.h, h.z), turn, new THREE.Vector3(h.w + 0.9, rise, h.d + 0.9)));
        roofs.setColorAt(n++, color.setHex(h.roof));
      });
      scene.add(bodies);
      yield;
    }
    roofs.count = n;
    if (n) scene.add(roofs);
  }
}

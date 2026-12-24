import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { CITY_HALF, RIVER, clamp, makeRandom } from "./layout";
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
/** Roads are drawn in squares this big, so the ones out of view are skipped. */
const TILE = 480;

const WALLS = [0xe0b27a, 0xe8d3a6, 0xd9e0dc, 0x9fb4bd, 0xe3c3b0, 0xc9b79c, 0xb9c4a3, 0xefe9dc, 0xc98f6b];
const ROOFS = [0xc96a4c, 0xbd5c42, 0x94786a, 0x6f7a80, 0x8a5a48];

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

export class Country {
  readonly casters: ShadowCaster[] = [];
  readonly trees: CountryTree[] = [];
  readonly propSpawns: PropSpawn[] = [];
  /** Outlines of the houses, for the map. */
  readonly outlines: (readonly [number, number])[][] = [];
  private readonly houses: House[] = [];
  private readonly random = makeRandom(9127);
  private readonly surface = new Map<string, Batch>();
  private readonly paint = new Map<string, Batch>();
  private readonly solid = new Batch();

  constructor(
    private readonly rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
    private readonly land: Land,
  ) {
    for (const road of ROADS) this.pave(road);
    for (const road of ROADS) this.mark(road);
    this.paveCorners();
    this.pavePlots();
    this.buildBridge();
    this.buildWalls();
    this.placeHouses();
    this.plantTrees();
    this.placeLamps();
    this.buildLighthouse();
    this.furnishBeaches();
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
    if (road.bridge && middle > road.bridge[0] - 12 && middle < road.bridge[1] + 12) {
      const [a, b, c, d] = corners.map((p) => [p.x, p.y + lift, p.z]);
      tile(tiles, a[0], a[2]).quad(a, b, c, d, [0, 1, 0], color);
    } else this.lay(tiles, corners.map((p) => [p.x, p.z] as const), color, lift);
  }

  /** Where the drawn road starts and stops: outside the ring road it leaves from. */
  private span(road: Road): [number, number] {
    const ends: [number, number] = [0, road.length];
    roadAt(road, 0, spot);
    if (outsideCity(spot.x, spot.z) === 0) ends[0] = 12;
    roadAt(road, road.length, spot);
    if (outsideCity(spot.x, spot.z) === 0) ends[1] -= 12;
    return ends;
  }

  private pave(road: Road): void {
    const [from, to] = this.span(road);
    const color = road.kind === "dirt" ? DIRT : ASPHALT;
    const n = Math.ceil((to - from) / 5);
    for (let i = 0; i < n; i++) {
      const s0 = from + ((to - from) * i) / n;
      const s1 = from + ((to - from) * (i + 1)) / n;
      this.strip(this.surface, road, s0, s1, -road.half, road.half, color, LIFT);
    }
  }

  private mark(road: Road): void {
    if (road.kind === "dirt") return;
    const [from, to] = this.span(road);
    const gaps: number[] = [];
    for (const { x, z, city } of JUNCTIONS) {
      if (city) continue;
      let near = 30;
      let at = -1;
      for (let i = 0; i < road.count; i++) {
        const d = Math.hypot(road.x[i] - x, road.z[i] - z);
        if (d < near) [near, at] = [d, i * road.step];
      }
      if (near < 6) gaps.push(at);
    }
    const open = (s: number) => gaps.every((g) => Math.abs(s - g) > 17);
    const lift = LIFT + 0.012;
    const wide = road.kind === "highway";
    const gap = 9;
    for (let s = from + 1; s < to - gap; s += gap) {
      if (!open(s) || !open(s + gap)) continue;
      // One dash to every gap's length; unbroken lines take it in two halves, to follow the curve.
      for (const c of wide ? [-6.08, 5.92] : [-0.08]) this.strip(this.paint, road, s, s + 3, c, c + 0.16, PAINT, lift);
      if (!wide) continue;
      for (const half of [s, s + gap / 2]) {
        for (const c of [-0.35, 0.17]) this.strip(this.paint, road, half, half + gap / 2, c, c + 0.18, PAINT_YELLOW, lift);
        for (const c of [-road.half + 0.5, road.half - 0.65]) this.strip(this.paint, road, half, half + gap / 2, c, c + 0.15, PAINT, lift);
      }
    }
  }

  /** Rounds off the corners where roads meet at an angle. */
  private paveCorners(): void {
    for (const j of JUNCTIONS) {
      if (j.city) continue;
      const wide = ROADS.some((r) => r.kind === "highway" && this.touches(r, j.x, j.z));
      this.disc(j.x, j.z, wide ? 15 : 12.5);
    }
  }

  private touches(road: Road, x: number, z: number): boolean {
    for (let i = 0; i < road.count; i++) if (Math.hypot(road.x[i] - x, road.z[i] - z) < 5) return true;
    return false;
  }

  private disc(x: number, z: number, radius: number): void {
    const rim = Array.from({ length: 20 }, (_, i): [number, number] => {
      const a = (i / 20) * Math.PI * 2;
      return [x + Math.cos(a) * radius, z + Math.sin(a) * radius];
    });
    this.lay(this.surface, rim, ASPHALT, LIFT);
  }

  private pavePlots(): void {
    for (const { x, z, hw, hd } of PLOTS) {
      this.lay(this.surface, [[x - hw, z - hd], [x + hw, z - hd], [x + hw, z + hd], [x - hw, z + hd]], 0x6b6d70, LIFT);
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

  // --- Edges ----------------------------------------------------------------

  private slab(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    this.world.createCollider(
      this.rapier.ColliderDesc.cuboid((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2).setTranslation(
        (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2,
      ),
    );
  }

  /** Low walls to look at, tall ones to run into, where the land goes on but you can't. */
  private buildWalls(): void {
    const piece = 9;
    for (let x = -CITY_HALF - 0.7; x > -786; x -= piece) {
      const y = Math.min(this.land.heightAt(x, LAND_NORTH), this.land.heightAt(x - piece, LAND_NORTH));
      this.solid.box(x - piece, y - 2, LAND_NORTH - 0.7, x, y + 1.6, LAND_NORTH, 0xb9b5ab);
    }
    this.slab(-800, -12, LAND_NORTH - 0.7, -CITY_HALF, 24, LAND_NORTH);
    for (let z = RIVER.z1 - 2; z < 905; z += piece) {
      const y = Math.min(this.land.heightAt(LAND_EAST, z), this.land.heightAt(LAND_EAST, z + piece));
      this.solid.box(LAND_EAST - 0.7, y - 2, z, LAND_EAST, y + 1.6, z + piece, 0xb9b5ab);
    }
    this.slab(LAND_EAST - 0.7, -12, RIVER.z0, LAND_EAST, 26, 1000);
    this.slab(CITY_HALF, -12, RIVER.z0 - 0.7, LAND_EAST, 24, RIVER.z0);
  }

  // --- Houses ---------------------------------------------------------------

  private placeHouses(): void {
    const r = this.random;
    for (const road of ROADS) {
      if (road.kind !== "street") continue;
      for (const side of [-1, 1]) {
        let s = 30 + r() * 8;
        while (s < road.length - 24) {
          const w = 9 + r() * 5;
          const d = 8 + r() * 3;
          const back = road.half + 6 + r() * 5 + d / 2;
          const p = beside(road, s, side * back);
          roadAt(road, s, spot);
          s += w + 7 + r() * 11;
          if (r() < 0.12) continue; // the odd empty garden
          if (outsideCity(p.x, p.z) < 9 || shoreDistance(p.x, p.z) < 48) continue;
          if (clearOfRoads(p.x, p.z) < d / 2 + 4) continue;
          if (PLOTS.some((q) => Math.abs(q.x - p.x) < q.hw + 12 && Math.abs(q.z - p.z) < q.hd + 12)) continue;
          if (this.houses.some((h) => Math.hypot(h.x - p.x, h.z - p.z) < (h.w + w) / 2 + 3)) continue;
          const yaw = Math.atan2(-spot.dz, spot.dx);
          this.addHouse(p.x, p.z, w, d, 3.6 + (r() < 0.45 ? 2.9 : 0) + r() * 0.6, yaw);
        }
      }
    }
    // A farm on its own in the meadows.
    this.addHouse(858, 206, 11, 9, 6.4, 0.3);
    this.addHouse(884, 232, 26, 13, 7.5, 0.3, 0x9a3a2c, 0x6b6257);
  }

  private addHouse(
    x: number, z: number, w: number, d: number, h: number, yaw: number,
    color = WALLS[Math.floor(this.random() * WALLS.length)],
    roof = ROOFS[Math.floor(this.random() * ROOFS.length)],
  ): void {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const corner = (u: number, v: number): [number, number] => [x + u * cos + v * sin, z - u * sin + v * cos];
    const corners = [corner(-w / 2, -d / 2), corner(w / 2, -d / 2), corner(w / 2, d / 2), corner(-w / 2, d / 2)];
    const heights = corners.map(([cx, cz]) => this.land.heightAt(cx, cz));
    const low = Math.min(...heights) - 0.3;
    const top = Math.max(...heights) + h;
    this.houses.push({ x, z, y: low, w, d, h: top - low, yaw, color, roof });
    this.outlines.push(corners);
    this.casters.push({ x0: 0, z0: 0, x1: 0, z1: 0, height: h + 2, corners });
    this.world.createCollider(
      this.rapier.ColliderDesc.cuboid(w / 2, (top - low) / 2, d / 2)
        .setTranslation(x, (top + low) / 2, z)
        .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })
        .setFriction(1),
    );
  }

  // --- Woods and furniture ----------------------------------------------------

  private free(x: number, z: number, room: number): boolean {
    return (
      clearOfRoads(x, z) > room &&
      !this.houses.some((h) => Math.hypot(h.x - x, h.z - z) < h.w / 2 + 3.5) &&
      !PLOTS.some((q) => Math.abs(q.x - x) < q.hw + 4 && Math.abs(q.z - z) < q.hd + 4)
    );
  }

  private plantTrees(): void {
    const r = this.random;
    for (let k = 0; k < 2600 && this.trees.length < 460; k++) {
      const x = -790 + r() * (LAND_EAST + 780);
      const z = LAND_NORTH + 6 + r() * 1500;
      if (outsideCity(x, z) < 5 || !this.land.contains(x, z)) continue;
      if (x > CITY_HALF && z < RIVER.z1 + 20) continue;
      // Groves with open ground between them, and none on the sand.
      if (rolls(x * 2.4 + 300, z * 2.4) < -0.02 + r() * 0.25) continue;
      if (shoreDistance(x, z) < 52 || !this.free(x, z, 4.5)) continue;
      this.trees.push({ x, z, scale: 1 + r() * 0.75 });
    }
  }

  private placeLamps(): void {
    for (const road of ROADS) {
      if (road.kind === "dirt") continue;
      const gap = road.kind === "highway" ? 58 : 44;
      let side = 1;
      for (let s = 42; s < road.length - 24; s += gap) {
        side = -side;
        if (road.bridge && s > road.bridge[0] - 14 && s < road.bridge[1] + 14) continue;
        const p = beside(road, s, side * (road.half + 1.7));
        if (outsideCity(p.x, p.z) < 2 || clearOfRoads(p.x, p.z) < 1.2) continue;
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

  finish(scene: THREE.Scene, shaded: (m: THREE.Material) => void, facade: THREE.Material, box: THREE.BufferGeometry, roof: THREE.BufferGeometry): void {
    const flat = (tiles: Map<string, Batch>, offset: number) => {
      const material = new THREE.MeshLambertMaterial({
        vertexColors: true, polygonOffset: true, polygonOffsetFactor: offset, polygonOffsetUnits: offset * 2,
      });
      shaded(material);
      for (const batch of tiles.values()) scene.add(new THREE.Mesh(batch.build(), material));
    };
    flat(this.surface, -2);
    flat(this.paint, -4);
    scene.add(new THREE.Mesh(this.solid.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));

    const walls = box.clone();
    const look = new Float32Array(this.houses.length * 3);
    this.houses.forEach((_, i) => look.set([STYLE.punched, this.random(), 1], i * 3));
    walls.setAttribute("aFacade", new THREE.InstancedBufferAttribute(look, 3));
    const bodies = new THREE.InstancedMesh(walls, facade, this.houses.length);
    // Two-sided, so there is something to see under the eaves.
    const tiles = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const roofs = new THREE.InstancedMesh(roof, tiles, this.houses.length);
    const matrix = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();
    this.houses.forEach((h, i) => {
      turn.setFromAxisAngle(up, h.yaw);
      bodies.setMatrixAt(i, matrix.compose(new THREE.Vector3(h.x, h.y, h.z), turn, new THREE.Vector3(h.w, h.h, h.d)));
      bodies.setColorAt(i, color.setHex(h.color));
      const rise = clamp(h.d * 0.3, 2.2, 4);
      roofs.setMatrixAt(i, matrix.compose(new THREE.Vector3(h.x, h.y + h.h, h.z), turn, new THREE.Vector3(h.w + 0.9, rise, h.d + 0.9)));
      roofs.setColorAt(i, color.setHex(h.roof));
    });
    for (const mesh of [bodies, roofs]) {
      mesh.computeBoundingSphere();
      scene.add(mesh);
    }
  }
}

export const LIGHTHOUSE = { x: 123, z: 942 };

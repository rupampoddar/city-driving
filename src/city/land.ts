import { TOWER_PLAZA } from "./plan";
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { CITY_HALF, KERB_HEIGHT, RIVER, clamp, type Rect } from "./layout";
import {
  LAND_EAST,
  LAND_NORTH,
  PLOTS,
  ROADS,
  bareHeight,
  outsideCity,
  roadAt,
  rolls,
  shoreDistance,
  smooth,
  type Road,
  type RoadSpot,
} from "./roads";
import { receiveBakedShadow } from "./geometry";

/**
 * The ground outside the old square: one grid of heights that is drawn, driven on
 * and looked up, so the three can never disagree.
 *
 * Near a road the grid takes the road's own height, flat from side to side, and
 * eases back to the lie of the land over the next few metres.
 */

/** The square is exactly this many cells across, so the grid lands on its edges. */
const CELLS_ACROSS = 160;
export const CELL = (CITY_HALF * 2) / CELLS_ACROSS;
/** Grid corner, in cells from the middle of the square's north-west corner. */
const I0 = -77;
const J0 = Math.round((LAND_NORTH + CITY_HALF) / CELL);
const COLS = Math.round((LAND_EAST + CITY_HALF) / CELL) - I0 + 1;
const ROWS = 268 - J0;
/** Cells along one side of a drawn piece; pieces out of view are skipped. */
const PIECE = 72;
/** How far past its edge a road presses the ground flat, and then lets go. */
const FLAT = CELL * 1.25;
const EASE = 17;

const GRASS = new THREE.Color(0x6f9a45);
const GRASS_DRY = new THREE.Color(0x98a857);
const SAND = new THREE.Color(0xdcc796);
const SAND_WET = new THREE.Color(0xa38f66);
const VERGE = new THREE.Color(0x9c9468);
const DIRT = new THREE.Color(0xb08a5a);
const FIELDS = [0xc9b25a, 0x7fa24a, 0x8d6f49, 0xa9b852, 0x5f8f45].map((c) => new THREE.Color(c));

const xAt = (c: number) => -CITY_HALF + (c + I0) * CELL;
const zAt = (r: number) => -CITY_HALF + (r + J0) * CELL;

const spot: RoadSpot = { x: 0, y: 0, z: 0, dx: 0, dz: 0 };

/** Keeps the part of a convex shape where `inside` is not negative. */
function clip(shape: number[][], inside: (p: number[]) => number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < shape.length; i++) {
    const a = shape[i];
    const b = shape[(i + 1) % shape.length];
    const [ia, ib] = [inside(a), inside(b)];
    if (ia >= 0) out.push(a);
    if (ia >= 0 !== ib >= 0) {
      const t = ia / (ia - ib);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

export interface GroundCut {
  x0: number;
  x1?: number;
  z0: number;
  z1: number;
  height(x: number, z: number, ground: number): number;
  clears(x: number, z: number, radius: number): boolean;
}

export class Land {
  private readonly heights = new Float32Array(COLS * ROWS);
  private readonly shore = new Float32Array(COLS * ROWS);
  /** Distance past the edge of the nearest road, and which kind it is. */
  private readonly past = new Float32Array(COLS * ROWS).fill(1e6);
  private readonly dirt = new Uint8Array(COLS * ROWS);

  *prepare(): Generator<void> {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i = r * COLS + c;
        const x = xAt(c);
        const z = zAt(r);
        if (this.insideSquare(c, r)) {
          this.heights[i] = 0;
          this.shore[i] = 1e3;
          continue;
        }
        this.shore[i] = shoreDistance(x, z);
        this.heights[i] = bareHeight(x, z, this.shore[i]);
      }
      yield;
    }
    for (const plot of [...PLOTS, TOWER_PLAZA]) {
      yield* this.level(plot);
      yield;
    }
    // Blend the two profiles at a junction. A branch must not flatten the full
    // width of the parent road as it climbs past the turning.
    const weights = new Float32Array(COLS * ROWS);
    const levels = new Float32Array(COLS * ROWS);
    for (const road of ROADS) {
      yield* this.press(road, weights, levels);
      yield;
    }
    for (let i = 0; i < weights.length; i++) {
      if (!weights[i]) continue;
      this.heights[i] += (levels[i] / weights[i] - this.heights[i]) * Math.min(1, weights[i]);
    }
  }

  private insideSquare(c: number, r: number): boolean {
    const i = c + I0;
    const j = r + J0;
    return i > 0 && i < CELLS_ACROSS && j > 0 && j < CELLS_ACROSS;
  }

  private *level(plot: (typeof PLOTS)[number]): Generator<void> {
    const reach = FLAT + EASE;
    const c0 = Math.max(0, Math.floor((plot.x - plot.hw - reach - xAt(0)) / CELL));
    const c1 = Math.min(COLS - 1, Math.ceil((plot.x + plot.hw + reach - xAt(0)) / CELL));
    const r0 = Math.max(0, Math.floor((plot.z - plot.hd - reach - zAt(0)) / CELL));
    const r1 = Math.min(ROWS - 1, Math.ceil((plot.z + plot.hd + reach - zAt(0)) / CELL));
    for (let r = r0; r <= r1; r++) {
      if (r % 32 === 0) yield;
      const dz = Math.max(0, Math.abs(zAt(r) - plot.z) - plot.hd);
      for (let c = c0; c <= c1; c++) {
        if (this.insideSquare(c, r)) continue;
        const d = Math.hypot(Math.max(0, Math.abs(xAt(c) - plot.x) - plot.hw), dz);
        if (d > FLAT + EASE) continue;
        const i = r * COLS + c;
        this.heights[i] += (plot.y - this.heights[i]) * (1 - smooth((d - FLAT) / EASE));
      }
    }
  }

  /** Fits the ground to a road. */
  private *press(road: Road, weights: Float32Array, levels: Float32Array): Generator<void> {
    if (road.inCity) return;
    const near = new Map<number, { d: number; y: number; w: number }>();
    const flat = road.kind === "highway" ? CELL * 1.65 : FLAT;
    const reach = road.half + flat + EASE;
    const span = Math.ceil(reach / CELL);
    for (let k = 0; k < road.count; k++) {
      if (k % 40 === 0) yield;
      const s = k * road.step;
      // Let go of the ground where a bridge takes over.
      let hold = 1;
      if (road.bridge) {
        const [b0, b1] = road.bridge;
        hold = 1 - smooth(Math.min(s - b0 + 8, b1 + 8 - s) / 8);
      }
      const c0 = Math.round((road.x[k] + CITY_HALF) / CELL) - I0;
      const r0 = Math.round((road.z[k] + CITY_HALF) / CELL) - J0;
      for (let r = Math.max(0, r0 - span); r <= Math.min(ROWS - 1, r0 + span); r++) {
        for (let c = Math.max(0, c0 - span); c <= Math.min(COLS - 1, c0 + span); c++) {
          if (this.insideSquare(c, r)) continue;
          const d = Math.hypot(xAt(c) - road.x[k], zAt(r) - road.z[k]);
          if (d > reach) continue;
          const i = r * COLS + c;
          const known = near.get(i);
          if (!known || d < known.d) near.set(i, { d, y: road.y[k], w: hold });
        }
      }
    }
    for (const [i, { d, y, w }] of near) {
      const weight = w * (1 - smooth((d - road.half - flat) / EASE));
      weights[i] += weight;
      levels[i] += y * weight;
      if (w > 0.5 && d - road.half < this.past[i]) {
        this.past[i] = d - road.half;
        this.dirt[i] = road.kind === "dirt" ? 1 : 0;
      }
    }
  }

  /** Whether this is land you can get to. */
  contains(x: number, z: number): boolean {
    return outsideCity(x, z) > 0 && x > xAt(0) && x < LAND_EAST && z > LAND_NORTH && z < zAt(ROWS - 1);
  }

  private surface?: Float32Array;
  private cuts: readonly GroundCut[] = [];
  private portalHoles: readonly Rect[] = [];

  setPortalHoles(holes: readonly Rect[]): void {
    this.portalHoles = holes;
  }

  *cutGround(cuts: readonly GroundCut[]): Generator<void> {
    this.cuts = cuts;
    const heights = this.surface = this.heights.slice();
    for (const cut of cuts) {
      const c0 = Math.max(0, Math.floor((cut.x0 - xAt(0)) / CELL));
      const c1 = cut.x1 === undefined ? COLS - 1 : Math.min(COLS - 1, Math.ceil((cut.x1 - xAt(0)) / CELL));
      const r0 = Math.max(0, Math.floor((cut.z0 - zAt(0)) / CELL));
      const r1 = Math.min(ROWS - 1, Math.ceil((cut.z1 - zAt(0)) / CELL));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * COLS + c;
          heights[i] = cut.height(xAt(c), zAt(r), heights[i]);
        }
        if (r % 8 === 0) yield;
      }
    }
  }

  groundShift(x: number, z: number): number {
    if (!this.cuts.length) return 0;
    const inside = this.cuts.some((cut) =>
      x >= cut.x0 - CELL && (cut.x1 === undefined || x <= cut.x1 + CELL) && z >= cut.z0 - CELL && z <= cut.z1 + CELL,
    );
    if (!inside) return 0;
    return this.heightAt(x, z, true) - this.heightAt(x, z);
  }

  clearsScenery(x: number, z: number, radius: number): boolean {
    return this.cuts.some((cut) => cut.clears(x, z, radius));
  }

  /** Interpolate the original ground or the exact triangles used for driving. */
  heightAt(x: number, z: number, drivenOn = false): number {
    const u = clamp((x + CITY_HALF) / CELL - I0, 0, COLS - 1.001);
    const v = clamp((z + CITY_HALF) / CELL - J0, 0, ROWS - 1.001);
    const c = Math.floor(u);
    const r = Math.floor(v);
    const fu = u - c;
    const fv = v - r;
    const i = r * COLS + c;
    const heights = (drivenOn && this.surface) || this.heights;
    const [a, b, d, e] = [heights[i], heights[i + 1], heights[i + COLS], heights[i + COLS + 1]];
    // Two triangles, split from the north-east corner to the south-west one.
    if (fu + fv < 1) return a + (b - a) * fu + (d - a) * fv;
    return e + (d - e) * (1 - fu) + (b - e) * (1 - fv);
  }

  /**
   * Cuts a flat shape along the ground's own triangles and hands back the pieces
   * lying on it, so what is laid on the ground never dips below it.
   */
  drape(shape: readonly (readonly [number, number])[], put: (piece: number[][]) => void, drivenOn = false): void {
    const us = shape.map(([x]) => (x + CITY_HALF) / CELL - I0);
    const vs = shape.map(([, z]) => (z + CITY_HALF) / CELL - J0);
    const flat = us.map((u, i) => [u, vs[i]]);
    const c0 = Math.max(0, Math.floor(Math.min(...us)));
    const c1 = Math.min(COLS - 1, Math.max(...us));
    const r0 = Math.max(0, Math.floor(Math.min(...vs)));
    const r1 = Math.min(ROWS - 1, Math.max(...vs));
    for (let r = r0; r < r1; r++) {
      for (let c = c0; c < c1; c++) {
        for (const upper of [true, false]) {
          let piece = flat;
          if (upper) {
            piece = clip(piece, ([u]) => u - c);
            piece = clip(piece, ([, v]) => v - r);
            piece = clip(piece, ([u, v]) => c + r + 1 - u - v);
          } else {
            piece = clip(piece, ([u]) => c + 1 - u);
            piece = clip(piece, ([, v]) => r + 1 - v);
            piece = clip(piece, ([u, v]) => u + v - c - r - 1);
          }
          if (piece.length < 3) continue;
          put(piece.map(([u, v]) => {
            const x = xAt(u);
            const z = zAt(v);
            return [x, this.heightAt(x, z, drivenOn), z];
          }));
        }
      }
    }
  }

  private tint(i: number, x: number, z: number, y: number, out: THREE.Color): void {
    const patch = 0.5 + 0.5 * Math.sin(x * 0.083) * Math.sin(z * 0.071 + 2);
    out.copy(GRASS).lerp(GRASS_DRY, clamp(0.15 + patch * 0.5 + rolls(x, z) * 0.25, 0, 1));
    const shore = this.shore[i];
    if (x > CITY_HALF + 60 && z > 80 && shore > 70) {
      // Farmland, in strips that lean with the lie of the land.
      const u = Math.floor((x + z * 0.18) / 88);
      const v = Math.floor((z - x * 0.12) / 63);
      const pick = Math.abs((u * 73 + v * 151) % 7);
      if (pick < FIELDS.length) out.lerp(FIELDS[pick], 0.72);
    }
    const past = this.past[i];
    if (this.dirt[i]) out.lerp(DIRT, 1 - smooth((past + 2.5) / 5));
    else out.lerp(VERGE, 0.75 * (1 - smooth((past - 3) / 9)));
    out.lerp(SAND, 1 - smooth((shore - 24 - patch * 12) / 14));
    if (y < RIVER.waterY + 1) out.lerp(SAND_WET, smooth((RIVER.waterY + 1 - y) / 0.9));
  }

  /** Draws the ground, and lays the same triangles down for the physics. */
  *build(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World, shade: THREE.Texture, shadeHalf: number): Generator<void> {
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    receiveBakedShadow(material, shade, shadeHalf);
    const color = new THREE.Color();
    const heights = this.surface ?? this.heights;
    for (let r0 = 0; r0 < ROWS - 1; r0 += PIECE) {
      for (let c0 = 0; c0 < COLS - 1; c0 += PIECE) {
        const r1 = Math.min(ROWS - 1, r0 + PIECE);
        const c1 = Math.min(COLS - 1, c0 + PIECE);
        const indices: number[] = [];
        const used = new Map<number, number>();
        const positions: number[] = [];
        const normals: number[] = [];
        const colors: number[] = [];
        const vertex = (c: number, r: number): number => {
          const i = r * COLS + c;
          let n = used.get(i);
          if (n !== undefined) return n;
          used.set(i, (n = used.size));
          const x = xAt(c);
          const z = zAt(r);
          const y = heights[i];
          positions.push(x, y, z);
          const h = (cc: number, rr: number) => {
            const [k, m] = [clamp(cc, 0, COLS - 1), clamp(rr, 0, ROWS - 1)];
            return this.insideSquare(k, m) ? KERB_HEIGHT : heights[m * COLS + k];
          };
          const nx = (h(c - 1, r) - h(c + 1, r)) / (2 * CELL);
          const nz = (h(c, r - 1) - h(c, r + 1)) / (2 * CELL);
          const l = Math.hypot(nx, 1, nz);
          normals.push(nx / l, 1 / l, nz / l);
          this.tint(i, x, z, y, color);
          colors.push(color.r, color.g, color.b);
          return n;
        };
        for (let r = r0; r < r1; r++) {
          for (let c = c0; c < c1; c++) {
            if (!this.hasCell(c, r)) continue;
            const [a, b, d, e] = [vertex(c, r), vertex(c + 1, r), vertex(c, r + 1), vertex(c + 1, r + 1)];
            indices.push(a, d, b, b, d, e);
          }
          if (r % 8 === 0) yield;
        }
        if (indices.length === 0) continue;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
        geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
        geometry.setIndex(indices);
        // Collapse interior vertices for distant tiles. Keep the entire boundary
        // and any shoreline holes stitched to neighbours at either resolution.
        const coarse: number[] = [];
        for (const [i, n] of used) {
          const c = i % COLS;
          const r = Math.floor(i / COLS);
          const dc = ((c - c0 - 1) % 4) - 1;
          const dr = ((r - r0 - 1) % 4) - 1;
          coarse[n] = c >= c1 - 1 || c === c0 || r >= r1 - 1 || r === r0 ? n : used.get(i - dc - dr * COLS) ?? n;
        }
        const distant = [];
        for (let i = 0; i < indices.length; i += 3) {
          const a = coarse[indices[i]], b = coarse[indices[i + 1]], c = coarse[indices[i + 2]];
          if (a !== b && b !== c && c !== a) distant.push(a, b, c);
        }
        const low = new THREE.BufferGeometry();
        low.attributes = geometry.attributes;
        low.setIndex(distant);
        const tile = new THREE.LOD();
        const center = new THREE.Vector3((xAt(c0) + xAt(c1)) / 2, 0, (zAt(r0) + zAt(r1)) / 2);
        tile.position.copy(center);
        for (const [g, distance] of [[geometry, 0], [low, 565]] as const) {
          const mesh = new THREE.Mesh(g, material);
          mesh.position.copy(center).negate();
          tile.addLevel(mesh, distance);
        }
        scene.add(tile);
        world.createCollider(
          rapier.ColliderDesc.trimesh(
            new Float32Array(positions),
            new Uint32Array(indices),
            rapier.TriMeshFlags.FIX_INTERNAL_EDGES,
          ).setFriction(1),
        );
        yield;
      }
    }
  }

  /** Cells under the square, inside a tunnel portal opening, or deep under water don't exist. */
  private hasCell(c: number, r: number): boolean {
    const i = c + I0;
    const j = r + J0;
    if (i >= 0 && i < CELLS_ACROSS && j >= 0 && j < CELLS_ACROSS) return false;
    if (this.portalHoles.length) {
      const cx = xAt(c + 0.5);
      const cz = zAt(r + 0.5);
      if (this.portalHoles.some((h) => cx > h.x0 && cx < h.x1 && cz > h.z0 && cz < h.z1)) return false;
    }
    const at = r * COLS + c;
    return Math.max(this.shore[at], this.shore[at + 1], this.shore[at + COLS], this.shore[at + COLS + 1]) > -46;
  }
}

/** Land you can see but never reach: hills behind the walls, in big coarse pieces. */
export function* buildFarLand(scene: THREE.Scene, cuts: readonly GroundCut[] = []): Generator<void> {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const cell = 65;
  const color = new THREE.Color();
  const wood = new THREE.Color(0x4f7a42);
  const rock = new THREE.Color(0x7c838a);
  const snow = new THREE.Color(0xe6edf2);
  for (const [x0, z0, x1, z1] of [[-1180, -3520, 2300, LAND_NORTH], [LAND_EAST, LAND_NORTH, 2300, 1550]]) {
    const colCount = Math.ceil((x1 - x0) / cell) + 1;
    const rowCount = Math.ceil((z1 - z0) / cell) + 1;
    const xs = Array.from({ length: colCount }, (_, c) => x0 + ((x1 - x0) * c) / (colCount - 1));
    const zs = Array.from({ length: rowCount }, (_, r) => z0 + ((z1 - z0) * r) / (rowCount - 1));
    // Subdivide along any cutting that crosses this far-land sheet.
    for (const cut of cuts) {
      if (x0 === LAND_EAST && (cut.x1 === undefined || cut.x1 >= LAND_EAST)) {
        for (let z = Math.max(z0, cut.z0); z <= Math.min(z1, cut.z1); z += 5) {
          if (!zs.includes(z)) zs.push(z);
        }
      }
      if (z1 === LAND_NORTH && cut.z0 < LAND_NORTH) {
        const cx0 = Math.max(x0, cut.x0);
        const cx1 = Math.min(x1, cut.x1 ?? x1);
        for (let x = cx0; x <= cx1; x += 18) {
          if (!xs.includes(x)) xs.push(x);
        }
        for (let z = Math.max(z0, cut.z0); z <= Math.min(z1, cut.z1); z += 22) {
          if (!zs.includes(z)) zs.push(z);
        }
      }
    }
    xs.sort((a, b) => a - b);
    zs.sort((a, b) => a - b);
    const cols = xs.length;
    const rows = zs.length;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const wet: boolean[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = xs[c];
        const z = zs[r];
        const shore = shoreDistance(x, z);
        let y = bareHeight(x, z, shore);
        // Rise into alpine foothills north of the city boundary.
        if (z < LAND_NORTH) {
          const north = smooth((LAND_NORTH - z) / 1800);
          y += north * (110 + 48 * rolls(x * 0.45 + 120, z * 0.45) + 28 * Math.sin(x * 0.004 + 0.8) ** 2);
        }
        for (const cut of cuts) y = cut.height(x, z, y);
        // A touch lower, so it never shows through the ground it runs up to.
        positions.push(x, y - 0.25, z);
        wet.push(shore < -90);
        color.copy(GRASS).lerp(GRASS_DRY, 0.35 + 0.3 * rolls(x, z)).lerp(wood, smooth((y - 9 + 6 * rolls(z, x)) / 16) * 0.85);
        if (y > 145) color.lerp(rock, smooth((y - 145) / 55) * 0.82);
        if (y > 205) color.lerp(snow, smooth((y - 205) / 38) * 0.9);
        color.lerp(SAND, 1 - smooth((shore - 20) / 30));
        colors.push(color.r, color.g, color.b);
      }
      if (r % 6 === 0) yield;
    }
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = r * cols + c;
        if (wet[a] && wet[a + 1] && wet[a + cols] && wet[a + cols + 1]) continue;
        indices.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    scene.add(new THREE.Mesh(geometry, material));
  }
}

/** A point beside the road: `across` metres to its right, `s` metres along. */
export function beside(road: Road, s: number, across: number): { x: number; z: number; y: number } {
  roadAt(road, s, spot);
  return { x: spot.x - spot.dz * across, z: spot.z + spot.dx * across, y: spot.y };
}

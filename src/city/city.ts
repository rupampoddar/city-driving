import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { ROAD_PAINT } from "./night-lights";
import {
  AVENUES,
  BLOCKS,
  BRIDGES,
  CITY_HALF,
  DRAWBRIDGE,
  EDGES,
  HARBOUR,
  KERB_HEIGHT,
  NODES,
  PARK,
  RIVER,
  RIVER_JUMP,
  SIDEWALK,
  makeRandom,
  type Block,
  type District,
  type Rect,
} from "./layout";
import {
  Batch,
  HAZE_FAR,
  HAZE_NEAR,
  NIGHT_UNIFORM,
  SKY_GLOW_AMT_UNIFORM,
  SKY_GLOW_UNIFORM,
  SKY_HORIZON_UNIFORM,
  STYLE,
  SUN_DIRECTION,
  bakeShadows,
  buildSky,
  makeFacadeMaterial,
  receiveBakedShadow,
  type ShadowCaster,
} from "./geometry";
import { BUILDINGS, CLEARINGS, TREES } from "./plan";
import { cleared } from "./edits";
import { Hill, distanceToClimb } from "./hill";
import { Drawbridge } from "./drawbridge";
import { buildLoop } from "./loop";
import { Land, buildFarLand, type GroundCut } from "./land";
import { Country, type BoundaryGates, type RoadTurnoff } from "./country";
import { ROADS, clearOfRoads, deckAt, outsideCity } from "./roads";
import { buildWear, showWearNear } from "./wear";
import { buildTowers, towerAt, towerHeight, towerShadows } from "./towers";
import {
  clearOfHiddenTunnels,
  hiddenTunnelCityHoles,
  hiddenTunnelHillHoles,
  hiddenTunnelLandHoles,
  HiddenTunnels,
} from "./hidden-tunnels";
import type { PropKind, PropSpawn } from "./props";

/**
 * Collision group for paving. Wheels feel kerbs through their raycasts, but the
 * chassis ignores them — otherwise clipping a 12 cm kerb stops the car dead.
 */
export const KERB_GROUP = 0x0002;
const KERB_COLLISION = (KERB_GROUP << 16) | 0xffff;

const ASPHALT = 0x595c62;
const YARD = 0x5b5b5a;
const LAWN = 0x779c4c;
/** How far the sea goes on, to where the haze has long hidden it. */
const SEA_HALF = 3300;
/** Half the width of the land's own shadow picture. */
const SHADE_HALF = 1580;
/** Tree clumps farther off than this aren't drawn. */
const TREE_RANGE = 245;
const PAINT = 0xe4e2da;
const PAINT_YELLOW = 0xe0ac3a;

const PAVING: Record<District, number> = {
  Downtown: 0xa9a8a6,
  "Old Town": 0xb7a793,
  Eastside: 0xaaa79f,
  Riverside: 0xb0a89c,
  Harbour: 0x969592,
  "Hill Park": 0xaaa79f,
};

const WALLS: Record<District, number[]> = {
  Downtown: [0x8d99a6, 0xb9b4a8, 0x71808f, 0xa38f7d, 0xc7c5bf, 0x5f6b78, 0x9d6f5a],
  "Old Town": [0xe0b27a, 0xd98f6c, 0xe8d3a6, 0xc77458, 0xb9c4a3, 0xe3c3b0, 0x9fb4bd],
  Eastside: [0xa65b45, 0xb87558, 0xcdbfa8, 0x8e4f41, 0xd6cbb6, 0x9b8672],
  Riverside: [0xc9b79c, 0x9c6550, 0xd8d0c0, 0x7f98a3, 0xb58d5e, 0xe2dccf],
  Harbour: [0x7d8f99, 0x9a5a48, 0xa7a59d, 0x5f7a80, 0xb09a72],
  "Hill Park": [0xcdbfa8],
};

interface Building {
  x: number;
  z: number;
  y: number;
  w: number;
  d: number;
  h: number;
  color: number;
  style: number;
  /** This part is still generated to preserve the surrounding buildings. */
  replaced?: boolean;
}

const FACADE_GEOMETRY = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

export class City {
  hill!: Hill;
  drawbridge!: Drawbridge;
  land!: Land;
  country!: Country;
  hiddenTunnels!: HiddenTunnels;
  readonly propSpawns: PropSpawn[] = [];
  /** Ground-floor footprints, for the map. */
  readonly footprints: Rect[] = [];
  readonly lawns: Rect[] = [];
  sky!: THREE.Mesh;

  private readonly random = makeRandom(7341);
  private readonly buildings: Building[] = [];
  private readonly gables: Building[] = [];
  private readonly casters: ShadowCaster[] = [];
  private readonly groves: THREE.InstancedMesh[] = [];
  private wear!: THREE.Mesh[];
  readonly trees: { x: number; z: number; scale: number; inPark: boolean; planted?: boolean }[] = [];
  private readonly paving = new Batch();
  private readonly solid = new Batch();
  private readonly paint = new Batch();
  private readonly ramps = new Batch();
  private water!: THREE.Mesh;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
    deferred = false,
  ) {
    if (!deferred) for (const _ of this.build()) { /* normal boot */ }
  }

  *build(gates?: BoundaryGates, cuts: readonly GroundCut[] = [], turnoffs: readonly RoadTurnoff[] = []): Generator<void> {
    const { scene, rapier, world } = this;
    const horizon = new THREE.Color(0xdfe6e4);
    scene.background = horizon;
    scene.fog = new THREE.Fog(horizon, HAZE_NEAR, HAZE_FAR);
    this.sky = buildSky(scene, horizon, new THREE.Color(0x4f93cf));
    const sun = new THREE.DirectionalLight(0xffe9c8, 2.5);
    sun.position.copy(SUN_DIRECTION).multiplyScalar(200);
    scene.add(sun, new THREE.HemisphereLight(0xcfe2f5, 0x9a917f, 2.1));

    this.land = new Land();
    yield* this.land.prepare();
    this.land.setPortalHoles(hiddenTunnelLandHoles());
    if (cuts.length) yield* this.land.cutGround(cuts);
    this.buildGround();
    yield;
    yield* buildFarLand(scene, cuts);
    this.buildQuays();
    yield;
    this.buildBridges();
    yield;
    for (const block of BLOCKS) {
      this.buildBlock(block);
      yield;
    }
    this.buildHarbour();
    yield;
    this.buildEdge();
    this.paintStreets();
    yield;
    this.buildSignCables();
    this.scatterParkTrees();
    this.placeStreetFurniture();
    yield;
    this.buildRamps();
    // Furniture is generated before the roads are cleared to keep its random stream stable.
    for (let i = this.propSpawns.length - 1; i >= 0; i--) {
      const p = this.propSpawns[i];
      if (clearOfRoads(p.x, p.z, 3) < 2) this.propSpawns.splice(i, 1);
    }

    for (const b of this.buildings) {
      if (b.replaced) continue;
      this.casters.push({
        x0: b.x - b.w / 2,
        x1: b.x + b.w / 2,
        z0: b.z - b.d / 2,
        z1: b.z + b.d / 2,
        y0: b.y,
        height: b.h,
      });
    }
    for (const t of this.trees)
      if (!t.inPark && !cleared(CLEARINGS, t.x, t.z)) this.addTreeShadow(t);
    this.casters.push(...towerShadows());

    this.country = new Country(rapier, world, this.land);
    yield* this.country.build(gates, turnoffs);
    this.hill = new Hill();
    yield* this.hill.build(scene, rapier, world, hiddenTunnelHillHoles());
    this.hiddenTunnels = new HiddenTunnels(scene, rapier, world);
    this.buildOuterRamps();
    this.propSpawns.push(...this.country.propSpawns);
    for (const b of BUILDINGS) {
      const caster = this.country.addPlacedBuilding(b, (x, z) => this.heightAt(x, z));
      if (caster) this.casters.push(caster);
    }
    const planted: typeof this.trees = [];
    for (const t of TREES) {
      if (clearOfRoads(t.x, t.z, 3) < 2 || distanceToClimb(t.x, t.z) < 7 ||
          EDGES.some(({ a, b, axis, width }) => {
            const across = axis === "x" ? Math.abs(t.z - a.z) : Math.abs(t.x - a.x);
            const along = axis === "x" ? t.x : t.z;
            return across < width / 2 + 2 && along >= (axis === "x" ? a.x : a.z) && along <= (axis === "x" ? b.x : b.z);
          }) || this.isWater(t.x, this.heightAt(t.x, t.z), t.z)) continue;
      planted.push({ ...t, inPark: false, planted: true });
      this.addTreeShadow(t);
    }
    const shade = yield* bakeShadows(this.casters, 2048);
    this.hill.shade(shade);
    for (const t of this.country.trees) {
      this.addTree(t.x, t.z, t.scale);
      if (!cleared(CLEARINGS, t.x, t.z)) this.addTreeShadow(t);
    }
    this.trees.push(...planted);
    const landShade = yield* bakeShadows([...this.casters, ...this.country.casters], 2048, SHADE_HALF);
    yield* this.land.build(scene, rapier, world, landShade, SHADE_HALF);

    this.wear = yield* buildWear(scene, this.land, (material) => receiveBakedShadow(material, landShade, SHADE_HALF));

    yield* this.finishBatches(shade);
    yield;
    yield* this.finishBuildings((material) => receiveBakedShadow(material, landShade, SHADE_HALF));
    yield;
    yield* this.finishTrees();
    yield;
    this.drawbridge = new Drawbridge(scene, rapier, world, AVENUES[DRAWBRIDGE]);
    buildLoop(scene, rapier, world, HARBOUR.x0 + 26, HARBOUR.z1 - 34);

    this.water = new THREE.Mesh(
      new THREE.PlaneGeometry(SEA_HALF * 2, SEA_HALF * 2).rotateX(-Math.PI / 2),
      makeWaterMaterial(),
    );
    this.water.position.y = RIVER.waterY;
    scene.add(this.water);
  }

  /** Ground height for placing things; ramps and bridges are not included. */
  heightAt(x: number, z: number): number {
    if (this.hill.contains(x, z)) return this.hill.heightAt(x, z);
    if (!this.land.contains(x, z)) return 0;
    return deckAt(x, z) ?? this.land.heightAt(x, z);
  }

  /** One fixed step of moving scenery. */
  step(dt: number): void {
    this.drawbridge.step(dt);
  }

  /** Whether something this low at (x, z) is in the water rather than on a beach. */
  isWater(x: number, y: number, z: number): boolean {
    if (outsideCity(x, z) === 0) return y < RIVER.waterY + 1.2;
    if (y > RIVER.waterY + 0.7) return false;
    return !this.land.contains(x, z) || this.land.heightAt(x, z) < RIVER.waterY - 0.45;
  }

  render(cameraPosition: THREE.Vector3, seconds: number): void {
    this.sky.position.copy(cameraPosition);
    (this.water.material as THREE.ShaderMaterial).uniforms.time.value = seconds;
    this.drawbridge.render(seconds);
    this.country.render(cameraPosition);
    showWearNear(this.wear, cameraPosition);
    for (const grove of this.groves) {
      const { center, radius } = grove.boundingSphere!;
      grove.visible = Math.hypot(center.x - cameraPosition.x, center.z - cameraPosition.z) - radius < TREE_RANGE;
    }
  }

  // --- Ground ---------------------------------------------------------------

  private slab(rect: Rect, y0: number, y1: number, groups?: number): void {
    const desc = this.rapier.ColliderDesc.cuboid(
      (rect.x1 - rect.x0) / 2,
      (y1 - y0) / 2,
      (rect.z1 - rect.z0) / 2,
    )
      .setTranslation((rect.x0 + rect.x1) / 2, (y0 + y1) / 2, (rect.z0 + rect.z1) / 2)
      .setFriction(1);
    if (groups !== undefined) desc.setCollisionGroups(groups);
    this.world.createCollider(desc);
  }

  private wall(rect: Rect, y0: number, y1: number, color: number): void {
    this.solid.box(rect.x0, y0, rect.z0, rect.x1, y1, rect.z1, color);
    this.slab(rect, y0, y1);
  }

  private buildGround(): void {
    const c = CITY_HALF;
    const holes = hiddenTunnelCityHoles();
    const north: Rect = { x0: -c, x1: c, z0: -c, z1: RIVER.z0 };
    const south: Rect = { x0: -c, x1: c, z0: RIVER.z1, z1: c };
    for (const base of [north, south]) {
      for (const rect of subtractHoles(base, holes)) {
        this.slab(rect, -4, 0);
        this.paving.flat(rect.x0, rect.z0, rect.x1, rect.z1, 0, ASPHALT);
      }
    }
    // Quay ends, where the river runs out to sea in the west and on inland in the east.
    const stone = 0x9d968a;
    for (const [z0, z1] of [[RIVER.z0 - 60, RIVER.z0], [RIVER.z1, RIVER.z1 + 60]]) {
      this.solid.quad([-c, RIVER.waterY - 4, z0], [-c, RIVER.waterY - 4, z1], [-c, 0, z1], [-c, 0, z0], [-1, 0, 0], stone);
    }
    this.solid.quad([c, -9, RIVER.z1 + 60], [c, -9, RIVER.z1], [c, 0, RIVER.z1], [c, 0, RIVER.z1 + 60], [1, 0, 0], stone);
  }

  private raise(rect: Rect, color: number): void {
    const pieces = subtractHoles(rect, hiddenTunnelCityHoles());
    for (const piece of pieces) {
      this.paving.box(piece.x0, 0, piece.z0, piece.x1, KERB_HEIGHT, piece.z1, color, 0x8c8b88);
      this.slab(piece, -1, KERB_HEIGHT, KERB_COLLISION);
    }
  }

  private buildQuays(): void {
    const stone = 0x9d968a;
    // Retaining walls down to the water.
    const c = CITY_HALF;
    const depth = RIVER.waterY - 1;
    this.solid.quad([-c, depth, RIVER.z0], [c, depth, RIVER.z0], [c, 0, RIVER.z0], [-c, 0, RIVER.z0], [0, 0, 1], stone);
    this.solid.quad([c, depth, RIVER.z1], [-c, depth, RIVER.z1], [-c, 0, RIVER.z1], [c, 0, RIVER.z1], [0, 0, -1], stone);

    // Promenades and a parapet, open wherever a street reaches the river to cross it.
    for (let i = 0; i < AVENUES.length - 1; i++) {
      const x0 = AVENUES[i].at + AVENUES[i].width / 2;
      const x1 = AVENUES[i + 1].at - AVENUES[i + 1].width / 2;
      this.raise({ x0, x1, z0: -41, z1: RIVER.z0 }, 0xb3ab9d);
      this.raise({ x0, x1, z0: RIVER.z1, z1: 61 }, 0xb3ab9d);
      this.wall({ x0, x1, z0: RIVER.z0 - 0.6, z1: RIVER.z0 }, 0, 1, stone);
      this.wall({ x0, x1, z0: RIVER.z1, z1: RIVER.z1 + 0.6 }, 0, 1, stone);
      for (let x = x0 + 9; x < x1 - 6; x += 19) {
        this.addTree(x, -36, 0.9 + this.random() * 0.25);
        this.addTree(x + 8, 56, 0.9 + this.random() * 0.25);
      }
    }
    AVENUES.forEach((avenue, i) => {
      if (BRIDGES.includes(i) || i === RIVER_JUMP) return;
      const x0 = avenue.at - avenue.width / 2;
      const x1 = avenue.at + avenue.width / 2;
      this.wall({ x0, x1, z0: RIVER.z0 - 0.6, z1: RIVER.z0 }, 0, 1, stone);
      this.wall({ x0, x1, z0: RIVER.z1, z1: RIVER.z1 + 0.6 }, 0, 1, stone);
    });
  }

  private buildBridges(): void {
    for (const i of BRIDGES) {
      if (i === DRAWBRIDGE) continue;
      const { at, width } = AVENUES[i];
      const deck: Rect = { x0: at - width / 2, x1: at + width / 2, z0: RIVER.z0, z1: RIVER.z1 };
      this.slab(deck, -1.2, 0);
      this.paving.flat(deck.x0, deck.z0, deck.x1, deck.z1, 0, 0x53565c);
      this.solid.box(deck.x0 - 0.8, -1.3, deck.z0, deck.x1 + 0.8, -0.02, deck.z1, 0x77736b);
      for (const x of [deck.x0 - 0.8, deck.x1]) {
        this.wall({ x0: x, x1: x + 0.8, z0: deck.z0 - 0.6, z1: deck.z1 + 0.6 }, 0, 1.1, 0xa79f91);
      }
      for (const z of [0, 20]) {
        this.solid.box(deck.x0 + 1, RIVER.waterY - 1, z - 1.4, deck.x1 - 1, -1.2, z + 1.4, 0x8d877c);
      }
      // Smooth curved twin steel arch ribs + slender vertical hangers framing every fixed river crossing.
      const isRing = i === 0 || i === AVENUES.length - 1;
      const archColor = isRing ? 0xb84635 : 0x45637d;
      const archSide = isRing ? 0x99382a : 0x365066;
      const span = RIVER.z1 - RIVER.z0;
      const midZ = (RIVER.z0 + RIVER.z1) * 0.5;
      const peakH = isRing ? 12.0 : 8.2;
      const segs = 12;
      const halfT = 0.26;
      const depthH = 0.65;
      for (const ax of [deck.x0 - 0.55, deck.x1 + 0.55]) {
        for (let s = 0; s < segs; s++) {
          const t0 = s / segs;
          const t1 = (s + 1) / segs;
          const z0 = RIVER.z0 + span * t0;
          const z1 = RIVER.z0 + span * t1;
          const y0 = 1.0 + Math.sin(t0 * Math.PI) * peakH;
          const y1 = 1.0 + Math.sin(t1 * Math.PI) * peakH;
          // Smooth sloped steel rib (top, bottom, left, right faces)
          this.solid.quad([ax - halfT, y0 + depthH, z0], [ax + halfT, y0 + depthH, z0], [ax + halfT, y1 + depthH, z1], [ax - halfT, y1 + depthH, z1], [0, 1, 0], archColor);
          this.solid.quad([ax - halfT, y1, z1], [ax + halfT, y1, z1], [ax + halfT, y0, z0], [ax - halfT, y0, z0], [0, -1, 0], archSide);
          this.solid.quad([ax + halfT, y0, z0], [ax + halfT, y1, z1], [ax + halfT, y1 + depthH, z1], [ax + halfT, y0 + depthH, z0], [1, 0, 0], archSide);
          this.solid.quad([ax - halfT, y1, z1], [ax - halfT, y0, z0], [ax - halfT, y0 + depthH, z0], [ax - halfT, y1 + depthH, z1], [-1, 0, 0], archSide);
          if (s > 0 && s < segs) {
            this.solid.box(ax - 0.1, 1.0, z0 - 0.1, ax + 0.1, y0 + 0.1, z0 + 0.1, 0xc7cdd4);
          }
        }
      }
      // Overhead cross-bracing near the crown (well above Bus height ~3.8 m).
      for (const oz of [midZ - 9, midZ, midZ + 9]) {
        const t = (oz - RIVER.z0) / span;
        const y = 1.0 + Math.sin(t * Math.PI) * peakH;
        this.solid.box(deck.x0 - 0.5, y + 0.1, oz - 0.22, deck.x1 + 0.5, y + 0.55, oz + 0.22, archColor);
      }
    }
  }

  private buildEdge(): void {
    const c = CITY_HALF;
    const inner = 532;
    // Verge outside the ring road, broken by the river and by every road that leaves.
    const verge = (rect: Rect) => {
      this.raise(rect, LAWN);
      this.lawns.push(rect);
    };
    const exits = (side: "x" | "z", at: number): [number, number][] =>
      ROADS.filter((road) => !road.inCity).flatMap((road) =>
        [0, road.count - 1]
          .filter((i) => Math.abs((side === "x" ? road.x[i] : road.z[i]) - at) < 1 && outsideCity(road.x[i], road.z[i]) === 0)
          .map((i): [number, number] => {
            // Measured where the road crosses the verge, not where it starts.
            const k = i === 0 ? 10 : road.count - 11;
            const middle = side === "x" ? road.z[k] : road.x[k];
            return [middle - road.half - 2.5, middle + road.half + 2.5];
          }),
      )
        .filter(([lo, hi], _, all) => all.length > 0 && hi > lo)
        .sort((a, b) => a[0] - b[0]);
    const broken = (lo: number, hi: number, gaps: [number, number][], put: (a: number, b: number) => void) => {
      let from = lo;
      for (const [a, b] of gaps) {
        if (b <= lo || a >= hi) continue;
        if (a > from) put(from, a);
        from = Math.max(from, b);
      }
      if (hi > from) put(from, hi);
    };
    // The corner road runs out through the west side, so the south side ignores it.
    const west = exits("x", -520).filter(([lo]) => lo < 540);
    const east = exits("x", 520);
    const south = exits("z", 520).filter(([lo, hi]) => lo > -510 && hi < 510);
    broken(-c, RIVER.z0, west, (z0, z1) => verge({ x0: -c, x1: -inner, z0, z1 }));
    broken(RIVER.z1, c, west, (z0, z1) => verge({ x0: -c, x1: -inner, z0, z1 }));
    broken(-c, RIVER.z0, east, (z0, z1) => verge({ x0: inner, x1: c, z0, z1 }));
    broken(RIVER.z1, c, east, (z0, z1) => verge({ x0: inner, x1: c, z0, z1 }));
    broken(-inner, inner, exits("z", -520), (x0, x1) => verge({ x0, x1, z0: -c, z1: -inner }));
    broken(-inner, inner, south, (x0, x1) => verge({ x0, x1, z0: inner, z1: c }));
  }

  // --- Blocks ---------------------------------------------------------------

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.random() * items.length)];
  }

  private buildBlock(block: Block): void {
    // The diagonal streets cross flush paving. Keep the old generator sequence
    // even for lots taken by the new roads, so other blocks retain their layout.
    const crossed = ROADS.some((road) => {
      if (!road.inCity) return false;
      const i = Math.floor(road.count / 2);
      return road.x[i] > block.x0 && road.x[i] < block.x1 && road.z[i] > block.z0 && road.z[i] < block.z1;
    });
    if (crossed) this.paving.flat(block.x0, block.z0, block.x1, block.z1, 0.008, PAVING[block.district]);
    else this.raise(block, PAVING[block.district]);
    const cx = (block.x0 + block.x1) / 2;
    const cz = (block.z0 + block.z1) / 2;
    const inner: Rect = {
      x0: block.x0 + SIDEWALK,
      x1: block.x1 - SIDEWALK,
      z0: block.z0 + SIDEWALK,
      z1: block.z1 - SIDEWALK,
    };

    const isCivicMonument = block.x0 > 0 && block.x1 < 112 && cz < -240 && cz > -330;
    const isOldTownSquare = block.district === "Old Town" && cx < -300 && cx > -400 && cz > -240 && cz < -150;
    const isEastsidePark = cx > 110 && cx < 220 && cz > -420 && cz < -330;
    const isWaterfrontPark = cx > -200 && cx < -100 && cz > 70 && cz < 190;
    const isSouthsidePark = cx > 0 && cx < 110 && cz > 310 && cz < 410;
    const isShowroomBlock = cx > 12 && cx < 102 && cz > -228 && cz < -158;
    const isGarageBlock = cx > -92 && cx < -12 && cz > -142 && cz < -59;
    if (isShowroomBlock || isGarageBlock) {
      // Dedicated forecourt lots for Apex Motors Showroom and the buyable Private Garage.
      this.paving.flat(inner.x0 - 2, inner.z0 - 2, inner.x1 + 2, inner.z1 + 2, KERB_HEIGHT + 0.01, isShowroomBlock ? 0x6b727c : 0x726f68);
      return;
    }
    if (isCivicMonument || isOldTownSquare) {
      this.buildPlaza(block, inner, isCivicMonument ? "monument" : "market");
      return;
    }
    if (isEastsidePark || isWaterfrontPark || isSouthsidePark) {
      this.buildUrbanPark(block, inner, isWaterfrontPark ? "waterfront" : isEastsidePark ? "botanical" : "meadow");
      return;
    }

    // Every block has a cut-through down its middle, and often one across it.
    const alley = 8;
    const alongX = inner.x1 - inner.x0 >= inner.z1 - inner.z0;
    const lo = alongX ? inner.x0 : inner.z0;
    const hi = alongX ? inner.x1 : inner.z1;
    const crossLo = alongX ? inner.z0 : inner.x0;
    const crossHi = alongX ? inner.z1 : inner.x1;
    const mid = (crossLo + crossHi) / 2;
    const crossCut = this.random() < 0.55 ? lo + (hi - lo) * (0.35 + this.random() * 0.3) : null;

    for (const [c0, c1] of [[crossLo, mid - alley / 2], [mid + alley / 2, crossHi]]) {
      const runs = crossCut === null ? [[lo, hi]] : [[lo, crossCut - alley / 2], [crossCut + alley / 2, hi]];
      for (const [r0, r1] of runs) {
        const target = block.district === "Downtown" ? 32 : block.district === "Harbour" ? 48 : 19;
        const count = Math.max(1, Math.round((r1 - r0) / (target * (0.85 + this.random() * 0.3))));
        const size = (r1 - r0) / count;
        for (let k = 0; k < count; k++) {
          const a = r0 + k * size;
          const rect: Rect = alongX
            ? { x0: a, x1: a + size, z0: c0, z1: c1 }
            : { x0: c0, x1: c1, z0: a, z1: a + size };
          this.addBuilding(rect, block.district, crossed);
        }
      }
    }

    // Clutter in the alleys: exactly what you want to drive through.
    const paveY = KERB_HEIGHT;
    for (let a = lo + 6; a < hi - 6; a += 7 + this.random() * 9) {
      const offset = (this.random() < 0.5 ? -1 : 1) * (1.6 + this.random() * 1.4);
      const x = alongX ? a : mid + offset;
      const z = alongX ? mid + offset : a;
      const kind: PropKind = this.random() < 0.6 ? "crate" : "bin";
      this.propSpawns.push({ kind, x, y: paveY, z, yaw: this.random() * 3 });
      if (kind === "crate" && this.random() < 0.6) {
        this.propSpawns.push({ kind, x: x + 0.1, y: paveY + 0.8, z, yaw: this.random() * 3 });
      }
    }

    this.plantStreetTrees(block, alongX ? cz : cx, alongX);
  }

  private plantStreetTrees(block: Block, alleyAt: number, alleyAlongX: boolean): void {
    const chance = { Downtown: 0.35, "Old Town": 0.45, Eastside: 0.85, Riverside: 0.6, Harbour: 0.15, "Hill Park": 1 }[block.district];
    const inset = 3.6;
    for (let x = block.x0 + 12; x < block.x1 - 10; x += 15) {
      if (!alleyAlongX && Math.abs(x - alleyAt) < 7) continue;
      if (this.random() < chance) this.addTree(x, block.z0 + inset, 0.8 + this.random() * 0.3);
      if (this.random() < chance) this.addTree(x, block.z1 - inset, 0.8 + this.random() * 0.3);
    }
    for (let z = block.z0 + 12; z < block.z1 - 10; z += 15) {
      if (alleyAlongX && Math.abs(z - alleyAt) < 7) continue;
      if (this.random() < chance) this.addTree(block.x0 + inset, z, 0.8 + this.random() * 0.3);
      if (this.random() < chance) this.addTree(block.x1 - inset, z, 0.8 + this.random() * 0.3);
    }
  }

  private buildPlaza(block: Block, inner: Rect, style: "monument" | "market"): void {
    const cx = (block.x0 + block.x1) / 2;
    const cz = (block.z0 + block.z1) / 2;
    const y = KERB_HEIGHT + 0.02;
    const path = 7.5;
    for (const [x0, x1] of [[inner.x0, cx - path], [cx + path, inner.x1]]) {
      for (const [z0, z1] of [[inner.z0, cz - path], [cz + path, inner.z1]]) {
        this.paving.flat(x0, z0, x1, z1, y, LAWN);
        this.lawns.push({ x0, x1, z0, z1 });
        for (let k = 0; k < 5; k++) {
          this.addTree(x0 + 4 + this.random() * (x1 - x0 - 8), z0 + 4 + this.random() * (z1 - z0 - 8), 1 + this.random() * 0.4);
        }
      }
    }
    if (style === "monument") {
      // Downtown Grand Monument Plaza: reflecting basin + stepped Art-Deco obelisk tower.
      this.wall({ x0: cx - 6.5, x1: cx + 6.5, z0: cz - 6.5, z1: cz + 6.5 }, 0, 0.72, 0xd4cec2);
      this.solid.flat(cx - 5.9, cz - 5.9, cx + 5.9, cz + 5.9, 0.74, 0x4589a3);
      this.wall({ x0: cx - 2.6, x1: cx + 2.6, z0: cz - 2.6, z1: cz + 2.6 }, 0.7, 3.2, 0xc9c2b4);
      this.wall({ x0: cx - 1.7, x1: cx + 1.7, z0: cz - 1.7, z1: cz + 1.7 }, 3.2, 16.5, 0xdcd6c8);
      this.wall({ x0: cx - 1.2, x1: cx + 1.2, z0: cz - 1.2, z1: cz + 1.2 }, 16.5, 22.0, 0xe8e2d5);
      this.solid.box(cx - 0.65, 22.0, cz - 0.65, cx + 0.65, 26.5, cz + 0.65, 0xd9a84e);
    } else {
      // Old Town Market Square: central stone fountain + warm terracotta market pavilions.
      this.wall({ x0: cx - 4, x1: cx + 4, z0: cz - 4, z1: cz + 4 }, 0, 0.75, 0xc9c2b4);
      this.solid.flat(cx - 3.5, cz - 3.5, cx + 3.5, cz + 3.5, 0.78, 0x5fa3b5);
      this.wall({ x0: cx - 0.6, x1: cx + 0.6, z0: cz - 0.6, z1: cz + 0.6 }, 0.7, 3.6, 0xc9c2b4);
      for (const [ox, oz, canopy] of [
        [-13, -11, 0xc95a3d],
        [13, -11, 0xd6963a],
        [-13, 11, 0x3b7a6b],
        [13, 11, 0xc95a3d],
      ] as const) {
        this.solid.box(cx + ox - 3.4, 3.1, cz + oz - 2.4, cx + ox + 3.4, 3.6, cz + oz + 2.4, canopy);
        for (const px of [-3.0, 3.0]) {
          for (const pz of [-2.0, 2.0]) {
            this.solid.box(cx + ox + px - 0.14, 0.12, cz + oz + pz - 0.14, cx + ox + px + 0.14, 3.1, cz + oz + pz + 0.14, 0x5c4738);
          }
        }
      }
    }
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * Math.PI * 2;
      const rad = style === "monument" ? 11.5 : 9.5;
      this.propSpawns.push({
        kind: k % 2 ? "table" : "bench",
        x: cx + Math.cos(a) * rad,
        y: KERB_HEIGHT,
        z: cz + Math.sin(a) * rad,
        yaw: -a + Math.PI / 2,
      });
    }
  }

  private buildUrbanPark(block: Block, inner: Rect, kind: "botanical" | "waterfront" | "meadow"): void {
    const cx = (block.x0 + block.x1) / 2;
    const cz = (block.z0 + block.z1) / 2;
    const y = KERB_HEIGHT + 0.02;
    this.paving.flat(inner.x0, inner.z0, inner.x1, inner.z1, y, LAWN);
    this.lawns.push(inner);

    // Cross-promenade gravel paths through the park.
    const pathCol = kind === "waterfront" ? 0xc2b8a8 : 0xb8b2a2;
    this.paving.flat(cx - 4.2, inner.z0, cx + 4.2, inner.z1, y + 0.015, pathCol);
    this.paving.flat(inner.x0, cz - 4.2, inner.x1, cz + 4.2, y + 0.015, pathCol);

    if (kind === "botanical") {
      // Glass & timber botanical pavilion in the center.
      this.wall({ x0: cx - 7, x1: cx + 7, z0: cz - 5, z1: cz + 5 }, 0, 0.6, 0xbab4a6);
      this.solid.box(cx - 6.4, 3.8, cz - 4.4, cx + 6.4, 4.3, cz + 4.4, 0x4d7c73);
      this.solid.box(cx - 4.6, 4.3, cz - 3.0, cx + 4.6, 5.2, cz + 3.0, 0x89b8b0);
      for (const px of [-6.0, 0, 6.0]) {
        for (const pz of [-4.0, 4.0]) {
          this.solid.box(cx + px - 0.22, 0.6, cz + pz - 0.22, cx + px + 0.22, 3.8, cz + pz + 0.22, 0xdad5c8);
        }
      }
    } else if (kind === "waterfront") {
      // Terraced riverside viewing deck & sculptural arch.
      this.wall({ x0: cx - 9, x1: cx + 9, z0: cz - 6, z1: cz + 6 }, 0, 0.65, 0xc7bfb0);
      this.solid.box(cx - 6.5, 0.65, cz - 0.5, cx - 5.3, 7.2, cz + 0.5, 0xc86342);
      this.solid.box(cx + 5.3, 0.65, cz - 0.5, cx + 6.5, 7.2, cz + 0.5, 0xc86342);
      this.solid.box(cx - 6.5, 6.5, cz - 0.6, cx + 6.5, 7.6, cz + 0.6, 0xc86342);
    } else {
      // Meadow pavilion & pond.
      this.wall({ x0: cx - 6, x1: cx + 6, z0: cz - 5, z1: cz + 5 }, 0, 0.5, 0xb6afa0);
      this.solid.flat(cx - 5.4, cz - 4.4, cx + 5.4, cz + 4.4, 0.52, 0x4c93ad);
    }

    // Lush tree clusters in all four park quadrants.
    for (const [x0, x1] of [[inner.x0 + 4, cx - 8], [cx + 8, inner.x1 - 4]]) {
      for (const [z0, z1] of [[inner.z0 + 4, cz - 8], [cz + 8, inner.z1 - 4]]) {
        if (x1 <= x0 || z1 <= z0) continue;
        for (let k = 0; k < 6; k++) {
          this.addTree(x0 + this.random() * (x1 - x0), z0 + this.random() * (z1 - z0), 0.95 + this.random() * 0.55);
        }
      }
    }
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      this.propSpawns.push({
        kind: "bench",
        x: cx + Math.cos(a) * 12,
        y: KERB_HEIGHT,
        z: cz + Math.sin(a) * 12,
        yaw: -a + Math.PI / 2,
      });
    }
  }

  private addBuilding(rect: Rect, district: District, crossed: boolean): void {
    const r = this.random;
    const x = (rect.x0 + rect.x1) / 2;
    const z = (rect.z0 + rect.z1) / 2;
    const w = rect.x1 - rect.x0 - 0.3;
    const d = rect.z1 - rect.z0 - 0.3;
    const color = this.pick(WALLS[district]);
    let h: number;
    let style: number = STYLE.punched;

    if (district === "Downtown") {
      const core = Math.exp(-((Math.hypot(x - 20, z + 235) / 165) ** 2));
      h = 20 + 26 * r() + core * 85 * (0.35 + 0.65 * r());
      style = r() < 0.55 ? STYLE.curtain : STYLE.punched;
    } else if (district === "Old Town") {
      h = 8.5 + r() * 7;
    } else if (district === "Eastside") {
      h = 11 + r() * 15;
    } else if (district === "Harbour") {
      h = 8 + r() * 5;
      style = STYLE.corrugated;
    } else {
      h = 10 + r() * 20;
      if (r() < 0.25) style = STYLE.curtain;
    }

    const removed = crossed && ROADS.some((road) => road.inCity && road.x.some((px, i) =>
      Math.hypot(Math.max(0, Math.abs(px - x) - w / 2), Math.max(0, Math.abs(road.z[i] - z) - d / 2)) < road.half + 3,
    ));
    const hidden = cleared(CLEARINGS, x, z);
    const tower = towerAt(x, z);
    if (!removed && (!hidden || tower)) this.footprints.push(rect);
    // A giant takes the plot over, but the building it replaces is still worked out
    // below: skipping it would shift the random numbers for the rest of the city.
    const replaced = removed || hidden || tower !== undefined;
    if (!removed && (!hidden || tower)) this.slab({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 }, 0, tower ? towerHeight(tower) : h);

    if (h > 48) {
      // Podium, tower, crown.
      const podium = 14 + r() * 8;
      const inset = 3 + r() * 2;
      this.buildings.push({ x, z, y: 0, w, d, h: podium, color, style, replaced });
      const tw = w - inset * 2;
      const td = d - inset * 2;
      this.buildings.push({ x, z, y: podium, w: tw, d: td, h: h - podium, color, style, replaced });
      if (r() < 0.6) {
        const k = 0.62;
        this.buildings.push({ x, z, y: h, w: tw * k, d: td * k, h: 6 + r() * 12, color, style, replaced });
      }
      return;
    }

    this.buildings.push({ x, z, y: 0, w, d, h, color, style, replaced });
    if (district === "Old Town" || (district === "Riverside" && h < 15)) {
      this.gables.push({ x, z, y: h, replaced, w: w + 0.6, d: d + 0.6, h: 3 + r() * 1.6, color: this.pick([0xc96a4c, 0xbd5c42, 0xd27c5b, 0x94786a]), style: 0 });
    } else {
      // Rooftop plant.
      this.buildings.push({
        x: x + (r() - 0.5) * w * 0.4,
        z: z + (r() - 0.5) * d * 0.4,
        y: h,
        w: 3 + r() * 4,
        d: 3 + r() * 4,
        h: 1.6 + r() * 2,
        color: 0x9a9a98,
        style: STYLE.plain,
        replaced,
      });
    }
  }

  // --- Harbour --------------------------------------------------------------

  private buildHarbour(): void {
    const y = HARBOUR;
    for (const piece of subtractHoles(y, hiddenTunnelCityHoles())) {
      this.paving.flat(piece.x0, piece.z0, piece.x1, piece.z1, 0.012, YARD);
    }
    const palette = [0xb5432f, 0x2f6c8f, 0xd79a2b, 0x3e7d5a, 0x8a8f94, 0x7a3f5d];

    // Container rows, with lanes between them wide enough to thread at speed.
    const length = 12.2;
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 7; col++) {
        if (this.random() < 0.2) continue;
        const x = y.x0 + 80 + (col % 7) * 17;
        const z = y.z0 + 34 + row * 27;
        const stack = 1 + Math.floor(this.random() * 3);
        const replaced = cleared(CLEARINGS, x, z);
        for (let level = 0; level < stack; level++) {
          this.buildings.push({ x, z, y: level * 2.6, w: 2.5, d: length, h: 2.58, color: this.pick(palette), style: STYLE.corrugated, replaced });
        }
        if (replaced) continue;
        this.slab({ x0: x - 1.25, x1: x + 1.25, z0: z - length / 2, z1: z + length / 2 }, 0, stack * 2.6);
        this.footprints.push({ x0: x - 1.25, x1: x + 1.25, z0: z - length / 2, z1: z + length / 2 });
      }
    }

    // Two gantry cranes: the landmark you steer by from across the river.
    for (const cx of [y.x0 + 100, y.x0 + 160]) {
      const cz = y.z1 - 60;
      const red = 0xc2452d;
      for (const dx of [-9, 9]) {
        for (const dz of [-14, 14]) {
          this.wall({ x0: cx + dx - 0.7, x1: cx + dx + 0.7, z0: cz + dz - 0.7, z1: cz + dz + 0.7 }, 0, 30, red);
        }
        this.solid.box(cx + dx - 0.6, 28.5, cz - 14, cx + dx + 0.6, 30, cz + 14, red);
      }
      this.solid.box(cx - 9, 30, cz - 2, cx + 9, 32, cz + 2, red);
      this.solid.box(cx - 1.6, 32, cz - 40, cx + 1.6, 34.4, cz + 24, red);
      this.solid.box(cx - 2.4, 27, cz - 26, cx + 2.4, 30.5, cz - 20, 0xe5e2da);
    }

    for (let k = 0; k < 46; k++) {
      const x = y.x0 + 60 + this.random() * 135;
      const z = y.z0 + 175 + this.random() * 60;
      this.propSpawns.push({ kind: this.random() < 0.55 ? "drum" : "crate", x, y: 0.02, z, yaw: this.random() * 3 });
    }
  }

  // --- Paint ----------------------------------------------------------------

  private paintStreets(): void {
    const y = 0.014;
    for (const edge of EDGES) {
      if (edge.bridge && edge.a.i === DRAWBRIDGE) continue;
      const alongX = edge.axis === "x";
      const start = alongX ? edge.a.x + edge.a.hx : edge.a.z + edge.a.hz;
      const end = alongX ? edge.b.x - edge.b.hx : edge.b.z - edge.b.hz;
      const centre = alongX ? edge.a.z : edge.a.x;
      // `along` runs down the street, `across` is the offset from its centre.
      const mark = (a0: number, a1: number, c0: number, c1: number, color: number) => {
        if (alongX) this.paint.flat(a0, centre + c0, a1, centre + c1, y, color);
        else this.paint.flat(centre + c0, a0, centre + c1, a1, y, color);
      };
      const half = edge.width / 2;
      const crossingA = edge.a.signal ? 4.6 : 0;
      const crossingB = edge.b.signal ? 4.6 : 0;
      const a0 = start + crossingA + 0.8;
      const a1 = end - crossingB - 0.8;

      if (edge.width > 20) {
        mark(a0, a1, -0.35, -0.17, PAINT_YELLOW);
        mark(a0, a1, 0.17, 0.35, PAINT_YELLOW);
        for (let a = a0; a < a1 - 3; a += 9) {
          mark(a, a + 3.6, -6.1, -5.9, PAINT);
          mark(a, a + 3.6, 5.9, 6.1, PAINT);
        }
      } else {
        for (let a = a0; a < a1 - 3; a += 8) mark(a, a + 4, -0.12, 0.12, PAINT_YELLOW);
      }
      // Both edges, so the width of the road reads at speed and in the dark.
      for (const side of [-1, 1]) mark(a0, a1, side * (half - 0.8) - 0.1, side * (half - 0.8) + 0.1, PAINT);
      if (edge.bridge) continue;
      // Zebra crossings and stop lines at junctions.
      const ends: [number, number, number][] = [];
      if (crossingA) ends.push([start + 1, start + 3.8, start + 4.6]);
      if (crossingB) ends.push([end - 3.8, end - 1, end - 4.6]);
      for (const [z0, z1, stop] of ends) {
        for (let c = -half + 0.7; c < half - 0.6; c += 1.3) mark(z0, z1, c, c + 0.65, PAINT);
        // Approaching traffic keeps right, so the stop line covers one side.
        const towardA = stop > z1;
        const rightSide = alongX === towardA ? -1 : 1;
        mark(stop, stop + 0.4, rightSide < 0 ? -half + 0.4 : 0.4, rightSide < 0 ? -0.4 : half - 0.4, PAINT);
      }
    }
  }

  private buildSignCables(): void {
    // Signal heads hang from cables strung corner to corner.
    const points: number[] = [];
    for (const node of NODES) {
      if (!node.signal) continue;
      const x = node.hx + 1.2;
      const z = node.hz + 1.2;
      points.push(node.x - x, 7.4, node.z - z, node.x, 6.9, node.z, node.x, 6.9, node.z, node.x + x, 7.4, node.z + z);
      points.push(node.x + x, 7.4, node.z - z, node.x, 6.9, node.z, node.x, 6.9, node.z, node.x - x, 7.4, node.z + z);
      for (const [sx, sz] of [[-1, -1], [1, 1], [1, -1], [-1, 1]]) {
        const px = node.x + sx * x;
        const pz = node.z + sz * z;
        if (Math.abs(px) > 534 || Math.abs(pz) > 534 || clearOfRoads(px, pz, 3) < 2) continue;
        this.solid.box(px - 0.09, 0, pz - 0.09, px + 0.09, 7.5, pz + 0.09, 0x4b4f55);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    this.scene.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0x33373d })));
  }

  // --- Trees and furniture --------------------------------------------------

  private addTree(x: number, z: number, scale: number, inPark = false): void {
    if (clearOfRoads(x, z, 3) >= 2) this.trees.push({ x, z, scale, inPark });
  }

  private scatterParkTrees(): void {
    for (let k = 0; k < 330; k++) {
      const x = PARK.x0 + 8 + this.random() * (PARK.x1 - PARK.x0 - 16);
      const z = PARK.z0 + 8 + this.random() * (PARK.z1 - PARK.z0 - 16);
      // Leave the dirt road and the straight run down the south face clear.
      if (distanceToClimb(x, z) < 11) continue;
      if (Math.abs(x - 368) < 16 && z > 280) continue;
      this.addTree(x, z, 1 + this.random() * 0.7, true);
    }
  }

  private placeStreetFurniture(): void {
    const y = KERB_HEIGHT;
    for (const block of BLOCKS) {
      const sides: { along: "x" | "z"; at: number; yaw: number }[] = [
        { along: "x", at: block.z0 + 0.8, yaw: 0 },
        { along: "x", at: block.z1 - 0.8, yaw: Math.PI },
        { along: "z", at: block.x0 + 0.8, yaw: Math.PI / 2 },
        { along: "z", at: block.x1 - 0.8, yaw: -Math.PI / 2 },
      ];
      for (const side of sides) {
        const lo = side.along === "x" ? block.x0 : block.z0;
        const hi = side.along === "x" ? block.x1 : block.z1;
        const put = (kind: PropKind, a: number, inset = 0) => {
          const dx = Math.sin(side.yaw) * inset;
          const dz = Math.cos(side.yaw) * inset;
          this.propSpawns.push({
            kind,
            x: (side.along === "x" ? a : side.at) + dx,
            y,
            z: (side.along === "x" ? side.at : a) + dz,
            yaw: side.yaw,
          });
        };
        const middle = (lo + hi) / 2;
        put("lamp", middle - (hi - lo) * 0.24);
        put("lamp", middle + (hi - lo) * 0.24);
        if (this.random() < 0.5) put("hydrant", lo + 5 + this.random() * 4);
        if (this.random() < 0.45) put("bin", hi - 6 - this.random() * 4, 0.3);
        if (this.random() < 0.25) put("mailbox", middle + 4, 0.2);
        if (this.random() < 0.3) put("bench", middle - 5, 0.6);
        // Café terraces.
        if (block.district !== "Harbour" && block.district !== "Eastside" && this.random() < 0.28) {
          for (let k = 0; k < 4; k++) put("table", middle + 8 + k * 2.3, 2.4);
        }
      }
    }
  }

  // --- Ramps ----------------------------------------------------------------

  /** Curved kicker built from convex slices; `yaw` 0 launches north (-Z). */
  private ramp(x: number, z: number, yaw: number, width: number, length: number, height: number, baseY = 0): void {
    const slices = 9;
    const surface = this.ramps;
    const profile = (t: number) => baseY + height * t ** 1.8;
    const toWorld = (across: number, y: number, along: number): number[] => {
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);
      // Local -Z is the launch direction.
      return [x + across * cos - along * sin, y, z - across * sin - along * cos];
    };
    const half = width / 2;
    const skirtY = Math.min(RIVER.waterY - 1, baseY - 5);
    for (let i = 0; i < slices; i++) {
      const t0 = i / slices;
      const t1 = (i + 1) / slices;
      const [y0, y1, a0, a1] = [profile(t0), profile(t1), t0 * length, t1 * length];
      const slope = Math.atan2(y1 - y0, a1 - a0);
      const up = toWorld(0, 0, -Math.sin(slope)).map((v, k) => (k === 1 ? Math.cos(slope) : v - [x, 0, z][k]));
      const a = toWorld(-half, y0, a0);
      const b = toWorld(half, y0, a0);
      const c = toWorld(half, y1, a1);
      const d = toWorld(-half, y1, a1);
      surface.quad(a, b, c, d, up, i % 2 ? 0xd8a63a : 0x3d4046);
      // Down past the riverbed or terrain slope, so a ramp stands solid.
      const floor = (v: number[]) => [v[0], skirtY, v[2]];
      const sideNormal = toWorld(1, 0, 0).map((v, k) => v - [x, 0, z][k]);
      surface.quad(b, floor(b), floor(c), c, sideNormal, 0x6b6257);
      surface.quad(a, d, floor(d), floor(a), sideNormal.map((v) => -v), 0x6b6257);
      if (i === slices - 1) {
        const front = toWorld(0, 0, 1).map((v, k) => v - [x, 0, z][k]);
        surface.quad(d, c, floor(c), floor(d), front, 0x6b6257);
      }
      const hull = this.rapier.ColliderDesc.convexHull(
        new Float32Array([a, b, c, d, floor(a), floor(b), floor(c), floor(d)].flat()),
      );
      if (hull) this.world.createCollider(hull.setFriction(1));
    }
  }

  private buildRamps(): void {
    const drop = AVENUES[RIVER_JUMP].at;
    // They reach out over the water, so about 100 km/h clears it.
    this.ramp(drop, RIVER.z1 + 24, 0, 13, 33, 5); // northbound over the river
    this.ramp(drop, RIVER.z0 - 24, Math.PI, 13, 33, 5); // southbound
    // Harbour: over the container rows, and a line of kickers.
    this.ramp(HARBOUR.x0 + 97, HARBOUR.z0 + 200, 0, 8, 16, 3.2);
    this.ramp(HARBOUR.x0 + 148, HARBOUR.z0 + 200, 0, 8, 16, 3.2);
    this.ramp(HARBOUR.x0 + 60, HARBOUR.z0 + 60, Math.PI, 8, 12, 1.8);
    this.ramp(HARBOUR.x0 + 60, HARBOUR.z0 + 190, 0, 8, 12, 1.8);
    // Off the crown of the hill.
    // (The hill's own crest is the ramp; nothing to build.)
  }

  /** Outer-land stunt ramps placed after the terrain heightfield is ready. */
  private buildOuterRamps(): void {
    const spots: readonly [number, number, number, number, number, number][] = [
      // South Shore sand beach kicker
      [-145, 795, Math.PI / 2, 10, 18, 3.4],
      // The Meadows open field kicker
      [735, 455, 0, 10, 18, 3.6],
      // Port Headland coastal kicker
      [1185, 845, -0.45, 10, 18, 3.6],
    ];
    for (const [x, z, yaw, w, len, h] of spots) {
      const y = this.land.heightAt(x, z, true);
      this.ramp(x, z, yaw, w, len, h, y - 0.12);
    }
  }

  // --- Meshes ---------------------------------------------------------------

  private *finishBatches(shade: THREE.Texture): Generator<void> {
    const paving = new THREE.MeshLambertMaterial({ vertexColors: true });
    receiveBakedShadow(paving, shade);
    this.scene.add(new THREE.Mesh(this.paving.build(), paving));

    yield;
    const paint = new THREE.MeshLambertMaterial({
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    paint.defines = ROAD_PAINT;
    receiveBakedShadow(paint, shade);
    this.scene.add(new THREE.Mesh(this.paint.build(), paint));
    yield;

    this.scene.add(
      new THREE.Mesh(this.solid.build(), new THREE.MeshLambertMaterial({ vertexColors: true })),
      new THREE.Mesh(this.ramps.build(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })),
    );
  }

  private *finishBuildings(shaded: (material: THREE.Material) => void): Generator<void> {
    const matrix = new THREE.Matrix4();
    const color = new THREE.Color();
    const fill = (mesh: THREE.InstancedMesh, items: Building[]) => {
      items.forEach((b, i) => {
        matrix.makeScale(b.w, b.h, b.d).setPosition(b.x, b.y, b.z);
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, color.setHex(b.color));
      });
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    };

    const geometry = FACADE_GEOMETRY.clone();
    // Every building draws its number, replaced or not, to keep the sequence.
    const seeded = this.buildings.map((b) => ({ b, seed: this.random() })).filter(({ b }) => !b.replaced);
    const drawn = seeded.map(({ b }) => b);
    const facade = new Float32Array(drawn.length * 3);
    seeded.forEach(({ b, seed }, i) => facade.set([b.style, seed, b.y], i * 3));
    geometry.setAttribute("aFacade", new THREE.InstancedBufferAttribute(facade, 3));
    const material = makeFacadeMaterial();
    fill(new THREE.InstancedMesh(geometry, material, drawn.length), drawn);
    buildTowers(this.scene, FACADE_GEOMETRY, material);

    // Pitched roofs: a unit prism with its ridge along X.
    const roof = new Batch();
    const n = Math.SQRT1_2;
    roof.quad([-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0], [-0.5, 1, 0], [0, n, n], 0xffffff);
    roof.quad([0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, 0], [0.5, 1, 0], [0, n, -n], 0xffffff);
    roof.quad([0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, 0], [0.5, 1, 0], [1, 0, 0], 0xd8cbb8);
    roof.quad([-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0], [-0.5, 1, 0], [-1, 0, 0], 0xd8cbb8);
    const prism = roof.build();
    yield* this.country.finish(this.scene, shaded, material, FACADE_GEOMETRY, prism);
    const gables = this.gables.filter((g) => !g.replaced);
    fill(
      new THREE.InstancedMesh(prism, new THREE.MeshLambertMaterial({ vertexColors: true }), gables.length),
      gables,
    );
  }

  private addTreeShadow({ x, z, scale }: { x: number; z: number; scale: number }): void {
    if (this.land.clearsScenery(x, z, 2.1 * scale)) return;
    const r = 2.1 * scale;
    this.casters.push({ x0: x - r, x1: x + r, z0: z - r, z1: z + r, y0: 3 * scale, height: 2.5 * scale, round: true });
  }

  private *finishTrees(): Generator<void> {
    const canopy = makeTree();
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    // Split by area so trees behind the camera are culled.
    const areas = new Map<string, typeof this.trees>();
    for (const tree of this.trees) {
      const key = `${Math.floor(tree.x / 360)},${Math.floor(tree.z / 360)}`;
      if (!areas.has(key)) areas.set(key, []);
      areas.get(key)!.push(tree);
    }
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const color = new THREE.Color();
    for (const trees of areas.values()) {
      const mesh = new THREE.InstancedMesh(canopy, material, trees.length);
      let count = 0;
      for (const t of trees) {
        quaternion.setFromAxisAngle(up, (t.planted ? (t.x + t.z) * 0.13 : this.random()) * Math.PI * 2);
        if (t.planted) color.setHSL(0.25, 0.47, 0.47);
        else color.setHSL(0.21 + this.random() * 0.09, 0.4 + this.random() * 0.14, 0.42 + this.random() * 0.1);
        if (!t.planted && cleared(CLEARINGS, t.x, t.z)) continue;
        if (this.land.clearsScenery(t.x, t.z, 2.1 * t.scale)) continue;
        if (!clearOfHiddenTunnels(t)) continue;
        const y = this.heightAt(t.x, t.z) + this.land.groundShift(t.x, t.z);
        matrix.compose(position.set(t.x, y, t.z), quaternion, scale.setScalar(t.scale));
        mesh.setMatrixAt(count, matrix);
        mesh.setColorAt(count++, color);
        if ((Math.abs(t.x) < CITY_HALF && Math.abs(t.z) < CITY_HALF) || this.land.contains(t.x, t.z)) {
          this.world.createCollider(
            this.rapier.ColliderDesc.cylinder(1.6, 0.24 * t.scale).setTranslation(t.x, y + 1.6, t.z),
          );
        }
      }
      if (!count) continue;
      mesh.count = count;
      mesh.computeBoundingSphere();
      yield;
      this.groves.push(mesh);
      this.scene.add(mesh);
    }
  }
}

/** Splits a rectangle into non-overlapping pieces around any cutout holes. */
function subtractHoles(rect: Rect, holes: readonly Rect[]): Rect[] {
  let pieces: Rect[] = [rect];
  for (const h of holes) {
    const next: Rect[] = [];
    for (const r of pieces) {
      const ix0 = Math.max(r.x0, h.x0), ix1 = Math.min(r.x1, h.x1);
      const iz0 = Math.max(r.z0, h.z0), iz1 = Math.min(r.z1, h.z1);
      if (ix0 >= ix1 || iz0 >= iz1) {
        next.push(r);
        continue;
      }
      if (r.z0 < iz0) next.push({ x0: r.x0, x1: r.x1, z0: r.z0, z1: iz0 });
      if (iz1 < r.z1) next.push({ x0: r.x0, x1: r.x1, z0: iz1, z1: r.z1 });
      if (r.x0 < ix0) next.push({ x0: r.x0, x1: ix0, z0: iz0, z1: iz1 });
      if (ix1 < r.x1) next.push({ x0: ix1, x1: r.x1, z0: iz0, z1: iz1 });
    }
    pieces = next;
  }
  return pieces;
}

/** A trunk under three overlapping low-poly blobs. */
function makeTree(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const blobs = [
    { x: 0, y: 1.5, z: 0, r: 2, shade: 1 },
    { x: 1, y: 0.6, z: 0.5, r: 1.4, shade: 0.88 },
    { x: -0.9, y: 0.7, z: -0.6, r: 1.45, shade: 0.93 },
  ];
  for (const blob of blobs) {
    const g = new THREE.IcosahedronGeometry(blob.r, 0);
    const p = g.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      positions.push(p.getX(i) + blob.x, y * 0.92 + blob.y + 3, p.getZ(i) + blob.z);
      const shade = blob.shade * (0.86 + 0.14 * (y / blob.r));
      colors.push(shade, shade, shade);
    }
  }
  const trunk = new THREE.CylinderGeometry(0.16, 0.24, 3.4, 5, 1, true).translate(0, 1.7, 0).toNonIndexed();
  positions.push(...trunk.getAttribute("position").array);
  // The instance colour is leaf green, so the bark is tinted to cancel it out.
  for (let i = 0; i < trunk.getAttribute("position").count; i++) colors.push(0.62, 0.24, 0.5);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function makeWaterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      uHorizon: SKY_HORIZON_UNIFORM,
      uGlow: SKY_GLOW_UNIFORM,
      uGlowAmt: SKY_GLOW_AMT_UNIFORM,
      uNight: NIGHT_UNIFORM,
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      uniform float time;
      uniform vec3 uHorizon;
      uniform vec3 uGlow;
      uniform float uGlowAmt;
      uniform float uNight;
      varying vec3 vWorld;
      void main() {
        vec2 p = vWorld.xz;
        float a = sin(p.x * 0.35 + time * 0.9 + sin(p.y * 0.5 + time * 0.4) * 1.6);
        float b = sin(p.y * 0.8 - time * 0.7 + sin(p.x * 0.17) * 2.0);
        float ripple = a * b;
        vec3 view = normalize(cameraPosition - vWorld);
        float fresnel = pow(1.0 - clamp(view.y, 0.0, 1.0), 3.0);
        vec3 deep = mix(vec3(0.05, 0.22, 0.29), vec3(0.02, 0.05, 0.10), uNight);
        vec3 refl = mix(uHorizon, uHorizon * 0.7 + uGlow * 0.45, uGlowAmt * 0.65);
        vec3 c = mix(deep, refl, fresnel * 0.82);
        c += smoothstep(0.72, 0.98, ripple) * mix(0.12, 0.05, uNight);
        float haze = smoothstep(${HAZE_NEAR.toFixed(1)}, ${HAZE_FAR.toFixed(1)}, distance(cameraPosition, vWorld));
        gl_FragColor = vec4(mix(c, uHorizon, haze), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

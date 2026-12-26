import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { Batch } from "./city/geometry";
import { districtName } from "./city/plan";
import { districtAt } from "./city/layout";
import { PLOTS, ROADS, areaAt } from "./city/roads";

/**
 * Three drive-through repair shops built on `REPAIR_PLOTS`.
 *
 * Each canopy aligns automatically to its nearest road and shifts away from any
 * adjacent asphalt edge so moving a plot in the map editor keeps every pillar
 * clear of the road. All static shop geometry shares one Batch draw call.
 */

export interface MapRepairMarker {
  readonly name: string;
  readonly x: number;
  readonly z: number;
}

export interface RepairShopInfo extends MapRepairMarker {
  readonly y: number;
  readonly alongX: number;
  readonly alongZ: number;
  readonly awayX: number;
  readonly awayZ: number;
  readonly yaw: number;
}

interface Shop extends RepairShopInfo {
  readonly lightMat: THREE.MeshBasicMaterial;
  flash: number;
  wasInside: boolean;
  cooldownUntil: number;
}

const BAY_HALF_LEN = 6.4; // 12.8 m long drive-through canopy
const BAY_HALF_WIDTH = 4.6; // 9.2 m wide open lane (plenty for the Bus)
const BAY_HEIGHT = 5.3; // 5.3 m clear overhead
const BOOTH_DEPTH = 3.0; // tucked cleanly behind the far side of the bay
const TRIGGER_HALF_LEN = 5.6;
const TRIGGER_HALF_WIDTH = 4.2;

export class RepairShops {
  readonly markers: readonly MapRepairMarker[];
  private readonly shops: Shop[] = [];

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
    groundAt: (x: number, z: number) => number,
  ) {
    const solid = new Batch();
    const glow = new Batch();
    const signTexture = makeRepairSignTexture();
    const signMat = new THREE.MeshBasicMaterial({ map: signTexture });
    const signGeo = new THREE.PlaneGeometry(5.8, 1.35);

    for (const plot of PLOTS) {
      const placed = placeShop(plot, groundAt);
      const lightMat = new THREE.MeshBasicMaterial({ color: 0x3be095 });
      const shop: Shop = { ...placed, lightMat, flash: 0, wasInside: false, cooldownUntil: -10 };
      this.shops.push(shop);

      this.addShopGeometry(solid, glow, shop, scene, rapier, world, signGeo, signMat);
    }

    const solidMesh = new THREE.Mesh(
      solid.build(),
      new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    );
    const glowMesh = new THREE.Mesh(
      glow.build(),
      new THREE.MeshBasicMaterial({ vertexColors: true }),
    );
    scene.add(solidMesh, glowMesh);

    this.markers = this.shops.map(({ name, x, z }) => ({ name, x, z }));
  }

  /** Full placement info for tests and debugging. */
  get list(): readonly RepairShopInfo[] {
    return this.shops;
  }

  /** Checks whether the player rolled through a repair bay. */
  step(
    pos: THREE.Vector3,
    now: number,
  ): { shop: RepairShopInfo; triggered: boolean } | null {
    for (const shop of this.shops) {
      const dx = pos.x - shop.x;
      const dz = pos.z - shop.z;
      const along = dx * shop.alongX + dz * shop.alongZ;
      const across = dx * shop.awayX + dz * shop.awayZ;
      const inside =
        Math.abs(along) < TRIGGER_HALF_LEN &&
        Math.abs(across) < TRIGGER_HALF_WIDTH &&
        pos.y > shop.y - 1.5 &&
        pos.y < shop.y + BAY_HEIGHT + 0.5;

      if (!inside) {
        shop.wasInside = false;
        continue;
      }
      if (!shop.wasInside && now >= shop.cooldownUntil) {
        shop.wasInside = true;
        shop.cooldownUntil = now + 3.5;
        return { shop, triggered: true };
      }
    }
    return null;
  }

  /** Brief celebratory ceiling flash when a car is repaired. */
  flash(name: string): void {
    const shop = this.shops.find((s) => s.name === name);
    if (shop) shop.flash = 0.85;
  }

  render(dt: number): void {
    for (const shop of this.shops) {
      if (shop.flash <= 0) continue;
      shop.flash = Math.max(0, shop.flash - dt);
      const pulse = shop.flash > 0 ? 0.5 + 0.5 * Math.sin(shop.flash * 26) : 0;
      shop.lightMat.color.setHex(pulse > 0.35 ? 0xd8fff0 : 0x3be095);
    }
  }

  private addShopGeometry(
    solid: Batch,
    glow: Batch,
    shop: Shop,
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
    signGeo: THREE.PlaneGeometry,
    signMat: THREE.MeshBasicMaterial,
  ): void {
    const { x: cx, y: cy, z: cz, alongX, alongZ, awayX, awayZ } = shop;

    // Local coordinates: u along the drive-through lane, v away from the road, h above ground.
    const pt = (u: number, h: number, v: number): [number, number, number] => [
      cx + alongX * u + awayX * v,
      cy + h,
      cz + alongZ * u + awayZ * v,
    ];
    const norm = (nu: number, nh: number, nv: number): [number, number, number] => [
      alongX * nu + awayX * nv,
      nh,
      alongZ * nu + awayZ * nv,
    ];

    // Oriented box helper (all 6 faces or 5 visible faces) written straight into a Batch.
    const box = (
      target: Batch,
      u0: number, h0: number, v0: number,
      u1: number, h1: number, v1: number,
      topColor: number,
      sideColor = topColor,
      underside = false,
    ): void => {
      // Ensure right-handed basis check for outward quad winding.
      const det = alongX * awayZ - alongZ * awayX;
      const q = (a: number[], b: number[], c: number[], d: number[], n: number[], col: number) => {
        if (det < 0) target.quad(a, d, c, b, n, col);
        else target.quad(a, b, c, d, n, col);
      };
      // +h (top)
      q(pt(u0, h1, v1), pt(u1, h1, v1), pt(u1, h1, v0), pt(u0, h1, v0), [0, 1, 0], topColor);
      if (underside) {
        q(pt(u0, h0, v0), pt(u1, h0, v0), pt(u1, h0, v1), pt(u0, h0, v1), [0, -1, 0], sideColor);
      }
      // +v (far side)
      q(pt(u0, h0, v1), pt(u1, h0, v1), pt(u1, h1, v1), pt(u0, h1, v1), norm(0, 0, 1), sideColor);
      // -v (road side)
      q(pt(u1, h0, v0), pt(u0, h0, v0), pt(u0, h1, v0), pt(u1, h1, v0), norm(0, 0, -1), sideColor);
      // +u (far entrance)
      q(pt(u1, h0, v1), pt(u1, h0, v0), pt(u1, h1, v0), pt(u1, h1, v1), norm(1, 0, 0), sideColor);
      // -u (near entrance)
      q(pt(u0, h0, v0), pt(u0, h0, v1), pt(u0, h1, v1), pt(u0, h1, v0), norm(-1, 0, 0), sideColor);
    };

    const collider = (u0: number, h0: number, v0: number, u1: number, h1: number, v1: number): void => {
      const um = (u0 + u1) / 2;
      const hm = (h0 + h1) / 2;
      const vm = (v0 + v1) / 2;
      const [wx, wy, wz] = pt(um, hm, vm);
      const yaw = Math.atan2(-alongZ, alongX); // aligns local X with `along`
      const halfY = Math.sin(yaw / 2);
      const cosY = Math.cos(yaw / 2);
      // Verify basis sign so local Z aligns with `away` (or -away, symmetric box so half extents match).
      world.createCollider(
        rapier.ColliderDesc.cuboid((u1 - u0) / 2, (h1 - h0) / 2, (v1 - v0) / 2)
          .setTranslation(wx, wy, wz)
          .setRotation({ x: 0, y: halfY, z: 0, w: cosY })
          .setFriction(0.15),
      );
    };

    // --- Floor bay markings (cleanly above country.ts's LIFT = 0.035 pad) ---
    const floorLo = 0.07;
    const floorY = 0.11;
    box(glow, -BAY_HALF_LEN + 0.4, floorLo, -BAY_HALF_WIDTH + 0.35, BAY_HALF_LEN - 0.4, floorY, -BAY_HALF_WIDTH + 0.72, 0x2ec986);
    box(glow, -BAY_HALF_LEN + 0.4, floorLo, BAY_HALF_WIDTH - 0.72, BAY_HALF_LEN - 0.4, floorY, BAY_HALF_WIDTH - 0.35, 0x2ec986);
    // Clean green center cross emblem on the floor of the bay
    box(glow, -1.7, floorLo, -0.5, 1.7, floorY, 0.5, 0x2ec986);
    box(glow, -0.5, floorLo, -1.7, 0.5, floorY, 1.7, 0x2ec986);
    // Entry threshold bars at both ends
    for (const s of [-1, 1]) {
      box(glow, s * (BAY_HALF_LEN - 0.9) - 0.28, floorLo, -2.6, s * (BAY_HALF_LEN - 0.9) + 0.28, floorY, 2.6, 0xf2f5f2);
    }

    // --- Four outer steel canopy pillars (clear 8.5 m wide lane) -----------
    const pillarU = BAY_HALF_LEN - 0.65;
    const pillarV = BAY_HALF_WIDTH + 0.15;
    const pw = 0.32;
    for (const su of [-1, 1]) {
      for (const sv of [-1, 1]) {
        const u = su * pillarU;
        const v = sv * pillarV;
        // Concrete bollard base + dark steel shaft
        box(solid, u - pw * 1.25, -0.5, v - pw * 1.25, u + pw * 1.25, 0.75, v + pw * 1.25, 0xe8b93c, 0xd8a82e);
        box(solid, u - pw, 0.75, v - pw, u + pw, BAY_HEIGHT, v + pw, 0x3b444c, 0x2f373e);
        collider(u - pw * 1.25, -0.5, v - pw * 1.25, u + pw * 1.25, BAY_HEIGHT, v + pw * 1.25);
      }
    }

    // --- Canopy roof with crisp emerald fascia and warm coral trim ---------
    const roofU = BAY_HALF_LEN + 0.45;
    const roofV0 = -BAY_HALF_WIDTH - 0.75;
    const roofV1 = BAY_HALF_WIDTH + BOOTH_DEPTH + 0.45;
    box(solid, -roofU, BAY_HEIGHT, roofV0, roofU, BAY_HEIGHT + 0.95, roofV1, 0xeef1ed, 0x1b8f62, true);
    // Warm coral lower trim band around the canopy fascia
    box(solid, -roofU - 0.06, BAY_HEIGHT - 0.12, roofV0 - 0.06, roofU + 0.06, BAY_HEIGHT + 0.16, roofV1 + 0.06, 0xd94b38, 0xd94b38, true);
    // Raised white roof crown
    box(solid, -roofU + 0.5, BAY_HEIGHT + 0.95, roofV0 + 0.5, roofU - 0.5, BAY_HEIGHT + 1.22, roofV1 - 0.5, 0xf3f5f2, 0xd7dcd8);

    // --- Overhead glowing bay light strip (flashes on repair) --------------
    const stripGeo = new THREE.BoxGeometry(BAY_HALF_LEN * 1.5, 0.14, 0.8);
    const strip = new THREE.Mesh(stripGeo, shop.lightMat);
    strip.position.set(cx, cy + BAY_HEIGHT - 0.18, cz);
    strip.rotation.y = Math.atan2(-alongZ, alongX);
    scene.add(strip);

    // --- Side mechanic office tucked behind the far side of the bay --------
    const bU0 = -4.2;
    const bU1 = 4.2;
    const bV0 = BAY_HALF_WIDTH + 0.55;
    const bV1 = bV0 + BOOTH_DEPTH;
    // Main office walls (plinth deep enough for any slight pad bevel)
    box(solid, bU0, -0.6, bV0, bU1, 3.85, bV1, 0xd8ddd9, 0xe4e7e2);
    // Dark slate base skirting
    box(solid, bU0 - 0.04, -0.4, bV0 - 0.04, bU1 + 0.04, 0.85, bV1 + 0.04, 0x3b444c, 0x353d45);
    // Warm lit service window facing into the bay
    box(glow, bU0 + 0.7, 1.35, bV0 - 0.06, bU1 - 2.3, 2.95, bV0 + 0.05, 0xffe8b6, 0xffe8b6);
    // Red mechanics' tool chest beside the window
    box(solid, bU1 - 1.85, 0.02, bV0 - 0.45, bU1 - 0.55, 1.25, bV0 + 0.02, 0xc93b2e, 0xb03025);
    // Stack of dark tyres at the other end of the booth
    box(solid, bU0 - 1.25, 0.02, bV0 + 0.4, bU0 - 0.25, 0.95, bV0 + 1.4, 0x262b30, 0x1e2327);
    collider(bU0 - 0.1, -0.5, bV0 - 0.1, bU1 + 0.1, 4.0, bV1 + 0.1);

    // --- "REPAIR" fascia signboards on both drive-through entrances --------
    for (const dir of [-1, 1]) {
      const sign = new THREE.Mesh(signGeo, signMat);
      const [sx, sy, sz] = pt(dir * (roofU + 0.09), BAY_HEIGHT + 0.54, 0);
      sign.position.set(sx, sy, sz);
      // Face outward along `dir * along`
      sign.lookAt(sx + alongX * dir * 5, sy, sz + alongZ * dir * 5);
      scene.add(sign);
    }
  }
}

/** Finds a safe orientation and center inside `plot`, parallel to its nearest road. */
function placeShop(
  plot: (typeof PLOTS)[number],
  groundAt: (x: number, z: number) => number,
): RepairShopInfo {
  let nearDist = Infinity;
  let rx = plot.x;
  let rz = plot.z;
  let alongX = 1;
  let alongZ = 0;

  for (const road of ROADS) {
    for (let i = 0; i < road.count; i++) {
      const d = Math.hypot(road.x[i] - plot.x, road.z[i] - plot.z);
      if (d < nearDist) {
        nearDist = d;
        rx = road.x[i];
        rz = road.z[i];
        alongX = road.dx[i];
        alongZ = road.dz[i];
      }
    }
  }
  const alLen = Math.hypot(alongX, alongZ) || 1;
  alongX /= alLen;
  alongZ /= alLen;

  // Perpendicular vector pointing from the road into the plot.
  let awayX = -alongZ;
  let awayZ = alongX;
  if ((plot.x - rx) * awayX + (plot.z - rz) * awayZ < 0) {
    awayX = -awayX;
    awayZ = -awayZ;
  }

  // Push center slightly back away from nearby roads if the bay's road-side edge is tight.
  let cx = plot.x;
  let cz = plot.z;
  const wantClear = BAY_HALF_WIDTH + 3.2; // bay road-side edge + generous asphalt apron
  for (let iter = 0; iter < 6; iter++) {
    let minGap = Infinity;
    let pushX = 0;
    let pushZ = 0;
    for (const road of ROADS) {
      for (let i = 0; i < road.count; i++) {
        const dx = cx - road.x[i];
        const dz = cz - road.z[i];
        const d = Math.hypot(dx, dz);
        const gap = d - road.half;
        if (gap < minGap) {
          minGap = gap;
          if (d > 0.1) {
            pushX = dx / d;
            pushZ = dz / d;
          }
        }
      }
    }
    if (minGap >= wantClear) break;
    const step = Math.min(2.2, wantClear - minGap + 0.3);
    const nx = cx + pushX * step;
    const nz = cz + pushZ * step;
    // Stay inside the leveled plot pad.
    if (Math.abs(nx - plot.x) <= plot.hw - 5.5 && Math.abs(nz - plot.z) <= plot.hd - 5.5) {
      cx = nx;
      cz = nz;
    } else {
      break;
    }
  }

  const area = areaAt(plot.x, plot.z) ?? districtName(districtAt(plot.x, plot.z));
  const y = Math.max(
    plot.y,
    groundAt(cx, cz),
    groundAt(cx + alongX * 5, cz + alongZ * 5),
    groundAt(cx - alongX * 5, cz - alongZ * 5),
    groundAt(cx + awayX * 4, cz + awayZ * 4),
    groundAt(cx - awayX * 4, cz - awayZ * 4),
  );
  return {
    name: `${area} Garage`,
    x: cx,
    y,
    z: cz,
    alongX,
    alongZ,
    awayX,
    awayZ,
    yaw: Math.atan2(alongX, -alongZ),
  };
}

function makeRepairSignTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 120;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#167a53";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = "#f2f5f2";
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);

  // Clean white cross emblem + centered REPAIR wordmark
  ctx.fillStyle = "#f2f5f2";
  ctx.fillRect(72, 46, 56, 28);
  ctx.fillRect(86, 32, 28, 56);

  ctx.fillStyle = "#ffffff";
  ctx.font = "800 66px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("REPAIR", 152, 64);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

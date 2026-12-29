import { desertMarkers, desertPlan } from "./places/desert-features";
import { paintDesert } from "./places/desert-map";
import { mountainMarkers, mountainPlan } from "./places/mountain-features";
import { paintMountain } from "./places/mountain-map";
import {
  CITY_NAME,
  DESERT_NAME,
  HIGHCREST_TUNNEL_CORRIDOR,
  MOUNTAIN_BOUNDS,
  MOUNTAIN_NAME,
  MOUTH_CITY,
  MOUTH_DESERT,
  PINE_RIDGE_GALLERY_CORRIDOR,
  desertHighway,
  highcrestTunnel,
  pineRidgeGallery,
  tunnel,
  type PlaceKind,
  type Route,
} from "./places/route";
import { DISTRICTS } from "./city/plan";
import { CITY_HALF, EDGES, HARBOUR, PARK, RIVER, type Rect } from "./city/layout";
import { CLIMB } from "./city/hill";
import { COAST, ROADS } from "./city/roads";
import type { FoundTunnel } from "./city/hidden-tunnels";
import { RACES, type RacePoint, type Races } from "./races";
import type { MapPoliceMarker } from "./police";
import type { MapRepairMarker } from "./repair-shops";
import type { MapRivalMarker } from "./rivals";
import type { MapJumpMarker, MapTrapMarker } from "./surprises";
import type { PropertyMapMarker } from "./showroom";

/**
 * The map: drawn once to an offscreen canvas for the city (or painted directly
 * for desert and mountains), then shown two ways — a heading-up minimap while
 * driving, and the full map on M.
 */

/** Worth finding, so they are on the map but never announced. */
const STUNTS = [
  ["Drawbridge", 0, 10],
  ["River jump", -200, 10],
  ["Loop", -482, 446],
] as const;

/** What the drawing covers, in metres: the coast, and as much sea as the minimap can show. */
const BASE = { x: -1450, z: -1920, size: 3600 };
/** The part of it the full map shows. */
const FULL = { x: -1140, z: -1570, size: 2750 };
const BASE_SCALE = 0.85; // pixels per metre
type Outline = readonly (readonly [number, number])[];
const COLORS = {
  land: "#222933",
  water: "#173752",
  street: "#495869",
  streetEdge: "#313c48",
  ring: "#7c93ab",
  ringEdge: "#3b4a5b",
  building: "#2e3846",
  green: "#244736",
  alpine: "#203d33",
  sand: "#857456",
  dirt: "#7e684c",
  yard: "#303944",
  race: "#ffb020",
  gate: "#2ee6d2",
  trap: "#60b8ff",
  repair: "#2cd689",
  taxi: "#ffd43b",
};

export class CityMap {
  private readonly miniEl: HTMLCanvasElement;
  private mini: CanvasRenderingContext2D;
  private readonly full: CanvasRenderingContext2D;
  private miniSize: number;
  private readonly fullSize: number;
  private zoom = 150;

  constructor(
    mini: HTMLCanvasElement,
    full: HTMLCanvasElement,
    readonly placeKind: PlaceKind = "city",
    readonly base?: HTMLCanvasElement,
    private readonly routes: readonly Route[] = [desertHighway],
  ) {
    this.miniEl = mini;
    this.miniSize = mini.clientWidth || 208;
    this.fullSize = 740;
    this.mini = fit(mini, this.miniSize);
    this.full = fit(full, this.fullSize);
  }

  /** Resizes the circular GPS backing canvas when viewport or orientation changes. */
  resize(): void {
    const next = this.miniEl.clientWidth;
    if (next > 0 && Math.abs(next - this.miniSize) >= 2) {
      this.miniSize = next;
      this.mini = fit(this.miniEl, this.miniSize);
    }
  }

  /** `yaw` 0 is north; positive turns east. */
  drawMini(
    x: number,
    z: number,
    yaw: number,
    speed: number,
    races?: Races,
    dashTarget: RacePoint | null = null,
    tunnels: readonly FoundTunnel[] = [],
    rivals: readonly MapRivalMarker[] = [],
    repairShops: readonly MapRepairMarker[] = [],
    damaged = false,
    police: readonly MapPoliceMarker[] = [],
    extraMarkers: readonly { x: number; z: number; color: string; pulse?: boolean }[] = [],
    properties: readonly PropertyMapMarker[] = [],
  ): void {
    const ctx = this.mini;
    const size = this.miniSize;
    const half = size / 2;
    const radius = half - 2;
    this.zoom += (155 + Math.min(speed, 60) * 1.75 - this.zoom) * 0.04;
    const scale = (half - 16) / this.zoom;

    ctx.clearRect(0, 0, size, size);
    ctx.save();
    // Circular GPS viewport clip
    ctx.beginPath();
    ctx.arc(half, half, radius, 0, Math.PI * 2);
    ctx.clip();

    ctx.fillStyle = this.placeKind === "city"
      ? COLORS.green
      : this.placeKind === "desert"
        ? COLORS.sand
        : COLORS.alpine;
    ctx.fillRect(0, 0, size, size);

    const centerY = half * 1.12;
    ctx.save();
    ctx.translate(half, centerY);
    ctx.rotate(-yaw);
    ctx.scale(scale, scale);
    ctx.translate(-x, -z);
    if (this.placeKind === "city" && this.base) {
      const pad = this.zoom * 1.85;
      const sx0 = Math.max(0, Math.floor((x - pad - BASE.x) * BASE_SCALE));
      const sy0 = Math.max(0, Math.floor((z - pad - BASE.z) * BASE_SCALE));
      const sx1 = Math.min(this.base.width, Math.ceil((x + pad - BASE.x) * BASE_SCALE));
      const sy1 = Math.min(this.base.height, Math.ceil((z + pad - BASE.z) * BASE_SCALE));
      const sw = sx1 - sx0;
      const sh = sy1 - sy0;
      if (sw > 0 && sh > 0) {
        ctx.drawImage(
          this.base,
          sx0, sy0, sw, sh,
          BASE.x + sx0 / BASE_SCALE, BASE.z + sy0 / BASE_SCALE, sw / BASE_SCALE, sh / BASE_SCALE,
        );
      }
      drawCityCorridors(ctx, this.routes);
      for (const t of tunnels) drawSecretTunnel(ctx, t.route);
    } else if (this.placeKind === "desert") {
      paintDesert(ctx, desertPlan.mesas ?? []);
      drawRouteLine(ctx, desertHighway, false);
      drawRouteLine(ctx, tunnel.slice(37), true);
    } else {
      paintMountain(ctx, mountainPlan.chalets);
      drawRouteLine(ctx, highcrestTunnel.slice(38), true);
      drawRouteLine(ctx, pineRidgeGallery.slice(19), true);
    }
    ctx.restore();

    const sin = Math.sin(-yaw);
    const cos = Math.cos(-yaw);
    const clampToCircle = (px: number, py: number, rim: number): [number, number, boolean] => {
      const rx = px - half;
      const ry = py - half;
      const dist = Math.hypot(rx, ry);
      if (dist <= rim) return [px, py, false];
      return [half + (rx / dist) * rim, half + (ry / dist) * rim, true];
    };
    const mark = (p: RacePoint, color: string, pinned: boolean, big = false) => {
      const dx = (p.x - x) * scale;
      const dz = (p.z - z) * scale;
      const rawX = half + dx * cos - dz * sin;
      const rawY = centerY + dx * sin + dz * cos;
      const [mx, my, off] = clampToCircle(rawX, rawY, radius - 18);
      if (off && !pinned) return;
      dot(ctx, mx, my, off ? 4 : big ? 6.5 : 5.5, color);
    };
    if (races?.phase === "roam") {
      for (const race of RACES) mark(race.start, COLORS.race, true);
      if (dashTarget) mark(dashTarget, COLORS.gate, true, true);
    } else {
      races?.current?.checkpoints.forEach((p, i) => {
        const next = races.collected.indexOf(false);
        if (!races.collected[i] && (races.current!.anyOrder || i <= next + 1)) mark(p, COLORS.gate, true, true);
      });
      for (const rival of rivals) mark(rival, rival.hex, true);
    }

    for (const shop of repairShops) {
      const dx = (shop.x - x) * scale;
      const dz = (shop.z - z) * scale;
      const rawX = half + dx * cos - dz * sin;
      const rawY = centerY + dx * sin + dz * cos;
      const [mx, my, off] = clampToCircle(rawX, rawY, radius - 18);
      if (off && !damaged) continue;
      repairBadge(ctx, mx, my, off ? 4.8 : 6);
    }

    for (const cop of police) {
      mark(cop, cop.flashBlue ? "#3b9eff" : "#ff3b47", true);
    }

    for (const m of extraMarkers) {
      mark(m, m.color, true, m.pulse);
    }

    for (const prop of properties) {
      const dx = (prop.x - x) * scale;
      const dz = (prop.z - z) * scale;
      const rawX = half + dx * cos - dz * sin;
      const rawY = centerY + dx * sin + dz * cos;
      const [mx, my, off] = clampToCircle(rawX, rawY, radius - 18);
      if (off && Math.hypot(prop.x - x, prop.z - z) > 420) continue;
      propertyBadge(ctx, mx, my, off ? 5 : 6.5, prop.kind, prop.owned);
    }

    if (this.placeKind === "desert") {
      for (const point of desertMarkers) mark(point, "#ffe1ad", false);
      mark(tunnel[tunnel.length - 1], COLORS.gate, false);
    } else if (this.placeKind === "mountain") {
      for (const point of mountainMarkers) mark(point, "#e6f0f4", false);
      mark(highcrestTunnel[highcrestTunnel.length - 1], COLORS.gate, false);
      mark(pineRidgeGallery[pineRidgeGallery.length - 1], COLORS.gate, false);
    } else {
      for (const r of this.routes) if (r.length) mark(r[0], COLORS.gate, false);
    }

    // Subtle radar vignette + outer compass ring bezel
    const vig = ctx.createRadialGradient(half, half, radius - 26, half, half, radius);
    vig.addColorStop(0, "rgba(10, 15, 22, 0)");
    vig.addColorStop(0.72, "rgba(10, 15, 22, 0.25)");
    vig.addColorStop(1, "rgba(10, 15, 22, 0.82)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, size, size);

    // Subtle compass ticks around the rim
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(-yaw);
    for (let deg = 0; deg < 360; deg += 15) {
      if (deg % 90 === 0) continue;
      const a = (deg * Math.PI) / 180;
      const inner = deg % 45 === 0 ? radius - 9 : radius - 6;
      ctx.beginPath();
      ctx.moveTo(Math.sin(a) * inner, -Math.cos(a) * inner);
      ctx.lineTo(Math.sin(a) * (radius - 2), -Math.cos(a) * (radius - 2));
      ctx.strokeStyle = deg % 45 === 0 ? "rgba(255,255,255,0.42)" : "rgba(255,255,255,0.18)";
      ctx.lineWidth = deg % 45 === 0 ? 1.5 : 1;
      ctx.stroke();
    }
    ctx.restore();

    // Player chevron with soft glow halo
    ctx.beginPath();
    ctx.arc(half, centerY, 13, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(46, 230, 210, 0.16)";
    ctx.fill();
    arrow(ctx, half, centerY, 0, 8.5);

    // Rotating N / E / S / W cardinal badges along the compass rim
    const cardinals: readonly [string, number, boolean][] = [
      ["N", 0, true],
      ["E", Math.PI / 2, false],
      ["S", Math.PI, false],
      ["W", -Math.PI / 2, false],
    ];
    const rimR = radius - 11;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const [letter, angle, isNorth] of cardinals) {
      const a = angle - yaw;
      const cx = half + Math.sin(a) * rimR;
      const cy = half - Math.cos(a) * rimR;
      ctx.beginPath();
      ctx.arc(cx, cy, isNorth ? 9.2 : 7.8, 0, Math.PI * 2);
      ctx.fillStyle = isNorth ? "#e5484d" : "rgba(14, 20, 28, 0.86)";
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = isNorth ? "rgba(255,255,255,0.75)" : "rgba(255,255,255,0.22)";
      ctx.stroke();
      ctx.font = isNorth ? "800 10px ui-sans-serif, system-ui, sans-serif" : "700 9.5px ui-sans-serif, system-ui, sans-serif";
      ctx.fillStyle = isNorth ? "#ffffff" : "#cfd8e3";
      ctx.fillText(letter, cx, cy + 0.5);
    }

    ctx.restore();
  }

  drawFull(
    x: number,
    z: number,
    yaw: number,
    races?: Races,
    traps: readonly MapTrapMarker[] = [],
    jumps: readonly MapJumpMarker[] = [],
    dashTarget: RacePoint | null = null,
    tunnels: readonly FoundTunnel[] = [],
    rivals: readonly MapRivalMarker[] = [],
    repairShops: readonly MapRepairMarker[] = [],
    police: readonly MapPoliceMarker[] = [],
    extraMarkers: readonly { x: number; z: number; color: string; label?: string }[] = [],
    properties: readonly PropertyMapMarker[] = [],
  ): void {
    const ctx = this.full;
    const size = this.fullSize;
    taken.length = 0;
    let bounds: { x: number; z: number; size: number };
    if (this.placeKind === "city") {
      const eastOut = x > FULL.x + FULL.size;
      const northOut = z < FULL.z;
      if (northOut) bounds = { x: -1140, z: -3680, size: 4650 };
      else if (eastOut) bounds = { x: FULL.x, z: FULL.z, size: 4420 };
      else bounds = { ...FULL };
    } else if (this.placeKind === "desert") {
      bounds = { x: MOUTH_DESERT - 260, z: -1590, size: 2930 };
    } else {
      const span = Math.max(MOUNTAIN_BOUNDS.x1 - MOUNTAIN_BOUNDS.x0, MOUNTAIN_BOUNDS.z1 - MOUNTAIN_BOUNDS.z0) + 220;
      const cx = (MOUNTAIN_BOUNDS.x0 + MOUNTAIN_BOUNDS.x1) / 2;
      const cz = (MOUNTAIN_BOUNDS.z0 + MOUNTAIN_BOUNDS.z1) / 2;
      bounds = { x: cx - span / 2, z: cz - span / 2, size: span };
    }
    const scale = size / bounds.size;
    ctx.fillStyle = this.placeKind === "city"
      ? COLORS.green
      : this.placeKind === "desert"
        ? COLORS.sand
        : COLORS.alpine;
    ctx.fillRect(0, 0, size, size);
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-bounds.x, -bounds.z);
    if (this.placeKind === "city" && this.base) {
      ctx.drawImage(this.base, BASE.x, BASE.z, BASE.size, BASE.size);
      drawCityCorridors(ctx, this.routes);
      for (const t of tunnels) drawSecretTunnel(ctx, t.route);
    } else if (this.placeKind === "desert") {
      paintDesert(ctx, desertPlan.mesas ?? []);
      drawRouteLine(ctx, desertHighway, false);
      drawRouteLine(ctx, tunnel.slice(37), true);
    } else {
      paintMountain(ctx, mountainPlan.chalets);
      drawRouteLine(ctx, highcrestTunnel.slice(38), true);
      drawRouteLine(ctx, pineRidgeGallery.slice(19), true);
    }
    ctx.restore();
    const to = (p: RacePoint): [number, number] => [(p.x - bounds.x) * scale, (p.z - bounds.z) * scale];
    ctx.font = "600 13px ui-sans-serif, system-ui, sans-serif";

    if (this.placeKind === "desert") {
      const [ex, ey] = to(tunnel[tunnel.length - 1]);
      ctx.textAlign = "left";
      dot(ctx, ex, ey, 5, COLORS.gate);
      label(ctx, "To " + CITY_NAME.toLowerCase(), ex + 8, ey - 12, "#ffffff");
      ctx.textAlign = "center";
      label(ctx, DESERT_NAME, size / 2, size * 0.16, "#ffffff");
      for (const point of desertMarkers) {
        const [mx, my] = to(point);
        ctx.textAlign = mx > size - 140 ? "right" : "center";
        label(ctx, point.name, mx, my - 10, "#ffffff");
      }
      const [px, py] = to({ x, z });
      arrow(ctx, px, py, yaw, 10);
      return;
    }

    if (this.placeKind === "mountain") {
      ctx.textAlign = "center";
      label(ctx, MOUNTAIN_NAME, size / 2, size * 0.08, "#ffffff");
      const [fx, fy] = to(highcrestTunnel[highcrestTunnel.length - 1]);
      dot(ctx, fx, fy, 5, COLORS.gate);
      label(ctx, `To ${CITY_NAME.toLowerCase()} (Freeway)`, fx, fy - 12, "#ffffff");
      const [gx, gy] = to(pineRidgeGallery[pineRidgeGallery.length - 1]);
      dot(ctx, gx, gy, 5, COLORS.gate);
      label(ctx, `To ${CITY_NAME.toLowerCase()} (Pass)`, gx + 10, gy - 12, "#ffffff");
      for (const point of mountainMarkers) {
        const [mx, my] = to(point);
        ctx.textAlign = mx > size - 130 ? "right" : "center";
        label(ctx, point.name, mx, my - 10, "#ffffff");
      }
      const [px, py] = to({ x, z });
      arrow(ctx, px, py, yaw, 10);
      return;
    }

    // City exits to other places.
    const exitLabels = [
      { route: this.routes[0], text: "To " + DESERT_NAME, align: "center" as CanvasTextAlign },
      { route: this.routes[1], text: `To ${MOUNTAIN_NAME} (Freeway)`, align: "right" as CanvasTextAlign },
      { route: this.routes[2], text: `To ${MOUNTAIN_NAME} (Pass)`, align: "center" as CanvasTextAlign },
    ];
    for (const item of exitLabels) {
      if (!item.route?.length) continue;
      const [ex, ey] = to(item.route[0]);
      ctx.textAlign = item.align;
      dot(ctx, ex, ey, 5, COLORS.gate);
      label(ctx, item.text, ex + (item.align === "right" ? -8 : 0), ey - 12, "#ffffff");
    }
    if (bounds.size !== FULL.size) {
      ctx.textAlign = "center";
      if (x > FULL.x + FULL.size) {
        const [tx, ty] = to({ x: MOUTH_CITY, z: tunnel[0].z });
        dot(ctx, tx, ty, 5, COLORS.gate);
        label(ctx, "Redrock Tunnel", tx, ty - 12, "#ffffff");
      }
      if (z < FULL.z) {
        const [hx, hy] = to(highcrestTunnel[0]);
        dot(ctx, hx, hy, 5, COLORS.gate);
        label(ctx, HIGHCREST_TUNNEL_CORRIDOR.name, hx, hy - 12, "#ffffff");
        const [px2, py2] = to(pineRidgeGallery[0]);
        dot(ctx, px2, py2, 5, COLORS.gate);
        label(ctx, PINE_RIDGE_GALLERY_CORRIDOR.name, px2, py2 - 12, "#ffffff");
      }
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "600 13px ui-sans-serif, system-ui, sans-serif";
    for (const { name, label: [lx, lz] } of DISTRICTS) {
      const [mx, my] = to({ x: lx, z: lz });
      label(ctx, name, mx, my, "#ffffff");
    }

    ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
    for (const [name, sx, sz] of STUNTS) {
      const [mx, my] = to({ x: sx, z: sz });
      diamond(ctx, mx, my, 5);
      label(ctx, name, mx, my - 13, "#ffffff");
    }
    for (const jump of jumps) {
      const [mx, my] = to(jump);
      if (!jump.onBaseMap) {
        diamond(ctx, mx, my, 5);
        label(ctx, jump.bestMetres ? `${jump.name} (${Math.round(jump.bestMetres)} m)` : jump.name, mx, my - 13, "#d8f5ec");
      } else if (jump.bestMetres) {
        label(ctx, `${Math.round(jump.bestMetres)} m`, mx, my + 13, "#d8f5ec");
      }
    }
    for (const trap of traps) {
      const [mx, my] = to(trap);
      dot(ctx, mx, my, 5, COLORS.trap);
      const side = mx > size - 90 ? "right" : mx < 90 ? "left" : trap.x > 0 && trap.z < -200 ? "left" : trap.z === 70 ? "right" : "center";
      ctx.textAlign = side;
      const lx = side === "right" ? mx - 10 : side === "left" ? mx + 10 : mx;
      const ly = side === "center" ? my + 15 : my;
      label(ctx, trap.bestKmh ? `${trap.bestKmh} km/h` : trap.name, lx, ly, "#b9e0ff");
    }
    ctx.textAlign = "center";
    for (const tunnel of tunnels) {
      const mid = tunnel.route[Math.floor(tunnel.route.length / 2)];
      const [mx, my] = to(mid);
      label(ctx, tunnel.name, mx, my - 10, "#9df2e6");
    }
    for (const shop of repairShops) {
      const [mx, my] = to(shop);
      repairBadge(ctx, mx, my, 7);
      const side = mx > size - 90 ? "right" : mx < 90 ? "left" : "center";
      ctx.textAlign = side;
      const lx = side === "right" ? mx - 12 : side === "left" ? mx + 12 : mx;
      const ly = side === "center" ? my - 14 : my;
      label(ctx, "Repair", lx, ly, "#8ef0bf");
    }
    for (const prop of properties) {
      const [mx, my] = to(prop);
      propertyBadge(ctx, mx, my, 7.5, prop.kind, prop.owned);
      ctx.textAlign = prop.kind === "showroom" ? "left" : "right";
      const lx = prop.kind === "showroom" ? mx + 12 : mx - 12;
      label(ctx, prop.label, lx, my, prop.kind === "showroom" ? "#8bf8ec" : prop.owned ? "#8ef0bf" : "#ffd488");
    }
    ctx.textAlign = "center";
    if (races?.phase === "roam") {
      for (const race of RACES) {
        const [mx, my] = to(race.start);
        dot(ctx, mx, my, 7, COLORS.race);
        ctx.textAlign = mx > size - 90 ? "right" : "center";
        label(ctx, race.name, mx > size - 90 ? mx - 12 : mx, mx > size - 90 ? my : my + 17, "#ffd488");
      }
      if (dashTarget) {
        const [mx, my] = to(dashTarget);
        dot(ctx, mx, my, 7, COLORS.gate);
        ctx.textAlign = "center";
        label(ctx, "Street dash", mx, my - 15, "#a6f5e8");
      }
    } else {
      races?.current?.checkpoints.forEach((p, i) => {
        if (races.collected[i]) return;
        const [mx, my] = to(p);
        dot(ctx, mx, my, 7, COLORS.gate);
      });
      for (const rival of rivals) {
        const [mx, my] = to(rival);
        dot(ctx, mx, my, 6, rival.hex);
      }
    }
    for (const cop of police) {
      const [mx, my] = to(cop);
      dot(ctx, mx, my, 6.5, cop.flashBlue ? "#3b9eff" : "#ff3b47");
    }
    for (const m of extraMarkers) {
      const [mx, my] = to(m);
      dot(ctx, mx, my, 7, m.color);
      if (m.label) {
        ctx.textAlign = "center";
        label(ctx, m.label, mx, my - 14, "#ffe98a");
      }
    }
    const [px, py] = to({ x, z });
    arrow(ctx, px, py, yaw, 10);
    drawCompassRose(ctx, size - 40, 40);
  }
}

function drawCompassRose(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.arc(0, 0, 24, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(14, 20, 28, 0.82)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, -15);
  ctx.lineTo(4.5, 0);
  ctx.lineTo(-4.5, 0);
  ctx.closePath();
  ctx.fillStyle = "#e5484d";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0, 15);
  ctx.lineTo(4.5, 0);
  ctx.lineTo(-4.5, 0);
  ctx.closePath();
  ctx.fillStyle = "#8fa0b2";
  ctx.fill();
  ctx.font = "800 10px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  ctx.fillText("N", 0, -18.5);
  ctx.restore();
}

function drawRouteLine(ctx: CanvasRenderingContext2D, line: Route, dashed: boolean): void {
  ctx.save();
  ctx.lineWidth = 14;
  ctx.lineJoin = "round";
  ctx.strokeStyle = dashed ? COLORS.gate : COLORS.ring;
  if (dashed) ctx.setLineDash([18, 8]);
  ctx.beginPath();
  for (const { x, z } of line) ctx.lineTo(x, z);
  ctx.stroke();
  ctx.restore();
}

function drawSecretTunnel(ctx: CanvasRenderingContext2D, line: Route): void {
  ctx.save();
  ctx.lineWidth = 10;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = COLORS.gate;
  ctx.setLineDash([12, 8]);
  ctx.beginPath();
  for (const { x, z } of line) ctx.lineTo(x, z);
  ctx.stroke();
  ctx.restore();
}

function drawCityCorridors(ctx: CanvasRenderingContext2D, routes: readonly Route[]): void {
  for (const route of routes) drawRouteLine(ctx, route, false);
  drawRouteLine(ctx, tunnel.slice(0, 39), true);
  drawRouteLine(ctx, highcrestTunnel.slice(0, 39), true);
  drawRouteLine(ctx, pineRidgeGallery.slice(0, 20), true);
}

export function* drawCityBase(footprints: Rect[], lawns: Rect[], houses: readonly Outline[], placed: readonly Outline[]): Generator<void, HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.round(BASE.size * BASE_SCALE);
  const ctx = canvas.getContext("2d")!;
  const w = CITY_HALF;
  ctx.scale(BASE_SCALE, BASE_SCALE);
  ctx.translate(-BASE.x, -BASE.z);
  const trace = (points: Outline) => {
    ctx.beginPath();
    points.forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
    ctx.closePath();
  };
  ctx.fillStyle = COLORS.water;
  ctx.fillRect(BASE.x, BASE.z, BASE.size, BASE.size);
  // Subtle coastal water shelf contour before land.
  ctx.save();
  trace(COAST);
  ctx.strokeStyle = "#1e4566";
  ctx.lineWidth = 42;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.clip();
  ctx.fillStyle = COLORS.green;
  ctx.fillRect(BASE.x, BASE.z, BASE.size, BASE.size);
  // Organic blended urban fabric spanning the city core + outer neighborhoods (no harsh pasted square).
  ctx.fillStyle = COLORS.land;
  const urbanBlobs: readonly [number, number, number, number][] = [
    [0, -240, 590, 420],      // Downtown, Old Town, Eastside + Spire edge
    [-20, 260, 540, 320],     // Riverside, Harbour, Hill Park approach
    [220, -680, 380, 240],    // Spire District
    [-460, -640, 250, 190],   // Birch Hollow & North Beach
    [760, -400, 310, 240],    // Kingswood
    [720, -100, 240, 190],    // Eastbank Works
    [1090, 340, 210, 165],    // Port Mason
  ];
  for (const [bx, bz, rx, ry] of urbanBlobs) {
    ctx.beginPath();
    ctx.ellipse(bx, bz, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = COLORS.sand;
  ctx.lineWidth = 50;
  ctx.stroke();
  ctx.restore();
  yield;
  const rect = (r: Rect, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
  };
  for (const lawn of lawns) rect(lawn, COLORS.green);
  rect(PARK, COLORS.green);
  rect(HARBOUR, COLORS.yard);
  rect({ x0: -w - 6, x1: BASE.x + BASE.size, z0: RIVER.z0, z1: RIVER.z1 }, COLORS.water);
  for (const [i, f] of footprints.entries()) {
    rect(f, COLORS.building);
    if (i % 128 === 127) yield;
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Outer curved roads first.
  for (const road of ROADS) {
    if (road.inCity) continue;
    ctx.beginPath();
    for (let i = 0; i < road.count; i++) ctx.lineTo(road.x[i], road.z[i]);
    if (road.kind !== "dirt") {
      ctx.lineWidth = road.half * 2 + 4;
      ctx.strokeStyle = road.kind === "highway" ? COLORS.ringEdge : COLORS.streetEdge;
      ctx.stroke();
    }
    ctx.lineWidth = road.half * 2;
    ctx.strokeStyle = { highway: COLORS.ring, street: COLORS.street, dirt: COLORS.dirt }[road.kind];
    ctx.stroke();
    yield;
  }
  ctx.fillStyle = COLORS.building;
  for (const [i, house] of houses.entries()) {
    trace(house);
    ctx.fill();
    if (i % 128 === 127) yield;
  }
  // City street grid (with softer ring styling so it integrates into outer arterials).
  for (const [i, e] of EDGES.entries()) {
    if (i % 128 === 127) yield;
    const half = e.width / 2;
    const pad = 2.2;
    rect(
      e.axis === "x"
        ? { x0: e.a.x - half - pad, x1: e.b.x + half + pad, z0: e.a.z - half - pad, z1: e.a.z + half + pad }
        : { x0: e.a.x - half - pad, x1: e.a.x + half + pad, z0: e.a.z - half - pad, z1: e.b.z + half + pad },
      e.width > 20 ? COLORS.ringEdge : COLORS.streetEdge,
    );
  }
  for (const [i, e] of EDGES.entries()) {
    if (i % 128 === 127) yield;
    const half = e.width / 2;
    rect(
      e.axis === "x"
        ? { x0: e.a.x - half, x1: e.b.x + half, z0: e.a.z - half, z1: e.a.z + half }
        : { x0: e.a.x - half, x1: e.a.x + half, z0: e.a.z - half, z1: e.b.z + half },
      e.width > 20 ? COLORS.ring : COLORS.street,
    );
  }
  // Diagonal in-city avenues drawn on top so they slice visibly across the grid!
  for (const road of ROADS) {
    if (!road.inCity) continue;
    ctx.beginPath();
    for (let i = 0; i < road.count; i++) ctx.lineTo(road.x[i], road.z[i]);
    ctx.lineWidth = road.half * 2 + 3.5;
    ctx.strokeStyle = COLORS.streetEdge;
    ctx.stroke();
    ctx.lineWidth = road.half * 2;
    ctx.strokeStyle = "#62768c";
    ctx.stroke();
  }
  ctx.strokeStyle = COLORS.dirt;
  ctx.lineWidth = 9;
  ctx.lineJoin = "round";
  ctx.beginPath();
  CLIMB.forEach((p, i) => (i ? ctx.lineTo(p.x, p.z) : ctx.moveTo(p.x, p.z)));
  ctx.stroke();
  ctx.fillStyle = COLORS.building;
  for (const house of placed) {
    trace(house);
    ctx.fill();
  }
  return canvas;
}

function fit(canvas: HTMLCanvasElement, size: number): CanvasRenderingContext2D {
  const dpr = Math.min(devicePixelRatio, 2);
  const pixels = Math.round(size * dpr);
  if (canvas.width !== pixels || canvas.height !== pixels) canvas.width = canvas.height = pixels;
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(16, 20, 24, 0.85)";
  ctx.stroke();
}

function repairBadge(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x - r, y - r, r * 2, r * 2, 3);
  ctx.fillStyle = COLORS.repair;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(16, 20, 24, 0.88)";
  ctx.stroke();
  const arm = r * 0.56;
  const thick = Math.max(1.8, r * 0.3);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x - arm, y - thick / 2, arm * 2, thick);
  ctx.fillRect(x - thick / 2, y - arm, thick, arm * 2);
}

function propertyBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  kind: "showroom" | "garage",
  owned: boolean,
): void {
  ctx.beginPath();
  ctx.roundRect(x - r, y - r, r * 2, r * 2, 3.5);
  ctx.fillStyle = kind === "showroom" ? "#16c7b7" : owned ? "#2cd689" : "#ffb020";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(14, 18, 24, 0.92)";
  ctx.stroke();
  ctx.fillStyle = "#0e151b";
  ctx.font = `900 ${Math.max(8, Math.round(r * 1.25))}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(kind === "showroom" ? "S" : "G", x, y + 0.5);
}

function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(16, 20, 24, 0.85)";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.fill();
}

function arrow(ctx: CanvasRenderingContext2D, x: number, y: number, yaw: number, size: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(yaw);
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.lineTo(size * 0.72, size * 0.8);
  ctx.lineTo(0, size * 0.42);
  ctx.lineTo(-size * 0.72, size * 0.8);
  ctx.closePath();
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "rgba(16, 20, 24, 0.9)";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

/** Where words already sit on the map being drawn. */
const taken: { x0: number; y0: number; x1: number; y1: number }[] = [];

/** Writes a name, moving it up or down a little if another is in the way. */
function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  const w = ctx.measureText(text).width;
  const left = ctx.textAlign === "right" ? x - w : ctx.textAlign === "left" ? x : x - w / 2;
  const top = ctx.textBaseline === "middle" ? y - 7 : y - 11;
  const at = (dy: number) => ({ x0: left - 3, y0: top + dy, x1: left + w + 3, y1: top + dy + 14 });
  const free = (dy: number) => {
    const b = at(dy);
    return taken.every((t) => b.x1 < t.x0 || b.x0 > t.x1 || b.y1 < t.y0 || b.y0 > t.y1);
  };
  const shift = [0, -9, 9, -16, 16, -26, 26, -34, 34, -44, 44].find(free) ?? 0;
  taken.push(at(shift));
  y += shift;
  ctx.lineWidth = 4;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(20, 25, 29, 0.85)";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

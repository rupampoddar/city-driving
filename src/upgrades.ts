import type { CarId } from "./cars";
import type { Tuning } from "./tuning";

/**
 * Per-car paint resprays and 3-stage performance upgrades managed inside
 * the player's Private Garage.
 *
 * All upgrades sit at level 0 by default so stock car physics (including the
 * Hatchback handling baseline) stay completely untouched until upgraded.
 */

const STORAGE_KEY = "city-driving.upgrades.v1";

export type UpgradeKind = "engine" | "grip" | "steering";

export interface CarUpgrades {
  paint: number | null;
  engine: number; // 0..3
  grip: number; // 0..3
  steering: number; // 0..3
}

export interface PaintOption {
  readonly name: string;
  readonly hex: number | null;
  readonly css: string;
  readonly price: number;
}

export const PAINT_OPTIONS: readonly PaintOption[] = [
  { name: "Factory", hex: null, css: "linear-gradient(135deg, #6b7684, #c5d0dc)", price: 0 },
  { name: "Rosso Red", hex: 0xd6242c, css: "#d6242c", price: 150 },
  { name: "Cobalt Blue", hex: 0x1f5fd6, css: "#1f5fd6", price: 150 },
  { name: "Racing Green", hex: 0x177c58, css: "#177c58", price: 150 },
  { name: "Sunburst Gold", hex: 0xe8a020, css: "#e8a020", price: 150 },
  { name: "Pearl White", hex: 0xedf2f6, css: "#edf2f6", price: 150 },
  { name: "Obsidian", hex: 0x242a34, css: "#242a34", price: 150 },
  { name: "Sunset Orange", hex: 0xe65f24, css: "#e65f24", price: 150 },
  { name: "Electric Cyan", hex: 0x18c4ba, css: "#18c4ba", price: 150 },
];

export const UPGRADE_META: Record<
  UpgradeKind,
  { readonly label: string; readonly detail: string; readonly prices: readonly [number, number, number] }
> = {
  engine: {
    label: "Engine Tune",
    detail: "+8% torque & higher top speed per stage",
    prices: [400, 900, 1600],
  },
  grip: {
    label: "Tyres & Brakes",
    detail: "+7% corner grip & braking force per stage",
    prices: [350, 800, 1400],
  },
  steering: {
    label: "Steering Kit",
    detail: "+14% steering responsiveness & high-speed stability",
    prices: [300, 700, 1200],
  },
};

export const MAX_UPGRADE_STAGE = 3;

export class UpgradeStore {
  private readonly data: Partial<Record<CarId, CarUpgrades>> = load();

  of(id: CarId): CarUpgrades {
    return this.data[id] ?? { paint: null, engine: 0, grip: 0, steering: 0 };
  }

  setPaint(id: CarId, hex: number | null): void {
    const entry = { ...this.of(id), paint: hex };
    this.data[id] = entry;
    save(this.data);
  }

  nextPrice(id: CarId, kind: UpgradeKind): number | null {
    const stage = this.of(id)[kind];
    if (stage >= MAX_UPGRADE_STAGE) return null;
    return UPGRADE_META[kind].prices[stage];
  }

  upgrade(id: CarId, kind: UpgradeKind): number {
    const cur = this.of(id);
    const next = Math.min(MAX_UPGRADE_STAGE, cur[kind] + 1);
    this.data[id] = { ...cur, [kind]: next };
    save(this.data);
    return next;
  }

  /** Returns a derived Tuning with this car's installed stages applied. */
  applyTo(id: CarId, base: Tuning): Tuning {
    const u = this.of(id);
    if (u.engine === 0 && u.grip === 0 && u.steering === 0) return base;
    return {
      ...base,
      peakTorque: base.peakTorque * (1 + u.engine * 0.08),
      drag: base.drag * (1 - u.engine * 0.045),
      gripFront: base.gripFront * (1 + u.grip * 0.07),
      gripRear: base.gripRear * (1 + u.grip * 0.07),
      brakeForce: base.brakeForce * (1 + u.grip * 0.08),
      corneringG: base.corneringG * (1 + u.grip * 0.06 + u.steering * 0.04),
      steerRate: base.steerRate * (1 + u.steering * 0.14),
      latGain: base.latGain * (1 + u.steering * 0.08),
      stability: base.stability * (1 + u.steering * 0.08),
    };
  }
}

function load(): Partial<Record<CarId, CarUpgrades>> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    const out: Partial<Record<CarId, CarUpgrades>> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!v || typeof v !== "object") continue;
      const o = v as Partial<CarUpgrades>;
      out[k as CarId] = {
        paint: typeof o.paint === "number" ? o.paint : null,
        engine: clampStage(o.engine),
        grip: clampStage(o.grip),
        steering: clampStage(o.steering),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function clampStage(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.min(MAX_UPGRADE_STAGE, Math.round(n))) : 0;
}

function save(data: Partial<Record<CarId, CarUpgrades>>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage errors in private mode.
  }
}

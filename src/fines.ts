import type * as THREE from "three";
import { NODES, type Node } from "./city/layout";
import type { Traffic } from "./city/traffic";

/**
 * Light traffic fines for free driving (paused during races).
 *
 * Keeps a running session tab and a persisted lifetime total rather than a
 * punishing wallet lock, while also tracking recent infraction heat for the
 * upcoming police step.
 */

export type FineKind = "car" | "redLight" | "prop" | "pedestrian";

export interface FineEvent {
  readonly kind: FineKind;
  readonly label: string;
  readonly amount: number;
  readonly sessionTotal: number;
  readonly lifetimeTotal: number;
}

const STORAGE_KEY = "city-driving.fines.v1";

const AMOUNTS: Record<FineKind, number> = {
  car: 150,
  redLight: 100,
  prop: 50,
  pedestrian: 75,
};

const LABELS: Record<FineKind, string> = {
  car: "Hit a car",
  redLight: "Ran a red light",
  prop: "Property damage",
  pedestrian: "Reckless driving",
};

const COOLDOWNS: Record<FineKind, number> = {
  car: 2.5,
  redLight: 2.5,
  prop: 2.2,
  pedestrian: 2.8,
};

const SIGNAL_NODES: readonly Node[] = NODES.filter((n) => n.signal);
const NODE_RED_COOLDOWN = 8;
const RED_LIGHT_MIN_SPEED = 5.0; // m/s (~18 km/h)
const RED_LIGHT_ALIGN = 0.72;

export class Fines {
  sessionTotal = 0;
  sessionCount = 0;
  lifetimeTotal: number;
  /** Decaying recent fine pressure (hook for Step 13 police). */
  heat = 0;
  readonly counts: Record<FineKind, number> = {
    car: 0,
    redLight: 0,
    prop: 0,
    pedestrian: 0,
  };

  onFine?: (event: FineEvent) => void;

  private readonly lastByKind: Record<FineKind, number> = {
    car: -10,
    redLight: -10,
    prop: -10,
    pedestrian: -10,
  };
  private readonly nodeCooldown = new Map<number, number>();
  private insideSignalId: number | null = null;

  constructor() {
    this.lifetimeTotal = Number(readStorage(STORAGE_KEY)) || 0;
  }

  /** Clears transient intersection state after teleports or race starts. */
  resetTransient(): void {
    this.insideSignalId = null;
  }

  /** Resets the current session's tab (for dev/tests). */
  resetSession(): void {
    this.sessionTotal = 0;
    this.sessionCount = 0;
    this.heat = 0;
    this.counts.car = 0;
    this.counts.redLight = 0;
    this.counts.prop = 0;
    this.counts.pedestrian = 0;
    this.lastByKind.car = -10;
    this.lastByKind.redLight = -10;
    this.lastByKind.prop = -10;
    this.lastByKind.pedestrian = -10;
    this.nodeCooldown.clear();
    this.insideSignalId = null;
  }

  step(
    dt: number,
    now: number,
    roaming: boolean,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    wheelsOnGround: number,
    inHiddenTunnel: boolean,
    traffic: Traffic | undefined,
    carHits: number,
    propHits: number,
    pedestrianDodges: number,
  ): void {
    this.heat = Math.max(0, this.heat - dt * 18);
    if (!roaming) {
      this.insideSignalId = null;
      return;
    }

    if (carHits > 0) this.issue("car", now);
    if (propHits > 0) this.issue("prop", now);
    if (pedestrianDodges > 0) this.issue("pedestrian", now);

    if (traffic && !inHiddenTunnel && wheelsOnGround > 0) {
      this.checkRedLight(now, pos, vel, traffic);
    } else if (inHiddenTunnel) {
      this.insideSignalId = null;
    }
  }

  /** Records one fine if its cooldown has elapsed. */
  issue(kind: FineKind, now: number): boolean {
    if (now - this.lastByKind[kind] < COOLDOWNS[kind]) return false;
    this.lastByKind[kind] = now;
    const amount = AMOUNTS[kind];
    this.sessionTotal += amount;
    this.sessionCount++;
    this.lifetimeTotal += amount;
    this.counts[kind]++;
    this.heat = Math.min(1000, this.heat + amount);
    writeStorage(STORAGE_KEY, String(this.lifetimeTotal));
    this.onFine?.({
      kind,
      label: LABELS[kind],
      amount,
      sessionTotal: this.sessionTotal,
      lifetimeTotal: this.lifetimeTotal,
    });
    return true;
  }

  private checkRedLight(
    now: number,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    traffic: Traffic,
  ): void {
    // Check if still inside the last junction's slightly wider hysteresis box.
    if (this.insideSignalId !== null) {
      const current = SIGNAL_NODES.find((n) => n.id === this.insideSignalId);
      if (current && Math.abs(pos.x - current.x) < current.hx + 1.0 && Math.abs(pos.z - current.z) < current.hz + 1.0) {
        return;
      }
      this.insideSignalId = null;
    }

    // Check if newly entering any signalized junction box.
    for (const node of SIGNAL_NODES) {
      const dx = Math.abs(pos.x - node.x);
      const dz = Math.abs(pos.z - node.z);
      if (dx >= node.hx - 1.2 || dz >= node.hz - 1.2) continue;

      this.insideSignalId = node.id;
      const speed = Math.hypot(vel.x, vel.z);
      if (speed < RED_LIGHT_MIN_SPEED) return;

      const absX = Math.abs(vel.x);
      const absZ = Math.abs(vel.z);
      const axis: "x" | "z" = absX >= absZ ? "x" : "z";
      const align = (axis === "x" ? absX : absZ) / speed;
      if (align < RED_LIGHT_ALIGN) return;

      if (traffic.phase(node, axis) !== "red") return;
      const lastNode = this.nodeCooldown.get(node.id) ?? -100;
      if (now - lastNode < NODE_RED_COOLDOWN) return;

      this.nodeCooldown.set(node.id, now);
      this.issue("redLight", now);
      return;
    }
  }
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

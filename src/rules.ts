import type * as THREE from "three";
import { EDGES, NODES, clamp, type Node } from "./city/layout";
import type { Traffic } from "./city/traffic";

/**
 * Game modes (Chill default vs City Rules) and traffic-rule adherence rewards.
 *
 * - Chill (default): no fines, no police, no car damage; you still earn cash
 *   from obeying traffic rules, taxi jobs, races, jumps and discoveries.
 * - City Rules: full fines, police chases, car damage and repair bays.
 */

export type GameMode = "chill" | "rules";

const MODE_KEY = "city-driving.mode.v1";
const SIGNAL_NODES: readonly Node[] = NODES.filter((n) => n.signal);

export function loadGameMode(): GameMode {
  try {
    return localStorage.getItem(MODE_KEY) === "rules" ? "rules" : "chill";
  } catch {
    return "chill";
  }
}

export function persistGameMode(mode: GameMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // Ignore storage errors.
  }
}

export interface RuleReward {
  readonly amount: number;
  readonly label: string;
}

export class TrafficRuleTracker {
  private safeCruiseTimer = 0;
  private laneTimer = 0;
  private waitingNode: { node: Node; axis: "x" | "z"; waited: number } | null = null;
  private readonly nodeRewardCooldown = new Map<number, number>();
  private lastRewardAt = -10;

  /** Counts earned this session (for tests / stats). */
  redLightStops = 0;
  safeCruises = 0;
  laneBonuses = 0;

  onReward?: (reward: RuleReward) => void;

  reset(): void {
    this.safeCruiseTimer = 0;
    this.laneTimer = 0;
    this.waitingNode = null;
  }

  /** Breaks active clean-rule timers on collisions or rule infractions. */
  onInfraction(): void {
    this.safeCruiseTimer = 0;
    this.laneTimer = 0;
    this.waitingNode = null;
  }

  step(
    dt: number,
    now: number,
    roaming: boolean,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    heading: THREE.Vector3,
    wheelsOnGround: number,
    roadDistance: number,
    roadHalf: number,
    inHiddenTunnel: boolean,
    traffic: Traffic | undefined,
  ): void {
    if (!roaming || inHiddenTunnel || wheelsOnGround < 3) {
      this.waitingNode = null;
      return;
    }

    const speed = Math.hypot(vel.x, vel.z);
    const onRoad = roadDistance <= roadHalf + 1.4;

    // 1. Red-light stop & green-light go (+$25)
    if (traffic) {
      this.stepRedLightStop(dt, now, pos, heading, speed, traffic);
    }

    // 2. Safe cruising within city speed limit (18–65 km/h on-road for 18 s → +$20)
    if (onRoad && speed >= 5.0 && speed <= 18.2) {
      this.safeCruiseTimer += dt;
      if (this.safeCruiseTimer >= 18) {
        this.safeCruiseTimer = 0;
        if (now - this.lastRewardAt >= 3) {
          this.lastRewardAt = now;
          this.safeCruises++;
          this.onReward?.({ amount: 20, label: "Safe cruising" });
        }
      }
    } else if (speed > 21.5 || !onRoad) {
      this.safeCruiseTimer = Math.max(0, this.safeCruiseTimer - dt * 2.5);
    }

    // 3. Right-hand lane discipline on city grid streets (15 s → +$15)
    if (onRoad && speed >= 5.5 && speed <= 19.5 && this.inRightLane(pos, heading)) {
      this.laneTimer += dt;
      if (this.laneTimer >= 15) {
        this.laneTimer = 0;
        if (now - this.lastRewardAt >= 3.5) {
          this.lastRewardAt = now;
          this.laneBonuses++;
          this.onReward?.({ amount: 15, label: "Kept right lane" });
        }
      }
    } else if (speed > 5.5) {
      this.laneTimer = Math.max(0, this.laneTimer - dt * 1.8);
    }
  }

  private stepRedLightStop(
    dt: number,
    now: number,
    pos: THREE.Vector3,
    heading: THREE.Vector3,
    speed: number,
    traffic: Traffic,
  ): void {
    // If already waiting at a red light, check if it turned green or player left.
    if (this.waitingNode) {
      const { node, axis } = this.waitingNode;
      const dist = Math.hypot(pos.x - node.x, pos.z - node.z);
      if (dist > 34) {
        this.waitingNode = null;
        return;
      }
      const phase = traffic.phase(node, axis);
      if (phase === "green") {
        if (this.waitingNode.waited >= 0.7) {
          this.nodeRewardCooldown.set(node.id, now);
          this.lastRewardAt = now;
          this.redLightStops++;
          this.onReward?.({ amount: 25, label: "Obeyed red light" });
        }
        this.waitingNode = null;
        return;
      }
      // Still red: make sure player stays outside the junction box.
      const insideBox = Math.abs(pos.x - node.x) < node.hx - 0.8 && Math.abs(pos.z - node.z) < node.hz - 0.8;
      if (insideBox) {
        this.waitingNode = null;
        return;
      }
      if (speed < 2.6) {
        this.waitingNode.waited += dt;
      }
      return;
    }

    // Look for a red signal directly ahead of the player while stopped/slowing.
    if (speed > 3.2) return;
    const absHx = Math.abs(heading.x);
    const absHz = Math.abs(heading.z);
    const axis: "x" | "z" = absHx >= absHz ? "x" : "z";
    if ((axis === "x" ? absHx : absHz) < 0.7) return;

    for (const node of SIGNAL_NODES) {
      const last = this.nodeRewardCooldown.get(node.id) ?? -100;
      if (now - last < 25) continue;

      const dx = node.x - pos.x;
      const dz = node.z - pos.z;
      const ahead = dx * heading.x + dz * heading.z;
      const side = Math.abs(dx * -heading.z + dz * heading.x);
      const boxHalf = axis === "x" ? node.hx : node.hz;
      const crossHalf = axis === "x" ? node.hz : node.hx;

      // Stopped neatly at the stop line before the junction box (boxHalf + 1m .. boxHalf + 16m).
      if (ahead >= boxHalf + 0.5 && ahead <= boxHalf + 17 && side <= crossHalf + 1.5) {
        if (traffic.phase(node, axis) === "red") {
          this.waitingNode = { node, axis, waited: dt };
          return;
        }
      }
    }
  }

  private inRightLane(pos: THREE.Vector3, heading: THREE.Vector3): boolean {
    let bestDist = Infinity;
    let bestEdge = null as (typeof EDGES)[number] | null;
    for (const edge of EDGES) {
      const px = edge.axis === "x" ? clamp(pos.x, edge.a.x, edge.b.x) : edge.a.x;
      const pz = edge.axis === "z" ? clamp(pos.z, edge.a.z, edge.b.z) : edge.a.z;
      const d = Math.hypot(pos.x - px, pos.z - pz);
      if (d < bestDist) {
        bestDist = d;
        bestEdge = edge;
      }
    }
    if (!bestEdge || bestDist > bestEdge.width * 0.5) return false;
    // Aligned with street axis?
    const aligned = bestEdge.axis === "x" ? Math.abs(heading.x) > 0.85 : Math.abs(heading.z) > 0.85;
    if (!aligned) return false;
    // Right-hand side vector for heading (hx, hz) in XZ plane (+X east, +Z south) is (-hz, hx).
    const centerDx = pos.x - (bestEdge.axis === "x" ? pos.x : bestEdge.a.x);
    const centerDz = pos.z - (bestEdge.axis === "z" ? pos.z : bestEdge.a.z);
    const rightOffset = centerDx * -heading.z + centerDz * heading.x;
    return rightOffset >= 0.8 && rightOffset <= bestEdge.width * 0.5;
  }
}

import * as THREE from "three";

/**
 * Lightweight free-roam Stunt & Drift Combo tracker (0 draw calls, pure math).
 *
 * Chains Drifts, Near Misses, Big Air jumps and High-Speed highway runs within
 * a 5.5 s combo window (up to x5 multiplier) and pays out cash when settled.
 * Hard collisions break an unsettled combo.
 */

export interface StuntHudState {
  readonly label: string;
  readonly points: number;
  readonly multiplier: number;
  readonly payout: number;
  readonly timeLeft: number; // 0..1 bar
}

export interface StuntPayout {
  readonly payout: number;
  readonly label: string;
  readonly multiplier: number;
}

const COMBO_WINDOW = 5.5;
const MAX_MULTIPLIER = 5;

export class StuntTracker {
  private points = 0;
  private multiplier = 1;
  private comboTimer = 0;
  private lastLabel = "";

  private driftSeconds = 0;
  private speedSeconds = 0;
  private nearMissCooldown = 0;
  private lastNearMissAt = -10;
  totalBanked = 0;

  onBank?: (result: StuntPayout) => void;
  onBreak?: () => void;

  step(
    dt: number,
    now: number,
    roaming: boolean,
    speed: number,
    sideslip: number,
    wheelsOnGround: number,
    nearestTrafficDist: number,
    tyreSlip = 0,
  ): void {
    if (!roaming) {
      this.reset();
      return;
    }

    if (this.nearMissCooldown > 0) this.nearMissCooldown -= dt;

    // 1. Sustained drift detection
    const sliding =
      wheelsOnGround >= 2 &&
      speed >= 7 &&
      (Math.abs(sideslip) >= 0.13 || (tyreSlip >= 0.38 && Math.abs(sideslip) >= 0.07));
    if (sliding) {
      this.driftSeconds += dt;
      if (this.driftSeconds >= 0.58) {
        this.driftSeconds = 0;
        this.addTrick("Drift", Math.round(35 + Math.min(45, speed * 1.1)));
      }
    } else {
      this.driftSeconds = Math.max(0, this.driftSeconds - dt * 0.75);
    }

    // 2. Near-miss past traffic at speed (>= 72 km/h)
    if (
      wheelsOnGround >= 2 &&
      speed >= 20 &&
      nearestTrafficDist > 0.1 &&
      nearestTrafficDist < 3.7 &&
      this.nearMissCooldown <= 0 &&
      now - this.lastNearMissAt > 1.5
    ) {
      this.lastNearMissAt = now;
      this.nearMissCooldown = 1.6;
      this.addTrick("Near miss", Math.round(30 + Math.min(40, (speed - 18) * 1.4)));
    }

    // 3. Clean high-speed highway run (>= 180 km/h)
    if (wheelsOnGround >= 2 && speed >= 50) {
      this.speedSeconds += dt;
      if (this.speedSeconds >= 4.0) {
        this.speedSeconds = 0;
        this.addTrick("High speed", 45);
      }
    } else {
      this.speedSeconds = 0;
    }

    // 4. Combo timer decay -> bank into cash!
    if (this.points > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        const payout = this.currentPayout();
        const mult = this.multiplier;
        const lbl = this.lastLabel || "Stunt combo";
        this.points = 0;
        this.multiplier = 1;
        this.comboTimer = 0;
        this.lastLabel = "";
        if (payout > 0) {
          this.totalBanked += payout;
          this.onBank?.({
            payout,
            label: mult > 1 ? `${lbl} ×${mult}` : lbl,
            multiplier: mult,
          });
        }
      }
    }
  }

  /** Called when landing a clean free-roam jump >= 14 m. */
  recordJump(metres: number): void {
    if (metres < 14) return;
    this.addTrick(`Air ${Math.round(metres)} m`, Math.round(45 + Math.min(90, metres * 2)));
  }

  /** Hard collision cancels an active unbanked stunt chain. */
  onCrash(jolt: number): void {
    if (jolt < 3.4 || this.points <= 0) return;
    this.reset();
    this.onBreak?.();
  }

  reset(): void {
    this.points = 0;
    this.multiplier = 1;
    this.comboTimer = 0;
    this.lastLabel = "";
    this.driftSeconds = 0;
    this.speedSeconds = 0;
  }

  hud(): StuntHudState | null {
    if (this.points <= 0 || this.comboTimer <= 0) return null;
    return {
      label: this.lastLabel,
      points: this.points,
      multiplier: this.multiplier,
      payout: this.currentPayout(),
      timeLeft: Math.max(0, Math.min(1, this.comboTimer / COMBO_WINDOW)),
    };
  }

  private addTrick(label: string, pts: number): void {
    if (this.points > 0) {
      this.multiplier = Math.min(MAX_MULTIPLIER, this.multiplier + 1);
    } else {
      this.multiplier = 1;
    }
    this.points += pts;
    this.lastLabel = label;
    this.comboTimer = COMBO_WINDOW;
  }

  private currentPayout(): number {
    return Math.min(350, Math.max(20, Math.round((this.points * this.multiplier) * 0.35)));
  }
}

/** Convenience helper to measure closest traffic distance from a position. */
export function nearestPointDistance(pos: THREE.Vector3, pts: readonly { x: number; z: number }[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pos.x, pts[i].z - pos.z);
    if (d < best) best = d;
  }
  return best;
}

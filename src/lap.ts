/**
 * Hot-lap state machine, timing, and ghost recording.
 *
 * The fixed physics step is the only place that decides anything — both because
 * it is deterministic (a scripted test and a played lap cannot diverge) and
 * because frame-rate-independent timing falls out for free. The render loop
 * reads the latest snapshot and paints the HUD; the menu/overlay reads it on
 * state changes.
 *
 * The track is a sequence of gates the car must cross in order; gate 0 is the
 * start/finish line, and a lap is "cross gate 0 → 1 → 2 → 3 → 0". A recording
 * samples position+rotation once per step, so a 60 s lap is 3600 samples —
 * about 90 KB as a Float32Array, well under any localStorage quota.
 */

import type * as THREE from "three";
import type { Track } from "./track";

export type RaceState = "idle" | "countdown" | "racing" | "finished";

export interface LapFrame {
  state: RaceState;
  countdownLeft: number;
  currentLapSeconds: number;
  lastLapSeconds: number;
  bestLapSeconds: number;
  gatesCrossed: number;
}

const COUNTDOWN_SECONDS = 3;
// v2: the circuit changed size, old lap times are not comparable.
const STORAGE_KEY = "driving-game.bestlap.v2";

export class LapTimer {
  private state: RaceState = "idle";
  private countdownLeft = 0;
  private currentLapSeconds = 0;
  private lastLapSeconds = 0;
  private bestLapSeconds = loadBest();

  private gatesCrossed = 0;

  private hasPrev = false;

  private recording: Float32Array | null = null;
  private recordingLength = 0;

  private frame: LapFrame = LapTimer.emptySnapshot();

  constructor(private readonly track: Track) {}

  /** Drop any in-progress lap and return to the menu. */
  reset(): void {
    this.state = "idle";
    this.countdownLeft = 0;
    this.currentLapSeconds = 0;
    this.lastLapSeconds = 0;
    this.gatesCrossed = 0;
    this.recording = null;
    this.recordingLength = 0;
    this.hasPrev = false;
    this.frame = LapTimer.emptySnapshot();
  }

  beginCountdown(): void {
    this.state = "countdown";
    this.countdownLeft = COUNTDOWN_SECONDS;
    this.currentLapSeconds = 0;
    this.lastLapSeconds = 0;
    this.gatesCrossed = 0;
    this.recording = null;
    this.recordingLength = 0;
    this.hasPrev = false;
    this.frame = this.buildSnapshot();
  }

  get snapshot(): LapFrame {
    return this.frame;
  }

  /**
   * Advance the race by `dt` seconds and check for a gate crossing at `pos`.
   * Caller passes the car's post-step position and the previous step's
   * post-step position.
   *
   * `onNewBest(samples)` fires when a lap completes faster than the stored
   * best — the caller should hand the samples to the ghost renderer.
   */
  step(
    dt: number,
    prevPos: THREE.Vector3 | null,
    pos: THREE.Vector3,
    rotation: THREE.Quaternion,
    onNewBest?: (samples: Float32Array) => void,
  ): void {
    switch (this.state) {
      case "idle":
      case "finished":
        break;
      case "countdown":
        this.countdownLeft = Math.max(0, this.countdownLeft - dt);
        if (this.countdownLeft === 0) {
          this.state = "racing";
          this.currentLapSeconds = 0;
          this.gatesCrossed = 0;
          this.hasPrev = false;
          this.recording = new Float32Array(60 * 180);
          this.recordingLength = 0;
          this.recordSample(pos, rotation);
        }
        break;
      case "racing":
        this.currentLapSeconds += dt;
        this.recordSample(pos, rotation);
        if (prevPos && this.hasPrev) {
          const next = this.nextExpectedSequence();
          const hit = this.track.checkCrossings(prevPos, pos, next);
          // Lap ends on the S/F line *only after* every other gate has been
          // crossed this lap — a wrong-way loop through gate 0 should not
          // finish the lap out of order.
          if (hit === 0 && this.gatesCrossed >= this.track.gateCount) {
            this.completeLap(onNewBest);
          } else if (hit >= 0) {
            this.gatesCrossed++;
          }
        }
        break;
    }
    if (prevPos) {
      this.hasPrev = true;
    }
    this.frame = this.buildSnapshot();
  }

  private completeLap(onNewBest?: (samples: Float32Array) => void): void {
    this.lastLapSeconds = this.currentLapSeconds;
    const isNewBest =
      this.bestLapSeconds === 0 || this.lastLapSeconds < this.bestLapSeconds;
    if (isNewBest) {
      this.bestLapSeconds = this.lastLapSeconds;
      saveBest(this.bestLapSeconds);
      if (this.recording && this.recordingLength > 0) {
        const out = this.recording.slice(0, this.recordingLength);
        onNewBest?.(out);
      }
    }
    this.state = "finished";
    this.currentLapSeconds = 0;
    this.gatesCrossed = 0;
    this.hasPrev = false;
    this.frame = this.buildSnapshot();
  }

  /** Move from the results screen back to the menu. Called by R/Esc handlers. */
  backToMenu(): void {
    if (this.state === "finished") this.state = "idle";
    this.frame = this.buildSnapshot();
  }

  private nextExpectedSequence(): readonly number[] {
    const next = this.gatesCrossed % this.track.gateCount;
    return [next];
  }

  private recordSample(pos: THREE.Vector3, rotation: THREE.Quaternion): void {
    const buf = this.recording;
    if (!buf) return;
    if (this.recordingLength + 7 > buf.length) return;
    const o = this.recordingLength;
    buf[o] = pos.x;
    buf[o + 1] = pos.y;
    buf[o + 2] = pos.z;
    buf[o + 3] = rotation.x;
    buf[o + 4] = rotation.y;
    buf[o + 5] = rotation.z;
    buf[o + 6] = rotation.w;
    this.recordingLength += 7;
  }

  private buildSnapshot(): LapFrame {
    return {
      state: this.state,
      countdownLeft: this.countdownLeft,
      currentLapSeconds: this.currentLapSeconds,
      lastLapSeconds: this.lastLapSeconds,
      bestLapSeconds: this.bestLapSeconds,
      gatesCrossed: this.gatesCrossed,
    };
  }

  private static emptySnapshot(): LapFrame {
    return {
      state: "idle",
      countdownLeft: 0,
      currentLapSeconds: 0,
      lastLapSeconds: 0,
      bestLapSeconds: 0,
      gatesCrossed: 0,
    };
  }
}

function loadBest(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const v = raw ? Number(raw) : 0;
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

function saveBest(seconds: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(seconds));
  } catch {
    // Private-mode storage is non-fatal.
  }
}

export function formatLapTime(seconds: number): string {
  if (seconds <= 0) return "—:——.———";
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, "0")}`;
}

export function formatDelta(delta: number): string {
  if (delta === 0) return "+0.000";
  const sign = delta > 0 ? "+" : "−";
  return `${sign}${Math.abs(delta).toFixed(3)}`;
}
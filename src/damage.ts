import * as THREE from "three";
import type { CarId, CarSpec } from "./cars";

/**
 * Light car damage (0–100%) and hood smoke.
 *
 * Small bumps and kerb brushes do nothing; real crashes accumulate scuffs,
 * hood smoke past 45% damage, and a gentle torque taper past 50% (down to 78%
 * at 100% damage so a battered car feels heavy without ever stranding you).
 */

const REPAIRS_KEY = "city-driving.repairs.v1";
const IMPACT_MIN_JOLT = 2.2; // m/s sudden velocity delta before damage registers
const IMPACT_COOLDOWN = 0.35; // seconds between hits so wall-scrapes don't tick every step
const IMPACT_SCALE = 2.6;
const IMPACT_MAX_HIT = 28;
const SLOWDOWN_START = 50; // % damage where power starts to taper
const SLOWDOWN_DROP = 0.22; // max torque drop at 100% damage
const SMOKE_START = 45; // % damage where hood wisps begin
const LOW_WARN_AT = 65; // % damage (35% condition) to hint about repair shops

export interface ImpactResult {
  added: number;
  damage: number;
  warnedLow: boolean;
}

export class DamageTracker {
  private readonly damageByCar = new Map<CarId, number>();
  private lastImpactAt = -10;
  repairs: number;

  constructor() {
    this.repairs = Number(readStorage(REPAIRS_KEY)) || 0;
  }

  /** Damage percentage 0..100 for one car. */
  damageOf(id: CarId): number {
    return this.damageByCar.get(id) ?? 0;
  }

  /** Remaining condition percentage 100..0 (rounded for display). */
  conditionOf(id: CarId): number {
    return Math.round(100 - this.damageOf(id));
  }

  /** Engine torque multiplier: 1.0 until 50% damage, tapering smoothly to 0.78 at 100%. */
  engineScale(id: CarId): number {
    const d = this.damageOf(id);
    if (d <= SLOWDOWN_START) return 1;
    const t = Math.min(1, (d - SLOWDOWN_START) / (100 - SLOWDOWN_START));
    return 1 - t * SLOWDOWN_DROP;
  }

  onImpact(id: CarId, jolt: number, now: number): ImpactResult {
    const prev = this.damageOf(id);
    if (jolt <= IMPACT_MIN_JOLT || now - this.lastImpactAt < IMPACT_COOLDOWN) {
      return { added: 0, damage: prev, warnedLow: false };
    }
    this.lastImpactAt = now;
    const raw = Math.min(IMPACT_MAX_HIT, (jolt - IMPACT_MIN_JOLT) * IMPACT_SCALE);
    const next = Math.min(100, prev + raw);
    const added = next - prev;
    if (added > 0) this.damageByCar.set(id, next);
    return {
      added,
      damage: next,
      warnedLow: prev < LOW_WARN_AT && next >= LOW_WARN_AT,
    };
  }

  /** Restores one car to 0% damage; returns how much damage was repaired. */
  repair(id: CarId): number {
    const prev = this.damageOf(id);
    this.damageByCar.set(id, 0);
    if (prev >= 1) {
      this.repairs++;
      writeStorage(REPAIRS_KEY, String(this.repairs));
    }
    return prev;
  }

  /** Direct setter for tests / dev helpers. */
  set(id: CarId, amount: number): void {
    this.damageByCar.set(id, Math.max(0, Math.min(100, amount)));
  }

  resetAll(): void {
    this.damageByCar.clear();
    this.lastImpactAt = -10;
  }
}

interface Puff {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  baseScale: number;
  spin: number;
  color: THREE.Color;
}

const MAX_PUFFS = 28;
const _matrix = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _origin = new THREE.Vector3();
const _lightSmoke = new THREE.Color(0xdce2e6);
const _darkSmoke = new THREE.Color(0x3a3f46);
const _steamColor = new THREE.Color(0xd8f8ec);
const _euler = new THREE.Euler();

/** Lightweight instanced hood smoke and repair steam (0 draw calls when healthy). */
export class HoodSmoke {
  readonly mesh: THREE.InstancedMesh;
  private readonly puffs: Puff[] = [];
  private emitCarry = 0;
  private cursor = 0;

  constructor() {
    const geo = new THREE.IcosahedronGeometry(0.32, 0);
    const mat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      flatShading: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_PUFFS);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < MAX_PUFFS; i++) {
      this.puffs.push({
        active: false,
        age: 0,
        life: 1,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        baseScale: 0.5,
        spin: 0,
        color: new THREE.Color(0xffffff),
      });
      this.mesh.setColorAt(i, _lightSmoke);
    }
  }

  update(
    dt: number,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    vel: THREE.Vector3,
    spec: CarSpec,
    damage: number,
  ): void {
    if (damage >= SMOKE_START) {
      const severity = Math.min(1, (damage - SMOKE_START) / (100 - SMOKE_START));
      const rate = 3.5 + severity * 10.5;
      this.emitCarry += dt * rate;
      while (this.emitCarry >= 1) {
        this.emitCarry -= 1;
        this.spawnSmoke(pos, quat, vel, spec, severity);
      }
    } else {
      this.emitCarry = 0;
    }

    let shown = 0;
    for (let i = 0; i < MAX_PUFFS; i++) {
      const p = this.puffs[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }
      const t = p.age / p.life;
      p.pos.addScaledVector(p.vel, dt);
      p.vel.x *= Math.exp(-dt * 1.4);
      p.vel.z *= Math.exp(-dt * 1.4);
      p.vel.y += 0.65 * dt;
      // Swell quickly then shrink cleanly away at the end.
      const envelope = t < 0.7 ? 0.5 + (t / 0.7) * 1.35 : 1.85 * Math.max(0, 1 - (t - 0.7) / 0.3);
      const s = p.baseScale * envelope;
      _euler.set(p.spin * p.age, p.spin * 0.7 * p.age, 0);
      _quat.setFromEuler(_euler);
      _scale.set(s, s * 0.88, s);
      _matrix.compose(p.pos, _quat, _scale);
      this.mesh.setMatrixAt(shown, _matrix);
      this.mesh.setColorAt(shown, p.color);
      shown++;
    }

    this.mesh.count = shown;
    this.mesh.visible = shown > 0;
    if (shown > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }

  /** Clean white-mint steam puff burst when rolling out of a repair bay. */
  burst(pos: THREE.Vector3, quat: THREE.Quaternion, spec: CarSpec): void {
    const [, h, l] = spec.shape.half;
    for (let i = 0; i < 10; i++) {
      const puff = this.nextPuff();
      const angle = (i / 10) * Math.PI * 2;
      _origin.set(Math.cos(angle) * 0.9, h * 0.45, Math.sin(angle) * l * 0.55).applyQuaternion(quat).add(pos);
      puff.active = true;
      puff.age = 0;
      puff.life = 0.65 + (i % 3) * 0.14;
      puff.pos.copy(_origin);
      puff.vel.set(Math.cos(angle) * 2.1, 1.8 + (i % 2) * 0.7, Math.sin(angle) * 2.1);
      puff.baseScale = 0.75 + (i % 3) * 0.15;
      puff.spin = 1.4;
      puff.color.copy(_steamColor);
    }
  }

  clear(): void {
    this.emitCarry = 0;
    for (const p of this.puffs) p.active = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  private spawnSmoke(
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    vel: THREE.Vector3,
    spec: CarSpec,
    severity: number,
  ): void {
    const [hw, hh, hl] = spec.shape.half;
    const puff = this.nextPuff();
    const jitterX = (Math.random() - 0.5) * Math.min(0.8, hw * 0.9);
    const jitterZ = (Math.random() - 0.5) * 0.35;
    _origin.set(jitterX, hh * 0.62, -hl * 0.62 + jitterZ).applyQuaternion(quat).add(pos);
    puff.active = true;
    puff.age = 0;
    puff.life = 0.85 + Math.random() * 0.55;
    puff.pos.copy(_origin);
    puff.vel.set(
      vel.x * 0.35 + (Math.random() - 0.5) * 0.8,
      1.6 + severity * 1.1 + Math.random() * 0.6,
      vel.z * 0.35 + (Math.random() - 0.5) * 0.8,
    );
    puff.baseScale = 0.55 + severity * 0.55 + Math.random() * 0.2;
    puff.spin = (Math.random() - 0.5) * 2.4;
    puff.color.copy(_lightSmoke).lerp(_darkSmoke, severity * 0.88);
  }

  private nextPuff(): Puff {
    for (let i = 0; i < MAX_PUFFS; i++) {
      const idx = (this.cursor + i) % MAX_PUFFS;
      if (!this.puffs[idx].active) {
        this.cursor = (idx + 1) % MAX_PUFFS;
        return this.puffs[idx];
      }
    }
    const p = this.puffs[this.cursor];
    this.cursor = (this.cursor + 1) % MAX_PUFFS;
    return p;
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

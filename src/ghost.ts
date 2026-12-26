/**
 * Ghost car: replays a recorded personal-best run as a translucent copy of the
 * car mesh.
 *
 * The recorder writes 7 floats per fixed step (x, y, z, qx, qy, qz, qw) into a
 * single Float32Array. The render loop reads sample N where N = floor(lapTime /
 * dt) and feeds it to a clone of the chassis transform.
 *
 * Memory: ~100 KB per minute. localStorage is happy with that.
 */

import * as THREE from "three";
import { CarMesh, parkedWheels } from "./car-mesh";
import { FIRST_CAR, type CarSpec } from "./cars";
import type { WheelState } from "./vehicle";

const FIXED_DT = 1 / 60;
const STORAGE_PREFIX = "city-driving.ghost.v1.";

export class GhostReplay {
  private samples: Float32Array | null = null;
  private active = false;
  private key = "";
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();

  private readonly group = new THREE.Group();
  /** Built the first time each car has a run to replay. */
  private readonly cars = new Map<string, { mesh: CarMesh; wheels: WheelState[] }>();
  private car: { mesh: CarMesh; wheels: WheelState[] } | null = null;

  constructor() {
    this.group.visible = false;
  }

  addTo(scene: THREE.Object3D): void {
    scene.add(this.group);
  }

  setSamples(samples: Float32Array): void {
    this.samples = samples;
    this.persist(samples);
  }

  start(): void {
    this.active = this.samples !== null;
  }

  stop(): void {
    this.active = false;
    this.group.visible = false;
  }

  update(currentLapSeconds: number): void {
    if (!this.active || !this.samples || !this.car) {
      this.group.visible = false;
      return;
    }
    const sampleCount = this.samples.length / 7;
    const sampleIndex = Math.min(
      Math.max(0, Math.floor(currentLapSeconds / FIXED_DT)),
      sampleCount - 1,
    );
    const o = sampleIndex * 7;
    const s = this.samples;
    const pos = this.position.set(s[o], s[o + 1], s[o + 2]);
    const quat = this.quaternion.set(s[o + 3], s[o + 4], s[o + 5], s[o + 6]);
    this.car.mesh.update(pos, quat, this.car.wheels, false);
    this.group.visible = true;
  }

  /** Switches to the saved run for one race in one car. */
  load(raceId: string, spec: CarSpec): void {
    this.key = STORAGE_PREFIX + raceId + (spec === FIRST_CAR ? "" : `.${spec.id}`);
    let car = this.cars.get(spec.id);
    if (!car) {
      car = { mesh: new CarMesh(spec, true), wheels: parkedWheels(spec) };
      this.cars.set(spec.id, car);
      this.group.add(car.mesh.root);
    }
    this.car = car;
    for (const other of this.cars.values()) other.mesh.root.visible = other === car;
    this.samples = null;
    try {
      const raw = localStorage.getItem(this.key);
      if (!raw) return;
      const decoded = base64ToFloat32(raw);
      if (decoded.length >= 7) this.samples = decoded;
    } catch {
      // Corrupt blob is non-fatal; just no ghost.
    }
  }

  private persist(samples: Float32Array): void {
    try {
      localStorage.setItem(this.key, float32ToBase64(samples));
    } catch {
      // Private-mode storage is non-fatal.
    }
  }
}

// --- base64 <-> Float32Array ------------------------------------------------
// Hand-rolled to avoid pulling in a Buffer polyfill. Each input byte becomes
// two output characters, so a 90 KB lap ends up ~120 KB of text.

const B64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function float32ToBase64(buf: Float32Array): string {
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  let out = "";
  const n = bytes.length;
  for (let i = 0; i < n; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 0x3) << 4) | (b1 >> 4)];
    out += i + 1 < n ? B64_CHARS[((b1 & 0xf) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < n ? B64_CHARS[b2 & 0x3f] : "=";
  }
  return out;
}

function base64ToFloat32(text: string): Float32Array {
  const cleaned = text.replace(/=+$/, "");
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = B64_CHARS.indexOf(cleaned[i] ?? "A");
    const c1 = B64_CHARS.indexOf(cleaned[i + 1] ?? "A");
    const c2 = B64_CHARS.indexOf(cleaned[i + 2] ?? "A");
    const c3 = B64_CHARS.indexOf(cleaned[i + 3] ?? "A");
    bytes.push((c0 << 2) | (c1 >> 4));
    if (i + 2 < cleaned.length) bytes.push(((c1 & 0xf) << 4) | (c2 >> 2));
    if (i + 3 < cleaned.length) bytes.push(((c2 & 0x3) << 6) | c3);
  }
  while (bytes.length % 4 !== 0) bytes.push(0);
  return new Float32Array(new Uint8Array(bytes).buffer);
}
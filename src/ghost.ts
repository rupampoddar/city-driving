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
import { CarMesh } from "./car-mesh";
import { type WheelState, WHEEL_RADIUS, HALF_TRACK, HALF_WHEELBASE } from "./vehicle";

const FIXED_DT = 1 / 60;
const STORAGE_PREFIX = "city-driving.ghost.v1.";

export class GhostReplay {
  private samples: Float32Array | null = null;
  private active = false;
  private key = "";
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly wheels = fakeWheels();

  private readonly group = new THREE.Group();
  private readonly mesh: CarMesh;

  constructor() {
    this.mesh = new CarMesh();
    // Slightly different colour and a touch transparent so the ghost never
    // reads as "the real car".
    const body = this.mesh.group.children[0] as THREE.Mesh;
    const bodyMat = body.material as THREE.MeshLambertMaterial;
    bodyMat.color.setHex(0x8ea4b8);
    bodyMat.transparent = true;
    bodyMat.opacity = 0.45;
    this.mesh.shadow.visible = false;
    this.mesh.addTo(this.group);
    this.group.visible = false;
  }

  addTo(scene: THREE.Scene): void {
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
    if (!this.active || !this.samples) {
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
    // Wheels need an explicit update so they don't fly to the origin.
    this.mesh.update(pos, quat, this.wheels, false);
    this.group.visible = true;
  }

  /** Switches to the saved run for one race. */
  load(raceId: string): void {
    this.key = STORAGE_PREFIX + raceId;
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

// The ghost doesn't care about suspension state; the wheels just need to sit
// attached to the chassis so CarMesh.update can position them.
function fakeWheels(): WheelState[] {
  return [0, 1, 2, 3].map((i) => {
    const isFront = i < 2;
    const sideSign = i % 2 === 0 ? -1 : 1;
    return {
      index: i,
      isFront,
      local: new THREE.Vector3(
        sideSign * HALF_TRACK,
        -WHEEL_RADIUS,
        isFront ? -HALF_WHEELBASE : HALF_WHEELBASE,
      ),
      center: new THREE.Vector3(),
      contactPoint: new THREE.Vector3(),
      normal: new THREE.Vector3(0, 1, 0),
      contact: true,
      compression: 0,
      load: 0,
      steer: 0,
      spin: 0,
      droop: WHEEL_RADIUS,
      slipRatio: 0,
      lateralSlip: 0,
      slipOmega: 0,
    };
  });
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
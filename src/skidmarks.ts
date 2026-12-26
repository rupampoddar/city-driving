import * as THREE from "three";
import type { WheelState } from "./vehicle";

/**
 * Skid marks in one draw call.
 *
 * A fixed pool of quads in a single BufferGeometry, written as a ring buffer.
 * Nothing is ever allocated or removed — the oldest quad is simply overwritten,
 * so memory and draw cost are constant no matter how long you drive.
 *
 * Their real value in Phase 0 is diagnostic: a slide you can see the shape of is
 * far easier to tune than one you can only feel.
 */

const MAX_MARKS = 1600;
const VERTS_PER_MARK = 6; // two triangles
const MIN_SEGMENT = 0.22; // metres between emitted quads
const SLIP_THRESHOLD = 0.22;

const _segment = new THREE.Vector3();
const _side = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();

export class SkidMarks {
  readonly mesh: THREE.Mesh;

  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly geometry: THREE.BufferGeometry;
  private readonly lastPoint: THREE.Vector3[] = [];
  private readonly hasLast: boolean[] = [];
  private cursor = 0;
  private dirty = false;

  constructor() {
    this.positions = new Float32Array(MAX_MARKS * VERTS_PER_MARK * 3);
    this.colors = new Float32Array(MAX_MARKS * VERTS_PER_MARK * 4);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage),
    );
    // A 4-component colour attribute carries per-vertex alpha, which is how each
    // mark fades at its edges without needing a texture.
    this.geometry.setAttribute(
      "color",
      new THREE.BufferAttribute(this.colors, 4).setUsage(THREE.DynamicDrawUsage),
    );
    // Everything lives near the car; a huge bounding sphere avoids per-frame
    // recomputation and the culling is worthless at this size anyway.
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

    this.mesh = new THREE.Mesh(
      this.geometry,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -2;

    for (let i = 0; i < 4; i++) {
      this.lastPoint.push(new THREE.Vector3());
      this.hasLast.push(false);
    }
  }

  update(wheels: readonly WheelState[], tyreWidth: number): void {
    for (const wheel of wheels) {
      const i = wheel.index;
      if (!wheel.contact || wheel.slipRatio < SLIP_THRESHOLD) {
        this.hasLast[i] = false;
        continue;
      }

      if (!this.hasLast[i]) {
        this.lastPoint[i].copy(wheel.contactPoint);
        this.hasLast[i] = true;
        continue;
      }

      _segment.copy(wheel.contactPoint).sub(this.lastPoint[i]);
      const length = _segment.length();
      if (length < MIN_SEGMENT) continue;

      // Slightly wider than the tyre: a sliding contact patch smears sideways.
      _side.copy(_segment).divideScalar(length).cross(wheel.normal).multiplyScalar(tyreWidth * 0.6);
      _a.copy(this.lastPoint[i]).sub(_side).addScaledVector(wheel.normal, 0.015);
      _b.copy(this.lastPoint[i]).add(_side).addScaledVector(wheel.normal, 0.015);
      _c.copy(wheel.contactPoint).sub(_side).addScaledVector(wheel.normal, 0.015);
      _d.copy(wheel.contactPoint).add(_side).addScaledVector(wheel.normal, 0.015);

      this.pushQuad(_a, _b, _c, _d, wheel.slipRatio);
      this.lastPoint[i].copy(wheel.contactPoint);
    }

    if (this.dirty) {
      this.geometry.getAttribute("position").needsUpdate = true;
      this.geometry.getAttribute("color").needsUpdate = true;
      this.dirty = false;
    }
  }

  /** Ends the marks in progress, so the next ones start fresh instead of joining on. */
  lift(): void {
    this.hasLast.fill(false);
  }

  clear(): void {
    this.colors.fill(0);
    this.positions.fill(0);
    this.cursor = 0;
    this.lift();
    this.geometry.getAttribute("position").needsUpdate = true;
    this.geometry.getAttribute("color").needsUpdate = true;
  }

  keepTunnel(axis: "x" | "z", min: number, max: number): void {
    const offset = axis === "x" ? 0 : 2;
    for (let i = 0; i < MAX_MARKS; i++) {
      const coord = this.positions[i * VERTS_PER_MARK * 3 + offset];
      if (coord < min || coord > max) this.colors.fill(0, i * VERTS_PER_MARK * 4, (i + 1) * VERTS_PER_MARK * 4);
    }
    this.geometry.getAttribute("color").needsUpdate = true;
  }

  shiftTunnel(axis: "x" | "z", delta: number, min: number, max: number): void {
    const offset = axis === "x" ? 0 : 2;
    for (let base = 0; base < this.positions.length; base += VERTS_PER_MARK * 3) {
      const coord = this.positions[base + offset];
      if (coord <= min || coord >= max) continue;
      for (let i = 0; i < VERTS_PER_MARK; i++) this.positions[base + i * 3 + offset] += delta;
    }
    for (const p of this.lastPoint) if (p) p[axis] += delta;
    this.geometry.getAttribute("position").needsUpdate = true;
  }

  private pushQuad(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    d: THREE.Vector3,
    intensity: number,
  ): void {
    const base = this.cursor * VERTS_PER_MARK;
    this.cursor = (this.cursor + 1) % MAX_MARKS;
    this.dirty = true;

    writeVertex(this.positions, base + 0, a);
    writeVertex(this.positions, base + 1, b);
    writeVertex(this.positions, base + 2, c);
    writeVertex(this.positions, base + 3, b);
    writeVertex(this.positions, base + 4, d);
    writeVertex(this.positions, base + 5, c);

    const alpha = Math.min(0.62, 0.18 + intensity * 0.6);
    for (let i = 0; i < VERTS_PER_MARK; i++) {
      const o = (base + i) * 4;
      this.colors[o + 0] = 0.05;
      this.colors[o + 1] = 0.05;
      this.colors[o + 2] = 0.06;
      this.colors[o + 3] = alpha;
    }
  }
}

function writeVertex(target: Float32Array, vertexIndex: number, v: THREE.Vector3): void {
  const o = vertexIndex * 3;
  target[o + 0] = v.x;
  target[o + 1] = v.y;
  target[o + 2] = v.z;
}

import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";

/**
 * The circuit.
 *
 * The centreline is straights joined by exact circular arcs — the way real
 * circuits are laid out — walked from the start/finish line and closed by
 * construction (heading changes sum to exactly -360° and two solved straight
 * lengths land the walk back on the start point; verified numerically).
 * A smoothed spline cannot hold a 19 m hairpin next to a 200 m straight, so
 * every corner keeps its true radius and every straight is ruler-straight.
 *
 * Trackside furniture is generated from the same segment data: red/white
 * apex and exit curbs on every arc, gravel traps outside the braking zones,
 * continuous barriers (with colliders) around the whole lap, tyre stacks on
 * the hairpin outside, and a checkered S/F line with grid slots.
 *
 * Gates are timing checkpoints spaced evenly along the racing line; gate 0
 * sits on the start/finish line. Detection stays a direction-agnostic
 * circle test.
 */

const D2R = Math.PI / 180;

// Start/finish sits on the main straight, heading (0, -1). Offset so the
// circuit's bounding box is centred on the origin.
const START_X = 237.4;
const START_Z = 126.2;
const START_PHI = -90 * D2R;

// Solved so the walk closes exactly on the start point (residual < 1 mm).
const BACK_STRAIGHT = 173.476799;
const FINAL_STRAIGHT = 113.148225;

type SegSpec =
  | { kind: "straight"; length: number }
  | {
      kind: "arc";
      /** Signed turn: positive = left, negative = right (degrees). */
      delta: number;
      radius: number;
      /** Heavy braking zone — gets a gravel trap on the outside. */
      braking?: boolean;
      hairpin?: boolean;
    };

/**
 * The lap, in racing order. ~1.55 km: the main straight into a big-braking
 * right, a fast left-right ess complex, the back straight into a 100° right,
 * a spike out to a 19 m hairpin, then a sweeper and flowing esses home.
 */
const LAYOUT: readonly SegSpec[] = [
  { kind: "straight", length: 210 },
  { kind: "arc", delta: -80, radius: 32, braking: true }, // T1 — end of main straight
  { kind: "straight", length: 95 },
  { kind: "arc", delta: 35, radius: 38 }, // T2 — ess left
  { kind: "straight", length: 66 },
  { kind: "arc", delta: -35, radius: 38 }, // T3 — ess right
  { kind: "straight", length: BACK_STRAIGHT },
  { kind: "arc", delta: -100, radius: 27, braking: true }, // T4 — end of back straight
  { kind: "straight", length: 66 },
  { kind: "arc", delta: 90, radius: 19 }, // spike out
  { kind: "straight", length: 27 },
  { kind: "arc", delta: -180, radius: 19, braking: true, hairpin: true }, // hairpin
  { kind: "straight", length: 27 },
  { kind: "arc", delta: 90, radius: 19 }, // spike return
  { kind: "straight", length: 105 },
  { kind: "arc", delta: -70, radius: 42 }, // sweeper
  { kind: "straight", length: 85 },
  { kind: "arc", delta: 35, radius: 44 }, // top ess left
  { kind: "straight", length: 60 },
  { kind: "arc", delta: -35, radius: 44 }, // top ess right
  { kind: "straight", length: 100 },
  { kind: "arc", delta: -60, radius: 35 }, // T11
  { kind: "straight", length: FINAL_STRAIGHT },
  { kind: "arc", delta: -50, radius: 30 }, // T12 — final, onto the main straight
];

// --- Dimensions and palette -------------------------------------------------

const GROUND_HALF = 280;
const FOG_NEAR = 90;
const FOG_FAR = 680;
const TRACK_HALF = 7; // 14 m wide — F1 range
const WALL_OFFSET = 15.5; // track edge + 8.5 m run-off
const WALL_HEIGHT = 1.08;
const CURB_STRIPE = 1.15; // stripe length along the curb
const GATE_RADIUS = 8; // generous: a wall-to-wall pass always counts
const GATE_COUNT = 8;

const SKY_COLOR = new THREE.Color(0x9fc4e0);
const FOG_COLOR = new THREE.Color(0xbdd4e6);
const GRASS_COLOR = 0x4e7a46;
const ASPHALT_COLOR = 0x2a2d33;
const ASPHALT_WORN = 0x23262b; // rubbered-in racing line
const GRAVEL_COLOR = 0xb9a87d;
const CURB_RED = 0xd0402f;
const CURB_WHITE = 0xf2f2f2;
const WALL_WHITE = 0xdfe2e6;
const WALL_RED = 0xbf3a2b;
const TIRE_COLOR = 0x202227;
const MARK_WHITE = 0xf2f2f4;
const MARK_BLACK = 0x151515;

const STRAIGHT_STEP = 3; // m between centreline samples on straights
const ARC_STEP_DEG = 2.5; // angular step between samples on arcs

const _matrix = new THREE.Matrix4();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);

export interface Gate {
  readonly position: THREE.Vector3;
  readonly radius: number;
  /** Tangent of the racing line at this gate, in racing direction. */
  readonly tangent: THREE.Vector3;
  /** True for the start/finish gate — gets the red/white cone pair. */
  readonly isFinish: boolean;
}

interface ArcMeta {
  kind: "arc";
  delta: number; // radians, signed
  radius: number;
  startIdx: number; // inclusive sample index
  endIdx: number; // exclusive sample index
  braking: boolean;
  hairpin: boolean;
}
interface StraightMeta {
  kind: "straight";
  startIdx: number;
  endIdx: number;
}
type SegMeta = ArcMeta | StraightMeta;

export class Track {
  // On the main straight, 20 m before the line, facing racing direction.
  readonly spawn = new THREE.Vector3(START_X, 0.92, START_Z + 20);
  readonly gateCount = GATE_COUNT;
  readonly gates: readonly Gate[] = [];

  private readonly samples: THREE.Vector3[] = [];
  private readonly cumLen: number[] = []; // arc length from samples[0]
  private readonly segments: SegMeta[] = [];
  private totalLen = 0;

  constructor(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World) {
    scene.background = SKY_COLOR;
    scene.fog = new THREE.Fog(FOG_COLOR, FOG_NEAR, FOG_FAR);

    const hemisphere = new THREE.HemisphereLight(0xdcecff, 0x6f7a4f, 1.15);
    const sun = new THREE.DirectionalLight(0xfff2dd, 1.5);
    sun.position.set(80, 120, 60);
    scene.add(hemisphere, sun);

    this.walkLayout();
    this.buildGates();

    this.buildGround(scene, rapier, world);
    this.buildAsphalt(scene);
    this.buildEdgeLines(scene);
    this.buildCurbs(scene);
    this.buildGravelTraps(scene);
    this.buildBarriers(scene, rapier, world);
    this.buildTireStacks(scene, rapier, world);
    this.buildStartLine(scene);
    this.buildGateCones(scene);
  }

  // --- Centreline -----------------------------------------------------------

  /**
   * Walks LAYOUT into a dense closed centreline (`samples`, no duplicated
   * closing point) plus per-segment sample ranges (`segments`) and cumulative
   * arc length (`cumLen`). Straight segments sample every STRAIGHT_STEP m;
   * arcs every ARC_STEP_DEG.
   */
  private walkLayout(): void {
    let x = START_X;
    let z = START_Z;
    let phi = START_PHI;
    this.samples.push(new THREE.Vector3(x, 0, z));

    for (const seg of LAYOUT) {
      const startIdx = this.samples.length - 1;
      if (seg.kind === "straight") {
        const steps = Math.max(1, Math.ceil(seg.length / STRAIGHT_STEP));
        for (let i = 1; i <= steps; i++) {
          const t = (seg.length * i) / steps;
          this.samples.push(new THREE.Vector3(x + Math.cos(phi) * t, 0, z + Math.sin(phi) * t));
        }
        x += Math.cos(phi) * seg.length;
        z += Math.sin(phi) * seg.length;
        this.segments.push({ kind: "straight", startIdx, endIdx: startIdx + steps });
        continue;
      }
      const delta = seg.delta * D2R;
      const hx = Math.cos(phi);
      const hz = Math.sin(phi);
      // Arc centre sits on the inside of the turn.
      const cx = delta > 0 ? x - hz * seg.radius : x + hz * seg.radius;
      const cz = delta > 0 ? z + hx * seg.radius : z - hx * seg.radius;
      const a0 = Math.atan2(z - cz, x - cx);
      const steps = Math.max(2, Math.ceil(Math.abs(seg.delta) / ARC_STEP_DEG));
      for (let i = 1; i <= steps; i++) {
        const a = a0 + (delta * i) / steps;
        this.samples.push(new THREE.Vector3(cx + Math.cos(a) * seg.radius, 0, cz + Math.sin(a) * seg.radius));
      }
      x = cx + Math.cos(a0 + delta) * seg.radius;
      z = cz + Math.sin(a0 + delta) * seg.radius;
      phi += delta;
      this.segments.push({
        kind: "arc",
        delta,
        radius: seg.radius,
        startIdx,
        endIdx: startIdx + steps,
        braking: seg.braking === true,
        hairpin: seg.hairpin === true,
      });
    }

    // The last arc sample lands exactly on the start point — drop it so the
    // loop has no zero-length closing segment.
    const last = this.samples[this.samples.length - 1]!;
    if (last.distanceTo(this.samples[0]!) < 0.01) this.samples.pop();
    const lastSeg = this.segments[this.segments.length - 1]!;
    if (lastSeg.kind === "arc") lastSeg.endIdx--;

    const n = this.samples.length;
    this.cumLen.length = n;
    this.cumLen[0] = 0;
    for (let i = 1; i < n; i++) {
      this.cumLen[i] = this.cumLen[i - 1]! + this.samples[i - 1]!.distanceTo(this.samples[i]!);
    }
    this.totalLen = this.cumLen[n - 1]! + this.samples[n - 1]!.distanceTo(this.samples[0]!);
  }

  /** Unit tangent at sample i (central difference, wraparound). Returns a
   *  fresh vector — must not mutate the stored samples. */
  private tangentAt(i: number): THREE.Vector3 {
    const n = this.samples.length;
    const next = this.samples[(i + 1) % n]!;
    const prev = this.samples[(i - 1 + n) % n]!;
    return new THREE.Vector3(next.x - prev.x, 0, next.z - prev.z).normalize();
  }

  /** Left-hand normal at sample i (racing direction forward). */
  private normalAt(i: number): { x: number; z: number } {
    const t = this.tangentAt(i);
    return { x: -t.z, z: t.x };
  }

  /**
   * Position and heading at arc length s (racing direction). s wraps; the
   * closing segment (last sample back to the first) is included.
   */
  private pointAtArcLength(s: number): { x: number; z: number; hx: number; hz: number } {
    const n = this.samples.length;
    s = ((s % this.totalLen) + this.totalLen) % this.totalLen;
    // Binary search for the segment containing s.
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cumLen[mid]! <= s) lo = mid;
      else hi = mid - 1;
    }
    const j = lo;
    const jn = (j + 1) % n;
    const segStart = this.cumLen[j]!;
    const segEnd = j === n - 1 ? this.totalLen : this.cumLen[jn]!;
    const t = segEnd > segStart ? (s - segStart) / (segEnd - segStart) : 0;
    const a = this.samples[j]!;
    const b = this.samples[jn]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    return {
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      hx: dx / len,
      hz: dz / len,
    };
  }

  // --- Gates ----------------------------------------------------------------

  /**
   * Eight timing checkpoints spaced evenly along the racing line; gate 0 is
   * the start/finish line itself.
   */
  private buildGates(): void {
    for (let k = 0; k < GATE_COUNT; k++) {
      const s = (k * this.totalLen) / GATE_COUNT;
      const p = this.pointAtArcLength(s);
      const gates = this.gates as Gate[];
      gates.push({
        position: new THREE.Vector3(p.x, 0, p.z),
        radius: GATE_RADIUS,
        tangent: new THREE.Vector3(p.hx, 0, p.hz),
        isFinish: k === 0,
      });
    }
  }

  /**
   * Returns the index of the gate in `expectedSequence` the car crossed this
   * step, or -1 if none. A crossing = horizontal distance from the gate
   * centre transitioned from ≥ radius to < radius between the previous and
   * current positions. Direction-agnostic by design.
   */
  checkCrossings(
    prevPos: THREE.Vector3,
    currPos: THREE.Vector3,
    expectedSequence: readonly number[],
  ): number {
    for (const idx of expectedSequence) {
      const gate = this.gates[idx];
      const r2 = gate.radius * gate.radius;
      const px = prevPos.x - gate.position.x;
      const pz = prevPos.z - gate.position.z;
      const cx = currPos.x - gate.position.x;
      const cz = currPos.z - gate.position.z;
      if (px * px + pz * pz <= r2) continue;
      if (cx * cx + cz * cz >= r2) continue;
      return idx;
    }
    return -1;
  }

  // --- Ground ---------------------------------------------------------------

  private buildGround(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World): void {
    const grass = new THREE.Mesh(
      new THREE.PlaneGeometry(GROUND_HALF * 2, GROUND_HALF * 2).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ color: GRASS_COLOR }),
    );
    scene.add(grass);

    const groundBody = world.createRigidBody(rapier.RigidBodyDesc.fixed().setTranslation(0, -2, 0));
    world.createCollider(
      rapier.ColliderDesc.cuboid(GROUND_HALF, 2, GROUND_HALF).setFriction(1),
      groundBody,
    );
  }

  // --- Track surface ----------------------------------------------------------

  /**
   * Asphalt ribbon, three columns per sample so the centre vertex can carry
   * a slightly darker, mottled colour — the rubbered-in racing line that
   * makes a used circuit read as one.
   */
  private buildAsphalt(scene: THREE.Scene): void {
    const base = new THREE.Color(ASPHALT_COLOR);
    const worn = new THREE.Color(ASPHALT_WORN);
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i < this.samples.length; i++) {
      const curr = this.samples[i]!;
      const n = this.normalAt(i);
      positions.push(curr.x + n.x * TRACK_HALF, 0.012, curr.z + n.z * TRACK_HALF);
      colors.push(base.r, base.g, base.b);
      positions.push(curr.x - n.x * TRACK_HALF, 0.012, curr.z - n.z * TRACK_HALF);
      colors.push(base.r, base.g, base.b);
      // Mottle the worn line per sample so it reads as laid-down rubber.
      const hash = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
      const m = 0.75 + 0.25 * hash;
      positions.push(curr.x, 0.013, curr.z);
      colors.push(worn.r * m + base.r * (1 - m), worn.g * m + base.g * (1 - m), worn.b * m + base.b * (1 - m));
    }
    for (let i = 0; i < this.samples.length; i++) {
      const left = i * 3;
      const centre = i * 3 + 1;
      const right = i * 3 + 2;
      const next = ((i + 1) % this.samples.length) * 3;
      indices.push(left, next, centre);
      indices.push(centre, next, next + 1);
      indices.push(centre, next + 1, right);
      indices.push(right, next + 1, next + 2);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    scene.add(
      new THREE.Mesh(
        geometry,
        new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      ),
    );
  }

  /** Thin white ribbons just inside the track edges — the track limits. */
  private buildEdgeLines(scene: THREE.Scene): void {
    const n = this.samples.length;
    for (const side of [-1, 1]) {
      this.buildFlatStrip(
        scene,
        0,
        n - 1,
        side * (TRACK_HALF - 0.55),
        side * (TRACK_HALF - 0.3),
        0.014,
        0xf2f2f4,
        true,
        true,
      );
    }
  }

  /**
   * Flat strip between two lateral offsets over sample range [from, to]
   * (inclusive; `closed` connects the last pair back to the first for
   * full-loop strips like the edge lines). Single colour, one mesh.
   */
  private buildFlatStrip(
    scene: THREE.Scene,
    from: number,
    to: number,
    offsetA: number,
    offsetB: number,
    y: number,
    hex: number,
    unlit: boolean,
    closed: boolean,
  ): THREE.Mesh {
    const positions: number[] = [];
    const indices: number[] = [];
    const n = this.samples.length;
    const count = to - from + 1;
    for (let k = 0; k < count; k++) {
      const i = ((from + k) % n + n) % n;
      const curr = this.samples[i]!;
      const norm = this.normalAt(i);
      positions.push(curr.x + norm.x * offsetA, y, curr.z + norm.z * offsetA);
      positions.push(curr.x + norm.x * offsetB, y, curr.z + norm.z * offsetB);
      if (k > 0) {
        const v = k * 2;
        indices.push(v - 2, v, v - 1, v - 1, v, v + 1);
      }
    }
    if (closed && count > 2) {
      // Connect the last pair back to the first.
      const v = (count - 1) * 2;
      indices.push(v, 0, v + 1, v + 1, 0, 1);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const material = unlit
      ? new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide })
      : new THREE.MeshLambertMaterial({ color: hex, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);
    return mesh;
  }

  // --- Curbs ------------------------------------------------------------------

  /**
   * Red/white striped curbs on every arc: full length on the inside (the
   * apex curb) and on the exit half outside, exactly where real circuits
   * lay them. Boxes every CURB_STRIPE along the arc.
   */
  private buildCurbs(scene: THREE.Scene): void {
    const curbOffset = TRACK_HALF + 0.12;
    const positions: THREE.Vector3[] = [];
    const rotations: number[] = [];
    const colors: number[] = [];

    for (const seg of this.segments) {
      if (seg.kind !== "arc") continue;
      const inside = Math.sign(seg.delta);
      const outside = -inside;
      const arcStartLen = this.cumLen[seg.startIdx]!;
      const place = (first: number, last: number, side: number) => {
        let stripe = 0;
        let nextAt = 0;
        for (let i = first; i <= last; i++) {
          const d = this.cumLen[i]! - arcStartLen;
          if (d < nextAt) continue;
          nextAt = d + CURB_STRIPE;
          const curr = this.samples[i]!;
          const norm = this.normalAt(i);
          positions.push(
            new THREE.Vector3(
              curr.x + norm.x * side * curbOffset,
              0.047,
              curr.z + norm.z * side * curbOffset,
            ),
          );
          const next = this.samples[(i + 1) % this.samples.length]!;
          rotations.push(Math.atan2(next.x - curr.x, next.z - curr.z));
          colors.push(stripe % 2 === 0 ? CURB_RED : CURB_WHITE);
          stripe++;
        }
      };
      place(seg.startIdx, seg.endIdx, inside);
      // Exit curb: outside, from 55% of the arc to the end.
      const midIdx = Math.floor((seg.startIdx + seg.endIdx) / 2);
      const exitStart = Math.max(midIdx, Math.floor(seg.startIdx + (seg.endIdx - seg.startIdx) * 0.55));
      place(exitStart, seg.endIdx, outside);
    }

    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.55, 0.07, CURB_STRIPE),
      new THREE.MeshLambertMaterial(),
      positions.length,
    );
    const tmpColor = new THREE.Color();
    const tmpEuler = new THREE.Euler();
    for (let k = 0; k < positions.length; k++) {
      tmpEuler.set(0, rotations[k]!, 0);
      _quaternion.setFromEuler(tmpEuler);
      _matrix.compose(positions[k]!, _quaternion, _scale);
      mesh.setMatrixAt(k, _matrix);
      mesh.setColorAt(k, tmpColor.setHex(colors[k]!));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    scene.add(mesh);
  }

  // --- Gravel -----------------------------------------------------------------

  /** Gravel trap on the outside of each braking zone, spilling ~34 m back
   *  along the entry straight — where the locking actually happens — and
   *  running out to the barrier. */
  private buildGravelTraps(scene: THREE.Scene): void {
    const n = this.samples.length;
    for (const seg of this.segments) {
      if (seg.kind !== "arc" || !seg.braking) continue;
      const outside = -Math.sign(seg.delta);
      const inner = outside * (TRACK_HALF + 0.45);
      const outer = outside * (WALL_OFFSET - 1.5);
      // Extend back along the entry straight.
      let from = seg.startIdx;
      for (let back = 1; back <= 14; back++) {
        const idx = (seg.startIdx - back + n) % n;
        if (Math.abs(this.cumLen[idx]! - this.cumLen[seg.startIdx]!) > 34) break;
        from = idx;
        if (idx > seg.startIdx) break; // wrapped past the start — stop
      }
      this.buildFlatStrip(scene, from, seg.endIdx, inner, outer, 0.008, GRAVEL_COLOR, false, false);
    }
  }

  // --- Barriers ---------------------------------------------------------------

  /**
   * Continuous barriers around the whole lap at ±WALL_OFFSET: a white
   * concrete wall with a red top band as a smooth vertical ribbon (visual),
   * plus one cuboid collider per offset segment (physics). The car can
   * neither leave the venue nor cut across the infield.
   */
  private buildBarriers(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World): void {
    const n = this.samples.length;
    const rows = [0, 0.66, 0.8, WALL_HEIGHT];
    const white = new THREE.Color(WALL_WHITE);
    const red = new THREE.Color(WALL_RED);

    const wallBody = world.createRigidBody(rapier.RigidBodyDesc.fixed());
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    let v = 0;

    for (const side of [-1, 1]) {
      const sideStart = v;
      // Offset points, one per sample.
      const offset: Array<{ x: number; z: number }> = [];
      for (let i = 0; i < n; i++) {
        const curr = this.samples[i]!;
        const norm = this.normalAt(i);
        offset.push({ x: curr.x + norm.x * side * WALL_OFFSET, z: curr.z + norm.z * side * WALL_OFFSET });
      }
      // Ribbon vertices: 4 rows tall.
      for (let i = 0; i < n; i++) {
        for (let r = 0; r < rows.length; r++) {
          const c = r < 2 ? white : red;
          positions.push(offset[i]!.x, rows[r]!, offset[i]!.z);
          colors.push(c.r, c.g, c.b);
        }
      }
      // Quads between consecutive samples (wrap), across each row gap.
      for (let i = 0; i < n; i++) {
        const a = sideStart + i * rows.length;
        const b = sideStart + ((i + 1) % n) * rows.length;
        for (let r = 0; r < rows.length - 1; r++) {
          indices.push(a + r, b + r, a + r + 1, a + r + 1, b + r, b + r + 1);
        }
      }
      v += n * rows.length;

      // Physics: one cuboid per straight (collinear samples would make a
      // few hundred tiny boxes for nothing) and one per arc sample pair —
      // chords of 2.5° hug the arc to within a centimetre. Arcs include
      // their junction pair so the loop closes with no gap.
      const addCollider = (p1: { x: number; z: number }, p2: { x: number; z: number }) => {
        const dx = p2.x - p1.x;
        const dz = p2.z - p1.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.03) return;
        const theta = Math.atan2(dx, dz);
        _quaternion.setFromAxisAngle(UP, theta);
        world.createCollider(
          rapier.ColliderDesc.cuboid(0.25, WALL_HEIGHT / 2, len / 2 + 0.06)
            .setTranslation((p1.x + p2.x) / 2, WALL_HEIGHT / 2, (p1.z + p2.z) / 2)
            .setRotation({ x: _quaternion.x, y: _quaternion.y, z: _quaternion.z, w: _quaternion.w })
            .setFriction(0.4)
            .setRestitution(0.15),
          wallBody,
        );
      };
      for (const seg of this.segments) {
        if (seg.kind === "straight") {
          addCollider(offset[seg.startIdx]!, offset[seg.endIdx]!);
        } else {
          for (let i = seg.startIdx; i <= seg.endIdx; i++) {
            addCollider(offset[i]!, offset[(i + 1) % n]!);
          }
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    scene.add(
      new THREE.Mesh(
        geometry,
        new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      ),
    );
  }

  // --- Tyre stacks --------------------------------------------------------------

  /** Solid tyre stacks lining the hairpin outside — where you end up when
   *  you miss the braking. */
  private buildTireStacks(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World): void {
    const stackBody = world.createRigidBody(rapier.RigidBodyDesc.fixed());
    const positions: THREE.Vector3[] = [];

    for (const seg of this.segments) {
      if (seg.kind !== "arc" || !seg.hairpin) continue;
      const outside = -Math.sign(seg.delta);
      const arcStartLen = this.cumLen[seg.startIdx]!;
      let nextAt = 0;
      for (let i = seg.startIdx; i <= seg.endIdx; i++) {
        if (this.cumLen[i]! - arcStartLen < nextAt) continue;
        nextAt += 2.4;
        const curr = this.samples[i]!;
        const norm = this.normalAt(i);
        const px = curr.x + norm.x * outside * (TRACK_HALF + 3.4);
        const pz = curr.z + norm.z * outside * (TRACK_HALF + 3.4);
        positions.push(new THREE.Vector3(px, 0.5, pz));
        world.createCollider(
          rapier.ColliderDesc.cylinder(0.5, 0.62)
            .setTranslation(px, 0.5, pz)
            .setFriction(0.6),
          stackBody,
        );
      }
    }

    const mesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.62, 0.62, 1.0, 12),
      new THREE.MeshLambertMaterial({ color: TIRE_COLOR, flatShading: true }),
      positions.length,
    );
    for (let k = 0; k < positions.length; k++) {
      _matrix.compose(positions[k]!, _quaternion.identity(), _scale);
      mesh.setMatrixAt(k, _matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    scene.add(mesh);
  }

  // --- Start/finish and grid -----------------------------------------------------

  /** Checkered S/F line across the track plus grid slot brackets on the
   *  approach straight — one vertex-coloured mesh. */
  private buildStartLine(scene: THREE.Scene): void {
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    let v = 0;
    const white = new THREE.Color(MARK_WHITE);
    const black = new THREE.Color(MARK_BLACK);

    const pushQuad = (
      ax: number, az: number, bx: number, bz: number,
      cx: number, cz: number, dx: number, dz: number,
      color: THREE.Color,
    ) => {
      positions.push(ax, 0.0135, az, bx, 0.0135, bz, cx, 0.0135, cz, dx, 0.0135, dz);
      for (let k = 0; k < 4; k++) colors.push(color.r, color.g, color.b);
      indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
      v += 4;
    };

    // Checker: 2 m deep, cell size 1 m, in the local frame at samples[0].
    {
      const p = this.samples[0]!;
      const t = this.tangentAt(0);
      const nx = -t.z;
      const nz = t.x;
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 14; col++) {
          const a0 = -1 + row; // along-track bounds
          const a1 = a0 + 1;
          const b0 = -7 + col; // lateral bounds
          const b1 = b0 + 1;
          const corner = (a: number, b: number): [number, number] => [
            p.x + t.x * a + nx * b,
            p.z + t.z * a + nz * b,
          ];
          const [qax, qaz] = corner(a0, b0);
          const [qbx, qbz] = corner(a1, b0);
          const [qcx, qcz] = corner(a1, b1);
          const [qdx, qdz] = corner(a0, b1);
          pushQuad(qax, qaz, qbx, qbz, qcx, qcz, qdx, qdz, (row + col) % 2 === 0 ? white : black);
        }
      }
    }

    // Grid slots: 5 rows of 2, staggered 8 m apart, on the approach straight.
    for (let k = 0; k < 5; k++) {
      for (const lat of [-2.4, 2.4]) {
        const s = this.totalLen - 16 - 8 * k;
        const p = this.pointAtArcLength(s);
        const nx = -p.hz;
        const nz = p.hx;
        const center = (along: number, lateral: number): [number, number] => [
          p.x + p.hx * along + nx * lateral,
          p.z + p.hz * along + nz * lateral,
        ];
        // Front bar (3.4 m across, 0.25 m thick) at the back of the slot…
        const [fax, faz] = center(-2.6, lat);
        const quadBetween = (c: [number, number], halfAlong: number, halfLat: number) => {
          const [qax, qaz] = [c[0] - p.hx * halfAlong - nx * halfLat, c[1] - p.hz * halfAlong - nz * halfLat];
          const [qbx, qbz] = [c[0] + p.hx * halfAlong - nx * halfLat, c[1] + p.hz * halfAlong - nz * halfLat];
          const [qcx, qcz] = [c[0] + p.hx * halfAlong + nx * halfLat, c[1] + p.hz * halfAlong + nz * halfLat];
          const [qdx, qdz] = [c[0] - p.hx * halfAlong + nx * halfLat, c[1] - p.hz * halfAlong + nz * halfLat];
          pushQuad(qax, qaz, qbx, qbz, qcx, qcz, qdx, qdz, white);
        };
        quadBetween([fax, faz], 0.125, 1.7);
        // …and two side bars 2.6 m back.
        for (const sideBar of [-1.7, 1.7]) {
          const [sax, saz] = center(-1.3, lat + sideBar);
          quadBetween([sax, saz], 1.3, 0.125);
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    scene.add(
      new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      ),
    );
  }

  // --- Gate cones ----------------------------------------------------------------

  /** Cone pair at each gate, flanking the track just inside the white line.
   *  S/F gets red + white; all others plain white. */
  private buildGateCones(scene: THREE.Scene): void {
    const height = 0.85;
    const radius = 0.3;
    const positions: THREE.Vector3[] = [];
    const colors: number[] = [];
    for (const gate of this.gates) {
      const perpX = -gate.tangent.z;
      const perpZ = gate.tangent.x;
      const half = TRACK_HALF - 0.8;
      positions.push(
        new THREE.Vector3(gate.position.x + perpX * half, height / 2, gate.position.z + perpZ * half),
        new THREE.Vector3(gate.position.x - perpX * half, height / 2, gate.position.z - perpZ * half),
      );
      if (gate.isFinish) {
        colors.push(0xeeeeee, 0xd9532c);
      } else {
        colors.push(0xf2f4f7, 0xf2f4f7);
      }
    }

    const mesh = new THREE.InstancedMesh(
      new THREE.ConeGeometry(radius, height, 10),
      new THREE.MeshLambertMaterial({ flatShading: true }),
      positions.length,
    );
    mesh.frustumCulled = false;
    const tmpColor = new THREE.Color();
    for (let i = 0; i < positions.length; i++) {
      _matrix.compose(positions[i]!, _quaternion.identity(), _scale);
      mesh.setMatrixAt(i, _matrix);
      mesh.setColorAt(i, tmpColor.setHex(colors[i]!));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    scene.add(mesh);
  }
}

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { CarBody, buildWheel, paint, type Cabin, type Station } from "./car-body";

/**
 * Detailed low-poly car silhouettes with vertex-baked colours and separate
 * glossy glass, headlight and taillight meshes so bodywork, trim, chrome and
 * tinted windows each catch light realistically while staying within a few
 * draw calls per car.
 *
 * Body space: origin at the chassis centre, -Z forward.
 */

export interface CarModel {
  body: THREE.BufferGeometry;
  /** Reflective dark tinted glass cabin/windows (optional for open vehicles like Sofa). */
  glass: THREE.BufferGeometry | null;
  /** Always lit front lamps. */
  head: THREE.BufferGeometry;
  /** Lights up when braking or at night. */
  tail: THREE.BufferGeometry;
  hub: number;
}

const TRIM = 0x20242a;
const DARK_TRIM = 0x15181d;
const CHROME = 0xd6dce2;
const PLATE = 0xf0ede2;
const LAMP = 0xfff5d6;

class Parts {
  private readonly solid: THREE.BufferGeometry[] = [];
  private readonly glassParts: THREE.BufferGeometry[] = [];
  private readonly heads: THREE.BufferGeometry[] = [];
  private readonly tails: THREE.BufferGeometry[] = [];

  add(geometry: THREE.BufferGeometry, color: number): this {
    this.solid.push(paint(geometry, color));
    return this;
  }

  addGlass(geometry: THREE.BufferGeometry): this {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    g.deleteAttribute("uv");
    this.glassParts.push(g);
    return this;
  }

  /** `tilt` leans the box about its width: negative rises towards the back. */
  box(size: [number, number, number], at: [number, number, number], color: number, tilt = 0): this {
    return this.add(slab(size, at, tilt), color);
  }

  /** A finished body and its windows. */
  shell(shell: CarBody): this {
    const { body, glass } = shell.finish();
    this.solid.push(body);
    if (glass) this.glassParts.push(glass);
    return this;
  }

  /** Something already painted. */
  raw(geometry: THREE.BufferGeometry): this {
    this.solid.push(geometry);
    return this;
  }

  glassBox(size: [number, number, number], at: [number, number, number]): this {
    return this.addGlass(slab(size, at));
  }

  /** Door mirrors: a stalk and a rounded cup. */
  mirrors(x: number, y: number, z: number, color: number, scale = 1): this {
    for (const s of [-1, 1]) {
      this.box([0.12 * scale, 0.025, 0.05], [s * (x - 0.02), y - 0.04, z - 0.045], DARK_TRIM);
      const at = [s * (x + 0.07 * scale), y, z] as const;
      const cup = new THREE.SphereGeometry(0.1 * scale, 10, 6, 0, Math.PI).rotateY(Math.PI).scale(1, 0.7, 0.75).translate(...at);
      this.add(cup, color);
      this.add(new THREE.CircleGeometry(0.1 * scale, 10).scale(1, 0.7, 1).translate(...at), DARK_TRIM);
      this.add(new THREE.CircleGeometry(0.086 * scale, 10).scale(1, 0.68, 1).translate(at[0], at[1], at[2] + 0.004), 0x9db2c0);
    }
    return this;
  }

  /** Lamps that wrap round the corners: `turn` swings their outer ends back. */
  lamps(kind: "head" | "tail", size: [number, number, number], at: [number, number, number], turn: number): this {
    const back = Math.sign(at[2]);
    for (const s of [-1, 1]) {
      const place = (g: THREE.BufferGeometry) => g.rotateY(s * back * turn).translate(s * at[0], at[1], at[2]);
      this.add(place(new THREE.BoxGeometry(size[0] + 0.05, size[1] + 0.045, size[2] * 0.9)), DARK_TRIM);
      const lamp = place(new THREE.BoxGeometry(size[0], size[1], size[2] + 0.02));
      (kind === "head" ? this.heads : this.tails).push(paint(lamp, kind === "head" ? LAMP : 0xffffff));
    }
    return this;
  }

  /** Everything in one mesh, with the glass painted `glass`. */
  merged(glass: number): THREE.BufferGeometry {
    return mergeGeometries([...this.solid, ...this.glassParts.map((g) => paint(g, glass))]);
  }

  /** The same box on both sides of the car. */
  pair(size: [number, number, number], at: [number, number, number], color: number, tilt = 0): this {
    this.box(size, at, color, tilt);
    return this.box(size, [-at[0], at[1], at[2]], color, tilt);
  }

  head(size: [number, number, number], at: [number, number, number]): this {
    for (const s of at[0] === 0 ? [1] : [-1, 1]) this.heads.push(paint(slab(size, [at[0] * s, at[1], at[2]]), LAMP));
    return this;
  }

  tail(size: [number, number, number], at: [number, number, number]): this {
    for (const s of [-1, 1]) this.tails.push(paint(slab(size, [at[0] * s, at[1], at[2]]), 0xffffff));
    return this;
  }

  finish(hub = 0xc5cdd6): CarModel {
    return {
      body: mergeGeometries(this.solid),
      glass: this.glassParts.length > 0 ? mergeGeometries(this.glassParts) : null,
      head: mergeGeometries(this.heads),
      tail: mergeGeometries(this.tails),
      hub,
    };
  }
}

function slab(size: [number, number, number], at: [number, number, number], tilt = 0): THREE.BufferGeometry {
  return new THREE.BoxGeometry(...size).rotateX(tilt).translate(...at);
}


/** Shorthand for a cross-section: z, half-width, then sill, crease, shoulder and deck heights. */
const cut = (z: number, w: number, low: number, crease: number, shoulder: number, deck: number, inset = 0.86): Station =>
  ({ z, w, low, crease, shoulder, deck, inset });

// --- The cars ---------------------------------------------------------------

export const HATCHBACK_CABIN: Cabin = { base: [-0.98, 1.9], roof: [-0.16, 1.42], yBase: 0.35, yRoof: 0.83, wBase: 0.79, wRoof: 0.61, tuck: 0.95, windows: [0.46], pillar: [0.1, 0.17] };
export const MUSCLE_CABIN: Cabin = { base: [-0.5, 1.72], roof: [0.2, 0.98], yBase: 0.37, yRoof: 0.77, wBase: 0.8, wRoof: 0.6, tuck: 0.94, windows: [0.64], pillar: [0.11, 0.24] };
export const OFF_ROADER_CABIN: Cabin = { base: [-0.68, 2.02], roof: [-0.3, 1.92], yBase: 0.52, yRoof: 1.12, wBase: 0.86, wRoof: 0.77, tuck: 0.98, windows: [0.36, 0.7], pillar: [0.07, 0.06] };
export const BUS_CABIN: Cabin = { base: [-5.16, 5.14], roof: [-5, 5.06], yBase: 0.56, yRoof: 2.06, wBase: 1.23, wRoof: 1.18, tuck: 1, windows: [0.1, 0.23, 0.36, 0.49, 0.62, 0.75, 0.88], pillar: [0.012, 0.02] };

export function buildHatchback(): CarModel {
  const red = 0xd9472b;
  const cream = 0xf1ead9;
  const shell = new CarBody([
    cut(-2.08, 0.7, -0.24, -0.06, 0.04, 0.09, 0.84),
    cut(-1.99, 0.83, -0.33, -0.03, 0.12, 0.18),
    cut(-1.62, 0.88, -0.36, 0.02, 0.19, 0.26),
    cut(-0.9, 0.89, -0.36, 0.05, 0.27, 0.34),
    cut(0.7, 0.9, -0.36, 0.07, 0.3, 0.36),
    cut(1.6, 0.89, -0.35, 0.09, 0.32, 0.38),
    cut(1.98, 0.83, -0.32, 0.06, 0.31, 0.37),
    cut(2.08, 0.74, -0.26, 0.02, 0.27, 0.33),
  ], { y: -0.28, axles: [-1.36, 1.36], arch: 0.41, flare: 0.045, tub: 0.62 }, red)
    .cabin(HATCHBACK_CABIN, { color: red, roof: cream });
  return new Parts()
    .shell(shell)
    // Spoiler over the hatch, and a stub aerial.
    .box([1.1, 0.03, 0.2], [0, 0.775, 1.52], red, 0.2)
    .box([0.03, 0.08, 0.1], [0, 0.88, 1.12], DARK_TRIM, -0.4)
    // Face: a slim grille between the lamps and a wide intake below.
    .box([0.62, 0.07, 0.05], [0, 0, -2.075], DARK_TRIM)
    .box([1.06, 0.12, 0.06], [0, -0.2, -2.07], DARK_TRIM)
    .box([1.36, 0.035, 0.16], [0, -0.3, -2.02], DARK_TRIM)
    .box([0.44, 0.1, 0.03], [0, -0.1, -2.1], PLATE)
    // Tail: dark valance, number plate, one exhaust.
    .box([1.4, 0.14, 0.12], [0, -0.24, 2.03], DARK_TRIM)
    .box([0.46, 0.1, 0.03], [0, 0.06, 2.085], PLATE)
    .add(new THREE.CylinderGeometry(0.045, 0.045, 0.14, 10).rotateX(Math.PI / 2).translate(0.46, -0.25, 2.08), CHROME)
    .pair([0.04, 0.07, 1.86], [0.87, -0.33, 0], DARK_TRIM)
    .pair([0.03, 0.03, 0.17], [0.9, 0.2, 0.32], DARK_TRIM)
    .mirrors(0.86, 0.42, -0.62, red)
    .lamps("head", [0.32, 0.11, 0.08], [0.53, 0.03, -2.06], 0.14)
    .lamps("tail", [0.17, 0.2, 0.05], [0.58, 0.11, 2.075], 0)
    .finish(0xcfd6de);
}

export function buildMuscleCar(): CarModel {
  const blue = 0x1f55b5;
  const white = 0xf2f1ea;
  const shell = new CarBody([
    cut(-2.36, 0.8, -0.24, -0.04, 0.12, 0.17, 0.9),
    cut(-2.26, 0.9, -0.34, 0, 0.17, 0.23, 0.88),
    cut(-1.5, 0.95, -0.38, 0.03, 0.22, 0.3),
    cut(-0.4, 0.93, -0.38, 0.06, 0.28, 0.36),
    cut(0.6, 0.94, -0.38, 0.09, 0.31, 0.38),
    cut(1.4, 0.98, -0.37, 0.12, 0.35, 0.41),
    cut(2.2, 0.92, -0.34, 0.1, 0.34, 0.41, 0.9),
    cut(2.34, 0.83, -0.28, 0.06, 0.29, 0.36, 0.92),
  ], { y: -0.33, axles: [-1.42, 1.42], arch: 0.44, flare: 0.05, tub: 0.62 }, blue)
    .cabin(MUSCLE_CABIN, { color: blue, roof: blue });
  for (const x of [-0.18, 0.18]) {
    shell.stripe(x - 0.11, x + 0.11, -2.34, -0.56, white);
    shell.stripe(x - 0.11, x + 0.11, 1.8, 2.33, white);
  }
  const parts = new Parts()
    .shell(shell)
    // Scoop on the bonnet, ducktail on the boot.
    .box([0.5, 0.09, 0.62], [0, 0.35, -1.1], blue, -0.06)
    .box([0.42, 0.05, 0.03], [0, 0.345, -1.42], DARK_TRIM)
    .box([1.6, 0.035, 0.22], [0, 0.435, 2.24], blue, 0.12)
    // One wide dark mouth holds the lamps.
    .box([1.5, 0.17, 0.05], [0, 0.04, -2.355], DARK_TRIM)
    .box([0.7, 0.02, 0.06], [0, 0.04, -2.37], CHROME)
    .box([1.56, 0.04, 0.16], [0, -0.3, -2.3], DARK_TRIM)
    .box([1.1, 0.08, 0.05], [0, -0.18, -2.355], DARK_TRIM)
    .box([1.5, 0.17, 0.05], [0, 0.17, 2.335], DARK_TRIM)
    .box([1.5, 0.14, 0.12], [0, -0.25, 2.29], DARK_TRIM)
    .box([0.46, 0.1, 0.03], [0, -0.03, 2.35], PLATE)
    .pair([0.03, 0.06, 1.94], [0.92, -0.34, 0], DARK_TRIM)
    .pair([0.02, 0.09, 0.26], [0.955, 0.02, -0.72], DARK_TRIM)
    .pair([0.03, 0.03, 0.17], [0.945, 0.22, 0.5], CHROME)
    .mirrors(0.88, 0.44, -0.12, blue)
    .head([0.17, 0.12, 0.05], [0.62, 0.04, -2.37])
    .head([0.13, 0.1, 0.05], [0.43, 0.04, -2.37])
    .tail([0.17, 0.1, 0.04], [0.62, 0.17, 2.35])
    .tail([0.17, 0.1, 0.04], [0.41, 0.17, 2.35])
    .tail([0.17, 0.1, 0.04], [0.2, 0.17, 2.35]);
  for (const x of [-0.56, -0.44, 0.44, 0.56]) {
    parts.add(new THREE.CylinderGeometry(0.045, 0.045, 0.14, 10).rotateX(Math.PI / 2).translate(x, -0.29, 2.34), CHROME);
  }
  // The stripes carry on over the roof.
  for (const x of [-0.18, 0.18]) parts.box([0.22, 0.012, 0.6], [x, 0.795, 0.6], white);
  return parts.finish(0xdce1e6);
}

export function buildOffRoader(): CarModel {
  const sand = 0xcfa650;
  const shell = new CarBody([
    cut(-2.06, 0.8, -0.12, 0.2, 0.4, 0.44, 0.94),
    cut(-1.98, 0.86, -0.16, 0.24, 0.43, 0.48, 0.94),
    cut(-0.7, 0.88, -0.2, 0.26, 0.46, 0.52, 0.94),
    cut(1.98, 0.88, -0.18, 0.26, 0.47, 0.53, 0.96),
    cut(2.08, 0.84, -0.12, 0.24, 0.45, 0.51, 0.96),
  ], { y: -0.36, axles: [-1.36, 1.36], arch: 0.55, flare: 0.06, tub: 0.62 }, sand)
    .cabin(OFF_ROADER_CABIN, { color: sand, roof: 0xf0ebdc })
    .archTrim(0.08, TRIM);
  const parts = new Parts()
    .shell(shell)
    .box([1.78, 0.2, 0.24], [0, -0.1, -2.12], TRIM)
    .box([1.78, 0.2, 0.22], [0, -0.1, 2.12], TRIM)
    .box([0.9, 0.06, 0.2], [0, -0.23, -2.04], CHROME)
    // Face: one dark panel with the slats and round-shouldered lamps in it.
    .box([1.5, 0.27, 0.05], [0, 0.23, -2.06], DARK_TRIM)
    .pair([0.12, 0.03, 1.72], [0.92, -0.27, 0], TRIM)
    .pair([0.03, 0.035, 0.17], [0.9, 0.37, 0.12], DARK_TRIM)
    .pair([0.03, 0.035, 0.17], [0.9, 0.37, 1.05], DARK_TRIM)
    .mirrors(0.95, 0.66, -0.46, TRIM, 1.3)
    // Luggage on the roof.
    .pair([0.04, 0.04, 2], [0.66, 1.22, 0.8], TRIM)
    .box([0.5, 0.24, 0.7], [-0.3, 1.31, 1.2], 0x8a5a36)
    .box([0.62, 0.18, 0.5], [0.24, 1.28, 0.5], 0x55697a)
    .box([0.46, 0.11, 0.03], [0, -0.1, 2.24], PLATE)
    .head([0.25, 0.19, 0.06], [0.6, 0.23, -2.08])
    .head([0.15, 0.11, 0.07], [0.3, 1.2, -0.14])
    .tail([0.13, 0.3, 0.05], [0.72, 0.28, 2.09]);
  for (let x = -0.35; x <= 0.36; x += 0.14) parts.box([0.05, 0.19, 0.05], [x, 0.23, -2.08], sand);
  for (const z of [-0.1, 0.8, 1.7]) parts.box([1.36, 0.035, 0.05], [0, 1.19, z], TRIM);
  const spare = new THREE.CylinderGeometry(0.38, 0.38, 0.2, 18).rotateX(Math.PI / 2).translate(0, 0.42, 2.18);
  const cap = new THREE.CylinderGeometry(0.25, 0.25, 0.22, 16).rotateX(Math.PI / 2).translate(0, 0.42, 2.19);
  return parts.add(spare, 0x181b20).add(cap, sand).finish(0xe6e2d6);
}

export function buildBus(): CarModel {
  const orange = 0xdd6b27;
  const cream = 0xf0e8d4;
  const shell = new CarBody([
    cut(-5.24, 1.12, -0.26, 0.14, 0.5, 0.54, 0.98),
    cut(-5.12, 1.23, -0.32, 0.16, 0.52, 0.58, 0.98),
    cut(0, 1.25, -0.34, 0.24, 0.53, 0.58, 0.98),
    cut(5.1, 1.24, -0.32, 0.24, 0.52, 0.58, 0.98),
    cut(5.2, 1.16, -0.26, 0.24, 0.5, 0.54, 0.98),
  ], { y: -0.3, axles: [-3, 3], arch: 0.62, flare: 0, tub: 0.88 }, orange)
    .cabin(BUS_CABIN, { color: cream, roof: cream });
  const parts = new Parts()
    .shell(shell)
    .box([1.7, 0.2, 0.05], [0, 1.9, -5.13], DARK_TRIM) // destination board
    .box([1.6, 0.26, 2.2], [0, 2.18, 2.4], 0xd8d0bd) // cooling unit
    .box([2.36, 0.2, 0.16], [0, -0.22, -5.2], TRIM)
    .box([2.36, 0.2, 0.16], [0, -0.22, 5.16], TRIM)
    .box([1.3, 0.16, 0.05], [0, 0.1, -5.24], DARK_TRIM)
    .box([0.52, 0.11, 0.03], [0, -0.2, 5.25], PLATE)
    .pair([0.012, 0.09, 10], [1.256, 0.4, 0], cream)
    .pair([0.1, 0.42, 0.18], [1.4, 1.3, -5.2], TRIM)
    .pair([0.18, 0.04, 0.05], [1.32, 1.54, -5.16], TRIM)
    .lamps("head", [0.36, 0.17, 0.08], [0.86, 0.12, -5.22], 0.16)
    .head([1.2, 0.11, 0.04], [0, 1.9, -5.15])
    .tail([0.2, 0.4, 0.06], [0.98, 0.2, 5.19]);
  // Doors on the kerb side.
  for (const z of [-4.36, 0.3]) {
    parts.box([0.02, 1.94, 1.16], [1.255, 0.82, z], DARK_TRIM, 0);
    for (const half of [-0.28, 0.28]) parts.glassBox([0.03, 1.74, 0.48], [1.258, 0.84, z + half]);
  }
  return parts.finish(0xc9ced2);
}

/** The shapes everyone else drives. Paint is white, so each car can tint it; `y` 0 is the road. */
export function buildTrafficCar(kind: "car" | "taxi" | "van" | "bus"): THREE.BufferGeometry {
  const paintwork = 0xffffff;
  const [w, l, axle, r] = { car: [0.88, 2.15, 1.32, 0.34], taxi: [0.89, 2.2, 1.36, 0.34], van: [0.98, 2.6, 1.65, 0.36], bus: [1.24, 5.2, 3.2, 0.48] }[kind];
  const wheels = { y: r, axles: [-axle, axle], arch: r + 0.08, flare: kind === "bus" ? 0 : 0.03, tub: w - 0.28 };
  const parts = new Parts();
  const lampY = { car: 0.66, taxi: 0.66, van: 0.72, bus: 0.68 }[kind];
  if (kind === "bus") {
    parts.shell(new CarBody([
      cut(-l - 0.02, w * 0.92, 0.34, 0.7, 1.14, 1.18, 0.98), cut(-l + 0.12, w, 0.28, 0.72, 1.16, 1.22, 0.98),
      cut(l - 0.12, w, 0.28, 0.74, 1.16, 1.22, 0.98), cut(l, w * 0.94, 0.34, 0.74, 1.14, 1.18, 0.98),
    ], wheels, paintwork, paintwork).cabin(
      { base: [-l + 0.02, l - 0.04], roof: [-l + 0.16, l - 0.1], yBase: 1.2, yRoof: 2.78, wBase: w, wRoof: w * 0.95, tuck: 1, windows: [0.12, 0.27, 0.42, 0.57, 0.72, 0.87], pillar: [0.012, 0.02] },
      { color: paintwork, roof: 0xe9e6dc }));
    parts.box([1.6, 0.24, 0.05], [0, 2.56, -l + 0.08], 0xf0c04a);
  } else if (kind === "van") {
    parts.shell(new CarBody([
      cut(-l - 0.02, w * 0.84, 0.42, 0.66, 0.88, 0.94, 0.88), cut(-l + 0.12, w * 0.95, 0.3, 0.68, 0.96, 1.02),
      cut(-1.75, w, 0.27, 0.72, 1.1, 1.17, 0.9), cut(l - 0.1, w, 0.27, 0.76, 1.14, 1.2, 0.96), cut(l, w * 0.95, 0.32, 0.76, 1.12, 1.18, 0.97),
    ], wheels, paintwork).cabin(
      { base: [-1.95, l - 0.02], roof: [-1.2, l - 0.08], yBase: 1.15, yRoof: 2.16, wBase: w * 0.96, wRoof: w * 0.86, tuck: 1, windows: [], pillar: [0.07, 0.7] },
      { color: paintwork, roof: paintwork }));
  } else {
    parts.shell(new CarBody([
      cut(-l - 0.02, w * 0.8, 0.36, 0.58, 0.7, 0.75, 0.86), cut(-l + 0.12, w * 0.94, 0.27, 0.6, 0.76, 0.83),
      cut(-1.1, w, 0.25, 0.67, 0.88, 0.95), cut(0.8, w, 0.25, 0.7, 0.92, 0.98), cut(1.6, w * 0.99, 0.26, 0.71, 0.94, 1),
      cut(l - 0.1, w * 0.94, 0.28, 0.69, 0.92, 0.98), cut(l, w * 0.83, 0.34, 0.66, 0.86, 0.92),
    ], wheels, paintwork).cabin(
      { base: [-0.98, 1.72], roof: [-0.2, 1.02], yBase: 0.96, yRoof: 1.44, wBase: 0.77, wRoof: 0.59, tuck: 0.95, windows: [0.5], pillar: [0.11, 0.19] },
      { color: paintwork, roof: paintwork }));
    parts.mirrors(0.84, 1.04, -0.6, TRIM);
  }
  if (kind === "taxi") {
    parts.box([0.6, 0.17, 0.22], [0, 1.53, 0.3], 0xfff3c4);
    for (let i = 0; i < 10; i++) parts.pair([0.012, 0.09, 0.14], [0.895, 0.79 - (i % 2) * 0.09, -0.68 + i * 0.14], DARK_TRIM);
  }
  const x = w - 0.32;
  parts
    .box([w * 1.5, 0.12, 0.1], [0, 0.36, -l], DARK_TRIM).box([w * 1.5, 0.12, 0.1], [0, 0.36, l - 0.02], DARK_TRIM)
    .box([w * 0.8, 0.1, 0.05], [0, lampY - 0.03, -l - 0.01], DARK_TRIM).box([0.44, 0.1, 0.03], [0, lampY - 0.06, l + 0.01], PLATE)
    .pair([0.34, 0.12, 0.06], [x, lampY, -l - 0.01], 0xfff4cf).pair([0.34, 0.12, 0.06], [x, lampY + 0.06, l], 0x9c1712);
  const wheel = buildWheel(r, 0.22, 0xb4bcc4, 12);
  for (const side of [-1, 1]) for (const end of [-1, 1]) parts.raw(wheel.clone().translate(side * (w - 0.1), r, end * axle));
  // Windows are painted on here: one mesh serves every car of the kind.
  return parts.merged(0x101a24);
}

export function buildSofa(): CarModel {
  const teal = 0x2b8a86;
  const seat = 0x37a39c;
  const wood = 0x9a6638;
  const parts = new Parts()
    .box([1.5, 0.09, 2.44], [0, -0.22, 0], wood)
    .box([1.3, 0.02, 1.0], [0, -0.165, -0.68], 0xb5443a)
    .box([1.66, 0.3, 0.94], [0, 0, 0.62], teal)
    .pair([0.27, 0.56, 0.98], [0.7, 0.1, 0.62], teal)
    .box([1.66, 0.82, 0.27], [0, 0.26, 1.1], teal, 0.1)
    .pair([0.55, 0.17, 0.72], [0.28, 0.22, 0.52], seat)
    .pair([0.54, 0.46, 0.17], [0.28, 0.5, 0.93], seat, 0.16)
    .box([0.36, 0.34, 0.12], [-0.38, 0.45, 0.72], 0xe6b23c, 0.4)
    .box([1.12, 0.06, 0.62], [0, 0.12, -0.74], wood)
    .pair([0.06, 0.3, 0.06], [0.48, -0.04, -0.98], wood)
    .pair([0.06, 0.3, 0.06], [0.48, -0.04, -0.5], wood)
    .box([0.34, 0.05, 0.24], [0.26, 0.175, -0.72], 0xe9e2d0)
    .pair([0.05, 0.16, 0.05], [0.44, 0.22, -0.92], TRIM)
    .head([0.2, 0.17, 0.2], [0.44, 0.36, -0.92])
    .tail([0.26, 0.09, 0.05], [0.56, -0.08, 1.12]);
  const column = new THREE.CylinderGeometry(0.025, 0.025, 0.5, 6).rotateX(-0.7).translate(-0.02, 0.3, -0.22);
  const wheel = new THREE.TorusGeometry(0.19, 0.028, 6, 14).rotateX(-0.75).translate(-0.02, 0.48, -0.06);
  const pole = new THREE.CylinderGeometry(0.02, 0.02, 1.35, 6).translate(0.68, 0.48, 1.3);
  const shade = new THREE.CylinderGeometry(0.12, 0.25, 0.28, 10).translate(0.68, 1.25, 1.3);
  const pot = new THREE.CylinderGeometry(0.09, 0.06, 0.13, 8).translate(-0.12, 0.215, -0.78);
  const plant = new THREE.IcosahedronGeometry(0.14, 0).translate(-0.12, 0.38, -0.78);
  return parts
    .add(column, TRIM)
    .add(wheel, TRIM)
    .add(pole, 0xb58d3f)
    .add(shade, 0xf6e3b0)
    .add(pot, 0xc4623d)
    .add(plant, 0x4f8a45)
    .finish(0xd8b25a);
}

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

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
const AMBER = 0xe89c28;
const LAMP = 0xfff5d6;

type Side = [number, number];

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

/** Bakes one colour in and drops what merging cannot carry. */
export function paint(geometry: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.deleteAttribute("uv");
  const c = new THREE.Color(color);
  const colors = new Float32Array(g.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

/** A body side: the outline above the sills, then real wheel arches cut below. */
function flank(outlinePts: Side[], axle: number, archY: number, archRadius: number): THREE.Shape {
  const side = new THREE.Shape();
  outlinePts.forEach(([z, y], i) => (i ? side.lineTo(z, y) : side.moveTo(z, y)));
  side.lineTo(axle + archRadius, archY);
  side.absarc(axle, archY, archRadius, 0, Math.PI, false);
  side.lineTo(-axle + archRadius, archY);
  side.absarc(-axle, archY, archRadius, 0, Math.PI, false);
  side.closePath();
  return side;
}

function outline(points: Side[]): THREE.Shape {
  const shape = new THREE.Shape();
  points.forEach(([z, y], i) => (i ? shape.lineTo(z, y) : shape.moveTo(z, y)));
  shape.closePath();
  return shape;
}

/** Extrudes a side profile (x = along the car, y = up) across the car's width. */
function acrossCar(shape: THREE.Shape, width: number, bevel: number, bevelSegments = 2): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2,
    bevelEnabled: true,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments,
    curveSegments: 10,
  });
  return geometry.translate(0, 0, -(width / 2 - bevel)).rotateY(-Math.PI / 2);
}

/** Narrows a shape towards its top, so a cabin leans inwards. */
function taperTop(geometry: THREE.BufferGeometry, y0: number, y1: number, narrow: number): THREE.BufferGeometry {
  const p = geometry.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    const t = THREE.MathUtils.clamp((p.getY(i) - y0) / (y1 - y0), 0, 1);
    p.setX(i, p.getX(i) * (1 - t * (1 - narrow)));
  }
  geometry.computeVertexNormals();
  return geometry;
}

function wheelArchTrim(axleZ: number, archY: number, radius: number, xOffset: number): THREE.BufferGeometry {
  const g = new THREE.TorusGeometry(radius, 0.036, 5, 9, Math.PI);
  g.rotateY(Math.PI / 2);
  g.translate(xOffset, archY, axleZ);
  return g;
}

// --- The cars ---------------------------------------------------------------

export function buildHatchback(): CarModel {
  const red = 0xd9472b;
  const cream = 0xf1ead9;
  const side = flank(
    [[-2.03, -0.24], [-2.07, 0.04], [-1.92, 0.18], [-0.82, 0.31], [1.74, 0.37], [2.01, 0.3], [2.05, -0.2], [1.78, -0.26]],
    1.36, -0.28, 0.42,
  );
  const glass = outline([[-0.84, 0.29], [-0.18, 0.75], [1.28, 0.77], [1.78, 0.35]]);
  const parts = new Parts()
    .add(acrossCar(side, 1.64, 0.055), red)
    .addGlass(taperTop(acrossCar(glass, 1.44, 0.025, 1), 0.3, 0.77, 0.81))
    // Sculpted roof panel + rear hatch spoiler + shark-fin antenna
    .box([1.18, 0.055, 1.48], [0, 0.79, 0.56], cream)
    .box([1.22, 0.05, 0.3], [0, 0.79, 1.41], red, -0.14)
    .box([0.05, 0.07, 0.16], [0, 0.84, 1.15], DARK_TRIM, -0.22)
    // A, B, C pillars so greenhouse reads like framed glass instead of a plastic block
    .pair([0.07, 0.56, 0.09], [0.64, 0.53, -0.49], red, 0.92)
    .pair([0.06, 0.46, 0.11], [0.66, 0.54, 0.44], DARK_TRIM)
    .pair([0.08, 0.5, 0.22], [0.65, 0.54, 1.45], red, -0.74)
    // Front & rear bumpers, chin splitter, rear diffuser
    .box([1.7, 0.15, 0.22], [0, -0.19, -2.01], TRIM)
    .box([1.62, 0.04, 0.14], [0, -0.27, -2.08], DARK_TRIM)
    .box([1.7, 0.18, 0.22], [0, -0.17, 1.99], TRIM)
    .box([1.24, 0.07, 0.12], [0, -0.24, 2.08], DARK_TRIM)
    // Side skirts + door trim + door handles
    .pair([0.08, 0.09, 1.88], [0.81, -0.25, 0], TRIM)
    .pair([0.03, 0.04, 1.82], [0.835, -0.02, 0.04], TRIM)
    .pair([0.04, 0.04, 0.16], [0.835, 0.19, 0.12], DARK_TRIM)
    // Front grille with chrome bar & lower intake
    .box([0.92, 0.16, 0.06], [0, 0.04, -2.07], DARK_TRIM)
    .box([0.86, 0.025, 0.07], [0, 0.05, -2.08], CHROME)
    .box([1.14, 0.09, 0.06], [0, -0.16, -2.11], DARK_TRIM)
    // Rear hatch trim, license plate surround, rear wiper, chrome exhaust
    .box([0.54, 0.15, 0.04], [0, 0.01, 2.07], DARK_TRIM)
    .box([0.46, 0.11, 0.03], [0, 0.01, 2.095], PLATE)
    .box([0.46, 0.11, 0.03], [0, -0.14, -2.115], PLATE)
    .box([0.38, 0.022, 0.025], [0.06, 0.42, 1.76], DARK_TRIM) // rear wiper
    .add(new THREE.CylinderGeometry(0.048, 0.048, 0.18, 8).rotateX(Math.PI / 2).translate(0.48, -0.24, 2.1), CHROME)
    // Side mirrors with stalks
    .pair([0.11, 0.04, 0.06], [0.78, 0.37, -0.5], DARK_TRIM)
    .pair([0.18, 0.11, 0.11], [0.89, 0.41, -0.5], red)
    // Headlight & taillight bezels + amber indicators
    .pair([0.40, 0.18, 0.06], [0.60, 0.05, -2.06], DARK_TRIM)
    .pair([0.11, 0.12, 0.07], [0.78, 0.05, -2.065], AMBER)
    .pair([0.44, 0.21, 0.06], [0.60, 0.17, 2.06], DARK_TRIM)
    .head([0.30, 0.12, 0.07], [0.57, 0.05, -2.08])
    .tail([0.36, 0.15, 0.06], [0.60, 0.17, 2.08]);
  // Subtle wheel arch fender flares
  for (const sx of [-1, 1]) {
    for (const az of [-1.36, 1.36]) {
      parts.add(wheelArchTrim(az, -0.27, 0.42, sx * 0.815), TRIM);
    }
  }
  return parts.finish(0xcfd6de);
}

export function buildMuscleCar(): CarModel {
  const blue = 0x1f55b5;
  const white = 0xf2f1ea;
  const side = flank(
    [[-2.27, -0.2], [-2.33, 0.1], [-2.21, 0.22], [-0.5, 0.34], [1.9, 0.41], [2.31, 0.38], [2.33, -0.14], [1.88, -0.25]],
    1.42, -0.27, 0.45,
  );
  const glass = outline([[-0.5, 0.32], [0.12, 0.71], [0.98, 0.73], [2.02, 0.39]]);
  const parts = new Parts()
    .add(acrossCar(side, 1.78, 0.055), blue)
    .addGlass(taperTop(acrossCar(glass, 1.5, 0.025, 1), 0.32, 0.73, 0.79))
    .box([1.18, 0.055, 0.98], [0, 0.74, 0.56], blue)
    // Pillars & fastback quarter louvers
    .pair([0.07, 0.52, 0.09], [0.67, 0.52, -0.18], blue, 0.96)
    .pair([0.06, 0.42, 0.1], [0.69, 0.53, 0.58], DARK_TRIM)
    .pair([0.1, 0.44, 0.44], [0.68, 0.55, 1.46], blue, -0.58)
    // Hood scoop, vents, chin spoiler & tail wing
    .box([0.62, 0.12, 0.64], [0, 0.35, -1.12], blue, -0.065)
    .box([0.52, 0.07, 0.04], [0, 0.35, -1.45], DARK_TRIM)
    .box([1.58, 0.05, 0.32], [0, 0.51, 2.18], blue, -0.16)
    .pair([0.05, 0.13, 0.12], [0.66, 0.44, 2.2], blue)
    .box([1.82, 0.14, 0.22], [0, -0.2, -2.26], TRIM)
    .box([1.74, 0.05, 0.16], [0, -0.27, -2.33], DARK_TRIM)
    // Chrome-framed front grille & lower scoop
    .box([1.44, 0.20, 0.06], [0, 0.08, -2.32], CHROME)
    .box([1.36, 0.15, 0.07], [0, 0.08, -2.33], DARK_TRIM)
    .box([1.32, 0.025, 0.08], [0, 0.08, -2.34], CHROME)
    // Rear fascia, dark taillight panel, diffuser & quad chrome exhausts
    .box([1.82, 0.16, 0.22], [0, -0.16, 2.30], TRIM)
    .box([1.62, 0.21, 0.06], [0, 0.22, 2.37], DARK_TRIM)
    .box([0.46, 0.11, 0.03], [0, 0.02, 2.39], PLATE)
    .pair([0.09, 0.08, 0.18], [0.46, -0.25, 2.38], CHROME)
    .pair([0.09, 0.08, 0.18], [0.61, -0.25, 2.38], CHROME)
    // Side skirts, fender vent, door handles & mirrors
    .pair([0.08, 0.09, 1.94], [0.89, -0.24, 0], TRIM)
    .pair([0.04, 0.14, 0.22], [0.895, 0.08, -0.78], DARK_TRIM)
    .pair([0.04, 0.04, 0.16], [0.90, 0.22, 0.28], CHROME)
    .pair([0.1, 0.04, 0.06], [0.84, 0.38, -0.22], DARK_TRIM)
    .pair([0.2, 0.11, 0.12], [0.95, 0.42, -0.22], blue)
    // Quad headlights & bold muscle taillights
    .head([0.24, 0.12, 0.07], [0.70, 0.08, -2.37])
    .head([0.16, 0.11, 0.07], [0.44, 0.08, -2.37])
    .tail([0.52, 0.13, 0.06], [0.54, 0.22, 2.40]);
  for (const x of [-0.17, 0.17]) {
    parts.box([0.2, 0.02, 1.72], [x, 0.34, -1.36], white, -0.065);
    parts.box([0.2, 0.02, 0.99], [x, 0.775, 0.56], white);
    parts.box([0.2, 0.02, 0.32], [x, 0.54, 2.18], white, -0.16);
  }
  for (const sx of [-1, 1]) {
    for (const az of [-1.42, 1.42]) {
      parts.add(wheelArchTrim(az, -0.26, 0.45, sx * 0.885), TRIM);
    }
  }
  return parts.finish(0xdce1e6);
}

export function buildOffRoader(): CarModel {
  const sand = 0xcfa650;
  const side = flank(
    [[-2.0, -0.2], [-2.06, 0.14], [-2.0, 0.42], [-0.66, 0.5], [2.02, 0.52], [2.06, -0.18], [1.93, -0.28]],
    1.36, -0.3, 0.55,
  );
  const glass = outline([[-0.6, 0.48], [-0.24, 1.02], [1.94, 1.04], [2.0, 0.5]]);
  const parts = new Parts()
    .add(acrossCar(side, 1.74, 0.05), sand)
    .addGlass(taperTop(acrossCar(glass, 1.6, 0.02, 1), 0.5, 1.04, 0.9))
    .box([1.48, 0.08, 2.2], [0, 1.07, 0.88], 0xf0ebdc)
    .box([1.84, 0.22, 0.22], [0, -0.12, -2.1], TRIM)
    .box([1.84, 0.2, 0.22], [0, -0.12, 2.1], TRIM)
    .box([1.1, 0.09, 0.22], [0, -0.26, -1.98], CHROME) // front skid plate
    .box([1.14, 0.22, 0.06], [0, 0.22, -2.06], DARK_TRIM) // grille
    .pair([0.07, 0.62, 0.07], [0.42, 0.16, -2.24], TRIM) // bull bar
    .box([0.98, 0.07, 0.07], [0, 0.46, -2.24], TRIM)
    .pair([0.2, 0.06, 1.7], [0.92, -0.24, 0], TRIM) // side steps
    .pair([0.22, 0.2, 0.13], [0.98, 0.62, -0.42], TRIM)
    .pair([0.04, 0.05, 0.16], [0.89, 0.34, 0.15], DARK_TRIM) // door handles
    .pair([0.04, 0.05, 0.16], [0.89, 0.34, 1.05], DARK_TRIM)
    .box([0.09, 0.68, 0.11], [-0.90, 0.72, -0.42], DARK_TRIM) // snorkel
    .pair([0.06, 0.1, 2.0], [0.66, 1.2, 0.88], TRIM) // roof rack
    .box([0.5, 0.26, 0.7], [-0.3, 1.28, 1.2], 0x8a5a36)
    .box([0.62, 0.2, 0.5], [0.24, 1.25, 0.5], 0x55697a)
    .box([0.46, 0.11, 0.03], [0, -0.12, 2.22], PLATE)
    .head([0.26, 0.2, 0.08], [0.7, 0.22, -2.07])
    .head([0.17, 0.13, 0.08], [0.24, 1.2, -0.16])
    .tail([0.16, 0.34, 0.06], [0.76, 0.24, 2.09]);
  // Vertical grille slats
  for (let gx = -0.42; gx <= 0.43; gx += 0.17) parts.box([0.035, 0.18, 0.08], [gx, 0.22, -2.07], TRIM);
  for (const z of [0.1, 0.88, 1.66]) parts.box([1.36, 0.05, 0.07], [0, 1.16, z], TRIM);
  for (const z of [-0.38, 0.5, 1.28, 1.92]) parts.pair([0.06, 0.54, 0.1], [0.76, 0.77, z], sand);
  for (const sx of [-1, 1]) {
    for (const az of [-1.36, 1.36]) {
      parts.add(wheelArchTrim(az, -0.29, 0.55, sx * 0.875), TRIM);
    }
  }
  const spare = new THREE.CylinderGeometry(0.4, 0.4, 0.22, 16).rotateX(Math.PI / 2).translate(0, 0.42, 2.2);
  const cap = new THREE.CylinderGeometry(0.22, 0.22, 0.24, 12).rotateX(Math.PI / 2).translate(0, 0.42, 2.21);
  return parts.add(spare, 0x181b20).add(cap, sand).finish(0xe6e2d6);
}

export function buildBus(): CarModel {
  const orange = 0xdd6b27;
  const cream = 0xf0e8d4;
  const side = flank([[-5.14, -0.3], [-5.18, 0.72], [5.18, 0.72], [5.16, -0.3], [3.7, -0.3]], 3, -0.3, 0.62);
  const parts = new Parts()
    .add(acrossCar(side, 2.5, 0.045), orange)
    .addGlass(slab([2.44, 0.92, 10.26], [0, 1.16, 0]))
    .box([2.5, 0.54, 10.34], [0, 1.88, 0], cream)
    .box([2.2, 0.1, 9.6], [0, 2.19, 0], 0xd8d0bd)
    .box([2.52, 0.08, 10.3], [0, 0.74, 0], cream)
    .box([2.3, 0.05, 0.06], [0, 0.36, -5.21], cream)
    .box([1.7, 0.32, 0.06], [0, 1.9, -5.18], DARK_TRIM) // destination board
    .box([1.5, 0.7, 1.8], [0, 2.4, 2.6], 0xd8d0bd) // cooling unit
    .box([2.54, 0.26, 0.22], [0, -0.2, -5.14], TRIM)
    .box([2.54, 0.26, 0.22], [0, -0.2, 5.14], TRIM)
    .box([1.4, 0.26, 0.06], [0, 0.06, -5.19], DARK_TRIM) // front grille
    .box([0.52, 0.12, 0.03], [0, -0.18, 5.26], PLATE)
    .pair([0.1, 0.5, 0.22], [1.42, 1.25, -5.1], TRIM) // mirrors
    .pair([0.18, 0.05, 0.05], [1.33, 1.5, -5.08], TRIM)
    .head([0.4, 0.22, 0.08], [0.88, 0.14, -5.19])
    .head([1.2, 0.16, 0.05], [0, 1.9, -5.2])
    .tail([0.28, 0.44, 0.08], [1.02, 0.2, 5.19]);
  for (let z = -4.1; z <= 4.5; z += 1.42) parts.pair([0.05, 0.94, 0.12], [1.235, 1.16, z], cream);
  for (const z of [-4.4, 0.3]) parts.box([0.04, 1.66, 1.1], [1.255, 0.72, z], 0x263540);
  return parts.finish(0xc9ced2);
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

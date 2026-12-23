import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * The cars' looks: low-poly, built from a few extruded profiles and boxes with
 * their colours baked into the vertices, so a whole body is one draw call.
 *
 * Body space: origin at the chassis centre, -Z forward. The wheels are drawn
 * separately because they move.
 */

export interface CarModel {
  body: THREE.BufferGeometry;
  /** Always lit. */
  head: THREE.BufferGeometry;
  /** Lights up when braking. */
  tail: THREE.BufferGeometry;
  hub: number;
}

const TRIM = 0x24282e;
const GLASS = 0x1b3244;
const LAMP = 0xfff3cf;

type Side = [number, number];

class Parts {
  private readonly solid: THREE.BufferGeometry[] = [];
  private readonly heads: THREE.BufferGeometry[] = [];
  private readonly tails: THREE.BufferGeometry[] = [];

  add(geometry: THREE.BufferGeometry, color: number): this {
    this.solid.push(paint(geometry, color));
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

  finish(hub = 0xb9c2cc): CarModel {
    return {
      body: mergeGeometries(this.solid),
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
function flank(outline: Side[], axle: number, archY: number, archRadius: number): THREE.Shape {
  const side = new THREE.Shape();
  outline.forEach(([z, y], i) => (i ? side.lineTo(z, y) : side.moveTo(z, y)));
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
function acrossCar(shape: THREE.Shape, width: number, bevel: number): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2,
    bevelEnabled: true,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 1,
    curveSegments: 7,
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

// --- The cars ---------------------------------------------------------------

export function buildHatchback(): CarModel {
  const red = 0xd9472b;
  const cream = 0xf1ead9;
  const side = flank(
    [[-2.02, -0.24], [-2.06, 0.04], [-1.9, 0.17], [-0.82, 0.3], [1.72, 0.36], [2.0, 0.3], [2.04, -0.2], [1.78, -0.26]],
    1.36, -0.28, 0.42,
  );
  const glass = outline([[-0.86, 0.28], [-0.18, 0.74], [1.28, 0.76], [1.78, 0.34]]);
  return new Parts()
    .add(acrossCar(side, 1.62, 0.05), red)
    .add(taperTop(acrossCar(glass, 1.42, 0.02), 0.3, 0.76, 0.82), GLASS)
    .box([1.2, 0.06, 1.5], [0, 0.79, 0.56], cream)
    .box([1.22, 0.05, 0.3], [0, 0.79, 1.42], red, -0.12)
    .box([1.68, 0.16, 0.2], [0, -0.2, -2.02], TRIM)
    .box([1.68, 0.2, 0.2], [0, -0.18, 2.0], TRIM)
    .box([0.46, 0.12, 0.02], [0, 0, 2.1], cream)
    .pair([0.2, 0.13, 0.12], [0.876, 0.42, -0.5], red)
    .head([0.34, 0.14, 0.08], [0.6, 0.05, -2.07])
    .tail([0.36, 0.17, 0.06], [0.6, 0.17, 2.07])
    .finish();
}

export function buildMuscleCar(): CarModel {
  const blue = 0x1f55b5;
  const white = 0xf2f1ea;
  // Long bonnet, short boot, roof running down into the tail.
  const side = flank(
    [[-2.26, -0.2], [-2.32, 0.1], [-2.2, 0.22], [-0.5, 0.33], [1.9, 0.4], [2.3, 0.38], [2.32, -0.14], [1.88, -0.25]],
    1.42, -0.27, 0.45,
  );
  const glass = outline([[-0.52, 0.31], [0.12, 0.7], [0.98, 0.72], [2.02, 0.38]]);
  const parts = new Parts()
    .add(acrossCar(side, 1.76, 0.05), blue)
    .add(taperTop(acrossCar(glass, 1.48, 0.02), 0.32, 0.72, 0.8), GLASS)
    .box([1.18, 0.06, 0.98], [0, 0.74, 0.56], blue)
    .box([0.62, 0.12, 0.62], [0, 0.35, -1.12], blue, -0.065) // bonnet scoop
    .box([0.5, 0.07, 0.03], [0, 0.35, -1.45], TRIM)
    .box([1.56, 0.05, 0.3], [0, 0.5, 2.18], blue, -0.16) // tail lip
    .pair([0.05, 0.12, 0.12], [0.66, 0.44, 2.2], blue)
    .box([1.8, 0.14, 0.2], [0, -0.2, -2.26], TRIM)
    .box([1.36, 0.16, 0.06], [0, 0.08, -2.33], TRIM) // grille
    .box([1.8, 0.16, 0.2], [0, -0.16, 2.28], TRIM)
    .pair([0.12, 0.1, 0.16], [0.5, -0.26, 2.34], 0xc9ced2) // exhausts
    .pair([0.2, 0.12, 0.12], [0.94, 0.42, -0.22], blue)
    .head([0.24, 0.13, 0.08], [0.68, 0.08, -2.35])
    .tail([0.5, 0.13, 0.06], [0.54, 0.22, 2.35]);
  for (const x of [-0.17, 0.17]) {
    parts.box([0.2, 0.02, 1.72], [x, 0.335, -1.36], white, -0.065);
    parts.box([0.2, 0.02, 0.99], [x, 0.775, 0.56], white);
    parts.box([0.2, 0.02, 0.32], [x, 0.53, 2.18], white, -0.16);
  }
  return parts.finish(0xd9dde0);
}

export function buildOffRoader(): CarModel {
  const sand = 0xcfa650;
  const side = flank(
    [[-2.0, -0.2], [-2.06, 0.14], [-2.0, 0.42], [-0.66, 0.5], [2.02, 0.52], [2.06, -0.18], [1.93, -0.28]],
    1.36, -0.3, 0.55,
  );
  const glass = outline([[-0.62, 0.48], [-0.24, 1.02], [1.94, 1.04], [2.0, 0.5]]);
  const parts = new Parts()
    .add(acrossCar(side, 1.74, 0.05), sand)
    .add(taperTop(acrossCar(glass, 1.6, 0.02), 0.5, 1.04, 0.9), GLASS)
    .box([1.48, 0.08, 2.2], [0, 1.07, 0.88], 0xf0ebdc)
    .box([1.84, 0.22, 0.2], [0, -0.12, -2.1], TRIM)
    .box([1.84, 0.2, 0.2], [0, -0.12, 2.1], TRIM)
    .box([1.1, 0.2, 0.05], [0, 0.22, -2.06], TRIM) // grille
    .pair([0.07, 0.62, 0.07], [0.42, 0.16, -2.24], TRIM) // bull bar
    .box([0.98, 0.07, 0.07], [0, 0.46, -2.24], TRIM)
    .pair([0.2, 0.06, 1.7], [0.92, -0.24, 0], TRIM) // side steps
    .pair([0.22, 0.2, 0.13], [0.98, 0.62, -0.42], TRIM)
    .pair([0.06, 0.1, 2.0], [0.66, 1.2, 0.88], TRIM) // roof rack
    .box([0.5, 0.26, 0.7], [-0.3, 1.28, 1.2], 0x8a5a36)
    .box([0.62, 0.2, 0.5], [0.24, 1.25, 0.5], 0x55697a)
    .head([0.26, 0.2, 0.08], [0.7, 0.22, -2.07])
    .head([0.17, 0.13, 0.08], [0.24, 1.2, -0.16])
    .tail([0.16, 0.34, 0.06], [0.76, 0.24, 2.09]);
  for (const z of [0.1, 0.88, 1.66]) parts.box([1.36, 0.05, 0.07], [0, 1.16, z], TRIM);
  // Window pillars, so it reads as a box and not a bubble.
  for (const z of [0.5, 1.28]) parts.pair([0.05, 0.54, 0.1], [0.755, 0.77, z], sand);
  const spare = new THREE.CylinderGeometry(0.4, 0.4, 0.22, 14).rotateX(Math.PI / 2).translate(0, 0.42, 2.2);
  const cap = new THREE.CylinderGeometry(0.2, 0.2, 0.24, 10).rotateX(Math.PI / 2).translate(0, 0.42, 2.21);
  return parts.add(spare, 0x1b1e23).add(cap, sand).finish(0xe6e2d6);
}

export function buildBus(): CarModel {
  const orange = 0xdd6b27;
  const cream = 0xf0e8d4;
  const side = flank([[-5.14, -0.3], [-5.18, 0.72], [5.18, 0.72], [5.16, -0.3], [3.7, -0.3]], 3, -0.3, 0.62);
  const parts = new Parts()
    .add(acrossCar(side, 2.5, 0.04), orange)
    .box([2.44, 0.92, 10.26], [0, 1.16, 0], GLASS)
    .box([2.5, 0.54, 10.34], [0, 1.88, 0], cream)
    .box([2.2, 0.1, 9.6], [0, 2.19, 0], 0xd8d0bd)
    .box([2.52, 0.08, 10.3], [0, 0.74, 0], cream)
    .box([2.3, 0.05, 0.06], [0, 0.36, -5.21], cream)
    .box([1.7, 0.32, 0.06], [0, 1.9, -5.18], 0x1c2024) // destination board
    .box([1.5, 0.7, 1.8], [0, 2.4, 2.6], 0xd8d0bd) // cooling unit
    .box([2.54, 0.26, 0.22], [0, -0.2, -5.14], TRIM)
    .box([2.54, 0.26, 0.22], [0, -0.2, 5.14], TRIM)
    .pair([0.1, 0.5, 0.22], [1.42, 1.25, -5.1], TRIM) // mirrors
    .pair([0.18, 0.05, 0.05], [1.33, 1.5, -5.08], TRIM)
    .head([0.4, 0.22, 0.08], [0.88, 0.14, -5.19])
    .head([1.2, 0.16, 0.05], [0, 1.9, -5.2])
    .tail([0.28, 0.44, 0.08], [1.02, 0.2, 5.19]);
  for (let z = -4.1; z <= 4.5; z += 1.42) parts.pair([0.04, 0.92, 0.12], [1.235, 1.16, z], cream);
  // Doors, on the kerb side.
  for (const z of [-4.4, 0.3]) parts.box([0.03, 1.66, 1.1], [1.255, 0.72, z], 0x31424e);
  return parts.finish(0xc9ced2);
}

export function buildSofa(): CarModel {
  const teal = 0x2b8a86;
  const seat = 0x37a39c;
  const wood = 0x9a6638;
  const parts = new Parts()
    .box([1.5, 0.09, 2.44], [0, -0.22, 0], wood) // the plank it all stands on
    .box([1.3, 0.02, 1.0], [0, -0.165, -0.68], 0xb5443a) // rug
    .box([1.66, 0.3, 0.94], [0, 0, 0.62], teal)
    .pair([0.27, 0.56, 0.98], [0.7, 0.1, 0.62], teal)
    .box([1.66, 0.82, 0.27], [0, 0.26, 1.1], teal, 0.1)
    .pair([0.55, 0.17, 0.72], [0.28, 0.22, 0.52], seat)
    .pair([0.54, 0.46, 0.17], [0.28, 0.5, 0.93], seat, 0.16)
    .box([0.36, 0.34, 0.12], [-0.38, 0.45, 0.72], 0xe6b23c, 0.4) // throw cushion
    .box([1.12, 0.06, 0.62], [0, 0.12, -0.74], wood) // coffee table for a bonnet
    .pair([0.06, 0.3, 0.06], [0.48, -0.04, -0.98], wood)
    .pair([0.06, 0.3, 0.06], [0.48, -0.04, -0.5], wood)
    .box([0.34, 0.05, 0.24], [0.26, 0.175, -0.72], 0xe9e2d0) // a book
    .pair([0.05, 0.16, 0.05], [0.44, 0.22, -0.92], TRIM)
    .head([0.2, 0.17, 0.2], [0.44, 0.36, -0.92])
    .tail([0.26, 0.09, 0.05], [0.56, -0.08, 1.12]);
  const column = new THREE.CylinderGeometry(0.025, 0.025, 0.5, 5).rotateX(-0.7).translate(-0.02, 0.3, -0.22);
  const wheel = new THREE.TorusGeometry(0.19, 0.028, 5, 12).rotateX(-0.75).translate(-0.02, 0.48, -0.06);
  const pole = new THREE.CylinderGeometry(0.02, 0.02, 1.35, 5).translate(0.68, 0.48, 1.3);
  const shade = new THREE.CylinderGeometry(0.12, 0.25, 0.28, 9).translate(0.68, 1.25, 1.3);
  const pot = new THREE.CylinderGeometry(0.09, 0.06, 0.13, 7).translate(-0.12, 0.215, -0.78);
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

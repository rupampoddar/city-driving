import * as THREE from "three";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * The shaping kit behind every car, yours and the traffic's.
 *
 * A body is a skin stretched over cross-sections from nose to tail, so the bonnet,
 * flanks and boot flow into each other, with round wheel arches cut in. The cabin
 * is one shell with the windows laid flush on it, so the pillars are simply what
 * the glass leaves uncovered.
 *
 * Body space: -Z forward, +X to the driver's right. Metres.
 */

export type XYZ = readonly [number, number, number];

/** One cross-section, sill to bonnet. `inset` is how wide the top is next to the flanks. */
export interface Station {
  z: number;
  /** Half-width at the widest line. */
  w: number;
  low: number;
  crease: number;
  shoulder: number;
  deck: number;
  inset: number;
}

export interface Wheels {
  y: number;
  axles: readonly number[];
  arch: number;
  flare: number;
  /** Half-width of the dark tub between the wheels. */
  tub: number;
}

export interface Cabin {
  /** Bottom of the windscreen and of the rear window. */
  base: readonly [number, number];
  /** Front and rear edge of the roof. */
  roof: readonly [number, number];
  yBase: number;
  yRoof: number;
  wBase: number;
  wRoof: number;
  /** How much narrower the back is than the front. */
  tuck: number;
  /** Cuts the side glass into panes, as shares of its length. */
  windows: readonly number[];
  /** Solid part of each side at the front and the back, also as a share. */
  pillar: readonly [number, number];
}

export type Face = readonly [bottomLeft: XYZ, bottomRight: XYZ, topRight: XYZ, topLeft: XYZ];

/** How far up its face the glass starts and stops. */
export const SCREEN = { from: 0.07, to: 0.93, front: 0.9, back: 0.86 };
export const SIDE = { from: 0.11, to: 0.9 };

/** The walls of a cabin on one side of the car (`s` is 1 for the right). */
export function cabinFaces(c: Cabin, s: 1 | -1): { side: Face; front: Face; back: Face; lean: XYZ; eave: number; bow: number } {
  const { base, roof, yBase, yRoof, wBase, wRoof, tuck } = c;
  const eave = yRoof - 0.05;
  const bow = Math.min(0.12, (roof[0] - base[0]) * 0.2 + 0.03);
  const a: XYZ = [s * wBase, yBase, base[0]];
  const b: XYZ = [s * wRoof, eave, roof[0]];
  const d: XYZ = [s * wBase * tuck, yBase, base[1]];
  const e: XYZ = [s * wRoof * tuck, eave, roof[1]];
  return {
    side: [a, d, e, b],
    // The middle of each screen bows outwards.
    front: [[0, yBase, base[0] - bow], a, b, [0, eave + 0.025, roof[0] - bow * 0.6]],
    back: [[0, yBase, base[1] + 0.05], d, e, [0, eave + 0.025, roof[1] + 0.03]],
    lean: [s, (wBase - wRoof) / (yRoof - yBase), 0],
    eave,
    bow,
  };
}

/** A spot on a face, `u` along the bottom and `v` up, lifted off it along `out`. */
export function onFace([bl, br, tr, tl]: Face, u: number, v: number, out: XYZ, lift: number): XYZ {
  const l = Math.hypot(...out);
  const at = (i: 0 | 1 | 2) => mix(mix(bl[i], br[i], u), mix(tl[i], tr[i], u), v) + (out[i] / l) * lift;
  return [at(0), at(1), at(2)];
}

const DARK = 0x111418;

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _n = new THREE.Vector3();
const _color = new THREE.Color();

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

/** Loose painted quads, smoothed into one another where they meet gently. */
export class Skin {
  private readonly at: number[] = [];
  private readonly paint: number[] = [];

  /** Turned to face `out`, so corners may come either way round. */
  quad(a: XYZ, b: XYZ, c: XYZ, d: XYZ, out: XYZ, color = 0xffffff): this {
    _n.crossVectors(_a.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]), _b.set(d[0] - b[0], d[1] - b[1], d[2] - b[2]));
    const order = _n.x * out[0] + _n.y * out[1] + _n.z * out[2] >= 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c];
    _color.setHex(color);
    for (const p of order) {
      this.at.push(p[0], p[1], p[2]);
      this.paint.push(_color.r, _color.g, _color.b);
    }
    return this;
  }

  build(crease: number, painted = true): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.at, 3));
    if (painted) geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.paint, 3));
    return toCreasedNormals(geometry, crease);
  }
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mirror = (p: XYZ): XYZ => [-p[0], p[1], p[2]];

export class CarBody {
  private readonly skin = new Skin();
  private readonly glass = new Skin();
  /** Where the cabin sits. The body is open underneath, so you can sit inside. */
  private over: Cabin | null = null;

  constructor(
    private readonly stations: readonly Station[],
    private readonly wheels: Wheels,
    private readonly color: number,
    /** The strip along the bottom, for cars with plastic cladding. */
    private readonly sill = color,
  ) {}

  /** The cross-section at any point along the car. */
  private section(z: number): Station {
    const s = this.stations;
    let i = 0;
    while (i < s.length - 2 && z > s[i + 1].z) i++;
    const [a, b] = [s[i], s[i + 1]];
    const t = Math.max(0, Math.min(1, (z - a.z) / (b.z - a.z)));
    return {
      z,
      w: mix(a.w, b.w, t),
      low: mix(a.low, b.low, t),
      crease: mix(a.crease, b.crease, t),
      shoulder: mix(a.shoulder, b.shoulder, t),
      deck: mix(a.deck, b.deck, t),
      inset: mix(a.inset, b.inset, t),
    };
  }

  /** Right-hand half of the ring, bottom to top centre. */
  private ring(z: number, inArch: boolean): XYZ[] {
    const s = this.section(z);
    const { y, axles, arch, flare } = this.wheels;
    let low = s.low;
    let bulge = 0;
    for (const axle of axles) {
      const d = Math.abs(z - axle);
      if (inArch && d <= arch + 1e-6) low = Math.max(low, y + Math.sqrt(Math.max(0, arch * arch - d * d)));
      bulge = Math.max(bulge, 1 - Math.max(0, d - arch * 0.8) / (arch * 0.7));
    }
    const out = Math.max(0, bulge) * flare;
    const crease = Math.max(s.crease, low + 0.04);
    const shoulder = Math.max(s.shoulder, crease + 0.03);
    const deck = Math.max(s.deck, shoulder + 0.02);
    const top = s.w * s.inset;
    return [
      [mix(s.w * 0.95, s.w + out, bulge > 0 ? Math.min(1, bulge) : 0), low, z],
      [s.w + out, crease, z],
      [s.w * 0.975 + out * 0.5, shoulder, z],
      [top, deck, z],
      [top * 0.5, deck + 0.028, z],
      [0, deck + 0.036, z],
    ];
  }

  private stretch(): void {
    const { axles, arch, y, tub } = this.wheels;
    // Cuts at every given section, and finely around the arches.
    const cuts: { z: number; inArch: boolean }[] = this.stations.map((s) => ({
      z: s.z,
      inArch: axles.some((a) => Math.abs(s.z - a) < arch),
    }));
    for (const axle of axles) {
      for (const side of [-1, 1]) cuts.push({ z: axle + side * arch, inArch: false });
      for (let i = 0; i <= 8; i++) cuts.push({ z: axle - Math.cos((i / 8) * Math.PI) * arch, inArch: true });
    }
    const over = this.over;
    const open: [number, number] = over ? [over.base[0] + 0.06, over.base[1] - 0.06] : [Infinity, -Infinity];
    if (over) for (const z of open) cuts.push({ z, inArch: axles.some((a) => Math.abs(z - a) < arch) });
    const order = cuts.map((c) => {
      const axle = axles.find((a) => Math.abs(Math.abs(c.z - a) - arch) < 1e-6);
      // At the lip of an arch the plain cut comes first going in, last coming out.
      const nudge = axle === undefined ? 0 : (c.inArch ? 1 : -1) * (c.z < axle ? 1 : -1);
      return { ...c, key: c.z + nudge * 1e-7 };
    }).sort((a, b) => a.key - b.key);

    const rings = order.map((c) => this.ring(c.z, c.inArch));
    for (let i = 0; i + 1 < rings.length; i++) {
      const [r, q] = [rings[i], rings[i + 1]];
      if (q[1][2] - r[1][2] < 1e-5) continue;
      const hollow = r[0][2] >= open[0] - 1e-5 && q[0][2] <= open[1] + 1e-5;
      if (hollow && over) {
        const x = over.wBase * over.tuck - 0.05;
        const [a, b]: [XYZ, XYZ] = [[x, r[3][1], r[3][2]], [x, q[3][1], q[3][2]]];
        this.skin.quad(r[3], q[3], b, a, [0, 1, 0], this.color).quad(mirror(r[3]), mirror(q[3]), mirror(b), mirror(a), [0, 1, 0], this.color);
      }
      for (let k = 0; k + 1 < (hollow ? 4 : r.length); k++) {
        const out: XYZ = k < 2 ? [1, 0.1, 0] : k === 2 ? [0.5, 1, 0] : [0, 1, 0];
        const color = k === 0 ? this.sill : this.color;
        this.skin.quad(r[k], q[k], q[k + 1], r[k + 1], out, color);
        this.skin.quad(mirror(r[k]), mirror(q[k]), mirror(q[k + 1]), mirror(r[k + 1]), [-out[0], out[1], 0], color);
      }
      // Lining inside the arch, or the floor behind the sill.
      const inner = (p: XYZ): XYZ => [tub - 0.02, p[1], p[2]];
      this.skin.quad(r[0], q[0], inner(q[0]), inner(r[0]), [0, -1, 0], DARK);
      this.skin.quad(mirror(r[0]), mirror(q[0]), mirror(inner(q[0])), mirror(inner(r[0])), [0, -1, 0], DARK);
    }
    for (const [ring, out] of [[rings[0], -1], [rings[rings.length - 1], 1]] as const) {
      for (let k = 0; k + 1 < ring.length; k++) {
        this.skin.quad(ring[k], ring[k + 1], mirror(ring[k + 1]), mirror(ring[k]), [0, 0, out], k === 0 ? this.sill : this.color);
      }
    }
    // The dark tub you see behind the wheels.
    const [z0, z1] = [this.stations[0].z + 0.12, this.stations[this.stations.length - 1].z - 0.12];
    const floor = Math.min(...this.stations.map((s) => s.low)) + 0.03;
    const top = y + arch + 0.04;
    const corner = (x: number, h: number, z: number): XYZ => [x, h, z];
    for (const side of [-1, 1]) {
      const x = side * tub;
      this.skin.quad(corner(x, floor, z0), corner(x, floor, z1), corner(x, top, z1), corner(x, top, z0), [side, 0, 0], DARK);
    }
    this.skin.quad(corner(-tub, floor, z0), corner(tub, floor, z0), corner(tub, floor, z1), corner(-tub, floor, z1), [0, -1, 0], DARK);
  }

  /** Height of the bonnet, or of the boot lid, at a spot. */
  deckAt(x: number, z: number): number {
    const ring = this.ring(z, false);
    for (let k = 5; k > 3; k--) {
      const [p, q] = [ring[k], ring[k - 1]];
      if (Math.abs(x) <= q[0]) return mix(p[1], q[1], (Math.abs(x) - p[0]) / (q[0] - p[0]));
    }
    return ring[3][1];
  }

  /** Paint along the bonnet or boot. */
  stripe(x0: number, x1: number, z0: number, z1: number, color: number): this {
    const cuts = [z0, ...this.stations.map((s) => s.z).filter((z) => z > z0 && z < z1), z1];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const p = (x: number, z: number): XYZ => [x, this.deckAt(x, z) + 0.007, z];
      this.skin.quad(p(x0, cuts[i]), p(x1, cuts[i]), p(x1, cuts[i + 1]), p(x0, cuts[i + 1]), [0, 1, 0], color);
    }
    return this;
  }

  /** A band of plastic round each wheel arch. */
  archTrim(width: number, color: number): this {
    const { axles, arch, y } = this.wheels;
    for (const axle of axles) {
      const at = (i: number, r: number, lift: number): XYZ => {
        const a = (i / 10) * Math.PI;
        const z = axle - Math.cos(a) * r;
        return [this.ring(axle, true)[1][0] + lift, y + Math.sin(a) * r, z];
      };
      for (let i = 0; i < 10; i++) {
        const face = [at(i, arch - 0.01, 0.015), at(i + 1, arch - 0.01, 0.015), at(i + 1, arch + width, 0.015), at(i, arch + width, 0.015)] as const;
        const edge = [at(i, arch + width, 0.015), at(i + 1, arch + width, 0.015), at(i + 1, arch + width, -0.08), at(i, arch + width, -0.08)] as const;
        const up: XYZ = [0, Math.sin(((i + 0.5) / 10) * Math.PI), -Math.cos(((i + 0.5) / 10) * Math.PI)];
        this.skin.quad(...face, [1, 0, 0], color).quad(...edge, up, color);
        const [f, e] = [face.map(mirror), edge.map(mirror)];
        this.skin.quad(f[0], f[1], f[2], f[3], [-1, 0, 0], color).quad(e[0], e[1], e[2], e[3], up, color);
      }
    }
    return this;
  }

  /** The cabin shell and its glass. */
  cabin(
    c: Cabin,
    look: { color: number; roof: number },
  ): this {
    this.over = c;
    const { base, roof, wRoof, tuck } = c;
    const pane = (skin: Skin, face: Face, u0: number, u1: number, v0: number, v1: number, out: XYZ, lift: number, color?: number) => {
      const at = (u: number, v: number) => onFace(face, u, v, out, lift);
      skin.quad(at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1), out, color);
    };

    for (const s of [1, -1] as const) {
      const { side, front, back, lean } = cabinFaces(c, s);
      this.skin.quad(...side, lean, look.color);
      const [u0, u1] = [c.pillar[0], 1 - c.pillar[1]];
      pane(this.skin, side, u0 - 0.012, u1 + 0.012, SIDE.from - 0.05, SIDE.to + 0.05, lean, 0.006, DARK);
      const edges = [0, ...c.windows, 1].map((w) => mix(u0, u1, w));
      const gap = 0.045 / (base[1] - base[0]);
      for (let i = 0; i + 1 < edges.length; i++) {
        pane(this.glass, side, edges[i] + (i ? gap : 0), edges[i + 1] - (i + 2 < edges.length ? gap : 0), SIDE.from, SIDE.to, lean, 0.012);
      }
      for (const [face, end, edge] of [[front, -1, SCREEN.front], [back, 1, SCREEN.back]] as const) {
        // Lifted along the pane's own slope.
        const slope: XYZ = [0, Math.abs(face[3][2] - face[0][2]), end * (face[3][1] - face[0][1])];
        this.skin.quad(...face, slope, look.color);
        pane(this.skin, face, 0, edge + 0.03, SCREEN.from - 0.04, SCREEN.to + 0.04, slope, 0.006, DARK);
        pane(this.glass, face, 0, edge, SCREEN.from, SCREEN.to, slope, 0.012);
      }
    }
    const { eave, bow } = cabinFaces(c, 1);

    // Roof: gently domed, rolled over at the edges.
    const long = roof[1] - roof[0];
    const cuts = [0, Math.min(0.18, 0.16 / long), 0.5, Math.max(0.82, 1 - 0.16 / long), 1];
    const lift = [0, 0.04, 0.05, 0.035, 0];
    const arc = cuts.map((t, i): XYZ[] => {
      const w = wRoof * mix(1, tuck, t);
      const z = mix(roof[0], roof[1], t);
      const nose = i === 0 ? -bow * 0.6 : i === cuts.length - 1 ? 0.03 : 0;
      return [[w + 0.004, eave, z], [w * 0.86, eave + lift[i] + 0.006, z + nose * 0.5], [0, eave + lift[i] + 0.028, z + nose]];
    });
    for (let i = 0; i + 1 < arc.length; i++) {
      for (let k = 0; k < 2; k++) {
        const q = [arc[i][k], arc[i + 1][k], arc[i + 1][k + 1], arc[i][k + 1]] as const;
        this.skin.quad(...q, [0.2, 1, 0], look.roof);
        this.skin.quad(mirror(q[0]), mirror(q[1]), mirror(q[2]), mirror(q[3]), [-0.2, 1, 0], look.roof);
      }
    }
    return this;
  }

  finish(): { body: THREE.BufferGeometry; glass: THREE.BufferGeometry | null } {
    this.stretch();
    return { body: this.skin.build(0.62), glass: this.glass.build(0.5, false) };
  }
}

/** A tyre with rounded shoulders and a five-spoke alloy, turning about X. */
export function buildWheel(radius: number, width: number, hub: number, detail = 20): THREE.BufferGeometry {
  const rim = radius * 0.7;
  const half = width / 2;
  const profile = [[rim, -half * 0.94], [radius * 0.93, -half], [radius, -half * 0.68], [radius, half * 0.68], [radius * 0.93, half], [rim, half * 0.94]]
    .map(([r, x]) => new THREE.Vector2(r, x));
  const turn = Math.PI / 2;
  const parts = [
    paint(new THREE.LatheGeometry(profile, detail).rotateZ(turn), 0x17191d),
    paint(new THREE.CylinderGeometry(rim, rim, width * 0.55, detail).rotateZ(turn), 0x1c2026),
    paint(new THREE.CylinderGeometry(rim * 0.2, rim * 0.2, width * 0.98, 10).rotateZ(turn), hub),
  ];
  for (const side of [-1, 1]) {
    parts.push(paint(new THREE.TorusGeometry(rim * 0.965, radius * 0.035, 5, detail).rotateY(turn).translate(side * half * 0.9, 0, 0), hub));
    for (let i = 0; i < 5; i++) {
      const spoke = new THREE.BoxGeometry(width * 0.1, rim * 0.92, radius * 0.17).translate(side * half * 0.82, rim * 0.5, 0);
      parts.push(paint(spoke.rotateX((i / 5) * Math.PI * 2), hub));
    }
  }
  return mergeGeometries(parts);
}

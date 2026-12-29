import * as THREE from "three";
import { SCREEN, SIDE, Skin, cabinFaces, onFace, paint, type Cabin, type Face, type XYZ } from "./car-body";
import type { CarId } from "./cars";
import {
  BUS_CABIN,
  COUPE_CABIN,
  GT_CABIN,
  HATCHBACK_CABIN,
  HYPERCAR_CABIN,
  MUSCLE_CABIN,
  OFF_ROADER_CABIN,
  SUPERCAR_CABIN,
} from "./car-models";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * The inside of each car, for the driver's-seat camera: the same cabin seen from
 * within, with a dashboard, working dials and a steering wheel. Only shown while
 * that camera is on.
 */

interface Layout {
  cabin: Cabin | null;
  /** Middle of the steering wheel, and its size and tilt from upright. */
  wheel: readonly [x: number, y: number, z: number, radius: number, tilt: number];
  /** Rear edge and top of the dashboard. */
  dash: readonly [z: number, y: number];
  trim: number;
  lining: number;
  accent: number;
  dialKmh?: number;
  dialRpm?: number;
}

const LAYOUTS: Record<CarId, Layout> = {
  hatchback: { cabin: HATCHBACK_CABIN, wheel: [-0.36, 0.33, -0.27, 0.17, 0.42], dash: [-0.5, 0.35], trim: 0x2b3037, lining: 0x9a968c, accent: 0xd9472b },
  muscle: { cabin: MUSCLE_CABIN, wheel: [-0.37, 0.32, 0.03, 0.165, 0.42], dash: [-0.2, 0.36], trim: 0x24272d, lining: 0x4a4d54, accent: 0xf2f1ea },
  offroader: { cabin: OFF_ROADER_CABIN, wheel: [-0.4, 0.57, -0.36, 0.19, 0.5], dash: [-0.58, 0.58], trim: 0x3a3a38, lining: 0xa69c86, accent: 0xcfa650 },
  bus: { cabin: BUS_CABIN, wheel: [-0.62, 0.98, -4.7, 0.23, 0.9], dash: [-4.88, 0.95], trim: 0x343a41, lining: 0xc9c4b6, accent: 0xdd6b27 },
  // Encloses the wheel already on the sofa, so it looks like that one turning.
  sofa: { cabin: null, wheel: [-0.02, 0.48, -0.06, 0.19, 0.82], dash: [0, 0], trim: 0x20242a, lining: 0, accent: 0xe6b23c },
  coupe: { cabin: COUPE_CABIN, wheel: [-0.36, 0.27, -0.06, 0.16, 0.38], dash: [-0.28, 0.3], trim: 0x20242a, lining: 0x3a4048, accent: 0x167a5b, dialKmh: 260, dialRpm: 8000 },
  gt: { cabin: GT_CABIN, wheel: [-0.37, 0.25, -0.26, 0.155, 0.36], dash: [-0.48, 0.27], trim: 0x1d2026, lining: 0x363a42, accent: 0xe5971c, dialKmh: 280, dialRpm: 8500 },
  supercar: { cabin: SUPERCAR_CABIN, wheel: [-0.37, 0.22, -0.38, 0.15, 0.34], dash: [-0.6, 0.23], trim: 0x181b21, lining: 0x2e323a, accent: 0xd91e2b, dialKmh: 320, dialRpm: 9500 },
  hypercar: { cabin: HYPERCAR_CABIN, wheel: [-0.36, 0.2, -0.44, 0.145, 0.32], dash: [-0.66, 0.21], trim: 0x141820, lining: 0x282d36, accent: 0x1dd3c5, dialKmh: 360, dialRpm: 10000 },
};

/** Default revs and speed at the end of each dial. */
const DEFAULT_DIAL_RPM = 8000;
const DEFAULT_DIAL_KMH = 200;
const SWEEP = Math.PI * 1.4;

export class CarInterior {
  readonly root = new THREE.Group();
  private readonly steering = new THREE.Group();
  private readonly needles: THREE.Mesh[] = [];
  private readonly dialRpm: number;
  private readonly dialKmh: number;
  private turned = 0;

  constructor(id: CarId) {
    const layout = LAYOUTS[id];
    this.dialRpm = layout.dialRpm ?? DEFAULT_DIAL_RPM;
    this.dialKmh = layout.dialKmh ?? DEFAULT_DIAL_KMH;
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const glow = new THREE.MeshBasicMaterial({ vertexColors: true });
    if (layout.cabin) {
      this.root.add(new THREE.Mesh(shell(layout.cabin, layout), material));
      this.addDials(layout, glow);
    }

    const [x, y, z, radius, tilt] = layout.wheel;
    this.steering.position.set(x, y, z);
    this.steering.rotation.order = "XYZ";
    this.steering.rotation.x = -tilt;
    const rim = radius * 0.1 + (layout.cabin ? 0 : 0.012);
    const parts = [
      paint(new THREE.TorusGeometry(radius, rim, 8, 28), 0x17191d),
      paint(new THREE.CylinderGeometry(radius * 0.32, radius * 0.36, 0.045, 14).rotateX(Math.PI / 2), layout.trim),
      paint(new THREE.CylinderGeometry(radius * 0.14, radius * 0.14, 0.05, 12).rotateX(Math.PI / 2), layout.accent),
      paint(new THREE.BoxGeometry(radius * 1.9, radius * 0.17, 0.022), 0x30353c),
      paint(new THREE.BoxGeometry(radius * 0.2, radius, 0.022).translate(0, -radius * 0.5, 0), 0x30353c),
      // A mark at twelve o'clock shows which way the wheels point.
      paint(new THREE.TorusGeometry(radius, rim * 1.06, 8, 4, 0.16).rotateZ(Math.PI / 2 - 0.08), layout.accent),
    ];
    this.steering.add(new THREE.Mesh(mergeGeometries(parts.map((g) => g.toNonIndexed())), material));
    this.root.add(this.steering);
    this.root.visible = false;
  }

  private addDials(layout: Layout, glow: THREE.MeshBasicMaterial): void {
    const [x, y, , radius] = layout.wheel;
    const [z, top] = layout.dash;
    const size = radius * 0.4;
    const faces: THREE.BufferGeometry[] = [];
    const panel = new THREE.Group();
    panel.position.set(x, Math.max(top + size * 0.35, y + size * 0.25), z + 0.035);
    panel.rotation.x = -0.32;
    [-1, 1].forEach((side, i) => {
      const cx = side * size * 1.1;
      faces.push(paint(new THREE.CircleGeometry(size, 24).translate(cx, 0, 0), 0x0d1013));
      for (let k = 0; k <= 8; k++) {
        const a = SWEEP / 2 - (k / 8) * SWEEP;
        const red = i === 0 && k >= 7;
        const tick = new THREE.PlaneGeometry(size * 0.06, size * (k % 2 ? 0.14 : 0.22)).translate(0, size * 0.82, 0.002);
        faces.push(paint(tick.rotateZ(a).translate(cx, 0, 0), red ? 0xff4a35 : 0xd7e3ea));
      }
      const needle = new THREE.Mesh(paint(new THREE.PlaneGeometry(size * 0.07, size * 0.86).translate(0, size * 0.32, 0.005), 0xff7a2e), glow);
      needle.position.x = cx;
      this.needles.push(needle);
      panel.add(needle);
    });
    panel.add(new THREE.Mesh(mergeGeometries(faces), glow));
    this.root.add(panel);
  }

  /** `steerNorm` is normalized lock (-1..+1), turning the wheel up to ±260° at city speeds and ±135° at high speed. */
  update(steerNorm: number, rpm: number, speed: number, dt: number): void {
    const speedBlend = Math.min(1, speed / 42);
    const maxTurn = THREE.MathUtils.lerp(Math.PI * 1.45, Math.PI * 0.78, speedBlend);
    const target = steerNorm * maxTurn;
    this.turned += (target - this.turned) * (1 - Math.exp(-dt * 14));
    // Turns about its own column, whatever the tilt.
    this.steering.rotation.z = -this.turned;
    const at = (share: number) => SWEEP / 2 - Math.min(1, Math.max(0, share)) * SWEEP;
    if (this.needles.length === 0) return;
    this.needles[0].rotation.z = at(rpm / this.dialRpm);
    this.needles[1].rotation.z = at((speed * 3.6) / this.dialKmh);
  }
}

/** Everything that stays put: pillars, roof lining, doors, floor and dashboard. */
function shell(c: Cabin, { dash, wheel, trim, lining, accent }: Layout): THREE.BufferGeometry {
  const skin = new Skin();
  const inside = 0.03;
  /** What is left of a face around its glass. */
  const frame = (face: Face, holes: readonly (readonly [number, number])[], v0: number, v1: number, out: XYZ) => {
    const at = (u: number, v: number) => onFace(face, u, v, out, -inside);
    const back: XYZ = [-out[0], -out[1], -out[2]];
    const piece = (u0: number, u1: number, a: number, b: number, color: number) => {
      if (u1 - u0 > 1e-4) skin.quad(at(u0, a), at(u1, a), at(u1, b), at(u0, b), back, color);
    };
    piece(0, 1, 0, v0, trim);
    piece(0, 1, v1, 1, lining);
    let from = 0;
    for (const [u0, u1] of holes) {
      piece(from, u0, v0, v1, lining);
      from = u1;
    }
    piece(from, 1, v0, v1, lining);
  };

  const floor = c.yBase - 0.62;
  for (const s of [1, -1] as const) {
    const { side, front, back, lean, eave } = cabinFaces(c, s);
    const [u0, u1] = [c.pillar[0], 1 - c.pillar[1]];
    const edges = [0, ...c.windows, 1].map((w) => u0 + (u1 - u0) * w);
    const gap = 0.045 / (c.base[1] - c.base[0]);
    const panes = edges.slice(1).map((e, i) => [edges[i] + (i ? gap : 0), e - (i + 2 < edges.length ? gap : 0)] as const);
    frame(side, panes, SIDE.from, SIDE.to, lean);
    frame(front, [[0, SCREEN.front]], SCREEN.from, SCREEN.to, [0, 0.4, -1]);
    frame(back, [[0, SCREEN.back]], SCREEN.from, SCREEN.to, [0, 0.3, 1]);

    // Door: a padded top, the card below it with a stripe of the car's colour, an armrest.
    const [w0, w1] = [s * (c.wBase - 0.03), s * (c.wBase * c.tuck - 0.03)];
    const [z0, z1] = c.base;
    const strip = (yTop: number, yLow: number, inset: number, color: number) =>
      skin.quad([w0 - s * inset, yTop, z0], [w1 - s * inset, yTop, z1], [w1 - s * inset, yLow, z1], [w0 - s * inset, yLow, z0], [-s, 0, 0], color);
    strip(c.yBase + 0.03, c.yBase - 0.1, 0.03, trim);
    strip(c.yBase - 0.1, c.yBase - 0.15, 0.028, accent);
    strip(c.yBase - 0.15, floor, 0.02, trim);
    skin.quad([w0, c.yBase + 0.03, z0], [w1, c.yBase + 0.03, z1], [w1 - s * 0.03, c.yBase + 0.03, z1], [w0 - s * 0.03, c.yBase + 0.03, z0], [0, 1, 0], trim);

    // Roof lining, and a sun visor.
    const roof = (share: number, z: number): XYZ => [s * c.wRoof * share, eave + (share < 1 ? 0.015 : -0.01), z];
    skin.quad(roof(0, c.roof[0] - 0.05), roof(1, c.roof[0]), roof(1, c.roof[1]), roof(0, c.roof[1]), [0, -1, 0], lining);
  }
  skin.quad([-c.wBase, floor, c.base[0]], [c.wBase, floor, c.base[0]], [c.wBase, floor, c.base[1]], [-c.wBase, floor, c.base[1]], [0, 1, 0], 0x1b1e22);

  // Dashboard: a shelf from the windscreen, a soft lip, then the face leaning away below it.
  const [z, top] = dash;
  const w = c.wBase - 0.05;
  const profile: [number, number, number][] = [
    [c.base[0] - 0.1, Math.min(top, c.yBase + 0.02), trim], [z - 0.06, top, trim], [z, top - 0.025, trim],
    [z + 0.015, top - 0.07, accent], [z + 0.012, top - 0.09, trim], [z - 0.05, top - 0.32, trim], [z - 0.12, floor, trim],
  ];
  for (let i = 0; i + 1 < profile.length; i++) {
    const [[za, ya], [zb, yb, color]] = [profile[i], profile[i + 1]];
    skin.quad([-w, ya, za], [w, ya, za], [w, yb, zb], [-w, yb, zb], [0, zb - za + 0.001, ya - yb], color);
  }

  const box = (size: XYZ, at: XYZ, color: number, tilt = 0) => paint(new THREE.BoxGeometry(...size).rotateX(tilt).translate(...at), color).toNonIndexed();
  const [wx, , , radius] = wheel;
  const parts = [
    skin.build(0.5),
    // Hood over the dials, vents and radio.
    box([radius * 2.1, 0.022, 0.14], [wx, top + radius * 0.62, z - 0.005], trim, 0.1),
    box([radius * 2.1, radius * 0.75, 0.05], [wx, top + radius * 0.25, z - 0.03], trim),
    box([0.24, 0.05, 0.02], [0, top - 0.05, z + 0.015], 0x0f1215),
    box([0.24, 0.1, 0.02], [0, top - 0.16, z + 0.005], 0x0f1215),
    box([0.16, 0.05, 0.02], [c.wBase * 0.72, top - 0.05, z + 0.015], 0x0f1215),
  ];
  // Mirror, hung from the top of the windscreen.
  const { eave } = cabinFaces(c, 1);
  const my = eave - 0.07;
  const mz = c.roof[0] - 0.06;
  parts.push(box([0.24, 0.07, 0.03], [0, my, mz], 0x17191d, 0.1), box([0.215, 0.05, 0.005], [0, my, mz + 0.018], 0x7f93a3, 0.1));
  return mergeGeometries(parts.map((g) => {
    g.deleteAttribute("uv");
    return g;
  }));
}

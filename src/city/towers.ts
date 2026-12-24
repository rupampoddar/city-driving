import * as THREE from "three";
import { STYLE, type ShadowCaster } from "./geometry";

/**
 * The giants: a handful of towers tall enough to steer by from anywhere.
 *
 * Every tower is a stack of unit boxes in one instanced mesh that is always
 * drawn, so they stay on the skyline from two kilometres away for one draw call.
 * Their shapes are written out by hand rather than drawn from the city's random
 * numbers: one extra draw there would change every building that comes after it.
 */

/** Height of the landmark, mast included. */
const TALLEST = 310;

/** One box. Offsets are from the middle of the tower, heights from the street. */
interface Tier {
  dx?: number;
  dz?: number;
  y: number;
  w: number;
  d: number;
  h: number;
  yaw?: number;
  color?: number;
  style?: number;
}

interface Tower {
  x: number;
  z: number;
  color: number;
  tiers: Tier[];
}

const STEEL = 0x8b9299;
const MAST = 0xd9dcdd;
const plain = STYLE.plain;

/** Three thinning lengths of mast on a roof. */
function mast(y: number, height: number, width: number): Tier[] {
  const step = height / 3;
  return [1, 0.62, 0.3].map((k, i) => ({
    y: y + i * step,
    w: width * k,
    d: width * k,
    h: step,
    color: i === 2 ? 0xc8412f : MAST,
    style: plain,
  }));
}

/** Tall slab with setbacks: `steps` are [height it reaches, width, depth]. */
function stepped(steps: [number, number, number][]): Tier[] {
  let y = 0;
  return steps.map(([top, w, d]) => {
    const tier = { y, w, d, h: top - y };
    y = top;
    return tier;
  });
}

/** Floors stacked in packs, each turned a little further than the one below. */
function twisted(height: number, base: number, top: number, turn: number, packs: number): Tier[] {
  const step = height / packs;
  return Array.from({ length: packs }, (_, i) => {
    const t = i / (packs - 1);
    const size = base + (top - base) * t;
    return { y: i * step, w: size, d: size, h: step, yaw: turn * t };
  });
}

/** Stands on its own plot in today's Downtown; its shape fits inside the old building's. */
export const DOWNTOWN_TOWERS: readonly Tower[] = [
  {
    // Art deco, stepping in towards a pointed crown.
    x: -34,
    z: -304,
    color: 0xcbb692,
    tiers: [
      ...stepped([[34, 34, 25.4], [92, 29, 22], [150, 24, 18.5], [186, 18, 14.5], [206, 12, 10]]),
      ...mast(206, 29, 2.6),
    ],
  },
  {
    // Two glass blades of different height, joined by a darker spine.
    x: 165,
    z: -210,
    color: 0x4f7f8c,
    tiers: [
      { y: 0, w: 27.4, d: 25.4, h: 16, color: 0xa9a49a },
      { dx: -7.4, y: 16, w: 11.6, d: 23, h: 189 },
      { dx: 7.4, y: 16, w: 11.6, d: 23, h: 154 },
      { y: 16, w: 3.4, d: 17, h: 160, color: 0x3a4249, style: plain },
    ],
  },
];

/** The new district north of the ring road: scenery until its streets are built. */
export const NORTH_TOWERS: readonly Tower[] = [
  {
    // The landmark: visible from everywhere, and tallest of all.
    x: 245,
    z: -607,
    color: 0x5b7f9d,
    tiers: [
      { y: 0, w: 46, d: 46, h: 22, color: 0xb9b3a6 },
      ...stepped([[118, 36, 36], [186, 30, 30], [236, 23, 23], [262, 15, 15]]).map((t, i) => (i ? t : { ...t, y: 22, h: 96 })),
      // Fins that run past each setback.
      ...[[-1, 0], [1, 0], [0, -1], [0, 1]].map(([sx, sz]) => ({
        dx: sx * 15.6,
        dz: sz * 15.6,
        y: 22,
        w: sx ? 6 : 9,
        d: sz ? 6 : 9,
        h: 182,
        color: 0xc4cbd0,
        style: STYLE.mega,
      })),
      ...mast(262, TALLEST - 262, 4.2),
    ],
  },
  {
    x: 182,
    z: -606,
    color: 0x7fa6a8,
    tiers: twisted(250, 33, 24, 1.75, 25),
  },
  {
    // A frame with a gap at the top.
    x: 309,
    z: -611,
    color: 0x55606b,
    tiers: [
      { y: 0, w: 38, d: 26, h: 176 },
      { dx: -14, y: 176, w: 10, d: 26, h: 50 },
      { dx: 14, y: 176, w: 10, d: 26, h: 50 },
      { y: 226, w: 38, d: 26, h: 14 },
    ],
  },
  {
    // Blocks pushed out of line with each other.
    x: 212,
    z: -651,
    color: 0xd6d4cc,
    tiers: [
      { y: 0, w: 25, d: 25, h: 48 },
      { dx: 3.5, dz: -2, y: 48, w: 24, d: 23, h: 44 },
      { dx: -3.5, dz: 1.5, y: 92, w: 23, d: 24, h: 40 },
      { dx: 2.5, dz: 3, y: 132, w: 22, d: 21, h: 38 },
      { dx: -2, dz: -1.5, y: 170, w: 20, d: 20, h: 30 },
    ],
  },
  {
    x: 146,
    z: -594,
    color: 0xa5694f,
    tiers: [...stepped([[70, 26, 24], [128, 22, 20], [160, 17, 15]]), { y: 160, w: 8, d: 8, h: 10, color: STEEL, style: plain }],
  },
  {
    x: 341,
    z: -589,
    color: 0x4c6f66,
    tiers: [...stepped([[26, 30, 28], [180, 22, 22]]), { y: 180, w: 15, d: 15, h: 6, color: STEEL, style: plain }],
  },
];

const ALL = [...DOWNTOWN_TOWERS, ...NORTH_TOWERS];

/** Whether a Downtown plot belongs to a giant instead of the building drawn for it. */
export function towerAt(x: number, z: number): Tower | undefined {
  return DOWNTOWN_TOWERS.find((t) => Math.abs(t.x - x) < 4 && Math.abs(t.z - z) < 4);
}

export function towerHeight(tower: Tower): number {
  return Math.max(...tower.tiers.map((t) => t.y + t.h));
}

export function towerShadows(): ShadowCaster[] {
  return ALL.flatMap((tower) =>
    tower.tiers.map((t) => {
      const x = tower.x + (t.dx ?? 0);
      const z = tower.z + (t.dz ?? 0);
      return { x0: x - t.w / 2, x1: x + t.w / 2, z0: z - t.d / 2, z1: z + t.d / 2, y0: t.y, height: t.h };
    }),
  );
}

export function buildTowers(scene: THREE.Scene, box: THREE.BufferGeometry, material: THREE.Material): void {
  const count = ALL.reduce((n, tower) => n + tower.tiers.length, 0);
  const geometry = box.clone();
  const facade = new Float32Array(count * 3);
  geometry.setAttribute("aFacade", new THREE.InstancedBufferAttribute(facade, 3));
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color();
  let i = 0;
  ALL.forEach((tower, n) => {
    for (const t of tower.tiers) {
      turn.setFromAxisAngle(up, t.yaw ?? 0);
      matrix.compose(position.set(tower.x + (t.dx ?? 0), t.y, tower.z + (t.dz ?? 0)), turn, scale.set(t.w, t.h, t.d));
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(t.color ?? tower.color));
      facade.set([t.style ?? STYLE.mega, (n * 0.37 + 0.11) % 1, t.y], i * 3);
      i++;
    }
  });
  mesh.frustumCulled = false;
  scene.add(mesh);
}

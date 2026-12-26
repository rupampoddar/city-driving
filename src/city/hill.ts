import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { KERB_HEIGHT, PARK, clamp, type Rect } from "./layout";
import { receiveBakedShadow } from "./geometry";

/**
 * Hill Park: a drivable heightfield with a dirt road spiralling to the lookout.
 *
 * The road is terraced into the slope — near its centreline the terrain takes
 * the road's own height, so it is flat across and climbs steadily.
 */

export const LOOKOUT = { x: 368, z: 288 };
const PEAK = 40;
const SPREAD = 82;
const CELL = 4.5;
const ROAD_HALF = 6;

/** The climb, from the park gate on South Quay to the lookout. */
export const CLIMB: { x: number; z: number; y: number }[] = [];

const smooth = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

function rawHeight(x: number, z: number): number {
  const d = Math.hypot(x - LOOKOUT.x, (z - LOOKOUT.z) * 0.8);
  const dome = PEAK * Math.exp(-((d / SPREAD) ** 2));
  const rolls = 2.6 + 2.6 * Math.sin(x * 0.052 + 1) * Math.sin(z * 0.047);
  const edge = Math.min(x - PARK.x0, PARK.x1 - x, z - PARK.z0, PARK.z1 - z);
  // A flat crown, so there is somewhere to stop and look out.
  return KERB_HEIGHT + smooth(edge / 34) * (Math.min(dome, PEAK * 0.94) + rolls);
}

{
  // 1.6 turns inward from the north gate.
  const steps = 260;
  const points: { x: number; z: number }[] = [
    { x: 300, z: PARK.z0 - 2 },
    { x: 300, z: PARK.z0 + 22 },
  ];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const angle = -2.15 - t * Math.PI * 3.1;
    const radius = 142 * (1 - t) ** 0.85 + 5;
    points.push({
      x: LOOKOUT.x + Math.cos(angle) * radius * 0.86,
      z: LOOKOUT.z + Math.sin(angle) * radius * 1.2,
    });
  }
  let length = 0;
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
    lengths.push(length);
  }
  points.forEach((p, i) => {
    const t = lengths[i] / length;
    CLIMB.push({ ...p, y: KERB_HEIGHT + PEAK * 0.98 * smooth(t * 0.96 + 0.02) });
  });
}

export class Hill {
  private readonly cols = Math.round((PARK.x1 - PARK.x0) / CELL) + 1;
  private readonly rows = Math.round((PARK.z1 - PARK.z0) / CELL) + 1;
  private readonly stepX = (PARK.x1 - PARK.x0) / (this.cols - 1);
  private readonly stepZ = (PARK.z1 - PARK.z0) / (this.rows - 1);
  private readonly heights = new Float32Array(this.cols * this.rows);
  private readonly material = new THREE.MeshLambertMaterial({ vertexColors: true });

  *build(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World, holes: readonly Rect[] = []): Generator<void> {
    const positions = new Float32Array(this.cols * this.rows * 3);
    const colors = new Float32Array(this.cols * this.rows * 3);
    const grassLow = new THREE.Color(0x6f9a45);
    const grassHigh = new THREE.Color(0x92a955);
    const dirt = new THREE.Color(0xb08a5a);
    const color = new THREE.Color();

    for (let r = 0; r < this.rows; r++) {
      if (r % 2 === 0) yield;
      for (let c = 0; c < this.cols; c++) {
        const i = r * this.cols + c;
        const x = PARK.x0 + c * this.stepX;
        const z = PARK.z0 + r * this.stepZ;
        let near = Infinity;
        let roadY = 0;
        for (const p of CLIMB) {
          const dx = p.x - x, dz = p.z - z;
          if (Math.abs(dx) >= near || Math.abs(dz) >= near) continue;
          const d = Math.hypot(dx, dz);
          if (d < near) {
            near = d;
            roadY = p.y;
          }
        }
        let y = rawHeight(x, z);
        y += (roadY - y) * (1 - smooth((near - ROAD_HALF) / 11));
        const onEdge = r === 0 || c === 0 || r === this.rows - 1 || c === this.cols - 1;
        if (onEdge) y = KERB_HEIGHT;
        this.heights[i] = y;
        positions.set([x, y, z], i * 3);
        const patch = 0.5 + 0.5 * Math.sin(x * 0.11) * Math.sin(z * 0.13 + 2);
        color.copy(grassLow).lerp(grassHigh, clamp(y / PEAK, 0, 1) * 0.7 + patch * 0.3);
        color.lerp(dirt, 1 - smooth((near - ROAD_HALF * 0.62) / 3));
        colors.set([color.r, color.g, color.b], i * 3);
      }
    }

    const indicesList: number[] = [];
    for (let r = 0; r < this.rows - 1; r++) {
      for (let c = 0; c < this.cols - 1; c++) {
        const cx = PARK.x0 + (c + 0.5) * this.stepX;
        const cz = PARK.z0 + (r + 0.5) * this.stepZ;
        if (holes.some((h) => cx > h.x0 && cx < h.x1 && cz > h.z0 && cz < h.z1)) continue;
        const a = r * this.cols + c;
        const b = a + 1;
        const d = a + this.cols;
        const e = d + 1;
        indicesList.push(a, d, b, b, d, e);
      }
    }
    const indices = new Uint32Array(indicesList);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    scene.add(new THREE.Mesh(geometry, this.material));

    world.createCollider(
      rapier.ColliderDesc.trimesh(positions, indices, rapier.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(1),
    );
  }

  shade(texture: THREE.Texture): void {
    receiveBakedShadow(this.material, texture);
  }

  contains(x: number, z: number): boolean {
    return x > PARK.x0 && x < PARK.x1 && z > PARK.z0 && z < PARK.z1;
  }

  heightAt(x: number, z: number): number {
    const u = clamp((x - PARK.x0) / this.stepX, 0, this.cols - 1.001);
    const v = clamp((z - PARK.z0) / this.stepZ, 0, this.rows - 1.001);
    const c = Math.floor(u);
    const r = Math.floor(v);
    const fu = u - c;
    const fv = v - r;
    const h = (rr: number, cc: number) => this.heights[rr * this.cols + cc];
    const top = h(r, c) * (1 - fu) + h(r, c + 1) * fu;
    const bottom = h(r + 1, c) * (1 - fu) + h(r + 1, c + 1) * fu;
    return top * (1 - fv) + bottom * fv;
  }
}

/** Distance from a point to the climb road, for keeping trees off it. */
export function distanceToClimb(x: number, z: number): number {
  let best = Infinity;
  for (const p of CLIMB) best = Math.min(best, Math.hypot(p.x - x, p.z - z));
  return best;
}

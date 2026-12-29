import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { buildTrafficCar } from "../car-models";
import type { PlayerProbe } from "../city/traffic";
import type { Route } from "./route";

/**
 * Lightweight ambient highway & town traffic for Redrock Flats and Highcrest.
 *
 * Uses a single InstancedMesh (1 draw call) and simple spline-following cars
 * with kinematic Rapier colliders so outer places feel alive at near-zero CPU
 * and GPU cost on moderate hardware.
 */

interface LaneRoute {
  readonly route: Route;
  readonly dists: Float64Array;
  readonly total: number;
  readonly laneOffset: number;
  readonly speed: number;
}

interface AmbientCar {
  readonly lane: LaneRoute;
  s: number;
  dir: 1 | -1;
  speed: number;
  readonly maxSpeed: number;
  readonly body: RAPIER.RigidBody;
  readonly x0: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

const PALETTE = [0xd6453a, 0x3b72b8, 0xe2b23c, 0xe8ecef, 0x4b9478, 0x8e569e, 0xd87c3a, 0x5c6876];

const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

export class PlaceTraffic {
  private readonly mesh: THREE.InstancedMesh;
  private readonly cars: AmbientCar[] = [];

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
    routes: readonly { route: Route; count: number; laneOffset: number; speed: number }[],
  ) {
    const lanes: LaneRoute[] = routes
      .filter((r) => r.route.length >= 4 && r.count > 0)
      .map((r) => {
        const dists = new Float64Array(r.route.length);
        for (let i = 1; i < r.route.length; i++) {
          const a = r.route[i - 1], b = r.route[i];
          dists[i] = dists[i - 1] + Math.hypot(b.x - a.x, b.z - a.z);
        }
        return {
          route: r.route,
          dists,
          total: dists[dists.length - 1],
          laneOffset: r.laneOffset,
          speed: r.speed,
        };
      });

    const totalCars = routes.reduce((acc, r) => acc + (r.route.length >= 4 ? r.count : 0), 0);
    const geo = buildTrafficCar("car");
    const mat = new THREE.MeshPhongMaterial({
      vertexColors: true,
      shininess: 68,
      specular: new THREE.Color(0x556270),
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, totalCars));
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;

    let idx = 0;
    routes.forEach((def, rIdx) => {
      const lane = lanes[rIdx];
      if (!lane || lane.total < 120) return;
      for (let i = 0; i < def.count; i++) {
        const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
        const margin = 70;
        const span = Math.max(40, lane.total - margin * 2);
        const s = margin + ((i + 0.5) / def.count) * span;
        const maxSpeed = lane.speed * (0.86 + ((idx * 37) % 10) * 0.03);
        const pose = sampleLane(lane, s, dir);
        const body = world.createRigidBody(
          rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(pose.x, pose.y + 0.65, pose.z),
        );
        world.createCollider(rapier.ColliderDesc.cuboid(0.92, 0.65, 2.2).setFriction(0.2), body);
        this.cars.push({
          lane,
          s,
          dir,
          speed: maxSpeed,
          maxSpeed,
          body,
          x0: pose.x,
          x: pose.x,
          y: pose.y,
          z: pose.z,
          yaw: pose.yaw,
        });
        this.mesh.setColorAt(idx, _col.setHex(PALETTE[idx % PALETTE.length]));
        idx++;
      }
    });

    this.mesh.count = this.cars.length;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.syncMatrices();
    scene.add(this.mesh);
  }

  get count(): number {
    return this.cars.length;
  }

  /** Nearest ambient car distance to a world point (used for free-roam near-miss combos). */
  nearestTo(pos: THREE.Vector3): { distance: number; relSpeed: number } | null {
    let bestD = Infinity;
    let bestSpeed = 0;
    for (const c of this.cars) {
      const d = Math.hypot(c.x - pos.x, c.z - pos.z);
      if (d < bestD) {
        bestD = d;
        bestSpeed = c.speed;
      }
    }
    return bestD < Infinity ? { distance: bestD, relSpeed: bestSpeed } : null;
  }

  step(dt: number, player: PlayerProbe): void {
    const px = player.position.x;
    const pz = player.position.z;
    for (const c of this.cars) {
      // Gentle yielding if the player is right ahead in the same lane.
      const fx = Math.sin(c.yaw);
      const fz = -Math.cos(c.yaw);
      const dx = px - c.x;
      const dz = pz - c.z;
      const ahead = dx * fx + dz * fz;
      const side = Math.abs(-dz * fx + dx * fz);
      const blocked = ahead > 2 && ahead < 26 && side < 3.4;
      const targetSpeed = blocked ? 0 : c.maxSpeed;
      c.speed += (targetSpeed - c.speed) * Math.min(1, dt * (blocked ? 5 : 2));
      c.s += c.dir * c.speed * dt;
      const margin = 55;
      if (c.s > c.lane.total - margin) {
        c.s = c.lane.total - margin;
        c.dir = -1;
      } else if (c.s < margin) {
        c.s = margin;
        c.dir = 1;
      }
      const pose = sampleLane(c.lane, c.s, c.dir);
      c.x = pose.x;
      c.y = pose.y;
      c.z = pose.z;
      c.yaw = pose.yaw;
      c.body.setNextKinematicTranslation({ x: c.x, y: c.y + 0.65, z: c.z });
      c.body.setNextKinematicRotation({ x: 0, y: Math.sin(-c.yaw / 2), z: 0, w: Math.cos(c.yaw / 2) });
    }
  }

  render(): void {
    this.syncMatrices();
  }

  private syncMatrices(): void {
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      _pos.set(c.x, c.y + 0.02, c.z);
      _quat.setFromAxisAngle(_up, -c.yaw);
      _mat.compose(_pos, _quat, _scale);
      this.mesh.setMatrixAt(i, _mat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

function sampleLane(lane: LaneRoute, s: number, dir: 1 | -1): { x: number; y: number; z: number; yaw: number } {
  const { route, dists } = lane;
  let i = 0;
  while (i < dists.length - 2 && dists[i + 1] < s) i++;
  const span = dists[i + 1] - dists[i] || 1;
  const t = Math.max(0, Math.min(1, (s - dists[i]) / span));
  const a = route[i];
  const b = route[i + 1];
  const cx = a.x + (b.x - a.x) * t;
  const cy = a.y + (b.y - a.y) * t;
  const cz = a.z + (b.z - a.z) * t;
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const dx = ((b.x - a.x) / l) * dir;
  const dz = ((b.z - a.z) / l) * dir;
  // Right-hand lane offset relative to direction of travel
  const rx = -dz;
  const rz = dx;
  return {
    x: cx + rx * lane.laneOffset,
    y: cy,
    z: cz + rz * lane.laneOffset,
    yaw: Math.atan2(dx, -dz),
  };
}

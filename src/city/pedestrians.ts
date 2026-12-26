import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { FIRST_CAR } from "../cars";
import { BLOCKS, KERB_HEIGHT, clamp, makeRandom, type Block } from "./layout";
import { ROADS, roadAt, roadWithin, type Road, type RoadSpot } from "./roads";

/**
 * People on the pavements. They stroll round their block and throw themselves
 * out of the way when you come at them — you cannot hit anyone, by design.
 */

const COUNT = 70;
const NEAR = 170;
const LANE = 1.9; // distance in from the kerb

/** Room kept clear at each end of a lane, where it meets another road. */
const LANE_END = 36;
/** Most people out along the lanes at once: these are quiet places. */
const LANE_COUNT = 16;

interface Walker {
  /** They go round a block, or up and down one side of a lane outside the city. */
  block: Block | null;
  road: Road | null;
  side: 1 | -1;
  s: number;
  pace: number;
  direction: 1 | -1;
  phase: number;
  /** Seconds into a dive; negative while walking. */
  dive: number;
  diveX: number;
  diveZ: number;
  /** Offset from the walking line after a dive, easing back to zero. */
  offsetX: number;
  offsetZ: number;
  x: number;
  z: number;
}

const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _tilt = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const _axis = new THREE.Vector3();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _spot: RoadSpot = { x: 0, y: 0, z: 0, dx: 0, dz: 0 };
const _color = new THREE.Color();

const CLOTHES = [0xc4473a, 0x2e5f8a, 0xe0b04a, 0x4d7a57, 0xe8e2d5, 0x6b4a78, 0x2c3036, 0xd77f52];

export interface PedestrianHazard {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly reach: readonly [number, number];
  readonly early?: boolean;
}

export class Pedestrians {
  /** Half-width and half-length of what they have to get out of the way of. */
  reach = FIRST_CAR.shape.reach;

  private readonly walkers: Walker[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly random = makeRandom(4242);
  private clock = 0;
  private blocks: Block[] = [];
  private lanes: Road[] = [];
  private readonly nearbyAt = new THREE.Vector2(1e9, 0);

  constructor(
    scene: THREE.Scene,
    private readonly groundAt: (x: number, z: number) => number,
  ) {
    const geometry = mergeGeometries([
      tinted(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0xffffff, 1.08),
      tinted(new THREE.BoxGeometry(0.34, 0.78, 0.22), 0x3a3f4a, 0.39),
      tinted(new THREE.IcosahedronGeometry(0.17, 0), 0xc98f6b, 1.6),
    ]);
    this.mesh = new THREE.InstancedMesh(
      geometry,
      new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
      COUNT,
    );
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < COUNT; i++) {
      this.mesh.setColorAt(i, _color.setHex(CLOTHES[i % CLOTHES.length]));
      this.walkers.push({
        block: BLOCKS[0], road: null, side: 1, s: 0, pace: 1.2, direction: 1, phase: this.random() * 6, dive: -1,
        diveX: 0, diveZ: 0, offsetX: 0, offsetZ: 0, x: 1e6, z: 1e6,
      });
    }
    scene.add(this.mesh);
  }

  /** `horn` sends anyone in front of you running early. Returns reckless close dodges from the player. */
  update(
    dt: number,
    player: THREE.Vector3,
    velocity: THREE.Vector3,
    horn: boolean,
    extra: PedestrianHazard | null = null,
    rivals: readonly PedestrianHazard[] = [],
  ): number {
    this.clock += dt;
    this.lookAround(player);
    const speed = Math.hypot(velocity.x, velocity.z);
    const vx = speed > 0.1 ? velocity.x / speed : 0;
    const vz = speed > 0.1 ? velocity.z / speed : 0;
    const [halfWidth, halfLength] = this.reach;

    const exSpeed = extra ? Math.hypot(extra.velocity.x, extra.velocity.z) : 0;
    const evx = exSpeed > 0.1 ? extra!.velocity.x / exSpeed : 0;
    const evz = exSpeed > 0.1 ? extra!.velocity.z / exSpeed : 0;
    let playerDodges = 0;

    const checkDodge = (
      w: Walker,
      cx: number,
      cz: number,
      dirX: number,
      dirZ: number,
      spd: number,
      hw: number,
      hl: number,
      early: boolean,
      countReckless = false,
    ): void => {
      if (w.dive >= 0 || spd <= 3.5) return;
      const dx = w.x - cx;
      const dz = w.z - cz;
      const ahead = dx * dirX + dz * dirZ;
      const side = dx * -dirZ + dz * dirX;
      const closeReach = spd * 0.75 + 0.9 + hl;
      const reach = early ? spd * 1.4 + 0.9 + hl : closeReach;
      if (ahead > 1.1 - hl && ahead < reach && Math.abs(side) < 1.4 + hw) {
        const away = side >= 0 ? 1 : -1;
        w.dive = 0;
        w.diveX = -dirZ * away;
        w.diveZ = dirX * away;
        if (countReckless && spd > 9.5 && ahead < closeReach + 1.2) playerDodges++;
      }
    };

    this.walkers.forEach((w, i) => {
      if (Math.hypot(w.x - player.x, w.z - player.z) > NEAR) this.relocate(w, player);

      if (w.dive < 0) {
        w.s += w.pace * w.direction * dt;
        const ease = Math.exp(-dt * 1.2);
        w.offsetX *= ease;
        w.offsetZ *= ease;
      }
      const facing = this.walk(w);
      w.x = _position.x + w.offsetX;
      w.z = _position.z + w.offsetZ;

      checkDodge(w, player.x, player.z, vx, vz, speed, halfWidth, halfLength, horn, true);
      if (extra) {
        checkDodge(
          w,
          extra.position.x,
          extra.position.z,
          evx,
          evz,
          exSpeed,
          extra.reach[0],
          extra.reach[1],
          Boolean(extra.early),
        );
      }
      for (const r of rivals) {
        const rs = Math.hypot(r.velocity.x, r.velocity.z);
        if (rs <= 3.5) continue;
        checkDodge(w, r.position.x, r.position.z, r.velocity.x / rs, r.velocity.z / rs, rs, r.reach[0], r.reach[1], false);
      }

      const ground = w.road ? this.groundAt(w.x, w.z) : KERB_HEIGHT;
      let y = ground + Math.abs(Math.sin(this.clock * w.pace * 4.5 + w.phase)) * 0.05;
      _quaternion.setFromAxisAngle(Y_AXIS, facing);
      if (w.dive >= 0) {
        w.dive += dt;
        const leap = clamp(w.dive / 0.5, 0, 1);
        if (w.dive < 0.5) {
          w.offsetX += w.diveX * 7.4 * dt;
          w.offsetZ += w.diveZ * 7.4 * dt;
        }
        // Up, over, flat on the ground, then back to their feet.
        const down = w.dive < 1.5 ? leap : 1 - clamp((w.dive - 1.5) / 0.5, 0, 1);
        y = ground + Math.sin(leap * Math.PI) * 0.75 + down * 0.16;
        _tilt.setFromAxisAngle(_axis.set(w.diveZ, 0, -w.diveX), down * 1.45);
        _quaternion.premultiply(_tilt);
        if (w.dive > 2) w.dive = -1;
      }
      this.mesh.setMatrixAt(i, _matrix.compose(_position.set(w.x, y, w.z), _quaternion, _one));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    return playerDodges;
  }

  /** Writes the walking-line position to `_position`; returns the facing yaw. */
  private walk(w: Walker): number {
    const b = w.block;
    if (!b) return this.walkLane(w, w.road!);
    const width = b.x1 - b.x0 - LANE * 2;
    const depth = b.z1 - b.z0 - LANE * 2;
    const loop = (width + depth) * 2;
    let s = ((w.s % loop) + loop) % loop;
    const x0 = b.x0 + LANE;
    const z0 = b.z0 + LANE;
    let yaw: number;
    if (s < width) {
      _position.set(x0 + s, 0, z0);
      yaw = -Math.PI / 2;
    } else if ((s -= width) < depth) {
      _position.set(x0 + width, 0, z0 + s);
      yaw = Math.PI;
    } else if ((s -= depth) < width) {
      _position.set(x0 + width - s, 0, z0 + depth);
      yaw = Math.PI / 2;
    } else {
      s -= width;
      _position.set(x0, 0, z0 + depth - s);
      yaw = 0;
    }
    return w.direction > 0 ? yaw : yaw + Math.PI;
  }

  private walkLane(w: Walker, road: Road): number {
    const last = road.length - LANE_END;
    if (w.s < LANE_END || w.s > last) {
      w.s = clamp(w.s, LANE_END, last);
      w.direction = w.direction > 0 ? -1 : 1;
    }
    roadAt(road, w.s, _spot);
    const across = w.side * (road.half + LANE);
    _position.set(_spot.x - _spot.dz * across, 0, _spot.z + _spot.dx * across);
    return Math.atan2(-_spot.dx * w.direction, -_spot.dz * w.direction);
  }

  /** Works out now and then which blocks and lanes are close enough to matter. */
  private lookAround(player: THREE.Vector3): void {
    if (Math.hypot(this.nearbyAt.x - player.x, this.nearbyAt.y - player.z) < 20) return;
    this.nearbyAt.set(player.x, player.z);
    this.blocks = BLOCKS.filter(
      (b) => Math.hypot(player.x - clamp(player.x, b.x0, b.x1), player.z - clamp(player.z, b.z0, b.z1)) < NEAR,
    );
    this.lanes = ROADS.filter((r) => r.kind === "street" && r.length > 2 * LANE_END && roadWithin(r, 0, r.length, player.x, player.z, NEAR));
  }

  private relocate(w: Walker, player: THREE.Vector3): void {
    const { blocks, lanes } = this;
    const inLanes = this.walkers.filter((o) => o !== w && o.road).length;
    const choices = blocks.length + (inLanes < LANE_COUNT ? lanes.length : 0);
    for (let attempt = 0; attempt < 12 && choices > 0; attempt++) {
      const pick = Math.floor(this.random() * choices);
      w.block = blocks[pick] ?? null;
      w.road = w.block ? null : lanes[pick - blocks.length];
      w.side = this.random() < 0.5 ? 1 : -1;
      w.s = this.random() * 600;
      w.direction = this.random() < 0.5 ? 1 : -1;
      w.pace = 1.1 + this.random() * 0.7;
      w.dive = -1;
      w.offsetX = w.offsetZ = 0;
      this.walk(w);
      const d = Math.hypot(_position.x - player.x, _position.z - player.z);
      if (d > 35 && d < NEAR) return;
    }
    // Nowhere to walk round here: off the stage, out of sight.
    w.block = BLOCKS[0];
    w.road = null;
    w.offsetX = 1e5;
  }
}

function tinted(geometry: THREE.BufferGeometry, color: number, y: number): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.deleteAttribute("uv");
  g.translate(0, y, 0);
  const c = new THREE.Color(color);
  const colors = new Float32Array(g.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

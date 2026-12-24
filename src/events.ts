import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { EDGES, clamp, makeRandom, type Edge, type Node } from "./city/layout";
import type { PlayerProbe } from "./city/traffic";
import { clearOfHidingSpots } from "./hidden-cars";
import { RACES } from "./races";

/**
 * Random world events that happen while free driving.
 *
 * At most one event runs at a time, chosen from a shuffle bag so the same one
 * never plays twice in a row. All meshes and rigid bodies are preallocated once
 * at boot and disabled while idle, so idle cost is zero.
 */

export type EventKind = "ramp-truck" | "fire-engine";

const ALL_EVENTS: readonly EventKind[] = ["ramp-truck", "fire-engine"];

/** Hazard exposed to traffic and pedestrians so nobody clips or gets hit. */
export interface EventHazard {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly reach: readonly [number, number];
  /** True when approaching with a siren so pedestrians dive early. */
  readonly early: boolean;
}

interface Leg {
  p0: THREE.Vector2;
  p1: THREE.Vector2;
  p2: THREE.Vector2;
  length: number;
  to: Node | null;
  edge: Edge;
}

const INITIAL_MIN_WAIT = 28;
const INITIAL_MAX_WAIT = 42;
const MIN_WAIT = 55;
const MAX_WAIT = 90;

// Ramp truck: 3.6 m wide, 11.4 m ramp climbing 6° -> 10° to 1.78 m so all five
// cars (including the 2.64 m wide, 10.5 m long bus and the 4x4) ride up smoothly.
const RAMP_HALF_W = 1.8;
const RAMP_LENGTH = 11.4;
const RAMP_HEIGHT = 1.78;
const RAMP_REACH: readonly [number, number] = [1.85, 5.8];

// Fire engine: heavy pumper using traffic bus crash weight (2600).
const FIRE_HALF: readonly [number, number, number] = [1.15, 1.35, 4.4];
const FIRE_REACH: readonly [number, number] = [1.22, 4.45];
const FIRE_MASS = 2600;
const FIRE_SPEED = 20;

const _quat = new THREE.Quaternion();
const _point = new THREE.Vector2();
const _tangent = new THREE.Vector2();
const _local = new THREE.Vector3();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

export class WorldEvents {
  /** Active event kind, or null when free roam is quiet. */
  active: EventKind | null = null;
  /** Distance from player to an active siren, or null when no siren is sounding. */
  sirenDistance: number | null = null;

  private readonly random = makeRandom(3107);
  private readonly bag: EventKind[] = [];
  private lastKind: EventKind | null = null;
  private cooldown: number;
  private elapsed = 0;

  // Preallocated ramp truck
  private readonly rampGroup: THREE.Group;
  private readonly rampLamps: THREE.MeshBasicMaterial;
  private readonly rampBody: RAPIER.RigidBody;
  private readonly rampPos = new THREE.Vector3(0, -100, 0);
  private readonly rampVel = new THREE.Vector3();
  private rampYaw = 0;
  private rampDirX = 0;
  private rampDirZ = -1;
  private rampRemain = 0;
  private rampSpeed = 0;

  // Preallocated fire engine
  private readonly fireGroup: THREE.Group;
  private readonly fireRed: THREE.MeshBasicMaterial;
  private readonly fireBlue: THREE.MeshBasicMaterial;
  private readonly fireBody: RAPIER.RigidBody;
  private readonly firePos = new THREE.Vector3(0, -120, 0);
  private readonly fireVel = new THREE.Vector3();
  private readonly fireHeading = new THREE.Vector2(0, -1);
  private fireLeg: Leg | null = null;
  private fireS = 0;
  private fireLane = 3.2;
  private fireSpeed = FIRE_SPEED;
  private fireLoose = false;

  private readonly hazardBuf: {
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    reach: readonly [number, number];
    early: boolean;
  } = {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    reach: FIRE_REACH,
    early: false,
  };

  constructor(
    scene: THREE.Scene,
    private readonly rapier: typeof RAPIER,
    world: RAPIER.World,
  ) {
    this.cooldown = INITIAL_MIN_WAIT + this.random() * (INITIAL_MAX_WAIT - INITIAL_MIN_WAIT);
    // --- Ramp truck pool ---------------------------------------------------
    this.rampLamps = new THREE.MeshBasicMaterial({ color: 0xffa818 });
    this.rampGroup = buildRampTruckMesh(this.rampLamps);
    this.rampGroup.visible = false;
    scene.add(this.rampGroup);

    this.rampBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -100, 0).setEnabled(false),
    );
    // Two smooth wedge segments (gentle 6° entry toe -> 10° main slope -> short launch lip)
    // so neither the bus belly nor the sofa nose ever catches on the entry lip.
    const zBack = RAMP_LENGTH / 2; // +5.7 (rear entry)
    const zMid = zBack - 3.4; // +2.3
    const zFront = -RAMP_LENGTH / 2; // -5.7 (front launch lip)
    const yMid = 0.36;
    const addWedge = (z0: number, y0: number, z1: number, y1: number) => {
      const hull = rapier.ColliderDesc.convexHull(
        new Float32Array([
          -RAMP_HALF_W, -0.05, z0,
          RAMP_HALF_W, -0.05, z0,
          -RAMP_HALF_W, y0, z0,
          RAMP_HALF_W, y0, z0,
          -RAMP_HALF_W, -0.05, z1,
          RAMP_HALF_W, -0.05, z1,
          -RAMP_HALF_W, y1, z1,
          RAMP_HALF_W, y1, z1,
        ]),
      );
      if (hull) world.createCollider(hull.setFriction(1), this.rampBody);
    };
    addWedge(zBack, 0.0, zMid, yMid);
    addWedge(zMid, yMid, zFront, RAMP_HEIGHT);

    // --- Fire engine pool --------------------------------------------------
    this.fireRed = new THREE.MeshBasicMaterial({ color: 0xff2b20 });
    this.fireBlue = new THREE.MeshBasicMaterial({ color: 0x2a7fff });
    this.fireGroup = buildFireEngineMesh(this.fireRed, this.fireBlue);
    this.fireGroup.visible = false;
    scene.add(this.fireGroup);

    this.fireBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(0, -120, 0)
        .setLinearDamping(0.35)
        .setAngularDamping(1.2)
        .setEnabled(false),
    );
    world.createCollider(
      rapier.ColliderDesc.cuboid(...FIRE_HALF)
        .setTranslation(0, FIRE_HALF[1] + 0.02, 0)
        .setMass(FIRE_MASS)
        .setFriction(0.22)
        .setFrictionCombineRule(rapier.CoefficientCombineRule.Min)
        .setRestitution(0.12),
      this.fireBody,
    );
  }

  /** Active event vehicle as a hazard for traffic & pedestrians, or null. */
  hazard(): EventHazard | null {
    if (this.active === "ramp-truck") {
      this.hazardBuf.position.copy(this.rampPos);
      this.hazardBuf.velocity.copy(this.rampVel);
      this.hazardBuf.reach = RAMP_REACH;
      this.hazardBuf.early = false;
      return this.hazardBuf;
    }
    if (this.active === "fire-engine") {
      this.hazardBuf.position.copy(this.firePos);
      this.hazardBuf.velocity.copy(this.fireVel);
      this.hazardBuf.reach = FIRE_REACH;
      this.hazardBuf.early = !this.fireLoose;
      return this.hazardBuf;
    }
    return null;
  }

  /** Immediately clears any running event (called when a race begins). */
  clear(): void {
    this.active = null;
    this.sirenDistance = null;
    this.elapsed = 0;

    this.rampGroup.visible = false;
    this.rampBody.setEnabled(false);
    this.rampBody.setTranslation({ x: 0, y: -100, z: 0 }, false);
    this.rampVel.set(0, 0, 0);

    this.fireGroup.visible = false;
    this.fireBody.setEnabled(false);
    if (this.fireLoose) {
      this.fireLoose = false;
      this.fireBody.setLinvel({ x: 0, y: 0, z: 0 }, false);
      this.fireBody.setAngvel({ x: 0, y: 0, z: 0 }, false);
      this.fireBody.setBodyType(this.rapier.RigidBodyType.KinematicPositionBased, false);
    }
    this.fireBody.setTranslation({ x: 0, y: -120, z: 0 }, false);
    this.fireVel.set(0, 0, 0);
    this.fireLeg = null;
  }

  /** Fixed 60 Hz step. */
  step(dt: number, roaming: boolean, player: PlayerProbe): void {
    if (!roaming) {
      if (this.active) this.clear();
      return;
    }

    if (!this.active) {
      this.sirenDistance = null;
      const playerSpeed = Math.hypot(player.velocity.x, player.velocity.z);
      if (playerSpeed < 2) return;
      this.cooldown -= dt;
      if (this.cooldown <= 0) {
        const next = this.drawNext();
        if (this.spawn(next, player)) {
          this.lastKind = next;
        } else {
          // Retry shortly if player is deep in Hill Park or off-grid.
          this.cooldown = 8;
        }
      }
      return;
    }

    this.elapsed += dt;
    if (this.active === "ramp-truck") this.stepRampTruck(dt, player);
    else if (this.active === "fire-engine") this.stepFireEngine(dt, player);
  }

  render(seconds: number): void {
    if (this.active === "ramp-truck") {
      this.rampGroup.position.copy(this.rampPos);
      this.rampGroup.quaternion.setFromAxisAngle(Y_AXIS, this.rampYaw);
      const blink = Math.floor(seconds * 3.5) % 2 === 0;
      this.rampLamps.color.setHex(blink ? 0xffb824 : 0x5c3b08);
    } else if (this.active === "fire-engine") {
      this.fireGroup.position.copy(this.firePos);
      if (this.fireLoose) {
        const r = this.fireBody.rotation();
        this.fireGroup.quaternion.set(r.x, r.y, r.z, r.w);
      } else {
        this.fireGroup.quaternion.setFromAxisAngle(Y_AXIS, Math.atan2(-this.fireHeading.x, -this.fireHeading.y));
      }
      const flip = Math.floor(seconds * 6) % 2 === 0;
      this.fireRed.color.setHex(flip ? 0xff2b20 : 0x4a0c0a);
      this.fireBlue.color.setHex(flip ? 0x0c1e4a : 0x2a88ff);
    }
  }

  /** Spawns a chosen event on a suitable street near the player. Returns true if placed. */
  spawn(kind: EventKind, player: PlayerProbe, near = false): boolean {
    if (this.active) this.clear();
    const ok = kind === "ramp-truck" ? this.spawnRampTruck(player, near) : this.spawnFireEngine(player, near);
    if (ok) {
      this.active = kind;
      this.elapsed = 0;
      this.lastKind = kind;
      this.cooldown = MIN_WAIT + this.random() * (MAX_WAIT - MIN_WAIT);
    }
    return ok;
  }

  // --- Shuffle bag ---------------------------------------------------------

  private drawNext(): EventKind {
    if (this.bag.length === 0) {
      this.bag.push(...ALL_EVENTS);
      for (let i = this.bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1));
        [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
      }
      // Never play the same event twice in a row.
      if (this.bag.length > 1 && this.bag[this.bag.length - 1] === this.lastKind) {
        [this.bag[0], this.bag[this.bag.length - 1]] = [this.bag[this.bag.length - 1], this.bag[0]];
      }
    }
    return this.bag.pop()!;
  }

  // --- Event 1: Flatbed ramp truck -----------------------------------------

  private spawnRampTruck(player: PlayerProbe, near: boolean): boolean {
    const minDist = near ? 32 : 70;
    const maxDist = near ? 130 : 155;
    let best: {
      x: number;
      z: number;
      dirX: number;
      dirZ: number;
      remain: number;
      score: number;
    } | null = null;

    for (const edge of EDGES) {
      if (!edge.traffic || edge.bridge) continue;
      const alongX = edge.axis === "x";
      const start = alongX ? edge.a.x + edge.a.hx + 16 : edge.a.z + edge.a.hz + 16;
      const end = alongX ? edge.b.x - edge.b.hx - 16 : edge.b.z - edge.b.hz - 16;
      const usable = end - start;
      if (usable < 36) continue;

      const lane = edge.width > 20 ? 3.2 : edge.width / 4;
      for (const dir of [1, -1] as const) {
        const dirX = alongX ? dir : 0;
        const dirZ = alongX ? 0 : dir;
        // Right-hand lane for travel direction (dirX, dirZ).
        const mid = (start + end) * 0.5;
        const x = (alongX ? mid : edge.a.x) - dirZ * lane;
        const z = (alongX ? edge.a.z : mid) + dirX * lane;

        const dx = x - player.position.x;
        const dz = z - player.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist < minDist || dist > maxDist) continue;
        if (!clearOfRaceStarts(x, z, 36) || !clearOfHidingSpots({ x, z })) continue;

        const aheadDot = (dx * player.heading.x + dz * player.heading.z) / dist;
        const alignDot = dirX * player.heading.x + dirZ * player.heading.z;
        // Prefer streets ahead of the player and facing the same direction so
        // the rear ramp faces the player naturally.
        const score = aheadDot * 2.2 + alignDot * 1.4 - dist / 180;
        if (!best || score > best.score) {
          best = { x, z, dirX, dirZ, remain: usable * 0.45, score };
        }
      }
    }

    if (!best) return false;
    this.rampPos.set(best.x, 0, best.z);
    this.rampDirX = best.dirX;
    this.rampDirZ = best.dirZ;
    this.rampYaw = Math.atan2(-best.dirX, -best.dirZ);
    this.rampRemain = best.remain;
    this.rampSpeed = 3.5;
    this.rampVel.set(this.rampDirX * this.rampSpeed, 0, this.rampDirZ * this.rampSpeed);

    _quat.setFromAxisAngle(Y_AXIS, this.rampYaw);
    this.rampBody.setTranslation(this.rampPos, true);
    this.rampBody.setRotation(_quat, true);
    this.rampBody.setEnabled(true);
    this.rampGroup.position.copy(this.rampPos);
    this.rampGroup.quaternion.copy(_quat);
    this.rampGroup.visible = true;
    return true;
  }

  private stepRampTruck(dt: number, player: PlayerProbe): void {
    const dist = Math.hypot(this.rampPos.x - player.position.x, this.rampPos.z - player.position.z);
    if ((dist > 220 && this.elapsed > 5) || (this.elapsed > 60 && dist > 42)) {
      this.clear();
      return;
    }

    // Cruise gently forward until near the junction end of the block, then hold
    // kerbside with hazards flashing so it's easy to line up and jump.
    const targetSpeed = this.rampRemain > 6 ? 3.5 : 0;
    this.rampSpeed += clamp(targetSpeed - this.rampSpeed, -5 * dt, 3 * dt);
    const stepDist = this.rampSpeed * dt;
    this.rampRemain = Math.max(0, this.rampRemain - stepDist);
    this.rampPos.x += this.rampDirX * stepDist;
    this.rampPos.z += this.rampDirZ * stepDist;
    this.rampVel.set(this.rampDirX * this.rampSpeed, 0, this.rampDirZ * this.rampSpeed);

    this.rampBody.setNextKinematicTranslation(this.rampPos);
    _quat.setFromAxisAngle(Y_AXIS, this.rampYaw);
    this.rampBody.setNextKinematicRotation(_quat);
  }

  // --- Event 2: Fire engine run --------------------------------------------

  private spawnFireEngine(player: PlayerProbe, near: boolean): boolean {
    const minDist = near ? 40 : 90;
    const maxDist = near ? 210 : 210;
    let best: { leg: Leg; s: number; lane: number; score: number } | null = null;

    for (const edge of EDGES) {
      if (!edge.traffic) continue;
      const lane = edge.width > 20 ? 3.2 : edge.width / 4;
      for (const from of [edge.a, edge.b]) {
        const leg = makeStreetLeg(edge, from, lane);
        const s = leg.length * 0.25;
        const x = leg.p0.x + ((leg.p2.x - leg.p0.x) * s) / leg.length;
        const z = leg.p0.y + ((leg.p2.y - leg.p0.y) * s) / leg.length;
        const dx = x - player.position.x;
        const dz = z - player.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist < minDist || dist > maxDist) continue;

        const dirX = (leg.p2.x - leg.p0.x) / leg.length;
        const dirZ = (leg.p2.y - leg.p0.y) / leg.length;
        // Prefer wide avenues heading toward or across the player's neighbourhood.
        const toward = (-dx * dirX - dz * dirZ) / dist;
        const wideBonus = edge.width >= 18 ? 1.2 : 0;
        const score = toward * 1.8 + wideBonus - dist / 220;
        if (!best || score > best.score) best = { leg, s, lane, score };
      }
    }

    if (!best) return false;
    this.fireLeg = best.leg;
    this.fireS = best.s;
    this.fireLane = best.lane;
    this.fireSpeed = FIRE_SPEED;
    this.fireLoose = false;

    this.poseFireEngine();
    this.fireBody.setBodyType(this.rapier.RigidBodyType.KinematicPositionBased, false);
    this.fireBody.setLinvel({ x: 0, y: 0, z: 0 }, false);
    this.fireBody.setAngvel({ x: 0, y: 0, z: 0 }, false);
    this.fireBody.setTranslation(this.firePos, true);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.fireHeading.x, -this.fireHeading.y));
    this.fireBody.setRotation(_quat, true);
    this.fireBody.setEnabled(true);
    this.fireGroup.position.copy(this.firePos);
    this.fireGroup.quaternion.copy(_quat);
    this.fireGroup.visible = true;
    this.sirenDistance = Math.hypot(this.firePos.x - player.position.x, this.firePos.z - player.position.z);
    return true;
  }

  private stepFireEngine(dt: number, player: PlayerProbe): void {
    const dist = Math.hypot(this.firePos.x - player.position.x, this.firePos.z - player.position.z);
    if ((dist > 260 && this.elapsed > 6) || this.firePos.y < -8 || (this.elapsed > 45 && dist > 60)) {
      this.clear();
      return;
    }

    if (this.fireLoose) {
      const t = this.fireBody.translation();
      const r = this.fireBody.rotation();
      const lv = this.fireBody.linvel();
      this.firePos.set(t.x, t.y, t.z);
      this.fireVel.set(lv.x, lv.y, lv.z);
      _local.set(0, 0, -1).applyQuaternion(_quat.set(r.x, r.y, r.z, r.w));
      if (Math.hypot(_local.x, _local.z) > 0.2) this.fireHeading.set(_local.x, _local.z).normalize();
      this.sirenDistance = null;
      if (dist > 130) this.clear();
      return;
    }

    this.sirenDistance = dist;

    if (dist < 24 && this.aboutToTouchFire(player)) {
      this.fireLoose = true;
      this.sirenDistance = null;
      this.fireBody.setBodyType(this.rapier.RigidBodyType.Dynamic, true);
      this.fireBody.setLinvel({ x: this.fireHeading.x * this.fireSpeed, y: 0, z: this.fireHeading.y * this.fireSpeed }, true);
      this.fireBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
      return;
    }

    const leg = this.fireLeg!;
    const target = leg.to ? FIRE_SPEED : 10;
    this.fireSpeed += clamp(target - this.fireSpeed, -10 * dt, 7 * dt);
    this.fireS += this.fireSpeed * dt;
    if (this.fireS >= leg.length) {
      this.fireS -= leg.length;
      this.fireLeg = leg.to
        ? this.turnFireEngine(leg, leg.to)
        : makeStreetLeg(leg.edge, exitNode(leg), this.fireLane);
    }

    this.poseFireEngine();
    this.fireVel.set(this.fireHeading.x * this.fireSpeed, 0, this.fireHeading.y * this.fireSpeed);
    this.fireBody.setNextKinematicTranslation(this.firePos);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.fireHeading.x, -this.fireHeading.y));
    this.fireBody.setNextKinematicRotation(_quat);
  }

  private poseFireEngine(): void {
    const { p0, p1, p2, length } = this.fireLeg!;
    const t = clamp(this.fireS / length, 0, 1);
    const u = 1 - t;
    _point.set(u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y);
    _tangent.set(u * (p1.x - p0.x) + t * (p2.x - p1.x), u * (p1.y - p0.y) + t * (p2.y - p1.y)).normalize();
    this.firePos.set(_point.x, 0, _point.y);
    this.fireHeading.copy(_tangent);
  }

  private turnFireEngine(fromLeg: Leg, node: Node): Leg {
    const from = fromLeg.edge;
    const options = node.edges.filter((e) => e !== from && e.traffic);
    const wide = options.filter((e) => e.width >= 18);
    const pool = wide.length > 0 ? wide : options;
    const straight = pool.find((e) => e.axis === from.axis);
    const next =
      pool.length === 0
        ? from
        : straight && this.random() < 0.78
          ? straight
          : pool[Math.floor(this.random() * pool.length)];
    this.fireLane = next.width > 20 ? 3.2 : next.width / 4;
    const p0 = fromLeg.p2.clone();
    const p2 = lanePoint(next, node, this.fireLane, true);
    const p1 =
      next.axis === from.axis
        ? p0.clone().lerp(p2, 0.5)
        : from.axis === "x"
          ? new THREE.Vector2(p2.x, p0.y)
          : new THREE.Vector2(p0.x, p2.y);
    const length = (p0.distanceTo(p1) + p1.distanceTo(p2) + p0.distanceTo(p2)) / 2;
    return { p0, p1, p2, length: Math.max(length, 0.5), to: null, edge: next };
  }

  private aboutToTouchFire(player: PlayerProbe): boolean {
    if (Math.abs(player.position.y - 0.8) > 2.6) return false;
    const relative = Math.hypot(
      player.velocity.x - this.fireHeading.x * this.fireSpeed,
      player.velocity.z - this.fireHeading.y * this.fireSpeed,
    );
    const margin = 0.14 + relative * (2 / 60);
    const dx = player.position.x - this.firePos.x;
    const dz = player.position.z - this.firePos.z;
    const px = player.heading.x;
    const pz = player.heading.z;
    const hx = this.fireHeading.x;
    const hz = this.fireHeading.y;
    const dot = Math.abs(px * hx + pz * hz);
    const cross = Math.abs(px * hz - pz * hx);
    const [w, , l] = FIRE_HALF;
    const [pw, pl] = player.reach;
    return (
      Math.abs(dx * hx + dz * hz) < l + pl * dot + pw * cross + margin &&
      Math.abs(dx * -hz + dz * hx) < w + pl * cross + pw * dot + margin &&
      Math.abs(dx * px + dz * pz) < pl + l * dot + w * cross + margin &&
      Math.abs(dx * -pz + dz * px) < pw + l * cross + w * dot + margin
    );
  }
}

// --- Geometry helpers ------------------------------------------------------

function part(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.deleteAttribute("uv");
  g.translate(x, y, z);
  const c = new THREE.Color(color);
  const colors = new Float32Array(g.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

function wheels(halfWidth: number, axles: readonly number[], radius = 0.42): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    for (const az of axles) {
      const w = new THREE.CylinderGeometry(radius, radius, 0.28, 9).rotateZ(Math.PI / 2).toNonIndexed();
      w.deleteAttribute("uv");
      w.translate(sx * (halfWidth - 0.1), radius, az);
      const colors = new Float32Array(w.getAttribute("position").count * 3).fill(0.02);
      w.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      out.push(w);
    }
  }
  return out;
}

function buildRampTruckMesh(lampMaterial: THREE.MeshBasicMaterial): THREE.Group {
  const group = new THREE.Group();
  const zBack = RAMP_LENGTH / 2;
  const zMid = zBack - 3.4;
  const zFront = -RAMP_LENGTH / 2;
  const yMid = 0.36;

  // Wedge ramp surface built with exact matching profile to the physics collider.
  const positions: number[] = [];
  const colors: number[] = [];
  const pushQuad = (a: number[], b: number[], c: number[], d: number[], hex: number) => {
    const col = new THREE.Color(hex);
    for (const v of [a, b, c, a, c, d]) {
      positions.push(v[0], v[1], v[2]);
      colors.push(col.r, col.g, col.b);
    }
  };
  const hw = RAMP_HALF_W;
  const slices: [number, number, number, number, number][] = [
    [zBack, 0.02, zMid, yMid, 0x3b4047],
    [zMid, yMid, zMid - 2.6, 0.82, 0xe2a824],
    [zMid - 2.6, 0.82, zMid - 5.3, 1.3, 0x3b4047],
    [zMid - 5.3, 1.3, zFront, RAMP_HEIGHT, 0xe2a824],
  ];
  for (const [z0, y0, z1, y1, deckHex] of slices) {
    // Top deck
    pushQuad([-hw, y0, z0], [hw, y0, z0], [hw, y1, z1], [-hw, y1, z1], deckHex);
    // Side skirts (safety yellow)
    pushQuad([hw, 0.25, z0], [hw, 0.25, z1], [hw, y1, z1], [hw, y0, z0], 0xd99b1e);
    pushQuad([-hw, 0.25, z1], [-hw, 0.25, z0], [-hw, y0, z0], [-hw, y1, z1], 0xd99b1e);
  }
  // Front nose face
  pushQuad([-hw, 0.25, zFront], [hw, 0.25, zFront], [hw, RAMP_HEIGHT, zFront], [-hw, RAMP_HEIGHT, zFront], 0xc48616);

  const rampGeo = new THREE.BufferGeometry();
  rampGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  rampGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  rampGeo.computeVertexNormals();

  const detail = mergeGeometries([
    // Front windscreen inset on the vertical nose + headlights
    part(2.6, 0.55, 0.08, 0, 1.15, zFront - 0.02, 0x1b2a36),
    part(0.45, 0.2, 0.08, -1.25, 0.58, zFront - 0.02, 0xfff4cf),
    part(0.45, 0.2, 0.08, 1.25, 0.58, zFront - 0.02, 0xfff4cf),
    part(3.5, 0.24, 0.22, 0, 0.36, zFront - 0.06, 0x262a2e),
    ...wheels(hw - 0.05, [-3.8, 0.6, 2.2], 0.44),
  ]);

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  group.add(new THREE.Mesh(rampGeo, mat), new THREE.Mesh(detail, mat));

  // Rear flashing amber beacons sitting just outside the wheel track.
  const lampGeo = new THREE.BoxGeometry(0.24, 0.22, 0.24);
  for (const sx of [-1, 1]) {
    const lamp = new THREE.Mesh(lampGeo, lampMaterial);
    lamp.position.set(sx * (hw + 0.04), 0.45, zBack - 0.6);
    group.add(lamp);
  }
  return group;
}

function buildFireEngineMesh(
  redMat: THREE.MeshBasicMaterial,
  blueMat: THREE.MeshBasicMaterial,
): THREE.Group {
  const group = new THREE.Group();
  const [hw, , hl] = FIRE_HALF;
  const red = 0xc92a22;
  const white = 0xf0eee8;
  const silver = 0xb4bcc2;
  const glass = 0x1b2a36;

  const body = mergeGeometries([
    // Main pumper body + cab
    part(hw * 2, 1.85, hl * 2 - 0.2, 0, 1.4, 0, red),
    // White stripe down both sides
    part(hw * 2 + 0.04, 0.24, hl * 2 - 0.4, 0, 1.25, 0, white),
    // Silver equipment shutters on rear sides
    part(hw * 2 + 0.05, 1.0, 4.4, 0, 1.35, 1.3, silver),
    // Front cab windscreen + chrome bumper
    part(hw * 1.82, 0.85, 0.12, 0, 1.8, -hl + 0.08, glass),
    part(hw * 2 + 0.08, 0.34, 0.3, 0, 0.62, -hl - 0.05, silver),
    // Rooftop extension ladder
    part(0.65, 0.22, 5.6, 0, 2.46, 0.9, 0xd8dde0),
    // Headlights and taillights
    part(0.36, 0.2, 0.08, -0.78, 0.88, -hl - 0.02, 0xfff4cf),
    part(0.36, 0.2, 0.08, 0.78, 0.88, -hl - 0.02, 0xfff4cf),
    part(0.36, 0.2, 0.08, -0.78, 0.95, hl + 0.02, 0x9c1712),
    part(0.36, 0.2, 0.08, 0.78, 0.95, hl + 0.02, 0x9c1712),
    ...wheels(hw, [-2.9, 2.3], 0.46),
  ]);
  group.add(new THREE.Mesh(body, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));

  // Roof lightbar: alternating red & blue beacons.
  const bar = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.14, 0.32), new THREE.MeshLambertMaterial({ color: 0x262a2e }));
  bar.position.set(0, 2.38, -2.5);
  const lampGeo = new THREE.BoxGeometry(0.62, 0.22, 0.34);
  const redLamp = new THREE.Mesh(lampGeo, redMat);
  redLamp.position.set(-0.48, 2.52, -2.5);
  const blueLamp = new THREE.Mesh(lampGeo, blueMat);
  blueLamp.position.set(0.48, 2.52, -2.5);
  group.add(bar, redLamp, blueLamp);
  return group;
}

// --- Street graph helpers (mirroring traffic.ts lane conventions) ----------

function lanePoint(edge: Edge, node: Node, lane: number, leaving: boolean): THREE.Vector2 {
  const other = edge.a === node ? edge.b : edge.a;
  const sx = Math.sign(other.x - node.x);
  const sz = Math.sign(other.z - node.z);
  const dx = leaving ? sx : -sx;
  const dz = leaving ? sz : -sz;
  return new THREE.Vector2(
    node.x + sx * (node.hx + 1) - dz * lane,
    node.z + sz * (node.hz + 1) + dx * lane,
  );
}

function makeStreetLeg(edge: Edge, from: Node, lane: number): Leg {
  const to = edge.a === from ? edge.b : edge.a;
  const p0 = lanePoint(edge, from, lane, true);
  const p2 = lanePoint(edge, to, lane, false);
  return { p0, p1: p0.clone().lerp(p2, 0.5), p2, length: p0.distanceTo(p2), to, edge };
}

function exitNode(leg: Leg): Node {
  const { edge, p2 } = leg;
  const da = Math.hypot(edge.a.x - p2.x, edge.a.z - p2.y);
  const db = Math.hypot(edge.b.x - p2.x, edge.b.z - p2.y);
  return da < db ? edge.a : edge.b;
}

function clearOfRaceStarts(x: number, z: number, radius: number): boolean {
  return RACES.every((r) => Math.hypot(r.start.x - x, r.start.z - z) >= radius);
}

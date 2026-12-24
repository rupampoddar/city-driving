import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { EDGES, clamp, makeRandom, type Edge, type Node } from "./city/layout";
import type { PlayerProbe, Traffic } from "./city/traffic";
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
  readonly heading: THREE.Vector2;
  readonly reach: readonly [number, number];
  /** True when approaching with a siren so pedestrians dive early and traffic yields. */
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
// Rolls continuously along streets so it never parks in and blocks a lane.
const RAMP_HALF_W = 1.8;
const RAMP_LENGTH = 11.4;
const RAMP_HEIGHT = 1.78;
const RAMP_REACH: readonly [number, number] = [1.85, 5.8];
const RAMP_SPEED = 6.5;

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
  private readonly rampHeading = new THREE.Vector2(0, -1);
  private rampLeg: Leg | null = null;
  private rampS = 0;
  private rampLane = 3.2;
  private rampSpeed = RAMP_SPEED;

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
  private firePassOffset = 0;
  private fireLoose = false;

  private readonly hazardBuf: {
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    heading: THREE.Vector2;
    reach: readonly [number, number];
    early: boolean;
  } = {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    heading: new THREE.Vector2(0, -1),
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
    // Two smooth wedge segments (gentle 6° entry toe -> 10° main slope)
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
      this.hazardBuf.heading.copy(this.rampHeading);
      this.hazardBuf.reach = RAMP_REACH;
      this.hazardBuf.early = false;
      return this.hazardBuf;
    }
    if (this.active === "fire-engine") {
      this.hazardBuf.position.copy(this.firePos);
      this.hazardBuf.velocity.copy(this.fireVel);
      this.hazardBuf.heading.copy(this.fireHeading);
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
    this.rampLeg = null;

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
    this.firePassOffset = 0;
    this.fireLeg = null;
  }

  /** Fixed 60 Hz step. */
  step(dt: number, roaming: boolean, player: PlayerProbe, traffic: Traffic): void {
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
        if (this.spawn(next, player, traffic, false)) {
          this.lastKind = next;
        } else {
          // Retry shortly if player is deep in Hill Park or traffic crowded the spots.
          this.cooldown = 8;
        }
      }
      return;
    }

    this.elapsed += dt;
    if (this.active === "ramp-truck") this.stepRampTruck(dt, player, traffic);
    else if (this.active === "fire-engine") this.stepFireEngine(dt, player, traffic);
  }

  render(seconds: number): void {
    if (this.active === "ramp-truck") {
      this.rampGroup.position.copy(this.rampPos);
      this.rampGroup.quaternion.setFromAxisAngle(Y_AXIS, Math.atan2(-this.rampHeading.x, -this.rampHeading.y));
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

  /** Spawns a chosen event on a clear street near the player. Returns true if placed. */
  spawn(kind: EventKind, player: PlayerProbe, traffic: Traffic, near = false): boolean {
    if (this.active) this.clear();
    const ok =
      kind === "ramp-truck"
        ? this.spawnRampTruck(player, traffic, near)
        : this.spawnFireEngine(player, traffic, near);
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

  // --- Event 1: Rolling flatbed ramp truck ---------------------------------

  private spawnRampTruck(player: PlayerProbe, traffic: Traffic, near: boolean): boolean {
    // Match ordinary traffic's spawn ring (>= 115 m) so it never pops in right ahead.
    const minDist = near ? 35 : 115;
    const maxDist = near ? 160 : 210;
    let best: { leg: Leg; s: number; lane: number; score: number } | null = null;

    for (const edge of EDGES) {
      if (!edge.traffic || edge.bridge) continue;
      const lane = edge.width > 20 ? 3.2 : edge.width / 4;
      for (const from of [edge.a, edge.b]) {
        const leg = makeStreetLeg(edge, from, lane);
        if (leg.length < 36) continue;
        const s = leg.length * 0.25;
        const x = leg.p0.x + ((leg.p2.x - leg.p0.x) * s) / leg.length;
        const z = leg.p0.y + ((leg.p2.y - leg.p0.y) * s) / leg.length;
        const dx = x - player.position.x;
        const dz = z - player.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist < minDist || dist > maxDist) continue;
        if (!clearOfRaceStarts(x, z, 36) || !clearOfHidingSpots({ x, z })) continue;

        const dirX = (leg.p2.x - leg.p0.x) / leg.length;
        const dirZ = (leg.p2.y - leg.p0.y) / leg.length;
        // Must not spawn on top of or right behind a traffic car.
        if (!traffic.isClear(x, z, RAMP_LENGTH / 2 + 12)) continue;
        if (traffic.aheadGap(x, z, dirX, dirZ, RAMP_HALF_W, RAMP_LENGTH / 2, 24) < 16) continue;

        const aheadDot = (dx * player.heading.x + dz * player.heading.z) / dist;
        const alignDot = dirX * player.heading.x + dirZ * player.heading.z;
        // Outside near-test mode, avoid popping directly down the centreline closer than 135 m.
        if (!near && aheadDot > 0.75 && dist < 135) continue;

        const score = aheadDot * 1.4 + alignDot * 1.2 + (edge.width > 20 ? 0.6 : 0) - dist / 240;
        if (!best || score > best.score) best = { leg, s, lane, score };
      }
    }

    if (!best) return false;
    this.rampLeg = best.leg;
    this.rampS = best.s;
    this.rampLane = best.lane;
    this.rampSpeed = RAMP_SPEED;

    this.poseLeg(this.rampLeg, this.rampS, this.rampPos, this.rampHeading);
    this.rampVel.set(this.rampHeading.x * this.rampSpeed, 0, this.rampHeading.y * this.rampSpeed);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.rampHeading.x, -this.rampHeading.y));
    this.rampBody.setTranslation(this.rampPos, true);
    this.rampBody.setRotation(_quat, true);
    this.rampBody.setEnabled(true);
    this.rampGroup.position.copy(this.rampPos);
    this.rampGroup.quaternion.copy(_quat);
    this.rampGroup.visible = true;
    return true;
  }

  private stepRampTruck(dt: number, player: PlayerProbe, traffic: Traffic): void {
    const dist = Math.hypot(this.rampPos.x - player.position.x, this.rampPos.z - player.position.z);
    const visible = inFrontOfPlayer(this.rampPos.x, this.rampPos.z, player);
    // Only despawn when far past the fog ring, or after its run once out of the player's view.
    if (dist > 295 || (this.elapsed > 60 && dist > 65 && !visible)) {
      this.clear();
      return;
    }

    const leg = this.rampLeg!;
    let target = leg.to ? RAMP_SPEED : 5;

    // Obey red signals so it doesn't cross perpendicular traffic at junctions.
    if (leg.to?.signal) {
      const remaining = leg.length - this.rampS - RAMP_LENGTH / 2 - 5;
      const phase = traffic.phase(leg.to, leg.edge.axis);
      if (phase !== "green" && remaining > -1.5) {
        const stopping = (this.rampSpeed * this.rampSpeed) / (2 * 5);
        if (phase === "red" || remaining > stopping) {
          target = Math.min(target, Math.sqrt(Math.max(0, 2 * 4 * remaining)));
        }
      }
    }

    // Brake smoothly behind any traffic car or player ahead in its corridor —
    // never shove a parked player, while leaving rear-approach ramp launches open.
    const look = 14 + this.rampSpeed * 2;
    let gap = traffic.aheadGap(
      this.rampPos.x,
      this.rampPos.z,
      this.rampHeading.x,
      this.rampHeading.y,
      RAMP_HALF_W + 0.25,
      RAMP_LENGTH / 2,
      look,
    );
    const pdx = player.position.x - this.rampPos.x;
    const pdz = player.position.z - this.rampPos.z;
    const pahead = pdx * this.rampHeading.x + pdz * this.rampHeading.y;
    const pside = Math.abs(pdx * -this.rampHeading.y + pdz * this.rampHeading.x);
    const pdot = Math.abs(this.rampHeading.x * player.heading.x + this.rampHeading.y * player.heading.z);
    const pcross = Math.abs(this.rampHeading.x * player.heading.z - this.rampHeading.y * player.heading.x);
    const pProjW = player.reach[0] * pdot + player.reach[1] * pcross;
    const pProjL = player.reach[1] * pdot + player.reach[0] * pcross;
    const pfree = pahead - RAMP_LENGTH / 2 - pProjL;
    if (
      player.position.y - this.rampPos.y < 1.7 &&
      pfree > -0.6 &&
      pfree <= look + 6 &&
      pside <= RAMP_HALF_W + pProjW + 0.5
    ) {
      if (pfree < gap) gap = pfree;
    }
    if (gap < Infinity) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 5 * (gap - 3.2))));

    const rate = gap < 3.2 ? 32 : target < this.rampSpeed ? 12 : 3.2;
    this.rampSpeed += clamp(target - this.rampSpeed, -rate * dt, rate * dt);
    this.rampS += this.rampSpeed * dt;
    if (this.rampS >= leg.length) {
      this.rampS -= leg.length;
      this.rampLeg = leg.to
        ? this.turnVehicle(leg, leg.to, false, (lane) => (this.rampLane = lane))
        : makeStreetLeg(leg.edge, exitNode(leg), this.rampLane);
    }

    this.poseLeg(this.rampLeg!, this.rampS, this.rampPos, this.rampHeading);
    this.rampVel.set(this.rampHeading.x * this.rampSpeed, 0, this.rampHeading.y * this.rampSpeed);
    this.rampBody.setNextKinematicTranslation(this.rampPos);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.rampHeading.x, -this.rampHeading.y));
    this.rampBody.setNextKinematicRotation(_quat);
  }

  // --- Event 2: Fire engine run --------------------------------------------

  private spawnFireEngine(player: PlayerProbe, traffic: Traffic, near: boolean): boolean {
    const minDist = near ? 45 : 115;
    const maxDist = 210;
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
        // Must spawn in clear space, never on top of or immediately behind traffic.
        if (!traffic.isClear(x, z, FIRE_HALF[2] + 12)) continue;
        if (traffic.aheadGap(x, z, dirX, dirZ, FIRE_HALF[0], FIRE_HALF[2], 28) < 18) continue;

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
    this.firePassOffset = 0;
    this.fireLoose = false;

    this.poseLeg(this.fireLeg, this.fireS, this.firePos, this.fireHeading);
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

  private stepFireEngine(dt: number, player: PlayerProbe, traffic: Traffic): void {
    const dist = Math.hypot(this.firePos.x - player.position.x, this.firePos.z - player.position.z);
    const visible = inFrontOfPlayer(this.firePos.x, this.firePos.z, player);
    if (dist > 295 || this.firePos.y < -8 || (this.elapsed > 45 && dist > 65 && !visible)) {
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
      if (dist > 130 && !visible) this.clear();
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
    let target = leg.to ? FIRE_SPEED : 10;

    // On straight legs, shift left toward the centreline (staying in our own half)
    // whenever same-direction traffic is ahead or yielding beside us, so we pass
    // cleanly even on 16 m / 18 m streets without stalling behind pulled-over cars.
    this.poseLeg(leg, this.fireS, _local, this.fireHeading);
    const wantPass =
      leg.to &&
      traffic.hasSameLaneTraffic(
        _local.x,
        _local.z,
        this.fireHeading.x,
        this.fireHeading.y,
        FIRE_HALF[0],
        FIRE_HALF[2],
        3,
        68,
      )
        ? -Math.max(0, this.fireLane - FIRE_HALF[0] - 0.35)
        : 0;
    const passRate = wantPass < this.firePassOffset ? 6 : 3.2;
    this.firePassOffset += clamp(wantPass - this.firePassOffset, -passRate * dt, passRate * dt);
    const curX = _local.x - this.fireHeading.y * this.firePassOffset;
    const curZ = _local.z + this.fireHeading.x * this.firePassOffset;

    // Brake for any car still occupying the fire engine's shifted corridor (e.g. cross-traffic).
    const look = 16 + this.fireSpeed * 1.8;
    const gap = traffic.aheadGap(
      curX,
      curZ,
      this.fireHeading.x,
      this.fireHeading.y,
      FIRE_HALF[0] + 0.12,
      FIRE_HALF[2],
      look,
    );
    if (gap < Infinity) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 9 * (gap - 3.2))));

    const rate = gap < 3.2 ? 36 : target < this.fireSpeed ? 16 : 7;
    this.fireSpeed += clamp(target - this.fireSpeed, -rate * dt, rate * dt);
    this.fireS += this.fireSpeed * dt;
    if (this.fireS >= leg.length) {
      this.fireS -= leg.length;
      this.fireLeg = leg.to
        ? this.turnVehicle(leg, leg.to, true, (lane) => (this.fireLane = lane))
        : makeStreetLeg(leg.edge, exitNode(leg), this.fireLane);
    }

    this.poseLeg(this.fireLeg!, this.fireS, this.firePos, this.fireHeading, this.firePassOffset);
    this.fireVel.set(this.fireHeading.x * this.fireSpeed, 0, this.fireHeading.y * this.fireSpeed);
    this.fireBody.setNextKinematicTranslation(this.firePos);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.fireHeading.x, -this.fireHeading.y));
    this.fireBody.setNextKinematicRotation(_quat);
  }

  private poseLeg(leg: Leg, s: number, pos: THREE.Vector3, heading: THREE.Vector2, offset = 0): void {
    const { p0, p1, p2, length } = leg;
    const t = clamp(s / length, 0, 1);
    const u = 1 - t;
    _point.set(u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y);
    _tangent.set(u * (p1.x - p0.x) + t * (p2.x - p1.x), u * (p1.y - p0.y) + t * (p2.y - p1.y)).normalize();
    pos.set(_point.x - _tangent.y * offset, 0, _point.y + _tangent.x * offset);
    heading.copy(_tangent);
  }

  private turnVehicle(fromLeg: Leg, node: Node, preferWide: boolean, setLane: (lane: number) => void): Leg {
    const from = fromLeg.edge;
    const options = node.edges.filter((e) => e !== from && e.traffic && (preferWide || !e.bridge));
    const wide = preferWide ? options.filter((e) => e.width >= 18) : [];
    const pool = wide.length > 0 ? wide : options;
    const straight = pool.find((e) => e.axis === from.axis);
    const next =
      pool.length === 0
        ? from
        : straight && this.random() < 0.78
          ? straight
          : pool[Math.floor(this.random() * pool.length)];
    const lane = next.width > 20 ? 3.2 : next.width / 4;
    setLane(lane);
    const p0 = fromLeg.p2.clone();
    const p2 = lanePoint(next, node, lane, true);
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

/** True when (x, z) is within the player's forward sight cone and visibility range. */
function inFrontOfPlayer(x: number, z: number, player: PlayerProbe): boolean {
  const dx = x - player.position.x;
  const dz = z - player.position.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1) return true;
  if (dist > 285) return false;
  const dot = (dx * player.heading.x + dz * player.heading.z) / dist;
  return dot > 0.05;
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
    pushQuad([-hw, y0, z0], [hw, y0, z0], [hw, y1, z1], [-hw, y1, z1], deckHex);
    pushQuad([hw, 0.25, z0], [hw, 0.25, z1], [hw, y1, z1], [hw, y0, z0], 0xd99b1e);
    pushQuad([-hw, 0.25, z1], [-hw, 0.25, z0], [-hw, y0, z0], [-hw, y1, z1], 0xd99b1e);
  }
  pushQuad([-hw, 0.25, zFront], [hw, 0.25, zFront], [hw, RAMP_HEIGHT, zFront], [-hw, RAMP_HEIGHT, zFront], 0xc48616);

  const rampGeo = new THREE.BufferGeometry();
  rampGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  rampGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  rampGeo.computeVertexNormals();

  const detail = mergeGeometries([
    part(2.6, 0.55, 0.08, 0, 1.15, zFront - 0.02, 0x1b2a36),
    part(0.45, 0.2, 0.08, -1.25, 0.58, zFront - 0.02, 0xfff4cf),
    part(0.45, 0.2, 0.08, 1.25, 0.58, zFront - 0.02, 0xfff4cf),
    part(3.5, 0.24, 0.22, 0, 0.36, zFront - 0.06, 0x262a2e),
    ...wheels(hw - 0.05, [-3.8, 0.6, 2.2], 0.44),
  ]);

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  group.add(new THREE.Mesh(rampGeo, mat), new THREE.Mesh(detail, mat));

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
    part(hw * 2, 1.85, hl * 2 - 0.2, 0, 1.4, 0, red),
    part(hw * 2 + 0.04, 0.24, hl * 2 - 0.4, 0, 1.25, 0, white),
    part(hw * 2 + 0.05, 1.0, 4.4, 0, 1.35, 1.3, silver),
    part(hw * 1.82, 0.85, 0.12, 0, 1.8, -hl + 0.08, glass),
    part(hw * 2 + 0.08, 0.34, 0.3, 0, 0.62, -hl - 0.05, silver),
    part(0.65, 0.22, 5.6, 0, 2.46, 0.9, 0xd8dde0),
    part(0.36, 0.2, 0.08, -0.78, 0.88, -hl - 0.02, 0xfff4cf),
    part(0.36, 0.2, 0.08, 0.78, 0.88, -hl - 0.02, 0xfff4cf),
    part(0.36, 0.2, 0.08, -0.78, 0.95, hl + 0.02, 0x9c1712),
    part(0.36, 0.2, 0.08, 0.78, 0.95, hl + 0.02, 0x9c1712),
    ...wheels(hw, [-2.9, 2.3], 0.46),
  ]);
  group.add(new THREE.Mesh(body, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));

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

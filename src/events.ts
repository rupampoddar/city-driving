import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { EDGES, NODES, RIVER, clamp, makeRandom, type Edge, type Node } from "./city/layout";
import type { Drawbridge } from "./city/drawbridge";
import type { PlayerProbe, Traffic } from "./city/traffic";
import { clearOfHidingSpots } from "./hidden-cars";
import { RACES } from "./races";

/**
 * Random world events that happen while free driving.
 *
 * At most one event runs at a time, chosen from a no-repeat pool so an event
 * never plays again until at least four other eligible events have run. All
 * meshes and rigid bodies are preallocated once at boot and disabled while
 * idle, so idle cost is zero.
 */

export type EventKind =
  | "ramp-truck"
  | "fire-engine"
  | "cargo-barge"
  | "roadworks"
  | "street-racer"
  | "delivery-van";

const ALL_EVENTS: readonly EventKind[] = [
  "ramp-truck",
  "fire-engine",
  "cargo-barge",
  "roadworks",
  "street-racer",
  "delivery-van",
];

/** Hazard exposed to traffic and pedestrians so nobody clips or gets hit. */
export interface EventHazard {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly heading: THREE.Vector2;
  readonly reach: readonly [number, number];
  /** True when approaching with a siren so pedestrians dive early and traffic yields. */
  readonly early: boolean;
  /** True for a stationary kerb-lane roadworks zone so outer-lane traffic merges left. */
  readonly roadblock?: boolean;
}

export interface DashTarget {
  readonly x: number;
  readonly z: number;
}

interface Leg {
  p0: THREE.Vector2;
  p1: THREE.Vector2;
  p2: THREE.Vector2;
  length: number;
  to: Node | null;
  edge: Edge;
}

interface EventProp {
  kind: "crate" | "drum";
  slot: number;
  body: RAPIER.RigidBody;
  active: boolean;
  moved: boolean;
  home: THREE.Vector3;
}

const INITIAL_MIN_WAIT = 28;
const INITIAL_MAX_WAIT = 42;
const MIN_WAIT = 55;
const MAX_WAIT = 90;
const RECENT_WINDOW = 4;

// Ramp truck: 3.6 m wide, 11.4 m ramp climbing 6° -> 10° to 1.78 m so all five
// cars (including the 2.64 m wide, 10.5 m long bus and the 4x4) ride up smoothly.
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

// Cargo barge: flat container deck at y = -2.5 (above -3.8 river reset, well below -1.2 bridge soffits).
const BARGE_HALF_W = 4.6;
const BARGE_HALF_L = 16;
const BARGE_DECK_Y = -2.5;
const BARGE_SPEED = 9.5;

// Roadworks: outer kerb lane on 24 m avenues with a gentle wooden kicker ramp + 8 props.
const KICKER_HALF_W = 1.65;
const KICKER_LENGTH = 4.8;
const KICKER_HEIGHT = 1.02;
const ROADWORKS_REACH: readonly [number, number] = [2.1, 8.6];

// Street racer: traffic car crash weight (230).
const RACER_HALF: readonly [number, number, number] = [0.92, 0.65, 2.2];
const RACER_REACH: readonly [number, number] = [0.98, 2.25];
const RACER_MASS = 230;
const RACER_CRUISE = 22;

// Delivery van: traffic van crash weight (420), max 6 dropped crates/drums.
const VAN_HALF: readonly [number, number, number] = [1.0, 1.1, 2.6];
const VAN_REACH: readonly [number, number] = [1.06, 2.65];
const VAN_MASS = 420;
const VAN_SPEED = 11.5;
const VAN_MAX_DROPS = 6;

// Collision groups matching `Props` so a car never stays perched on an event crate/drum.
const SOLID = 0xffffffff;
const SOLID_BUT_FOR_CAR = 0xfffffffe;
const CLEAR_OF_CAR = 8;

const _quat = new THREE.Quaternion();
const _point = new THREE.Vector2();
const _tangent = new THREE.Vector2();
const _local = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _one = new THREE.Vector3(1, 1, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

export class WorldEvents {
  /** Active event kind, or null when free roam is quiet. */
  active: EventKind | null = null;
  /** Distance from player to an active siren, or null when no siren is sounding. */
  sirenDistance: number | null = null;
  /** True while the passing street racer is offering a honk-to-dash dare. */
  dashOffer = false;
  /** Active street-dash destination, or null when not dashing. */
  dashTarget: DashTarget | null = null;

  onToast: (title: string, detail?: string) => void = () => {};
  onDashWin: () => void = () => {};
  onChime: (notes: number[], spacing?: number, level?: number) => void = () => {};
  onHorn: (distance: number, pitch?: number) => void = () => {};
  onBargeHorn: (distance: number) => void = () => {};
  onClatter: () => void = () => {};

  private readonly random = makeRandom(3107);
  private readonly recent: EventKind[] = [];
  private cooldown: number;
  private elapsed = 0;

  // Event 1: Preallocated ramp truck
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

  // Event 2: Preallocated fire engine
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

  // Event 3: Preallocated cargo barge
  private readonly bargeGroup: THREE.Group;
  private readonly bargeBody: RAPIER.RigidBody;
  private readonly bargePos = new THREE.Vector3(0, -140, 0);
  private bargeX = 0;
  private bargeDir = -1;
  private bargeSpeed = BARGE_SPEED;
  private bargeYaw = Math.PI / 2;
  private bargeBridgeHorn = false;

  // Event 4: Preallocated roadworks (kicker + warning posts + shared 8-prop pool)
  private readonly roadworksGroup: THREE.Group;
  private readonly roadworksLamps: THREE.MeshBasicMaterial;
  private readonly kickerBody: RAPIER.RigidBody;
  private readonly roadworksPos = new THREE.Vector3(0, -160, 0);
  private readonly roadworksHeading = new THREE.Vector2(0, -1);

  // Event 5: Preallocated street racer + dash beacon
  private readonly racerGroup: THREE.Group;
  private readonly racerBody: RAPIER.RigidBody;
  private readonly racerPos = new THREE.Vector3(0, -180, 0);
  private readonly racerVel = new THREE.Vector3();
  private readonly racerHeading = new THREE.Vector2(0, -1);
  private racerLeg: Leg | null = null;
  private racerS = 0;
  private racerLane = 3.2;
  private racerSpeed = RACER_CRUISE;
  private racerLoose = false;
  private racerHonked = false;
  private racerOfferTimer = 0;
  private racerDashActive = false;
  private racerDashElapsed = 0;
  private racerDashGoal: Node | null = null;
  private racerDashPath: Node[] = [];
  private racerDashDone = false;
  private readonly dashBeacon: THREE.Group;
  private readonly dashRing: THREE.Mesh;

  // Event 6: Preallocated delivery van
  private readonly vanGroup: THREE.Group;
  private readonly vanBody: RAPIER.RigidBody;
  private readonly vanPos = new THREE.Vector3(0, -200, 0);
  private readonly vanVel = new THREE.Vector3();
  private readonly vanHeading = new THREE.Vector2(0, -1);
  private vanLeg: Leg | null = null;
  private vanS = 0;
  private vanLane = 3.2;
  private vanSpeed = VAN_SPEED;
  private vanLoose = false;
  private vanDrops = 0;
  private vanDropTimer = 0;

  // Shared preallocated 8-prop pool (4 crates + 4 road drums) used by Roadworks & Delivery Van
  private readonly crateMesh: THREE.InstancedMesh;
  private readonly drumMesh: THREE.InstancedMesh;
  private readonly eventProps: EventProp[] = [];
  private readonly propsByHandle = new Map<number, EventProp>();
  private readonly propsUnder = new Set<EventProp>();
  private propsSleepSteps = 0;
  private propsDirty = false;

  private readonly hazardBuf: {
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    heading: THREE.Vector2;
    reach: readonly [number, number];
    early: boolean;
    roadblock?: boolean;
  } = {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    heading: new THREE.Vector2(0, -1),
    reach: FIRE_REACH,
    early: false,
    roadblock: false,
  };

  constructor(
    scene: THREE.Scene,
    private readonly rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
  ) {
    this.cooldown = INITIAL_MIN_WAIT + this.random() * (INITIAL_MAX_WAIT - INITIAL_MIN_WAIT);

    // --- 1. Ramp truck pool ------------------------------------------------
    this.rampLamps = new THREE.MeshBasicMaterial({ color: 0xffa818 });
    this.rampGroup = buildRampTruckMesh(this.rampLamps);
    this.rampGroup.visible = false;
    scene.add(this.rampGroup);

    this.rampBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -100, 0).setEnabled(false),
    );
    const zBack = RAMP_LENGTH / 2;
    const zMid = zBack - 3.4;
    const zFront = -RAMP_LENGTH / 2;
    const yMid = 0.36;
    const addWedge = (body: RAPIER.RigidBody, hw: number, z0: number, y0: number, z1: number, y1: number) => {
      const hull = rapier.ColliderDesc.convexHull(
        new Float32Array([
          -hw, -0.05, z0,
          hw, -0.05, z0,
          -hw, y0, z0,
          hw, y0, z0,
          -hw, -0.05, z1,
          hw, -0.05, z1,
          -hw, y1, z1,
          hw, y1, z1,
        ]),
      );
      if (hull) world.createCollider(hull.setFriction(1), body);
    };
    addWedge(this.rampBody, RAMP_HALF_W, zBack, 0.0, zMid, yMid);
    addWedge(this.rampBody, RAMP_HALF_W, zMid, yMid, zFront, RAMP_HEIGHT);

    // --- 2. Fire engine pool -----------------------------------------------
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

    // --- 3. Cargo barge pool -----------------------------------------------
    this.bargeGroup = buildBargeMesh();
    this.bargeGroup.visible = false;
    scene.add(this.bargeGroup);

    this.bargeBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -140, 0).setEnabled(false),
    );
    // Solid flat deck topping at local y = 0 (world y = BARGE_DECK_Y = -2.5).
    world.createCollider(
      rapier.ColliderDesc.cuboid(BARGE_HALF_W, 1.35, BARGE_HALF_L)
        .setTranslation(0, -1.35, 0)
        .setFriction(0.95),
      this.bargeBody,
    );

    // --- 4. Roadworks pool -------------------------------------------------
    this.roadworksLamps = new THREE.MeshBasicMaterial({ color: 0xffa818 });
    this.roadworksGroup = buildRoadworksMesh(this.roadworksLamps);
    this.roadworksGroup.visible = false;
    scene.add(this.roadworksGroup);

    this.kickerBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -160, 0).setEnabled(false),
    );
    addWedge(this.kickerBody, KICKER_HALF_W, KICKER_LENGTH / 2, 0.0, -KICKER_LENGTH / 2, KICKER_HEIGHT);

    // --- 5. Street racer + dash beacon pool --------------------------------
    this.racerGroup = buildStreetRacerMesh();
    this.racerGroup.visible = false;
    scene.add(this.racerGroup);

    this.racerBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(0, -180, 0)
        .setLinearDamping(0.35)
        .setAngularDamping(1.2)
        .setEnabled(false),
    );
    world.createCollider(
      rapier.ColliderDesc.cuboid(...RACER_HALF)
        .setTranslation(0, RACER_HALF[1] + 0.02, 0)
        .setMass(RACER_MASS)
        .setFriction(0.22)
        .setFrictionCombineRule(rapier.CoefficientCombineRule.Min)
        .setRestitution(0.12),
      this.racerBody,
    );

    const beacon = buildDashBeacon();
    this.dashBeacon = beacon.group;
    this.dashRing = beacon.ring;
    this.dashBeacon.visible = false;
    scene.add(this.dashBeacon);

    // --- 6. Delivery van pool ----------------------------------------------
    this.vanGroup = buildDeliveryVanMesh();
    this.vanGroup.visible = false;
    scene.add(this.vanGroup);

    this.vanBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(0, -200, 0)
        .setLinearDamping(0.35)
        .setAngularDamping(1.2)
        .setEnabled(false),
    );
    world.createCollider(
      rapier.ColliderDesc.cuboid(...VAN_HALF)
        .setTranslation(0, VAN_HALF[1] + 0.02, 0)
        .setMass(VAN_MASS)
        .setFriction(0.22)
        .setFrictionCombineRule(rapier.CoefficientCombineRule.Min)
        .setRestitution(0.12),
      this.vanBody,
    );

    // --- Shared 8-prop dynamic event pool (4 crates + 4 road drums) --------
    const propMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.crateMesh = new THREE.InstancedMesh(buildEventCrateGeo(), propMat, 4);
    this.drumMesh = new THREE.InstancedMesh(buildEventDrumGeo(), propMat, 4);
    for (const mesh of [this.crateMesh, this.drumMesh]) {
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.visible = false;
      scene.add(mesh);
    }
    const hideMat = new THREE.Matrix4().makeTranslation(0, -220, 0);
    for (let i = 0; i < 8; i++) {
      const kind: "crate" | "drum" = i < 4 ? "crate" : "drum";
      const slot = i % 4;
      const half: [number, number, number] = kind === "crate" ? [0.4, 0.4, 0.4] : [0.29, 0.44, 0.29];
      const mass = kind === "crate" ? 9 : 24;
      const body = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(0, -220 - i * 3, 0)
          .setLinearDamping(0.15)
          .setAngularDamping(0.6)
          .setEnabled(false),
      );
      world.createCollider(
        rapier.ColliderDesc.cuboid(...half).setMass(mass).setFriction(0.55).setRestitution(0.25),
        body,
      );
      const prop: EventProp = { kind, slot, body, active: false, moved: false, home: new THREE.Vector3(0, -220, 0) };
      this.eventProps.push(prop);
      this.propsByHandle.set(body.handle, prop);
      (kind === "crate" ? this.crateMesh : this.drumMesh).setMatrixAt(slot, hideMat);
    }
    this.crateMesh.instanceMatrix.needsUpdate = true;
    this.drumMesh.instanceMatrix.needsUpdate = true;
  }

  /** Active event vehicle or roadblock as a hazard for traffic & pedestrians, or null. */
  hazard(): EventHazard | null {
    if (this.active === "ramp-truck") {
      this.hazardBuf.position.copy(this.rampPos);
      this.hazardBuf.velocity.copy(this.rampVel);
      this.hazardBuf.heading.copy(this.rampHeading);
      this.hazardBuf.reach = RAMP_REACH;
      this.hazardBuf.early = false;
      this.hazardBuf.roadblock = false;
      return this.hazardBuf;
    }
    if (this.active === "fire-engine") {
      this.hazardBuf.position.copy(this.firePos);
      this.hazardBuf.velocity.copy(this.fireVel);
      this.hazardBuf.heading.copy(this.fireHeading);
      this.hazardBuf.reach = FIRE_REACH;
      this.hazardBuf.early = !this.fireLoose;
      this.hazardBuf.roadblock = false;
      return this.hazardBuf;
    }
    if (this.active === "roadworks") {
      this.hazardBuf.position.copy(this.roadworksPos);
      this.hazardBuf.velocity.set(0, 0, 0);
      this.hazardBuf.heading.copy(this.roadworksHeading);
      this.hazardBuf.reach = ROADWORKS_REACH;
      this.hazardBuf.early = false;
      this.hazardBuf.roadblock = true;
      return this.hazardBuf;
    }
    if (this.active === "street-racer") {
      this.hazardBuf.position.copy(this.racerPos);
      this.hazardBuf.velocity.copy(this.racerVel);
      this.hazardBuf.heading.copy(this.racerHeading);
      this.hazardBuf.reach = RACER_REACH;
      this.hazardBuf.early = false;
      this.hazardBuf.roadblock = false;
      return this.hazardBuf;
    }
    if (this.active === "delivery-van") {
      this.hazardBuf.position.copy(this.vanPos);
      this.hazardBuf.velocity.copy(this.vanVel);
      this.hazardBuf.heading.copy(this.vanHeading);
      this.hazardBuf.reach = VAN_REACH;
      this.hazardBuf.early = false;
      this.hazardBuf.roadblock = false;
      return this.hazardBuf;
    }
    return null;
  }

  /** Accepts the street racer's quick dare on H. Returns true if a dash started. */
  acceptDash(player: PlayerProbe): boolean {
    if (this.active !== "street-racer" || !this.dashOffer || this.racerLoose || !this.racerLeg) return false;
    const startNode = this.racerLeg.to ?? exitNode(this.racerLeg);
    const goal = this.pickDashGoal(startNode, player.position);
    if (!goal) return false;
    const path = shortestNodePath(startNode, goal);
    if (path.length < 2) return false;

    this.dashOffer = false;
    this.racerDashActive = true;
    this.racerDashDone = false;
    this.racerDashElapsed = 0;
    this.racerDashGoal = goal;
    this.racerDashPath = path;
    this.dashTarget = { x: goal.x, z: goal.z };
    this.dashBeacon.position.set(goal.x, 0, goal.z);
    this.dashBeacon.visible = true;
    this.onChime([523, 784], 0.08, 0.14);
    this.onToast("Street dash", "Beat the racer to the green beacon. Press Esc to leave.");
    return true;
  }

  /** Ends an active street dash cleanly without affecting Races. */
  leaveDash(notify = true): boolean {
    if (!this.racerDashActive) return false;
    this.racerDashActive = false;
    this.racerDashDone = true;
    this.racerDashGoal = null;
    this.racerDashPath = [];
    this.dashTarget = null;
    this.dashBeacon.visible = false;
    if (notify) this.onToast("Dash ended");
    return true;
  }

  /** Drops a car back onto its wheels if it gets perched on an event crate or drum. */
  slipOutFromUnder(car: RAPIER.Collider): void {
    this.world.contactPairsWith(car, (other) => {
      const prop = this.propsByHandle.get(other.parent()?.handle ?? -1);
      if (!prop || !prop.active || this.propsUnder.has(prop)) return;
      this.world.contactPair(car, other, (manifold, flipped) => {
        const up = manifold.normal().y * (flipped ? 1 : -1);
        if (manifold.numSolverContacts() > 0 && up > 0.5) this.propsUnder.add(prop);
      });
    });
    for (const prop of this.propsUnder) prop.body.collider(0).setCollisionGroups(SOLID_BUT_FOR_CAR);
  }

  /** Immediately clears any running event (called when a race begins). */
  clear(): void {
    this.active = null;
    this.sirenDistance = null;
    this.elapsed = 0;
    this.dashOffer = false;
    this.dashTarget = null;

    this.rampGroup.visible = false;
    this.rampBody.setEnabled(false);
    this.rampBody.setTranslation({ x: 0, y: -100, z: 0 }, false);
    this.rampVel.set(0, 0, 0);
    this.rampLeg = null;

    this.fireGroup.visible = false;
    this.fireBody.setEnabled(false);
    if (this.fireLoose) {
      this.fireLoose = false;
      this.resetDynamicToKinematic(this.fireBody);
    }
    this.fireBody.setTranslation({ x: 0, y: -120, z: 0 }, false);
    this.fireVel.set(0, 0, 0);
    this.firePassOffset = 0;
    this.fireLeg = null;

    this.bargeGroup.visible = false;
    this.bargeBody.setEnabled(false);
    this.bargeBody.setTranslation({ x: 0, y: -140, z: 0 }, false);

    this.roadworksGroup.visible = false;
    this.kickerBody.setEnabled(false);
    this.kickerBody.setTranslation({ x: 0, y: -160, z: 0 }, false);

    this.racerGroup.visible = false;
    this.racerBody.setEnabled(false);
    if (this.racerLoose) {
      this.racerLoose = false;
      this.resetDynamicToKinematic(this.racerBody);
    }
    this.racerBody.setTranslation({ x: 0, y: -180, z: 0 }, false);
    this.racerVel.set(0, 0, 0);
    this.racerLeg = null;
    this.racerDashActive = false;
    this.racerDashGoal = null;
    this.racerDashPath = [];
    this.dashBeacon.visible = false;

    this.vanGroup.visible = false;
    this.vanBody.setEnabled(false);
    if (this.vanLoose) {
      this.vanLoose = false;
      this.resetDynamicToKinematic(this.vanBody);
    }
    this.vanBody.setTranslation({ x: 0, y: -200, z: 0 }, false);
    this.vanVel.set(0, 0, 0);
    this.vanLeg = null;
    this.vanDrops = 0;

    this.clearEventProps();
  }

  /** Fixed 60 Hz step. */
  step(dt: number, roaming: boolean, player: PlayerProbe, traffic: Traffic, drawbridge: Drawbridge): void {
    if (!roaming) {
      if (this.active) this.clear();
      return;
    }

    this.stepEventProps(player.position);

    if (!this.active) {
      this.sirenDistance = null;
      const playerSpeed = Math.hypot(player.velocity.x, player.velocity.z);
      if (playerSpeed < 2) return;
      this.cooldown -= dt;
      if (this.cooldown <= 0) {
        const candidates = this.nextCandidates(player.position);
        let started = false;
        for (const kind of candidates) {
          if (this.spawn(kind, player, traffic, drawbridge, false)) {
            started = true;
            break;
          }
        }
        if (!started) this.cooldown = 8;
      }
      return;
    }

    this.elapsed += dt;
    if (this.active === "ramp-truck") this.stepRampTruck(dt, player, traffic);
    else if (this.active === "fire-engine") this.stepFireEngine(dt, player, traffic);
    else if (this.active === "cargo-barge") this.stepCargoBarge(dt, player, drawbridge);
    else if (this.active === "roadworks") this.stepRoadworks(player);
    else if (this.active === "street-racer") this.stepStreetRacer(dt, player, traffic);
    else if (this.active === "delivery-van") this.stepDeliveryVan(dt, player, traffic);
  }

  render(seconds: number): void {
    if (this.propsDirty) {
      this.crateMesh.instanceMatrix.needsUpdate = true;
      this.drumMesh.instanceMatrix.needsUpdate = true;
      this.propsDirty = false;
    }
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
    } else if (this.active === "cargo-barge") {
      this.bargeGroup.position.copy(this.bargePos);
      this.bargeGroup.quaternion.setFromAxisAngle(Y_AXIS, this.bargeYaw);
    } else if (this.active === "roadworks") {
      const blink = Math.floor(seconds * 3.2) % 2 === 0;
      this.roadworksLamps.color.setHex(blink ? 0xffb824 : 0x5c3b08);
    } else if (this.active === "street-racer") {
      this.racerGroup.position.copy(this.racerPos);
      if (this.racerLoose) {
        const r = this.racerBody.rotation();
        this.racerGroup.quaternion.set(r.x, r.y, r.z, r.w);
      } else {
        this.racerGroup.quaternion.setFromAxisAngle(Y_AXIS, Math.atan2(-this.racerHeading.x, -this.racerHeading.y));
      }
      if (this.dashBeacon.visible) {
        this.dashRing.scale.setScalar(1 + Math.sin(seconds * 4) * 0.06);
      }
    } else if (this.active === "delivery-van") {
      this.vanGroup.position.copy(this.vanPos);
      if (this.vanLoose) {
        const r = this.vanBody.rotation();
        this.vanGroup.quaternion.set(r.x, r.y, r.z, r.w);
      } else {
        this.vanGroup.quaternion.setFromAxisAngle(Y_AXIS, Math.atan2(-this.vanHeading.x, -this.vanHeading.y));
      }
    }
  }

  /** Spawns a chosen event on a clear street or river near the player. Returns true if placed. */
  spawn(kind: EventKind, player: PlayerProbe, traffic: Traffic, drawbridge: Drawbridge, near = false): boolean {
    if (this.active) this.clear();
    let ok = false;
    if (kind === "ramp-truck") ok = this.spawnRampTruck(player, traffic, near);
    else if (kind === "fire-engine") ok = this.spawnFireEngine(player, traffic, near);
    else if (kind === "cargo-barge") ok = this.spawnCargoBarge(player, drawbridge, near);
    else if (kind === "roadworks") ok = this.spawnRoadworks(player, traffic, near);
    else if (kind === "street-racer") ok = this.spawnStreetRacer(player, traffic, near);
    else if (kind === "delivery-van") ok = this.spawnDeliveryVan(player, traffic, near);

    if (ok) {
      this.active = kind;
      this.elapsed = 0;
      this.recordPlayed(kind);
      this.cooldown = MIN_WAIT + this.random() * (MAX_WAIT - MIN_WAIT);
    }
    return ok;
  }

  // --- Anti-repeat selector (at least 4 other eligible events before repeat) -

  private recordPlayed(kind: EventKind): void {
    const idx = this.recent.indexOf(kind);
    if (idx !== -1) this.recent.splice(idx, 1);
    this.recent.push(kind);
    while (this.recent.length > RECENT_WINDOW) this.recent.shift();
  }

  private nextCandidates(playerPos: THREE.Vector3): EventKind[] {
    const nearRiver = Math.abs(playerPos.z - 10) < 280;
    const eligible = ALL_EVENTS.filter((k) => k !== "cargo-barge" || nearRiver);
    const fresh = eligible.filter((k) => !this.recent.includes(k));
    const pool = fresh.length > 0 ? [...fresh] : [...eligible];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool;
  }

  // --- Shared dynamic prop pool (8 bodies: 4 crates + 4 drums) -------------

  private clearEventProps(): void {
    const hideMat = new THREE.Matrix4().makeTranslation(0, -220, 0);
    for (const prop of this.eventProps) {
      if (this.propsUnder.has(prop)) {
        prop.body.collider(0).setCollisionGroups(SOLID);
        this.propsUnder.delete(prop);
      }
      prop.active = false;
      prop.moved = false;
      prop.body.setEnabled(false);
      prop.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      prop.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      prop.body.setTranslation({ x: 0, y: -220 - prop.slot * 3, z: 0 }, false);
      (prop.kind === "crate" ? this.crateMesh : this.drumMesh).setMatrixAt(prop.slot, hideMat);
    }
    this.crateMesh.visible = false;
    this.drumMesh.visible = false;
    this.propsSleepSteps = 0;
    this.propsDirty = true;
  }

  private activateProp(
    index: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    linvel: { x: number; y: number; z: number } | null,
    angvel: { x: number; y: number; z: number } | null,
  ): void {
    const prop = this.eventProps[index];
    if (!prop) return;
    if (this.propsUnder.has(prop)) {
      prop.body.collider(0).setCollisionGroups(SOLID);
      this.propsUnder.delete(prop);
    }
    prop.active = true;
    prop.moved = linvel !== null;
    prop.home.set(x, y, z);
    _quat.setFromAxisAngle(Y_AXIS, yaw);
    prop.body.setEnabled(true);
    prop.body.setTranslation({ x, y, z }, true);
    prop.body.setRotation(_quat, true);
    prop.body.setLinvel(linvel ?? { x: 0, y: 0, z: 0 }, true);
    prop.body.setAngvel(angvel ?? { x: 0, y: 0, z: 0 }, true);
    const mesh = prop.kind === "crate" ? this.crateMesh : this.drumMesh;
    mesh.setMatrixAt(prop.slot, _mat.compose(prop.home, _quat, _one));
    mesh.visible = true;
    this.propsDirty = true;
  }

  private stepEventProps(playerPos: THREE.Vector3): void {
    // Wait until at least one full world.step() has updated Rapier's broadphase AABB before sleeping.
    if (this.propsSleepSteps > 0) {
      this.propsSleepSteps--;
      if (this.propsSleepSteps === 0) {
        for (const prop of this.eventProps) {
          if (!prop.active) continue;
          prop.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
          prop.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
          prop.body.sleep();
        }
      }
    }

    let newlyHit = false;
    for (const prop of this.eventProps) {
      if (!prop.active) continue;
      if (!prop.body.isSleeping()) {
        const t = prop.body.translation();
        const r = prop.body.rotation();
        _pos.set(t.x, t.y, t.z);
        _quat.set(r.x, r.y, r.z, r.w);
        (prop.kind === "crate" ? this.crateMesh : this.drumMesh).setMatrixAt(prop.slot, _mat.compose(_pos, _quat, _one));
        this.propsDirty = true;
        if (!prop.moved && _pos.distanceToSquared(prop.home) > 0.06) {
          prop.moved = true;
          newlyHit = true;
        }
        // Tidy dropped props that fell into the river or drifted far away.
        if (t.y < RIVER.waterY || Math.hypot(t.x - playerPos.x, t.z - playerPos.z) > 220) {
          this.deactivateProp(prop);
        }
      }
    }
    if (newlyHit) this.onClatter();

    for (const prop of this.propsUnder) {
      const t = prop.body.translation();
      if (!prop.active || Math.hypot(t.x - playerPos.x, t.z - playerPos.z) > CLEAR_OF_CAR) {
        prop.body.collider(0).setCollisionGroups(SOLID);
        this.propsUnder.delete(prop);
      }
    }
  }

  private deactivateProp(prop: EventProp): void {
    if (this.propsUnder.has(prop)) {
      prop.body.collider(0).setCollisionGroups(SOLID);
      this.propsUnder.delete(prop);
    }
    prop.active = false;
    prop.moved = false;
    prop.body.setEnabled(false);
    prop.body.setTranslation({ x: 0, y: -220 - prop.slot * 3, z: 0 }, false);
    const hideMat = new THREE.Matrix4().makeTranslation(0, -220, 0);
    (prop.kind === "crate" ? this.crateMesh : this.drumMesh).setMatrixAt(prop.slot, hideMat);
    this.propsDirty = true;
  }

  // --- Event 1: Rolling flatbed ramp truck ---------------------------------

  private spawnRampTruck(player: PlayerProbe, traffic: Traffic, near: boolean): boolean {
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
        if (!traffic.isClear(x, z, RAMP_LENGTH / 2 + 12)) continue;
        if (traffic.aheadGap(x, z, dirX, dirZ, RAMP_HALF_W, RAMP_LENGTH / 2, 24) < 16) continue;

        const aheadDot = (dx * player.heading.x + dz * player.heading.z) / dist;
        const alignDot = dirX * player.heading.x + dirZ * player.heading.z;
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
    if (dist > 295 || (this.elapsed > 60 && dist > 65 && !visible)) {
      this.clear();
      return;
    }

    const leg = this.rampLeg!;
    let target = leg.to ? RAMP_SPEED : 5;
    target = Math.min(target, signalTarget(leg, this.rampS, RAMP_LENGTH / 2, this.rampSpeed, traffic));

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
    const pGap = playerAheadGap(this.rampPos, this.rampHeading, RAMP_HALF_W, RAMP_LENGTH / 2, look, player, -0.6, 1.7);
    if (pGap < gap) gap = pGap;
    if (gap < Infinity) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 5 * (gap - 3.2))));

    const rate = gap < 3.2 ? 32 : target < this.rampSpeed ? 12 : 3.2;
    this.rampSpeed += clamp(target - this.rampSpeed, -rate * dt, rate * dt);
    if (pGap < 0.8) this.rampSpeed = 0;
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
    this.resetDynamicToKinematic(this.fireBody);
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
      this.followLooseBody(this.fireBody, this.firePos, this.fireVel, this.fireHeading);
      this.sirenDistance = null;
      if (dist > 130 && !visible) this.clear();
      return;
    }

    this.sirenDistance = dist;

    if (dist < 24 && aboutToTouch(this.firePos, this.fireHeading, this.fireSpeed, FIRE_HALF, player)) {
      this.fireLoose = true;
      this.sirenDistance = null;
      this.releaseToDynamic(this.fireBody, this.fireHeading, this.fireSpeed);
      return;
    }

    const leg = this.fireLeg!;
    let target = leg.to ? FIRE_SPEED : 10;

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

  // --- Event 3: Cargo barge ------------------------------------------------

  private spawnCargoBarge(player: PlayerProbe, drawbridge: Drawbridge, near: boolean): boolean {
    if (!near && Math.abs(player.position.z - 10) > 280) return false;
    // Choose a travel direction and upstream spawn position clear of player pop-in.
    // Near the east/west city edge, prefer sailing inward across the city.
    const preferDir: -1 | 1 =
      player.position.x > 220 ? -1 : player.position.x < -220 ? 1 : this.random() < 0.5 ? -1 : 1;
    const dirs: (-1 | 1)[] = [preferDir, preferDir === -1 ? 1 : -1];
    let picked: { x: number; dir: -1 | 1 } | null = null;
    for (const dir of dirs) {
      const offset = near ? 75 : 155 + this.random() * 55;
      const sx = clamp(player.position.x - dir * offset, -560, 560);
      const sz = bargeRiverZ(sx);
      const dist = Math.hypot(sx - player.position.x, sz - player.position.z);
      if (!near && dist < 130) continue;
      const aheadDot = ((sx - player.position.x) * player.heading.x + (sz - player.position.z) * player.heading.z) / (dist || 1);
      if (!near && aheadDot > 0.72 && dist < 155) continue;
      picked = { x: sx, dir };
      break;
    }
    if (!picked) {
      if (!near) return false;
      const dir: -1 | 1 = player.position.x >= 0 ? -1 : 1;
      picked = { x: clamp(player.position.x - dir * 75, -490, 490), dir };
    }

    this.bargeX = picked.x;
    this.bargeDir = picked.dir;
    this.bargeSpeed = drawbridge.raised ? BARGE_SPEED : BARGE_SPEED * 0.92;
    this.bargeBridgeHorn = false;
    this.poseBarge();
    this.bargeBody.setTranslation(this.bargePos, true);
    _quat.setFromAxisAngle(Y_AXIS, this.bargeYaw);
    this.bargeBody.setRotation(_quat, true);
    this.bargeBody.setEnabled(true);
    this.bargeGroup.position.copy(this.bargePos);
    this.bargeGroup.quaternion.copy(_quat);
    this.bargeGroup.visible = true;

    const dist = Math.hypot(this.bargePos.x - player.position.x, this.bargePos.z - player.position.z);
    if (dist < 260) this.onBargeHorn(dist);
    return true;
  }

  private stepCargoBarge(dt: number, player: PlayerProbe, drawbridge: Drawbridge): void {
    const dist = Math.hypot(this.bargePos.x - player.position.x, this.bargePos.z - player.position.z);
    const visible = inFrontOfPlayer(this.bargePos.x, this.bargePos.z, player);
    if (
      Math.abs(this.bargeX) > 950 ||
      (Math.abs(this.bargeX) > 640 && (dist > 260 || !visible)) ||
      (this.elapsed > 15 && dist > 315) ||
      (this.elapsed > 65 && dist > 85 && !visible)
    ) {
      this.clear();
      return;
    }

    // Cruise smoothly; ease slightly when nearing Central Ave drawbridge if leaves are flat.
    // Barge highest point (-1.65 m) stays strictly below closed/closing leaves (-0.9 m) at all times.
    const approachingBridge = this.bargeX * this.bargeDir < 0 && Math.abs(this.bargeX) > 22 && Math.abs(this.bargeX) < 52;
    const targetSpeed = approachingBridge && !drawbridge.raised ? 5.5 : BARGE_SPEED;
    this.bargeSpeed += clamp(targetSpeed - this.bargeSpeed, -3 * dt, 3 * dt);
    this.bargeX += this.bargeDir * this.bargeSpeed * dt;

    if (!this.bargeBridgeHorn && Math.abs(this.bargeX) < 58 && dist < 240) {
      this.bargeBridgeHorn = true;
      this.onBargeHorn(dist);
    }

    this.poseBarge();
    this.bargeBody.setNextKinematicTranslation(this.bargePos);
    _quat.setFromAxisAngle(Y_AXIS, this.bargeYaw);
    this.bargeBody.setNextKinematicRotation(_quat);
  }

  private poseBarge(): void {
    const z = bargeRiverZ(this.bargeX);
    const dzdx = (bargeRiverZ(this.bargeX + 1) - bargeRiverZ(this.bargeX - 1)) / 2;
    const tx = this.bargeDir;
    const tz = dzdx * this.bargeDir;
    const len = Math.hypot(tx, tz) || 1;
    this.bargePos.set(this.bargeX, BARGE_DECK_Y, z);
    this.bargeYaw = Math.atan2(-(tx / len), -(tz / len));
  }

  // --- Event 4: Roadworks detour & kicker ----------------------------------

  private spawnRoadworks(player: PlayerProbe, traffic: Traffic, near: boolean): boolean {
    const minDist = near ? 45 : 135;
    const maxDist = near ? 190 : 260;
    let best: { x: number; z: number; hx: number; hz: number; score: number } | null = null;

    // Outer kerb lane (8.8 m) on 24 m avenues only: inner lane (3.2 m) stays wide open for traffic.
    for (const edge of EDGES) {
      if (!edge.traffic || edge.bridge || edge.width <= 20) continue;
      for (const from of [edge.a, edge.b]) {
        const leg = makeStreetLeg(edge, from, 8.8);
        if (leg.length < 62) continue;
        const s = leg.length * 0.5;
        const x = leg.p0.x + ((leg.p2.x - leg.p0.x) * s) / leg.length;
        const z = leg.p0.y + ((leg.p2.y - leg.p0.y) * s) / leg.length;
        const dx = x - player.position.x;
        const dz = z - player.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist < minDist || dist > maxDist) continue;
        if (!clearOfRaceStarts(x, z, 48) || !clearOfHidingSpots({ x, z })) continue;
        if (!traffic.isClear(x, z, 22)) continue;

        const dirX = (leg.p2.x - leg.p0.x) / leg.length;
        const dirZ = (leg.p2.y - leg.p0.y) / leg.length;
        const aheadDot = (dx * player.heading.x + dz * player.heading.z) / dist;
        // Static work zone must never pop in directly down the player's view.
        if (!near && aheadDot > 0.65 && dist < 165) continue;

        const alignDot = dirX * player.heading.x + dirZ * player.heading.z;
        const score = aheadDot * 1.2 + alignDot * 1.0 - dist / 260;
        if (!best || score > best.score) best = { x, z, hx: dirX, hz: dirZ, score };
      }
    }

    if (!best) return false;
    this.roadworksPos.set(best.x, 0, best.z);
    this.roadworksHeading.set(best.hx, best.hz);
    const yaw = Math.atan2(-best.hx, -best.hz);
    _quat.setFromAxisAngle(Y_AXIS, yaw);

    // Kicker sits 4.2 m ahead of the rear of the zone so you ride up it into the work zone.
    const kx = best.x - best.hx * 4.2;
    const kz = best.z - best.hz * 4.2;
    this.kickerBody.setTranslation({ x: kx, y: 0, z: kz }, true);
    this.kickerBody.setRotation(_quat, true);
    this.kickerBody.setEnabled(true);

    this.roadworksGroup.position.set(best.x, 0, best.z);
    this.roadworksGroup.quaternion.copy(_quat);
    this.roadworksGroup.visible = true;

    // Place 4 crates (indices 0..3) and 4 road drums (indices 4..7) in a neat smashable cluster.
    const rx = -best.hz;
    const rz = best.hx;
    const layout: [number, number, number, number][] = [
      // crates: [along, right, y, yawOffset]
      [1.2, -0.6, 0.405, 0.2],
      [1.2, 0.5, 0.405, -0.3],
      [2.6, 0.0, 0.405, 0.1],
      [1.2, -0.05, 1.21, 0.4],
      // drums: flanking the lane & zone ends
      [-7.6, -1.5, 0.445, 0],
      [-7.6, 1.5, 0.445, 0],
      [5.4, -1.3, 0.445, 0],
      [5.4, 1.3, 0.445, 0],
    ];
    for (let i = 0; i < layout.length; i++) {
      const [along, right, py, yOff] = layout[i];
      this.activateProp(
        i,
        best.x + best.hx * along + rx * right,
        py,
        best.z + best.hz * along + rz * right,
        yaw + yOff,
        null,
        null,
      );
    }
    this.propsSleepSteps = 2;
    return true;
  }

  private stepRoadworks(player: PlayerProbe): void {
    const dist = Math.hypot(this.roadworksPos.x - player.position.x, this.roadworksPos.z - player.position.z);
    const visible = inFrontOfPlayer(this.roadworksPos.x, this.roadworksPos.z, player);
    if (dist > 295 || (this.elapsed > 75 && dist > 65 && !visible)) {
      this.clear();
    }
  }

  // --- Event 5: Passing street racer ("Quick Dare") ------------------------

  private spawnStreetRacer(player: PlayerProbe, traffic: Traffic, near: boolean): boolean {
    const minDist = near ? 35 : 115;
    const maxDist = near ? 150 : 210;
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
        if (!clearOfHidingSpots({ x, z })) continue;

        const dirX = (leg.p2.x - leg.p0.x) / leg.length;
        const dirZ = (leg.p2.y - leg.p0.y) / leg.length;
        if (!traffic.isClear(x, z, RACER_HALF[2] + 12)) continue;
        if (traffic.aheadGap(x, z, dirX, dirZ, RACER_HALF[0], RACER_HALF[2], 24) < 16) continue;

        const aheadDot = (dx * player.heading.x + dz * player.heading.z) / dist;
        if (!near && aheadDot > 0.75 && dist < 135) continue;

        const toward = (-dx * dirX - dz * dirZ) / dist;
        const align = dirX * player.heading.x + dirZ * player.heading.z;
        const score = toward * 1.3 + align * 0.8 + (edge.width > 20 ? 0.5 : 0) - dist / 240;
        if (!best || score > best.score) best = { leg, s, lane, score };
      }
    }

    if (!best) return false;
    this.racerLeg = best.leg;
    this.racerS = best.s;
    this.racerLane = best.lane;
    this.racerSpeed = RACER_CRUISE;
    this.racerLoose = false;
    this.racerHonked = false;
    this.racerOfferTimer = 0;
    this.dashOffer = false;
    this.racerDashActive = false;
    this.racerDashDone = false;
    this.racerDashGoal = null;
    this.racerDashPath = [];
    this.dashTarget = null;
    this.dashBeacon.visible = false;

    this.poseLeg(this.racerLeg, this.racerS, this.racerPos, this.racerHeading);
    this.resetDynamicToKinematic(this.racerBody);
    this.racerBody.setTranslation(this.racerPos, true);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.racerHeading.x, -this.racerHeading.y));
    this.racerBody.setRotation(_quat, true);
    this.racerBody.setEnabled(true);
    this.racerGroup.position.copy(this.racerPos);
    this.racerGroup.quaternion.copy(_quat);
    this.racerGroup.visible = true;
    return true;
  }

  private stepStreetRacer(dt: number, player: PlayerProbe, traffic: Traffic): void {
    const dist = Math.hypot(this.racerPos.x - player.position.x, this.racerPos.z - player.position.z);
    const visible = inFrontOfPlayer(this.racerPos.x, this.racerPos.z, player);

    if (this.racerLoose) {
      this.dashOffer = false;
      if (this.racerDashActive) this.leaveDash(false);
      this.followLooseBody(this.racerBody, this.racerPos, this.racerVel, this.racerHeading);
      if (dist > 130 && !visible) this.clear();
      return;
    }

    // Despawn rules: generous while dashing so it never vanishes mid-dash; prompt once ignored.
    if (!this.racerDashActive) {
      const limit = this.racerDashDone ? 12 : 30;
      if (dist > 295 || (this.elapsed > limit && dist > 65 && !visible)) {
        this.clear();
        return;
      }
    } else {
      this.racerDashElapsed += dt;
      const goal = this.racerDashGoal!;
      const playerGoalDist = Math.hypot(player.position.x - goal.x, player.position.z - goal.z);
      const racerGoalDist = Math.hypot(this.racerPos.x - goal.x, this.racerPos.z - goal.z);
      if (playerGoalDist < 16) {
        this.racerDashActive = false;
        this.racerDashDone = true;
        this.dashTarget = null;
        this.dashBeacon.visible = false;
        this.elapsed = 0;
        this.onChime([523, 659, 784, 1047], 0.09, 0.16);
        this.onDashWin();
        this.onToast("You won the dash!", "Beat the street racer to the beacon.");
      } else if (racerGoalDist < 16) {
        this.racerDashActive = false;
        this.racerDashDone = true;
        this.dashTarget = null;
        this.dashBeacon.visible = false;
        this.elapsed = 0;
        this.onChime([440, 330], 0.1, 0.12);
        this.onToast("Street racer took it", "Catch the next one.");
      } else if (this.racerDashElapsed > 55 || playerGoalDist > 800) {
        this.leaveDash(false);
        this.elapsed = 0;
      }
    }

    // Offer the quick dare once the racer pulls near the player.
    if (!this.racerDashActive && !this.racerDashDone) {
      if (!this.racerHonked && dist < 48) {
        this.racerHonked = true;
        this.racerOfferTimer = 11;
        this.onHorn(dist, 1.18);
      }
      if (this.racerOfferTimer > 0) {
        this.racerOfferTimer = Math.max(0, this.racerOfferTimer - dt);
        this.dashOffer = this.racerOfferTimer > 0 && dist < 72;
      } else {
        this.dashOffer = false;
      }
    } else {
      this.dashOffer = false;
    }

    // Only release to dynamic if the player actively rams the racer (never shove a parked player).
    const playerSpeed = Math.hypot(player.velocity.x, player.velocity.z);
    if (dist < 18 && playerSpeed > 2.5 && aboutToTouch(this.racerPos, this.racerHeading, this.racerSpeed, RACER_HALF, player)) {
      this.racerLoose = true;
      this.dashOffer = false;
      if (this.racerDashActive) this.leaveDash(false);
      this.releaseToDynamic(this.racerBody, this.racerHeading, this.racerSpeed);
      return;
    }

    const leg = this.racerLeg!;
    let baseSpeed = RACER_CRUISE;
    if (this.racerDashActive && this.racerDashGoal) {
      const pDist = Math.hypot(player.position.x - this.racerDashGoal.x, player.position.z - this.racerDashGoal.z);
      const rDist = Math.hypot(this.racerPos.x - this.racerDashGoal.x, this.racerPos.z - this.racerDashGoal.z);
      baseSpeed = rDist + 45 < pDist ? 21 : rDist > pDist + 40 ? 28 : 25;
    }
    let target = leg.to ? baseSpeed : 11;
    if (!this.racerDashActive) {
      target = Math.min(target, signalTarget(leg, this.racerS, RACER_HALF[2], this.racerSpeed, traffic));
    }

    // Brake cleanly for traffic AND for a parked/slow player ahead.
    const look = 16 + this.racerSpeed * 1.9;
    let gap = traffic.aheadGap(
      this.racerPos.x,
      this.racerPos.z,
      this.racerHeading.x,
      this.racerHeading.y,
      RACER_HALF[0] + 0.2,
      RACER_HALF[2],
      look,
    );
    const pGap = playerAheadGap(this.racerPos, this.racerHeading, RACER_HALF[0], RACER_HALF[2], look, player, -0.5, 2.2);
    if (pGap < gap) gap = pGap;
    if (gap < Infinity) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 10 * (gap - 3.0))));

    const needEmergency = gap < (this.racerSpeed * this.racerSpeed) / (2 * 16) + 3.5;
    const rate = gap < 3.0 || needEmergency ? 48 : target < this.racerSpeed ? 18 : 8;
    this.racerSpeed += clamp(target - this.racerSpeed, -rate * dt, rate * dt);
    if (pGap < 0.8) this.racerSpeed = 0;
    this.racerS += this.racerSpeed * dt;
    if (this.racerS >= leg.length) {
      this.racerS -= leg.length;
      this.racerLeg = leg.to
        ? this.turnRacer(leg, leg.to)
        : makeStreetLeg(leg.edge, exitNode(leg), this.racerLane);
    }

    this.poseLeg(this.racerLeg!, this.racerS, this.racerPos, this.racerHeading);
    this.racerVel.set(this.racerHeading.x * this.racerSpeed, 0, this.racerHeading.y * this.racerSpeed);
    this.racerBody.setNextKinematicTranslation(this.racerPos);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.racerHeading.x, -this.racerHeading.y));
    this.racerBody.setNextKinematicRotation(_quat);
  }

  private turnRacer(fromLeg: Leg, node: Node): Leg {
    if (this.racerDashActive && this.racerDashPath.length > 0) {
      const idx = this.racerDashPath.indexOf(node);
      if (idx !== -1 && idx + 1 < this.racerDashPath.length) {
        const nextNode = this.racerDashPath[idx + 1];
        const edge = node.edges.find((e) => e.traffic && (e.a === nextNode || e.b === nextNode));
        if (edge) return this.buildTurn(fromLeg, node, edge, (lane) => (this.racerLane = lane));
      }
    }
    return this.turnVehicle(fromLeg, node, false, (lane) => (this.racerLane = lane));
  }

  private pickDashGoal(from: Node, playerPos: THREE.Vector3): Node | null {
    const candidates = NODES.filter((n) => {
      if (n === from || n.edges.filter((e) => e.traffic).length < 2) return false;
      const d = Math.hypot(n.x - playerPos.x, n.z - playerPos.z);
      return d >= 340 && d <= 480;
    });
    if (candidates.length === 0) return null;
    return candidates[Math.floor(this.random() * candidates.length)];
  }

  // --- Event 6: Runaway delivery van ("Loose Load") ------------------------

  private spawnDeliveryVan(player: PlayerProbe, traffic: Traffic, near: boolean): boolean {
    const minDist = near ? 35 : 115;
    const maxDist = near ? 150 : 210;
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
        if (!clearOfHidingSpots({ x, z })) continue;

        const dirX = (leg.p2.x - leg.p0.x) / leg.length;
        const dirZ = (leg.p2.y - leg.p0.y) / leg.length;
        if (!traffic.isClear(x, z, VAN_HALF[2] + 12)) continue;
        if (traffic.aheadGap(x, z, dirX, dirZ, VAN_HALF[0], VAN_HALF[2], 24) < 16) continue;

        const aheadDot = (dx * player.heading.x + dz * player.heading.z) / dist;
        if (!near && aheadDot > 0.75 && dist < 135) continue;

        const align = dirX * player.heading.x + dirZ * player.heading.z;
        const score = aheadDot * 1.4 + align * 1.1 - dist / 240;
        if (!best || score > best.score) best = { leg, s, lane, score };
      }
    }

    if (!best) return false;
    this.vanLeg = best.leg;
    this.vanS = best.s;
    this.vanLane = best.lane;
    this.vanSpeed = VAN_SPEED;
    this.vanLoose = false;
    this.vanDrops = 0;
    this.vanDropTimer = 1.4;

    this.poseLeg(this.vanLeg, this.vanS, this.vanPos, this.vanHeading);
    this.resetDynamicToKinematic(this.vanBody);
    this.vanBody.setTranslation(this.vanPos, true);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.vanHeading.x, -this.vanHeading.y));
    this.vanBody.setRotation(_quat, true);
    this.vanBody.setEnabled(true);
    this.vanGroup.position.copy(this.vanPos);
    this.vanGroup.quaternion.copy(_quat);
    this.vanGroup.visible = true;
    return true;
  }

  private stepDeliveryVan(dt: number, player: PlayerProbe, traffic: Traffic): void {
    const dist = Math.hypot(this.vanPos.x - player.position.x, this.vanPos.z - player.position.z);
    const visible = inFrontOfPlayer(this.vanPos.x, this.vanPos.z, player);

    const anyPropVisibleNear = () =>
      this.eventProps.some((p) => {
        if (!p.active) return false;
        const t = p.body.translation();
        return Math.hypot(t.x - player.position.x, t.z - player.position.z) < 140 && inFrontOfPlayer(t.x, t.z, player);
      });

    if (this.vanLoose) {
      this.followLooseBody(this.vanBody, this.vanPos, this.vanVel, this.vanHeading);
      if (dist > 130 && !visible && !anyPropVisibleNear()) this.clear();
      return;
    }

    // The dropped cargo goes when the van does, so the van stays on while the player can still see any of it.
    if ((dist > 295 || (this.elapsed > 55 && dist > 65 && !visible)) && !anyPropVisibleNear()) {
      this.clear();
      return;
    }

    // Release to dynamic only if the player actively shunts the van (stops further cargo drops).
    const playerSpeed = Math.hypot(player.velocity.x, player.velocity.z);
    if (dist < 18 && playerSpeed > 2.5 && aboutToTouch(this.vanPos, this.vanHeading, this.vanSpeed, VAN_HALF, player)) {
      this.vanLoose = true;
      this.releaseToDynamic(this.vanBody, this.vanHeading, this.vanSpeed);
      return;
    }

    const leg = this.vanLeg!;
    let target = leg.to ? VAN_SPEED : 6.5;
    target = Math.min(target, signalTarget(leg, this.vanS, VAN_HALF[2], this.vanSpeed, traffic));

    const look = 14 + this.vanSpeed * 1.9;
    let gap = traffic.aheadGap(
      this.vanPos.x,
      this.vanPos.z,
      this.vanHeading.x,
      this.vanHeading.y,
      VAN_HALF[0] + 0.2,
      VAN_HALF[2],
      look,
    );
    const pGap = playerAheadGap(this.vanPos, this.vanHeading, VAN_HALF[0], VAN_HALF[2], look, player, -0.5, 2.2);
    if (pGap < gap) gap = pGap;
    if (gap < Infinity) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 6 * (gap - 3.0))));

    const needEmergency = gap < (this.vanSpeed * this.vanSpeed) / (2 * 12) + 3.5;
    const rate = gap < 3.0 || needEmergency ? 36 : target < this.vanSpeed ? 14 : 4.5;
    this.vanSpeed += clamp(target - this.vanSpeed, -rate * dt, rate * dt);
    if (pGap < 0.8) this.vanSpeed = 0;
    this.vanS += this.vanSpeed * dt;
    if (this.vanS >= leg.length) {
      this.vanS -= leg.length;
      this.vanLeg = leg.to
        ? this.turnVehicle(leg, leg.to, false, (lane) => (this.vanLane = lane))
        : makeStreetLeg(leg.edge, exitNode(leg), this.vanLane);
    }

    this.poseLeg(this.vanLeg!, this.vanS, this.vanPos, this.vanHeading);
    this.vanVel.set(this.vanHeading.x * this.vanSpeed, 0, this.vanHeading.y * this.vanSpeed);
    this.vanBody.setNextKinematicTranslation(this.vanPos);
    _quat.setFromAxisAngle(Y_AXIS, Math.atan2(-this.vanHeading.x, -this.vanHeading.y));
    this.vanBody.setNextKinematicRotation(_quat);

    // Tumble a crate or drum out the open rear doors every ~2 s, up to 6 drops total.
    if (this.vanDrops < VAN_MAX_DROPS && this.vanSpeed > 4 && dist < 170) {
      this.vanDropTimer -= dt;
      if (this.vanDropTimer <= 0) {
        const backX = this.vanPos.x - this.vanHeading.x * (VAN_HALF[2] + 1.0);
        const backZ = this.vanPos.z - this.vanHeading.y * (VAN_HALF[2] + 1.0);
        if (Math.hypot(backX - player.position.x, backZ - player.position.z) > 4.8) {
          // Alternate crates (0..3) and drums (4..7) cleanly within the 6-drop cap.
          const poolIdx = this.vanDrops % 2 === 0 ? Math.floor(this.vanDrops / 2) : 4 + Math.floor(this.vanDrops / 2);
          const sideSign = this.vanDrops % 2 === 0 ? -1 : 1;
          const rx = -this.vanHeading.y;
          const rz = this.vanHeading.x;
          this.activateProp(
            poolIdx,
            backX + rx * sideSign * 0.25,
            0.95,
            backZ + rz * sideSign * 0.25,
            this.random() * Math.PI * 2,
            {
              x: this.vanHeading.x * (this.vanSpeed * 0.35) + rx * sideSign * 1.4,
              y: 1.4,
              z: this.vanHeading.y * (this.vanSpeed * 0.35) + rz * sideSign * 1.4,
            },
            { x: (this.random() - 0.5) * 4, y: (this.random() - 0.5) * 4, z: (this.random() - 0.5) * 4 },
          );
          this.vanDrops++;
          this.vanDropTimer = 2.0;
          if (dist < 90) this.onClatter();
        } else {
          this.vanDropTimer = 0.5;
        }
      }
    }
  }

  // --- Shared motion & rigid-body helpers ----------------------------------

  private resetDynamicToKinematic(body: RAPIER.RigidBody): void {
    body.setLinvel({ x: 0, y: 0, z: 0 }, false);
    body.setAngvel({ x: 0, y: 0, z: 0 }, false);
    body.setBodyType(this.rapier.RigidBodyType.KinematicPositionBased, false);
  }

  private releaseToDynamic(body: RAPIER.RigidBody, heading: THREE.Vector2, speed: number): void {
    body.setBodyType(this.rapier.RigidBodyType.Dynamic, true);
    body.setLinvel({ x: heading.x * speed, y: 0, z: heading.y * speed }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  private followLooseBody(
    body: RAPIER.RigidBody,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    heading: THREE.Vector2,
  ): void {
    const t = body.translation();
    const r = body.rotation();
    const lv = body.linvel();
    pos.set(t.x, t.y, t.z);
    vel.set(lv.x, lv.y, lv.z);
    _local.set(0, 0, -1).applyQuaternion(_quat.set(r.x, r.y, r.z, r.w));
    if (Math.hypot(_local.x, _local.z) > 0.2) heading.set(_local.x, _local.z).normalize();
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
    return this.buildTurn(fromLeg, node, next, setLane);
  }

  private buildTurn(fromLeg: Leg, node: Node, next: Edge, setLane: (lane: number) => void): Leg {
    const from = fromLeg.edge;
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
}

// --- Navigation & collision helpers ----------------------------------------

/**
 * River shipping channel Z coordinate as a function of X.
 * Runs centred at z = 10 east of x = -90 (under Central Ave drawbridge & clear of the north-channel duck),
 * then S-curves cleanly into z = 30 west of x = -160 (clear of the Long Drop raft at x = -200, z = 10
 * and clear of all fixed-bridge piers at z = 0 and z = 20).
 */
function bargeRiverZ(x: number): number {
  if (x >= -90) return 10;
  if (x <= -160) return 30;
  const t = (-90 - x) / 70;
  return 10 + 20 * t * t * (3 - 2 * t);
}

function signalTarget(leg: Leg, s: number, halfL: number, speed: number, traffic: Traffic): number {
  if (!leg.to?.signal) return Infinity;
  const remaining = leg.length - s - halfL - 5;
  const phase = traffic.phase(leg.to, leg.edge.axis);
  if (phase !== "green" && remaining > -1.5) {
    const stopping = (speed * speed) / (2 * 5);
    if (phase === "red" || remaining > stopping) {
      return Math.sqrt(Math.max(0, 2 * 4 * remaining));
    }
  }
  return Infinity;
}

function playerAheadGap(
  pos: THREE.Vector3,
  heading: THREE.Vector2,
  halfW: number,
  halfL: number,
  look: number,
  player: PlayerProbe,
  minFree: number,
  maxYDelta: number,
): number {
  if (player.position.y - pos.y >= maxYDelta) return Infinity;
  const pdx = player.position.x - pos.x;
  const pdz = player.position.z - pos.z;
  const pahead = pdx * heading.x + pdz * heading.y;
  const pside = Math.abs(pdx * -heading.y + pdz * heading.x);
  const pdot = Math.abs(heading.x * player.heading.x + heading.y * player.heading.z);
  const pcross = Math.abs(heading.x * player.heading.z - heading.y * player.heading.x);
  const pProjW = player.reach[0] * pdot + player.reach[1] * pcross;
  const pProjL = player.reach[1] * pdot + player.reach[0] * pcross;
  const pfree = pahead - halfL - pProjL;
  if (pfree > minFree && pfree <= look + 6 && pside <= halfW + pProjW + 0.5) return pfree;
  return Infinity;
}

function aboutToTouch(
  pos: THREE.Vector3,
  heading: THREE.Vector2,
  speed: number,
  half: readonly [number, number, number],
  player: PlayerProbe,
): boolean {
  if (Math.abs(player.position.y - 0.8) > 2.6) return false;
  const relative = Math.hypot(player.velocity.x - heading.x * speed, player.velocity.z - heading.y * speed);
  const margin = 0.14 + relative * (2 / 60);
  const dx = player.position.x - pos.x;
  const dz = player.position.z - pos.z;
  const px = player.heading.x;
  const pz = player.heading.z;
  const hx = heading.x;
  const hz = heading.y;
  const dot = Math.abs(px * hx + pz * hz);
  const cross = Math.abs(px * hz - pz * hx);
  const [w, , l] = half;
  const [pw, pl] = player.reach;
  return (
    Math.abs(dx * hx + dz * hz) < l + pl * dot + pw * cross + margin &&
    Math.abs(dx * -hz + dz * hx) < w + pl * cross + pw * dot + margin &&
    Math.abs(dx * px + dz * pz) < pl + l * dot + w * cross + margin &&
    Math.abs(dx * -pz + dz * px) < pw + l * cross + w * dot + margin
  );
}

function shortestNodePath(start: Node, goal: Node): Node[] {
  const prev = new Map<Node, Node | null>([[start, null]]);
  const queue: Node[] = [start];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === goal) break;
    for (const edge of cur.edges) {
      if (!edge.traffic) continue;
      const next = edge.a === cur ? edge.b : edge.a;
      if (!prev.has(next)) {
        prev.set(next, cur);
        queue.push(next);
      }
    }
  }
  if (!prev.has(goal)) return [];
  const path: Node[] = [];
  let n: Node | null = goal;
  while (n) {
    path.push(n);
    n = prev.get(n) ?? null;
  }
  return path.reverse();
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

// --- Geometry builders -----------------------------------------------------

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

function tubePart(r0: number, r1: number, h: number, n: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r0, r1, h, n).toNonIndexed();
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
  const body = mergeGeometries([
    part(hw * 2, 1.85, hl * 2 - 0.2, 0, 1.4, 0, 0xc92a22),
    part(hw * 2 + 0.04, 0.24, hl * 2 - 0.4, 0, 1.25, 0, 0xf0eee8),
    part(hw * 2 + 0.05, 1.0, 4.4, 0, 1.35, 1.3, 0xb4bcc2),
    part(hw * 1.82, 0.85, 0.12, 0, 1.8, -hl + 0.08, 0x1b2a36),
    part(hw * 2 + 0.08, 0.34, 0.3, 0, 0.62, -hl - 0.05, 0xb4bcc2),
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

function buildBargeMesh(): THREE.Group {
  const group = new THREE.Group();
  // Local y = 0 is the flat container deck (world y = -2.5). Max roof height is +0.85 (world y = -1.65 < -1.2).
  const palette = [0xc84532, 0x2f6a8c, 0xd9962b, 0x3b7a57, 0xb85b35, 0x456b80];
  const parts: THREE.BufferGeometry[] = [
    // Rusty steel hull & coaming
    part(BARGE_HALF_W * 2, 1.55, BARGE_HALF_L * 2, 0, -2.0, 0, 0x3e454d),
    part(BARGE_HALF_W * 2 + 0.2, 0.25, BARGE_HALF_L * 2 + 0.2, 0, -1.2, 0, 0x9c3a2b),
    // Flat container bays flush at y = 0 so a car can bounce cleanly across them
    part(BARGE_HALF_W * 2 - 0.5, 1.15, BARGE_HALF_L * 2 - 4.4, 0, -0.575, -1.6, 0x61676e),
  ];
  let idx = 0;
  for (const sx of [-2.15, 2.15]) {
    for (const sz of [-10.5, -2.5, 5.5]) {
      parts.push(part(4.0, 1.16, 7.4, sx, -0.58, sz, palette[idx++ % palette.length]));
    }
  }
  // Low stern wheelhouse (top at local +0.85 -> world -1.65 m, clear of every bridge soffit!)
  parts.push(
    part(5.2, 1.1, 3.4, 0, 0.28, BARGE_HALF_L - 2.1, 0xebe6db),
    part(4.6, 0.42, 0.12, 0, 0.45, BARGE_HALF_L - 3.82, 0x1b2a36),
    part(5.5, 0.14, 3.7, 0, 0.82, BARGE_HALF_L - 2.1, 0xc84532),
  );
  group.add(new THREE.Mesh(mergeGeometries(parts), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
  return group;
}

function buildRoadworksMesh(lampMaterial: THREE.MeshBasicMaterial): THREE.Group {
  const group = new THREE.Group();
  const hw = KICKER_HALF_W;
  const zBack = KICKER_LENGTH / 2;
  const zFront = -KICKER_LENGTH / 2;
  const positions: number[] = [];
  const colors: number[] = [];
  const pushQuad = (a: number[], b: number[], c: number[], d: number[], hex: number) => {
    const col = new THREE.Color(hex);
    for (const v of [a, b, c, a, c, d]) {
      positions.push(v[0], v[1], v[2]);
      colors.push(col.r, col.g, col.b);
    }
  };
  pushQuad([-hw, 0.02, zBack], [hw, 0.02, zBack], [hw, KICKER_HEIGHT, zFront], [-hw, KICKER_HEIGHT, zFront], 0xc89a58);
  pushQuad([hw, 0.0, zBack], [hw, 0.0, zFront], [hw, KICKER_HEIGHT, zFront], [hw, 0.02, zBack], 0xe09f24);
  pushQuad([-hw, 0.0, zFront], [-hw, 0.0, zBack], [-hw, 0.02, zBack], [-hw, KICKER_HEIGHT, zFront], 0xe09f24);
  pushQuad([-hw, 0.0, zFront], [hw, 0.0, zFront], [hw, KICKER_HEIGHT, zFront], [-hw, KICKER_HEIGHT, zFront], 0x996d38);

  const kickerGeo = new THREE.BufferGeometry();
  kickerGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  kickerGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  kickerGeo.computeVertexNormals();
  kickerGeo.translate(0, 0, 4.2);

  // Two kerbside beacon stands (tucked along the right kerb, outside the ramp approach).
  const stands = mergeGeometries([
    part(0.24, 1.35, 0.24, 1.85, 0.675, 7.6, 0xd97b28),
    part(0.26, 0.2, 0.26, 1.85, 0.9, 7.6, 0xf2eee4),
    part(0.24, 1.35, 0.24, 1.85, 0.675, -5.6, 0xd97b28),
    part(0.26, 0.2, 0.26, 1.85, 0.9, -5.6, 0xf2eee4),
  ]);

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  group.add(new THREE.Mesh(kickerGeo, mat), new THREE.Mesh(stands, mat));

  const lampGeo = new THREE.BoxGeometry(0.28, 0.24, 0.28);
  for (const lz of [7.6, -5.6]) {
    const lamp = new THREE.Mesh(lampGeo, lampMaterial);
    lamp.position.set(1.85, 1.48, lz);
    group.add(lamp);
  }
  return group;
}

function buildStreetRacerMesh(): THREE.Group {
  const group = new THREE.Group();
  const [hw, , hl] = RACER_HALF;
  const paint = 0x1fb86a;
  const stripe = 0xf5d942;
  const body = mergeGeometries([
    part(hw * 2, 0.56, hl * 2, 0, 0.58, 0, paint),
    part(hw * 1.56, 0.44, 2.0, 0, 1.04, 0.15, 0x1b2a36),
    part(hw * 1.46, 0.08, 1.65, 0, 1.27, 0.2, paint),
    part(0.36, 0.03, hl * 2 - 0.1, 0, 0.87, 0, stripe),
    part(0.36, 0.03, 1.66, 0, 1.32, 0.2, stripe),
    // Rear wing
    part(hw * 1.9, 0.08, 0.34, 0, 1.12, hl - 0.2, paint),
    part(0.08, 0.26, 0.18, -0.58, 0.98, hl - 0.2, 0x24282e),
    part(0.08, 0.26, 0.18, 0.58, 0.98, hl - 0.2, 0x24282e),
    // Lamps
    part(0.38, 0.15, 0.08, -0.62, 0.64, -hl - 0.02, 0xfff4cf),
    part(0.38, 0.15, 0.08, 0.62, 0.64, -hl - 0.02, 0xfff4cf),
    part(0.42, 0.15, 0.08, -0.58, 0.68, hl + 0.02, 0xd82a20),
    part(0.42, 0.15, 0.08, 0.58, 0.68, hl + 0.02, 0xd82a20),
    ...wheels(hw, [-1.38, 1.38], 0.34),
  ]);
  group.add(new THREE.Mesh(body, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
  return group;
}

function buildDeliveryVanMesh(): THREE.Group {
  const group = new THREE.Group();
  const [hw, , hl] = VAN_HALF;
  const white = 0xeeece4;
  const trim = 0x2e343a;
  // Open rear doors angled outward so you see straight into the cargo hold.
  const leftDoor = part(0.08, 1.48, 0.95, 0, 1.25, 0, white).rotateY(-0.65).translate(-hw + 0.04, 0, hl + 0.42);
  const rightDoor = part(0.08, 1.48, 0.95, 0, 1.25, 0, white).rotateY(0.65).translate(hw - 0.04, 0, hl + 0.42);
  const body = mergeGeometries([
    // Cab & nose
    part(hw * 1.94, 0.85, 1.55, 0, 0.82, -hl + 0.8, white),
    part(hw * 1.74, 0.72, 0.55, 0, 1.52, -hl + 1.3, 0x1b2a36),
    // Cargo box (open back)
    part(hw * 2, 0.16, 3.6, 0, 0.48, 0.75, trim),
    part(hw * 2, 0.16, 3.6, 0, 2.08, 0.75, white),
    part(0.14, 1.65, 3.6, -hw + 0.07, 1.28, 0.75, white),
    part(0.14, 1.65, 3.6, hw - 0.07, 1.28, 0.75, white),
    part(hw * 1.9, 1.6, 0.14, 0, 1.28, -1.0, 0x45494e),
    // Stripe + crate peek inside
    part(hw * 2 + 0.04, 0.22, 3.4, 0, 1.22, 0.75, 0xd87c2a),
    part(0.75, 0.75, 0.75, -0.35, 0.92, 1.4, 0xc29a64),
    part(0.75, 0.75, 0.75, 0.42, 0.92, 0.8, 0xa67f4c),
    leftDoor,
    rightDoor,
    part(0.36, 0.18, 0.08, -0.68, 0.76, -hl - 0.01, 0xfff4cf),
    part(0.36, 0.18, 0.08, 0.68, 0.76, -hl - 0.01, 0xfff4cf),
    ...wheels(hw, [-1.65, 1.65], 0.36),
  ]);
  group.add(new THREE.Mesh(body, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
  return group;
}

function buildDashBeacon(): { group: THREE.Group; ring: THREE.Mesh } {
  const group = new THREE.Group();
  const color = 0x28e09a;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(6.8, 8.6, 28).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
  );
  ring.position.y = 0.08;
  const shaft = new THREE.Mesh(
    new THREE.CylinderGeometry(6.8, 6.8, 68, 18, 1, true),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
  );
  shaft.position.y = 34;
  group.add(ring, shaft);
  return { group, ring };
}

function buildEventCrateGeo(): THREE.BufferGeometry {
  return mergeGeometries([
    part(0.8, 0.8, 0.8, 0, 0, 0, 0xc29a64),
    part(0.82, 0.1, 0.82, 0, 0, 0, 0xa67f4c),
    part(0.18, 0.81, 0.81, 0, 0, 0, 0xd9bd8c),
  ]);
}

function buildEventDrumGeo(): THREE.BufferGeometry {
  return mergeGeometries([
    tubePart(0.29, 0.29, 0.88, 9, 0, 0, 0, 0xd97b28),
    tubePart(0.3, 0.3, 0.16, 9, 0, 0.12, 0, 0xf0ece2),
  ]);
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

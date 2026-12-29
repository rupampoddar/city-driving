import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { Tuning } from "./tuning";
import { roadBump } from "./city/wear";
import type { InputState } from "./input";
import { restingDroop, standingHeight, type CarSpec } from "./cars";

/**
 * Raycast vehicle.
 *
 * The chassis is a single Rapier rigid body; the wheels are not bodies at all.
 * Each fixed step casts four rays down from the suspension mounts, converts the
 * hits into spring/damper + tyre forces, and applies them at the contact points.
 * That is the standard model for arcade-to-sim driving games, and it costs almost
 * nothing — four raycasts per car rather than four constrained bodies.
 *
 * Tyre model: lateral force is the impulse that would cancel the contact patch's
 * sideways velocity this step, scaled by `latGain`; the combined longitudinal +
 * lateral vector is then clamped to a friction circle of radius µ·Fz. Below the
 * limit the tyre grips, at the limit it slides. This is inherently bounded (no
 * stiff ODE), stable at 60 Hz, and every knob maps onto something a driver can
 * feel. See README for the upgrade path to a real slip-curve model.
 *
 * Convention: the car's forward axis is -Z, matching three.js.
 */

const PEDAL_SECONDS = 0.45;

const DRIVETRAIN_EFFICIENCY = 0.92;
const IDLE_RPM = 900;
const REDLINE_RPM = 7200;
const SHIFT_UP_RPM = 6750;
const SHIFT_DOWN_RPM = 2950;
const SHIFT_COOLDOWN = 0.32;

// Normalised torque curve.
const TORQUE_RPM = [900, 2000, 3200, 4400, 5200, 6200, 7200];
const TORQUE_FACTOR = [0.55, 0.78, 0.93, 1.0, 0.98, 0.88, 0.7];

const ROLLING_RESISTANCE = 0.015; // fraction of vertical load
/** Reverse never gets the whole engine. */
const REVERSE_THROTTLE = 0.55;
/** Nose-down tilt that still counts as level. */
const REVERSE_LEVEL = 0.04;
/** Below this speed, in m/s, a tyre pushing the body into a wall starts to let go. */
const WALL_GRIP_SPEED = 8;
/** Share of its grip such a tyre keeps once the car is slow. */
const WALL_GRIP = 0.04;
/** Gap, in metres, that still counts as touching a wall. */
const WALL_TOUCH = 0.04;
const SLIP_REFERENCE = 9; // m/s of slip that reads as "fully sliding"

export interface WheelState {
  readonly index: number;
  readonly isFront: boolean;
  readonly local: THREE.Vector3;
  /** World position of the wheel centre, for rendering. */
  readonly center: THREE.Vector3;
  readonly contactPoint: THREE.Vector3;
  /** How fast the ground under it is moving. */
  readonly groundVel: THREE.Vector3;
  readonly normal: THREE.Vector3;
  contact: boolean;
  compression: number;
  load: number;
  steer: number;
  spin: number; // radians, accumulated for the visual roll
  /** Distance from the suspension mount down to the wheel centre (body Y). */
  droop: number;
  slipRatio: number; // 0 = gripping, 1 = sliding
  lateralSlip: number; // m/s of sideways contact-patch velocity
  slipOmega: number; // rad/s of wheel speed above/below the ground speed
}

export interface VehicleTelemetry {
  speed: number; // m/s
  rpm: number;
  gear: number; // -1 reverse, 1..6 forward
  gLat: number;
  gLong: number;
  sideslip: number; // radians
  steerAngle: number; // radians
  /** Normalized steering lock (-1..+1), used for authentic interior wheel rotation. */
  steerNorm: number;
  wheelsOnGround: number;
  throttle: number;
  brake: number;
  slip: number; // worst tyre slip, 0..1
}

// Scratch — the fixed step runs 60x/s and must not allocate.
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _linvel = new THREE.Vector3();
const _angvel = new THREE.Vector3();
const _com = new THREE.Vector3();
const _attach = new THREE.Vector3();
const _down = new THREE.Vector3();
const _arm = new THREE.Vector3();
const _pointVel = new THREE.Vector3();
const _tyreFwd = new THREE.Vector3();
const _tyreLat = new THREE.Vector3();
const _force = new THREE.Vector3();
const _accel = new THREE.Vector3();
const _rapierVec = { x: 0, y: 0, z: 0 };
const _rapierInertia = { x: 0, y: 0, z: 0 };

export class Vehicle {
  body: RAPIER.RigidBody;
  /** Replaced whenever the car changes; read it fresh. */
  wheels: WheelState[] = [];
  readonly telemetry: VehicleTelemetry = {
    speed: 0,
    rpm: IDLE_RPM,
    gear: 1,
    gLat: 0,
    gLong: 0,
    sideslip: 0,
    steerAngle: 0,
    steerNorm: 0,
    wheelsOnGround: 0,
    throttle: 0,
    brake: 0,
    slip: 0,
  };

  /** Interpolation endpoints, so rendering stays smooth between fixed steps. */
  readonly prevPosition = new THREE.Vector3();
  readonly prevQuaternion = new THREE.Quaternion();
  readonly position = new THREE.Vector3();
  readonly quaternion = new THREE.Quaternion();

  private readonly rapier: typeof RAPIER;
  private world: RAPIER.World;
  private collider: RAPIER.Collider;
  private readonly ray: RAPIER.Ray;
  private readonly lastLinvel = new THREE.Vector3();
  /** Wheels roll on the world and on other cars, never up onto loose props. */
  private readonly wheelFilter: number;

  /** Directions out of the walls and trees the body is touching, as flat x, z pairs. */
  private readonly walls: number[] = [];
  private yawInertia = 1;
  private pedal = 0;
  private airSeconds = 0;
  private steerAngle = 0;
  private steerNorm = 0;
  private shiftTimer = 0;
  /** Brake pedal latched into reverse; stays latched while the pedal is held. */
  private reversing = false;
  private tuning: Tuning;
  spec: CarSpec;

  constructor(
    rapier: typeof RAPIER,
    world: RAPIER.World,
    spec: CarSpec,
    tuning: Tuning,
    spawn: THREE.Vector3,
    private readonly ignoreGroups = 0,
  ) {
    this.rapier = rapier;
    this.world = world;
    this.spec = spec;
    this.wheelFilter = rapier.QueryFilterFlags.EXCLUDE_DYNAMIC;
    this.tuning = tuning;

    this.body = this.createBody(spawn);
    this.collider = world.createCollider(this.colliderFor(spec), this.body);
    this.wheels = this.wheelsFor(spec);

    this.ray = new rapier.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this.applyMassProperties();
    this.syncTransform(true);
  }

  private createBody(spawn: THREE.Vector3): RAPIER.RigidBody {
    const bodyDesc = this.rapier.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setLinearDamping(0)
      .setAngularDamping(0.3)
      .setCanSleep(false)
      // Soft CCD is far cheaper than full CCD and enough to stop a 60 m/s car
      // from stepping through a wall between substeps.
      .setSoftCcdPrediction(2);
    return this.world.createRigidBody(bodyDesc);

  }

  moveToWorld(world: RAPIER.World): void {
    const rotation = this.body.rotation();
    const linear = this.body.linvel();
    const angular = this.body.angvel();
    this.world.removeRigidBody(this.body);
    this.world = world;
    this.body = this.createBody(this.position);
    this.body.setRotation(rotation, true);
    this.body.setLinvel(linear, true);
    this.body.setAngvel(angular, true);
    this.collider = world.createCollider(this.colliderFor(this.spec), this.body);
    this.applyMassProperties();
  }

  setEnabled(enabled: boolean): void {
    this.body.setEnabled(enabled);
  }

  shift(dx: number, dz: number): void {
    this.position.x += dx;
    this.position.z += dz;
    this.prevPosition.x += dx;
    this.prevPosition.z += dz;
    this.body.setTranslation(this.position, true);
    for (const wheel of this.wheels) {
      wheel.center.x += dx;
      wheel.center.z += dz;
      wheel.contactPoint.x += dx;
      wheel.contactPoint.z += dz;
    }
  }

  /** Collision shape for a car, also used to test whether it would fit somewhere. */
  private colliderFor(spec: CarSpec): RAPIER.ColliderDesc {
    const x = spec.shape.half[0];
    const points = new Float32Array(spec.shape.profile.flatMap(([z, y]) => [-x, y, z, x, y, z]));
    // Density 0: mass, centre of mass and inertia all come from tuning, so CoM
    // height is a slider rather than a side effect of the collider's shape.
    return this.rapier.ColliderDesc.convexHull(points)!
      .setDensity(0)
      // Slippery whatever it touches: a belly scrape on a ramp or a brush along a
      // wall should slide, not grab one corner and spin the car.
      .setFriction(0.1)
      .setFrictionCombineRule(this.rapier.CoefficientCombineRule.Min)
      .setRestitution(0.08)
      .setCollisionGroups((0x0001 << 16) | (0xffff & ~this.ignoreGroups));
  }

  private wheelsFor(spec: CarSpec): WheelState[] {
    const { halfTrack, halfWheelbase, attachY } = spec.shape;
    return [0, 1, 2, 3].map((i) => {
      const isFront = i < 2;
      const sideSign = i % 2 === 0 ? -1 : 1;
      return {
        index: i,
        isFront,
        local: new THREE.Vector3(sideSign * halfTrack, attachY, isFront ? -halfWheelbase : halfWheelbase),
        center: new THREE.Vector3(),
        contactPoint: new THREE.Vector3(),
        groundVel: new THREE.Vector3(),
        normal: new THREE.Vector3(0, 1, 0),
        contact: false,
        compression: 0,
        load: 0,
        steer: 0,
        spin: 0,
        droop: restingDroop(spec),
        slipRatio: 0,
        lateralSlip: 0,
        slipOmega: 0,
      };
    });
  }

  /** Where the chassis centre goes if another car takes over on the same spot. */
  private swapPosition(spec: CarSpec): THREE.Vector3 {
    const lift = standingHeight(spec) - standingHeight(this.spec) + 0.04;
    return new THREE.Vector3(0, lift, 0).applyQuaternion(this.quaternion).add(this.position);
  }

  /** Whether another car would stand here without overlapping a wall or a vehicle. */
  fits(spec: CarSpec): boolean {
    const shape = this.colliderFor(spec).shape;
    const blocking = (collider: RAPIER.Collider): boolean => {
      const body = collider.parent();
      // Street furniture just gets knocked over.
      return !body || !body.isDynamic() || body.mass() > 100;
    };
    return !this.world.intersectionWithShape(
      this.swapPosition(spec),
      this.quaternion,
      shape,
      undefined,
      (0x0001 << 16) | (0xffff & ~this.ignoreGroups),
      undefined,
      this.body,
      blocking,
    );
  }

  /** Turns into another car on the spot, keeping its heading and speed. */
  become(spec: CarSpec, tuning: Tuning): void {
    const at = this.swapPosition(spec);
    this.world.removeCollider(this.collider, false);
    this.collider = this.world.createCollider(this.colliderFor(spec), this.body);
    const before = this.wheels;
    this.wheels = this.wheelsFor(spec);
    // Until the next step measures the ground, stand where the old wheels stood.
    this.wheels.forEach((wheel, i) => {
      wheel.contact = before[i].contact;
      wheel.normal.copy(before[i].normal);
    });
    this.spec = spec;
    this.tuning = tuning;
    this.applyMassProperties();
    this.body.setTranslation(at, true);
    this.telemetry.gear = this.gearForSpeed();
    this.shiftTimer = 0;
    this.steerAngle = 0;
    this.syncTransform(true);
  }

  /** The lowest gear that doesn't over-rev at the current speed. */
  private gearForSpeed(): number {
    const { wheelRadius, gears, finalDrive } = this.spec.shape;
    const v = this.body.linvel();
    const forwardSpeed = -new THREE.Vector3(v.x, v.y, v.z).applyQuaternion(this.quaternion.clone().invert()).z;
    if (forwardSpeed <= 0) return 1;
    const gear = gears.findIndex((ratio) => rpmFor(forwardSpeed / wheelRadius, ratio * finalDrive) <= SHIFT_UP_RPM);
    return gear === -1 ? gears.length : gear + 1;
  }

  /** Re-derives mass, CoM and inertia. Call after mass or CoM height changes. */
  applyMassProperties(): void {
    const m = this.tuning.mass;
    const [w, h, l] = this.spec.shape.half.map((v) => v * 2);
    // Solid-box inertia scaled down, because a car's mass sits low and central
    // rather than filling its bounding box. Lower yaw inertia = eager rotation.
    const k = 0.8;
    _rapierVec.x = 0;
    _rapierVec.y = this.tuning.comHeight;
    _rapierVec.z = 0;
    _rapierInertia.x = (k * m * (h * h + l * l)) / 12;
    _rapierInertia.y = (k * m * (w * w + l * l)) / 12;
    _rapierInertia.z = (k * m * (w * w + h * h)) / 12;
    this.yawInertia = _rapierInertia.y;
    this.body.setAdditionalMassProperties(
      m,
      _rapierVec,
      _rapierInertia,
      { x: 0, y: 0, z: 0, w: 1 },
      true,
    );
  }

  /** Puts the car down upright and stationary. `yaw` 0 faces north, positive turns east. */
  place(position: { x: number; y: number; z: number }, yaw: number): void {
    this.body.resetForces(true);
    this.body.resetTorques(true);
    this.body.setTranslation(position, true);
    this.body.setRotation({ x: 0, y: Math.sin(-yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steerAngle = 0;
    this.shiftTimer = 0;
    this.reversing = false;
    this.telemetry.gear = 1;
    this.telemetry.rpm = IDLE_RPM;
    this.telemetry.speed = 0;
    this.pedal = 0;
    this.airSeconds = 0;
    _linvel.set(0, 0, 0);
    this.lastLinvel.set(0, 0, 0);
    for (const wheel of this.wheels) {
      wheel.slipOmega = 0;
      wheel.slipRatio = 0;
      wheel.spin = 0;
      wheel.steer = 0;
    }
    this.syncTransform(true);
  }

  /** One fixed physics step. Applies all forces; the caller steps the world. */
  update(input: InputState, dt: number, surfaceGrip = 1, engineScale = 1): void {
    const t = this.tuning;
    const shape = this.spec.shape;
    const radius = shape.wheelRadius;

    this.prevPosition.copy(this.position);
    this.prevQuaternion.copy(this.quaternion);

    // Rapier's addForce* are *persistent*: they re-apply every step until reset,
    // rather than being consumed by one. Everything below is recomputed from
    // scratch each step, so last step's forces must be cleared first — otherwise
    // they accumulate and the car launches into orbit within a second.
    this.body.resetForces(false);
    this.body.resetTorques(false);

    const translation = this.body.translation();
    const rotation = this.body.rotation();
    _pos.set(translation.x, translation.y, translation.z);
    _quat.set(rotation.x, rotation.y, rotation.z, rotation.w);

    const linvel = this.body.linvel();
    const angvel = this.body.angvel();
    this.lastLinvel.copy(_linvel);
    _linvel.set(linvel.x, linvel.y, linvel.z);
    _angvel.set(angvel.x, angvel.y, angvel.z);
    const com = this.body.worldCom();
    _com.set(com.x, com.y, com.z);

    _right.set(1, 0, 0).applyQuaternion(_quat);
    _up.set(0, 1, 0).applyQuaternion(_quat);
    _fwd.set(0, 0, -1).applyQuaternion(_quat);
    _down.copy(_up).multiplyScalar(-1);

    const forwardSpeed = _linvel.dot(_fwd);
    const lateralSpeed = _linvel.dot(_right);
    const speed = _linvel.length();

    this.updateSteering(input, forwardSpeed, lateralSpeed, dt);
    const drive = this.resolveDrive(input, forwardSpeed);
    // A key is all or nothing; a foot is not. Squeeze the throttle on.
    if (input.analog || Math.abs(drive.throttle) < Math.abs(this.pedal)) this.pedal = drive.throttle;
    else this.pedal += clamp(drive.throttle - this.pedal, -dt / PEDAL_SECONDS, dt / PEDAL_SECONDS);
    drive.throttle = this.pedal;
    const { driveForce: engineForce, rpm, gear } = this.updateDrivetrain(drive.throttle, forwardSpeed, dt, engineScale);
    let driveForce = engineForce;
    if (drive.throttle < 0) {
      // Reverse is too weak for the park hill, so it carries the car's weight up a
      // slope. Otherwise a tree downhill of the nose is a trap. Flat ground: no change.
      const uphill = clamp(-_fwd.y - REVERSE_LEVEL, 0, 0.5);
      driveForce += (drive.throttle / REVERSE_THROTTLE) * t.mass * 9.81 * uphill;
    }

    // --- Suspension --------------------------------------------------------
    // Spring travel ends at `springReach`; the ray is cast further so a wheel
    // just past full droop still rests on the ground instead of rendering
    // through it. Such a hit carries no load — the spring cannot pull.
    const springReach = t.restLength + radius;
    const rayLength = springReach + shape.maxDroop;
    let wheelsOnGround = 0;

    for (const wheel of this.wheels) {
      _attach.copy(wheel.local).applyQuaternion(_quat).add(_pos);
      this.ray.origin.x = _attach.x;
      this.ray.origin.y = _attach.y;
      this.ray.origin.z = _attach.z;
      this.ray.dir.x = _down.x;
      this.ray.dir.y = _down.y;
      this.ray.dir.z = _down.z;

      const hit = this.world.castRayAndGetNormal(
        this.ray,
        rayLength,
        true,
        this.wheelFilter,
        undefined,
        this.collider,
        this.body,
      );
      // Roads are flat to the physics; the wheels feel every pothole all the same.
      if (hit && hit.normal.y > 0.97 && !hit.collider.parent()) {
        hit.timeOfImpact -= roadBump(
          _attach.x + _down.x * hit.timeOfImpact,
          _attach.z + _down.z * hit.timeOfImpact,
        );
      }

      if (!hit || hit.timeOfImpact > springReach) {
        wheel.contact = false;
        wheel.compression = 0;
        wheel.load = 0;
        wheel.lateralSlip = 0;
        wheel.droop = hit ? hit.timeOfImpact - radius : rayLength - radius;
        wheel.center.copy(_attach).addScaledVector(_down, wheel.droop);
        wheel.slipOmega *= Math.exp(-dt / 0.8);
        wheel.slipRatio *= 0.9;
        wheel.spin += (forwardSpeed / radius) * dt;
        continue;
      }

      wheelsOnGround++;
      wheel.contact = true;
      const distance = hit.timeOfImpact;
      wheel.compression = springReach - distance;
      wheel.droop = distance - radius;
      wheel.center.copy(_attach).addScaledVector(_down, wheel.droop);
      wheel.contactPoint.copy(_attach).addScaledVector(_down, distance);
      wheel.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
      // Tyres grip whatever they stand on, and that may itself be moving.
      const base = hit.collider.parent();
      if (base?.isKinematic()) {
        const v = base.linvel();
        wheel.groundVel.set(v.x, v.y, v.z);
      } else wheel.groundVel.set(0, 0, 0);

      // Contact-patch velocity: v + ω × r
      _arm.copy(wheel.contactPoint).sub(_com);
      _pointVel.copy(_angvel).cross(_arm).add(_linvel);

      // Positive while the suspension is being compressed.
      const suspensionVel = -_pointVel.dot(wheel.normal);
      const damper = suspensionVel > 0 ? t.damperCompression : t.damperRebound;
      // A suspension pushes but never pulls, and one corner should never carry
      // more than a few times the whole car's weight.
      wheel.load = clamp(
        t.springRate * wheel.compression +
          shape.bumpStopRate * Math.max(0, wheel.compression - shape.bumpStopAt) +
          damper * suspensionVel,
        0,
        t.mass * 40,
      );
    }

    this.applyAntiRoll(0, 1, t.antiRollFront);
    this.applyAntiRoll(2, 3, t.antiRollRear);

    // --- Tyres -------------------------------------------------------------
    // How far tyres that shove the body into a wall are let go: 1 when slow, 0 at speed.
    const slack = clamp((WALL_GRIP_SPEED - speed) / (WALL_GRIP_SPEED / 2), 0, 1);
    this.findWalls(slack > 0);
    let worstSlip = 0;
    for (const wheel of this.wheels) {
      if (!wheel.contact) continue;

      _arm.copy(wheel.contactPoint).sub(_com);
      _pointVel.copy(_angvel).cross(_arm).add(_linvel).sub(wheel.groundVel);

      // Tyre frame, projected onto the contact plane.
      _tyreFwd.set(Math.sin(wheel.steer), 0, -Math.cos(wheel.steer)).applyQuaternion(_quat);
      _tyreFwd.addScaledVector(wheel.normal, -_tyreFwd.dot(wheel.normal)).normalize();
      _tyreLat.copy(_tyreFwd).cross(wheel.normal).normalize();

      const vFwd = _pointVel.dot(_tyreFwd);
      const vLat = _pointVel.dot(_tyreLat);
      wheel.lateralSlip = vLat;

      // Load-sensitive µ: tyres lose efficiency as they are pressed harder, which
      // is what makes weight transfer actually matter to the driver.
      const handbrakeActive = !wheel.isFront && input.handbrake > 0.5;
      const loadRatio = wheel.load / shape.refLoad;
      const mu =
        (wheel.isFront ? t.gripFront : t.gripRear) *
        clamp(1 - t.loadSensitivity * (loadRatio - 1), 0.35, 1.6) *
        (handbrakeActive ? t.handbrakeGrip : 1);
      const gripLimit = mu * wheel.load * surfaceGrip;

      // Lateral: the force that would cancel sideways slip this step, softened.
      const cornerMass = Math.max(wheel.load / 9.81, 40);
      let latForce = (-vLat * cornerMass * t.latGain) / dt;
      if (this.pushesIntoWall(latForce)) {
        // The wall holds the car still, so a turned wheel would only scrub, and
        // that brakes harder than reverse gear pulls. Let it slide along instead.
        const most = gripLimit * (1 - slack * (1 - WALL_GRIP));
        latForce = clamp(latForce, -most, most);
      }

      // Longitudinal: engine, brakes, rolling resistance.
      const share = driveShare(wheel, t.driveSplit);
      let demandedDrive = driveForce * share;
      if (t.tractionControl > 0 && Math.abs(wheel.slipOmega) > 2) {
        demandedDrive *= 1 - t.tractionControl * clamp((Math.abs(wheel.slipOmega) - 2) / 12, 0, 1);
      }

      const biasedBrake =
        t.brakeForce * (wheel.isFront ? t.brakeBias : 1 - t.brakeBias) * drive.brake;
      const handbrakeForce = handbrakeActive ? t.brakeForce * 0.5 : 0;
      const resistance = wheel.load * ROLLING_RESISTANCE;
      // Retarding forces oppose motion, and must not reverse it within one step.
      const retardCap = (Math.abs(vFwd) * cornerMass) / dt;
      const retard =
        -Math.sign(vFwd) * Math.min(biasedBrake + handbrakeForce + resistance, retardCap);

      const demandedLong = demandedDrive + retard;
      let longForce = demandedLong;

      // Friction circle: scale the combined vector back to what the tyre holds.
      const demand = Math.hypot(longForce, latForce);
      let scale = 1;
      if (demand > gripLimit && demand > 1e-3) {
        scale = gripLimit / demand;
        longForce *= scale;
        latForce *= scale;
      }

      // Cosmetic wheel speed: unmet longitudinal demand becomes spin or lockup.
      const unmetTorque = ((demandedLong - longForce) * radius) / shape.wheelInertia;
      wheel.slipOmega += unmetTorque * dt;
      wheel.slipOmega *= Math.exp(-dt / 0.28);
      wheel.slipOmega = clamp(wheel.slipOmega, -Math.abs(vFwd) / radius - 1, 220);
      wheel.spin += (vFwd / radius + wheel.slipOmega) * dt;

      const longSlip = Math.abs(wheel.slipOmega) * radius;
      const latSlip = scale < 0.999 ? Math.abs(vLat) : 0;
      wheel.slipRatio = clamp(Math.max(longSlip, latSlip) / SLIP_REFERENCE, 0, 1);
      if (wheel.slipRatio > worstSlip) worstSlip = wheel.slipRatio;

      _force.copy(wheel.normal).multiplyScalar(wheel.load);
      _force.addScaledVector(_tyreFwd, longForce);
      _force.addScaledVector(_tyreLat, latForce);
      this.addForceAtPoint(_force, wheel.contactPoint);
    }

    // --- Stability ---------------------------------------------------------
    // Damps any rotation the front wheels did not ask for. This is what stops a
    // correction turning into a bigger swing the other way. The handbrake
    // releases most of it, so slides are something you choose.
    if (t.stability > 0 && wheelsOnGround >= 2 && Math.abs(forwardSpeed) > 3) {
      const asked = (-forwardSpeed * Math.tan(this.steerAngle)) / (shape.halfWheelbase * 2);
      const spin = _angvel.dot(_up);
      const rate = t.stability * (input.handbrake > 0.5 ? 0.5 : 1);
      const torque = (asked - spin) * rate * this.yawInertia;
      _force.copy(_up).multiplyScalar(torque);
      _rapierVec.x = _force.x;
      _rapierVec.y = _force.y;
      _rapierVec.z = _force.z;
      this.body.addTorque(_rapierVec, true);
    }

    // --- In the air --------------------------------------------------------
    // Levels the car gently so jumps land on the wheels. Waits a moment, so
    // cresting a kerb or the top of the loop is left alone.
    this.airSeconds = wheelsOnGround === 0 ? this.airSeconds + dt : 0;
    if (t.stability > 0 && this.airSeconds > 0.12) {
      // up x worldUp is the axis that turns the roof back to the sky.
      _force.set(-_up.z, 0, _up.x).multiplyScalar(7);
      _force.addScaledVector(_angvel, -2.6).multiplyScalar(this.yawInertia);
      _rapierVec.x = _force.x;
      _rapierVec.y = _force.y;
      _rapierVec.z = _force.z;
      this.body.addTorque(_rapierVec, true);
    }

    // --- Aero --------------------------------------------------------------
    if (speed > 0.1) {
      const q = speed * speed;
      _force.copy(_linvel).multiplyScalar(-t.drag * q / speed);
      _force.addScaledVector(_up, -t.downforce * q);
      this.addForceAtPoint(_force, _com);
    }

    // --- Telemetry ---------------------------------------------------------
    const tel = this.telemetry;
    tel.speed = speed;
    tel.rpm = rpm;
    tel.gear = gear;
    tel.wheelsOnGround = wheelsOnGround;
    tel.steerAngle = this.steerAngle;
    tel.steerNorm = this.steerNorm;
    tel.throttle = drive.throttle;
    tel.brake = drive.brake;
    tel.slip = worstSlip;
    tel.sideslip = speed > 1 ? Math.atan2(lateralSpeed, Math.abs(forwardSpeed)) : 0;
    // Acceleration from the velocity delta, low-passed so the readout is legible.
    _accel.copy(_linvel).sub(this.lastLinvel).multiplyScalar(1 / dt);
    tel.gLat = tel.gLat * 0.85 + (_accel.dot(_right) / 9.81) * 0.15;
    tel.gLong = tel.gLong * 0.85 + (_accel.dot(_fwd) / 9.81) * 0.15;
  }

  /** Notes which way is out of every wall, tree or post the body is touching. */
  private findWalls(near: boolean): void {
    this.walls.length = 0;
    if (!near) return;
    this.world.contactPairsWith(this.collider, (other) => {
      if (other.parent()?.isDynamic()) return;
      this.world.contactPair(this.collider, other, (manifold, flipped) => {
        for (let i = 0; i < manifold.numContacts(); i++) {
          if (manifold.contactDist(i) > WALL_TOUCH) continue;
          const normal = manifold.normal();
          // The normal points from the first collider to the second.
          const out = flipped ? 1 : -1;
          if (Math.abs(normal.y) < 0.5) this.walls.push(normal.x * out, normal.z * out);
          return;
        }
      });
    });
  }

  /** Whether a sideways force on the current tyre presses the body into a wall. */
  private pushesIntoWall(latForce: number): boolean {
    for (let i = 0; i < this.walls.length; i += 2) {
      if ((_tyreLat.x * this.walls[i] + _tyreLat.z * this.walls[i + 1]) * latForce < 0) return true;
    }
    return false;
  }

  /** Copies the authoritative transform out of Rapier after a world step. */
  syncTransform(alsoPrevious = false): void {
    const translation = this.body.translation();
    const rotation = this.body.rotation();
    this.position.set(translation.x, translation.y, translation.z);
    this.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
    if (alsoPrevious) {
      this.prevPosition.copy(this.position);
      this.prevQuaternion.copy(this.quaternion);
    }
  }

  private updateSteering(
    input: InputState,
    forwardSpeed: number,
    lateralSpeed: number,
    dt: number,
  ): void {
    const t = this.tuning;
    // Full lock means "corner at `corneringG`", whatever the speed. The wheel
    // angle that takes falls with the square of speed (about 30 degrees when
    // parking, 3 at 100 km/h), so a linear fade always gives far too much at speed
    // and a key press asks the front tyres for grip they do not have.
    const v2 = Math.max(forwardSpeed * forwardSpeed, 1);
    // More bite at street-corner speeds, easing to the set figure by 100 km/h.
    const bite = THREE.MathUtils.lerp(1.4, 1, clamp((Math.abs(forwardSpeed) - 12) / 16, 0, 1));
    // Faster performance cars (corneringG > 1.05) retain extra high-speed steering
    // authority so lane changes and sweeping highway curves stay razor-sharp.
    const highSpeedAuthority =
      t.corneringG > 1.05
        ? 1 + (t.corneringG - 1.05) * 0.28 * clamp((Math.abs(forwardSpeed) - 24) / 48, 0, 1)
        : 1;
    const holds = Math.atan(
      (this.spec.shape.halfWheelbase * 2 * t.corneringG * bite * highSpeedAuthority * 9.81) / v2,
    );
    // The handbrake frees up lock, to throw the car in with.
    const extra = input.handbrake > 0.5 ? 1.6 : 1;
    const maxAngle = Math.min(THREE.MathUtils.degToRad(t.steerMax), holds * extra);

    let target = input.steer * maxAngle;
    if (t.counterSteer > 0 && Math.abs(forwardSpeed) > 3) {
      // Point the front wheels where the car is actually going. Only past a few
      // degrees: below that it is ordinary cornering, not a slide.
      const sideslip = Math.atan2(lateralSpeed, Math.abs(forwardSpeed));
      const slide = Math.sign(sideslip) * Math.max(0, Math.abs(sideslip) - 0.07);
      const lock = THREE.MathUtils.degToRad(t.steerMax);
      target = clamp(target + slide * t.counterSteer, -lock, lock);
    }

    // A gamepad stick is already a position; only the keyboard needs rate limiting.
    if (input.analog) {
      this.steerAngle = target;
    } else {
      // Winds on progressively and unwinds quicker, so a tap is a nudge and
      // letting go settles the car at once.
      const releasing = Math.abs(target) < Math.abs(this.steerAngle) || target * this.steerAngle < 0;
      const maxDelta = Math.max(maxAngle, Math.abs(this.steerAngle)) * t.steerRate * (releasing ? 2 : 1) * dt;
      this.steerAngle += clamp(target - this.steerAngle, -maxDelta, maxDelta);
    }
    this.steerNorm = maxAngle > 1e-4 ? clamp(this.steerAngle / maxAngle, -1, 1) : 0;

    // Ackermann: the inside wheel turns more sharply than the outside one.
    const inner = this.steerAngle * 1.12;
    const outer = this.steerAngle * 0.88;
    const turningRight = this.steerAngle > 0;
    this.wheels[0].steer = turningRight ? outer : inner; // front-left
    this.wheels[1].steer = turningRight ? inner : outer; // front-right
  }

  private updateDrivetrain(
    throttle: number,
    forwardSpeed: number,
    dt: number,
    engineScale = 1,
  ): { driveForce: number; rpm: number; gear: number } {
    const t = this.tuning;
    const { wheelRadius: radius, gears, reverseRatio, finalDrive } = this.spec.shape;
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    // Wheel speed including slip, so wheelspin revs the engine.
    let wheelOmega = 0;
    let driven = 0;
    for (const wheel of this.wheels) {
      if (driveShare(wheel, t.driveSplit) <= 0) continue;
      driven++;
      wheelOmega += forwardSpeed / radius + wheel.slipOmega;
    }
    wheelOmega = driven > 0 ? wheelOmega / driven : forwardSpeed / radius;

    let gear = this.telemetry.gear;
    if (throttle < 0) {
      gear = -1;
    } else {
      if (gear === -1) gear = 1;
      const rpmNow = rpmFor(wheelOmega, gears[gear - 1] * finalDrive);
      if (this.shiftTimer === 0) {
        if (rpmNow > SHIFT_UP_RPM && gear < gears.length) {
          gear++;
          this.shiftTimer = SHIFT_COOLDOWN;
        } else if (rpmNow < SHIFT_DOWN_RPM && gear > 1) {
          gear--;
          this.shiftTimer = SHIFT_COOLDOWN;
        }
      }
    }

    const ratio = gear === -1 ? reverseRatio : gears[gear - 1];
    const rawRpm = rpmFor(wheelOmega, ratio * finalDrive);
    const rpm = clamp(rawRpm, IDLE_RPM, REDLINE_RPM);

    // A rev limiter and a brief torque cut on shifts both read as "mechanical".
    const limiter = rawRpm > REDLINE_RPM ? 0 : 1;
    const shifting = this.shiftTimer > SHIFT_COOLDOWN * 0.55 ? 0.15 : 1;
    const torque = t.peakTorque * engineScale * torqueFactor(rpm) * Math.abs(throttle) * limiter * shifting;
    // Engine braking: off-throttle, the drivetrain drags against motion in
    // proportion to engine speed, so the car settles after lifting off
    // instead of coasting to the horizon.
    const engineBrake =
      throttle === 0 && forwardSpeed !== 0
        ? -Math.sign(forwardSpeed) * t.engineBrake * (rawRpm / REDLINE_RPM)
        : 0;
    const driveForce =
      (Math.sign(throttle) * torque * ratio * finalDrive * DRIVETRAIN_EFFICIENCY) / radius +
      engineBrake;
    this.telemetry.gear = gear;
    return { driveForce, rpm, gear };
  }
  /**
   * Arcade pedal mapping. The brake latches into reverse once the car is
   * nearly stopped and stays latched while held — but a backward roll that is
   * already faster than the latch band (hill start, aborted start) brakes
   * instead of accelerating the rollback.
   */
  private resolveDrive(input: InputState, forwardSpeed: number): { throttle: number; brake: number } {
    let throttle = 0;
    let brake = 0;
    if (input.throttle > 0) {
      if (forwardSpeed > -0.6) throttle = input.throttle;
      else brake = input.throttle;
    }
    if (input.brake > 0) {
      if (!this.reversing) {
        if (forwardSpeed > 0.6) brake = Math.max(brake, input.brake);
        else if (forwardSpeed > -0.6) this.reversing = true;
        else brake = Math.max(brake, input.brake);
      }
      if (this.reversing) throttle = -input.brake * REVERSE_THROTTLE;
    } else {
      this.reversing = false;
    }
    return { throttle, brake };
  }

  /**
   * Anti-roll bar: transfers load from an axle's compressed wheel to its partner,
   * which is what stops a soft-sprung car from rolling onto its door mid-corner.
   */
  private applyAntiRoll(leftIndex: number, rightIndex: number, stiffness: number): void {
    if (stiffness <= 0) return;
    const left = this.wheels[leftIndex];
    const right = this.wheels[rightIndex];
    if (!left.contact && !right.contact) return;

    const ceiling = this.tuning.mass * 40;
    const transfer = (left.compression - right.compression) * stiffness;
    left.load = clamp(left.load - transfer, 0, ceiling);
    right.load = clamp(right.load + transfer, 0, ceiling);
  }

  private addForceAtPoint(force: THREE.Vector3, point: THREE.Vector3): void {
    _rapierVec.x = force.x;
    _rapierVec.y = force.y;
    _rapierVec.z = force.z;
    this.body.addForceAtPoint(_rapierVec, point, true);
  }
}

function rpmFor(wheelOmega: number, ratio: number): number {
  return Math.abs(wheelOmega) * ratio * (60 / (2 * Math.PI));
}


/** 0 = FWD, 0.5 = AWD, 1 = RWD. Returns this wheel's share of engine force. */
function driveShare(wheel: WheelState, split: number): number {
  return (wheel.isFront ? 1 - split : split) / 2;
}

function torqueFactor(rpm: number): number {
  if (rpm <= TORQUE_RPM[0]) return TORQUE_FACTOR[0];
  for (let i = 1; i < TORQUE_RPM.length; i++) {
    if (rpm <= TORQUE_RPM[i]) {
      const k = (rpm - TORQUE_RPM[i - 1]) / (TORQUE_RPM[i] - TORQUE_RPM[i - 1]);
      return TORQUE_FACTOR[i - 1] + (TORQUE_FACTOR[i] - TORQUE_FACTOR[i - 1]) * k;
    }
  }
  return TORQUE_FACTOR[TORQUE_FACTOR.length - 1];
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

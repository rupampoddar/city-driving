import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { Tuning } from "./tuning";
import type { InputState } from "./input";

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

export const WHEEL_RADIUS = 0.34;
export const WHEEL_WIDTH = 0.24;
// Slightly narrower than the track, so the wheels are the outermost thing on the
// car and the collider roughly matches what the player sees.
export const CHASSIS_HALF = new THREE.Vector3(0.8, 0.45, 2.08);
export const HALF_WHEELBASE = 1.36;
export const HALF_TRACK = 0.79;

export const ATTACH_Y = 0.02; // suspension mount height in body space
export const MAX_DROOP = 0.18; // how far a wheel hangs below rest when airborne

// Past this much travel the spring stiffens sharply, so landings and the loop
// load the tyres instead of slamming the floor into the road.
const BUMP_STOP_AT = 0.24;
const BUMP_STOP_RATE = 160_000;

const PEDAL_SECONDS = 0.45;

const GEARS = [3.42, 2.11, 1.48, 1.13, 0.89, 0.72];
const REVERSE_RATIO = 3.4;
const FINAL_DRIVE = 3.7;
const DRIVETRAIN_EFFICIENCY = 0.92;
const IDLE_RPM = 900;
const REDLINE_RPM = 7200;
const SHIFT_UP_RPM = 6750;
const SHIFT_DOWN_RPM = 2950;
const SHIFT_COOLDOWN = 0.32;

// Normalised torque curve.
const TORQUE_RPM = [900, 2000, 3200, 4400, 5200, 6200, 7200];
const TORQUE_FACTOR = [0.55, 0.78, 0.93, 1.0, 0.98, 0.88, 0.7];

const WHEEL_INERTIA = 1.2; // kg·m², drives the cosmetic spin/lock model only
const REF_LOAD = 3200; // N, the load at which µ is unscaled
const ROLLING_RESISTANCE = 0.015; // fraction of vertical load
const SLIP_REFERENCE = 9; // m/s of slip that reads as "fully sliding"

export interface WheelState {
  readonly index: number;
  readonly isFront: boolean;
  readonly local: THREE.Vector3;
  /** World position of the wheel centre, for rendering. */
  readonly center: THREE.Vector3;
  readonly contactPoint: THREE.Vector3;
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
const _lastLinvel = new THREE.Vector3();
const _rapierVec = { x: 0, y: 0, z: 0 };
const _rapierInertia = { x: 0, y: 0, z: 0 };

export class Vehicle {
  readonly body: RAPIER.RigidBody;
  readonly wheels: WheelState[] = [];
  readonly telemetry: VehicleTelemetry = {
    speed: 0,
    rpm: IDLE_RPM,
    gear: 1,
    gLat: 0,
    gLong: 0,
    sideslip: 0,
    steerAngle: 0,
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

  private readonly world: RAPIER.World;
  private readonly collider: RAPIER.Collider;
  private readonly ray: RAPIER.Ray;
  /** Wheels roll on the world and on other cars, never up onto loose props. */
  private readonly wheelFilter: number;

  private yawInertia = 1;
  private pedal = 0;
  private airSeconds = 0;
  private steerAngle = 0;
  private shiftTimer = 0;
  /** Brake pedal latched into reverse; stays latched while the pedal is held. */
  private reversing = false;
  private tuning: Tuning;

  constructor(
    rapier: typeof RAPIER,
    world: RAPIER.World,
    tuning: Tuning,
    spawn: THREE.Vector3,
    ignoreGroups = 0,
  ) {
    this.world = world;
    this.wheelFilter = rapier.QueryFilterFlags.EXCLUDE_DYNAMIC;
    this.tuning = tuning;

    const bodyDesc = rapier.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setLinearDamping(0)
      .setAngularDamping(0.3)
      .setCanSleep(false)
      // Soft CCD is far cheaper than full CCD and enough to stop a 60 m/s car
      // from stepping through a wall between substeps.
      .setSoftCcdPrediction(2);
    this.body = world.createRigidBody(bodyDesc);

    // Density 0: mass, centre of mass and inertia all come from tuning, so CoM
    // height is a slider rather than a side effect of the collider's shape.
    const colliderDesc = rapier.ColliderDesc.convexHull(chassisHull())!
      .setDensity(0)
      // Slippery whatever it touches: a belly scrape on a ramp or a brush along a
      // wall should slide, not grab one corner and spin the car.
      .setFriction(0.1)
      .setFrictionCombineRule(rapier.CoefficientCombineRule.Min)
      .setRestitution(0.08)
      .setCollisionGroups((0x0001 << 16) | (0xffff & ~ignoreGroups));
    this.collider = world.createCollider(colliderDesc, this.body);

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const sideSign = i % 2 === 0 ? -1 : 1;
      this.wheels.push({
        index: i,
        isFront,
        local: new THREE.Vector3(
          sideSign * HALF_TRACK,
          ATTACH_Y,
          isFront ? -HALF_WHEELBASE : HALF_WHEELBASE,
        ),
        center: new THREE.Vector3(),
        contactPoint: new THREE.Vector3(),
        normal: new THREE.Vector3(0, 1, 0),
        contact: false,
        compression: 0,
        load: 0,
        steer: 0,
        spin: 0,
        droop: tuning.restLength,
        slipRatio: 0,
        lateralSlip: 0,
        slipOmega: 0,
      });
    }

    this.ray = new rapier.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this.applyMassProperties();
    this.syncTransform(true);
  }

  /** Re-derives mass, CoM and inertia. Call after mass or CoM height changes. */
  applyMassProperties(): void {
    const m = this.tuning.mass;
    const w = CHASSIS_HALF.x * 2;
    const h = CHASSIS_HALF.y * 2;
    const l = CHASSIS_HALF.z * 2;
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

  setTuning(tuning: Tuning): void {
    this.tuning = tuning;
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
    _lastLinvel.set(0, 0, 0);
    for (const wheel of this.wheels) {
      wheel.slipOmega = 0;
      wheel.slipRatio = 0;
      wheel.spin = 0;
      wheel.steer = 0;
    }
    this.syncTransform(true);
  }

  /** One fixed physics step. Applies all forces; the caller steps the world. */
  update(input: InputState, dt: number): void {
    const t = this.tuning;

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
    _lastLinvel.copy(_linvel);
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
    const { driveForce, rpm, gear } = this.updateDrivetrain(drive.throttle, forwardSpeed, dt);

    // --- Suspension --------------------------------------------------------
    // Spring travel ends at `springReach`; the ray is cast further so a wheel
    // just past full droop still rests on the ground instead of rendering
    // through it. Such a hit carries no load — the spring cannot pull.
    const springReach = t.restLength + WHEEL_RADIUS;
    const rayLength = springReach + MAX_DROOP;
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

      if (!hit || hit.timeOfImpact > springReach) {
        wheel.contact = false;
        wheel.compression = 0;
        wheel.load = 0;
        wheel.lateralSlip = 0;
        wheel.droop = hit ? hit.timeOfImpact - WHEEL_RADIUS : rayLength - WHEEL_RADIUS;
        wheel.center.copy(_attach).addScaledVector(_down, wheel.droop);
        wheel.slipOmega *= Math.exp(-dt / 0.8);
        wheel.slipRatio *= 0.9;
        wheel.spin += (forwardSpeed / WHEEL_RADIUS) * dt;
        continue;
      }

      wheelsOnGround++;
      wheel.contact = true;
      const distance = hit.timeOfImpact;
      wheel.compression = springReach - distance;
      wheel.center.copy(_attach).addScaledVector(_down, distance - WHEEL_RADIUS);
      wheel.contactPoint.copy(_attach).addScaledVector(_down, distance);
      wheel.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);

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
          BUMP_STOP_RATE * Math.max(0, wheel.compression - BUMP_STOP_AT) +
          damper * suspensionVel,
        0,
        t.mass * 40,
      );
    }

    this.applyAntiRoll(0, 1, t.antiRollFront);
    this.applyAntiRoll(2, 3, t.antiRollRear);

    // --- Tyres -------------------------------------------------------------
    let worstSlip = 0;
    for (const wheel of this.wheels) {
      if (!wheel.contact) continue;

      _arm.copy(wheel.contactPoint).sub(_com);
      _pointVel.copy(_angvel).cross(_arm).add(_linvel);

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
      const loadRatio = wheel.load / REF_LOAD;
      const mu =
        (wheel.isFront ? t.gripFront : t.gripRear) *
        clamp(1 - t.loadSensitivity * (loadRatio - 1), 0.35, 1.6) *
        (handbrakeActive ? t.handbrakeGrip : 1);
      const gripLimit = mu * wheel.load;

      // Lateral: the force that would cancel sideways slip this step, softened.
      const cornerMass = Math.max(wheel.load / 9.81, 40);
      let latForce = (-vLat * cornerMass * t.latGain) / dt;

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
      const unmetTorque = ((demandedLong - longForce) * WHEEL_RADIUS) / WHEEL_INERTIA;
      wheel.slipOmega += unmetTorque * dt;
      wheel.slipOmega *= Math.exp(-dt / 0.28);
      wheel.slipOmega = clamp(wheel.slipOmega, -Math.abs(vFwd) / WHEEL_RADIUS - 1, 220);
      wheel.spin += (vFwd / WHEEL_RADIUS + wheel.slipOmega) * dt;

      const longSlip = Math.abs(wheel.slipOmega) * WHEEL_RADIUS;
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
      const asked = (-forwardSpeed * Math.tan(this.steerAngle)) / (HALF_WHEELBASE * 2);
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
    tel.throttle = drive.throttle;
    tel.brake = drive.brake;
    tel.slip = worstSlip;
    tel.sideslip = speed > 1 ? Math.atan2(lateralSpeed, Math.abs(forwardSpeed)) : 0;
    // Acceleration from the velocity delta, low-passed so the readout is legible.
    _accel.copy(_linvel).sub(_lastLinvel).multiplyScalar(1 / dt);
    tel.gLat = tel.gLat * 0.85 + (_accel.dot(_right) / 9.81) * 0.15;
    tel.gLong = tel.gLong * 0.85 + (_accel.dot(_fwd) / 9.81) * 0.15;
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
    const holds = Math.atan((HALF_WHEELBASE * 2 * t.corneringG * bite * 9.81) / v2);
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
  ): { driveForce: number; rpm: number; gear: number } {
    const t = this.tuning;
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    // Wheel speed including slip, so wheelspin revs the engine.
    let wheelOmega = 0;
    let driven = 0;
    for (const wheel of this.wheels) {
      if (driveShare(wheel, t.driveSplit) <= 0) continue;
      driven++;
      wheelOmega += forwardSpeed / WHEEL_RADIUS + wheel.slipOmega;
    }
    wheelOmega = driven > 0 ? wheelOmega / driven : forwardSpeed / WHEEL_RADIUS;

    let gear = this.telemetry.gear;
    if (throttle < 0) {
      gear = -1;
    } else {
      if (gear === -1) gear = 1;
      const rpmNow = rpmFor(wheelOmega, GEARS[gear - 1]);
      if (this.shiftTimer === 0) {
        if (rpmNow > SHIFT_UP_RPM && gear < GEARS.length) {
          gear++;
          this.shiftTimer = SHIFT_COOLDOWN;
        } else if (rpmNow < SHIFT_DOWN_RPM && gear > 1) {
          gear--;
          this.shiftTimer = SHIFT_COOLDOWN;
        }
      }
    }

    const ratio = gear === -1 ? REVERSE_RATIO : GEARS[gear - 1];
    const rawRpm = rpmFor(wheelOmega, ratio);
    const rpm = clamp(rawRpm, IDLE_RPM, REDLINE_RPM);

    // A rev limiter and a brief torque cut on shifts both read as "mechanical".
    const limiter = rawRpm > REDLINE_RPM ? 0 : 1;
    const shifting = this.shiftTimer > SHIFT_COOLDOWN * 0.55 ? 0.15 : 1;
    const torque = t.peakTorque * torqueFactor(rpm) * Math.abs(throttle) * limiter * shifting;
    // Engine braking: off-throttle, the drivetrain drags against motion in
    // proportion to engine speed, so the car settles after lifting off
    // instead of coasting to the horizon.
    const engineBrake =
      throttle === 0 && forwardSpeed !== 0
        ? -Math.sign(forwardSpeed) * t.engineBrake * (rawRpm / REDLINE_RPM)
        : 0;
    const driveForce =
      (Math.sign(throttle) * torque * ratio * FINAL_DRIVE * DRIVETRAIN_EFFICIENCY) / WHEEL_RADIUS +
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
      if (this.reversing) throttle = -input.brake * 0.55;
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

/**
 * Collision shape: a box with the floor raised at both ends. A square nose digs
 * into the foot of every ramp; an angled one rides up it.
 */
function chassisHull(): Float32Array {
  const { x, y, z } = CHASSIS_HALF;
  const profile: [number, number][] = [
    [-z, -0.02], [-z, 0.2], [-1.2, y], [1.6, y], [z, 0.3], [z, -0.02], [1.25, -0.27], [-1.25, -0.27],
  ];
  return new Float32Array(profile.flatMap(([pz, py]) => [-x, py, pz, x, py, pz]));
}

function rpmFor(wheelOmega: number, ratio: number): number {
  return Math.abs(wheelOmega) * ratio * FINAL_DRIVE * (60 / (2 * Math.PI));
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

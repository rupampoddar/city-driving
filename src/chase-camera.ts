import * as THREE from "three";
import { FIRST_CAR, type CameraRig } from "./cars";
import { VIEW_DISTANCE } from "./city/geometry";
import type { VehicleTelemetry } from "./vehicle";

/**
 * Chase camera.
 *
 * The important detail is that the camera's yaw follows the car's *velocity*
 * rather than its heading once moving. That is what lets you see the car sideways
 * during a slide instead of staring at its boot — and being able to see the slide
 * is most of what makes a slide feel good.
 *
 * Yaw here uses the same convention as the car: forward is (sin y, 0, -cos y).
 */

export type CameraMode = "chase" | "seat" | "hood" | "side";
const MODES: CameraMode[] = ["chase", "seat", "hood", "side"];

const BASE_FOV = 62;
const MAX_FOV = 70;
/** Close enough to see the dashboard; anything further out keeps the depth buffer sharp. */
const NEAR = 0.35;
const NEAR_INSIDE = 0.12;
/** Share of the camera's lag at speed that is made up for. The rest is the car pulling away. */
const KEEP_UP = 0.8;

const _desired = new THREE.Vector3();
const _offset = new THREE.Vector3();
const _glance = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const _lookAt = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _flatVelocity = new THREE.Vector3();
const _pivot = new THREE.Vector3();

export class ChaseCamera {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = "chase";
  /** Where to sit for the car being driven: a bus needs more room than a sofa. */
  rig: CameraRig = FIRST_CAR.camera;

  /** Returns how much of the way from the car to the camera is unobstructed, 0..1. */
  sightline: (from: THREE.Vector3, to: THREE.Vector3) => number = () => 1;

  private shake = 0;
  /** How far the driver looks into the corner, radians. */
  private glance = 0;
  /** Eased camera position before any pull-in for obstacles. */
  private readonly eased = new THREE.Vector3();
  private readonly smoothedTarget = new THREE.Vector3();
  /** Where the car was last frame. */
  private readonly last = new THREE.Vector3();
  private yaw = 0;
  private initialised = false;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, aspect, NEAR, VIEW_DISTANCE);
  }

  shift(dx: number, dz: number): void {
    this.camera.position.x += dx;
    this.camera.position.z += dz;
    this.eased.x += dx;
    this.eased.z += dz;
    this.smoothedTarget.x += dx;
    this.smoothedTarget.z += dz;
    this.last.x += dx;
    this.last.z += dz;
  }

  /** Kick from an impact, 0..1. */
  jolt(amount: number): void {
    this.shake = Math.max(this.shake, amount);
  }

  /** Jump behind the car instead of sweeping across the map. */
  snap(): void {
    this.initialised = false;
  }

  cycleMode(): CameraMode {
    this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length];
    this.initialised = false;
    return this.mode;
  }

  update(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    velocity: THREE.Vector3,
    telemetry: VehicleTelemetry,
    dt: number,
  ): void {
    const near = this.mode === "seat" ? NEAR_INSIDE : NEAR;
    if (this.camera.near !== near) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }

    if (this.mode === "seat") {
      this.glance += (telemetry.steerAngle * 0.35 - this.glance) * smoothing(5, dt);
      this.camera.quaternion.copy(quaternion).multiply(_glance.setFromAxisAngle(UP, -this.glance));
      this.camera.position.copy(position).add(_offset.set(...this.rig.seat).applyQuaternion(quaternion));
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.06;
      this.shake *= Math.exp(-dt * 9);
      this.setSpeedFov(telemetry.speed * 0.5);
      return;
    }

    // Three.js cameras already look down -Z, which is also the car's forward, so
    // bolting the camera to the chassis rotation just works.
    if (this.mode === "hood") {
      _offset.set(0, ...this.rig.hood).applyQuaternion(quaternion);
      this.camera.position.copy(position).add(_offset);
      this.camera.quaternion.copy(quaternion);
      this.setSpeedFov(telemetry.speed);
      return;
    }

    _fwd.set(0, 0, -1).applyQuaternion(quaternion).setY(0);
    const headingYaw = Math.atan2(_fwd.x, -_fwd.z);

    // A fixed side-on view, useful for reading body roll and slide angle while
    // tuning suspension. Follows heading only — rolling the camera with the car
    // would hide the very thing it exists to show.
    if (this.mode === "side") {
      const away = this.rig.distance + 2.3;
      _offset.set(Math.cos(headingYaw) * away, this.rig.height + 0.65, Math.sin(headingYaw) * away);
      this.camera.position.copy(position).add(_offset);
      this.camera.lookAt(_lookAt.copy(position).setY(position.y + 0.5));
      this.setSpeedFov(0);
      return;
    }

    _flatVelocity.copy(velocity).setY(0);
    const planarSpeed = _flatVelocity.length();

    // Below walking pace the velocity direction is noise, so fall back to heading.
    const targetYaw =
      planarSpeed > 2.5 ? Math.atan2(_flatVelocity.x, -_flatVelocity.z) : headingYaw;

    if (!this.initialised) {
      this.yaw = targetYaw;
      this.smoothedTarget.copy(position);
      this.last.copy(position);
      this.eased
        .copy(position)
        .add(_offset.set(-Math.sin(targetYaw), 0, Math.cos(targetYaw)).multiplyScalar(this.rig.distance))
        .setY(position.y + this.rig.height);
      this.initialised = true;
    } else {
      // Faster = tighter, so the camera does not lag behind at speed.
      const responsiveness = THREE.MathUtils.lerp(2.6, 6.5, clamp01(planarSpeed / 45));
      this.yaw += wrapAngle(targetYaw - this.yaw) * smoothing(responsiveness, dt);
    }

    // Pull back and rise slightly with speed; both read as acceleration.
    const speedFactor = clamp01(telemetry.speed / 60);
    const distance = this.rig.distance + speedFactor;
    const height = this.rig.height + speedFactor * 0.35;

    _offset.set(-Math.sin(this.yaw) * distance, height, Math.cos(this.yaw) * distance);
    _desired.copy(position).add(_offset);

    this.smoothedTarget.lerp(position, smoothing(9, dt));
    this.eased.x += (position.x - this.last.x) * KEEP_UP;
    this.eased.z += (position.z - this.last.z) * KEEP_UP;
    this.last.copy(position);
    this.eased.lerp(_desired, smoothing(7.5, dt));
    this.camera.position.copy(this.eased);

    // Look slightly ahead of the car so corner entry is visible before it arrives.
    _lookAt.copy(this.smoothedTarget).setY(this.smoothedTarget.y + this.rig.look);
    _lookAt.addScaledVector(_flatVelocity, 0.12);

    // Buildings: pull in along the line of sight, without disturbing the
    // smoothed position the camera eases back out to.
    _pivot.copy(position).setY(position.y + this.rig.look + 0.1);
    const clear = this.sightline(_pivot, this.eased);
    if (clear < 1) this.camera.position.lerpVectors(_pivot, this.eased, Math.max(clear, 0.18));

    if (this.shake > 0.005) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake * 0.5;
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.5;
      this.shake *= Math.exp(-dt * 9);
    }
    this.camera.lookAt(_lookAt);

    this.setSpeedFov(telemetry.speed);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  private setSpeedFov(speed: number): void {
    const fov = THREE.MathUtils.lerp(BASE_FOV, MAX_FOV, clamp01(speed / 70));
    if (Math.abs(fov - this.camera.fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }
}

/** Frame-rate independent exponential smoothing factor. */
function smoothing(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt);
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

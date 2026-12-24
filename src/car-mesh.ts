import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { paint } from "./car-models";
import { restingDroop, type CarId, type CarSpec } from "./cars";
import type { WheelState } from "./vehicle";

/**
 * Draws one car: its body, four wheels and a blob shadow.
 *
 * Instead of a shadow map, one textured quad is placed at the average wheel
 * contact point and oriented to the average contact normal. The raycast vehicle
 * already computed both, so the shadow costs one draw call and nothing on the CPU.
 */

const _steerQuat = new THREE.Quaternion();
const _spinQuat = new THREE.Quaternion();
const _avgNormal = new THREE.Vector3();
const _avgPoint = new THREE.Vector3();
const _shadowFwd = new THREE.Vector3();
const _shadowRight = new THREE.Vector3();
const _shadowBack = new THREE.Vector3();
const _shadowBasis = new THREE.Matrix4();
const _attach = new THREE.Vector3();
const _down = new THREE.Vector3();
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

const GHOST_COLOR = 0x8ea4b8;
let blobTexture: THREE.Texture | null = null;

/** Primary body-paint hexes from `car-models.ts` so repainting leaves glass, trim and stripes crisp. */
const BODY_PAINTS: Record<CarId, readonly number[]> = {
  hatchback: [0xd9472b],
  muscle: [0x1f55b5],
  offroader: [0xcfa650],
  bus: [0xdd6b27],
  sofa: [0x2b8a86, 0x37a39c],
};

const _c0 = new THREE.Color();
const _c1 = new THREE.Color();

export class CarMesh {
  readonly root = new THREE.Group();
  readonly shadow: THREE.Mesh;
  paintColor: number | null = null;
  private readonly chassis = new THREE.Group();
  private readonly bodyGeometry: THREE.BufferGeometry;
  private readonly baseColors: Float32Array | null;
  private readonly paintMask: Uint8Array | null;
  private readonly wheelMeshes: THREE.Mesh[] = [];
  /** Wheel centres re-derived from the interpolated chassis, not the physics one. */
  private readonly wheelCenters: THREE.Vector3[] = [];
  private readonly brakeLights: THREE.MeshBasicMaterial;
  private readonly wheelRadius: number;

  /** A ghost is a see-through copy in one pale colour, so it never reads as a real car. */
  constructor(spec: CarSpec, ghost = false) {
    const model = spec.build();
    this.bodyGeometry = model.body;
    const material = ghost
      ? new THREE.MeshLambertMaterial({ color: GHOST_COLOR, flatShading: true, transparent: true, opacity: 0.45 })
      : new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.brakeLights = new THREE.MeshBasicMaterial({ color: 0x3d0a06 });
    this.chassis.add(new THREE.Mesh(model.body, material));
    if (!ghost) {
      const colorAttr = model.body.getAttribute("color") as THREE.BufferAttribute;
      this.baseColors = Float32Array.from(colorAttr.array as Float32Array);
      const targets = BODY_PAINTS[spec.id].map((hex) => new THREE.Color(hex));
      const mask = new Uint8Array(colorAttr.count);
      for (let i = 0; i < colorAttr.count; i++) {
        const r = this.baseColors[i * 3];
        const g = this.baseColors[i * 3 + 1];
        const b = this.baseColors[i * 3 + 2];
        for (let t = 0; t < targets.length; t++) {
          const c = targets[t];
          if (Math.abs(r - c.r) < 0.02 && Math.abs(g - c.g) < 0.02 && Math.abs(b - c.b) < 0.02) {
            mask[i] = t + 1;
            break;
          }
        }
      }
      this.paintMask = mask;
      this.chassis.add(
        new THREE.Mesh(model.head, new THREE.MeshBasicMaterial({ vertexColors: true })),
        new THREE.Mesh(model.tail, this.brakeLights),
      );
    } else {
      this.baseColors = null;
      this.paintMask = null;
    }
    this.root.add(this.chassis);

    const { wheelRadius, wheelWidth } = spec.shape;
    this.wheelRadius = wheelRadius;
    // Cylinder's axis is +Y by default; roll it onto +X so it becomes a wheel. Two
    // crossed bars act as spokes, so its rotation is actually visible.
    const bar = wheelRadius * 0.3;
    const wheelGeometry = mergeGeometries([
      paint(new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 14).rotateZ(Math.PI / 2), 0x1b1e23),
      paint(new THREE.BoxGeometry(wheelWidth + 0.02, bar, bar), model.hub),
      paint(new THREE.BoxGeometry(wheelWidth + 0.02, bar, bar).rotateX(Math.PI / 4), model.hub),
    ]);
    for (let i = 0; i < 4; i++) {
      const wheel = new THREE.Mesh(wheelGeometry, material);
      this.wheelMeshes.push(wheel);
      this.wheelCenters.push(new THREE.Vector3());
      this.root.add(wheel);
    }

    blobTexture ??= makeBlobTexture();
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(...spec.shadow).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: blobTexture, transparent: true, depthWrite: false, opacity: 0.5 }),
    );
    this.shadow.renderOrder = -1;
    this.shadow.visible = !ghost;
    this.root.add(this.shadow);
  }

  /**
   * `position`/`quaternion` are the render-interpolated chassis transform.
   *
   * Wheel positions are re-derived from that interpolated transform rather than
   * copied from `wheel.center`, which lives in physics space — at 200 km/h the
   * two are up to a metre apart between fixed steps. `wheel.droop` is the
   * physics-side mount-to-centre distance, valid for contact, droop and
   * beyond-droop rest.
   */
  update(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    wheels: readonly WheelState[],
    braking: boolean,
  ): void {
    this.chassis.position.copy(position);
    this.chassis.quaternion.copy(quaternion);
    _down.set(0, -1, 0).applyQuaternion(quaternion);

    for (let i = 0; i < wheels.length; i++) {
      const wheel = wheels[i];
      const mesh = this.wheelMeshes[i];
      const drop = wheel.droop;

      _attach.copy(wheel.local).applyQuaternion(quaternion).add(position);
      this.wheelCenters[i].copy(_attach).addScaledVector(_down, drop);

      mesh.position.copy(this.wheelCenters[i]);
      // Negated: the physics tyre frame builds wheel-forward as
      // (sin(steer), 0, -cos(steer)), which is a rotation by -steer about +Y.
      _steerQuat.setFromAxisAngle(Y_AXIS, -wheel.steer);
      // Negative: rolling forward (-Z) is a negative rotation about +X.
      _spinQuat.setFromAxisAngle(X_AXIS, -wheel.spin);
      mesh.quaternion.copy(quaternion).multiply(_steerQuat).multiply(_spinQuat);
    }

    this.brakeLights.color.setHex(braking ? 0xff3b2f : 0x3d0a06);
    this.updateShadow(position, quaternion, wheels);
  }

  /** Applies a fresh body-paint coat while preserving glass, trim, stripes and wheels. */
  repaint(hex: number): void {
    if (!this.baseColors || !this.paintMask) return;
    const attr = this.bodyGeometry.getAttribute("color") as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    _c0.setHex(hex);
    _c1.copy(_c0).offsetHSL(0, -0.04, 0.08);
    for (let i = 0; i < this.paintMask.length; i++) {
      const m = this.paintMask[i];
      if (m === 0) continue;
      const c = m === 1 ? _c0 : _c1;
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    attr.needsUpdate = true;
    this.paintColor = hex;
  }

  private updateShadow(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    wheels: readonly WheelState[],
  ): void {
    _avgPoint.set(0, 0, 0);
    _avgNormal.set(0, 0, 0);
    let contacts = 0;
    for (const wheel of wheels) {
      if (!wheel.contact) continue;
      // Contact point derived from the interpolated wheel centre, so the shadow
      // never trails the car it belongs to.
      _avgPoint.addScaledVector(_down, this.wheelRadius).add(this.wheelCenters[wheel.index]);
      _avgNormal.add(wheel.normal);
      contacts++;
    }

    const material = this.shadow.material as THREE.MeshBasicMaterial;
    if (contacts === 0) {
      material.opacity = 0;
      return;
    }

    _avgPoint.multiplyScalar(1 / contacts);
    _avgNormal.multiplyScalar(1 / contacts).normalize();

    // Fade with ride height, which sells jumps and hard compressions.
    const height = position.y - _avgPoint.y;
    material.opacity = THREE.MathUtils.clamp(0.55 - height * 0.22, 0, 0.55);

    this.shadow.position.copy(_avgPoint).addScaledVector(_avgNormal, 0.02);

    // Build the orientation from an explicit basis: the quad's local +Y is its
    // normal (the geometry was laid flat) and its local +Z runs along the car.
    // Deriving it from the ground normal rather than the chassis rotation keeps
    // the blob flat on the ground while the body rolls and pitches above it.
    _shadowFwd.set(0, 0, -1).applyQuaternion(quaternion);
    _shadowFwd.addScaledVector(_avgNormal, -_shadowFwd.dot(_avgNormal)).normalize();
    _shadowRight.copy(_shadowFwd).cross(_avgNormal).normalize();
    _shadowBack.copy(_shadowFwd).negate();
    _shadowBasis.makeBasis(_shadowRight, _avgNormal, _shadowBack);
    this.shadow.quaternion.setFromRotationMatrix(_shadowBasis);
  }
}

/** Wheels of a car standing still, for cars nobody is driving. */
export function parkedWheels(spec: CarSpec): WheelState[] {
  const { halfTrack, halfWheelbase, attachY } = spec.shape;
  return [0, 1, 2, 3].map((i) => ({
    index: i,
    isFront: i < 2,
    local: new THREE.Vector3(i % 2 === 0 ? -halfTrack : halfTrack, attachY, i < 2 ? -halfWheelbase : halfWheelbase),
    center: new THREE.Vector3(),
    contactPoint: new THREE.Vector3(),
    groundVel: new THREE.Vector3(),
    normal: new THREE.Vector3(0, 1, 0),
    contact: true,
    compression: 0,
    load: 0,
    steer: 0,
    spin: 0,
    droop: restingDroop(spec),
    slipRatio: 0,
    lateralSlip: 0,
    slipOmega: 0,
  }));
}

function makeBlobTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(0,0,0,1)");
  gradient.addColorStop(0.55, "rgba(0,0,0,0.7)");
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

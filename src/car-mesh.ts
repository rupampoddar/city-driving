import * as THREE from "three";
import { WHEEL_RADIUS, WHEEL_WIDTH, type WheelState } from "./vehicle";

/**
 * Low-poly car built from boxes and cylinders, plus a blob shadow.
 *
 * The blob shadow is the technique from the plan: instead of a shadow map, one
 * textured quad is placed at the average wheel contact point and oriented to the
 * average contact normal. The raycast vehicle already computed both, so the
 * shadow costs one draw call and nothing on the CPU.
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

export class CarMesh {
  readonly group = new THREE.Group();
  readonly shadow: THREE.Mesh;
  private readonly wheelMeshes: THREE.Mesh[] = [];
  /** Wheel centres re-derived from the interpolated chassis, not the physics one. */
  private readonly wheelCenters: THREE.Vector3[] = [];
  private readonly brakeLights: THREE.MeshBasicMaterial;

  constructor() {
    const bodyMaterial = new THREE.MeshLambertMaterial({ color: 0xd9532c, flatShading: true });
    const trimMaterial = new THREE.MeshLambertMaterial({ color: 0x2b2f36, flatShading: true });
    const glassMaterial = new THREE.MeshLambertMaterial({ color: 0x18324a, flatShading: true });

    // At static ride height the wheel centres sit at body-space y ≈ -0.33 and the
    // wheels reach out to x = ±0.91. The body is deliberately narrower and higher
    // than that, so the wheels are visibly proud of it — a car whose bodywork
    // swallows its wheels reads as a brick, and you lose all sense of suspension.
    const hull = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.5, 4.1), bodyMaterial);
    hull.position.y = -0.05;

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.44, 1.85), glassMaterial);
    cabin.position.set(0, 0.42, 0.15);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.08, 1.45), bodyMaterial);
    roof.position.set(0, 0.66, 0.22);

    // A visible nose makes the car's heading readable in a chase camera.
    const nose = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.2, 0.45), trimMaterial);
    nose.position.set(0, -0.02, -2.0);

    const splitter = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.07, 0.28), trimMaterial);
    splitter.position.set(0, -0.28, -2.06);

    const wing = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.06, 0.3), trimMaterial);
    wing.position.set(0, 0.44, 1.95);

    this.brakeLights = new THREE.MeshBasicMaterial({ color: 0x3d0a06 });
    const tail = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.14, 0.07), this.brakeLights);
    tail.position.set(0, 0.02, 2.08);

    this.group.add(hull, cabin, roof, nose, splitter, wing, tail);

    // Cylinder's axis is +Y by default; roll it onto +X so it becomes a wheel.
    const wheelGeometry = new THREE.CylinderGeometry(
      WHEEL_RADIUS,
      WHEEL_RADIUS,
      WHEEL_WIDTH,
      14,
    ).rotateZ(Math.PI / 2);
    const wheelMaterial = new THREE.MeshLambertMaterial({ color: 0x1b1e23, flatShading: true });
    const hubGeometry = new THREE.BoxGeometry(WHEEL_WIDTH + 0.02, 0.1, 0.1);
    const hubMaterial = new THREE.MeshLambertMaterial({ color: 0xb9c2cc, flatShading: true });

    for (let i = 0; i < 4; i++) {
      const wheel = new THREE.Mesh(wheelGeometry, wheelMaterial);
      // Two crossed bars act as spokes, so wheel rotation is actually visible.
      const spokeA = new THREE.Mesh(hubGeometry, hubMaterial);
      const spokeB = new THREE.Mesh(hubGeometry, hubMaterial);
      spokeB.rotation.x = Math.PI / 2;
      wheel.add(spokeA, spokeB);
      this.wheelMeshes.push(wheel);
      this.wheelCenters.push(new THREE.Vector3());
    }

    const shadowTexture = makeBlobTexture();
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.9, 5.2).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        map: shadowTexture,
        transparent: true,
        depthWrite: false,
        opacity: 0.5,
      }),
    );
    this.shadow.renderOrder = -1;
  }

  addTo(parent: THREE.Object3D): void {
    parent.add(this.group, this.shadow);
    for (const wheel of this.wheelMeshes) parent.add(wheel);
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
    wheels: WheelState[],
    braking: boolean,
  ): void {
    this.group.position.copy(position);
    this.group.quaternion.copy(quaternion);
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

  private updateShadow(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    wheels: WheelState[],
  ): void {
    _avgPoint.set(0, 0, 0);
    _avgNormal.set(0, 0, 0);
    let contacts = 0;
    for (const wheel of wheels) {
      if (!wheel.contact) continue;
      // Contact point derived from the interpolated wheel centre, so the shadow
      // never trails the car it belongs to.
      _avgPoint.addScaledVector(_down, WHEEL_RADIUS).add(this.wheelCenters[wheel.index]);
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

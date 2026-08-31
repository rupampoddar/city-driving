import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { buildStructures } from "./structures";

/**
 * The Phase 0 test pad. Every feature here exists to answer one question about
 * how the car feels:
 *
 *   grid ground + speed posts — is the sense of speed right?
 *   skidpad rings             — is steady-state cornering controllable at the limit?
 *   slalom cones              — does the car change direction crisply, and do
 *                               collisions read as solid? (the cones are real
 *                               rigid bodies, so you can scatter them)
 *   ramps                     — do landings settle, or does the suspension bounce?
 *   blocks                    — does hitting something feel like an impact?
 *   loop / wall of death      — does the body-frame suspension hold the car to
 *                               a surface when "down" stops meaning gravity?
 *
 * It is deliberately abstract. Art direction is Phase 2's problem; committing to
 * a look now would only make it harder to hear what the handling is telling you.
 */

const CONE_COUNT = 22;
// Big enough to actually reach top speed and still have room to stop: a car
// doing 250 km/h covers 700 m in ten seconds.
const GROUND_HALF = 1200;
const SKY_COLOR = new THREE.Color(0x9fc4e0);
const FOG_COLOR = new THREE.Color(0xbdd4e6);

const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);

export class Track {
  // Just above static ride height (rest length + wheel radius), so the car
  // settles onto its springs instead of dropping onto its floor pan.
  readonly spawn = new THREE.Vector3(0, 0.92, 20);
  private readonly coneMesh: THREE.InstancedMesh;
  private readonly coneBodies: RAPIER.RigidBody[] = [];
  private readonly coneSpawns: THREE.Vector3[] = [];

  constructor(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World) {
    scene.background = SKY_COLOR;
    // Fog is doing double duty: it is the mood, and in Phase 2 it will be what
    // hides the streaming boundary. Better to design with it on from the start.
    scene.fog = new THREE.Fog(FOG_COLOR, 90, 480);

    const hemisphere = new THREE.HemisphereLight(0xdcecff, 0x4a4f45, 1.15);
    const sun = new THREE.DirectionalLight(0xfff2dd, 1.5);
    sun.position.set(60, 100, 40);
    scene.add(hemisphere, sun);

    this.buildGround(scene, rapier, world);
    this.buildSkidpad(scene);
    this.buildSpeedPosts(scene);
    this.buildRamps(scene, rapier, world);
    this.buildBlocks(scene, rapier, world);
    buildStructures(scene, rapier, world);
    this.coneMesh = this.buildCones(scene, rapier, world);
    this.sync();
  }

  /** Pushes cone rigid-body transforms into the instanced mesh. */
  sync(): void {
    for (let i = 0; i < this.coneBodies.length; i++) {
      const body = this.coneBodies[i];
      const t = body.translation();
      const r = body.rotation();
      _position.set(t.x, t.y, t.z);
      _quaternion.set(r.x, r.y, r.z, r.w);
      _matrix.compose(_position, _quaternion, _scale);
      this.coneMesh.setMatrixAt(i, _matrix);
    }
    this.coneMesh.instanceMatrix.needsUpdate = true;
  }

  resetCones(): void {
    for (let i = 0; i < this.coneBodies.length; i++) {
      const body = this.coneBodies[i];
      const spawn = this.coneSpawns[i];
      body.setTranslation(spawn, true);
      body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    this.sync();
  }

  private buildGround(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World): void {
    const texture = makeGridTexture();
    texture.repeat.set(GROUND_HALF * 2 / 5, GROUND_HALF * 2 / 5); // one square = 5 m
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(GROUND_HALF * 2, GROUND_HALF * 2).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ map: texture }),
    );
    scene.add(ground);

    // A thick slab rather than a plane: thin colliders are what fast objects
    // tunnel through, and depth is free for a static body.
    const groundBody = world.createRigidBody(rapier.RigidBodyDesc.fixed().setTranslation(0, -2, 0));
    world.createCollider(
      rapier.ColliderDesc.cuboid(GROUND_HALF, 2, GROUND_HALF).setFriction(1),
      groundBody,
    );
  }

  private buildSkidpad(scene: THREE.Scene): void {
    const center = new THREE.Vector3(-95, 0, -70);
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    });
    for (const radius of [26, 42]) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(radius - 0.16, radius + 0.16, 96).rotateX(-Math.PI / 2),
        material,
      );
      ring.position.copy(center).setY(0.012);
      scene.add(ring);
    }
  }

  private buildSpeedPosts(scene: THREE.Scene): void {
    // Roadside verticals every 25 m. Peripheral motion is most of what sells
    // speed — without them a car at 200 km/h feels like it is barely moving.
    const geometry = new THREE.BoxGeometry(0.22, 2.4, 0.22);
    const material = new THREE.MeshLambertMaterial({ color: 0xf2f4f7, flatShading: true });
    const positions: THREE.Vector3[] = [];
    for (let z = 25; z >= -1150; z -= 25) {
      positions.push(new THREE.Vector3(-9.5, 1.2, z), new THREE.Vector3(9.5, 1.2, z));
    }

    const mesh = new THREE.InstancedMesh(geometry, material, positions.length);
    for (let i = 0; i < positions.length; i++) {
      _matrix.compose(positions[i], _quaternion.identity(), _scale);
      mesh.setMatrixAt(i, _matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    scene.add(mesh);
  }

  private buildRamps(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World): void {
    const material = new THREE.MeshLambertMaterial({ color: 0x8a6a4f, flatShading: true });
    const ramps = [
      { position: new THREE.Vector3(-40, 0, -110), length: 12, angle: 11 },
      { position: new THREE.Vector3(-40, 0, -190), length: 9, angle: 17 },
    ];

    for (const ramp of ramps) {
      const angle = THREE.MathUtils.degToRad(ramp.angle);
      const halfLength = ramp.length / 2;
      const thickness = 0.35;
      // Sit the ramp so its downhill lip meets the ground.
      const y = halfLength * Math.sin(angle);

      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(9, thickness * 2, ramp.length),
        material,
      );
      mesh.position.copy(ramp.position).setY(y);
      mesh.rotation.x = angle;
      scene.add(mesh);

      const body = world.createRigidBody(
        rapier.RigidBodyDesc.fixed()
          .setTranslation(ramp.position.x, y, ramp.position.z)
          .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle)),
      );
      world.createCollider(
        rapier.ColliderDesc.cuboid(4.5, thickness, halfLength).setFriction(1),
        body,
      );
    }
  }

  private buildBlocks(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World): void {
    const material = new THREE.MeshLambertMaterial({ color: 0x6d7581, flatShading: true });
    const blocks = [
      { position: new THREE.Vector3(46, 1.5, -300), size: new THREE.Vector3(6, 3, 6) },
      { position: new THREE.Vector3(56, 1.5, -312), size: new THREE.Vector3(6, 3, 6) },
      { position: new THREE.Vector3(38, 1.0, -318), size: new THREE.Vector3(14, 2, 2) },
    ];

    for (const block of blocks) {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(block.size.x, block.size.y, block.size.z),
        material,
      );
      mesh.position.copy(block.position);
      scene.add(mesh);

      const body = world.createRigidBody(
        rapier.RigidBodyDesc.fixed().setTranslation(
          block.position.x,
          block.position.y,
          block.position.z,
        ),
      );
      world.createCollider(
        rapier.ColliderDesc.cuboid(block.size.x / 2, block.size.y / 2, block.size.z / 2),
        body,
      );
    }
  }

  private buildCones(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
  ): THREE.InstancedMesh {
    const height = 0.75;
    const radius = 0.28;
    const geometry = new THREE.ConeGeometry(radius, height, 10);
    const material = new THREE.MeshLambertMaterial({ color: 0xff7a3d, flatShading: true });
    const mesh = new THREE.InstancedMesh(geometry, material, CONE_COUNT);
    mesh.frustumCulled = false;
    scene.add(mesh);

    for (let i = 0; i < CONE_COUNT; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const spawn = new THREE.Vector3(46 + side * 4.5, height / 2, -30 - i * 18);
      this.coneSpawns.push(spawn);

      const body = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(spawn.x, spawn.y, spawn.z)
          .setLinearDamping(0.4)
          .setAngularDamping(0.6),
      );
      // Light and low-friction, so clipping one scatters it instead of stopping
      // the car dead — which is the behaviour you want to feel while testing.
      world.createCollider(
        rapier.ColliderDesc.cylinder(height / 2, radius).setDensity(28).setFriction(0.35),
        body,
      );
      this.coneBodies.push(body);
    }

    return mesh;
  }
}

function makeGridTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#6f7a63";
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "#7d8870";
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

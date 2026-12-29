import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { CarMesh, parkedWheels } from "./car-mesh";
import { CARS, FIRST_CAR, carById, standingHeight, type CarId, type CarSpec } from "./cars";
import { districtAt, type District } from "./city/layout";

/**
 * Cars parked where you have to go looking. Until you take one it is a solid,
 * motionless prop; after that it is yours for good.
 *
 * SPOILERS: the hiding places are in this file. The game itself only ever says
 * which district a car is in.
 */

interface Spot {
  car: CarId;
  x: number;
  z: number;
  yaw: number;
  /** Paving height; ignored on the hill, where the ground is measured. */
  y: number;
}

const SPOTS: readonly Spot[] = [
  { car: "muscle", x: -344, z: -372.2, yaw: Math.PI / 2, y: 0.12 },
  { car: "offroader", x: 393, z: 167, yaw: -0.5, y: 0 },
  { car: "bus", x: -394, z: 259, yaw: 0, y: 0 },
  { car: "sofa", x: 281.6, z: -360, yaw: 0.14, y: 0.12 },
];

const STORAGE_KEY = "city-driving.cars.v1";
const PROPERTY_KEY = "city-driving.garage-property.v1";
const NOTICE = 7;
const GLINT_NEAR = 70;

interface Hidden {
  spec: CarSpec;
  district: District;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  yaw: number;
  mesh: CarMesh;
  glint: THREE.Sprite;
  collider: RAPIER.Collider;
}

/** Keeps street clutter from being placed inside a hidden car. */
export function clearOfHidingSpots(p: { x: number; z: number }): boolean {
  return SPOTS.every((s) => Math.hypot(s.x - p.x, s.z - p.z) > carById(s.car)!.shape.reach[1] + 1.4);
}

export class Garage {
  owned: CarSpec[];
  readonly last: CarSpec;
  hasBuilding: boolean;
  purchased: CarId[];
  private foundIds: Set<CarId>;

  constructor() {
    const saved = load();
    const prop = loadProperty();
    this.hasBuilding = prop.hasBuilding;
    this.purchased = prop.purchased;
    this.foundIds = new Set(
      saved.found.filter((id): id is CarId => SPOTS.some((s) => s.car === id)),
    );
    this.owned = this.buildOwned();
    this.last = this.owned.find((c) => c.id === saved.driving) ?? FIRST_CAR;
  }

  private buildOwned(): CarSpec[] {
    const bought = new Set<CarId>(this.purchased);
    return CARS.filter((c) => c === FIRST_CAR || this.foundIds.has(c.id) || bought.has(c.id));
  }

  owns(id: CarId): boolean {
    return this.owned.some((c) => c.id === id);
  }

  markFound(spec: CarSpec): void {
    this.foundIds.add(spec.id);
    this.owned = this.buildOwned();
  }

  buyBuilding(): void {
    this.hasBuilding = true;
    saveProperty(this.hasBuilding, this.purchased);
  }

  buyCar(spec: CarSpec): void {
    if (!this.purchased.includes(spec.id)) {
      this.purchased.push(spec.id);
      this.owned = this.buildOwned();
      saveProperty(this.hasBuilding, this.purchased);
    }
  }

  get foundHiddenCount(): number {
    return this.foundIds.size;
  }

  remember(driving: CarSpec): void {
    try {
      const found = [...this.foundIds];
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ found, driving: driving.id }));
    } catch {
      // Private mode: they will be hidden again next time.
    }
  }
}

export class HiddenCars {
  /** Everything you can drive, in switching order. */
  get owned(): CarSpec[] { return this.garage.owned; }
  /** How many hidden cars have been found so far. */
  get foundCount(): number { return this.garage.foundHiddenCount; }
  /** The hidden car you have pulled up to. */
  nearby: CarSpec | null = null;

  private hidden: Hidden[] = [];

  constructor(
    private readonly scene: THREE.Scene,
    rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
    heightAt: (x: number, z: number) => number,
    private readonly garage: Garage,
  ) {
    const anyLeft = SPOTS.some((s) => !this.garage.owns(s.car));
    const texture = anyLeft ? glintTexture() : undefined;
    for (const spot of SPOTS) {
      const spec = carById(spot.car)!;
      if (this.owned.includes(spec)) continue;

      // Sit it on the ground as it really is, slope and all.
      const { halfWheelbase: along, halfTrack: across } = spec.shape;
      const ground = (side: number, ahead: number): THREE.Vector3 => {
        const x = spot.x + Math.cos(spot.yaw) * side + Math.sin(spot.yaw) * ahead;
        const z = spot.z + Math.sin(spot.yaw) * side - Math.cos(spot.yaw) * ahead;
        return new THREE.Vector3(x, Math.max(spot.y, heightAt(x, z)), z);
      };
      const back = ground(0, -along).sub(ground(0, along)).normalize();
      const right = ground(across, 0).sub(ground(-across, 0)).normalize();
      const up = new THREE.Vector3().crossVectors(back, right).normalize();
      right.crossVectors(up, back).normalize();
      const quaternion = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, back));
      const corners = [ground(-across, along), ground(across, along), ground(-across, -along), ground(across, -along)];
      const position = new THREE.Vector3();
      for (const c of corners) position.addScaledVector(c, 0.25);
      position.addScaledVector(up, standingHeight(spec));

      const mesh = new CarMesh(spec);
      const wheels = parkedWheels(spec);
      for (const wheel of wheels) wheel.normal.copy(up);
      mesh.update(position, quaternion, wheels, false);
      scene.add(mesh.root);

      const glint = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      const [, top] = spec.shape.half;
      glint.position.copy(position).addScaledVector(up, top + 0.75).addScaledVector(right, -0.4);
      glint.visible = false;
      scene.add(glint);

      const x = spec.shape.half[0];
      const collider = world.createCollider(
        rapier.ColliderDesc.convexHull(new Float32Array(spec.shape.profile.flatMap(([z, y]) => [-x, y, z, x, y, z])))!
          .setTranslation(position.x, position.y, position.z)
          .setRotation(quaternion)
          .setFriction(0.3),
      );
      const district = districtAt(spot.x, spot.z);
      this.hidden.push({ spec, district, position, quaternion, yaw: spot.yaw, mesh, glint, collider });
    }
  }

  get total(): number {
    return SPOTS.length;
  }

  /** Where to look, by district. Never says which car. */
  hints(): { district: District; count: number }[] {
    const counts = new Map<District, number>();
    for (const h of this.hidden) counts.set(h.district, (counts.get(h.district) ?? 0) + 1);
    return [...counts].map(([district, count]) => ({ district, count }));
  }

  step(player: THREE.Vector3, playerLength: number): void {
    this.nearby =
      this.hidden.find(
        (h) => h.position.distanceTo(player) < NOTICE + playerLength - FIRST_CAR.shape.reach[1] + h.spec.shape.reach[1] * 0.8,
      )?.spec ?? null;
  }

  /** Yours now. Returns where it was parked, so you can drive off from there. */
  take(spec: CarSpec): { x: number; y: number; z: number; yaw: number } | null {
    const h = this.hidden.find((c) => c.spec === spec);
    if (!h) return null;
    this.hidden = this.hidden.filter((c) => c !== h);
    this.scene.remove(h.mesh.root, h.glint);
    const materials = new Set<THREE.Material>();
    h.mesh.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    });
    for (const material of materials) material.dispose();
    if (!this.hidden.length) h.glint.material.map?.dispose();
    h.glint.material.dispose();
    this.world.removeCollider(h.collider, false);
    this.garage.markFound(spec);
    this.nearby = null;
    return { x: h.position.x, y: h.position.y, z: h.position.z, yaw: h.yaw };
  }

  /** A slow sparkle once you are close, so a careful look is rewarded. */
  render(seconds: number, camera: THREE.Vector3): void {
    this.hidden.forEach((h, i) => {
      const distance = h.position.distanceTo(camera);
      // Past the haze there is nothing to see, so don't draw it.
      h.mesh.root.visible = distance < 420;
      const beat = Math.max(0, Math.sin(seconds * 1.7 + i * 2)) ** 6;
      h.glint.visible = distance < GLINT_NEAR && beat > 0.02;
      h.glint.scale.setScalar(0.4 + beat * 1.1);
      h.glint.material.rotation = seconds * 0.5;
      h.glint.material.opacity = beat;
    });
  }
}

function load(): { found: string[]; driving: string } {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as { found?: unknown; driving?: unknown };
    return {
      found: Array.isArray(raw.found) ? raw.found.filter((id): id is string => typeof id === "string") : [],
      driving: typeof raw.driving === "string" ? raw.driving : "",
    };
  } catch {
    return { found: [], driving: "" };
  }
}

function loadProperty(): { hasBuilding: boolean; purchased: CarId[] } {
  try {
    const raw = JSON.parse(localStorage.getItem(PROPERTY_KEY) ?? "{}") as { hasBuilding?: unknown; purchased?: unknown };
    const purchased = Array.isArray(raw.purchased)
      ? raw.purchased.filter((id): id is CarId => typeof id === "string" && carById(id) !== null)
      : [];
    return {
      hasBuilding: raw.hasBuilding === true,
      purchased,
    };
  } catch {
    return { hasBuilding: false, purchased: [] };
  }
}

function saveProperty(hasBuilding: boolean, purchased: readonly CarId[]): void {
  try {
    localStorage.setItem(PROPERTY_KEY, JSON.stringify({ hasBuilding, purchased }));
  } catch {
    // Ignore storage errors in private mode.
  }
}

/** A four-pointed star. */
function glintTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const c = size / 2;
  const glow = ctx.createRadialGradient(c, c, 0, c, c, c * 0.5);
  glow.addColorStop(0, "rgba(255,250,225,0.9)");
  glow.addColorStop(1, "rgba(255,250,225,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#fffdf0";
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 ? c * 0.12 : c * 0.98;
    const a = (i / 8) * Math.PI * 2;
    ctx.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r);
  }
  ctx.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function carsCutOff(blocked: (p: { x: number; z: number }) => boolean): boolean {
  return SPOTS.some(blocked);
}

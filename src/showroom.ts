import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Batch } from "./city/geometry";
import { GLASS } from "./city/night-lights";
import { KERB_HEIGHT } from "./city/layout";
import { buildWheel, paint } from "./car-body";
import { restingDroop, SHOWROOM_CARS, standingHeight, type CarId, type CarSpec } from "./cars";
import type { Garage } from "./hidden-cars";

/**
 * Physical Apex Motors Car Showroom (Downtown, east side of Central Ave) and
 * the buyable Central Private Garage (west side of Central Ave, one block south).
 *
 * Buying the Private Garage ($800) is a prerequisite to purchase showroom cars.
 * Showroom cars rotate on illuminated plinths inside the open-front glass hall,
 * and owned showroom cars park live in the bays of your Private Garage.
 */

export const GARAGE_PRICE = 800;

export type DealershipSpot = "showroom" | "garage";

export interface PropertyMapMarker {
  readonly kind: DealershipSpot;
  readonly x: number;
  readonly z: number;
  readonly label: string;
  readonly owned: boolean;
}

export const SHOWROOM_LOCATION = {
  x: 26,
  z: -193,
  driveOut: { x: 22, z: -193, yaw: 0 },
} as const;

export const GARAGE_LOCATION = {
  x: -24,
  z: -101,
  driveOut: { x: -21, z: -101, yaw: 0 },
} as const;

/** Keeps street furniture (bins, mailboxes, cafe tables) off Showroom & Garage entrances. */
export function clearOfDealership(p: { x: number; z: number }): boolean {
  if (p.x >= 8 && p.x <= 104 && p.z >= -230 && p.z <= -156) return false;
  if (p.x >= -94 && p.x <= -8 && p.z >= -144 && p.z <= -57) return false;
  return true;
}

interface ShowcaseCar {
  readonly spec: CarSpec;
  readonly root: THREE.Group;
  angle: number;
}

interface ParkedSlot {
  readonly spec: CarSpec;
  readonly root: THREE.Group;
}

const DISPLAY_BODY_MAT = new THREE.MeshPhongMaterial({
  vertexColors: true,
  shininess: 86,
  specular: new THREE.Color(0x637180),
});
const DISPLAY_GLASS_MAT = new THREE.MeshPhongMaterial({
  color: 0x162938,
  shininess: 40,
  specular: new THREE.Color(0x5a6872),
  emissive: new THREE.Color(0x060e16),
});
DISPLAY_GLASS_MAT.defines = { ...DISPLAY_GLASS_MAT.defines, ...GLASS };

/** Lightweight 2-draw-call display car (body+wheels+lamps merged + tinted glass). */
function buildDisplayCar(spec: CarSpec): THREE.Group {
  const model = spec.build();
  const { wheelRadius, wheelWidth, halfTrack, halfWheelbase, attachY } = spec.shape;
  const wheelY = attachY - restingDroop(spec);
  const wheelBase = buildWheel(wheelRadius, wheelWidth, model.hub, 14);
  const parts: THREE.BufferGeometry[] = [
    model.body,
    model.head,
    paint(model.tail.clone(), 0x8f1812),
  ];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(wheelBase.clone().translate(sx * halfTrack, wheelY, sz * halfWheelbase));
    }
  }
  const merged = mergeGeometries(parts);
  const group = new THREE.Group();
  group.add(new THREE.Mesh(merged, DISPLAY_BODY_MAT));
  if (model.glass) group.add(new THREE.Mesh(model.glass, DISPLAY_GLASS_MAT));
  return group;
}

export class DealershipSystem {
  nearby: DealershipSpot | null = null;

  private readonly showcase: ShowcaseCar[] = [];
  private readonly garageParked: ParkedSlot[] = [];
  private readonly showroomRingMat: THREE.MeshBasicMaterial;
  private readonly garageRingMat: THREE.MeshBasicMaterial;
  private readonly garageStripMat: THREE.MeshBasicMaterial;
  private readonly garageSignMat: THREE.MeshBasicMaterial;
  private readonly garageForSaleTex: THREE.CanvasTexture;
  private readonly garageOwnedTex: THREE.CanvasTexture;
  private garageOwned = false;
  private clock = 0;

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
    private readonly garage: Garage,
  ) {
    this.garageOwned = garage.hasBuilding;

    const solid = new Batch();
    const glow = new Batch();
    const glass = new Batch();

    this.showroomRingMat = new THREE.MeshBasicMaterial({
      color: 0x2ee6d2,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.garageRingMat = new THREE.MeshBasicMaterial({
      color: this.garageOwned ? 0x2cd689 : 0xffb020,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.garageStripMat = new THREE.MeshBasicMaterial({
      color: this.garageOwned ? 0x2cd689 : 0xffb020,
    });
    this.garageForSaleTex = makeSignTexture("PRIVATE GARAGE", `FOR SALE · $${GARAGE_PRICE}`, "#2b2214", "#ffb020");
    this.garageOwnedTex = makeSignTexture("MY GARAGE", "PRIVATE COLLECTION", "#102820", "#2cd689");
    this.garageSignMat = new THREE.MeshBasicMaterial({
      map: this.garageOwned ? this.garageOwnedTex : this.garageForSaleTex,
    });

    this.buildShowroom(solid, glow, glass, scene, rapier, world);
    this.buildGarage(solid, glow, glass, scene, rapier, world);

    const solidMesh = new THREE.Mesh(
      solid.build(),
      new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    );
    const glowMesh = new THREE.Mesh(
      glow.build(),
      new THREE.MeshBasicMaterial({ vertexColors: true }),
    );
    const glassMat = new THREE.MeshPhongMaterial({
      color: 0x1a3044,
      shininess: 64,
      specular: new THREE.Color(0x6c8ca4),
      emissive: new THREE.Color(0x091622),
      transparent: true,
      opacity: 0.52,
    });
    glassMat.defines = { ...glassMat.defines, ...GLASS };
    const glassMesh = new THREE.Mesh(glass.build(), glassMat);
    scene.add(solidMesh, glowMesh, glassMesh);

    this.syncGarageCars(this.garage.last.id);
  }

  /** Updates garage ownership signage and which owned cars sit parked in the courtyard bays. */
  syncGarageCars(drivingId: CarId): void {
    this.garageOwned = this.garage.hasBuilding;
    const accent = this.garageOwned ? 0x2cd689 : 0xffb020;
    this.garageRingMat.color.setHex(accent);
    this.garageStripMat.color.setHex(accent);
    this.garageSignMat.map = this.garageOwned ? this.garageOwnedTex : this.garageForSaleTex;
    this.garageSignMat.needsUpdate = true;

    for (const slot of this.garageParked) {
      const show = this.garageOwned && this.garage.owns(slot.spec.id) && slot.spec.id !== drivingId;
      slot.root.visible = show;
    }
  }

  step(playerPos: THREE.Vector3, roaming: boolean): void {
    if (!roaming) {
      this.nearby = null;
      return;
    }
    const dShow = Math.hypot(playerPos.x - SHOWROOM_LOCATION.x, playerPos.z - SHOWROOM_LOCATION.z);
    if (dShow < 15.5) {
      this.nearby = "showroom";
      return;
    }
    const dGar = Math.hypot(playerPos.x - GARAGE_LOCATION.x, playerPos.z - GARAGE_LOCATION.z);
    if (dGar < 15.5) {
      this.nearby = "garage";
      return;
    }
    this.nearby = null;
  }

  render(dt: number, cameraPos: THREE.Vector3): void {
    this.clock += dt;
    const pulse = 0.72 + 0.28 * Math.sin(this.clock * 3.8);
    this.showroomRingMat.opacity = 0.75 * pulse;
    this.garageRingMat.opacity = 0.75 * pulse;

    const nearShowroom = Math.hypot(cameraPos.x - 57, cameraPos.z - -193) < 170;
    for (let i = 0; i < this.showcase.length; i++) {
      const sc = this.showcase[i];
      sc.root.visible = nearShowroom;
      if (!nearShowroom) continue;
      sc.angle += dt * (i % 2 === 0 ? 0.36 : -0.3);
      sc.root.rotation.y = sc.angle;
    }
  }

  mapMarkers(): PropertyMapMarker[] {
    return [
      {
        kind: "showroom",
        x: SHOWROOM_LOCATION.x,
        z: SHOWROOM_LOCATION.z,
        label: "Showroom",
        owned: SHOWROOM_CARS.every((c) => this.garage.owns(c.id)),
      },
      {
        kind: "garage",
        x: GARAGE_LOCATION.x,
        z: GARAGE_LOCATION.z,
        label: this.garage.hasBuilding ? "My Garage" : `Garage ($${GARAGE_PRICE})`,
        owned: this.garage.hasBuilding,
      },
    ];
  }

  private buildShowroom(
    solid: Batch,
    glow: Batch,
    glass: Batch,
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
  ): void {
    const y0 = KERB_HEIGHT;

    // Bright polished gallery floor under the showroom canopy
    solid.box(40, y0, -222, 94, y0 + 0.16, -164, 0xd8e0e7, 0x3b434d);
    // Forecourt welcome runway stripes toward Central Avenue
    glow.box(16, y0 + 0.02, -195.8, 36, y0 + 0.05, -195.4, 0x2ee6d2);
    glow.box(16, y0 + 0.02, -190.6, 36, y0 + 0.05, -190.2, 0x2ee6d2);

    // Rear showroom lounge/office wall & architectural backdrop
    solid.box(74, y0, -222, 94, y0 + 7.6, -164, 0x28303b, 0x212832);
    // Warm showroom interior backdrop wall (facing -X behind the display cars)
    glow.box(73.6, y0 + 1.1, -217, 74.05, y0 + 5.8, -169, 0xdfeef6);
    // North & south end walls with tall display windows
    solid.box(41, y0, -222.8, 74, y0 + 7.6, -221.2, 0x252c36);
    solid.box(41, y0, -164.8, 74, y0 + 7.6, -163.2, 0x252c36);
    // Sleek overhanging steel canopy roof reaching out over the forecourt
    solid.box(34, y0 + 7.4, -224, 96, y0 + 8.5, -162, 0x1d232c, 0x28303d);
    // Glowing cyan architectural LED edge band around the canopy fascia
    glow.box(33.85, y0 + 7.35, -224.15, 96.15, y0 + 7.58, -161.85, 0x2ee6d2);
    // Overhead illuminated ceiling light coffers inside the gallery
    for (const cz of [-212, -199, -187, -174]) {
      glow.box(46, y0 + 7.26, cz - 2.6, 62, y0 + 7.38, cz + 2.6, 0xf2fbff);
    }
    // Two slender architectural columns supporting the forecourt overhang (leaves 50 m clear drive-in!)
    for (const pz of [-221.5, -164.5]) {
      solid.box(35.2, y0, pz - 0.5, 36.2, y0 + 7.4, pz + 0.5, 0x2f3845);
      world.createCollider(
        rapier.ColliderDesc.cuboid(0.55, 3.8, 0.55).setTranslation(35.7, y0 + 3.7, pz),
      );
    }
    // Tinted glass corner fins framing the open gallery entrance
    glass.box(41.5, y0 + 0.2, -221, 42.1, y0 + 7.4, -214.5, 0x2b4a62);
    glass.box(41.5, y0 + 0.2, -171.5, 42.1, y0 + 7.4, -165, 0x2b4a62);

    // Backlit APEX SHOWROOM fascia sign facing Central Avenue (-X)
    const signTex = makeSignTexture("APEX SHOWROOM", "SPORTS · SUPER · HYPERCARS", "#101b24", "#2ee6d2");
    const signMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 3.4),
      new THREE.MeshBasicMaterial({ map: signTex }),
    );
    signMesh.position.set(33.75, y0 + 9.2, -193);
    signMesh.rotation.y = -Math.PI / 2;
    // Signboard backing box
    solid.box(33.8, y0 + 7.5, -202.3, 35.0, y0 + 11.1, -183.7, 0x181f28);
    scene.add(signMesh);

    // Pulsing drive-up zone ring on the forecourt
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(3.8, 4.9, 32).rotateX(-Math.PI / 2),
      this.showroomRingMat,
    );
    ring.position.set(SHOWROOM_LOCATION.x, y0 + 0.08, SHOWROOM_LOCATION.z);
    scene.add(ring);

    // Solid collider around the showroom display gallery + office (forecourt stays 100% open)
    world.createCollider(
      rapier.ColliderDesc.cuboid(26, 4.4, 29.5).setTranslation(68, y0 + 4.2, -193).setFriction(0.4),
    );

    // Four raised plinths + live rotating showroom cars!
    const zSlots = [-212, -199, -187, -174];
    SHOWROOM_CARS.forEach((spec, i) => {
      const px = i % 2 === 0 ? 52 : 57;
      const pz = zSlots[i];
      const py = y0 + 0.48;
      solid.box(px - 3.3, y0 + 0.16, pz - 3.3, px + 3.3, py, pz + 3.3, 0x262f3b, 0x1e252e);
      glow.box(px - 3.4, py - 0.08, pz - 3.4, px + 3.4, py + 0.02, pz + 3.4, 0x2ee6d2);

      const root = buildDisplayCar(spec);
      const angle = Math.PI * 0.68 + i * 0.3;
      root.position.set(px, py + standingHeight(spec), pz);
      root.rotation.y = angle;
      scene.add(root);
      this.showcase.push({ spec, root, angle });
    });
  }

  private buildGarage(
    solid: Batch,
    glow: Batch,
    glass: Batch,
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
  ): void {
    const y0 = KERB_HEIGHT;

    // Warm concrete & slate courtyard pad
    solid.box(-88, y0, -136, -46, y0 + 0.12, -66, 0x5c6068, 0x454950);
    // Main 4-bay collector garage building (west half of block)
    solid.box(-86, y0, -134, -50, y0 + 5.7, -68, 0x3b424d, 0x7e5440);
    // Architectural stone base plinth along front wall
    solid.box(-50.4, y0, -134.2, -49.6, y0 + 1.1, -67.8, 0x4d5259);
    // Overhanging garage canopy roof facing Central Avenue (+X)
    solid.box(-88, y0 + 5.5, -136, -43.5, y0 + 6.45, -66, 0x242a33, 0x2f3742);

    // Dynamic accent fascia strip (swaps amber -> emerald when owned!)
    const stripMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.24, 70.2),
      this.garageStripMat,
    );
    stripMesh.position.set(-43.4, y0 + 5.6, -101);
    scene.add(stripMesh);

    // Four wide collector bay doors with warm glazed top transoms
    const bayZs = [-122, -108, -94, -80];
    bayZs.forEach((bz, idx) => {
      // Dark steel roll-up bay door frame & panel
      solid.box(-50.2, y0 + 0.12, bz - 4.6, -49.7, y0 + 4.3, bz + 4.6, 0x262c34);
      // Warm backlit transom window strip across the upper door
      glow.box(-49.85, y0 + 3.25, bz - 4.1, -49.62, y0 + 4.0, bz + 4.1, 0xffe4aa);
      // Subtle courtyard parking bay markings in front of each door
      glow.box(-43.2, y0 + 0.02, bz - 2.6, -34.8, y0 + 0.05, bz - 2.4, 0xdbe2ea);
      glow.box(-43.2, y0 + 0.02, bz + 2.4, -34.8, y0 + 0.05, bz + 2.6, 0xdbe2ea);

      // Parked showroom car slot (shown once player owns the garage + that car!)
      const spec = SHOWROOM_CARS[idx];
      if (spec) {
        const root = buildDisplayCar(spec);
        root.position.set(-39, y0 + standingHeight(spec), bz);
        root.rotation.y = -Math.PI / 2; // nose facing east toward Central Ave
        root.visible = false;
        scene.add(root);
        this.garageParked.push({ spec, root });
      }
    });

    // Side glass lounge window on north end of garage
    glass.box(-78, y0 + 1.2, -134.2, -56, y0 + 4.4, -133.7, 0x2a455a);

    // Backlit GARAGE fascia sign facing Central Avenue (+X)
    solid.box(-44.8, y0 + 6.4, -110.2, -43.6, y0 + 9.8, -91.8, 0x1d232b);
    const signMesh = new THREE.Mesh(new THREE.PlaneGeometry(17.8, 3.2), this.garageSignMat);
    signMesh.position.set(-43.5, y0 + 8.1, -101);
    signMesh.rotation.y = Math.PI / 2;
    scene.add(signMesh);

    // Pulsing drive-up zone ring on the east courtyard
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(3.8, 4.9, 32).rotateX(-Math.PI / 2),
      this.garageRingMat,
    );
    ring.position.set(GARAGE_LOCATION.x, y0 + 0.08, GARAGE_LOCATION.z);
    scene.add(ring);

    // Solid collider for the garage building (courtyard stays 100% open & drivable)
    world.createCollider(
      rapier.ColliderDesc.cuboid(18.2, 3.4, 33.2).setTranslation(-68, y0 + 3.2, -101).setFriction(0.4),
    );
  }
}

function makeSignTexture(title: string, subtitle: string, bg: string, accent: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 160;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 58px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(title, canvas.width / 2, 64);
  ctx.fillStyle = accent;
  ctx.font = "700 26px ui-sans-serif, system-ui, sans-serif";
  ctx.fillText(subtitle, canvas.width / 2, 120);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

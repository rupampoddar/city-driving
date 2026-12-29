import * as THREE from "three";
import { rest, town } from "./places/desert-features";
import { PIER_SPOT, TOWN_SQUARE } from "./places/mountain-features";
import {
  DESERT_NAME,
  HIGHCREST_TUNNEL_CORRIDOR,
  MOUNTAIN_NAME,
  REDROCK_CORRIDOR,
  placeLabel,
  type PlaceKind,
} from "./places/route";

/**
 * Cross-place Express Courier jobs spanning the City, Redrock Flats and Highcrest.
 *
 * Lives above individual Places so a parcel accepted in the city carries cleanly
 * through Redrock Tunnel or Highcrest Tunnel to its destination drop-off, giving
 * long smooth highway drives and slower cars a rewarding purpose.
 */

const DELIVERIES_KEY = "city-driving.courier.done.v1";

export interface CourierStop {
  readonly id: string;
  readonly name: string;
  readonly place: PlaceKind;
  readonly x: number;
  readonly z: number;
  readonly note: string;
}

const STOPS: readonly CourierStop[] = [
  { id: "city-downtown", name: "Downtown Freight Hub", place: "city", x: 110, z: -240, note: "Downtown" },
  { id: "city-harbour", name: "Harbour Cargo Dock", place: "city", x: -320, z: 320, note: "Harbour" },
  { id: "city-eastbank", name: "Eastbank Logistics", place: "city", x: 920, z: -260, note: "Eastbank Works" },
  { id: "desert-rest", name: "Redrock Rest Stop", place: "desert", x: rest.x, z: rest.z, note: DESERT_NAME },
  { id: "desert-town", name: "Redrock Crossroads", place: "desert", x: town.x, z: town.z, note: DESERT_NAME },
  { id: "mountain-square", name: "Highcrest Town Square", place: "mountain", x: TOWN_SQUARE.x, z: TOWN_SQUARE.z, note: MOUNTAIN_NAME },
  { id: "mountain-pier", name: "Lake Highcrest Pier", place: "mountain", x: PIER_SPOT.x, z: PIER_SPOT.z, note: MOUNTAIN_NAME },
];

export interface CourierJob {
  readonly destination: CourierStop;
  readonly crossPlace: boolean;
  readonly basePay: number;
  readonly targetSeconds: number;
  elapsed: number;
  smoothBonus: number;
}

export interface CourierStatus {
  readonly destName: string;
  readonly destArea: string;
  readonly viaHint: string;
  readonly distance: number;
  readonly bearing: number;
  readonly payout: number;
  readonly smoothBonus: number;
  readonly completed: number;
  readonly crossPlace: boolean;
}

export interface CourierEvent {
  readonly kind: "started" | "delivered" | "bump";
  readonly title: string;
  readonly detail: string;
  readonly payout?: number;
}

export class CourierService {
  job: CourierJob | null = null;
  completed: number;

  private readonly markerGroup = new THREE.Group();
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly beamMat: THREE.MeshBasicMaterial;
  private lastBumpAt = -10;
  private clock = 0;

  onEvent?: (ev: CourierEvent) => void;

  constructor() {
    this.completed = Number(readStorage(DELIVERIES_KEY)) || 0;
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0xff8c3a,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(3.2, 4.5, 32).rotateX(-Math.PI / 2), this.ringMat);
    ring.position.y = 0.1;

    const beamGeo = new THREE.CylinderGeometry(1.3, 2.6, 32, 16, 1, true);
    beamGeo.translate(0, 16, 0);
    this.beamMat = new THREE.MeshBasicMaterial({
      color: 0xff8c3a,
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const beam = new THREE.Mesh(beamGeo, this.beamMat);
    this.markerGroup.add(ring, beam);
    this.markerGroup.visible = false;
  }

  get active(): boolean {
    return this.job !== null;
  }

  attachScene(scene: THREE.Scene): void {
    if (this.markerGroup.parent !== scene) scene.add(this.markerGroup);
  }

  start(currentPlace: PlaceKind, playerPos: THREE.Vector3): CourierJob {
    // Prefer an exciting cross-place highway delivery (~75% of the time), else a distant local depot.
    const otherPlaces = STOPS.filter((s) => s.place !== currentPlace);
    const samePlace = STOPS.filter(
      (s) => s.place === currentPlace && Math.hypot(s.x - playerPos.x, s.z - playerPos.z) > 260,
    );
    const useCross = otherPlaces.length > 0 && (samePlace.length === 0 || Math.random() < 0.78);
    const pool = useCross ? otherPlaces : samePlace.length ? samePlace : STOPS;
    const destination = pool[Math.floor(Math.random() * pool.length)];
    const crossPlace = destination.place !== currentPlace;

    this.job = {
      destination,
      crossPlace,
      basePay: crossPlace ? 550 : 240,
      targetSeconds: crossPlace ? 165 : 65,
      elapsed: 0,
      smoothBonus: crossPlace ? 150 : 75,
    };
    this.onEvent?.({
      kind: "started",
      title: `Express Delivery · ${destination.name}`,
      detail: crossPlace
        ? `${destination.note} · Take the highway · Up to $${this.job.basePay + this.job.smoothBonus + 100}`
        : `${destination.note} · Smooth cargo bonus +$${this.job.smoothBonus}`,
    });
    return this.job;
  }

  cancel(): void {
    this.job = null;
    this.markerGroup.visible = false;
  }

  onImpact(jolt: number, now: number): void {
    if (!this.job || jolt < 3.0 || now - this.lastBumpAt < 2.5) return;
    this.lastBumpAt = now;
    if (this.job.smoothBonus <= 0) return;
    this.job.smoothBonus = Math.max(0, this.job.smoothBonus - 25);
    this.onEvent?.({
      kind: "bump",
      title: "Fragile cargo!",
      detail: this.job.smoothBonus > 0 ? `Smooth-arrival bonus now +$${this.job.smoothBonus}.` : "Smooth bonus lost — deliver safely.",
    });
  }

  /** Returns the world waypoint to aim for inside `currentPlace` (either the drop-off or the highway exit). */
  waypoint(currentPlace: PlaceKind): { x: number; z: number; isFinal: boolean; viaHint: string } | null {
    if (!this.job) return null;
    const dest = this.job.destination;
    if (dest.place === currentPlace) {
      return { x: dest.x, z: dest.z, isFinal: true, viaHint: dest.note };
    }
    if (currentPlace === "city") {
      if (dest.place === "desert") {
        const p = REDROCK_CORRIDOR.route[0];
        return { x: p.x, z: p.z, isFinal: false, viaHint: `Head east via Redrock Hwy → ${DESERT_NAME}` };
      }
      const p = HIGHCREST_TUNNEL_CORRIDOR.route[0];
      return { x: p.x, z: p.z, isFinal: false, viaHint: `Head north via Highcrest Fwy → ${MOUNTAIN_NAME}` };
    }
    if (currentPlace === "desert") {
      const p = REDROCK_CORRIDOR.route[REDROCK_CORRIDOR.route.length - 1];
      return { x: p.x, z: p.z, isFinal: false, viaHint: `Return west via Redrock Tunnel → ${placeLabel(dest.place)}` };
    }
    const p = HIGHCREST_TUNNEL_CORRIDOR.route[HIGHCREST_TUNNEL_CORRIDOR.route.length - 1];
    return { x: p.x, z: p.z, isFinal: false, viaHint: `Return south via Highcrest Tunnel → ${placeLabel(dest.place)}` };
  }

  step(
    dt: number,
    roaming: boolean,
    currentPlace: PlaceKind,
    playerPos: THREE.Vector3,
    speed: number,
    heightAt: (x: number, z: number) => number,
  ): void {
    if (!this.job || !roaming) {
      this.markerGroup.visible = false;
      return;
    }
    this.job.elapsed += dt;
    const wp = this.waypoint(currentPlace);
    if (!wp || !wp.isFinal) {
      this.markerGroup.visible = false;
      return;
    }

    this.markerGroup.visible = true;
    this.markerGroup.position.set(wp.x, heightAt(wp.x, wp.z), wp.z);
    const dist = Math.hypot(playerPos.x - wp.x, playerPos.z - wp.z);
    if (dist < 16 && speed < 6.5) {
      const onTime = this.job.elapsed <= this.job.targetSeconds ? 100 : 0;
      const total = this.job.basePay + this.job.smoothBonus + onTime;
      const destName = this.job.destination.name;
      this.completed++;
      writeStorage(DELIVERIES_KEY, String(this.completed));
      const notes = [`Base $${this.job.basePay}`];
      if (this.job.smoothBonus > 0) notes.push(`Smooth +$${this.job.smoothBonus}`);
      if (onTime > 0) notes.push(`On-time +$${onTime}`);
      this.job = null;
      this.markerGroup.visible = false;
      this.onEvent?.({
        kind: "delivered",
        title: `Delivered · ${destName}`,
        detail: notes.join(" · "),
        payout: total,
      });
    }
  }

  render(dt: number): void {
    if (!this.markerGroup.visible) return;
    this.clock += dt;
    const pulse = 0.8 + 0.2 * Math.sin(this.clock * 4.2);
    this.ringMat.opacity = 0.72 * pulse;
    this.beamMat.opacity = 0.22 * pulse;
  }

  status(currentPlace: PlaceKind, playerPos: THREE.Vector3, cameraForward: THREE.Vector3): CourierStatus | null {
    if (!this.job) return null;
    const wp = this.waypoint(currentPlace);
    if (!wp) return null;
    const dx = wp.x - playerPos.x;
    const dz = wp.z - playerPos.z;
    const distance = Math.hypot(dx, dz);
    const bearing = Math.atan2(dx, -dz) - Math.atan2(cameraForward.x, -cameraForward.z);
    return {
      destName: this.job.destination.name,
      destArea: this.job.destination.note,
      viaHint: wp.viaHint,
      distance,
      bearing,
      payout: this.job.basePay,
      smoothBonus: this.job.smoothBonus,
      completed: this.completed,
      crossPlace: this.job.crossPlace,
    };
  }

  mapMarkers(currentPlace: PlaceKind): { x: number; z: number; color: string; label?: string; pulse?: boolean }[] {
    const wp = this.waypoint(currentPlace);
    if (!wp || !this.job) return [];
    return [
      {
        x: wp.x,
        z: wp.z,
        color: "#ff8c3a",
        label: wp.isFinal ? `Delivery: ${this.job.destination.name}` : `Courier exit`,
        pulse: true,
      },
    ];
  }
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors.
  }
}

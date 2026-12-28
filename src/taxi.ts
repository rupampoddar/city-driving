import * as THREE from "three";
import { EDGES, districtAt } from "./city/layout";
import { AVENUES, CROSS_STREETS, districtName, type District } from "./city/plan";
import type { CarId } from "./cars";

/**
 * Taxi Driver role (toggleable with J or from the M map panel).
 *
 * Picks up waving street-side passengers across city districts, guides you with
 * a live GPS beacon & compass arrow, and pays base fare + distance + smooth-ride
 * tip + on-time bonus. Attaches a glowing magnetic TAXI sign onto your roof!
 */

const RIDES_KEY = "city-driving.taxi.rides.v1";

export type TaxiPhase = "off" | "searching" | "driving";

export interface TaxiStop {
  readonly name: string;
  readonly district: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Kerb-side standing position for the waving passenger. */
  readonly kerbX: number;
  readonly kerbZ: number;
  readonly yaw: number;
}

export interface TaxiStatus {
  readonly phase: TaxiPhase;
  readonly targetName: string;
  readonly targetDistrict: string;
  readonly distance: number;
  readonly bearing: number;
  readonly estimatedFare: number;
  readonly tip: number;
  readonly completedRides: number;
}

export interface TaxiMapMarker {
  readonly x: number;
  readonly z: number;
  readonly color: string;
  readonly label?: string;
  readonly pulse?: boolean;
}

export interface TaxiEvent {
  readonly kind: "pickup" | "dropoff" | "bump";
  readonly title: string;
  readonly detail: string;
  readonly payout?: number;
}

export const ROOF_MOUNT: Record<CarId, readonly [number, number, number]> = {
  hatchback: [0, 0.85, 0.45],
  muscle: [0, 0.79, 0.5],
  offroader: [0, 1.14, 0.12],
  bus: [0, 2.07, -2.2],
  sofa: [0, 0.74, 1.08],
};

const MAX_STOPS = 20;

/** Landmarks to stop at in each district; a district with more stops than names uses its streets. */
const STOP_NAMES: Record<District, readonly string[]> = {
  Downtown: ["City Hall", "Grand Hotel", "Central Plaza", "Metro Station", "Library Steps", "Cinema Row", "Business Center"],
  "Old Town": ["Old Town Arch", "Clocktower Lane", "Market Corner", "Coffee Row"],
  Eastside: ["Eastside Arcade", "Arts Quarter", "Corner Bakery", "Music Hall"],
  Riverside: ["Riverfront Terrace", "Quayside Walk", "Waterfront Pier", "Boat Club"],
  Harbour: ["Harbour Gate", "Fish Market", "Customs House", "Dock Canteen"],
  "Hill Park": ["Hill Park Gate", "Botanical Steps", "Bandstand", "Rose Garden"],
};

export class TaxiService {
  phase: TaxiPhase = "off";
  completedRides: number;
  sessionEarnings = 0;

  readonly roofSign: THREE.Group;
  private readonly signGlowMat: THREE.MeshBasicMaterial;
  private readonly signTex: THREE.CanvasTexture;

  private readonly stops: TaxiStop[] = [];
  private readonly markerGroup = new THREE.Group();
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly beamMat: THREE.MeshBasicMaterial;
  private readonly passenger = new THREE.Group();
  private readonly rightArm: THREE.Mesh;

  private currentStop: TaxiStop | null = null;
  private pickupStop: TaxiStop | null = null;
  private tripDist = 0;
  private tripTime = 0;
  private targetTime = 0;
  private baseFare = 0;
  private tip = 35;
  private nextSpawnDelay = 0;
  private lastBumpAt = -10;
  private clock = 0;

  onEvent?: (ev: TaxiEvent) => void;

  constructor(
    scene: THREE.Scene,
    private readonly heightAt: (x: number, z: number) => number,
  ) {
    this.completedRides = Number(readStorage(RIDES_KEY)) || 0;
    this.stops = buildCityStops(heightAt);

    // --- Magnetic glowing TAXI roof sign (mounted onto player car chassis) ---
    this.roofSign = new THREE.Group();
    this.signTex = makeTaxiSignTexture();
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(0.64, 0.05, 0.24),
      new THREE.MeshLambertMaterial({ color: 0x1b1f25 }),
    );
    base.position.y = 0.025;
    this.signGlowMat = new THREE.MeshBasicMaterial({ map: this.signTex });
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.19, 0.2), this.signGlowMat);
    housing.position.y = 0.14;
    this.roofSign.add(base, housing);
    this.roofSign.visible = false;

    // --- World pickup / drop-off beacon + waving passenger ---
    const ringGeo = new THREE.RingGeometry(2.6, 3.6, 28).rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0xffd43b,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, this.ringMat);
    ring.position.y = 0.09;

    const beamGeo = new THREE.CylinderGeometry(1.1, 2.2, 26, 16, 1, true);
    beamGeo.translate(0, 13, 0);
    this.beamMat = new THREE.MeshBasicMaterial({
      color: 0xffd43b,
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const beam = new THREE.Mesh(beamGeo, this.beamMat);

    // Cute waving passenger standing on the sidewalk beside the pickup ring
    const shirt = new THREE.MeshLambertMaterial({ color: 0x3b82f6 });
    const pants = new THREE.MeshLambertMaterial({ color: 0x263242 });
    const skin = new THREE.MeshLambertMaterial({ color: 0xf1c29b });
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.62, 0.26), shirt);
    torso.position.y = 1.08;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.28), skin);
    head.position.y = 1.56;
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.76, 0.24), pants);
    legs.position.y = 0.38;
    const leftArm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.52, 0.14), shirt);
    leftArm.position.set(-0.31, 1.06, 0);
    const armGeo = new THREE.BoxGeometry(0.14, 0.56, 0.14);
    armGeo.translate(0, 0.24, 0); // pivot at shoulder
    this.rightArm = new THREE.Mesh(armGeo, shirt);
    this.rightArm.position.set(0.31, 1.32, 0);
    this.passenger.add(legs, torso, head, leftArm, this.rightArm);

    this.markerGroup.add(ring, beam, this.passenger);
    this.markerGroup.visible = false;
    scene.add(this.markerGroup);
  }

  get onDuty(): boolean {
    return this.phase !== "off";
  }

  /** Moves the magnetic roof sign to match whichever car the player is driving. */
  mountOnCar(carId: CarId): void {
    const [x, y, z] = ROOF_MOUNT[carId];
    this.roofSign.position.set(x, y, z);
  }

  toggle(playerPos: THREE.Vector3): boolean {
    if (this.onDuty) {
      this.stopDuty();
      return false;
    }
    this.startDuty(playerPos);
    return true;
  }

  startDuty(playerPos: THREE.Vector3): void {
    this.phase = "searching";
    this.roofSign.visible = true;
    this.nextSpawnDelay = 0;
    this.spawnPickup(playerPos);
  }

  stopDuty(): void {
    this.phase = "off";
    this.currentStop = null;
    this.pickupStop = null;
    this.roofSign.visible = false;
    this.markerGroup.visible = false;
  }

  /** Called on hard impacts during a fare to gently trim the smooth-ride tip. */
  onImpact(jolt: number, now: number): void {
    if (this.phase !== "driving" || jolt < 2.6 || now - this.lastBumpAt < 2.5) return;
    this.lastBumpAt = now;
    if (this.tip <= 0) return;
    this.tip = Math.max(0, this.tip - 10);
    this.onEvent?.({
      kind: "bump",
      title: "Easy on the bumps!",
      detail: this.tip > 0 ? `Passenger tip now +$${this.tip}.` : "Tip lost — drive smoothly to finish.",
    });
  }

  /** Honking near a waiting passenger grabs their attention from slightly further away. */
  onHonk(playerPos: THREE.Vector3): void {
    if (this.phase !== "searching" || !this.currentStop) return;
    const dist = Math.hypot(playerPos.x - this.currentStop.x, playerPos.z - this.currentStop.z);
    if (dist < 16) this.beginFare(playerPos);
  }

  step(dt: number, roaming: boolean, playerPos: THREE.Vector3, speed: number): void {
    if (!this.onDuty) return;
    if (!roaming) {
      this.markerGroup.visible = false;
      return;
    }
    if (this.nextSpawnDelay > 0) {
      this.nextSpawnDelay -= dt;
      if (this.nextSpawnDelay <= 0 && this.phase === "searching") {
        this.spawnPickup(playerPos);
      }
      return;
    }
    if (!this.currentStop) {
      this.spawnPickup(playerPos);
      return;
    }

    this.markerGroup.visible = true;
    const dist = Math.hypot(playerPos.x - this.currentStop.x, playerPos.z - this.currentStop.z);

    if (this.phase === "searching") {
      if (dist < 11.5 && speed < 4.8) {
        this.beginFare(playerPos);
      }
    } else if (this.phase === "driving") {
      this.tripTime += dt;
      if (dist < 11.5 && speed < 5.2) {
        this.completeFare();
      }
    }
  }

  render(dt: number): void {
    if (!this.onDuty || !this.markerGroup.visible) return;
    this.clock += dt;
    const pulse = 0.85 + 0.15 * Math.sin(this.clock * 4.5);
    this.ringMat.opacity = 0.65 * pulse;
    this.beamMat.opacity = (this.phase === "driving" ? 0.22 : 0.18) * pulse;
    if (this.passenger.visible) {
      this.rightArm.rotation.z = -2.4 + Math.sin(this.clock * 8.5) * 0.45;
    }
  }

  status(playerPos: THREE.Vector3, cameraForward: THREE.Vector3): TaxiStatus | null {
    if (!this.onDuty || !this.currentStop) return null;
    const dx = this.currentStop.x - playerPos.x;
    const dz = this.currentStop.z - playerPos.z;
    const distance = Math.hypot(dx, dz);
    const bearing = Math.atan2(dx, -dz) - Math.atan2(cameraForward.x, -cameraForward.z);
    return {
      phase: this.phase,
      targetName: this.currentStop.name,
      targetDistrict: this.currentStop.district,
      distance,
      bearing,
      estimatedFare: this.baseFare,
      tip: this.tip,
      completedRides: this.completedRides,
    };
  }

  mapMarkers(): TaxiMapMarker[] {
    if (!this.onDuty || !this.currentStop) return [];
    const driving = this.phase === "driving";
    return [
      {
        x: this.currentStop.x,
        z: this.currentStop.z,
        color: driving ? "#2cd689" : "#ffd43b",
        label: driving ? `Drop-off: ${this.currentStop.name}` : `Taxi pickup: ${this.currentStop.name}`,
        pulse: true,
      },
    ];
  }

  /** Exposed for automated tests. */
  get currentTarget(): TaxiStop | null {
    return this.currentStop;
  }

  private spawnPickup(playerPos: THREE.Vector3): void {
    const candidates = this.stops.filter((s) => {
      if (s === this.pickupStop) return false;
      const d = Math.hypot(s.x - playerPos.x, s.z - playerPos.z);
      return d >= 90 && d <= 380;
    });
    const pool = candidates.length > 0 ? candidates : this.stops.filter((s) => s !== this.pickupStop);
    const pick = pool[Math.floor(Math.random() * pool.length)] ?? this.stops[0];
    this.currentStop = pick;
    this.pickupStop = pick;
    this.phase = "searching";
    this.positionMarker(pick, true);
  }

  private beginFare(playerPos: THREE.Vector3): void {
    const origin = this.currentStop!;
    const candidates = this.stops.filter((s) => {
      if (s === origin) return false;
      const d = Math.hypot(s.x - origin.x, s.z - origin.z);
      return d >= 280 && d <= 780;
    });
    const pool = candidates.length > 0 ? candidates : this.stops.filter((s) => s !== origin);
    const dest = pool[Math.floor(Math.random() * pool.length)] ?? this.stops[0];
    this.currentStop = dest;
    this.phase = "driving";
    this.tripDist = Math.hypot(dest.x - playerPos.x, dest.z - playerPos.z);
    this.tripTime = 0;
    this.targetTime = Math.max(22, this.tripDist / 14 + 14);
    this.baseFare = Math.round(35 + this.tripDist * 0.16);
    this.tip = 35;
    this.positionMarker(dest, false);
    this.onEvent?.({
      kind: "pickup",
      title: `Take me to ${dest.name}`,
      detail: `${dest.district} · ${Math.round(this.tripDist / 10) * 10} m · Est. $${this.baseFare + this.tip}`,
    });
  }

  private completeFare(): void {
    const dest = this.currentStop!;
    const onTimeBonus = this.tripTime <= this.targetTime ? 20 : 0;
    const total = this.baseFare + this.tip + onTimeBonus;
    this.completedRides++;
    this.sessionEarnings += total;
    writeStorage(RIDES_KEY, String(this.completedRides));
    const notes: string[] = [`Fare $${this.baseFare}`];
    if (this.tip > 0) notes.push(`Tip +$${this.tip}`);
    if (onTimeBonus > 0) notes.push(`On-time +$${onTimeBonus}`);
    this.onEvent?.({
      kind: "dropoff",
      title: `Dropped off at ${dest.name}`,
      detail: notes.join(" · "),
      payout: total,
    });
    this.phase = "searching";
    this.currentStop = null;
    this.markerGroup.visible = false;
    this.nextSpawnDelay = 2.0;
  }

  private positionMarker(stop: TaxiStop, showPassenger: boolean): void {
    this.markerGroup.position.set(stop.x, stop.y, stop.z);
    const color = showPassenger ? 0xffd43b : 0x2cd689;
    this.ringMat.color.setHex(color);
    this.beamMat.color.setHex(color);
    this.passenger.visible = showPassenger;
    if (showPassenger) {
      const ky = this.heightAt(stop.kerbX, stop.kerbZ);
      this.passenger.position.set(stop.kerbX - stop.x, ky - stop.y + 0.12, stop.kerbZ - stop.z);
      this.passenger.rotation.y = stop.yaw;
    }
    this.markerGroup.visible = true;
  }
}

function buildCityStops(heightAt: (x: number, z: number) => number): TaxiStop[] {
  const candidates = EDGES.filter((e) => !e.bridge && e.traffic && Math.hypot(e.b.x - e.a.x, e.b.z - e.a.z) >= 85);
  const picked: TaxiStop[] = [];
  const step = Math.max(1, Math.floor(candidates.length / MAX_STOPS));
  const named = new Map<District, number>();

  for (let i = 0; i < candidates.length && picked.length < MAX_STOPS; i += step) {
    const e = candidates[i];
    const mx = (e.a.x + e.b.x) * 0.5;
    const mz = (e.a.z + e.b.z) * 0.5;
    // Keep stops nicely spread out across the city.
    if (picked.some((p) => Math.hypot(p.x - mx, p.z - mz) < 115)) continue;
    const laneOffset = Math.min(4.2, e.width * 0.34);
    const kerbOffset = e.width * 0.5 + 1.6;
    const x = e.axis === "z" ? mx + laneOffset : mx;
    const z = e.axis === "x" ? mz + laneOffset : mz;
    const kerbX = e.axis === "z" ? mx + kerbOffset : mx;
    const kerbZ = e.axis === "x" ? mz + kerbOffset : mz;
    const y = heightAt(x, z);
    const yaw = e.axis === "z" ? -Math.PI / 2 : Math.PI;
    const dId = districtAt(x, z);
    const nth = named.get(dId) ?? 0;
    named.set(dId, nth + 1);
    const street = e.axis === "z" ? AVENUES.find((s) => s.at === e.a.x) : CROSS_STREETS.find((s) => s.at === e.a.z);
    picked.push({
      name: STOP_NAMES[dId][nth] ?? street?.name ?? districtName(dId),
      district: districtName(dId),
      x,
      y,
      z,
      kerbX,
      kerbZ,
      yaw,
    });
  }
  return picked;
}

function makeTaxiSignTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffd43b";
  ctx.fillRect(0, 0, 256, 96);
  // Subtle black checkerboard edge strip
  ctx.fillStyle = "#181c22";
  for (let x = 0; x < 256; x += 16) {
    ctx.fillRect(x, 0, 8, 12);
    ctx.fillRect(x + 8, 84, 8, 12);
  }
  ctx.fillStyle = "#14181e";
  ctx.font = "900 54px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("TAXI", 128, 50);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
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

import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { CarId, CarSpec } from "./cars";
import { Batch } from "./city/geometry";
import { LOOKOUT } from "./city/hill";
import { HARBOUR, KERB_HEIGHT, PARK, RIVER } from "./city/layout";

/**
 * Speed traps, named jump zones, and hidden secrets around the city.
 *
 * "Found" is shared across all cars; personal bests for traps and jumps are
 * stored per car, matching how race best times work.
 *
 * SPOILERS: the secret locations live in this file. The UI only ever shows
 * counts and vague area hints, never naming an unfound secret or its spot.
 */

export interface SpeedTrapDef {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly axis: "x" | "z";
  readonly width: number;
}

export interface NamedJumpDef {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  /** True when the full map already labels this spot under STUNTS. */
  readonly onBaseMap?: boolean;
  readonly matches: (x0: number, z0: number) => boolean;
}

export type SecretId =
  | "pins"
  | "fountain"
  | "duck"
  | "loop"
  | "cafe"
  | "echo"
  | "spray"
  | "cranes"
  | "raft";

interface SecretDef {
  readonly id: SecretId;
  readonly title: string;
  readonly detail: string;
  /** Vague area hint shown only while unfound. */
  readonly area: string;
}

export interface DiscoveryToast {
  readonly title: string;
  readonly detail: string;
  readonly fanfare?: boolean;
  readonly reward?: { readonly amount: number; readonly label: string };
}

export interface DiscoverySummary {
  readonly trapsFound: number;
  readonly trapsTotal: number;
  readonly jumpsFound: number;
  readonly jumpsTotal: number;
  readonly secretsFound: number;
  readonly secretsTotal: number;
  readonly hint: string | null;
}

export interface MapTrapMarker {
  readonly x: number;
  readonly z: number;
  readonly name: string;
  readonly bestKmh: number | null;
}

export interface MapJumpMarker {
  readonly x: number;
  readonly z: number;
  readonly name: string;
  readonly bestMetres: number | null;
  readonly onBaseMap: boolean;
}

export const SPEED_TRAPS: readonly SpeedTrapDef[] = [
  { id: "grand", name: "Grand Street", x: 50, z: -240, axis: "x", width: 24 },
  { id: "central", name: "Central Avenue", x: 0, z: -110, axis: "z", width: 24 },
  { id: "west-ring", name: "West Ring", x: -520, z: -200, axis: "z", width: 24 },
  { id: "east-ring", name: "East Ring", x: 520, z: 220, axis: "z", width: 24 },
  { id: "south-quay", name: "South Quay", x: -145, z: 70, axis: "x", width: 18 },
  { id: "market", name: "Market Street", x: -350, z: -150, axis: "x", width: 16 },
  { id: "coast-south", name: "South Coast Highway", x: 416, z: 636, axis: "x", width: 24 },
  { id: "west-coast", name: "West Coast Highway", x: -652, z: 143, axis: "z", width: 24 },
  { id: "ridge-east", name: "Ridge Highway", x: 1011, z: -778, axis: "x", width: 24 },
  { id: "port-straight", name: "Port Road", x: 1193, z: 116, axis: "x", width: 15 },
];

export const NAMED_JUMPS: readonly NamedJumpDef[] = [
  {
    id: "long-drop",
    name: "Long Drop",
    x: -200,
    z: 10,
    onBaseMap: true,
    matches: (x0, z0) => Math.abs(x0 - -200) < 15 && Math.abs(z0 - 10) < 46,
  },
  {
    id: "drawbridge",
    name: "Drawbridge Leap",
    x: 0,
    z: 10,
    onBaseMap: true,
    matches: (x0, z0) => Math.abs(x0) < 16 && Math.abs(z0 - 10) < 38,
  },
  {
    id: "containers",
    name: "Container Kicker",
    x: -385,
    z: 382,
    matches: (x0, z0) =>
      Math.hypot(x0 - (HARBOUR.x0 + 97), z0 - (HARBOUR.z0 + 184)) < 22 ||
      Math.hypot(x0 - (HARBOUR.x0 + 148), z0 - (HARBOUR.z0 + 184)) < 22,
  },
  {
    id: "harbour-ramp",
    name: "Harbour Ramp",
    x: -448,
    z: 323,
    matches: (x0, z0) =>
      Math.hypot(x0 - (HARBOUR.x0 + 60), z0 - (HARBOUR.z0 + 72)) < 20 ||
      Math.hypot(x0 - (HARBOUR.x0 + 60), z0 - (HARBOUR.z0 + 178)) < 20,
  },
  {
    id: "lookout",
    name: "Lookout Crest",
    x: 368,
    z: 320,
    matches: (x0, z0) => x0 > PARK.x0 && x0 < PARK.x1 && z0 > PARK.z0 && z0 < PARK.z1,
  },
  {
    id: "south-shore-leap",
    name: "South Shore Leap",
    x: -145,
    z: 795,
    matches: (x0, z0) => Math.hypot(x0 - -145, z0 - 795) < 28,
  },
  {
    id: "meadows-kicker",
    name: "Meadows Kicker",
    x: 735,
    z: 455,
    matches: (x0, z0) => Math.hypot(x0 - 735, z0 - 455) < 28,
  },
  {
    id: "port-headland",
    name: "Port Headland",
    x: 1185,
    z: 845,
    matches: (x0, z0) => Math.hypot(x0 - 1185, z0 - 845) < 28,
  },
];

const SECRETS: readonly SecretDef[] = [
  { id: "pins", title: "Strike!", detail: "All ten down in the Harbour.", area: "the Harbour" },
  { id: "fountain", title: "Fountain show", detail: "Theatre Row Plaza put on a show.", area: "Downtown" },
  { id: "duck", title: "Quack!", detail: "The giant river duck answered back.", area: "the river" },
  { id: "loop", title: "Upside down", detail: "Clean through the Harbour loop.", area: "the Harbour" },
  { id: "cafe", title: "Secret café", detail: "Fresh cup in Old Town's back alley.", area: "Old Town" },
  { id: "echo", title: "Harbour echo", detail: "Ships across the water answered back.", area: "Riverside" },
  { id: "spray", title: "Fresh coat", detail: "New paint from Downtown's back alley.", area: "Downtown" },
  { id: "cranes", title: "Crane threader", detail: "Clean through both gantry cranes.", area: "the Harbour" },
  { id: "raft", title: "Castaway", detail: "Landed on the river raft.", area: "the river" },
];

const TRAPS_KEY = "city-driving.traps.v1";
const JUMPS_KEY = "city-driving.jumps.v1";
const SECRETS_KEY = "city-driving.secrets.v1";

const TRAP_MIN_SPEED = 10; // 36 km/h
const TRAP_COOLDOWN = 6;
const PIN_RESTORE_DISTANCE = 150;

// Secret 1: Harbour bowling alley
const PINS_ORIGIN = { x: -472, z: 280 };
const PIN_HALF_H = 0.85;
const PIN_RADIUS = 0.34;

// Secret 2: Theatre Row Plaza fountain
const FOUNTAIN_POS = { x: 57, z: -287 };

// Secret 3: Giant River Duck (north channel between Central Ave x=0 and Garden St x=220;
// 110+ m clear of bridges, 312 m clear of Long Drop/raft, 10+ m clear of barge lane at z=10)
const DUCK_POS = { x: 112, z: -9 };

// Secret 5: Old Town Drive-Thru Espresso Alley (block i=1, j=2; 8 m wide east-west alley)
const CAFE_POS = { x: -350, z: -287 };

// Secret 6: Riverside South Quay promenade foghorn echo
const ECHO_POS = { x: 57, z: 41.2 };

// Secret 7: Downtown Spray Booth Alley (block i=4, j=1; 8 m wide east-west alley)
const SPRAY_POS = { x: -52, z: -375 };
const SPRAY_PALETTE = [
  0x2aa86b, // emerald
  0x8b46c4, // violet
  0xe3a825, // gold
  0x2482c8, // cobalt
  0xd9487a, // magenta
  0xe06024, // tangerine
  0x22a6a6, // turquoise
  0xc9342b, // crimson
  0x5f9c2e, // lime
  0xebebe3, // pearl white
];

// Secret 8: Harbour gantry cranes (from city.ts)
const CRANE_A = { x: HARBOUR.x0 + 100, z: HARBOUR.z1 - 60 };
const CRANE_B = { x: HARBOUR.x0 + 160, z: HARBOUR.z1 - 60 };

// Secret 9: River raft on the Long Drop line
const RAFT_POS = { x: -200, z: 10 };
const RAFT_DECK_Y = RIVER.waterY + 2.15;
const RAFT_HALF_X = 6.5;
const RAFT_HALF_Z = 9.5;

/** Keeps procedural alley clutter clear of hidden back-alley spots. */
export function clearOfSurpriseSpots(p: { x: number; z: number }): boolean {
  return (
    Math.hypot(p.x - CAFE_POS.x, p.z - CAFE_POS.z) > 15 &&
    Math.hypot(p.x - SPRAY_POS.x, p.z - SPRAY_POS.z) > 15
  );
}

interface SavedRecords {
  found: string[];
  best: Record<string, Record<string, number>>;
}

interface PinBody {
  index: number;
  body: RAPIER.RigidBody;
  home: THREE.Vector3;
  moved: boolean;
}

const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const _identityQuat = new THREE.Quaternion();

export class Surprises {
  onToast: (toast: DiscoveryToast) => void = () => {};
  onTrapFlash: () => void = () => {};
  onTrapReward: (info: { firstEver: boolean; isBest: boolean; kmh: number }) => void = () => {};
  onSecret: () => void = () => {};
  onSecretFound: () => void = () => {};
  onClatter: () => void = () => {};
  onFountainShow: () => void = () => {};
  onDuckQuack: () => void = () => {};
  onCafeBell: () => void = () => {};
  onHarbourEcho: () => void = () => {};
  onRepaint: (hex: number) => void = () => {};
  onChange: () => void = () => {};

  private readonly traps: SavedRecords;
  private readonly jumps: SavedRecords;
  private readonly secretsFound: Set<SecretId>;

  private readonly trapCooldowns = new Map<string, number>();
  private readonly flashMesh: THREE.Mesh;
  private readonly flashMaterial: THREE.MeshBasicMaterial;
  private flashTimer = 0;

  // Secret 1: bowling pins
  private readonly pinMesh: THREE.InstancedMesh;
  private readonly pins: PinBody[] = [];
  private pinsDirty = false;
  private pinsTouched = false;
  private pinsSleepNext = false;
  private strikeReported = false;

  // Secret 2: musical fountain
  private readonly fountainJets: THREE.Mesh[] = [];
  private readonly fountainGroup: THREE.Group;
  private fountainHonks: number[] = [];
  private fountainShowTimer = 0;
  private fountainCooldown = 0;

  // Secret 3: giant river duck
  private readonly duckGroup: THREE.Group;
  private duckBounceTimer = 0;
  private duckCooldown = 0;

  // Secret 4: loop-the-loop
  private loopInverted = false;
  private loopWindow = 0;
  private loopCooldown = 0;

  // Secret 5: espresso alley
  private readonly cafeLights: THREE.MeshBasicMaterial;
  private cafeTwinkleTimer = 0;
  private cafeCooldown = 0;

  // Secret 6: quay foghorn echo
  private echoHonks: number[] = [];
  private echoCooldown = 0;

  // Secret 7: spray booth alley
  private readonly sprayRollers: THREE.Mesh[] = [];
  private readonly sprayRollerMat: THREE.MeshBasicMaterial;
  private sprayCooldown = 0;
  private sprayIndex = 0;

  // Secret 8: gantry cranes
  private firstCrane: "A" | "B" | null = null;
  private craneWindow = 0;
  private craneCooldown = 0;

  // Secret 9: river raft
  private raftCooldown = 0;

  private readonly heightAt: (x: number, z: number) => number;
  private simTime = 0;

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
    heightAt: (x: number, z: number) => number = () => 0,
  ) {
    this.heightAt = heightAt;
    this.traps = loadRecords(TRAPS_KEY, SPEED_TRAPS.map((t) => t.id));
    this.jumps = loadRecords(JUMPS_KEY, NAMED_JUMPS.map((j) => j.id));
    this.secretsFound = loadSecrets();

    this.buildSpeedTraps(scene);

    this.flashMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.flashMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), this.flashMaterial);
    this.flashMesh.visible = false;
    scene.add(this.flashMesh);

    this.pinMesh = this.buildPins(scene, rapier, world);
    this.fountainGroup = this.buildFountainJets(scene);
    this.duckGroup = this.buildRiverDuck(scene);
    this.cafeLights = this.buildCafeAlley(scene);
    this.buildEchoPost(scene);
    this.sprayRollerMat = this.buildSprayBooth(scene);
    this.buildRaft(scene, rapier, world);
  }

  /** Clears transient secret trackers (call on car reset, switch, or race start). */
  resetTransient(): void {
    this.loopInverted = false;
    this.loopWindow = 0;
    this.firstCrane = null;
    this.craneWindow = 0;
    this.fountainHonks = [];
    this.echoHonks = [];
  }

  /** Called when the player honks (`H`). Checks horn-triggered secrets while free driving. */
  onHorn(position: THREE.Vector3, speed: number, roaming: boolean): void {
    if (!roaming) return;
    const now = this.simTime;

    // Secret 2: Musical Fountain (3 honks within 4 s near Theatre Row Plaza fountain)
    if (this.fountainCooldown <= 0 && Math.hypot(position.x - FOUNTAIN_POS.x, position.z - FOUNTAIN_POS.z) < 25) {
      this.fountainHonks = this.fountainHonks.filter((t) => now - t < 4);
      this.fountainHonks.push(now);
      if (this.fountainHonks.length >= 3) {
        this.fountainHonks = [];
        this.fountainShowTimer = 6.5;
        this.fountainCooldown = 8;
        this.onFountainShow();
        this.discoverSecret("fountain", false);
      }
    }

    // Secret 3: Giant River Duck (honk from the river quay beside it OR from Hill Park Lookout)
    const nearDuck = Math.hypot(position.x - DUCK_POS.x, position.z - DUCK_POS.z) < 78;
    const atLookout = Math.hypot(position.x - LOOKOUT.x, position.z - LOOKOUT.z) < 36;
    if (this.duckCooldown <= 0 && (nearDuck || atLookout)) {
      this.duckBounceTimer = 2.6;
      this.duckCooldown = 6;
      this.onDuckQuack();
      this.discoverSecret("duck", false);
    }

    // Secret 5: Drive-Thru Espresso Alley (pull up inside the Old Town alley and honk)
    if (
      this.cafeCooldown <= 0 &&
      speed < 8.5 &&
      Math.hypot(position.x - CAFE_POS.x, position.z - CAFE_POS.z) < 12
    ) {
      this.cafeTwinkleTimer = 5;
      this.cafeCooldown = 8;
      this.onCafeBell();
      this.discoverSecret("cafe", false);
    }

    // Secret 6: Quay Foghorn Echo (2 honks within 4 s on South Quay promenade)
    const onSouthQuay = Math.abs(position.x - ECHO_POS.x) < 32 && position.z > 40 && position.z < 79;
    if (this.echoCooldown <= 0 && onSouthQuay) {
      this.echoHonks = this.echoHonks.filter((t) => now - t < 4);
      this.echoHonks.push(now);
      if (this.echoHonks.length >= 2) {
        this.echoHonks = [];
        this.echoCooldown = 8;
        this.onHarbourEcho();
        this.discoverSecret("echo", false);
      }
    }
  }

  /** Fixed 60 Hz step. Nothing triggers or toasts during a race or countdown. */
  step(
    dt: number,
    roaming: boolean,
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    speed: number,
    wheelsOnGround: number,
    jolt: number,
    car: CarSpec,
  ): void {
    this.simTime += dt;
    this.stepPins(roaming, position);

    if (this.flashTimer > 0) this.flashTimer = Math.max(0, this.flashTimer - dt);
    if (this.fountainShowTimer > 0) this.fountainShowTimer = Math.max(0, this.fountainShowTimer - dt);
    if (this.fountainCooldown > 0) this.fountainCooldown = Math.max(0, this.fountainCooldown - dt);
    if (this.duckBounceTimer > 0) this.duckBounceTimer = Math.max(0, this.duckBounceTimer - dt);
    if (this.duckCooldown > 0) this.duckCooldown = Math.max(0, this.duckCooldown - dt);
    if (this.loopCooldown > 0) this.loopCooldown = Math.max(0, this.loopCooldown - dt);
    if (this.cafeTwinkleTimer > 0) this.cafeTwinkleTimer = Math.max(0, this.cafeTwinkleTimer - dt);
    if (this.cafeCooldown > 0) this.cafeCooldown = Math.max(0, this.cafeCooldown - dt);
    if (this.echoCooldown > 0) this.echoCooldown = Math.max(0, this.echoCooldown - dt);
    if (this.sprayCooldown > 0) this.sprayCooldown = Math.max(0, this.sprayCooldown - dt);
    if (this.craneCooldown > 0) this.craneCooldown = Math.max(0, this.craneCooldown - dt);
    if (this.raftCooldown > 0) this.raftCooldown = Math.max(0, this.raftCooldown - dt);
    for (const [id, left] of this.trapCooldowns) {
      if (left <= dt) this.trapCooldowns.delete(id);
      else this.trapCooldowns.set(id, left - dt);
    }

    if (!roaming) {
      this.resetTransient();
      return;
    }

    this.stepSpeedTraps(position, speed, car);
    this.stepLoopSecret(dt, position, quaternion, wheelsOnGround);
    this.stepSpraySecret(position);
    this.stepCraneSecret(dt, position, jolt);
    this.stepRaftSecret(position, wheelsOnGround);
  }

  render(cameraPosition: THREE.Vector3, seconds = 0): void {
    const pinDist = Math.hypot(cameraPosition.x - PINS_ORIGIN.x, cameraPosition.z - PINS_ORIGIN.z);
    this.pinMesh.visible = pinDist < 240;
    if (this.pinsDirty) {
      this.pinMesh.instanceMatrix.needsUpdate = true;
      this.pinsDirty = false;
    }
    if (this.flashTimer > 0) {
      this.flashMesh.visible = true;
      this.flashMesh.lookAt(cameraPosition);
      this.flashMaterial.opacity = Math.min(0.92, (this.flashTimer / 0.32) * 0.92);
    } else if (this.flashMesh.visible) {
      this.flashMesh.visible = false;
    }

    // Secret 2: Fountain jets
    if (this.fountainShowTimer > 0) {
      this.fountainGroup.visible = true;
      const env = Math.min(1, this.fountainShowTimer / 1.0);
      this.fountainJets.forEach((jet, i) => {
        const wave = i === 0
          ? 0.72 + 0.28 * Math.sin(seconds * 7)
          : 0.45 + 0.55 * Math.max(0, Math.sin(seconds * 5.2 - i * 0.78));
        const h = (i === 0 ? 9.5 : 5.8) * wave * env;
        jet.scale.set(1, Math.max(0.05, h), 1);
        jet.position.y = 0.8 + h * 0.5;
      });
    } else if (this.fountainGroup.visible) {
      this.fountainGroup.visible = false;
    }

    // Secret 3: River duck gentle bob + excited hop
    const hop = this.duckBounceTimer > 0 ? Math.abs(Math.sin(seconds * 11)) * 1.4 * Math.min(1, this.duckBounceTimer) : 0;
    this.duckGroup.position.set(DUCK_POS.x, RIVER.waterY + 0.15 + Math.sin(seconds * 1.6) * 0.18 + hop, DUCK_POS.z);
    this.duckGroup.rotation.z = Math.sin(seconds * 1.2) * 0.06;
    this.duckGroup.rotation.x = Math.cos(seconds * 1.5) * 0.04;

    // Secret 5: Espresso alley string lights twinkle
    if (this.cafeTwinkleTimer > 0) {
      const bright = Math.floor(seconds * 6) % 2 === 0;
      this.cafeLights.color.setHex(bright ? 0xfff5c0 : 0xffb84a);
    } else {
      this.cafeLights.color.setHex(0xffdf8e);
    }

    // Secret 7: Spray booth rollers spin continuously when nearby
    if (Math.hypot(cameraPosition.x - SPRAY_POS.x, cameraPosition.z - SPRAY_POS.z) < 160) {
      for (const roller of this.sprayRollers) roller.rotation.y = seconds * 2.4;
      this.sprayRollerMat.color.setHex(SPRAY_PALETTE[Math.floor(seconds * 0.7) % SPRAY_PALETTE.length]);
    }
  }

  /** Evaluates a landed jump, updates named jump records, and returns toast text. */
  recordJump(
    x0: number,
    z0: number,
    z1: number,
    metres: number,
    car: CarSpec,
    isOverallBest: boolean,
  ): DiscoveryToast {
    const cleared = (z0 > RIVER.z1 - 8 && z1 < RIVER.z0) || (z0 < RIVER.z0 + 8 && z1 > RIVER.z1);
    const rounded = Math.round(metres);
    const jump = NAMED_JUMPS.find((j) => j.matches(x0, z0)) ?? null;
    if (!jump) {
      return {
        title: cleared ? "River cleared" : `${rounded} m jump`,
        detail: isOverallBest
          ? cleared
            ? `${rounded} m, your longest jump`
            : "Your longest yet"
          : cleared
            ? `${rounded} m`
            : "",
        reward: isOverallBest
          ? { amount: 100, label: cleared ? "River jump record" : "Jump record" }
          : { amount: 40, label: cleared ? "River cleared" : "Big jump" },
      };
    }

    const firstEver = !this.jumps.found.includes(jump.id);
    if (firstEver) this.jumps.found.push(jump.id);
    const carBests = (this.jumps.best[jump.id] ??= {});
    const prev = carBests[car.id] ?? null;
    const isCarBest = prev === null || metres > prev + 0.5;
    if (isCarBest) carBests[car.id] = +metres.toFixed(1);
    if (firstEver || isCarBest) {
      saveRecords(JUMPS_KEY, this.jumps);
      this.onChange();
    }

    const title = cleared ? `River cleared · ${rounded} m` : `${jump.name} · ${rounded} m`;
    let detail: string;
    if (firstEver) {
      detail = `Jump found (${this.jumps.found.length} of ${NAMED_JUMPS.length})`;
    } else if (isOverallBest) {
      detail = `Your longest jump yet in the ${car.name}`;
    } else if (prev === null) {
      detail = `First jump here in the ${car.name}`;
    } else if (isCarBest) {
      detail = `New best in the ${car.name} (+${Math.round(metres - prev)} m)`;
    } else {
      detail = `Best in the ${car.name}: ${Math.round(prev)} m`;
    }
    const reward = firstEver
      ? { amount: 175, label: "Jump found" }
      : isCarBest || isOverallBest
        ? { amount: 100, label: "Jump record" }
        : { amount: 40, label: jump.name };
    return { title, detail, fanfare: firstEver, reward };
  }

  /** Compact counts + one vague area hint for the map panel (no spoilers). */
  summary(): DiscoverySummary {
    const unfoundAreas: string[] = [];
    for (const s of SECRETS) {
      if (!this.secretsFound.has(s.id) && !unfoundAreas.includes(s.area)) unfoundAreas.push(s.area);
    }
    let hint: string | null = null;
    if (unfoundAreas.length > 0) {
      hint = `More secrets to find around ${unfoundAreas[0]}.`;
    }
    return {
      trapsFound: this.traps.found.length,
      trapsTotal: SPEED_TRAPS.length,
      jumpsFound: this.jumps.found.length,
      jumpsTotal: NAMED_JUMPS.length,
      secretsFound: this.secretsFound.size,
      secretsTotal: SECRETS.length,
      hint,
    };
  }

  /** Only traps that have been found appear on the full map. */
  foundTraps(carId: CarId): MapTrapMarker[] {
    return SPEED_TRAPS.filter((t) => this.traps.found.includes(t.id)).map((t) => ({
      x: t.x,
      z: t.z,
      name: t.name,
      bestKmh: this.traps.best[t.id]?.[carId] ?? null,
    }));
  }

  /** Only named jumps that have been found appear on the full map. */
  foundJumps(carId: CarId): MapJumpMarker[] {
    return NAMED_JUMPS.filter((j) => this.jumps.found.includes(j.id)).map((j) => ({
      x: j.x,
      z: j.z,
      name: j.name,
      bestMetres: this.jumps.best[j.id]?.[carId] ?? null,
      onBaseMap: Boolean(j.onBaseMap),
    }));
  }

  // --- Speed traps ---------------------------------------------------------

  private buildSpeedTraps(scene: THREE.Scene): void {
    const posts = new Batch();
    const stripes = new Batch();
    const postColor = 0x3b4148;
    const boxColor = 0xe5b126;
    const lensColor = 0x1c2228;
    const stripeColor = 0xe8e6de;

    for (const trap of SPEED_TRAPS) {
      const half = trap.width / 2;
      const alongX = trap.axis === "x";
      const baseY = this.heightAt(trap.x, trap.z);
      for (const side of [-1, 1]) {
        const px = alongX ? trap.x : trap.x + side * (half + 0.9);
        const pz = alongX ? trap.z + side * (half + 0.9) : trap.z;
        const postY = this.heightAt(px, pz);
        posts.box(px - 0.12, postY - 0.5, pz - 0.12, px + 0.12, postY + 3.6, pz + 0.12, postColor);
        posts.box(px - 0.28, postY + 3.3, pz - 0.28, px + 0.28, postY + 4.15, pz + 0.28, boxColor);
        posts.box(px - 0.18, postY + 3.55, pz - 0.3, px + 0.18, postY + 3.9, pz + 0.3, lensColor);
      }
      for (const offset of [-0.55, 0.55]) {
        if (alongX) {
          stripes.flat(trap.x + offset - 0.12, trap.z - half + 0.6, trap.x + offset + 0.12, trap.z + half - 0.6, baseY + 0.055, stripeColor);
        } else {
          stripes.flat(trap.x - half + 0.6, trap.z + offset - 0.12, trap.x + half - 0.6, trap.z + offset + 0.12, baseY + 0.055, stripeColor);
        }
      }
    }

    scene.add(new THREE.Mesh(posts.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));
    scene.add(
      new THREE.Mesh(
        stripes.build(),
        new THREE.MeshLambertMaterial({
          vertexColors: true,
          polygonOffset: true,
          polygonOffsetFactor: -3,
          polygonOffsetUnits: -3,
        }),
      ),
    );
  }

  private stepSpeedTraps(position: THREE.Vector3, speed: number, car: CarSpec): void {
    if (speed < TRAP_MIN_SPEED) return;
    for (const trap of SPEED_TRAPS) {
      if (this.trapCooldowns.has(trap.id)) continue;
      const along = trap.axis === "x" ? Math.abs(position.x - trap.x) : Math.abs(position.z - trap.z);
      if (along > 2.8) continue;
      const across = trap.axis === "x" ? Math.abs(position.z - trap.z) : Math.abs(position.x - trap.x);
      if (across > trap.width / 2 + 1.5) continue;

      this.trapCooldowns.set(trap.id, TRAP_COOLDOWN);
      const kmh = Math.round(speed * 3.6);
      const firstEver = !this.traps.found.includes(trap.id);
      if (firstEver) this.traps.found.push(trap.id);
      const carBests = (this.traps.best[trap.id] ??= {});
      const prev = carBests[car.id] ?? null;
      const isBest = prev === null || kmh > prev;
      if (isBest) carBests[car.id] = kmh;
      if (firstEver || isBest) {
        saveRecords(TRAPS_KEY, this.traps);
        this.onChange();
      }

      const half = trap.width / 2 + 0.9;
      const flashY = this.heightAt(trap.x, trap.z) + 3.75;
      if (trap.axis === "x") {
        const side = position.z >= trap.z ? 1 : -1;
        this.flashMesh.position.set(trap.x, flashY, trap.z + side * half);
      } else {
        const side = position.x >= trap.x ? 1 : -1;
        this.flashMesh.position.set(trap.x + side * half, flashY, trap.z);
      }
      this.flashTimer = 0.32;
      this.onTrapFlash();
      this.onTrapReward({ firstEver, isBest, kmh });

      let detail: string;
      if (firstEver) detail = `Speed trap found (${this.traps.found.length} of ${SPEED_TRAPS.length})`;
      else if (prev === null) detail = `First time here in the ${car.name}`;
      else if (isBest) detail = `New best in the ${car.name} (+${kmh - prev} km/h)`;
      else detail = `Best in the ${car.name}: ${prev} km/h`;

      this.onToast({ title: `${kmh} km/h · ${trap.name}`, detail });
      return;
    }
  }

  // --- Secret 1: Harbour giant bowling pins --------------------------------

  private buildPins(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
  ): THREE.InstancedMesh {
    const geometry = mergeGeometries([
      tinted(new THREE.CylinderGeometry(0.24, 0.32, 0.9, 6), 0xf4f1e8, -0.4),
      tinted(new THREE.CylinderGeometry(0.15, 0.24, 0.38, 6), 0xf4f1e8, 0.24),
      tinted(new THREE.CylinderGeometry(0.17, 0.17, 0.12, 6), 0xc8352a, 0.22),
      tinted(new THREE.CylinderGeometry(0.16, 0.16, 0.09, 6), 0xc8352a, 0.4),
      tinted(new THREE.IcosahedronGeometry(0.22, 0), 0xf4f1e8, 0.65),
    ]);
    const mesh = new THREE.InstancedMesh(
      geometry,
      new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
      10,
    );
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(mesh);

    let index = 0;
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col <= row; col++) {
        const x = PINS_ORIGIN.x + (col - row / 2) * 1.25;
        const z = PINS_ORIGIN.z + row * 1.35;
        const home = new THREE.Vector3(x, PIN_HALF_H + 0.02, z);
        const body = world.createRigidBody(
          rapier.RigidBodyDesc.dynamic()
            .setTranslation(home.x, home.y, home.z)
            .setLinearDamping(0.25)
            .setAngularDamping(0.55)
            .setSleeping(true),
        );
        world.createCollider(
          rapier.ColliderDesc.cylinder(PIN_HALF_H, PIN_RADIUS).setMass(10).setFriction(0.45).setRestitution(0.25),
          body,
        );
        this.pins.push({ index, body, home, moved: false });
        mesh.setMatrixAt(index, _matrix.compose(home, _identityQuat, _one));
        index++;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    return mesh;
  }

  private stepPins(roaming: boolean, player: THREE.Vector3): void {
    if (this.pinsSleepNext) {
      for (const pin of this.pins) {
        pin.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
        pin.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
        pin.body.sleep();
      }
      this.pinsSleepNext = false;
    }
    let down = 0;
    let newlyHit = false;
    for (const pin of this.pins) {
      if (!pin.body.isSleeping()) {
        const t = pin.body.translation();
        const r = pin.body.rotation();
        _position.set(t.x, t.y, t.z);
        _quaternion.set(r.x, r.y, r.z, r.w);
        this.pinMesh.setMatrixAt(pin.index, _matrix.compose(_position, _quaternion, _one));
        this.pinsDirty = true;
        if (!pin.moved && _position.distanceToSquared(pin.home) > 0.08) {
          pin.moved = true;
          this.pinsTouched = true;
          newlyHit = true;
        }
      }
      if (pin.moved) {
        const t = pin.body.translation();
        const r = pin.body.rotation();
        const upY = 1 - 2 * (r.x * r.x + r.z * r.z);
        const dist = Math.hypot(t.x - pin.home.x, t.z - pin.home.z);
        if (upY < 0.82 || dist > 1.2) down++;
      }
    }
    if (newlyHit) this.onClatter();

    if (roaming && down === this.pins.length && !this.strikeReported) {
      this.strikeReported = true;
      this.discoverSecret("pins");
    }

    if (this.pinsTouched && Math.hypot(player.x - PINS_ORIGIN.x, player.z - PINS_ORIGIN.z) > PIN_RESTORE_DISTANCE) {
      for (const pin of this.pins) {
        pin.body.setTranslation(pin.home, true);
        pin.body.setRotation(_identityQuat, true);
        pin.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
        pin.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
        pin.moved = false;
        this.pinMesh.setMatrixAt(pin.index, _matrix.compose(pin.home, _identityQuat, _one));
      }
      this.pinsSleepNext = true;
      this.pinsDirty = true;
      this.pinsTouched = false;
      this.strikeReported = false;
    }
  }

  // --- Secret 2: Theatre Row Plaza musical fountain ------------------------

  private buildFountainJets(scene: THREE.Scene): THREE.Group {
    const group = new THREE.Group();
    group.position.set(FOUNTAIN_POS.x, 0, FOUNTAIN_POS.z);
    group.visible = false;
    const mat = new THREE.MeshBasicMaterial({ color: 0xb7ebff, transparent: true, opacity: 0.78 });
    const geo = new THREE.CylinderGeometry(0.18, 0.34, 1, 7);

    const center = new THREE.Mesh(geo, mat);
    center.position.set(0, 1, 0);
    group.add(center);
    this.fountainJets.push(center);

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const jet = new THREE.Mesh(geo, mat);
      jet.position.set(Math.cos(a) * 2.1, 1, Math.sin(a) * 2.1);
      jet.rotation.z = -Math.cos(a) * 0.16;
      jet.rotation.x = Math.sin(a) * 0.16;
      group.add(jet);
      this.fountainJets.push(jet);
    }
    scene.add(group);
    return group;
  }

  // --- Secret 3: Giant River Duck ------------------------------------------

  private buildRiverDuck(scene: THREE.Scene): THREE.Group {
    const group = new THREE.Group();
    const yellow = 0xf5cb24;
    const wing = 0xe4b61b;
    const beak = 0xe86c1e;
    const eye = 0x1b2026;
    const body = mergeGeometries([
      // Chunky floating duck body (~7.2 m long, ~5.6 m wide, ~6.2 m tall)
      tinted(new THREE.BoxGeometry(5.2, 2.7, 6.8), yellow, 1.35),
      tinted(new THREE.BoxGeometry(4.4, 1.1, 5.4), yellow, 2.9),
      // Cute upturned tail
      tinted(new THREE.BoxGeometry(2.8, 1.7, 1.8).rotateX(-0.45), yellow, 2.5, 0, 3.3),
      // Wings
      tinted(new THREE.BoxGeometry(0.7, 1.5, 3.8), wing, 1.8, -2.85, 0.2),
      tinted(new THREE.BoxGeometry(0.7, 1.5, 3.8), wing, 1.8, 2.85, 0.2),
      // Round-ish low-poly head facing south-east toward Lookout & South Quay
      tinted(new THREE.IcosahedronGeometry(1.75, 1), yellow, 4.65, 0, -1.9),
      // Orange bill
      tinted(new THREE.BoxGeometry(1.7, 0.65, 1.8), beak, 4.3, 0, -3.7),
      // Eyes
      tinted(new THREE.BoxGeometry(0.36, 0.36, 0.36), eye, 5.15, -1.35, -2.7),
      tinted(new THREE.BoxGeometry(0.36, 0.36, 0.36), eye, 5.15, 1.35, -2.7),
    ]);
    group.add(new THREE.Mesh(body, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
    group.position.set(DUCK_POS.x, RIVER.waterY + 0.15, DUCK_POS.z);
    // Angle slightly toward Lookout (southeast) so it greets you from the hill and the quays.
    group.rotation.y = -Math.PI * 0.72;
    scene.add(group);
    return group;
  }

  // --- Secret 4: Harbour loop-the-loop -------------------------------------

  private stepLoopSecret(
    dt: number,
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    wheelsOnGround: number,
  ): void {
    if (this.loopCooldown > 0) return;
    const inLoop =
      position.x > HARBOUR.x0 + 10 &&
      position.x < HARBOUR.x0 + 54 &&
      position.z > HARBOUR.z1 - 125 &&
      position.z < HARBOUR.z1 - 15;
    const upY = 1 - 2 * (quaternion.x * quaternion.x + quaternion.z * quaternion.z);

    if (inLoop && upY < -0.45 && position.y > 7.5) {
      this.loopInverted = true;
      this.loopWindow = 8;
      return;
    }
    if (!this.loopInverted) return;
    this.loopWindow -= dt;
    if (this.loopWindow <= 0) {
      this.loopInverted = false;
      return;
    }
    if (upY > 0.78 && wheelsOnGround >= 3 && position.y < 2.6) {
      this.loopInverted = false;
      this.loopCooldown = 12;
      this.discoverSecret("loop");
    }
  }

  // --- Secret 5: Old Town Drive-Thru Espresso Alley ------------------------

  private buildCafeAlley(scene: THREE.Scene): THREE.MeshBasicMaterial {
    const batch = new Batch();
    const { x, z } = CAFE_POS;
    const py = KERB_HEIGHT;
    // Tucked snugly on the north edge of the 8 m alley (z = -290.9..-289.5),
    // leaving 6.4 m clear drive-through width for all 5 cars including the bus.
    const cz = z - 3.2;
    batch.box(x - 2.1, py, cz - 0.65, x + 2.1, py + 1.15, cz + 0.65, 0x8a4e32);
    batch.box(x - 2.2, py + 1.15, cz - 0.72, x + 2.2, py + 1.28, cz + 0.72, 0xf2ead9);
    // Espresso machine & cups on the counter
    batch.box(x - 0.9, py + 1.28, cz - 0.3, x + 0.2, py + 1.88, cz + 0.3, 0xbec5cc);
    batch.box(x + 0.6, py + 1.28, cz - 0.25, x + 1.4, py + 1.62, cz + 0.25, 0xd85a38);
    // Striped awning posts & canopy (well clear of the driving lane)
    for (const sx of [-2.0, 2.0]) {
      batch.box(x + sx - 0.08, py + 1.2, cz - 0.55, x + sx + 0.08, py + 2.75, cz - 0.4, 0x3b4046);
      batch.box(x + sx - 0.08, py + 1.2, cz + 0.4, x + sx + 0.08, py + 2.75, cz + 0.55, 0x3b4046);
    }
    for (let s = 0; s < 6; s++) {
      const ax0 = x - 2.3 + s * (4.6 / 6);
      const ax1 = ax0 + 4.6 / 6;
      batch.box(ax0, py + 2.65, cz - 0.85, ax1, py + 2.9, cz + 1.15, s % 2 === 0 ? 0xc93c2b : 0xf4efe4);
    }
    // String-light cables strung high across the alley (y = 4.85 m, well above the bus)
    for (const dx of [-5.5, 0, 5.5]) {
      batch.box(x + dx - 0.04, 4.85, z - 3.9, x + dx + 0.04, 4.92, z + 3.9, 0x2c3036);
    }
    scene.add(new THREE.Mesh(batch.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));

    // Warm string-light bulbs
    const lightMat = new THREE.MeshBasicMaterial({ color: 0xffdf8e });
    const bulbs: THREE.BufferGeometry[] = [];
    for (const dx of [-5.5, 0, 5.5]) {
      for (const dz of [-2.8, -1.4, 0, 1.4, 2.8]) {
        bulbs.push(new THREE.BoxGeometry(0.2, 0.24, 0.2).toNonIndexed().translate(x + dx, 4.72, z + dz));
      }
    }
    scene.add(new THREE.Mesh(mergeGeometries(bulbs), lightMat));
    return lightMat;
  }

  // --- Secret 6: Riverside Quay Foghorn Echo post --------------------------

  private buildEchoPost(scene: THREE.Scene): void {
    const batch = new Batch();
    const { x, z } = ECHO_POS;
    const py = KERB_HEIGHT;
    batch.box(x - 0.22, py, z - 0.22, x + 0.22, py + 1.55, z + 0.22, 0x3f4952);
    batch.box(x - 0.34, py + 1.4, z - 0.48, x + 0.34, py + 1.95, z + 0.24, 0xc79a3b);
    batch.box(x - 0.44, py + 1.32, z - 0.62, x + 0.44, py + 2.04, z - 0.48, 0xdcb24d);
    scene.add(new THREE.Mesh(batch.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));
  }

  // --- Secret 7: Downtown Spray Booth Alley --------------------------------

  private buildSprayBooth(scene: THREE.Scene): THREE.MeshBasicMaterial {
    const batch = new Batch();
    const { x, z } = SPRAY_POS;
    const py = KERB_HEIGHT;
    // Striped gantry arch spanning the 8 m alley (pillars at z ± 3.65, 6.4 m clear opening,
    // overhead beam at y = 4.45 m so every car including the 3.1 m tall bus glides right through).
    for (const side of [-1, 1]) {
      const pz = z + side * 3.65;
      batch.box(x - 0.45, py, pz - 0.35, x + 0.45, py + 4.45, pz + 0.35, 0x353b42);
      for (let sy = 0; sy < 4; sy++) {
        batch.box(x - 0.48, py + 0.5 + sy * 0.95, pz - 0.38, x + 0.48, py + 0.9 + sy * 0.95, pz + 0.38, sy % 2 === 0 ? 0xf2c63d : 0x262a2e);
      }
    }
    batch.box(x - 0.55, py + 4.35, z - 4.0, x + 0.55, py + 4.95, z + 4.0, 0x2f353c);
    for (let s = 0; s < 6; s++) {
      const sz0 = z - 3.6 + s * 1.2;
      batch.box(x - 0.6, py + 4.48, sz0, x + 0.6, py + 4.82, sz0 + 0.95, SPRAY_PALETTE[s % SPRAY_PALETTE.length]);
    }
    // Painted threshold stripes on the alley paving
    batch.flat(x - 2.6, z - 3.1, x + 2.6, z + 3.1, py + 0.015, 0x454a52);
    for (let s = 0; s < 5; s++) {
      const sz = z - 2.6 + s * 1.3;
      batch.flat(x - 0.5, sz - 0.25, x + 0.5, sz + 0.25, py + 0.022, SPRAY_PALETTE[s]);
    }
    scene.add(new THREE.Mesh(batch.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));

    // Glowing spinning paint rollers tucked beside the pillars (outside the 6.2 m opening)
    const rollerMat = new THREE.MeshBasicMaterial({ color: SPRAY_PALETTE[0] });
    const rollerGeo = new THREE.CylinderGeometry(0.28, 0.28, 2.8, 8);
    for (const side of [-1, 1]) {
      const roller = new THREE.Mesh(rollerGeo, rollerMat);
      roller.position.set(x, py + 1.8, z + side * 3.18);
      scene.add(roller);
      this.sprayRollers.push(roller);
    }
    return rollerMat;
  }

  private stepSpraySecret(position: THREE.Vector3): void {
    if (this.sprayCooldown > 0) return;
    if (Math.abs(position.x - SPRAY_POS.x) < 3.6 && Math.abs(position.z - SPRAY_POS.z) < 3.8) {
      this.sprayCooldown = 7;
      const color = SPRAY_PALETTE[this.sprayIndex % SPRAY_PALETTE.length];
      this.sprayIndex++;
      this.onRepaint(color);
      this.discoverSecret("spray", false);
    }
  }

  // --- Secret 8: Harbour gantry crane slalom -------------------------------

  private stepCraneSecret(dt: number, position: THREE.Vector3, jolt: number): void {
    if (this.craneCooldown > 0) return;
    if (this.firstCrane && jolt > 2.8) {
      this.firstCrane = null;
      this.craneWindow = 0;
    }
    if (this.craneWindow > 0) {
      this.craneWindow -= dt;
      if (this.craneWindow <= 0) this.firstCrane = null;
    }

    const underA = Math.abs(position.x - CRANE_A.x) < 8.2 && Math.abs(position.z - CRANE_A.z) < 13.2;
    const underB = Math.abs(position.x - CRANE_B.x) < 8.2 && Math.abs(position.z - CRANE_B.z) < 13.2;
    if (!underA && !underB) return;

    const current: "A" | "B" = underA ? "A" : "B";
    if (!this.firstCrane) {
      this.firstCrane = current;
      this.craneWindow = 15;
    } else if (this.firstCrane !== current) {
      this.firstCrane = null;
      this.craneWindow = 0;
      this.craneCooldown = 15;
      this.discoverSecret("cranes");
    }
  }

  // --- Secret 9: Anchored river raft under Long Drop -----------------------

  private buildRaft(scene: THREE.Scene, rapier: typeof RAPIER, world: RAPIER.World): void {
    const batch = new Batch();
    const { x, z } = RAFT_POS;
    const top = RAFT_DECK_Y;
    const thickness = 0.7;

    batch.box(x - RAFT_HALF_X, top - thickness, z - RAFT_HALF_Z, x + RAFT_HALF_X, top, z + RAFT_HALF_Z, 0xa87d4f, 0x7b5835);
    for (const side of [-RAFT_HALF_X + 0.8, RAFT_HALF_X - 0.8]) {
      batch.box(x + side - 0.55, RIVER.waterY - 0.6, z - RAFT_HALF_Z - 0.4, x + side + 0.55, top - thickness + 0.1, z + RAFT_HALF_Z + 0.4, 0x5c432a);
    }
    const px = x - RAFT_HALF_X + 1.3;
    const pz = z - RAFT_HALF_Z + 1.5;
    batch.box(px - 0.16, top, pz - 0.16, px + 0.16, top + 2.4, pz + 0.16, 0x8a643d);
    for (const [dx, dz] of [[0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]]) {
      batch.box(px + dx - 0.55, top + 2.25, pz + dz - 0.55, px + dx + 0.55, top + 2.5, pz + dz + 0.55, 0x4f9142);
    }
    const cx = px + 1.8;
    const cz = pz + 0.6;
    batch.box(cx - 0.4, top, cz - 0.7, cx + 0.4, top + 0.25, cz + 0.7, 0x3b86c4);
    batch.box(cx - 0.05, top, cz - 0.05, cx + 0.05, top + 1.65, cz + 0.05, 0xe8e2d5);
    batch.box(cx - 0.9, top + 1.6, cz - 0.9, cx + 0.9, top + 1.82, cz + 0.9, 0xd84c3a);

    scene.add(new THREE.Mesh(batch.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));

    world.createCollider(
      rapier.ColliderDesc.cuboid(RAFT_HALF_X, thickness / 2, RAFT_HALF_Z)
        .setTranslation(x, top - thickness / 2, z)
        .setFriction(1),
    );
  }

  private stepRaftSecret(position: THREE.Vector3, wheelsOnGround: number): void {
    if (this.raftCooldown > 0) return;
    if (
      wheelsOnGround >= 2 &&
      Math.abs(position.x - RAFT_POS.x) < RAFT_HALF_X &&
      Math.abs(position.z - RAFT_POS.z) < RAFT_HALF_Z &&
      position.y < -1.2 &&
      position.y > RIVER.waterY + 0.8
    ) {
      this.raftCooldown = 14;
      this.discoverSecret("raft");
    }
  }

  private discoverSecret(id: SecretId, playDefaultChime = true): void {
    const def = SECRETS.find((s) => s.id === id)!;
    const first = !this.secretsFound.has(id);
    if (first) {
      this.secretsFound.add(id);
      saveSecrets(this.secretsFound);
      this.onChange();
      this.onSecretFound();
    }
    if (playDefaultChime) this.onSecret();
    this.onToast({
      title: def.title,
      detail: first ? `${def.detail} Secret ${this.secretsFound.size} of ${SECRETS.length}.` : def.detail,
      fanfare: first,
    });
  }
}

function tinted(geometry: THREE.BufferGeometry, color: number, y: number, x = 0, z = 0): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.deleteAttribute("uv");
  g.translate(x, y, z);
  const c = new THREE.Color(color);
  const colors = new Float32Array(g.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

function loadRecords(key: string, validIds: readonly string[]): SavedRecords {
  const allowed = new Set(validIds);
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "{}") as { found?: unknown; best?: unknown };
    const found = Array.isArray(raw.found)
      ? [...new Set(raw.found.filter((id): id is string => typeof id === "string" && allowed.has(id)))]
      : [];
    const best: Record<string, Record<string, number>> = {};
    if (raw.best && typeof raw.best === "object") {
      for (const [id, perCar] of Object.entries(raw.best as Record<string, unknown>)) {
        if (!allowed.has(id) || !perCar || typeof perCar !== "object") continue;
        const clean: Record<string, number> = {};
        for (const [car, value] of Object.entries(perCar as Record<string, unknown>)) {
          if (typeof value === "number" && Number.isFinite(value) && value > 0) clean[car] = value;
        }
        if (Object.keys(clean).length > 0) {
          best[id] = clean;
          if (!found.includes(id)) found.push(id);
        }
      }
    }
    return { found, best };
  } catch {
    return { found: [], best: {} };
  }
}

function saveRecords(key: string, data: SavedRecords): void {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Private mode: discoveries just aren't kept across reloads.
  }
}

function loadSecrets(): Set<SecretId> {
  const allowed = new Set<string>(SECRETS.map((s) => s.id));
  try {
    const raw = JSON.parse(localStorage.getItem(SECRETS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return new Set();
    return new Set(raw.filter((id): id is SecretId => typeof id === "string" && allowed.has(id)));
  } catch {
    return new Set();
  }
}

function saveSecrets(found: Set<SecretId>): void {
  try {
    localStorage.setItem(SECRETS_KEY, JSON.stringify([...found]));
  } catch {
    // Private mode.
  }
}

export function surprisesCutOff(blocked: (p: { x: number; z: number }) => boolean): boolean {
  return [PINS_ORIGIN, FOUNTAIN_POS, DUCK_POS, CAFE_POS, ECHO_POS, SPRAY_POS, CRANE_A, CRANE_B, RAFT_POS].some(blocked);
}

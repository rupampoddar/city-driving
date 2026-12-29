import { districtName } from "./city/plan";
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  GFX_ORDER,
  GFX_PRESETS,
  buildGfxPanel,
  effectivePixelRatio,
  loadGfx,
  persistGfx,
  type GfxName,
} from "./graphics";
import { Vehicle } from "./vehicle";
import { CarMesh } from "./car-mesh";
import { CARS, FIRST_CAR, type CarId, type CarSpec } from "./cars";
import { SkidMarks } from "./skidmarks";
import { ChaseCamera } from "./chase-camera";
import { CarAudio } from "./audio";
import { Hud, type FrameStats } from "./hud";
import { Input, type InputState } from "./input";
import { TouchControls } from "./touch";
import { buildTuningPanel, loadTuning, type Tuning } from "./tuning";
import { GhostReplay } from "./ghost";
import { GameUi } from "./game-ui";
import { DamageTracker, HoodSmoke } from "./damage";
import { Fines } from "./fines";
import { Wallet } from "./wallet";
import { Weather } from "./weather";
import { TrafficRuleTracker, loadGameMode, persistGameMode, type GameMode } from "./rules";
import { RACES, type RaceDef } from "./races";
import type { EventKind } from "./events";
import { HAZE_FAR, HAZE_NEAR, SUN_DIRECTION } from "./city/geometry";
import { KERB_GROUP } from "./city/city";
import { CityPlace } from "./places/city-place";
import { jump, onSalt, salt, trap } from "./places/desert-features";
import { DesertPlace } from "./places/desert-place";
import { MountainPlace } from "./places/mountain-place";
import { buildCorridorVisuals } from "./places/highway";
import { Garage } from "./hidden-cars";
import { GARAGE_LOCATION, GARAGE_PRICE, SHOWROOM_LOCATION } from "./showroom";
import { RouteGuide, type RouteGuideMode } from "./route-guide";
import { mountainFreeway } from "./places/mountain-features";
import { UpgradeStore, UPGRADE_META, type UpgradeKind } from "./upgrades";
import { CourierService } from "./courier";
import { StuntTracker } from "./stunts";
import { PhotoMode } from "./photo-mode";
import { CityMap } from "./map";
import { warmView } from "./places/warm-view";
import {
  CORRIDORS,
  DESERT_NAME,
  MOUNTAIN_NAME,
  activeCorridorAt,
  corridorsFor,
  desertHighway,
  placeLabel,
  type Corridor,
  type CorridorId,
  type PlaceKind,
} from "./places/route";
import type { PlayerProbe } from "./city/traffic";
import { districtAt } from "./city/layout";
import { measureView, view } from "./screen";
import { installNightLights, lampsOff, setTunnelLight } from "./city/night-lights";
import { LAND_EAST, LAND_NORTH, areaAt, nearestAnyRoad, nearestRoadIncludingClimb } from "./city/roads";

/**
 * City Driving.
 *
 * You start on a street and you drive. Everything the simulation needs happens in
 * `step`, at a fixed 60 Hz, shared by the render loop and scripted tests; the
 * frame loop only interpolates, draws and updates the screen.
 */

const FIXED_DT = 1 / 60;
const MAX_STEPS_PER_FRAME = 5;
const START = { x: 6, z: -190, yaw: 0 };
const BEST_JUMP_KEY = "city-driving.jump.v1";

const HOLD: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: 1, analog: true };

async function boot(): Promise<void> {
  const bootEl = document.getElementById("boot")!;
  const bootMsg = document.getElementById("boot-msg")!;

  await RAPIER.init();
  const params = import.meta.env.DEV ? new URLSearchParams(location.search) : null;
  const requestedPlace = params?.has("drive") ? params.get("place") : null;
  const startPlace: PlaceKind = requestedPlace === "desert" || requestedPlace === "mountain" ? requestedPlace : "city";
  bootMsg.textContent = startPlace === "desert"
    ? `Building ${DESERT_NAME}`
    : startPlace === "mountain"
      ? `Building ${MOUNTAIN_NAME}`
      : "Building the city";
  await new Promise((resolve) => setTimeout(resolve, 30)); // let that paint

  // --- Renderer ------------------------------------------------------------
  let gfxName = loadGfx();
  let preset = GFX_PRESETS[gfxName];
  let basePixelRatio = effectivePixelRatio(preset);
  let renderScale = preset.scale;

  const createRenderer = (): THREE.WebGLRenderer => {
    const r = new THREE.WebGLRenderer({
      antialias: preset.antialias,
      powerPreference: "default",
      stencil: false,
    });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.setPixelRatio(basePixelRatio * renderScale);
    r.setSize(view.width, view.height);
    document.body.append(r.domElement);
    return r;
  };
  let antialiasOn = preset.antialias;
  let renderer = createRenderer();

  // --- World ---------------------------------------------------------------
  installNightLights();
  const garage = new Garage();
  const player = new THREE.Group();
  const corridorVisuals = Object.fromEntries(
    CORRIDORS.map((corridor) => [corridor.id, buildCorridorVisuals(corridor)]),
  ) as Record<CorridorId, THREE.Group>;
  const tunnelScene = new THREE.Scene();
  tunnelScene.background = new THREE.Color(0xdfe6e4);
  tunnelScene.fog = new THREE.Fog(0xdfe6e4, HAZE_NEAR, HAZE_FAR);
  const tunnelSun = new THREE.DirectionalLight(0xffe9c8, 2.5);
  tunnelSun.position.copy(SUN_DIRECTION).multiplyScalar(200);
  tunnelScene.add(tunnelSun, new THREE.HemisphereLight(0xcfe2f5, 0x9a917f, 2.1));
  type ActivePlace = CityPlace | DesertPlace | MountainPlace;

  function createPlace(kind: PlaceKind) {
    const next: ActivePlace = kind === "city"
      ? new CityPlace(RAPIER, FIXED_DT)
      : kind === "desert"
        ? new DesertPlace(RAPIER, FIXED_DT)
        : new MountainPlace(RAPIER, FIXED_DT);
    const build = next.kind === "city" ? next.build(RAPIER, garage) : next.build(RAPIER);
    return { next, build, preparedColliders: 0 };
  }

  function mountShared(target: THREE.Scene, kind: PlaceKind, onlyCorridor?: Corridor): void {
    if (player.parent !== target) target.add(player);
    const wanted = new Set<CorridorId>(onlyCorridor ? [onlyCorridor.id] : corridorsFor(kind).map((c) => c.id));
    for (const corridor of CORRIDORS) {
      const group = corridorVisuals[corridor.id];
      if (wanted.has(corridor.id)) {
        if (group.parent !== target) target.add(group);
      } else if (group.parent === target) {
        target.remove(group);
      }
    }
  }

  function detachShared(from: THREE.Scene): void {
    if (player.parent === from) from.remove(player);
    for (const corridor of CORRIDORS) {
      const group = corridorVisuals[corridor.id];
      if (group.parent === from) from.remove(group);
    }
  }

  const first = createPlace(startPlace);
  for (const _ of first.build) { /* Initial loading screen. */ }
  let place: ActivePlace = first.next;
  let cityPlace = place.kind === "city" ? place : undefined;
  let scene = place.scene;
  mountShared(scene, place.kind);
  let world = place.world;
  let pending: ReturnType<typeof createPlace> & { corridor: Corridor; finish?: Generator<void, CityMap>; map?: CityMap } | undefined;
  let retiring: Generator<void> | undefined;
  let activeCorridor: Corridor | undefined;
  let buildFailed = false;
  let repeats = 0;

  // --- Your cars -----------------------------------------------------------
  const upgrades = new UpgradeStore();
  const baseTunings = new Map<CarId, Tuning>();
  const tuningKey = (spec: CarSpec) => (spec === FIRST_CAR ? "" : spec.id);
  const baseTuningFor = (spec: CarSpec): Tuning => {
    let tuning = baseTunings.get(spec.id);
    if (!tuning) baseTunings.set(spec.id, (tuning = loadTuning(tuningKey(spec), spec.tuning)));
    return tuning;
  };
  const tuningFor = (spec: CarSpec): Tuning => upgrades.applyTo(spec.id, baseTuningFor(spec));
  const carMeshes = new Map<CarId, CarMesh>();
  const meshFor = (spec: CarSpec): CarMesh => {
    let mesh = carMeshes.get(spec.id);
    if (!mesh) {
      mesh = new CarMesh(spec);
      const savedPaint = upgrades.of(spec.id).paint;
      if (savedPaint !== null) mesh.repaint(savedPaint);
      carMeshes.set(spec.id, mesh);
      player.add(mesh.root);
    }
    return mesh;
  };
  const vehicle = new Vehicle(
    RAPIER,
    world,
    garage.last,
    tuningFor(garage.last),
    new THREE.Vector3(START.x, garage.last.rideHeight, START.z),
    KERB_GROUP,
  );
  let carMesh = meshFor(vehicle.spec);
  const skidMarks = new SkidMarks();
  player.add(skidMarks.mesh);
  const damage = new DamageTracker();
  const hoodSmoke = new HoodSmoke();
  player.add(hoodSmoke.mesh);
  const fines = new Fines();
  const wallet = new Wallet();
  const weather = new Weather();
  const courier = new CourierService();
  const stunts = new StuntTracker();
  let gameMode: GameMode = loadGameMode();
  const rules = new TrafficRuleTracker();
  player.add(weather.rainMesh, weather.sprayMesh);
  courier.attachScene(scene);
  const routeGuide = new RouteGuide(scene, (x, z, carY) => place.heightAt(x, z, carY));
  weather.applyScene(scene, place.kind);
  weather.applyScene(tunnelScene, "tunnel");
  const ghost = new GhostReplay();
  ghost.addTo(player);

  const chase = new ChaseCamera(view.width / view.height);
  const input = new Input();
  const audio = new CarAudio();
  const ui = new GameUi();
  const refreshStatus = () => ui.status(gameMode === "chill" ? 100 : damage.conditionOf(vehicle.spec.id), wallet.balance, gameMode);
  wallet.onChange = (event) => {
    ui.money(event);
    refreshStatus();
  };
  fines.onFine = (event) => {
    audio.fine();
    wallet.breakCleanStreak();
    rules.onInfraction();
    wallet.spend(event.amount, event.label, "fine");
  };
  rules.onReward = (reward) => {
    wallet.earn(reward.amount, reward.label);
  };
  stunts.onBank = (res) => {
    wallet.earn(res.payout, res.label);
    if (res.multiplier >= 2) audio.chime([587, 784], 0.06, 0.12);
  };
  courier.onEvent = (ev) => {
    if (ev.kind === "started") {
      audio.chime([440, 587, 740], 0.06, 0.14);
      ui.toast(ev.title, ev.detail);
    } else if (ev.kind === "delivered") {
      audio.chime([523, 659, 784, 1047], 0.07, 0.18);
      if (ev.payout) wallet.earn(ev.payout, "Express delivery");
      ui.toast(ev.title, ev.detail);
    } else if (ev.kind === "bump") {
      ui.toast(ev.title, ev.detail);
    }
  };
  function* makeMap(p: ActivePlace): Generator<void, CityMap> {
    return p.kind === "city" ? yield* p.makeMap(ui.mini, ui.full) : new CityMap(ui.mini, ui.full, p.kind);
  }
  const firstMap = makeMap(place);
  let loadedMap = firstMap.next();
  while (!loadedMap.done) loadedMap = firstMap.next();
  let map = loadedMap.value;

  // The camera only cares about solid scenery, not traffic or loose props.
  const sight = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  chase.sightline = (from, to) => {
    const length = from.distanceTo(to);
    sight.origin = from;
    sight.dir = { x: (to.x - from.x) / length, y: (to.y - from.y) / length, z: (to.z - from.z) / length };
    const hit = world.castRay(sight, length + 0.4, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
    return hit ? Math.max(0, hit.timeOfImpact - 0.4) / length : 1;
  };

  // --- Developer panels ----------------------------------------------------
  const devPanels = ["perf", "telemetry", "tuning", "gfx"].map((id) => document.getElementById(id)!);
  const hud = new Hud(devPanels[0], devPanels[1], [devPanels[2], devPanels[3]]);
  const gfxPanel = buildGfxPanel(devPanels[3], gfxName, applyGfx);
  let devMode = false;
  input.onPress("F1", () => {
    devMode = !devMode;
    for (const el of devPanels) el.classList.toggle("hidden", !devMode);
    document.getElementById("game-ui")!.style.display = devMode ? "none" : "";
  });

  // --- Getting around ------------------------------------------------------
  const forward = new THREE.Vector3();
  const headingYaw = (): number => {
    forward.set(0, 0, -1).applyQuaternion(vehicle.quaternion);
    return Math.atan2(forward.x, -forward.z);
  };

  function putCar(x: number, z: number, yaw: number, carY = Infinity): void {
    vehicle.place({ x, y: place.heightAt(x, z, carY) + vehicle.spec.rideHeight, z }, yaw);
    skidMarks.lift();
    hoodSmoke.clear();
    fines.resetTransient();
    rules.reset();
    cityPlace?.traffic.clear(vehicle.position, 7 + vehicle.spec.shape.reach[1]);
    chase.snap();
    airborne = null;
    saltRun = drift = trapSide = 0;
    cityPlace?.surprises.resetTransient();
  }

  function mountTaxiSign(spec: CarSpec): void {
    if (!cityPlace) return;
    cityPlace.taxi.mountOnCar(spec.id);
    carMesh.attachRoof(cityPlace.taxi.roofSign);
  }

  /** Points everything that cares about the car at the one you are in now. */
  function settleInto(spec: CarSpec): void {
    carMesh.root.visible = false;
    carMesh = meshFor(spec);
    carMesh.root.visible = true;
    if (cityPlace?.taxi.onDuty) {
      if (spec.id === "bus" && cityPlace.taxi.mode === "taxi") {
        cityPlace.taxi.startBusDuty(vehicle.position);
        ui.toast("Bus Driver mode", "Switched from Taxi to Line 1 City Loop.");
      } else if (spec.id !== "bus" && cityPlace.taxi.mode === "bus") {
        cityPlace.taxi.stopDuty();
        ui.taxi(null);
        ui.toast("Bus duty ended", "Press J to start Taxi duty in this car.");
      }
    }
    mountTaxiSign(spec);
    carMesh.setDamage(gameMode === "chill" ? 0 : damage.damageOf(spec.id) / 100);
    // Pose it now: while paused, no frame comes along to do it.
    carMesh.update(vehicle.position, vehicle.quaternion, vehicle.wheels, vehicle.telemetry.brake > 0.05, weather.night);
    skidMarks.lift();
    hoodSmoke.clear();
    chase.rig = spec.camera;
    audio.voice = spec.voice;
    ui.setCarDialMax(spec.dialKmh ?? 200);
    probe.reach = spec.shape.reach;
    if (cityPlace) {
      cityPlace.pedestrians.reach = spec.shape.reach;
      cityPlace.races.car = spec;
      cityPlace.dealership.syncGarageCars(spec.id);
    }
    buildTuningPanel(devPanels[2], tuningKey(spec), baseTuningFor(spec), spec.tuning, (key) => {
      if (key === "mass" || key === "comHeight") vehicle.applyMassProperties();
    });
    ui.garage(garage.owned, spec, cityPlace?.hiddenCars.hints());
    if (cityPlace) ui.discoveries(cityPlace.surprises.summary());
    refreshStatus();
    cityPlace?.surprises.resetTransient();
  }

  function takeHiddenCar(spec: CarSpec): void {
    if (!cityPlace) return;
    const at = cityPlace.hiddenCars.take(spec);
    if (!at) return;
    vehicle.become(spec, tuningFor(spec));
    vehicle.place({ x: at.x, y: at.y + 0.1, z: at.z }, at.yaw);
    cityPlace.traffic.clear(vehicle.position, 7 + spec.shape.reach[1]);
    settleInto(spec);
    garage.remember(spec);
    chase.snap();
    airborne = null;
    audio.chime([523, 659, 784, 1047], 0.1);
    wallet.earn(300, "Hidden car found");
    ui.toast(spec.name, "It's yours. Press V to switch cars.");
  }

  /** On to the next car you own that has room to stand here. */
  function switchCar(): void {
    const { owned } = garage;
    const phase = cityPlace?.races.phase;
    if (owned.length < 2) return ui.toast("One car so far", "More are hidden around the city. Press M for hints.");
    if (phase === "countdown" || phase === "racing") return ui.toast("Finish the race first");
    const upright = 1 - 2 * (vehicle.quaternion.x ** 2 + vehicle.quaternion.z ** 2);
    if (vehicle.telemetry.wheelsOnGround < 2 || upright < 0.6) return ui.toast("Get your wheels on the ground first");

    const tight: string[] = [];
    const from = owned.indexOf(vehicle.spec);
    for (let i = 1; i < owned.length; i++) {
      const spec = owned[(from + i) % owned.length];
      if (!vehicle.fits(spec)) {
        tight.push(spec.name.toLowerCase());
        continue;
      }
      vehicle.become(spec, tuningFor(spec));
      settleInto(spec);
      garage.remember(spec);
      ui.toast(spec.name, tight.length ? `No room here for the ${tight.join(" or the ")}.` : "");
      return;
    }
    ui.toast("Too tight to switch here");
  }

  /** Rights the car on the nearest street, in the lane that matches its heading. */
  function backOnTheRoad(): void {
    const { x, y, z } = vehicle.position;
    const hidden = cityPlace?.city.hiddenTunnels.inside(x, y, z);
    if (hidden) {
      const yaw = headingYaw();
      const way = Math.sin(yaw) * hidden.dx - Math.cos(yaw) * hidden.dz >= 0 ? 1 : -1;
      const [dx, dz] = [hidden.dx * way, hidden.dz * way];
      putCar(hidden.x, hidden.z, Math.atan2(dx, -dz), hidden.y + 0.5);
      return;
    }
    const road = roadNear(x, z, false);
    const yaw = headingYaw();
    const way = Math.sin(yaw) * road.dx - Math.cos(yaw) * road.dz >= 0 ? 1 : -1;
    const [dx, dz] = [road.dx * way, road.dz * way];
    const lane = road.half / 2;
    putCar(road.x - dz * lane, road.z + dx * lane, Math.atan2(dx, -dz));
  }

  function roadNear(x: number, z: number, bridges = true) {
    const highway = place.road(x, z);
    if (!cityPlace || x >= LAND_EAST || z <= LAND_NORTH) return highway;
    const local = nearestAnyRoad(x, z, bridges);
    return highway.distance < local.distance ? highway : local;
  }

  function startRace(race: RaceDef, seedOffset?: number): void {
    if (!cityPlace) return;
    if (testDrive) endTestDrive("Test drive ended to join the race.");
    const { events, traffic, races, rivals, police } = cityPlace;
    events.clear();
    police.clear();
    stunts.reset();
    ui.stunt(null);
    ui.police(police.status);
    audio.setSiren(null);
    ui.dismissIntro();
    ui.hideRace();
    skidMarks.clear();
    putCar(race.start.x, race.start.z, race.start.yaw);
    traffic.clear(vehicle.position, 34);
    ghost.load(race.id, vehicle.spec);
    races.begin(race);
    rivals.begin(race, seedOffset, vehicle.spec);
  }

  function leaveRace(): void {
    cityPlace?.races.leave();
    cityPlace?.rivals.clear();
    ghost.stop();
    ui.hideRace();
  }

  function bindCity(city: CityPlace): void {
    const { races, rivals, police, traffic, surprises, events } = city;
    police.onStart = () => {
      ui.toast("Police chase!", "Lose them through alleys, tunnels or jumps. Press L for calm driving.");
      audio.chime([587, 440], 0.08, 0.14);
    };
    police.onEscape = () => {
      fines.heat = 0;
      wallet.earn(200, "Escaped police");
      audio.chime([523, 659, 784, 1047], 0.09, 0.16);
      ui.toast("Escaped!", "You shook the police · +$200.");
    };
    police.onBust = () => {
      fines.heat = 0;
      wallet.breakCleanStreak();
      const { paid } = wallet.spend(200, "Pulled over", "fine");
      audio.fine();
      ui.toast("Pulled over", paid > 0 ? `-$${paid} fine · free to go.` : "Warning issued · free to go.");
    };
    police.onJumpShake = () => {
      ui.toast("Jump shook them!", "Keep out of sight to escape.");
    };
    races.onCount = (n) => {
      ui.counting(n);
      audio.chime([n > 0 ? 440 : 880], 0.09, 0.2);
      if (n === 0) ghost.start();
    };
    races.onCheckpoint = (_, splitDelta) => {
      audio.chime([660, 990]);
      if (splitDelta !== null) ui.raceSplit(splitDelta);
    };
    races.onFinish = (result, samples) => {
      ghost.stop();
      if (result.isBest) ghost.setSamples(samples);
      audio.chime(result.medal ? [523, 659, 784, 1047] : [523, 659], 0.12);
      const standings = rivals.standings(vehicle.position, races.collected, result.seconds);
      ui.showResult(races, standings);
      const me = standings.find((s) => s.isPlayer);
      const placePay = me?.place === 1 ? 300 : me?.place === 2 ? 200 : me?.place === 3 ? 125 : 60;
      const medalPay = result.medal === "gold" ? 250 : result.medal === "silver" ? 150 : result.medal === "bronze" ? 75 : 0;
      const bestPay = result.isBest ? 100 : 0;
      const parts = [me?.place === 1 ? "1st place" : me?.place === 2 ? "2nd place" : me?.place === 3 ? "3rd place" : "Race finished"];
      if (result.medal) parts.push(result.medal[0].toUpperCase() + result.medal.slice(1));
      if (result.isBest) parts.push("PB");
      wallet.earn(placePay + medalPay + bestPay, parts.join(" + "));
    };
    traffic.onHonk = (distance) => audio.horn(0.12 * Math.max(0, 1 - distance / 50), 0.84, 0.5);
    surprises.onToast = (t) => ui.toast(t.title, t.detail);
    surprises.onTrapFlash = () => audio.chime([780, 1040], 0.055, 0.14);
    surprises.onTrapReward = ({ firstEver, isBest, kmh }) => {
      if (firstEver) wallet.earn(150, "Speed trap found");
      else if (isBest) wallet.earn(75, "Speed trap record");
      else if (kmh >= 90) wallet.earn(25, "Speed trap");
    };
    surprises.onSecret = () => audio.chime([523, 659, 784, 1047], 0.09, 0.16);
    surprises.onSecretFound = () => wallet.earn(150, "Secret found");
    surprises.onClatter = () => audio.clatter();
    surprises.onFountainShow = () => audio.fountainShow();
    surprises.onDuckQuack = () => audio.quack();
    surprises.onCafeBell = () => audio.shopBell();
    surprises.onHarbourEcho = () => audio.harbourEcho();
    surprises.onRepaint = (hex) => {
      carMesh.repaint(hex);
      audio.spray();
    };
    surprises.onChange = () => ui.discoveries(surprises.summary());

    events.onToast = (title, detail) => ui.toast(title, detail);
    events.onDashWin = () => wallet.earn(200, "Won street dash");
    events.onChime = (notes, spacing, level) => audio.chime(notes, spacing, level);
    events.onHorn = (distance, pitch = 1.15) => audio.horn(0.14 * Math.max(0, 1 - distance / 75), pitch, 0.25);
    events.onBargeHorn = (distance) => audio.foghorn(0.24 * Math.max(0, 1 - distance / 270), 0.96, 1.05);
    events.onClatter = () => audio.clatter();
    city.city.hiddenTunnels.onDiscover = (tunnel, foundCount, total) => {
      audio.chime([523, 659, 784, 1047], 0.09, 0.16);
      wallet.earn(250, "Hidden tunnel found");
      ui.toast(tunnel.name, `Hidden tunnel found (${foundCount} of ${total}) — added to your map.`);
    };
  }

  if (cityPlace) bindCity(cityPlace);

  // --- Showroom, Garage, Test Drives & Photo Mode --------------------------
  let activeShop: "showroom" | "garage" | null = null;
  let testDrive: { spec: CarSpec; returnSpec: CarSpec; remaining: number } | null = null;

  const photoMode = new PhotoMode({
    onTimeChange: (hours) => {
      weather.setTime(hours);
      weather.applyScene(scene, place.kind);
      weather.applyScene(tunnelScene, "tunnel");
      cityPlace?.traffic.render();
      renderPhotoFrame();
    },
    onToggleRain: () => {
      weather.toggleRain();
      weather.applyScene(scene, place.kind);
      weather.applyScene(tunnelScene, "tunnel");
      photoMode.syncUi(weather.timeHours, weather.rain);
      renderPhotoFrame();
    },
    onOrbit: () => renderPhotoFrame(),
    onCapture: () => {
      renderPhotoFrame();
      const link = document.createElement("a");
      link.download = `city-driving-${Date.now()}.png`;
      link.href = renderer.domElement.toDataURL("image/png");
      link.click();
    },
    onExit: () => closePhotoMode(),
  });

  function renderPhotoFrame(): void {
    const viewScene = renderScene();
    photoMode.applyCamera(chase.camera, vehicle.position);
    renderer.render(viewScene, chase.camera);
  }

  function openPhotoMode(): void {
    if (ui.shopOpen) closeShop();
    if (ui.mapOpen) ui.toggleMap(false);
    touch.clearHeld();
    carMesh.sitInside(false);
    carMesh.update(vehicle.position, vehicle.quaternion, vehicle.wheels, vehicle.telemetry.brake > 0.05, weather.night);
    photoMode.open(vehicle.position, headingYaw(), vehicle.spec.camera.distance, weather.timeHours, weather.rain);
    renderPhotoFrame();
    wake();
  }

  function closePhotoMode(): void {
    if (!photoMode.active) return;
    photoMode.close();
    chase.snap();
    wake();
  }

  function openShowroom(): void {
    if (!cityPlace) return;
    activeShop = "showroom";
    touch.clearHeld();
    ui.openShowroom(wallet.balance, garage.hasBuilding, garage.owned, vehicle.spec);
    pauseOverlay.classList.add("hidden");
    wake();
  }

  function openGarage(): void {
    if (!cityPlace) return;
    activeShop = "garage";
    touch.clearHeld();
    ui.openGarage(wallet.balance, garage.hasBuilding, garage.owned, vehicle.spec, upgrades.of(vehicle.spec.id));
    pauseOverlay.classList.add("hidden");
    wake();
  }

  function closeShop(): void {
    activeShop = null;
    ui.closeShop();
    pauseOverlay.classList.toggle("hidden", !stopped || ui.mapOpen || ui.shopOpen);
    wake();
  }

  function startTestDrive(spec: CarSpec): void {
    if (!cityPlace) return;
    const returnSpec = testDrive ? testDrive.returnSpec : vehicle.spec;
    closeShop();
    if (cityPlace.taxi.onDuty) cityPlace.taxi.stopDuty();
    if (courier.active) courier.cancel();
    testDrive = { spec, returnSpec, remaining: 60 };
    vehicle.become(spec, tuningFor(spec));
    putCar(SHOWROOM_LOCATION.driveOut.x, SHOWROOM_LOCATION.driveOut.z, SHOWROOM_LOCATION.driveOut.yaw);
    settleInto(spec);
    ui.testDrive(spec.name, 60);
    audio.chime([523, 659, 784], 0.06, 0.14);
    ui.toast(`Test Drive · ${spec.name}`, "60 seconds free — feel the speed, brakes & steering!");
  }

  function endTestDrive(note = "Test drive complete — return to Apex Motors to buy."): void {
    if (!testDrive) return;
    const back = testDrive.returnSpec;
    testDrive = null;
    ui.testDrive(null);
    vehicle.become(back, tuningFor(back));
    if (cityPlace) {
      putCar(SHOWROOM_LOCATION.driveOut.x, SHOWROOM_LOCATION.driveOut.z, SHOWROOM_LOCATION.driveOut.yaw);
    }
    settleInto(back);
    ui.toast("Back in your car", note);
  }

  function paintCurrentCar(hex: number | null, price: number): boolean {
    if (!garage.hasBuilding) return false;
    if (price > 0 && wallet.balance < price) {
      ui.toast("Not enough cash", `Custom respray costs $${price}.`);
      return false;
    }
    if (price > 0) wallet.spend(price, "Custom paint", "purchase");
    upgrades.setPaint(vehicle.spec.id, hex);
    if (hex === null) carMesh.resetPaint();
    else carMesh.repaint(hex);
    audio.spray();
    if (ui.shopOpen && activeShop === "garage") {
      ui.openGarage(wallet.balance, garage.hasBuilding, garage.owned, vehicle.spec, upgrades.of(vehicle.spec.id));
    }
    return true;
  }

  function upgradeCurrentCar(kind: UpgradeKind): boolean {
    if (!garage.hasBuilding) return false;
    const price = upgrades.nextPrice(vehicle.spec.id, kind);
    if (price === null) return false;
    if (wallet.balance < price) {
      ui.toast("Not enough cash", `${UPGRADE_META[kind].label} costs $${price}.`);
      return false;
    }
    wallet.spend(price, UPGRADE_META[kind].label, "purchase");
    const stage = upgrades.upgrade(vehicle.spec.id, kind);
    vehicle.become(vehicle.spec, tuningFor(vehicle.spec));
    audio.repair();
    ui.toast(`${UPGRADE_META[kind].label} Stage ${stage}`, `Installed on your ${vehicle.spec.name}.`);
    if (ui.shopOpen && activeShop === "garage") {
      ui.openGarage(wallet.balance, garage.hasBuilding, garage.owned, vehicle.spec, upgrades.of(vehicle.spec.id));
    }
    return true;
  }

  function buyGarage(): boolean {
    if (garage.hasBuilding) return false;
    if (wallet.balance < GARAGE_PRICE) {
      ui.toast("Not enough cash", `Private Garage costs $${GARAGE_PRICE}.`);
      return false;
    }
    wallet.spend(GARAGE_PRICE, "Private Garage", "purchase");
    garage.buyBuilding();
    cityPlace?.dealership.syncGarageCars(vehicle.spec.id);
    audio.chime([523, 659, 784, 1047], 0.08, 0.16);
    ui.toast("Private Garage purchased!", "You can now buy cars at Apex Motors and customize them.");
    if (ui.shopOpen) {
      if (activeShop === "showroom") ui.openShowroom(wallet.balance, garage.hasBuilding, garage.owned, vehicle.spec);
      else ui.openGarage(wallet.balance, garage.hasBuilding, garage.owned, vehicle.spec, upgrades.of(vehicle.spec.id));
    }
    return true;
  }

  function buyCar(spec: CarSpec): boolean {
    const price = spec.price;
    if (!price) return false;
    if (!garage.hasBuilding) {
      ui.toast("Garage required", `Buy the Central Private Garage ($${GARAGE_PRICE}) first.`);
      return false;
    }
    if (garage.owns(spec.id)) return false;
    if (wallet.balance < price) {
      ui.toast("Not enough cash", `${spec.name} costs $${price.toLocaleString("en-US")}.`);
      return false;
    }
    wallet.spend(price, spec.name, "purchase");
    garage.buyCar(spec);
    testDrive = null;
    ui.testDrive(null);
    closeShop();
    vehicle.become(spec, tuningFor(spec));
    putCar(SHOWROOM_LOCATION.driveOut.x, SHOWROOM_LOCATION.driveOut.z, SHOWROOM_LOCATION.driveOut.yaw);
    settleInto(spec);
    garage.remember(spec);
    audio.chime([523, 659, 784, 1047], 0.09, 0.18);
    ui.toast(`${spec.name} is yours!`, "Stored in your Garage — press V anytime to switch.");
    return true;
  }

  ui.onCloseShop = closeShop;
  ui.onBuyGarage = buyGarage;
  ui.onBuyCar = buyCar;
  ui.onTestDrive = startTestDrive;
  ui.onEndTestDrive = () => endTestDrive();
  ui.onPaintCar = paintCurrentCar;
  ui.onUpgradeCar = upgradeCurrentCar;
  ui.onOpenPhoto = openPhotoMode;

  // --- Bindings ------------------------------------------------------------
  let paused = false;
  let hornUntil = 0;
  input.onPress("KeyR", () => {
    if (cityPlace?.races.phase !== "countdown" && !ui.shopOpen) backOnTheRoad();
  });
  input.onPress("KeyE", () => {
    if (!cityPlace || ui.shopOpen) return;
    const { races, hiddenCars, dealership } = cityPlace;
    if (races.phase === "roam" && races.nearby) startRace(races.nearby);
    else if (races.phase === "finished" && races.current) startRace(races.current);
    else if (races.phase === "roam" && hiddenCars.nearby) takeHiddenCar(hiddenCars.nearby);
    else if (races.phase === "roam" && dealership.nearby === "showroom") openShowroom();
    else if (races.phase === "roam" && dealership.nearby === "garage") openGarage();
  });
  input.onPress("Escape", () => {
    if (photoMode.active) {
      closePhotoMode();
    } else if (ui.shopOpen) {
      closeShop();
    } else if (ui.mapOpen) {
      ui.toggleMap(false);
      wake();
    } else if (testDrive) {
      endTestDrive();
    } else if (cityPlace?.races.phase !== "roam") leaveRace();
    else cityPlace.events.leaveDash();
  });
  input.onPress("KeyF", () => {
    if (photoMode.active) closePhotoMode();
    else openPhotoMode();
  });
  const toggleMapPanel = () => {
    if (ui.shopOpen) closeShop();
    ui.toggleMap();
    if (ui.mapOpen) {
      touch.clearHeld();
      mapDirty = true;
      drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    }
    pauseOverlay.classList.toggle("hidden", !stopped || ui.mapOpen || ui.shopOpen);
    wake();
  };
  input.onPress("KeyM", toggleMapPanel);

  let touchReady = false;
  const touch = new TouchControls(input, {
    onEnable: () => touchReady && onViewportResize(),
    onDisable: () => onViewportResize(),
    onNoFullscreen: () => ui.toast("Add to Home Screen", "In the Share menu. It opens full screen from there."),
    onFirstGesture: () => {
      audio.start();
      bumpActivity();
    },
    onMapToggle: toggleMapPanel,
    onPromptTap: () => {
      if (
        cityPlace?.events.dashOffer &&
        !cityPlace.races.nearby &&
        !cityPlace.hiddenCars.nearby &&
        !cityPlace.dealership.nearby
      ) {
        soundHorn();
      } else {
        input.trigger("KeyE");
      }
    },
    onResumeTap: () => {
      paused = false;
      bumpActivity();
    },
  });
  ui.onToggleGfx = () => {
    applyGfx(GFX_ORDER[(GFX_ORDER.indexOf(gfxName) + 1) % GFX_ORDER.length]);
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(`${preset.label} graphics`);
  };
  ui.onToggleSound = () => {
    const muted = audio.toggleMute();
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(muted ? "Sound off" : "Sound on");
  };
  ui.onToggleSteer = () => {
    const next = touch.toggleSteerMode();
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(next === "slider" ? "Steering slider" : "Steering buttons");
  };
  ui.onSelectCar = (spec) => {
    if (cityPlace && cityPlace.races.phase !== "roam") return;
    const fromShop = activeShop;
    if (ui.shopOpen) closeShop();
    vehicle.become(spec, tuningFor(spec));
    if (fromShop === "showroom") {
      putCar(SHOWROOM_LOCATION.driveOut.x, SHOWROOM_LOCATION.driveOut.z, SHOWROOM_LOCATION.driveOut.yaw);
    } else if (fromShop === "garage") {
      putCar(GARAGE_LOCATION.driveOut.x, GARAGE_LOCATION.driveOut.z, GARAGE_LOCATION.driveOut.yaw);
    } else {
      vehicle.place({ x: vehicle.position.x, y: place.heightAt(vehicle.position.x, vehicle.position.z, vehicle.position.y) + spec.rideHeight, z: vehicle.position.z }, headingYaw());
    }
    settleInto(spec);
    garage.remember(spec);
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(spec.name);
  };
  function bindCityTaxi(): void {
    if (!cityPlace) return;
    cityPlace.taxi.onEvent = (ev) => {
      if (ev.kind === "pickup") {
        audio.chime([523, 659, 784], 0.06, 0.14);
        ui.toast(ev.title, ev.detail);
      } else if (ev.kind === "dropoff") {
        audio.chime([587, 784, 1046], 0.06, 0.16);
        if (ev.payout) wallet.earn(ev.payout, "Taxi fare");
        ui.toast(ev.title, ev.detail);
      } else if (ev.kind === "bus-stop") {
        audio.chime([440, 587, 659], 0.07, 0.14);
        if (ev.payout) wallet.earn(ev.payout, "Bus stop");
        ui.toast(ev.title, ev.detail);
      } else if (ev.kind === "bus-loop") {
        audio.chime([523, 659, 784, 1047], 0.08, 0.18);
        if (ev.payout) wallet.earn(ev.payout, "Bus route complete");
        ui.toast(ev.title, ev.detail);
      } else if (ev.kind === "bump") {
        ui.toast(ev.title, ev.detail);
      }
    };
    mountTaxiSign(vehicle.spec);
  }
  bindCityTaxi();

  function toggleTaxi(): void {
    const isBus = vehicle.spec.id === "bus";
    if (!cityPlace) {
      ui.toast(isBus ? "Bus service" : "Taxi service", isBus ? "Bus routes run inside the city." : "Taxi jobs are available inside the city.");
      return;
    }
    if (cityPlace.races.phase !== "roam") {
      ui.toast("Finish race first", isBus ? "Exit the race to start bus duty." : "Exit the race to start taxi duty.");
      return;
    }
    if (courier.active) courier.cancel();
    const on = cityPlace.taxi.toggle(vehicle.position, isBus);
    mountTaxiSign(vehicle.spec);
    if (!on) ui.taxi(null);
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    if (isBus) {
      ui.toast(
        on ? "Bus Driver duty on" : "Bus duty off",
        on ? "Line 1 City Loop — follow the solid blue route line to each stop." : "Bus route paused.",
      );
    } else {
      ui.toast(
        on ? "Taxi duty on" : "Taxi duty off",
        on ? "Follow the solid yellow route line to your passenger." : "Magnetic TAXI sign stowed.",
      );
    }
  }
  ui.onToggleTaxi = toggleTaxi;
  input.onPress("KeyJ", toggleTaxi);

  function toggleCourier(): void {
    if (cityPlace && cityPlace.races.phase !== "roam") {
      ui.toast("Finish race first", "Exit the race to start an Express Courier delivery.");
      return;
    }
    if (courier.active) {
      courier.cancel();
      ui.taxi(null);
      if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
      ui.toast("Delivery cancelled");
      return;
    }
    if (cityPlace?.taxi.onDuty) cityPlace.taxi.stopDuty();
    courier.attachScene(scene);
    courier.start(place.kind, vehicle.position);
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
  }
  ui.onToggleCourier = toggleCourier;
  input.onPress("KeyB", toggleCourier);

  ui.onCycleDifficulty = () => {
    if (!cityPlace) return;
    const next = cityPlace.rivals.cycleDifficulty();
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(`Race rivals: ${next[0].toUpperCase() + next.slice(1)}`);
  };

  function soundHorn(): void {
    audio.horn(0.18, vehicle.spec.voice.horn);
    hornUntil = simSeconds + 1;
    if (cityPlace?.races.phase === "roam") {
      cityPlace.taxi.onHonk(vehicle.position);
      if (!cityPlace.events.acceptDash(probe)) {
        cityPlace.surprises.onHorn(vehicle.position, vehicle.telemetry.speed, true);
      }
    }
  }
  input.onPress("KeyH", soundHorn);
  input.onPress("KeyV", switchCar);
  function setGameMode(next: GameMode): void {
    gameMode = next;
    persistGameMode(next);
    if (next === "chill") {
      fines.heat = 0;
      fines.resetTransient();
      cityPlace?.police.clear();
      carMesh.setDamage(0);
      hoodSmoke.clear();
      if (cityPlace) ui.police(cityPlace.police.status);
    } else {
      carMesh.setDamage(damage.damageOf(vehicle.spec.id) / 100);
    }
    refreshStatus();
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
  }
  function toggleMode(): void {
    const next: GameMode = gameMode === "chill" ? "rules" : "chill";
    setGameMode(next);
    ui.toast(
      next === "chill" ? "Chill mode" : "City Rules mode",
      next === "chill"
        ? "No fines, no police, no damage — taxi & traffic bonuses active."
        : "Fines, police chases and car damage active.",
    );
  }
  ui.onToggleMode = toggleMode;
  input.onPress("KeyK", toggleMode);
  function togglePolice(): void {
    if (!cityPlace) return;
    if (gameMode === "chill") {
      ui.toast("Chill mode active", "Switch to City Rules (K) to enable police chases.");
      return;
    }
    const on = cityPlace.police.toggle();
    if (!on) {
      fines.heat = 0;
      ui.police(cityPlace.police.status);
    }
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(on ? "Police on" : "Police off", on ? "Watch your driving — chases are active." : "Calm free driving — no chases.");
  }
  ui.onTogglePolice = togglePolice;
  input.onPress("KeyL", togglePolice);
  function toggleNight(): void {
    const { label, time } = weather.cycleTimeOfDay();
    weather.applyScene(scene, place.kind);
    weather.applyScene(tunnelScene, "tunnel");
    cityPlace?.traffic.render();
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(`${label} · ${time}`, weather.night ? "Street lamps and headlights on." : "Sky updated.");
  }
  function toggleCycle(): void {
    const running = weather.toggleCycle();
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(running ? "Day-night cycle on" : "Time paused", running ? `${weather.phaseName} · ${weather.formattedTime}` : `Held at ${weather.formattedTime}`);
  }
  function toggleRain(): void {
    const rain = weather.toggleRain();
    weather.applyScene(scene, place.kind);
    weather.applyScene(tunnelScene, "tunnel");
    cityPlace?.traffic.render();
    if (ui.mapOpen) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
    ui.toast(rain ? "Rain" : "Clear weather", rain ? "Wet roads — slightly looser grip." : "Dry tarmac.");
  }
  ui.onToggleNight = toggleNight;
  ui.onToggleCycle = toggleCycle;
  ui.onToggleRain = toggleRain;
  input.onPress("KeyT", toggleNight);
  input.onPress("KeyU", toggleRain);
  const CAMERA_NAMES = { chase: "Behind the car", seat: "Driver's seat", hood: "Bonnet", side: "From the side" };
  input.onPress("KeyC", () => ui.toast(CAMERA_NAMES[chase.cycleMode()]));
  input.onPress("KeyN", () => ui.toast(audio.toggleMute() ? "Sound off" : "Sound on"));
  input.onPress("KeyP", () => {
    paused = !paused;
    wake();
  });
  input.onPress("KeyG", () => {
    applyGfx(GFX_ORDER[(GFX_ORDER.indexOf(gfxName) + 1) % GFX_ORDER.length]);
    ui.toast(`${preset.label} graphics`);
  });

  function applyGfx(name: GfxName): void {
    if (name === gfxName) return;
    gfxName = name;
    preset = GFX_PRESETS[name];
    persistGfx(name);
    basePixelRatio = effectivePixelRatio(preset);
    renderScale = preset.scale;
    slowFrames = 0;
    fastFrames = 0;
    if (preset.antialias !== antialiasOn) {
      antialiasOn = preset.antialias;
      renderer.dispose();
      renderer.domElement.remove();
      renderer = createRenderer();
    } else {
      renderer.setPixelRatio(basePixelRatio * renderScale);
    }
    gfxPanel.set(name);
  }

  // --- Auto-pause ----------------------------------------------------------
  const IDLE_TIMEOUT_MS = 180_000;
  const pauseOverlay = document.getElementById("paused")!;
  const pauseReason = document.getElementById("paused-reason")!;
  let blurred = false;
  let lastActivity = performance.now();
  let stopped = false;
  let dropNextDt = false;
  let rafId = 0;
  let mapDirty = true;

  const wake = () => {
    if (!rafId) {
      dropNextDt = true;
      rafId = requestAnimationFrame(frame);
    }
  };

  const bumpActivity = () => {
    lastActivity = performance.now();
    wake();
  };
  addEventListener("keydown", bumpActivity);
  addEventListener("pointerdown", bumpActivity);
  addEventListener("blur", () => (blurred = true));
  addEventListener("focus", () => {
    blurred = false;
    bumpActivity();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      bumpActivity();
      dropNextDt = true;
    }
  });
  const startAudio = () => audio.start();
  addEventListener("keydown", startAudio);
  addEventListener("pointerdown", startAudio);
  addEventListener("touchstart", startAudio, { passive: true });
  const onViewportResize = () => {
    basePixelRatio = effectivePixelRatio(preset);
    renderer.setPixelRatio(basePixelRatio * renderScale);
    measureView(touch.active);
    renderer.setSize(view.width, view.height);
    chase.resize(view.width / view.height);
    map.resize();
    if (stopped && !ui.mapOpen) renderer.render(renderScene(), chase.camera);
  };
  addEventListener("resize", onViewportResize);
  touchReady = true;
  onViewportResize();
  addEventListener("orientationchange", () => setTimeout(onViewportResize, 120));

  // --- Simulation ----------------------------------------------------------
  let simSeconds = 0;
  let upended = 0;
  let airborne: { x: number; z: number; seconds: number } | null = null;
  let bestJump = Number(readStorage(BEST_JUMP_KEY)) || 0;
  let saltRun = 0;
  let drift = 0;
  let trapSide = 0;
  let activityCar = vehicle.spec.id;
  const velocity = new THREE.Vector3();
  const probe: PlayerProbe = {
    position: vehicle.position,
    velocity,
    heading: new THREE.Vector3(0, 0, -1),
    reach: vehicle.spec.shape.reach,
  };
  settleInto(vehicle.spec);
  if (import.meta.env.DEV) {
    // Wait a moment: "Drive from here" saves and then sends this tab to a new
    // spot, and reloading at once would cancel that.
    import.meta.hot?.on("map-saved", () => setTimeout(() => location.reload(), 600));
    const drive = params?.get("drive");
    if (drive) {
      const [x, z] = drive.split(",").map(Number);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        const highway = place.road(x, z);
        const local = cityPlace && nearestRoadIncludingClimb(x, z);
        const road = local && Math.hypot(local.x - x, local.z - z) < highway.distance ? local : highway;
        const free = place.kind !== "city" && highway.distance > highway.half && !place.outside(x, z);
        putCar(free ? x : road.x, free ? z : road.z, free ? Math.PI / 2 : Math.atan2(road.dx, -road.dz));
      }
    }
  }

  /** One fixed step. The render loop and any scripted test share this exactly. */
  function step(state: InputState): void {
    simSeconds += FIXED_DT;
    const held = cityPlace?.races.phase === "countdown";
    const roaming = cityPlace ? cityPlace.races.phase === "roam" : true;
    cityPlace?.city.step(FIXED_DT);
    const salty = place.kind === "desert" && onSalt(vehicle.position.x, vehicle.position.z);
    const grip = (salty ? 0.78 : 1) * (1 - 0.14 * weather.roadWetness);
    const engineScale = gameMode === "chill" ? 1 : damage.engineScale(vehicle.spec.id);
    vehicle.update(held ? HOLD : state, FIXED_DT, grip, engineScale);
    probe.heading.set(0, 0, -1).applyQuaternion(vehicle.quaternion).setY(0).normalize();
    let carHits = 0;
    const inTunnelPre = cityPlace?.city.hiddenTunnels.inside(vehicle.position.x, vehicle.position.y, vehicle.position.z) !== null;
    if (cityPlace) {
      const { events, traffic, city, races, rivals, police } = cityPlace;
      if (races.phase !== "roam") {
        rivals.preStep(FIXED_DT, races.phase, vehicle.position, races.collected.filter(Boolean).length, traffic, city.drawbridge);
      }
      if (gameMode === "rules") {
        police.preStep(FIXED_DT, roaming, fines.heat, vehicle.position, velocity, inTunnelPre, traffic, city.drawbridge);
      } else if (police.active) {
        police.clear();
      }
      events.step(FIXED_DT, roaming, probe, traffic, city.drawbridge);
      const otherCars = police.active ? [...rivals.probes(), ...police.probes()] : rivals.probes();
      carHits = traffic.step(FIXED_DT, probe, events.hazard(), otherCars);
    } else if (place.kind === "desert" || place.kind === "mountain") {
      place.traffic.step(FIXED_DT, probe);
    }

    const before = vehicle.body.linvel();
    world.step();
    vehicle.syncTransform();
    if (cityPlace) {
      if (cityPlace.races.phase !== "roam") cityPlace.rivals.postStep(FIXED_DT, cityPlace.races.phase);
      if (gameMode === "rules") cityPlace.police.postStep(FIXED_DT, vehicle.position, cityPlace.traffic);
    }
    const after = vehicle.body.linvel();
    velocity.set(after.x, after.y, after.z);

    // Tyres can only change speed by a fraction of a metre per second in one
    // step; anything sharper was a collision.
    const jolt = Math.hypot(after.x - before.x, after.z - before.z);
    if (jolt > 1.1) {
      audio.crash(jolt / 9);
      chase.jolt(Math.min(1, jolt / 10));
      if (jolt > 2.2) {
        wallet.breakCleanStreak();
        rules.onInfraction();
        cityPlace?.taxi.onImpact(jolt, simSeconds);
        courier.onImpact(jolt, simSeconds);
        stunts.onCrash(jolt);
      }
      if (gameMode === "rules") {
        const impact = damage.onImpact(vehicle.spec.id, jolt, simSeconds);
        if (impact.added > 0) {
          carMesh.setDamage(impact.damage / 100);
          refreshStatus();
          if (impact.warnedLow && roaming) {
            ui.toast("Car battered", "Roll through any green Repair bay on your map.");
          }
        }
      }
    }
    skidMarks.update(vehicle.wheels, vehicle.spec.shape.wheelWidth);
    let propHits = 0;
    let pedDodges = 0;
    if (cityPlace) {
      const { props, events, hiddenCars, surprises, races, repairShops, pedestrians, rivals, police } = cityPlace;
      const toppled = props.step(vehicle.position);
      if (toppled.fresh > 0) audio.clatter();
      propHits = toppled.nearPlayer;
      const pedCars = police.active ? [...rivals.pedestrianHazards(), ...police.pedestrianHazards()] : rivals.pedestrianHazards();
      pedDodges = pedestrians.update(FIXED_DT, vehicle.position, velocity, simSeconds < hornUntil, events.hazard(), pedCars);
      if (vehicle.telemetry.speed < 1.5 && vehicle.telemetry.wheelsOnGround < 4) {
        props.slipOutFromUnder(vehicle.body.collider(0));
        events.slipOutFromUnder(vehicle.body.collider(0));
      }
      races.step(FIXED_DT, vehicle.position, vehicle.quaternion);
      cityPlace.taxi.step(FIXED_DT, roaming, vehicle.position, vehicle.telemetry.speed);
      cityPlace.dealership.step(vehicle.position, roaming);
      hiddenCars.step(vehicle.position, vehicle.spec.shape.reach[1]);
      surprises.step(
        FIXED_DT,
        roaming,
        vehicle.position,
        vehicle.quaternion,
        vehicle.telemetry.speed,
        vehicle.telemetry.wheelsOnGround,
        jolt,
        vehicle.spec,
      );
      const bay = repairShops.step(vehicle.position, simSeconds);
      if (bay?.triggered) {
        const fixed = damage.repair(vehicle.spec.id);
        carMesh.setDamage(0);
        hoodSmoke.burst(vehicle.position, vehicle.quaternion, vehicle.spec);
        repairShops.flash(bay.shop.name);
        if (fixed >= 1) {
          const cost = Math.max(15, Math.round(fixed * 0.8));
          const { paid, full } = wallet.spend(cost, "Repair", "repair");
          refreshStatus();
          audio.repair();
          ui.toast(
            "Repaired",
            full
              ? `${bay.shop.name} — $${paid} · back to 100%.`
              : `${bay.shop.name} — on the house · back to 100%.`,
          );
        } else {
          refreshStatus();
          audio.shopBell();
          ui.toast(bay.shop.name, "Already spotless.");
        }
      }
    }

    const inHiddenTunnel = cityPlace?.city.hiddenTunnels.step(vehicle.position) ?? null;
    if (carHits > 0 || propHits > 0 || pedDodges > 0) {
      rules.onInfraction();
      wallet.breakCleanStreak();
    }
    if (gameMode === "rules") {
      fines.step(
        FIXED_DT,
        simSeconds,
        roaming,
        vehicle.position,
        velocity,
        vehicle.telemetry.wheelsOnGround,
        inHiddenTunnel !== null,
        cityPlace?.traffic,
        carHits,
        propHits,
        pedDodges,
      );
    }
    const roadForRules = roadNear(vehicle.position.x, vehicle.position.z);
    rules.step(
      FIXED_DT,
      simSeconds,
      roaming,
      vehicle.position,
      velocity,
      probe.heading,
      vehicle.telemetry.wheelsOnGround,
      roadForRules.distance,
      roadForRules.half,
      inHiddenTunnel !== null,
      cityPlace?.traffic,
    );
    wallet.stepCleanDrive(FIXED_DT, roaming, vehicle.telemetry.speed, vehicle.telemetry.wheelsOnGround);

    // Express Courier step (persists seamlessly across City, Desert and Highcrest)
    courier.step(
      FIXED_DT,
      roaming,
      place.kind,
      vehicle.position,
      vehicle.telemetry.speed,
      (x, z) => place.heightAt(x, z, vehicle.position.y),
    );

    // Free-roam Stunt & Drift combos (near misses, drifts, high-speed runs)
    let nearestTrafficDist = Infinity;
    if (cityPlace) {
      for (const tc of cityPlace.traffic.cars) {
        if (tc.position.y < -10) continue;
        const d = Math.hypot(tc.position.x - vehicle.position.x, tc.position.z - vehicle.position.z);
        if (d < nearestTrafficDist) nearestTrafficDist = d;
      }
    } else if (place.kind === "desert" || place.kind === "mountain") {
      const near = place.traffic.nearestTo(vehicle.position);
      if (near) nearestTrafficDist = near.distance;
    }
    stunts.step(
      FIXED_DT,
      simSeconds,
      roaming && !inHiddenTunnel,
      vehicle.telemetry.speed,
      vehicle.telemetry.sideslip,
      vehicle.telemetry.wheelsOnGround,
      nearestTrafficDist,
      vehicle.telemetry.slip,
    );

    // Countdown active Showroom test drive
    if (testDrive) {
      testDrive.remaining -= FIXED_DT;
      if (testDrive.remaining <= 0) endTestDrive();
    }

    trackJump(cityPlace);
    if (place.kind === "desert") desertActivities(salty);

    // On its roof or side and going nowhere: set it back on its wheels.
    const upright = 1 - 2 * (vehicle.quaternion.x ** 2 + vehicle.quaternion.z ** 2);
    upended = upright < 0.35 && vehicle.telemetry.speed < 4 ? upended + FIXED_DT : 0;
    if (upended > 1.2) {
      upended = 0;
      putCar(vehicle.position.x, vehicle.position.z, headingYaw(), vehicle.position.y);
    }

    const { x, y, z } = vehicle.position;
    // Squeezed through the ground somehow: nothing down there to stop the fall.
    const outside = !inHiddenTunnel && place.outside(x, z);
    const floor = inHiddenTunnel ? inHiddenTunnel.y : place.heightAt(x, z, y);
    if (outside || y < floor - 14) backOnTheRoad();
    else if (!inHiddenTunnel && cityPlace && x < LAND_EAST && z > LAND_NORTH && cityPlace.city.isWater(x, y, z)) {
      audio.splash();
      const area = areaAt(x, z);
      ui.toast(area && (x < 0 || Math.abs(z - 10) > 40) ? "In the sea" : "In the river", "Back on the road you go.");
      backOnTheRoad();
    } else if (place.kind === "mountain" && place.isWater(x, y, z)) {
      audio.splash();
      ui.toast("In the lake", "Back on the road you go.");
      backOnTheRoad();
    }
    travel();
  }

  function trackJump(city?: CityPlace): void {
    if (city && city.races.phase !== "roam") {
      airborne = null;
      return;
    }
    const { x, z } = vehicle.position;
    if (vehicle.telemetry.wheelsOnGround === 0) {
      airborne ??= { x, z, seconds: 0 };
      airborne.seconds += FIXED_DT;
      return;
    }
    if (!airborne) return;
    const { x: x0, z: z0, seconds } = airborne;
    airborne = null;
    const metres = Math.hypot(x - x0, z - z0);
    if (!city) {
      if (seconds >= 0.55 && metres >= 18 && x0 >= jump.x - 23 && x0 <= jump.x + 21 &&
          Math.abs(z0 - jump.z) < 21 && x >= jump.x + 32 && Math.abs(z - jump.z) < 47) {
        desertResult("mesa", jump.name, metres, "m");
      }
      return;
    }
    if (seconds < 0.75 || metres < 14) return;
    const record = metres > bestJump + 0.5;
    if (record) {
      bestJump = metres;
      writeStorage(BEST_JUMP_KEY, metres.toFixed(1));
    }
    const toast = city.surprises.recordJump(x0, z0, z, metres, vehicle.spec, record);
    if (toast.fanfare) audio.chime([587, 880], 0.08, 0.15);
    if (toast.reward) wallet.earn(toast.reward.amount, toast.reward.label);
    stunts.recordJump(metres);
    city.police.onPlayerJump(metres);
    ui.toast(toast.title, toast.detail);
  }

  function desertResult(id: string, name: string, value: number, unit: string): void {
    const key = `city-driving.desert.${id}.${vehicle.spec.id}.v1`;
    const score = unit === "s" ? Math.round(value * 10) / 10 : Math.round(value);
    const best = Number(readStorage(key)) || 0;
    const record = score > best;
    if (record) {
      writeStorage(key, String(score));
      audio.chime([587, 880], 0.08, 0.15);
      wallet.earn(100, `${name} record`);
    } else {
      wallet.earn(35, name);
    }
    ui.toast(name, `${score} ${unit} · ${record ? "Personal best" : `Best ${best} ${unit}`}`);
  }

  function desertActivities(salty: boolean): void {
    if (activityCar !== vehicle.spec.id) {
      activityCar = vehicle.spec.id;
      saltRun = drift = trapSide = 0;
      airborne = null;
    }
    const { x, z } = vehicle.position;
    const speed = vehicle.telemetry.speed;
    const side = Math.sign(x - trap.x);
    if (trapSide && side && side !== trapSide && Math.abs(x - trap.x) < 6 && speed > 8) {
      const road = place.road(x, z);
      if (road.distance < road.half && vehicle.telemetry.wheelsOnGround > 0) {
        desertResult("trap", trap.name, speed * 3.6, "km/h");
      }
    }
    trapSide = side || trapSide;
    const sliding = salty && speed >= 12 && vehicle.telemetry.wheelsOnGround >= 2 &&
      Math.abs(velocity.x * probe.heading.z - velocity.z * probe.heading.x) > speed * 0.22;
    if (sliding) drift += FIXED_DT;
    else if (drift) {
      if (drift >= 0.85) desertResult("drift", "Salt Flat Drift", drift, "s");
      drift = 0;
    }
    if (salty && speed >= 5) saltRun = Math.max(saltRun, speed * 3.6);
    else if (saltRun) {
      if (saltRun >= 50) desertResult("speed", "Salt Flat Top Speed", saltRun, "km/h");
      saltRun = 0;
    }
  }

  cityPlace?.traffic.populate(vehicle.position);

  if (import.meta.env.DEV) {
    const { makeAutopilot } = await import("./dev/autopilot");
    const { makeHandlingProbe } = await import("./dev/handling");
    const game = {
      vehicle, chase, ui, audio,
      get city() { return cityPlace!.city; },
      get props() { return cityPlace!.props; },
      get traffic() { return cityPlace!.traffic; },
      get races() { return cityPlace!.races; },
      get rivals() { return cityPlace?.rivals; },
      get police() { return cityPlace?.police; },
      get taxi() { return cityPlace?.taxi; },
      get dealership() { return cityPlace?.dealership; },
      routeGuide,
      garage,
      upgrades,
      courier,
      stunts,
      photoMode,
      openShowroom,
      openGarage,
      closeShop,
      buyGarage,
      buyCar,
      startTestDrive,
      endTestDrive,
      paintCurrentCar,
      upgradeCurrentCar,
      toggleCourier,
      openPhotoMode,
      closePhotoMode,
      touch,
      toggleTaxi,
      mode: {
        get current() { return gameMode; },
        set: setGameMode,
        toggle: toggleMode,
      },
      rules: {
        get redLightStops() { return rules.redLightStops; },
        get safeCruises() { return rules.safeCruises; },
        get laneBonuses() { return rules.laneBonuses; },
      },
      togglePolice,
      weather: {
        get night() { return weather.night; },
        get nightLevel() { return weather.nightLevel; },
        get rain() { return weather.rain; },
        get timeHours() { return weather.timeHours; },
        get dayNumber() { return weather.dayNumber; },
        get phaseName() { return weather.phaseName; },
        get formattedTime() { return weather.formattedTime; },
        get formattedDate() { return weather.formattedDate; },
        get cyclePaused() { return weather.cyclePaused; },
        set: (night: boolean, rain: boolean) => {
          weather.set(night, rain);
          weather.applyScene(scene, place.kind);
          weather.applyScene(tunnelScene, "tunnel");
          cityPlace?.traffic.render();
        },
        setTime: (hours: number, day?: number) => {
          weather.setTime(hours, day);
          weather.applyScene(scene, place.kind);
          weather.applyScene(tunnelScene, "tunnel");
          cityPlace?.traffic.render();
        },
        toggleNight,
        toggleCycle,
        toggleRain,
      },
      get hiddenCars() { return cityPlace!.hiddenCars; },
      get surprises() { return cityPlace!.surprises; },
      get hiddenTunnels() { return cityPlace?.city.hiddenTunnels; },
      get events() { return cityPlace!.events; },
      get repairShops() { return cityPlace?.repairShops; },
      damage: {
        get value() { return damage.damageOf(vehicle.spec.id); },
        get condition() { return damage.conditionOf(vehicle.spec.id); },
        get engineScale() { return damage.engineScale(vehicle.spec.id); },
        get repairs() { return damage.repairs; },
        get smokeCount() { return hoodSmoke.mesh.count; },
        set: (n: number) => {
          damage.set(vehicle.spec.id, n);
          carMesh.setDamage(gameMode === "chill" ? 0 : damage.damageOf(vehicle.spec.id) / 100);
          refreshStatus();
        },
        repair: () => {
          const prev = damage.repair(vehicle.spec.id);
          carMesh.setDamage(0);
          refreshStatus();
          return prev;
        },
        reset: () => {
          damage.resetAll();
          carMesh.setDamage(0);
          hoodSmoke.clear();
          refreshStatus();
        },
      },
      fines: {
        get sessionTotal() { return fines.sessionTotal; },
        get lifetimeTotal() { return fines.lifetimeTotal; },
        get sessionCount() { return fines.sessionCount; },
        get counts() { return { ...fines.counts }; },
        get heat() { return fines.heat; },
        reset: () => {
          fines.resetSession();
          ui.clearFeed();
          refreshStatus();
        },
      },
      wallet: {
        get balance() { return wallet.balance; },
        get sessionEarned() { return wallet.sessionEarned; },
        get sessionSpent() { return wallet.sessionSpent; },
        get cleanSeconds() { return wallet.cleanSeconds; },
        earn: (amount: number, label = "Bonus") => wallet.earn(amount, label),
        set: (amount: number) => {
          wallet.set(amount);
          refreshStatus();
        },
        reset: (amount = 500) => {
          wallet.resetSession(amount);
          ui.clearFeed();
          refreshStatus();
        },
      },
      backOnTheRoad,
      get world() { return world; },
      get scene() { return scene; },
      get place() { return place.kind; },
      get transition() { return { pending: pending?.next.kind, ready: !!pending?.map, retiring: !!retiring, repeats, corridor: activeCorridor?.id }; },
      get frameStats() { return { ...stats }; },
      get highway() { return cityPlace?.highway.route; },
      get mountainFreeway() { return cityPlace?.mountainFreeway.route; },
      get mountainPass() { return cityPlace?.mountainPass.route; },
      putCar, startRace, leaveRace, switchCar,
      /** Runs one race with the player parked and returns rival finish times, resets & physics cost. */
      simRace: (raceId: string, seedOffset = 1, maxSeconds = 210) => {
        if (!cityPlace) return null;
        const race = RACES.find((r) => r.id === raceId);
        if (!race) return null;
        startRace(race, seedOffset);
        const maxSteps = Math.round(maxSeconds / FIXED_DT);
        const t0 = performance.now();
        let steps = 0;
        for (; steps < maxSteps; steps++) {
          step(HOLD);
          if (cityPlace.rivals.allFinished) break;
        }
        const elapsedMs = performance.now() - t0;
        const summary = cityPlace.rivals.summary();
        leaveRace();
        return {
          race: race.id,
          seed: seedOffset,
          allFinished: summary.every((s) => s.finished),
          msPerStep: +(elapsedMs / Math.max(1, steps)).toFixed(3),
          rivals: summary,
        };
      },
      honk: soundHorn,
      spawnEvent: (kind: EventKind, near = true) => cityPlace?.events.spawn(kind, probe, cityPlace.traffic, cityPlace.city.drawbridge, near),
      get carMesh() {
        return carMesh;
      },
      get tuning() {
        return tuningFor(vehicle.spec);
      },
      /** Drives any car, found or not, without saving it. */
      use: (id: CarId) => {
        const spec = CARS.find((c) => c.id === id)!;
        vehicle.become(spec, tuningFor(spec));
        settleInto(spec);
      },
      take: takeHiddenCar,
      get renderer() {
        return renderer;
      },
      setPaused: (value: boolean) => {
        paused = value;
        wake();
      },
      /** Runs `steps` fixed steps; `control` may be a state or a per-step function. */
      drive: (control: Partial<InputState> | ((i: number) => Partial<InputState>), steps: number) => {
        for (let i = 0; i < steps; i++) {
          const overrides = typeof control === "function" ? control(i) : control;
          step({ steer: 0, throttle: 0, brake: 0, handbrake: 0, analog: true, ...overrides });
        }
      },
      /** Draws one frame with the camera settled, for screenshots of a hidden tab. */
      draw: () => {
        chase.snap();
        for (let i = 0; i < 40; i++) draw(1, FIXED_DT);
      },
    };
    (window as unknown as Record<string, unknown>).__game = Object.assign(game, {
      auto: makeAutopilot(game),
      handling: makeHandlingProbe(game),
    });
  }

  // --- Frame ---------------------------------------------------------------
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const stats: FrameStats = {
    frameMs: 0,
    cpuMs: 0,
    physicsMs: 0,
    renderScale: preset.scale,
    preset: preset.label,
    steps: 0,
  };
  let accumulator = 0;
  let last = performance.now();
  let lastRender = 0;
  let lastMiniDraw = 0;
  let lastSkyApply = 0;
  let slowFrames = 0;
  let fastFrames = 0;
  let drawTick = 0;
  let streetName = "";
  let introGone = false;

  function renderScene(): THREE.Scene {
    if (activeCorridor) {
      const coord = activeCorridor.axis === "x" ? chase.camera.position.x : chase.camera.position.z;
      if (Math.abs(coord - activeCorridor.midCoord) < activeCorridor.hideHalf) {
        mountShared(tunnelScene, place.kind, activeCorridor);
        return tunnelScene;
      }
    }
    mountShared(scene, place.kind);
    return scene;
  }

  function draw(alpha: number, dt: number, stepped = true): void {
    position.lerpVectors(vehicle.prevPosition, vehicle.position, alpha);
    quaternion.slerpQuaternions(vehicle.prevQuaternion, vehicle.quaternion, alpha);
    const seconds = simSeconds + alpha * FIXED_DT;

    carMesh.update(position, quaternion, vehicle.wheels, vehicle.telemetry.brake > 0.05, weather.night);
    hoodSmoke.update(dt, position, quaternion, velocity, vehicle.spec, gameMode === "chill" ? 0 : damage.damageOf(vehicle.spec.id));
    chase.update(position, quaternion, velocity, vehicle.telemetry, dt);
    const { steerNorm, rpm, speed } = vehicle.telemetry;
    carMesh.sitInside(chase.mode === "seat", steerNorm, rpm, speed, dt);
    const view = renderScene();
    const along = activeCorridor && (activeCorridor.axis === "x" ? position.x : position.z);
    const inCorridor = activeCorridor !== undefined && along !== undefined
      && (along - activeCorridor.startCoord) * (along - activeCorridor.endCoord) < 0;
    setTunnelLight(inCorridor, dt);
    const underRoof = view === tunnelScene || inCorridor || Boolean(cityPlace?.city.hiddenTunnels.inside(position.x, position.y, position.z));
    weather.stepTime(dt);
    const nowSky = performance.now();
    if (!weather.cyclePaused && nowSky - lastSkyApply >= 160) {
      lastSkyApply = nowSky;
      weather.applyScene(scene, place.kind);
    }
    weather.update(
      dt,
      chase.camera.position,
      position,
      quaternion,
      vehicle.spec.shape.reach[1],
      underRoof,
      speed,
      [vehicle.wheels[2], vehicle.wheels[3]],
    );
    courier.render(dt);
    if (!cityPlace || view !== scene) lampsOff();
    if (cityPlace && view === scene) {
      const { props, traffic, events, surprises, city, races, rivals, police, hiddenCars, repairShops } = cityPlace;
      props.render(chase.camera);
      if (stepped) traffic.render();
      rivals.render(alpha, weather.night);
      police.render(alpha, weather.night);
      events.render(seconds);
      surprises.render(chase.camera.position, seconds);
      city.render(chase.camera.position, seconds);
      repairShops.render(dt);
      cityPlace.taxi.render(dt);
      cityPlace.dealership.render(dt, chase.camera.position);
      races.render(seconds, chase.camera.position);
      hiddenCars.render(seconds, chase.camera.position);
      ghost.update(races.seconds);
    }
    // Update 3D on-road solid ribbon + directional chevrons across City, Desert & Highcrest
    let guideTarget: { x: number; z: number } | null = null;
    let guideMode: RouteGuideMode | null = null;
    let guideHint: readonly { x: number; z: number }[] | undefined;
    if (view === scene) {
      if (cityPlace) {
        const raceTarget = cityPlace.races.target(position);
        if (raceTarget) {
          guideTarget = raceTarget;
          guideMode = "race";
        } else if (cityPlace.races.phase === "roam" && cityPlace.police.status.phase === "idle" && !testDrive) {
          if (cityPlace.taxi.onDuty && cityPlace.taxi.currentTarget) {
            guideTarget = cityPlace.taxi.currentTarget;
            guideMode = cityPlace.taxi.mode === "bus"
              ? "bus"
              : cityPlace.taxi.phase === "driving"
                ? "taxi-dropoff"
                : "taxi-pickup";
          } else if (courier.active) {
            const wp = courier.waypoint("city");
            if (wp) {
              guideTarget = wp;
              guideMode = "courier";
            }
          }
        }
      } else if (courier.active && !testDrive) {
        const wp = courier.waypoint(place.kind);
        if (wp) {
          guideTarget = wp;
          guideMode = "courier";
          guideHint = place.kind === "desert" ? desertHighway : mountainFreeway;
        }
      }
    }
    routeGuide.update(dt, position, probe.heading, guideTarget, guideMode, guideHint);
    if (place.kind === "desert" && view === scene) {
      if (stepped) place.traffic.render();
      place.render(chase.camera);
    }
    if (place.kind === "mountain" && view === scene) {
      if (stepped) place.traffic.render();
      place.render(chase.camera, seconds);
    }
    audio.update(vehicle.telemetry);
    const eventSiren = cityPlace?.events.sirenDistance ?? null;
    const copSiren = cityPlace?.police.nearestDistance ?? null;
    const sirenDist = eventSiren !== null && copSiren !== null ? Math.min(eventSiren, copSiren) : (copSiren ?? eventSiren);
    audio.setSiren(sirenDist, dt);
    audio.setRain(weather.rain ? (underRoof ? 0.18 : 1) : 0);
    renderer.render(view, chase.camera);

    if (devMode) {
      hud.update(stats, renderer.info, vehicle.telemetry, vehicle.wheels, chase.mode, dt);
      return;
    }

    const yaw = headingYaw();
    ui.drive(vehicle.telemetry.speed);
    ui.heading(yaw);
    ui.clock(weather.formattedTime, weather.phaseName, weather.formattedDate, weather.rain);
    touch.syncQuickButtons(cityPlace?.taxi.onDuty ?? false, garage.owned.length, vehicle.spec.id === "bus");
    // Redraw the minimap at ~20 Hz (smooth to the eye, low CPU).
    const nowMs = performance.now();
    drawTick++;
    if (nowMs - lastMiniDraw >= 50) {
      lastMiniDraw = nowMs;
      map.drawMini(
        position.x, position.z, yaw, vehicle.telemetry.speed,
        cityPlace?.races, cityPlace?.events.dashTarget,
        cityPlace?.city.hiddenTunnels.foundTunnels(), cityPlace?.rivals.mapMarkers(),
        cityPlace?.repairShops.markers, gameMode === "rules" && damage.damageOf(vehicle.spec.id) >= 40,
        cityPlace?.police.mapMarkers(),
        [...(cityPlace?.taxi.mapMarkers() ?? []), ...courier.mapMarkers(place.kind)],
        cityPlace?.dealership.mapMarkers() ?? [],
      );
    }
    if (ui.mapOpen && mapDirty) drawFullMap(position.x, position.z, yaw);
    if (drawTick % 15 === 0) {
      const hidden = cityPlace?.city.hiddenTunnels.inside(position.x, position.y, position.z);
      const area = cityPlace && areaAt(position.x, position.z);
      const district = area ?? districtAt(position.x, position.z);
      const road = roadNear(position.x, position.z);
      // Hold the last name through junctions so the sign doesn't flicker.
      if (hidden) streetName = hidden.name;
      else if (road.distance < road.half + 2) streetName = road.name;
      else if ((area || !cityPlace) && road.distance > road.half + 14) streetName = "Off the road";
      else if (district === "Hill Park") streetName = "Lookout Road";
      else if (district === "Harbour" && road.distance > 25) streetName = "Container Yard";
      const areaLabel = activeCorridor
        ? activeCorridor.name
        : hidden
          ? "Hidden tunnel"
          : cityPlace
            ? (position.x >= LAND_EAST || position.z <= LAND_NORTH ? road.name : districtName(district))
            : placeLabel(place.kind);
      const saltStatus = place.kind === "desert" && onSalt(position.x, position.z)
        ? drift > 0.25 ? `Drift · ${drift.toFixed(1)} s` : saltRun > 18 ? `Top speed · ${Math.round(saltRun)} km/h` : "Top speed / Drift"
        : "";
      ui.place(activeCorridor ? "" : saltStatus || streetName, saltStatus ? salt.name : areaLabel);
    }

    const target = cityPlace?.races.target(position);
    let aim = null;
    if (target) {
      const dx = target.x - position.x;
      const dz = target.z - position.z;
      chase.camera.getWorldDirection(forward);
      aim = {
        bearing: Math.atan2(dx, -dz) - Math.atan2(forward.x, -forward.z),
        distance: Math.hypot(dx, dz),
      };
    }
    if (cityPlace) {
      const standings = cityPlace.races.phase === "roam"
        ? []
        : cityPlace.rivals.standings(vehicle.position, cityPlace.races.collected, cityPlace.races.result?.seconds ?? null);
      ui.race(
        cityPlace.races,
        aim,
        cityPlace.hiddenCars,
        cityPlace.events.dashOffer,
        standings,
        testDrive ? null : cityPlace.dealership.nearby,
        garage.hasBuilding,
        wallet.balance,
      );
      ui.police(cityPlace.police.status);
      const showDuty = cityPlace.races.phase === "roam" && cityPlace.police.status.phase === "idle" && !testDrive;
      chase.camera.getWorldDirection(forward);
      ui.taxi(
        showDuty ? cityPlace.taxi.status(position, forward) : null,
        showDuty ? courier.status(place.kind, position, forward) : null,
      );
    } else {
      ui.police({ enabled: false, phase: "idle", escapeProgress: 0, bustProgress: 0, spotted: false, nearestDistance: null });
      chase.camera.getWorldDirection(forward);
      ui.taxi(null, !testDrive ? courier.status(place.kind, position, forward) : null);
    }
    ui.testDrive(testDrive?.spec.name ?? null, testDrive?.remaining ?? 0);
    ui.stunt(cityPlace && cityPlace.races.phase !== "roam" ? null : stunts.hud());
    if (!introGone && simSeconds > 14) {
      introGone = true;
      ui.dismissIntro();
    }
  }

  function drawFullMap(x: number, z: number, yaw: number): void {
    mapDirty = false;
    ui.record(
      damage.conditionOf(vehicle.spec.id), wallet.balance, wallet.sessionEarned,
      fines.sessionTotal, fines.lifetimeTotal, damage.repairs,
      gameMode,
      cityPlace?.police.enabled ?? true,
      `${weather.phaseName} ${weather.formattedTime}`,
      !weather.cyclePaused,
      weather.rain,
      cityPlace?.taxi.onDuty ?? false,
      cityPlace?.taxi.completedRides ?? 0,
      preset.label,
      audio.isMuted,
      touch.active ? touch.steerMode : null,
      vehicle.spec.id === "bus",
      cityPlace?.taxi.completedBusStops ?? 0,
      garage.hasBuilding,
      courier.active,
      courier.completed,
      cityPlace?.rivals.difficulty ?? "normal",
    );
    map.drawFull(x, z, yaw, cityPlace?.races, cityPlace?.surprises.foundTraps(vehicle.spec.id),
      cityPlace?.surprises.foundJumps(vehicle.spec.id), cityPlace?.events.dashTarget,
      cityPlace?.city.hiddenTunnels.foundTunnels(), cityPlace?.rivals.mapMarkers(),
      cityPlace?.repairShops.markers, cityPlace?.police.mapMarkers(),
      [...(cityPlace?.taxi.mapMarkers() ?? []), ...courier.mapMarkers(place.kind)],
      cityPlace?.dealership.mapMarkers() ?? []);
  }

  function cancelBuild(): void {
    if (!pending) return;
    pending.build.return(undefined);
    pending.finish?.return(map);
    retiring = pending.next.release();
    pending = undefined;
  }

  /** Keep this work outside the fixed steps, with a budget per rendered frame. */
  function preparePlace(): void {
    const deadline = performance.now() + 5;
    if (retiring) {
      do {
        if (retiring.next().done) retiring = undefined;
      } while (retiring && performance.now() < deadline);
      return;
    }
    if (!pending || pending.map) return;
    const job = pending;
    try {
      const count = job.next.world.colliders.len();
      if (count - job.preparedColliders >= (job.next.kind === "city" ? 800 : 96)) {
        // Grow Rapier's broadphase as colliders arrive, so the first step with
        // the player's car doesn't also have to register an entire city.
        job.next.world.step();
        job.preparedColliders = count;
        return;
      }
      do {
        if (job.finish || job.build.next().done) {
          job.finish ??= finishPlace(job.next, job.corridor);
          const result = job.finish.next();
          if (result.done) {
            job.map = result.value;
            return;
          }
        }
      } while (performance.now() < deadline);
    } catch (error) {
      console.error(error);
      cancelBuild();
      buildFailed = true;
      ui.toast("Couldn't open the road ahead", "Turn around and try again.");
    }
  }

  function* finishPlace(next: ActivePlace, corridor: Corridor): Generator<void, CityMap> {
    next.world.step();
    yield;
    const target = yield* makeMap(next);
    const camera = chase.camera.clone();
    const atStart = next.kind === corridor.from;
    const portal = atStart ? corridor.route[0] : corridor.route[corridor.route.length - 1];
    const lookDir = atStart ? -corridor.dir : corridor.dir;
    camera.position.set(portal.x, portal.y + 2.4, portal.z);
    camera.lookAt(
      portal.x + (corridor.axis === "x" ? lookDir * 100 : 0),
      portal.y,
      portal.z + (corridor.axis === "z" ? lookDir * 100 : 0),
    );
    if (next.kind === "city") next.city.render(camera.position, simSeconds);
    else if (next.kind === "desert") next.render(camera);
    else next.render(camera, simSeconds);
    yield* warmView(() => renderer, next.scene, camera);
    return target;
  }

  function activatePlace(next: ActivePlace, nextMap: CityMap, corridor: Corridor): void {
    const old = place;
    detachShared(old.scene);
    vehicle.moveToWorld(next.world);
    place = next;
    cityPlace = next.kind === "city" ? next : undefined;
    scene = next.scene;
    world = next.world;
    map = nextMap;
    weather.applyScene(scene, next.kind);
    courier.attachScene(scene);
    routeGuide.attachScene(scene);
    if (player.parent !== tunnelScene) mountShared(scene, place.kind);
    if (cityPlace) {
      bindCity(cityPlace);
      bindCityTaxi();
      cityPlace.races.car = vehicle.spec;
      cityPlace.pedestrians.reach = vehicle.spec.shape.reach;
    } else {
      if (old.kind === "city") old.taxi.stopDuty();
      ui.taxi(null);
    }
    const lo = Math.min(corridor.startCoord, corridor.endCoord);
    const hi = Math.max(corridor.startCoord, corridor.endCoord);
    skidMarks.keepTunnel(corridor.axis, lo, hi);
    hoodSmoke.clear();
    fines.resetTransient();
    rules.reset();
    streetName = corridor.roadName;
    airborne = null;
    saltRun = drift = trapSide = 0;
    ui.clearRace();
    ui.toast(placeLabel(next.kind));
    retiring = old.release();
  }

  function travel(): void {
    const { x, y, z } = vehicle.position;
    const corridor = activeCorridorAt(place.kind, x, y, z);
    if (!corridor) {
      if (activeCorridor) cancelBuild();
      activeCorridor = undefined;
      buildFailed = false;
      return;
    }
    if (!activeCorridor && cityPlace) {
      const { phase } = cityPlace.races;
      if (phase !== "roam") leaveRace();
      if (phase === "countdown" || phase === "racing") {
        ui.toast("Race ended", "You entered the tunnel.");
      }
      cityPlace.events.clear();
      cityPlace.police.clear();
      ui.police(cityPlace.police.status);
      airborne = null;
    }
    activeCorridor = corridor;
    const towardTo = place.kind === corridor.from;
    const targetKind: PlaceKind = towardTo ? corridor.to : corridor.from;
    const direction = towardTo ? corridor.dir : -corridor.dir;
    const coord = corridor.axis === "x" ? x : z;
    const velAlong = corridor.axis === "x" ? velocity.x : velocity.z;
    const distanceInto = direction * (coord - corridor.midCoord);
    const movingAcross = direction * velAlong > 0;
    // After a switch, rebuild the place we left only if the car turns back.
    if (!pending && !retiring && !buildFailed && movingAcross) {
      pending = { ...createPlace(targetKind), corridor };
    }
    if (distanceInto < corridor.repeat || !movingAcross) return;
    if (pending?.map && pending.corridor.id === corridor.id) {
      const ready = pending;
      pending = undefined;
      activatePlace(ready.next, ready.map!, corridor);
      return;
    }
    // The walls, lighting and markings at both positions are identical.
    const delta = -direction * corridor.repeat;
    const dx = corridor.axis === "x" ? delta : 0;
    const dz = corridor.axis === "z" ? delta : 0;
    vehicle.shift(dx, dz);
    chase.shift(dx, dz);
    skidMarks.shiftTunnel(corridor.axis, delta, corridor.midCoord - 80, corridor.midCoord + 80);
    airborne = null;
    repeats++;
  }

  bootEl.classList.add("hidden");

  function frame(now: number): void {
    rafId = 0;

    const sampled = input.sample();
    if (sampled.throttle || sampled.brake || sampled.handbrake || sampled.steer) lastActivity = now;

    const idle = now - lastActivity >= IDLE_TIMEOUT_MS;
    const shouldStop = document.hidden || blurred || idle || paused || ui.mapOpen || ui.shopOpen || photoMode.active;
    if (shouldStop !== stopped) {
      stopped = shouldStop;
      accumulator = 0;
      audio.setDucked(stopped);
      if (stopped) {
        pauseOverlay.classList.toggle("hidden", ui.mapOpen || ui.shopOpen || photoMode.active);
        pauseReason.textContent = paused ? "Press P to carry on." : "Click or press any key to carry on.";
        if (ui.mapOpen) {
          if (mapDirty) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
        } else if (photoMode.active) {
          renderPhotoFrame();
        } else if (!ui.shopOpen) {
          renderer.render(renderScene(), chase.camera);
        }
      } else {
        pauseOverlay.classList.add("hidden");
      }
    }
    if (stopped) {
      if (ui.mapOpen && mapDirty) drawFullMap(vehicle.position.x, vehicle.position.z, headingYaw());
      // Stop scheduling animation frames while paused/blurred/map-open/photo-mode (0% CPU/GPU).
      return;
    }

    rafId = requestAnimationFrame(frame);

    // Cap render rate to preset.maxFps (60 fps on Balanced) so 120/144 Hz screens
    // don't double CPU/GPU work when physics runs at 60 Hz.
    const minFrameMs = 1000 / preset.maxFps;
    if (lastRender > 0 && now - lastRender < minFrameMs - 1.5) return;
    lastRender = now;

    const frameStart = performance.now();
    let realDt = Math.min((now - last) / 1000, 0.25);
    last = now;
    if (dropNextDt) {
      realDt = 0;
      dropNextDt = false;
    }

    accumulator += realDt;
    const physicsStart = performance.now();
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
      step(input.sample());
      accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) accumulator = 0;
    stats.physicsMs = performance.now() - physicsStart;
    stats.steps = steps;

    preparePlace();
    draw(accumulator / FIXED_DT, realDt, steps > 0);

    stats.cpuMs = performance.now() - frameStart;
    stats.frameMs = realDt * 1000;
    stats.renderScale = renderScale;
    stats.preset = preset.label;

    const slowMs = minFrameMs * 1.25;
    const fastMs = minFrameMs * 1.1;
    if (stats.frameMs > slowMs) {
      slowFrames++;
      fastFrames = 0;
    } else if (stats.frameMs < fastMs) {
      fastFrames++;
      slowFrames = 0;
    }
    if (slowFrames > 45 && renderScale > preset.minScale) {
      renderScale = Math.max(preset.minScale, renderScale - 0.1);
      renderer.setPixelRatio(basePixelRatio * renderScale);
      slowFrames = 0;
    } else if (fastFrames > 180 && renderScale < preset.scale) {
      renderScale = Math.min(preset.scale, renderScale + 0.1);
      renderer.setPixelRatio(basePixelRatio * renderScale);
      fastFrames = 0;
    }
  }

  rafId = requestAnimationFrame(frame);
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
    // Nothing to do: the record just isn't kept.
  }
}

boot().catch((error: unknown) => {
  console.error(error);
  const bootMsg = document.getElementById("boot-msg");
  if (bootMsg) bootMsg.textContent = "Couldn't start. Your browser needs WebGL 2 for this game.";
});

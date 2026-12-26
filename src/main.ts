import { districtName } from "./city/plan";
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  GFX_ORDER,
  GFX_PRESETS,
  buildGfxPanel,
  loadGfx,
  persistGfx,
  type GfxName,
} from "./graphics";
import { Vehicle } from "./vehicle";
import { CarMesh } from "./car-mesh";
import { CARS, FIRST_CAR, type CarId, type CarSpec } from "./cars";
import { HiddenCars, clearOfHidingSpots } from "./hidden-cars";
import { SkidMarks } from "./skidmarks";
import { ChaseCamera } from "./chase-camera";
import { CarAudio } from "./audio";
import { Hud, type FrameStats } from "./hud";
import { Input, type InputState } from "./input";
import { buildTuningPanel, loadTuning, type Tuning } from "./tuning";
import { GhostReplay } from "./ghost";
import { GameUi } from "./game-ui";
import { CityMap } from "./map";
import { Races, type RaceDef } from "./races";
import { Surprises, clearOfSurpriseSpots } from "./surprises";
import { WorldEvents, type EventKind } from "./events";
import { City, KERB_GROUP } from "./city/city";
import { Props } from "./city/props";
import { Traffic, type PlayerProbe } from "./city/traffic";
import { Pedestrians } from "./city/pedestrians";
import { districtAt } from "./city/layout";
import { CLIMB } from "./city/hill";
import { areaAt, nearestAnyRoad } from "./city/roads";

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
  bootMsg.textContent = "Building the city";
  await new Promise((resolve) => setTimeout(resolve, 30)); // let that paint

  // --- Renderer ------------------------------------------------------------
  let gfxName = loadGfx();
  let preset = GFX_PRESETS[gfxName];
  let basePixelRatio = Math.min(devicePixelRatio, preset.maxPixelRatio);
  let renderScale = preset.scale;

  const createRenderer = (): THREE.WebGLRenderer => {
    const r = new THREE.WebGLRenderer({
      antialias: preset.antialias,
      powerPreference: "high-performance",
      stencil: false,
    });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.setPixelRatio(basePixelRatio * renderScale);
    r.setSize(innerWidth, innerHeight);
    document.body.append(r.domElement);
    return r;
  };
  let antialiasOn = preset.antialias;
  let renderer = createRenderer();

  // --- World ---------------------------------------------------------------
  const scene = new THREE.Scene();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.integrationParameters.dt = FIXED_DT;

  const city = new City(scene, RAPIER, world);
  const props = new Props(
    scene,
    RAPIER,
    world,
    city.propSpawns.filter((p) => clearOfHidingSpots(p) && clearOfSurpriseSpots(p)),
  );
  const traffic = new Traffic(scene, RAPIER, world, (x, z) => city.heightAt(x, z));
  const pedestrians = new Pedestrians(scene, (x, z) => city.heightAt(x, z));
  const races = new Races(scene, (x, z) => city.heightAt(x, z));

  const hiddenCars = new HiddenCars(scene, RAPIER, world, (x, z) => city.heightAt(x, z));
  const surprises = new Surprises(scene, RAPIER, world);
  const events = new WorldEvents(scene, RAPIER, world);

  // --- Your cars -----------------------------------------------------------
  const tunings = new Map<CarId, Tuning>();
  const tuningKey = (spec: CarSpec) => (spec === FIRST_CAR ? "" : spec.id);
  const tuningFor = (spec: CarSpec): Tuning => {
    let tuning = tunings.get(spec.id);
    if (!tuning) tunings.set(spec.id, (tuning = loadTuning(tuningKey(spec), spec.tuning)));
    return tuning;
  };
  const carMeshes = new Map<CarId, CarMesh>();
  const meshFor = (spec: CarSpec): CarMesh => {
    let mesh = carMeshes.get(spec.id);
    if (!mesh) {
      mesh = new CarMesh(spec);
      carMeshes.set(spec.id, mesh);
      scene.add(mesh.root);
    }
    return mesh;
  };
  const vehicle = new Vehicle(
    RAPIER,
    world,
    hiddenCars.last,
    tuningFor(hiddenCars.last),
    new THREE.Vector3(START.x, hiddenCars.last.rideHeight, START.z),
    KERB_GROUP,
  );
  let carMesh = meshFor(vehicle.spec);
  const skidMarks = new SkidMarks();
  scene.add(skidMarks.mesh);
  const ghost = new GhostReplay();
  ghost.addTo(scene);

  const chase = new ChaseCamera(innerWidth / innerHeight);
  const input = new Input();
  const audio = new CarAudio();
  const ui = new GameUi();
  const map = new CityMap(ui.mini, ui.full, city.footprints, city.lawns, city.country.outlines, city.country.placedOutlines);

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

  function putCar(x: number, z: number, yaw: number): void {
    vehicle.place({ x, y: city.heightAt(x, z) + vehicle.spec.rideHeight, z }, yaw);
    skidMarks.lift();
    traffic.clear(vehicle.position, 7 + vehicle.spec.shape.reach[1]);
    chase.snap();
    airborne = null;
    surprises.resetTransient();
  }

  /** Points everything that cares about the car at the one you are in now. */
  function settleInto(spec: CarSpec): void {
    carMesh.root.visible = false;
    carMesh = meshFor(spec);
    carMesh.root.visible = true;
    // Pose it now: while paused, no frame comes along to do it.
    carMesh.update(vehicle.position, vehicle.quaternion, vehicle.wheels, vehicle.telemetry.brake > 0.05);
    skidMarks.lift();
    chase.rig = spec.camera;
    audio.voice = spec.voice;
    pedestrians.reach = spec.shape.reach;
    probe.reach = spec.shape.reach;
    races.car = spec;
    buildTuningPanel(devPanels[2], tuningKey(spec), tuningFor(spec), spec.tuning, (key) => {
      if (key === "mass" || key === "comHeight") vehicle.applyMassProperties();
    });
    ui.garage(hiddenCars.owned, spec, hiddenCars.hints());
    ui.discoveries(surprises.summary());
    surprises.resetTransient();
  }

  function takeHiddenCar(spec: CarSpec): void {
    const at = hiddenCars.take(spec);
    if (!at) return;
    vehicle.become(spec, tuningFor(spec));
    vehicle.place({ x: at.x, y: at.y + 0.1, z: at.z }, at.yaw);
    traffic.clear(vehicle.position, 7 + spec.shape.reach[1]);
    settleInto(spec);
    hiddenCars.remember(spec);
    chase.snap();
    airborne = null;
    audio.chime([523, 659, 784, 1047], 0.1);
    ui.toast(spec.name, "It's yours. Press V to switch cars.");
  }

  /** On to the next car you own that has room to stand here. */
  function switchCar(): void {
    const { owned } = hiddenCars;
    if (owned.length < 2) return ui.toast("One car so far", "More are hidden around the city. Press M for hints.");
    if (races.phase === "countdown" || races.phase === "racing") return ui.toast("Finish the race first");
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
      hiddenCars.remember(spec);
      ui.toast(spec.name, tight.length ? `No room here for the ${tight.join(" or the ")}.` : "");
      return;
    }
    ui.toast("Too tight to switch here");
  }

  /** Rights the car on the nearest street, in the lane that matches its heading. */
  function backOnTheRoad(): void {
    const road = nearestAnyRoad(vehicle.position.x, vehicle.position.z, false);
    const yaw = headingYaw();
    const way = Math.sin(yaw) * road.dx - Math.cos(yaw) * road.dz >= 0 ? 1 : -1;
    const [dx, dz] = [road.dx * way, road.dz * way];
    const lane = road.half / 2;
    putCar(road.x - dz * lane, road.z + dx * lane, Math.atan2(dx, -dz));
  }

  function startRace(race: RaceDef): void {
    events.clear();
    audio.setSiren(null);
    ui.hideRace();
    skidMarks.clear();
    putCar(race.start.x, race.start.z, race.start.yaw);
    traffic.clear(vehicle.position, 34);
    ghost.load(race.id, vehicle.spec);
    races.begin(race);
  }

  function leaveRace(): void {
    races.leave();
    ghost.stop();
    ui.hideRace();
  }

  races.onCount = (n) => {
    ui.counting(n);
    audio.chime([n > 0 ? 440 : 880], 0.09, 0.2);
    if (n === 0) ghost.start();
  };
  races.onCheckpoint = () => audio.chime([660, 990]);
  races.onFinish = (result, samples) => {
    ghost.stop();
    if (result.isBest) ghost.setSamples(samples);
    audio.chime(result.medal ? [523, 659, 784, 1047] : [523, 659], 0.12);
    ui.showResult(races);
  };
  traffic.onHonk = (distance) => audio.horn(0.12 * Math.max(0, 1 - distance / 50), 0.84, 0.5);
  surprises.onToast = (t) => ui.toast(t.title, t.detail);
  surprises.onTrapFlash = () => audio.chime([780, 1040], 0.055, 0.14);
  surprises.onSecret = () => audio.chime([523, 659, 784, 1047], 0.09, 0.16);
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
  events.onChime = (notes, spacing, level) => audio.chime(notes, spacing, level);
  events.onHorn = (distance, pitch = 1.15) => audio.horn(0.14 * Math.max(0, 1 - distance / 75), pitch, 0.25);
  events.onBargeHorn = (distance) => audio.foghorn(0.24 * Math.max(0, 1 - distance / 270), 0.96, 1.05);
  events.onClatter = () => audio.clatter();

  // --- Bindings ------------------------------------------------------------
  let paused = false;
  let hornUntil = 0;
  input.onPress("KeyR", () => {
    if (races.phase !== "countdown") backOnTheRoad();
  });
  input.onPress("KeyE", () => {
    if (races.phase === "roam" && races.nearby) startRace(races.nearby);
    else if (races.phase === "finished" && races.current) startRace(races.current);
    else if (races.phase === "roam" && hiddenCars.nearby) takeHiddenCar(hiddenCars.nearby);
  });
  input.onPress("Escape", () => {
    if (ui.mapOpen) ui.toggleMap(false);
    else if (races.phase !== "roam") leaveRace();
    else events.leaveDash();
  });
  input.onPress("KeyM", () => ui.toggleMap());
  function soundHorn(): void {
    audio.horn(0.18, vehicle.spec.voice.horn);
    hornUntil = simSeconds + 1;
    if (races.phase === "roam") {
      if (!events.acceptDash(probe)) {
        surprises.onHorn(vehicle.position, vehicle.telemetry.speed, true);
      }
    }
  }
  input.onPress("KeyH", soundHorn);
  input.onPress("KeyV", switchCar);
  input.onPress("KeyC", () => chase.cycleMode());
  input.onPress("KeyN", () => ui.toast(audio.toggleMute() ? "Sound off" : "Sound on"));
  input.onPress("KeyP", () => (paused = !paused));
  input.onPress("KeyG", () => {
    applyGfx(GFX_ORDER[(GFX_ORDER.indexOf(gfxName) + 1) % GFX_ORDER.length]);
    ui.toast(`${preset.label} graphics`);
  });

  function applyGfx(name: GfxName): void {
    if (name === gfxName) return;
    gfxName = name;
    preset = GFX_PRESETS[name];
    persistGfx(name);
    basePixelRatio = Math.min(devicePixelRatio, preset.maxPixelRatio);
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
  const PAUSED_RENDER_MS = 500;
  const pauseOverlay = document.getElementById("paused")!;
  const pauseReason = document.getElementById("paused-reason")!;
  let blurred = false;
  let lastActivity = performance.now();
  let lastPausedRender = 0;
  let stopped = false;
  let dropNextDt = false;

  const bumpActivity = () => {
    lastActivity = performance.now();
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
  addEventListener("keydown", startAudio, { once: true });
  addEventListener("pointerdown", startAudio, { once: true });
  addEventListener("resize", () => {
    basePixelRatio = Math.min(devicePixelRatio, preset.maxPixelRatio);
    renderer.setPixelRatio(basePixelRatio * renderScale);
    renderer.setSize(innerWidth, innerHeight);
    chase.resize(innerWidth / innerHeight);
  });

  // --- Simulation ----------------------------------------------------------
  let simSeconds = 0;
  let upended = 0;
  let airborne: { x: number; z: number; seconds: number } | null = null;
  let bestJump = Number(readStorage(BEST_JUMP_KEY)) || 0;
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
    const drive = new URLSearchParams(location.search).get("drive");
    if (drive) {
      const [x, z] = drive.split(",").map(Number);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        const road = nearestAnyRoad(x, z);
        let climb = -1;
        let distance = road.distance;
        CLIMB.forEach((point, i) => {
          const d = Math.hypot(point.x - x, point.z - z);
          if (d < distance) {
            climb = i;
            distance = d;
          }
        });
        if (climb < 0) putCar(road.x, road.z, Math.atan2(road.dx, -road.dz));
        else {
          const point = CLIMB[climb];
          const before = CLIMB[Math.max(0, climb - 1)];
          const after = CLIMB[Math.min(CLIMB.length - 1, climb + 1)];
          putCar(point.x, point.z, Math.atan2(after.x - before.x, before.z - after.z));
        }
      }
    }
  }

  /** One fixed step. The render loop and any scripted test share this exactly. */
  function step(state: InputState): void {
    simSeconds += FIXED_DT;
    const held = races.phase === "countdown";
    const roaming = races.phase === "roam";
    city.step(FIXED_DT);
    vehicle.update(held ? HOLD : state, FIXED_DT);
    probe.heading.set(0, 0, -1).applyQuaternion(vehicle.quaternion).setY(0).normalize();
    events.step(FIXED_DT, roaming, probe, traffic, city.drawbridge);
    traffic.step(FIXED_DT, probe, events.hazard());

    const before = vehicle.body.linvel();
    world.step();
    vehicle.syncTransform();
    const after = vehicle.body.linvel();
    velocity.set(after.x, after.y, after.z);

    // Tyres can only change speed by a fraction of a metre per second in one
    // step; anything sharper was a collision.
    const jolt = Math.hypot(after.x - before.x, after.z - before.z);
    if (jolt > 1.1) {
      audio.crash(jolt / 9);
      chase.jolt(Math.min(1, jolt / 10));
    }
    if (props.step(vehicle.position) > 0) audio.clatter();
    if (vehicle.telemetry.speed < 1.5 && vehicle.telemetry.wheelsOnGround < 4) {
      props.slipOutFromUnder(vehicle.body.collider(0));
      events.slipOutFromUnder(vehicle.body.collider(0));
    }

    skidMarks.update(vehicle.wheels, vehicle.spec.shape.wheelWidth);
    trackJump();
    races.step(FIXED_DT, vehicle.position, vehicle.quaternion);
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

    // On its roof or side and going nowhere: set it back on its wheels.
    const upright = 1 - 2 * (vehicle.quaternion.x ** 2 + vehicle.quaternion.z ** 2);
    upended = upright < 0.35 && vehicle.telemetry.speed < 4 ? upended + FIXED_DT : 0;
    if (upended > 1.2) {
      upended = 0;
      putCar(vehicle.position.x, vehicle.position.z, headingYaw());
    }

    const { x, y, z } = vehicle.position;
    // Squeezed through the ground somehow: nothing down there to stop the fall.
    if (y < city.heightAt(x, z) - 14) backOnTheRoad();
    else if (city.isWater(x, y, z)) {
      audio.splash();
      const area = areaAt(x, z);
      ui.toast(area && (x < 0 || Math.abs(z - 10) > 40) ? "In the sea" : "In the river", "Back on the road you go.");
      backOnTheRoad();
    }
  }

  function trackJump(): void {
    if (races.phase !== "roam") {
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
    if (seconds < 0.75 || metres < 14) return;
    const record = metres > bestJump + 0.5;
    if (record) {
      bestJump = metres;
      writeStorage(BEST_JUMP_KEY, metres.toFixed(1));
    }
    const toast = surprises.recordJump(x0, z0, z, metres, vehicle.spec, record);
    if (toast.fanfare) audio.chime([587, 880], 0.08, 0.15);
    ui.toast(toast.title, toast.detail);
  }

  traffic.populate(vehicle.position);

  if (import.meta.env.DEV) {
    const { makeAutopilot } = await import("./dev/autopilot");
    const { makeHandlingProbe } = await import("./dev/handling");
    const game = {
      vehicle, city, props, traffic, races, world, scene, chase, ui, audio, hiddenCars, surprises, events,
      putCar, startRace, switchCar,
      honk: soundHorn,
      spawnEvent: (kind: EventKind, near = true) => events.spawn(kind, probe, traffic, city.drawbridge, near),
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
      setPaused: (value: boolean) => (paused = value),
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
  let slowFrames = 0;
  let fastFrames = 0;
  let rafTick = 0;
  let drawTick = 0;
  let streetName = "";
  let introGone = false;

  function draw(alpha: number, dt: number): void {
    position.lerpVectors(vehicle.prevPosition, vehicle.position, alpha);
    quaternion.slerpQuaternions(vehicle.prevQuaternion, vehicle.quaternion, alpha);
    const seconds = simSeconds + alpha * FIXED_DT;

    carMesh.update(position, quaternion, vehicle.wheels, vehicle.telemetry.brake > 0.05);
    chase.update(position, quaternion, velocity, vehicle.telemetry, dt);
    props.render(chase.camera);
    traffic.render();
    events.render(seconds);
    surprises.render(chase.camera.position, seconds);
    pedestrians.update(dt, vehicle.position, velocity, simSeconds < hornUntil, events.hazard());
    city.render(chase.camera.position, seconds);
    races.render(seconds, chase.camera.position);
    hiddenCars.render(seconds, chase.camera.position);
    audio.update(vehicle.telemetry);
    audio.setSiren(events.sirenDistance, dt);
    ghost.update(races.seconds);
    renderer.render(scene, chase.camera);

    if (devMode) {
      hud.update(stats, renderer.info, vehicle.telemetry, vehicle.wheels, chase.mode, dt);
      return;
    }

    const yaw = headingYaw();
    ui.drive(vehicle.telemetry.speed, vehicle.telemetry.gear);
    // The map redraws every other frame; nobody can tell, and it halves the cost.
    if (drawTick++ % 2 === 0) map.drawMini(position.x, position.z, yaw, vehicle.telemetry.speed, races, events.dashTarget);
    if (ui.mapOpen) {
      map.drawFull(
        position.x,
        position.z,
        yaw,
        races,
        surprises.foundTraps(vehicle.spec.id),
        surprises.foundJumps(vehicle.spec.id),
        events.dashTarget,
      );
    }
    if (drawTick % 15 === 0) {
      const area = areaAt(position.x, position.z);
      const district = area ?? districtAt(position.x, position.z);
      const road = nearestAnyRoad(position.x, position.z);
      // Hold the last name through junctions so the sign doesn't flicker.
      if (road.distance < road.half + 2) streetName = road.name;
      else if (area && road.distance > road.half + 14) streetName = "Off the road";
      else if (district === "Hill Park") streetName = "Lookout Road";
      else if (district === "Harbour" && road.distance > 25) streetName = "Container Yard";
      ui.place(streetName, districtName(district));
    }

    const target = races.target(position);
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
    ui.race(races, aim, hiddenCars, events.dashOffer);
    if (!introGone && simSeconds > 14) {
      introGone = true;
      ui.dismissIntro();
    }
  }

  bootEl.classList.add("hidden");

  function frame(now: number): void {
    requestAnimationFrame(frame);
    if (preset.frameInterval > 1 && rafTick++ % preset.frameInterval !== 0) return;

    const frameStart = performance.now();
    let realDt = Math.min((now - last) / 1000, 0.25);
    last = now;
    if (dropNextDt) {
      realDt = 0;
      dropNextDt = false;
    }

    const sampled = input.sample();
    if (sampled.throttle || sampled.brake || sampled.handbrake || sampled.steer) bumpActivity();

    const idle = now - lastActivity >= IDLE_TIMEOUT_MS;
    const shouldStop = document.hidden || blurred || idle || paused || ui.mapOpen;
    if (shouldStop !== stopped) {
      stopped = shouldStop;
      accumulator = 0;
      audio.setDucked(stopped);
    }
    pauseOverlay.classList.toggle("hidden", !stopped || ui.mapOpen);
    if (stopped) {
      pauseReason.textContent = paused ? "Press P to carry on." : "Click or press any key to carry on.";
      if (ui.mapOpen || now - lastPausedRender >= PAUSED_RENDER_MS) {
        lastPausedRender = now;
        if (ui.mapOpen) {
          map.drawFull(
            vehicle.position.x,
            vehicle.position.z,
            headingYaw(),
            races,
            surprises.foundTraps(vehicle.spec.id),
            surprises.foundJumps(vehicle.spec.id),
            events.dashTarget,
          );
        }
        else renderer.render(scene, chase.camera);
      }
      return;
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

    draw(accumulator / FIXED_DT, realDt);

    stats.cpuMs = performance.now() - frameStart;
    stats.frameMs = realDt * 1000;
    stats.renderScale = renderScale;
    stats.preset = preset.label;

    const slowMs = 20 * preset.frameInterval;
    const fastMs = 18 * preset.frameInterval;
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

  requestAnimationFrame(frame);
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

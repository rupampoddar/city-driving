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
import { SkidMarks } from "./skidmarks";
import { Track } from "./track";
import { ChaseCamera } from "./chase-camera";
import { EngineAudio } from "./audio";
import { Hud, type FrameStats } from "./hud";
import { Input, type InputState } from "./input";
import { buildTuningPanel, loadTuning } from "./tuning";
import { LapTimer } from "./lap";
import { GhostReplay } from "./ghost";
import { GameUi } from "./menu";

/**
 * Hot Lap — Phase 1.
 *
 * The fixed 60 Hz physics is unchanged from Phase 0: a deterministic step the
 * render loop and any scripted test share exactly. What the step *does* has
 * gained a lap timer and a gate-crossing check; what the render loop paints
 * has gained an overlay UI and an optional ghost replay of the player's PB.
 *
 * Dev mode (F1) hides the game overlays and brings back the Phase-0 panels
 * (tuning, telemetry, perf, structures) so you can keep iterating on the car
 * between laps.
 */

const FIXED_DT = 1 / 60;
const MAX_STEPS_PER_FRAME = 5;
const SLOW_MO_SCALE = 0.25;

async function boot(): Promise<void> {
  const bootEl = document.getElementById("boot")!;
  const bootMsg = document.getElementById("boot-msg")!;

  await RAPIER.init();
  bootMsg.textContent = "building world…";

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

  const tuning = loadTuning();
  const track = new Track(scene, RAPIER, world);
  const vehicle = new Vehicle(RAPIER, world, tuning, track.spawn);
  const carMesh = new CarMesh();
  carMesh.addTo(scene);
  const skidMarks = new SkidMarks();
  scene.add(skidMarks.mesh);

  const chase = new ChaseCamera(innerWidth / innerHeight);
  const input = new Input();
  const audio = new EngineAudio();
  const lap = new LapTimer(track);
  const ghost = new GhostReplay();
  ghost.load();
  ghost.addTo(scene);
  const ui = new GameUi(document.getElementById("game-ui")!);
  const hud = new Hud(
    document.getElementById("perf")!,
    document.getElementById("telemetry")!,
    [document.getElementById("tuning")!, document.getElementById("help")!],
  );

  buildTuningPanel(document.getElementById("tuning")!, tuning, (key) => {
    if (key === "mass" || key === "comHeight") vehicle.applyMassProperties();
  });
  const gfxPanel = buildGfxPanel(document.getElementById("help")!, gfxName, applyGfx);

  // --- Dev mode toggle -----------------------------------------------------
  // F1 swaps between the game UI and the Phase-0 developer panels. Default
  // is the game UI so the first thing the player sees is "drive".
  let devMode = false;
  const devPanels = [
    document.getElementById("perf")!,
    document.getElementById("telemetry")!,
    document.getElementById("help")!,
  ];
  const tuningPanel = document.getElementById("tuning")!;
  const gameUiEl = document.getElementById("game-ui")!;
  const applyDevMode = (on: boolean) => {
    devMode = on;
    for (const el of devPanels) el.classList.toggle("hidden", !on);
    tuningPanel.classList.toggle("hidden", on);
    gameUiEl.style.display = on ? "none" : "";
  };
  input.onPress("F1", () => applyDevMode(!devMode));

  // --- Bindings ------------------------------------------------------------
  input.onPress("KeyR", () => {
    vehicle.reset();
    skidMarks.clear();
    if (!devMode) {
      // R is the universal "start over" — restart the lap immediately.
      lap.reset();
      ghost.stop();
      lap.beginCountdown();
      ghost.start();
    }
  });
  input.onPress("KeyC", () => chase.cycleMode());
  input.onPress("KeyH", () => {
    if (devMode) hud.toggle();
  });
  input.onPress("KeyM", () => audio.toggleMute());
  input.onPress("KeyK", () => skidMarks.clear());
  input.onPress("KeyG", () =>
    applyGfx(GFX_ORDER[(GFX_ORDER.indexOf(gfxName) + 1) % GFX_ORDER.length]),
  );
  input.onPress("Escape", () => {
    if (!devMode) {
      // Esc from the menu is a no-op; from a race, it parks you back at the menu.
      if (lap.snapshot.state !== "idle") {
        lap.reset();
        vehicle.reset();
        skidMarks.clear();
        ghost.stop();
      }
    }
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

  let paused = false;
  input.onPress("KeyP", () => {
    // P from the menu would freeze the physics right as the countdown starts;
    // it only matters once the player is actually driving.
    if (!devMode && lap.snapshot.state === "idle") return;
    paused = !paused;
  });

  // Any-key-to-start: only when the menu is visible. Game-start lives on the
  // first keydown after the countdown ends, not on every press.
  const onStartKey = (e: KeyboardEvent | MouseEvent) => {
    if (!ui.captureAnyKey()) return;
    if (e instanceof KeyboardEvent && (e.code === "F1" || e.code === "Escape")) return;
    if (e instanceof KeyboardEvent && e.repeat) return;
    e.preventDefault();
    input.setMuted(true);
    lap.beginCountdown();
    ghost.start();
  };
  addEventListener("keydown", onStartKey);
  addEventListener("pointerdown", onStartKey);

  // --- Auto-pause ---------------------------------------------------------
  const IDLE_TIMEOUT_MS = 180_000;
  const PAUSED_RENDER_MS = 500;
  const pauseOverlay = document.getElementById("paused")!;
  const pauseReason = document.getElementById("paused-reason")!;

  let blurred = false;
  let lastActivity = performance.now();
  let lastPausedRender = 0;
  let autoPaused = false;
  let dropNextDt = false;

  const bumpActivity = () => {
    lastActivity = performance.now();
  };
  addEventListener("keydown", bumpActivity);
  addEventListener("pointerdown", bumpActivity);
  addEventListener("blur", () => {
    blurred = true;
  });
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

  // Console handle for scripting repeatable laps.
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__game = {
      vehicle,
      track,
      world,
      tuning,
      get renderer() {
        return renderer;
      },
      scene,
      skidMarks,
      chase,
      carMesh,
      lap,
      ghost,
      setPaused: (value: boolean) => {
        paused = value;
      },
      start: () => {
        lap.beginCountdown();
        ghost.start();
      },
      drive: (overrides: Partial<InputState>, steps: number) => {
        const state: InputState = {
          steer: 0,
          throttle: 0,
          brake: 0,
          handbrake: 0,
          analog: true,
          ...overrides,
        };
        for (let i = 0; i < steps; i++) step(state);
      },
    };
  }

  const startAudio = () => audio.start();
  addEventListener("keydown", startAudio, { once: true });
  addEventListener("pointerdown", startAudio, { once: true });

  addEventListener("resize", () => {
    basePixelRatio = Math.min(devicePixelRatio, preset.maxPixelRatio);
    renderer.setPixelRatio(basePixelRatio * renderScale);
    renderer.setSize(innerWidth, innerHeight);
    chase.resize(innerWidth / innerHeight);
  });

  // --- Loop ----------------------------------------------------------------
  const interpolatedPosition = new THREE.Vector3();
  const interpolatedQuaternion = new THREE.Quaternion();
  const velocity = new THREE.Vector3();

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

  // Reusable scratch vector — crossing checks are 60 Hz and must not allocate.
  const _prevPos = new THREE.Vector3();

  /** One fixed step. The render loop and any scripted test share this exactly. */
  function step(state: InputState): void {
    _prevPos.copy(vehicle.position);
    vehicle.update(state, FIXED_DT);
    world.step();
    vehicle.syncTransform();
    skidMarks.update(vehicle.wheels);
    if (vehicle.position.y < -25) vehicle.reset();
    lap.step(FIXED_DT, _prevPos, vehicle.position, vehicle.quaternion, (samples) => {
      ghost.setSamples(samples);
    });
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
    if (sampled.throttle || sampled.brake || sampled.handbrake || sampled.steer) {
      bumpActivity();
    }

    const idle = now - lastActivity >= IDLE_TIMEOUT_MS;
    const shouldPause = document.hidden || blurred || idle;
    if (shouldPause !== autoPaused) {
      autoPaused = shouldPause;
      accumulator = 0;
      pauseOverlay.classList.toggle("hidden", !autoPaused);
      if (autoPaused) {
        pauseReason.textContent = document.hidden ? "tab hidden" : blurred ? "window unfocused" : "idle";
      }
      audio.setDucked(autoPaused);
    }

    if (autoPaused) {
      if (now - lastPausedRender >= PAUSED_RENDER_MS) {
        lastPausedRender = now;
        renderer.render(scene, chase.camera);
      }
      stats.cpuMs = performance.now() - frameStart;
      return;
    }

    const timeScale = input.isDown("KeyT") ? SLOW_MO_SCALE : 1;
    accumulator += realDt * timeScale;

    const physicsStart = performance.now();
    let steps = 0;
    if (paused) accumulator = 0;
    while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
      step(input.sample());
      accumulator -= FIXED_DT;
      steps++;
    }
    // Unmute input once the countdown finishes — held keys from "press any
    // key to start" must not drive the car the instant the race begins.
    // Re-mute when we return to the menu so held throttle/brake doesn't bleed
    // into the next lap.
    if (lap.snapshot.state === "racing" && input.isMuted()) {
      input.setMuted(false);
    } else if (lap.snapshot.state !== "racing" && !input.isMuted()) {
      input.setMuted(true);
    }
    if (steps === MAX_STEPS_PER_FRAME) accumulator = 0;
    stats.physicsMs = performance.now() - physicsStart;
    stats.steps = steps;

    const alpha = accumulator / FIXED_DT;
    interpolatedPosition.lerpVectors(vehicle.prevPosition, vehicle.position, alpha);
    interpolatedQuaternion.slerpQuaternions(vehicle.prevQuaternion, vehicle.quaternion, alpha);

    const linvel = vehicle.body.linvel();
    velocity.set(linvel.x, linvel.y, linvel.z);

    carMesh.update(
      interpolatedPosition,
      interpolatedQuaternion,
      vehicle.wheels,
      vehicle.telemetry.brake > 0.05,
    );
    chase.update(
      interpolatedPosition,
      interpolatedQuaternion,
      velocity,
      vehicle.telemetry,
      realDt,
    );
    audio.update(vehicle.telemetry);
    ghost.update(lap.snapshot.currentLapSeconds);

    renderer.render(scene, chase.camera);
    stats.cpuMs = performance.now() - frameStart;

    stats.frameMs = realDt * 1000;
    stats.renderScale = renderScale;
    stats.preset = preset.label;
    if (devMode) {
      hud.update(stats, renderer.info, vehicle.telemetry, vehicle.wheels, chase.mode, realDt);
    } else {
      ui.update(lap.snapshot);
    }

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

boot().catch((error: unknown) => {
  console.error(error);
  const bootMsg = document.getElementById("boot-msg");
  if (bootMsg) bootMsg.textContent = `failed to start: ${String(error)}`;
});
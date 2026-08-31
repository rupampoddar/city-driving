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

/**
 * Phase 0: is it fun to drive on an empty plane?
 *
 * Fixed 60 Hz physics, decoupled from rendering, with the chassis transform
 * interpolated between steps. That separation is here from the first commit
 * because retrofitting it later means re-tuning every handling number — the car
 * would silently change behaviour with frame rate.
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
  // The graphics preset owns everything about the picture: pixel budget, MSAA
  // (which needs a context rebuild), scale floors, and frame pacing. Physics
  // stays a fixed 60 Hz step in every preset.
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
  const hud = new Hud(
    document.getElementById("perf")!,
    document.getElementById("telemetry")!,
    [document.getElementById("tuning")!, document.getElementById("help")!],
  );

  buildTuningPanel(document.getElementById("tuning")!, tuning, (key) => {
    if (key === "mass" || key === "comHeight") vehicle.applyMassProperties();
  });
  const gfxPanel = buildGfxPanel(document.getElementById("help")!, gfxName, applyGfx);

  // --- Bindings ------------------------------------------------------------
  input.onPress("KeyR", () => {
    vehicle.reset();
    track.resetCones();
    skidMarks.clear();
  });
  input.onPress("KeyC", () => chase.cycleMode());
  input.onPress("KeyH", () => hud.toggle());
  input.onPress("KeyM", () => audio.toggleMute());
  input.onPress("KeyK", () => skidMarks.clear());
  input.onPress("KeyG", () =>
    applyGfx(GFX_ORDER[(GFX_ORDER.indexOf(gfxName) + 1) % GFX_ORDER.length]),
  );

  // MSAA lives in the GL context, so switching it rebuilds the renderer;
  // everything else is just re-deriving the pixel budget.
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

  // Freezing the simulation while still rendering lets you fly the camera around
  // a stopped car — and lets a console script step the world without the loop
  // stepping it underneath at the same time.
  let paused = false;
  input.onPress("KeyP", () => {
    paused = !paused;
  });

  // --- Auto-pause ---------------------------------------------------------
  // A potato PC should not burn CPU/GPU on a car nobody is watching. When the
  // tab is hidden, the window loses focus, or there is no input for a while,
  // physics stops, audio ducks, and the scene re-renders at ~2 fps so resizes
  // and tuning-panel edits stay visible. Any input resumes.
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
      // rAF was suspended while hidden; drop the elapsed wall time instead of
      // stepping physics across the gap.
      dropNextDt = true;
    }
  });

  // Console handle for poking at state while tuning, and for scripting repeatable
  // manoeuvres: pause, then drive the same fixed step the render loop uses.
  //
  //   __game.setPaused(true); __game.vehicle.reset();
  //   __game.drive({ throttle: 1 }, 300);
  //
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__game = {
      vehicle,
      track,
      world,
      tuning,
      // Getter: the renderer is replaced when a preset changes MSAA.
      get renderer() {
        return renderer;
      },
      scene,
      skidMarks,
      chase,
      carMesh,
      setPaused: (value: boolean) => {
        paused = value;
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
    // A monitor swap or browser zoom can change devicePixelRatio; re-derive.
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

  /** One fixed step. The render loop and any scripted test share this exactly. */
  function step(state: InputState): void {
    vehicle.update(state, FIXED_DT);
    world.step();
    vehicle.syncTransform();
    skidMarks.update(vehicle.wheels);
    // Driving off the edge of the pad drops the car forever, and coordinates
    // eventually get large enough to trip an assertion inside Rapier's solver.
    if (vehicle.position.y < -25) vehicle.reset();
  }

  bootEl.classList.add("hidden");

  function frame(now: number): void {
    requestAnimationFrame(frame);
    // Preset frame pacing: Low renders every other refresh (~30 fps on 60 Hz).
    // Physics is unaffected — the accumulator simply steps twice as often per
    // rendered frame, so handling is identical.
    if (preset.frameInterval > 1 && rafTick++ % preset.frameInterval !== 0) return;

    const frameStart = performance.now();
    // Clamping guards against the spiral of death after a tab has been hidden.
    let realDt = Math.min((now - last) / 1000, 0.25);
    last = now;
    if (dropNextDt) {
      realDt = 0;
      dropNextDt = false;
    }

    // A gamepad never fires DOM input events; a live stick counts as activity
    // for idle detection. sample() is cheap and reflects the keyboard too.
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
    // If the budget ran out, drop the backlog rather than compounding it.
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
    track.sync();
    chase.update(
      interpolatedPosition,
      interpolatedQuaternion,
      velocity,
      vehicle.telemetry,
      realDt,
    );
    audio.update(vehicle.telemetry);

    renderer.render(scene, chase.camera);
    // Measured after render, so draw-call submission counts against the CPU
    // budget — that submission cost is exactly what a draw-call budget is for.
    stats.cpuMs = performance.now() - frameStart;

    stats.frameMs = realDt * 1000;
    stats.renderScale = renderScale;
    stats.preset = preset.label;
    hud.update(stats, renderer.info, vehicle.telemetry, vehicle.wheels, chase.mode, realDt);

    // Dynamic resolution: the cheapest lever there is on a fill-limited iGPU,
    // and it degrades gracefully instead of dropping frames. Bounds and the
    // pacing floor come from the preset. The signal is the rAF interval, so
    // "fast" must mean "keeping up with the render budget" — measured against
    // the preset's frame interval, or a 30 fps preset could never recover.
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

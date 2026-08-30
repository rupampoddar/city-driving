import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";

import { Vehicle, WHEEL_RADIUS } from "./vehicle";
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
const MAX_PIXEL_RATIO = 1.5; // low-end targets gain nothing from a 3x buffer
const MIN_RENDER_SCALE = 0.6;
const SLOW_MO_SCALE = 0.25;

async function boot(): Promise<void> {
  const bootEl = document.getElementById("boot")!;
  const bootMsg = document.getElementById("boot-msg")!;

  await RAPIER.init();
  bootMsg.textContent = "building world…";

  // --- Renderer ------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: "high-performance",
    stencil: false,
  });
  const basePixelRatio = Math.min(devicePixelRatio, MAX_PIXEL_RATIO);
  let renderScale = 1;
  renderer.setPixelRatio(basePixelRatio);
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  document.body.append(renderer.domElement);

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

  // Freezing the simulation while still rendering lets you fly the camera around
  // a stopped car — and lets a console script step the world without the loop
  // stepping it underneath at the same time.
  let paused = false;
  input.onPress("KeyP", () => {
    paused = !paused;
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
      renderer,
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
    renderer.setSize(innerWidth, innerHeight);
    chase.resize(innerWidth / innerHeight);
  });

  // --- Loop ----------------------------------------------------------------
  const interpolatedPosition = new THREE.Vector3();
  const interpolatedQuaternion = new THREE.Quaternion();
  const velocity = new THREE.Vector3();

  const stats: FrameStats = { frameMs: 0, cpuMs: 0, physicsMs: 0, renderScale: 1, steps: 0 };
  let accumulator = 0;
  let last = performance.now();
  let slowFrames = 0;
  let fastFrames = 0;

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

    const frameStart = performance.now();
    // Clamping guards against the spiral of death after a tab has been hidden.
    const realDt = Math.min((now - last) / 1000, 0.25);
    last = now;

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
      tuning.restLength + WHEEL_RADIUS,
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
    hud.update(stats, renderer.info, vehicle.telemetry, vehicle.wheels, chase.mode, realDt);

    // Dynamic resolution: the cheapest lever there is on a fill-limited iGPU,
    // and it degrades gracefully instead of dropping frames.
    if (stats.frameMs > 20) {
      slowFrames++;
      fastFrames = 0;
    } else if (stats.frameMs < 13.5) {
      fastFrames++;
      slowFrames = 0;
    }
    if (slowFrames > 45 && renderScale > MIN_RENDER_SCALE) {
      renderScale = Math.max(MIN_RENDER_SCALE, renderScale - 0.1);
      renderer.setPixelRatio(basePixelRatio * renderScale);
      slowFrames = 0;
    } else if (fastFrames > 180 && renderScale < 1) {
      renderScale = Math.min(1, renderScale + 0.1);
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

import type { Input, InputState } from "./input";
import { isMobileDevice } from "./graphics";
import { isFullscreen, shareAlong, toggleFullscreen } from "./screen";

/**
 * Multi-touch driving controls and mobile HUD interactions.
 *
 * Activates automatically on touch/coarse-pointer devices (or `?mobile=1` in dev),
 * leaving desktop completely untouched. Uses Pointer Events with pointer capture
 * so left-thumb steering and right-thumb gas/brake/handbrake work smoothly together
 * and never stick on app switch or gesture cancel.
 */

export type TouchSteerMode = "buttons" | "slider";

const STEER_MODE_KEY = "city-driving.touch-steer.v1";

function loadSteerMode(): TouchSteerMode {
  try {
    return localStorage.getItem(STEER_MODE_KEY) === "slider" ? "slider" : "buttons";
  } catch {
    return "buttons";
  }
}

function persistSteerMode(mode: TouchSteerMode): void {
  try {
    localStorage.setItem(STEER_MODE_KEY, mode);
  } catch {
    // Ignore storage errors.
  }
}

export interface TouchCallbacks {
  onEnable?: () => void;
  onDisable?: () => void;
  onFirstGesture: () => void;
  onMapToggle: () => void;
  onPromptTap: () => void;
  onResumeTap: () => void;
  /** The browser can't show a page full screen. */
  onNoFullscreen: () => void;
}

export class TouchControls {
  readonly state: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: 0, analog: false };
  active = false;
  steerMode: TouchSteerMode = loadSteerMode();

  private readonly steerZone: HTMLElement;
  private readonly btnLeft: HTMLElement;
  private readonly btnRight: HTMLElement;
  private readonly sliderTrack: HTMLElement;
  private readonly sliderThumb: HTMLElement;
  private readonly btnGas: HTMLElement;
  private readonly btnBrake: HTMLElement;
  private readonly btnDrift: HTMLElement;
  private readonly btnTaxi: HTMLElement;
  private readonly btnCar: HTMLElement;

  /** Active steering pointer (shared across left/right pads so sliding works). */
  private steerPointerId: number | null = null;
  private gasPointers = new Set<number>();
  private brakePointers = new Set<number>();
  private driftPointers = new Set<number>();
  private keyboardIntro: string | null = null;

  constructor(
    private readonly input: Input,
    private readonly callbacks: TouchCallbacks,
  ) {
    const el = (id: string) => document.getElementById(id)!;
    this.steerZone = el("touch-steer");
    this.btnLeft = el("touch-left");
    this.btnRight = el("touch-right");
    this.sliderTrack = el("touch-slider");
    this.sliderThumb = el("touch-slider-thumb");
    this.btnGas = el("touch-gas");
    this.btnBrake = el("touch-brake");
    this.btnDrift = el("touch-drift");
    this.btnTaxi = el("touch-taxi");
    this.btnCar = el("touch-car");

    this.input.setTouchSource(this.state);
    this.applySteerMode();

    if (isMobileDevice()) {
      this.enable();
    } else {
      // A touchscreen laptop: whichever you used last, the screen or the keys, decides.
      addEventListener("touchstart", () => this.enable(), { passive: true });
      addEventListener("keydown", () => this.disable());
    }

    this.bindSteering();
    this.bindPedal(this.btnGas, this.gasPointers, "throttle");
    this.bindPedal(this.btnBrake, this.brakePointers, "brake");
    this.bindPedal(this.btnDrift, this.driftPointers, "handbrake");
    this.bindActions();

    addEventListener("blur", () => this.clearHeld());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.clearHeld();
    });
  }

  enable(): void {
    if (this.active) return;
    this.active = true;
    document.body.classList.add("touch-mode");
    const intro = document.getElementById("intro");
    if (intro) {
      this.keyboardIntro ??= intro.innerHTML;
      intro.innerHTML =
        "<span>Tap the small map for the big one</span>";
    }
    this.callbacks.onEnable?.();
  }

  private disable(): void {
    if (!this.active) return;
    this.active = false;
    this.clearHeld();
    document.body.classList.remove("touch-mode");
    const intro = document.getElementById("intro");
    if (intro && this.keyboardIntro !== null) intro.innerHTML = this.keyboardIntro;
    this.callbacks.onDisable?.();
  }

  toggleSteerMode(): TouchSteerMode {
    this.steerMode = this.steerMode === "buttons" ? "slider" : "buttons";
    persistSteerMode(this.steerMode);
    this.clearHeld();
    this.applySteerMode();
    return this.steerMode;
  }

  clearHeld(): void {
    this.steerPointerId = null;
    this.gasPointers.clear();
    this.brakePointers.clear();
    this.driftPointers.clear();
    this.state.steer = 0;
    this.state.throttle = 0;
    this.state.brake = 0;
    this.state.handbrake = 0;
    this.state.analog = false;
    this.btnLeft.classList.remove("pressed");
    this.btnRight.classList.remove("pressed");
    this.btnGas.classList.remove("pressed");
    this.btnBrake.classList.remove("pressed");
    this.btnDrift.classList.remove("pressed");
    this.sliderThumb.style.transform = "translateX(0px)";
  }

  syncQuickButtons(taxiOnDuty: boolean, ownedCarsCount: number, isBus = false): void {
    if (!this.active) return;
    const label = isBus ? "Bus" : "Taxi";
    if (this.btnTaxi.textContent !== label) this.btnTaxi.textContent = label;
    this.btnTaxi.classList.toggle("active-taxi", taxiOnDuty && !isBus);
    this.btnTaxi.classList.toggle("active-bus", taxiOnDuty && isBus);
    this.btnCar.hidden = ownedCarsCount <= 1;
  }

  private applySteerMode(): void {
    const isSlider = this.steerMode === "slider";
    this.steerZone.classList.toggle("slider-mode", isSlider);
  }

  private bindSteering(): void {
    const updateSteer = (e: PointerEvent) => {
      const rect = this.steerZone.getBoundingClientRect();
      if (rect.width <= 0) return;
      const norm = shareAlong(rect, e) * 2 - 1; // -1 .. +1
      if (this.steerMode === "slider") {
        const clamped = Math.max(-1, Math.min(1, norm));
        // Tiny center deadzone so holding dead-straight feels rock solid.
        const val = Math.abs(clamped) < 0.08 ? 0 : Math.sign(clamped) * ((Math.abs(clamped) - 0.08) / 0.92);
        this.state.steer = val;
        this.state.analog = true;
        const maxShift = Math.max(24, (this.sliderTrack.clientWidth - 48) * 0.5);
        this.sliderThumb.style.transform = `translateX(${(clamped * maxShift).toFixed(1)}px)`;
      } else {
        // Two-button pad with smooth slide-between support.
        const dir = norm < -0.06 ? -1 : norm > 0.06 ? 1 : 0;
        this.state.steer = dir;
        this.state.analog = false;
        this.btnLeft.classList.toggle("pressed", dir < 0);
        this.btnRight.classList.toggle("pressed", dir > 0);
      }
    };

    const onDown = (e: PointerEvent) => {
      e.preventDefault();
      this.callbacks.onFirstGesture();
      this.steerPointerId = e.pointerId;
      try {
        this.steerZone.setPointerCapture(e.pointerId);
      } catch {}
      updateSteer(e);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== this.steerPointerId) return;
      e.preventDefault();
      updateSteer(e);
    };

    const onEnd = (e: PointerEvent) => {
      if (e.pointerId !== this.steerPointerId) return;
      e.preventDefault();
      this.steerPointerId = null;
      this.state.steer = 0;
      this.state.analog = false;
      this.btnLeft.classList.remove("pressed");
      this.btnRight.classList.remove("pressed");
      this.sliderThumb.style.transform = "translateX(0px)";
    };

    this.steerZone.addEventListener("pointerdown", onDown);
    this.steerZone.addEventListener("pointermove", onMove);
    this.steerZone.addEventListener("pointerup", onEnd);
    this.steerZone.addEventListener("pointercancel", onEnd);
  }

  private bindPedal(
    el: HTMLElement,
    set: Set<number>,
    field: "throttle" | "brake" | "handbrake",
  ): void {
    const sync = () => {
      const held = set.size > 0;
      this.state[field] = held ? 1 : 0;
      el.classList.toggle("pressed", held);
    };
    const onDown = (e: PointerEvent) => {
      e.preventDefault();
      this.callbacks.onFirstGesture();
      set.add(e.pointerId);
      try {
        el.setPointerCapture(e.pointerId);
      } catch {}
      sync();
    };
    const onEnd = (e: PointerEvent) => {
      if (!set.has(e.pointerId)) return;
      e.preventDefault();
      set.delete(e.pointerId);
      sync();
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onEnd);
    el.addEventListener("pointercancel", onEnd);
  }

  private bindActions(): void {
    const tap = (id: string, fn: () => void) => {
      const node = document.getElementById(id);
      if (!node) return;
      node.addEventListener("click", (e) => {
        e.stopPropagation();
        this.callbacks.onFirstGesture();
        fn();
      });
    };

    const tray = document.getElementById("touch-tray")!;
    const menu = document.getElementById("touch-menu")!;
    const full = document.getElementById("touch-full")!;
    const openTray = (open: boolean) => {
      tray.hidden = !open;
      menu.setAttribute("aria-expanded", String(open));
      menu.textContent = open ? "Close" : "Menu";
    };
    tap("touch-menu", () => openTray(tray.hidden !== false));
    // These are done once; the camera, horn and car buttons stay for another tap.
    for (const id of ["touch-map", "touch-taxi", "touch-reset"]) tap(id, () => openTray(false));
    tap("touch-full", () => {
      void toggleFullscreen().then((ok) => {
        if (!ok) this.callbacks.onNoFullscreen();
      });
    });
    const syncFull = () => (full.hidden = isFullscreen());
    document.addEventListener("fullscreenchange", syncFull);
    syncFull();

    tap("touch-cam", () => this.input.trigger("KeyC"));
    tap("touch-horn", () => this.input.trigger("KeyH"));
    tap("touch-taxi", () => this.input.trigger("KeyJ"));
    tap("touch-reset", () => this.input.trigger("KeyR"));
    tap("touch-car", () => this.input.trigger("KeyV"));
    tap("touch-map", () => this.callbacks.onMapToggle());
    tap("minimap", () => this.callbacks.onMapToggle());
    tap("map-close", () => this.callbacks.onMapToggle());
    tap("race-exit", () => this.input.trigger("Escape"));
    tap("prompt", () => this.callbacks.onPromptTap());
    tap("result-again", () => this.input.trigger("KeyE"));
    tap("result-done", () => this.input.trigger("Escape"));
    tap("paused", () => this.callbacks.onResumeTap());
  }
}

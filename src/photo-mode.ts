import * as THREE from "three";

/**
 * Lightweight Photo Mode (F key or Map menu): pauses the world, hides HUD,
 * lets the player freely orbit & zoom around their car, tweak time of day and
 * rain, and save a clean PNG screenshot. Zero overhead when closed.
 */

export interface PhotoCallbacks {
  onTimeChange: (hours: number) => void;
  onToggleRain: () => void;
  onOrbit: () => void;
  onCapture: () => void;
  onExit: () => void;
}

export class PhotoMode {
  active = false;
  private yaw = 0.65;
  private pitch = 0.22;
  private distance = 7.5;
  private lift = 0.9;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private readonly target = new THREE.Vector3();

  private readonly panel: HTMLElement;
  private readonly timeSlider: HTMLInputElement;
  private readonly timeReadout: HTMLElement;
  private readonly rainBtn: HTMLButtonElement;

  constructor(private readonly callbacks: PhotoCallbacks) {
    this.panel = document.getElementById("photo-bar")!;
    this.timeSlider = document.getElementById("photo-time") as HTMLInputElement;
    this.timeReadout = document.getElementById("photo-time-label")!;
    this.rainBtn = document.getElementById("photo-rain") as HTMLButtonElement;

    this.timeSlider.addEventListener("input", () => {
      const h = Number(this.timeSlider.value);
      this.timeReadout.textContent = formatHour(h);
      this.callbacks.onTimeChange(h);
    });
    this.rainBtn.addEventListener("click", () => this.callbacks.onToggleRain());
    document.getElementById("photo-snap")!.addEventListener("click", () => this.callbacks.onCapture());
    document.getElementById("photo-exit")!.addEventListener("click", () => this.callbacks.onExit());

    const onDown = (e: PointerEvent) => {
      if (!this.active) return;
      if ((e.target as HTMLElement | null)?.closest("#photo-bar")) return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      if (!this.active || !this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.yaw -= dx * 0.008;
      this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.006, 0.04, 1.15);
      this.callbacks.onOrbit();
    };
    const onUp = () => {
      this.dragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      if (!this.active) return;
      this.distance = THREE.MathUtils.clamp(this.distance + e.deltaY * 0.008, 3.6, 22);
      this.callbacks.onOrbit();
    };

    addEventListener("pointerdown", onDown);
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onUp);
    addEventListener("wheel", onWheel, { passive: true });
  }

  open(carPos: THREE.Vector3, carYaw: number, carDistance: number, timeHours: number, rain: boolean): void {
    this.active = true;
    this.target.copy(carPos);
    this.yaw = carYaw + 0.55;
    this.pitch = 0.22;
    this.distance = Math.max(5.5, carDistance + 0.8);
    this.lift = 0.9;
    this.syncUi(timeHours, rain);
    this.panel.hidden = false;
    document.body.classList.add("photo-mode");
  }

  close(): void {
    this.active = false;
    this.dragging = false;
    this.panel.hidden = true;
    document.body.classList.remove("photo-mode");
  }

  syncUi(timeHours: number, rain: boolean): void {
    this.timeSlider.value = String(timeHours.toFixed(2));
    this.timeReadout.textContent = formatHour(timeHours);
    this.rainBtn.textContent = rain ? "Rain: On" : "Rain: Off";
    this.rainBtn.classList.toggle("on", rain);
  }

  applyCamera(camera: THREE.PerspectiveCamera, carPos: THREE.Vector3): void {
    this.target.set(carPos.x, carPos.y + this.lift, carPos.z);
    const cosP = Math.cos(this.pitch);
    camera.position.set(
      this.target.x + Math.sin(this.yaw) * cosP * this.distance,
      this.target.y + Math.sin(this.pitch) * this.distance,
      this.target.z + Math.cos(this.yaw) * cosP * this.distance,
    );
    camera.lookAt(this.target);
    if (camera.fov !== 56) {
      camera.fov = 56;
      camera.updateProjectionMatrix();
    }
  }
}

function formatHour(h: number): string {
  const total = Math.round(((h % 24) + 24) % 24 * 60);
  const hh = Math.floor(total / 60) % 24;
  const mm = total % 60;
  const ampm = hh >= 12 ? "PM" : "AM";
  const h12 = hh % 12 || 12;
  return `${String(h12).padStart(2, "0")}:${String(mm).padStart(2, "0")} ${ampm}`;
}

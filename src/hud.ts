import type * as THREE from "three";
import type { VehicleTelemetry, WheelState } from "./vehicle";

/**
 * Performance budgets and vehicle telemetry.
 *
 * The budgets are the ones from the plan, enforced from day one rather than
 * discovered in month five. Anything over budget goes red immediately — the
 * point is that you cannot ignore it while you work.
 */

export const BUDGETS = {
  frameMs: 16.7,
  cpuMs: 6,
  physicsMs: 3,
  drawCalls: 150,
  triangles: 200_000,
};

interface Row {
  label: string;
  value: HTMLSpanElement;
}

export interface FrameStats {
  frameMs: number;
  cpuMs: number;
  physicsMs: number;
  renderScale: number;
  preset: string;
  steps: number;
}

export class Hud {
  private readonly perfRows = new Map<string, Row>();
  private readonly telemetryRows = new Map<string, Row>();
  private readonly circle: CanvasRenderingContext2D;
  private readonly circleSize = 104;
  private frames = 0;
  private accumulated = 0;
  private fps = 0;
  private visible = true;

  constructor(
    private readonly perfEl: HTMLElement,
    private readonly telemetryEl: HTMLElement,
    private readonly otherPanels: HTMLElement[],
  ) {
    this.section(perfEl, "Performance");
    for (const label of ["fps", "frame", "cpu", "physics", "draws", "tris", "scale", "gfx", "steps"]) {
      this.perfRows.set(label, this.row(perfEl, label));
    }
    this.section(perfEl, "Memory");
    for (const label of ["geometries", "textures", "js heap"]) {
      this.perfRows.set(label, this.row(perfEl, label));
    }

    this.section(telemetryEl, "Telemetry");
    for (const label of ["speed", "gear", "rpm", "slip angle", "g lat", "g long", "wheels", "camera"]) {
      this.telemetryRows.set(label, this.row(telemetryEl, label));
    }

    this.section(telemetryEl, "Friction circle");
    const canvas = document.createElement("canvas");
    canvas.id = "circle";
    const dpr = Math.min(devicePixelRatio, 2);
    canvas.width = canvas.height = this.circleSize * dpr;
    canvas.style.width = canvas.style.height = `${this.circleSize}px`;
    telemetryEl.append(canvas);
    this.circle = canvas.getContext("2d")!;
    this.circle.scale(dpr, dpr);
  }

  toggle(): void {
    this.visible = !this.visible;
    for (const el of [this.perfEl, this.telemetryEl, ...this.otherPanels]) {
      el.classList.toggle("hidden", !this.visible);
    }
  }

  update(
    stats: FrameStats,
    info: THREE.WebGLRenderer["info"],
    telemetry: VehicleTelemetry,
    wheels: readonly WheelState[],
    cameraMode: string,
    dt: number,
  ): void {
    if (!this.visible) return;

    this.frames++;
    this.accumulated += dt;
    if (this.accumulated >= 0.25) {
      this.fps = this.frames / this.accumulated;
      this.frames = 0;
      this.accumulated = 0;

      // Text updates run at 4 Hz: rewriting a dozen DOM nodes every frame is
      // itself a measurable cost on the low-end target.
      this.set(this.perfRows, "fps", this.fps.toFixed(0), this.fps < 55);
      this.set(this.perfRows, "frame", `${stats.frameMs.toFixed(1)} ms`, stats.frameMs > BUDGETS.frameMs);
      this.set(this.perfRows, "cpu", `${stats.cpuMs.toFixed(1)} ms`, stats.cpuMs > BUDGETS.cpuMs);
      this.set(
        this.perfRows,
        "physics",
        `${stats.physicsMs.toFixed(2)} ms`,
        stats.physicsMs > BUDGETS.physicsMs,
      );
      this.set(
        this.perfRows,
        "draws",
        `${info.render.calls} / ${BUDGETS.drawCalls}`,
        info.render.calls > BUDGETS.drawCalls,
      );
      this.set(
        this.perfRows,
        "tris",
        `${(info.render.triangles / 1000).toFixed(1)}k / ${BUDGETS.triangles / 1000}k`,
        info.render.triangles > BUDGETS.triangles,
      );
      this.set(this.perfRows, "scale", `${(stats.renderScale * 100).toFixed(0)}%`, stats.renderScale < 0.85);
      this.set(this.perfRows, "gfx", stats.preset, false);
      this.set(this.perfRows, "steps", String(stats.steps), stats.steps > 2);
      this.set(this.perfRows, "geometries", String(info.memory.geometries), false);
      this.set(this.perfRows, "textures", String(info.memory.textures), false);

      const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      this.set(
        this.perfRows,
        "js heap",
        memory ? `${(memory.usedJSHeapSize / 1048576).toFixed(0)} MB` : "n/a",
        memory ? memory.usedJSHeapSize > 400 * 1048576 : false,
      );

      this.set(this.telemetryRows, "speed", `${(telemetry.speed * 3.6).toFixed(0)} km/h`, false);
      this.set(this.telemetryRows, "gear", telemetry.gear === -1 ? "R" : String(telemetry.gear), false);
      this.set(
        this.telemetryRows,
        "rpm",
        `${telemetry.rpm.toFixed(0)}`,
        telemetry.rpm > 7000,
      );
      this.set(
        this.telemetryRows,
        "slip angle",
        `${((telemetry.sideslip * 180) / Math.PI).toFixed(1)}°`,
        Math.abs(telemetry.sideslip) > 0.35,
      );
      this.set(this.telemetryRows, "g lat", telemetry.gLat.toFixed(2), false);
      this.set(this.telemetryRows, "g long", telemetry.gLong.toFixed(2), false);
      this.set(
        this.telemetryRows,
        "wheels",
        `${telemetry.wheelsOnGround} / 4`,
        telemetry.wheelsOnGround < 4,
      );
      this.set(this.telemetryRows, "camera", cameraMode, false);
    }

    this.drawFrictionCircle(telemetry, wheels);
  }

  private drawFrictionCircle(telemetry: VehicleTelemetry, wheels: readonly WheelState[]): void {
    const ctx = this.circle;
    const size = this.circleSize;
    const cx = size / 2;
    const cy = size / 2;
    const scale = size / 2 - 10; // edge of the plot = 2 g

    ctx.clearRect(0, 0, size, size);

    ctx.strokeStyle = "rgba(255,255,255,0.13)";
    ctx.lineWidth = 1;
    for (const g of [1, 2]) {
      ctx.beginPath();
      ctx.arc(cx, cy, (scale * g) / 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx - scale, cy);
    ctx.lineTo(cx + scale, cy);
    ctx.moveTo(cx, cy - scale);
    ctx.lineTo(cx, cy + scale);
    ctx.stroke();

    // Per-wheel load, drawn in the corner each wheel sits in. Watching these
    // pump under braking and turn-in is the quickest read on weight transfer.
    for (const wheel of wheels) {
      const wx = cx + (wheel.index % 2 === 0 ? -1 : 1) * (scale * 0.66);
      const wy = cy + (wheel.isFront ? -1 : 1) * (scale * 0.66);
      const load = Math.min(1, wheel.load / 8000);
      ctx.fillStyle = wheel.contact
        ? `rgba(88,166,255,${0.16 + load * 0.72})`
        : "rgba(255,123,114,0.28)";
      ctx.beginPath();
      ctx.arc(wx, wy, 3 + load * 5, 0, Math.PI * 2);
      ctx.fill();
    }

    const x = cx + telemetry.gLat * (scale / 2);
    const y = cy - telemetry.gLong * (scale / 2);
    const magnitude = Math.hypot(telemetry.gLat, telemetry.gLong);
    ctx.fillStyle = magnitude > 1.4 ? "#ff7b72" : magnitude > 0.9 ? "#e3b341" : "#7ee787";
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  private section(parent: HTMLElement, title: string): void {
    const heading = document.createElement("h2");
    heading.textContent = title;
    parent.append(heading);
  }

  private row(parent: HTMLElement, label: string): Row {
    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.textContent = label;
    const value = document.createElement("span");
    value.textContent = "—";
    row.append(name, value);
    parent.append(row);
    return { label, value };
  }

  private set(rows: Map<string, Row>, key: string, text: string, over: boolean): void {
    const row = rows.get(key);
    if (!row) return;
    if (row.value.textContent !== text) row.value.textContent = text;
    row.value.classList.toggle("bad", over);
  }
}

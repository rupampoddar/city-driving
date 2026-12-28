/**
 * Graphics presets: one click between "runs on a potato" and "looks sharp".
 *
 * Every lever here is fill-rate or pacing, never handling: pixel budget, MSAA,
 * how far dynamic resolution may drop, and an optional frame-interval cap.
 * Physics stays a fixed 60 Hz step in every preset — a 30 fps render still
 * simulates 60 times a second, so the car feels identical; only the picture
 * changes.
 */

export type GfxName = "low" | "balanced" | "high";

export interface GfxPreset {
  label: string;
  /** Requires rebuilding the WebGL context; the picker only does it on change. */
  antialias: boolean;
  /** Cap on devicePixelRatio before the render scale is applied. */
  maxPixelRatio: number;
  /** Render scale the preset starts at; dynamic resolution recovers to it. */
  scale: number;
  /** Dynamic-resolution floor under load; the scale never drops below this. */
  minScale: number;
  /** Target frame-rate ceiling (60 matches the 60 Hz physics step 1:1). */
  maxFps: number;
}

export const GFX_ORDER: readonly GfxName[] = ["low", "balanced", "high"];

export const GFX_PRESETS: Record<GfxName, GfxPreset> = {
  // Half the pixels of Balanced, no MSAA, 30 fps cap: low-power laptops and
  // integrated office machines draw this without breaking a sweat.
  low: { label: "Low", antialias: false, maxPixelRatio: 1, scale: 0.75, minScale: 0.5, maxFps: 30 },
  // Silky 60 fps matching physics 1:1, capped density, no MSAA: avoids burning
  // 2x CPU/GPU on 120/144 Hz laptop displays while staying butter-smooth.
  balanced: { label: "Balanced", antialias: false, maxPixelRatio: 1.5, scale: 1, minScale: 0.6, maxFps: 60 },
  // Native density, MSAA and up to 120 fps for high-refresh displays.
  high: { label: "High", antialias: true, maxPixelRatio: Infinity, scale: 1, minScale: 0.75, maxFps: 120 },
};

const STORAGE_KEY = "city-driving.graphics.v1";

function isGfxName(value: unknown): value is GfxName {
  return value === "low" || value === "balanced" || value === "high";
}

export function isMobileDevice(): boolean {
  if (typeof window === "undefined") return false;
  if (import.meta.env.DEV && new URLSearchParams(location.search).get("mobile") === "1") return true;
  return window.matchMedia?.("(pointer: coarse)").matches || (navigator.maxTouchPoints > 0 && window.innerWidth <= 1024 && !window.matchMedia?.("(pointer: fine)").matches);
}

export function effectivePixelRatio(preset: GfxPreset): number {
  const cap = isMobileDevice() ? Math.min(preset.maxPixelRatio, 1.25) : preset.maxPixelRatio;
  return Math.min(devicePixelRatio || 1, cap);
}

export function loadGfx(): GfxName {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (isGfxName(raw)) return raw;
  } catch {
    // Unavailable storage (private mode) is not worth failing a boot over.
  }
  return "balanced";
}

export function persistGfx(name: GfxName): void {
  try {
    localStorage.setItem(STORAGE_KEY, name);
  } catch {
    // A lost preference is not worth interrupting a drive.
  }
}

/** Appends the segmented picker to `root`; `onPick` fires only on user clicks. */
export function buildGfxPanel(
  root: HTMLElement,
  current: GfxName,
  onPick: (name: GfxName) => void,
): { set(name: GfxName): void } {
  const heading = document.createElement("h2");
  heading.textContent = "Graphics (G)";
  const btns = document.createElement("div");
  btns.className = "btns";

  const buttons = new Map<GfxName, HTMLButtonElement>();
  const paint = (name: GfxName) => {
    for (const [key, btn] of buttons) {
      const active = key === name;
      btn.classList.toggle("ok", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  };

  for (const name of GFX_ORDER) {
    const btn = document.createElement("button");
    btn.textContent = GFX_PRESETS[name].label;
    btn.addEventListener("click", () => onPick(name));
    buttons.set(name, btn);
    btns.append(btn);
  }
  paint(current);
  root.append(heading, btns);
  return { set: paint };
}

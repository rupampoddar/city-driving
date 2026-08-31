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
  /** Render every Nth display refresh (2 ≈ 30 fps on a 60 Hz screen). */
  frameInterval: number;
}

export const GFX_ORDER: readonly GfxName[] = ["low", "balanced", "high"];

export const GFX_PRESETS: Record<GfxName, GfxPreset> = {
  // Half the pixels of Balanced, no MSAA, half the frames: Vega-class iGPUs
  // and integrated office machines draw this without breaking a sweat.
  low: { label: "Low", antialias: false, maxPixelRatio: 1, scale: 0.75, minScale: 0.5, frameInterval: 2 },
  // Full refresh rate, capped density, no MSAA: the sane default for laptops.
  balanced: { label: "Balanced", antialias: false, maxPixelRatio: 1.5, scale: 1, minScale: 0.6, frameInterval: 1 },
  // Native density and MSAA; dynamic resolution keeps a tight floor so the
  // image only softens under genuinely heavy load, and recovers fast.
  high: { label: "High", antialias: true, maxPixelRatio: Infinity, scale: 1, minScale: 0.75, frameInterval: 1 },
};

const STORAGE_KEY = "driving-game.graphics.v1";

function isGfxName(value: unknown): value is GfxName {
  return value === "low" || value === "balanced" || value === "high";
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

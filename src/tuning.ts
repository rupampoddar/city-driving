/**
 * Every number that changes how the car feels, in one place, live-editable.
 *
 * Phase 0's whole purpose is answering "is this fun to drive on an empty plane?"
 * — which you cannot answer without turning knobs while moving. Values persist to
 * localStorage so a good setup survives a reload, and "Copy" dumps JSON you can
 * paste back in here as the new default once you find something you like.
 */

export interface Tuning {
  // Chassis
  mass: number;
  comHeight: number;

  // Suspension
  springRate: number;
  damperCompression: number;
  damperRebound: number;
  restLength: number;
  antiRollFront: number;
  antiRollRear: number;

  // Tyres
  gripFront: number;
  gripRear: number;
  latGain: number;
  loadSensitivity: number;

  // Steering
  steerMax: number;
  steerAtSpeed: number;
  steerRate: number;
  counterSteer: number;

  // Drivetrain
  peakTorque: number;
  driveSplit: number; // 0 = FWD, 0.5 = AWD, 1 = RWD
  brakeForce: number;
  brakeBias: number;
  handbrakeGrip: number;
  engineBrake: number;
  tractionControl: number;

  // Aero
  drag: number;
  downforce: number;
}

export const DEFAULT_TUNING: Tuning = {
  mass: 1250,
  comHeight: -0.16,

  springRate: 42000,
  damperCompression: 2600,
  damperRebound: 3400,
  restLength: 0.42,
  antiRollFront: 9000,
  antiRollRear: 6500,

  gripFront: 1.55,
  gripRear: 1.5,
  latGain: 0.7,
  loadSensitivity: 0.28,

  steerMax: 34,
  steerAtSpeed: 9,
  steerRate: 4.4,
  counterSteer: 0,

  peakTorque: 340,
  driveSplit: 1,
  brakeForce: 12500,
  brakeBias: 0.62,
  handbrakeGrip: 0.34,
  engineBrake: 1600,
  tractionControl: 0,

  drag: 0.42,
  downforce: 0.9,
};

interface Knob {
  key: keyof Tuning;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

interface Section {
  title: string;
  knobs: Knob[];
}

const SECTIONS: Section[] = [
  {
    title: "Chassis",
    knobs: [
      { key: "mass", label: "mass", min: 700, max: 2400, step: 10, unit: "kg" },
      { key: "comHeight", label: "CoM height", min: -0.5, max: 0.3, step: 0.01, unit: "m" },
    ],
  },
  {
    title: "Suspension",
    knobs: [
      { key: "springRate", label: "spring rate", min: 12000, max: 110000, step: 500, unit: "N/m" },
      { key: "damperCompression", label: "bump damping", min: 200, max: 9000, step: 50 },
      { key: "damperRebound", label: "rebound damping", min: 200, max: 9000, step: 50 },
      { key: "restLength", label: "ride height", min: 0.2, max: 0.7, step: 0.01, unit: "m" },
      { key: "antiRollFront", label: "anti-roll front", min: 0, max: 40000, step: 250 },
      { key: "antiRollRear", label: "anti-roll rear", min: 0, max: 40000, step: 250 },
    ],
  },
  {
    title: "Tyres",
    knobs: [
      { key: "gripFront", label: "grip front", min: 0.4, max: 2.6, step: 0.01, unit: "µ" },
      { key: "gripRear", label: "grip rear", min: 0.4, max: 2.6, step: 0.01, unit: "µ" },
      { key: "latGain", label: "lateral stiffness", min: 0.15, max: 1, step: 0.01 },
      { key: "loadSensitivity", label: "load sensitivity", min: 0, max: 0.7, step: 0.01 },
    ],
  },
  {
    title: "Steering",
    knobs: [
      { key: "steerMax", label: "max angle", min: 10, max: 55, step: 0.5, unit: "°" },
      { key: "steerAtSpeed", label: "angle @ 200km/h", min: 2, max: 40, step: 0.5, unit: "°" },
      { key: "steerRate", label: "rate", min: 1, max: 12, step: 0.1, unit: "/s" },
      { key: "counterSteer", label: "counter-steer assist", min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    title: "Drivetrain",
    knobs: [
      { key: "peakTorque", label: "peak torque", min: 100, max: 900, step: 5, unit: "Nm" },
      { key: "driveSplit", label: "drive (0 F / 1 R)", min: 0, max: 1, step: 0.05 },
      { key: "brakeForce", label: "brake force", min: 3000, max: 30000, step: 250, unit: "N" },
      { key: "brakeBias", label: "brake bias (front)", min: 0.3, max: 0.9, step: 0.01 },
      { key: "handbrakeGrip", label: "handbrake rear grip", min: 0.05, max: 1, step: 0.01 },
      { key: "engineBrake", label: "engine braking", min: 0, max: 6000, step: 50, unit: "N" },
      { key: "tractionControl", label: "traction control", min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    title: "Aero",
    knobs: [
      { key: "drag", label: "drag", min: 0, max: 1.4, step: 0.01 },
      { key: "downforce", label: "downforce", min: 0, max: 6, step: 0.05 },
    ],
  },
];

const STORAGE_KEY = "driving-game.tuning.v1";

export function loadTuning(): Tuning {
  const tuning = { ...DEFAULT_TUNING };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Tuning>;
      for (const key of Object.keys(DEFAULT_TUNING) as (keyof Tuning)[]) {
        const value = saved[key];
        if (typeof value === "number" && Number.isFinite(value)) tuning[key] = value;
      }
    }
  } catch {
    // Corrupt or unavailable storage is not worth failing a boot over.
  }
  return tuning;
}

/** Builds the slider panel. `onChange` fires for edits that need a physics rebuild. */
export function buildTuningPanel(
  root: HTMLElement,
  tuning: Tuning,
  onChange: (key: keyof Tuning) => void,
): void {
  const readouts: (() => void)[] = [];
  const inputs = new Map<keyof Tuning, HTMLInputElement>();

  for (const section of SECTIONS) {
    const heading = document.createElement("h2");
    heading.textContent = section.title;
    root.append(heading);

    for (const knob of section.knobs) {
      const wrap = document.createElement("div");
      wrap.className = "slider";

      const row = document.createElement("div");
      row.className = "row";
      const label = document.createElement("span");
      label.textContent = knob.label;
      const value = document.createElement("span");
      row.append(label, value);

      const input = document.createElement("input");
      input.type = "range";
      input.min = String(knob.min);
      input.max = String(knob.max);
      input.step = String(knob.step);
      input.value = String(tuning[knob.key]);
      inputs.set(knob.key, input);

      const decimals = knob.step < 1 ? String(knob.step).split(".")[1].length : 0;
      const render = () => {
        value.textContent = tuning[knob.key].toFixed(decimals) + (knob.unit ? ` ${knob.unit}` : "");
      };
      render();
      readouts.push(() => {
        input.value = String(tuning[knob.key]);
        render();
      });

      input.addEventListener("input", () => {
        tuning[knob.key] = Number(input.value);
        render();
        persist(tuning);
        onChange(knob.key);
      });

      wrap.append(row, input);
      root.append(wrap);
    }
  }

  const btns = document.createElement("div");
  btns.className = "btns";

  const reset = document.createElement("button");
  reset.textContent = "Reset";
  reset.addEventListener("click", () => {
    Object.assign(tuning, DEFAULT_TUNING);
    persist(tuning);
    for (const render of readouts) render();
    for (const key of inputs.keys()) onChange(key);
  });

  const copy = document.createElement("button");
  copy.textContent = "Copy";
  copy.addEventListener("click", async () => {
    const json = JSON.stringify(tuning, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      copy.textContent = "Copied";
    } catch {
      // Clipboard needs a secure context; the console always works.
      console.log(json);
      copy.textContent = "In console";
    }
    setTimeout(() => (copy.textContent = "Copy"), 1200);
  });

  btns.append(reset, copy);
  root.append(btns);
}

function persist(tuning: Tuning): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tuning));
  } catch {
    // Private-mode storage failures are non-fatal.
  }
}

/**
 * Every number that changes how the car feels, in one place, live-editable.
 *
 * You cannot answer "is this fun to drive?" without turning knobs while
 * moving. Values persist to localStorage so a good setup survives a reload,
 * presets give every lap a starting point, and "Copy" dumps JSON you can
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
  corneringG: number;
  steerRate: number;
  counterSteer: number;
  stability: number;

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

/**
 * The city car: a warm hatchback. Calm on a keyboard at any speed, slides only
 * when you pull the handbrake, soft enough to land jumps.
 */
export const DEFAULT_TUNING: Tuning = {
  mass: 1200,
  comHeight: -0.3,

  springRate: 42000,
  damperCompression: 3200,
  damperRebound: 4200,
  restLength: 0.44,
  antiRollFront: 9000,
  antiRollRear: 7000,

  gripFront: 1.8,
  gripRear: 1.68,
  latGain: 0.66,
  loadSensitivity: 0.26,

  steerMax: 32,
  corneringG: 0.95,
  steerRate: 3.2,
  counterSteer: 0.6,
  stability: 6,

  peakTorque: 205,
  driveSplit: 0.7,
  brakeForce: 12500,
  brakeBias: 0.6,
  handbrakeGrip: 0.55,
  engineBrake: 1300,
  tractionControl: 0.35,

  drag: 0.95,
  downforce: 0.9,
};

const TRACK_DAY: Tuning = {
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
  corneringG: 1.25,
  steerRate: 4.4,
  counterSteer: 0,
  stability: 1.5,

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

export interface TuningPreset {
  readonly name: string;
  readonly blurb: string;
  readonly values: Tuning;
}

/**
 * Starting points, one button each. "City" is the default setup; the
 * others bend the same chassis toward a personality. Every value stays
 * inside the slider ranges — presets are just shortcuts, not cheat codes.
 */
export const PRESETS: readonly TuningPreset[] = [
  {
    name: "City",
    blurb: "The default: calm at speed, and slides when you ask it to.",
    values: { ...DEFAULT_TUNING },
  },
  {
    name: "Commuter",
    blurb: "Soft, understeery, all-wheel drive, strong traction control. Forgiving.",
    values: {
      mass: 1400,
      comHeight: -0.2,
      springRate: 30000,
      damperCompression: 2200,
      damperRebound: 2800,
      restLength: 0.46,
      antiRollFront: 6000,
      antiRollRear: 4000,
      gripFront: 1.7,
      gripRear: 1.9,
      latGain: 0.6,
      loadSensitivity: 0.3,
      steerMax: 30,
      corneringG: 0.8,
      steerRate: 3.5,
      counterSteer: 0.25,
      stability: 6,
      peakTorque: 260,
      driveSplit: 0.5,
      brakeForce: 10000,
      brakeBias: 0.6,
      handbrakeGrip: 0.5,
      engineBrake: 1200,
      tractionControl: 0.8,
      drag: 0.45,
      downforce: 0.6,
    },
  },
  {
    name: "Track Day",
    blurb: "Balanced, predictable, quick enough to bite.",
    values: { ...TRACK_DAY },
  },
  {
    name: "Qualifier",
    blurb: "Light, stiff, powerful rear-drive. Fast, but it will punish laziness.",
    values: {
      mass: 1050,
      comHeight: -0.22,
      springRate: 65000,
      damperCompression: 3800,
      damperRebound: 4800,
      restLength: 0.34,
      antiRollFront: 15000,
      antiRollRear: 11000,
      gripFront: 1.75,
      gripRear: 1.7,
      latGain: 0.78,
      loadSensitivity: 0.25,
      steerMax: 38,
      corneringG: 1.4,
      steerRate: 5.5,
      counterSteer: 0,
      stability: 1,
      peakTorque: 460,
      driveSplit: 1,
      brakeForce: 16000,
      brakeBias: 0.66,
      handbrakeGrip: 0.3,
      engineBrake: 2000,
      tractionControl: 0.15,
      drag: 0.38,
      downforce: 1.6,
    },
  },
  {
    name: "Drift",
    blurb: "Slippery rear, huge steering lock, handbrake that bites. Sideways.",
    values: {
      mass: 1150,
      comHeight: -0.1,
      springRate: 38000,
      damperCompression: 2400,
      damperRebound: 3000,
      restLength: 0.42,
      antiRollFront: 8000,
      antiRollRear: 5000,
      gripFront: 1.8,
      gripRear: 1.05,
      latGain: 0.55,
      loadSensitivity: 0.35,
      steerMax: 52,
      corneringG: 1.7,
      steerRate: 6.5,
      counterSteer: 0.5,
      stability: 0,
      peakTorque: 420,
      driveSplit: 1,
      brakeForce: 11000,
      brakeBias: 0.6,
      handbrakeGrip: 0.08,
      engineBrake: 1000,
      tractionControl: 0,
      drag: 0.4,
      downforce: 0.4,
    },
  },
];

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
      { key: "corneringG", label: "cornering at full lock", min: 0.4, max: 2, step: 0.05, unit: "g" },
      { key: "steerRate", label: "rate", min: 1, max: 12, step: 0.1, unit: "/s" },
      { key: "counterSteer", label: "counter-steer assist", min: 0, max: 1, step: 0.01 },
      { key: "stability", label: "stability", min: 0, max: 12, step: 0.5 },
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

/** `key` names the car; the first car has none, so setups saved before there were others still load. */
const storageKey = (key: string) => "city-driving.tuning.v2" + (key && `.${key}`);

export function loadTuning(key: string, defaults: Tuning): Tuning {
  const tuning = { ...defaults };
  try {
    const raw = localStorage.getItem(storageKey(key));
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

/** Fills the slider panel for one car. `onChange` fires for edits that need a physics rebuild. */
export function buildTuningPanel(
  root: HTMLElement,
  key: string,
  tuning: Tuning,
  defaults: Tuning,
  onChange: (key: keyof Tuning) => void,
): void {
  root.replaceChildren();
  const readouts: (() => void)[] = [];
  const inputs = new Map<keyof Tuning, HTMLInputElement>();
  const presetButtons = new Map<string, HTMLButtonElement>();
  const presetKeys = Object.keys(DEFAULT_TUNING) as (keyof Tuning)[];

  // A preset stays highlighted only while every value still matches it.
  const syncPresetHighlight = (): void => {
    const match = PRESETS.find((p) =>
      presetKeys.every((key) => tuning[key] === p.values[key]),
    );
    for (const [name, btn] of presetButtons) {
      btn.classList.toggle("active", name === match?.name);
    }
  };

  const applyValues = (values: Tuning): void => {
    Object.assign(tuning, values);
    persist(key, tuning);
    for (const render of readouts) render();
    for (const key of inputs.keys()) onChange(key);
    syncPresetHighlight();
  };

  const presetRow = document.createElement("div");
  presetRow.className = "presets";
  for (const preset of PRESETS) {
    const btn = document.createElement("button");
    btn.textContent = preset.name;
    btn.title = preset.blurb;
    btn.addEventListener("click", () => applyValues(preset.values));
    presetButtons.set(preset.name, btn);
    presetRow.append(btn);
  }
  // The presets are setups for the first car; on anything else they make no sense.
  if (!key) root.append(presetRow);
  syncPresetHighlight();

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
      input.min = String(Math.min(knob.min, defaults[knob.key]));
      // The bus needs far bigger numbers than the sliders were made for.
      input.max = String(Math.max(knob.max, defaults[knob.key] * 1.6));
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
        persist(key, tuning);
        onChange(knob.key);
        syncPresetHighlight();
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
    applyValues(defaults);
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

function persist(key: string, tuning: Tuning): void {
  try {
    localStorage.setItem(storageKey(key), JSON.stringify(tuning));
  } catch {
    // Private-mode storage failures are non-fatal.
  }
}

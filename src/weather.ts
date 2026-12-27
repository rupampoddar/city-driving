import * as THREE from "three";
import {
  CLOUD_TIME_UNIFORM,
  HAZE_FAR,
  HAZE_NEAR,
  NIGHT_UNIFORM,
  RAIN_UNIFORM,
  SKY_GLOW_AMT_UNIFORM,
  SKY_GLOW_UNIFORM,
  SKY_HORIZON_UNIFORM,
  SKY_ZENITH_UNIFORM,
  SUN_DIR_UNIFORM,
} from "./city/geometry";
import type { WheelState } from "./vehicle";
import type { PlaceKind } from "./places/route";

/**
 * Dynamic time-of-day, calendar clock, sky atmosphere, night & rain.
 *
 * Kept lightweight with zero dynamic point lights:
 * - Continuous 24-hour clock progressing automatically (12 real min = 24h),
 *   smoothly blending Dawn → Morning → Noon → Afternoon → Sunset → Dusk → Night.
 * - Shared sky/cloud/window uniforms update in real time across City, Desert & Highcrest.
 * - Painted twin-beam headlight pools projected flat onto the road ahead.
 * - Single wrapped LineSegments rain mesh around the camera.
 */

const TIME_KEY = "city-driving.time.v2";
const DAY_KEY = "city-driving.day.v2";
const CYCLE_KEY = "city-driving.cycle.v2";
const RAIN_KEY = "city-driving.rain.v1";

/** 24 in-game hours per 12 real minutes (= 2 in-game minutes per real second). */
const HOURS_PER_SECOND = 24 / 720;

const DROP_COUNT = 560;
const BOX_W = 46;
const BOX_H = 24;
const BOX_D = 46;

const TIME_PRESETS = [
  { hour: 9.25, label: "Morning" },
  { hour: 13.0, label: "Noon" },
  { hour: 18.25, label: "Sunset" },
  { hour: 22.5, label: "Night" },
  { hour: 6.0, label: "Dawn" },
] as const;

interface SkyStop {
  hour: number;
  horizon: THREE.Color;
  zenith: THREE.Color;
  glow: THREE.Color;
  glowAmt: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  hillTint: THREE.Color;
  night: number;
}

const STOPS: readonly SkyStop[] = [
  {
    hour: 0.0,
    horizon: new THREE.Color(0x132038),
    zenith: new THREE.Color(0x050a18),
    glow: new THREE.Color(0x1c2f4f),
    glowAmt: 0.0,
    sunColor: new THREE.Color(0x90b4e8),
    sunIntensity: 0.62,
    hemiSky: new THREE.Color(0x3a5b8c),
    hemiGround: new THREE.Color(0x1a2232),
    hemiIntensity: 0.85,
    hillTint: new THREE.Color(0x1d2d44),
    night: 1.0,
  },
  {
    hour: 4.8,
    horizon: new THREE.Color(0x1c2842),
    zenith: new THREE.Color(0x070d1e),
    glow: new THREE.Color(0x6e4254),
    glowAmt: 0.15,
    sunColor: new THREE.Color(0x94b2de),
    sunIntensity: 0.58,
    hemiSky: new THREE.Color(0x3f5880),
    hemiGround: new THREE.Color(0x1e2533),
    hemiIntensity: 0.85,
    hillTint: new THREE.Color(0x233146),
    night: 0.92,
  },
  {
    hour: 6.1, // Dawn / Sunrise
    horizon: new THREE.Color(0xe9b68e),
    zenith: new THREE.Color(0x3b68a8),
    glow: new THREE.Color(0xff9254),
    glowAmt: 0.92,
    sunColor: new THREE.Color(0xffbd80),
    sunIntensity: 1.85,
    hemiSky: new THREE.Color(0xe5c4ab),
    hemiGround: new THREE.Color(0x6d615c),
    hemiIntensity: 1.55,
    hillTint: new THREE.Color(0xbe9a8b),
    night: 0.28,
  },
  {
    hour: 8.2, // Fresh Morning
    horizon: new THREE.Color(0xcce2f0),
    zenith: new THREE.Color(0x2c78cc),
    glow: new THREE.Color(0xffd79e),
    glowAmt: 0.2,
    sunColor: new THREE.Color(0xffe9c6),
    sunIntensity: 2.45,
    hemiSky: new THREE.Color(0xcde2f7),
    hemiGround: new THREE.Color(0x948d7e),
    hemiIntensity: 2.05,
    hillTint: new THREE.Color(0xffffff),
    night: 0.0,
  },
  {
    hour: 12.8, // Crisp Noon
    horizon: new THREE.Color(0xc8e4f5),
    zenith: new THREE.Color(0x1f69c4),
    glow: new THREE.Color(0xfff1d6),
    glowAmt: 0.05,
    sunColor: new THREE.Color(0xfff6e5),
    sunIntensity: 2.7,
    hemiSky: new THREE.Color(0xd2e8fc),
    hemiGround: new THREE.Color(0x9d9685),
    hemiIntensity: 2.2,
    hillTint: new THREE.Color(0xffffff),
    night: 0.0,
  },
  {
    hour: 16.4, // Warm Afternoon
    horizon: new THREE.Color(0xd9e1df),
    zenith: new THREE.Color(0x2d72bf),
    glow: new THREE.Color(0xffc982),
    glowAmt: 0.25,
    sunColor: new THREE.Color(0xffe0ad),
    sunIntensity: 2.45,
    hemiSky: new THREE.Color(0xd1dff0),
    hemiGround: new THREE.Color(0x938775),
    hemiIntensity: 2.0,
    hillTint: new THREE.Color(0xfbf6ee),
    night: 0.0,
  },
  {
    hour: 18.25, // Golden Sunset
    horizon: new THREE.Color(0xe89a6b),
    zenith: new THREE.Color(0x2b487d),
    glow: new THREE.Color(0xff783c),
    glowAmt: 1.0,
    sunColor: new THREE.Color(0xffa05c),
    sunIntensity: 1.75,
    hemiSky: new THREE.Color(0xdba282),
    hemiGround: new THREE.Color(0x63504c),
    hemiIntensity: 1.45,
    hillTint: new THREE.Color(0xaf8278),
    night: 0.34,
  },
  {
    hour: 19.8, // Blue-hour Dusk
    horizon: new THREE.Color(0x2d3a5c),
    zenith: new THREE.Color(0x0c152b),
    glow: new THREE.Color(0x9a4a52),
    glowAmt: 0.32,
    sunColor: new THREE.Color(0x88a8d9),
    sunIntensity: 0.72,
    hemiSky: new THREE.Color(0x466292),
    hemiGround: new THREE.Color(0x232a38),
    hemiIntensity: 0.95,
    hillTint: new THREE.Color(0x32405a),
    night: 0.85,
  },
  {
    hour: 21.5, // Deep Night
    horizon: new THREE.Color(0x132038),
    zenith: new THREE.Color(0x050a18),
    glow: new THREE.Color(0x1c2f4f),
    glowAmt: 0.0,
    sunColor: new THREE.Color(0x90b4e8),
    sunIntensity: 0.62,
    hemiSky: new THREE.Color(0x3a5b8c),
    hemiGround: new THREE.Color(0x1a2232),
    hemiIntensity: 0.85,
    hillTint: new THREE.Color(0x1d2d44),
    night: 1.0,
  },
  {
    hour: 24.0,
    horizon: new THREE.Color(0x132038),
    zenith: new THREE.Color(0x050a18),
    glow: new THREE.Color(0x1c2f4f),
    glowAmt: 0.0,
    sunColor: new THREE.Color(0x90b4e8),
    sunIntensity: 0.62,
    hemiSky: new THREE.Color(0x3a5b8c),
    hemiGround: new THREE.Color(0x1a2232),
    hemiIntensity: 0.85,
    hillTint: new THREE.Color(0x1d2d44),
    night: 1.0,
  },
];

const _avgPoint = new THREE.Vector3();
const _avgNormal = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _back = new THREE.Vector3();
const _down = new THREE.Vector3();
const _attach = new THREE.Vector3();
const _wheelCenter = new THREE.Vector3();

const _horizon = new THREE.Color();
const _zenith = new THREE.Color();
const _glow = new THREE.Color();
const _sunCol = new THREE.Color();
const _hemiSky = new THREE.Color();
const _hemiGround = new THREE.Color();
const _hillTint = new THREE.Color();
const _rainHorizonDay = new THREE.Color(0x7c8e9b);
const _rainZenithDay = new THREE.Color(0x52626e);
const _rainHorizonNight = new THREE.Color(0x0c1421);
const _rainZenithNight = new THREE.Color(0x04070e);
const _overcastSun = new THREE.Color(0xdbe4ed);
const _rainHemiSkyDay = new THREE.Color(0x94a7b8);
const _rainHemiGroundDay = new THREE.Color(0x555f68);
const _rainHillDay = new THREE.Color(0x8899a6);
const _rainHillNight = new THREE.Color(0x152030);
const _desertWarm = new THREE.Color(0xe6c8a8);
const _mountainCrisp = new THREE.Color(0xcde2f2);
const _sunVec = new THREE.Vector3();
const _lightVec = new THREE.Vector3();

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export class Weather {
  /** In-game time of day in hours [0, 24). */
  timeHours: number;
  /** In-game elapsed day count starting at 1. */
  dayNumber: number;
  /** When true, time stays frozen until resumed or stepped manually. */
  cyclePaused: boolean;
  rain: boolean;

  readonly rainMesh: THREE.LineSegments;
  readonly headlightMesh: THREE.Mesh;
  /** Single shadow-free SpotLight so headlights genuinely illuminate 3D cars, buildings & props ahead. */
  readonly headlightSpot: THREE.SpotLight;
  readonly headlightTarget: THREE.Object3D;

  private readonly drops: Float32Array;
  private readonly linePositions: Float32Array;
  private readonly poolRestLocal: Float32Array;
  private readonly headlightMat: THREE.MeshBasicMaterial;
  private readonly rainMat: THREE.LineBasicMaterial;
  private readonly baseDateMs: number;
  private persistTimer = 0;

  constructor() {
    const savedHour = Number(readStorage(TIME_KEY));
    this.timeHours = Number.isFinite(savedHour) && savedHour >= 0 && savedHour < 24 ? savedHour : 9.25;
    const savedDay = Number(readStorage(DAY_KEY));
    this.dayNumber = Number.isFinite(savedDay) && savedDay >= 1 ? Math.floor(savedDay) : 1;
    this.cyclePaused = readStorage(CYCLE_KEY) === "1";
    this.rain = readStorage(RAIN_KEY) === "1";

    // Anchor calendar to today's local date at midnight so Day 1 = today, Day 2 = tomorrow, etc.
    const now = new Date();
    this.baseDateMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    this.syncUniforms();

    // --- Rain streaks (1 draw call when raining, 0 when dry) ---------------
    this.drops = new Float32Array(DROP_COUNT * 4);
    this.linePositions = new Float32Array(DROP_COUNT * 6);
    for (let i = 0; i < DROP_COUNT; i++) {
      this.drops[i * 4] = (Math.random() - 0.5) * BOX_W;
      this.drops[i * 4 + 1] = Math.random() * BOX_H;
      this.drops[i * 4 + 2] = (Math.random() - 0.5) * BOX_D;
      this.drops[i * 4 + 3] = 28 + Math.random() * 12;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute("position", new THREE.BufferAttribute(this.linePositions, 3));
    this.rainMat = new THREE.LineBasicMaterial({
      color: 0xc2d9ed,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
    });
    this.rainMesh = new THREE.LineSegments(rainGeo, this.rainMat);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.renderOrder = 4;
    this.rainMesh.visible = false;

    // --- Painted terrain-conforming headlight pools (0 real light sources, 1 draw call) ---
    const poolGeo = new THREE.PlaneGeometry(16.5, 38, 6, 12).rotateX(-Math.PI / 2);
    poolGeo.translate(0, 0, -21.2);
    const poolPos = poolGeo.getAttribute("position") as THREE.BufferAttribute;
    this.poolRestLocal = Float32Array.from(poolPos.array as Float32Array);
    poolPos.setUsage(THREE.DynamicDrawUsage);
    this.headlightMat = new THREE.MeshBasicMaterial({
      map: makeHeadlightTexture(),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.78,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.headlightMesh = new THREE.Mesh(poolGeo, this.headlightMat);
    this.headlightMesh.frustumCulled = false;
    this.headlightMesh.renderOrder = 2;
    this.headlightMesh.visible = false;

    // --- Real SpotLight (no shadow map: 0 extra draw calls, genuinely lights 3D traffic/buildings/props) ---
    this.headlightSpot = new THREE.SpotLight(0xfff1d4, 0, 58, 0.58, 0.72, 1.5);
    this.headlightSpot.castShadow = false;
    this.headlightSpot.visible = false;
    this.headlightTarget = new THREE.Object3D();
    this.headlightSpot.target = this.headlightTarget;
  }

  /** Smooth 0..1 night intensity (0 = daytime, 1 = full night). */
  get nightLevel(): number {
    return NIGHT_UNIFORM.value;
  }

  /** True when headlights/city lights are meaningfully on (dusk through pre-dawn). */
  get night(): boolean {
    return NIGHT_UNIFORM.value >= 0.42;
  }

  get phaseName(): string {
    const h = this.timeHours;
    if (h >= 5 && h < 7) return "Dawn";
    if (h >= 7 && h < 11.5) return "Morning";
    if (h >= 11.5 && h < 14.5) return "Noon";
    if (h >= 14.5 && h < 17.5) return "Afternoon";
    if (h >= 17.5 && h < 19.25) return "Sunset";
    if (h >= 19.25 && h < 21) return "Dusk";
    return "Night";
  }

  /** Formatted 12-hour clock string, e.g. "09:15 AM". */
  get formattedTime(): string {
    const totalMins = Math.floor(this.timeHours * 60) % 1440;
    const h24 = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    const suffix = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 || 12;
    return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${suffix}`;
  }

  /** Formatted calendar date string, e.g. "Sun, Dec 27". */
  get formattedDate(): string {
    const d = new Date(this.baseDateMs + (this.dayNumber - 1) * 86_400_000);
    return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
  }

  /** Advances the in-game clock and drifting clouds. */
  stepTime(dt: number): void {
    CLOUD_TIME_UNIFORM.value += dt;
    if (this.cyclePaused) return;
    this.timeHours += dt * HOURS_PER_SECOND;
    if (this.timeHours >= 24) {
      this.timeHours -= 24;
      this.dayNumber++;
      writeStorage(DAY_KEY, String(this.dayNumber));
    }
    this.persistTimer += dt;
    if (this.persistTimer >= 4) {
      this.persistTimer = 0;
      writeStorage(TIME_KEY, this.timeHours.toFixed(2));
    }
    this.syncUniforms();
  }

  /** Jumps to the next major time-of-day preset (Morning → Noon → Sunset → Night → Dawn). */
  cycleTimeOfDay(): { label: string; time: string } {
    // Pick the next preset ahead of current hour.
    const next = TIME_PRESETS.find((p) => p.hour > this.timeHours + 0.35) ?? TIME_PRESETS[0];
    if (next.hour < this.timeHours) {
      this.dayNumber++;
      writeStorage(DAY_KEY, String(this.dayNumber));
    }
    this.timeHours = next.hour;
    writeStorage(TIME_KEY, this.timeHours.toFixed(2));
    this.syncUniforms();
    return { label: next.label, time: this.formattedTime };
  }

  toggleCycle(): boolean {
    this.cyclePaused = !this.cyclePaused;
    writeStorage(CYCLE_KEY, this.cyclePaused ? "1" : "0");
    return !this.cyclePaused;
  }

  setTime(hours: number, day?: number): void {
    this.timeHours = ((hours % 24) + 24) % 24;
    if (day !== undefined && day >= 1) {
      this.dayNumber = Math.floor(day);
      writeStorage(DAY_KEY, String(this.dayNumber));
    }
    writeStorage(TIME_KEY, this.timeHours.toFixed(2));
    this.syncUniforms();
  }

  toggleNight(): boolean {
    const nextNight = !this.night;
    this.setTime(nextNight ? 22.5 : 10.0);
    return this.night;
  }

  toggleRain(): boolean {
    this.rain = !this.rain;
    writeStorage(RAIN_KEY, this.rain ? "1" : "0");
    this.syncUniforms();
    return this.rain;
  }

  set(night: boolean, rain: boolean): void {
    this.rain = rain;
    writeStorage(RAIN_KEY, rain ? "1" : "0");
    this.setTime(night ? 22.5 : 10.0);
  }

  private sampleStops(): {
    night: number;
    glowAmt: number;
    sunIntensity: number;
    hemiIntensity: number;
  } {
    const h = this.timeHours;
    let a = STOPS[0];
    let b = STOPS[STOPS.length - 1];
    for (let i = 0; i < STOPS.length - 1; i++) {
      if (h >= STOPS[i].hour && h <= STOPS[i + 1].hour) {
        a = STOPS[i];
        b = STOPS[i + 1];
        break;
      }
    }
    const span = Math.max(1e-4, b.hour - a.hour);
    const t = THREE.MathUtils.smoothstep((h - a.hour) / span, 0, 1);

    _horizon.copy(a.horizon).lerp(b.horizon, t);
    _zenith.copy(a.zenith).lerp(b.zenith, t);
    _glow.copy(a.glow).lerp(b.glow, t);
    _sunCol.copy(a.sunColor).lerp(b.sunColor, t);
    _hemiSky.copy(a.hemiSky).lerp(b.hemiSky, t);
    _hemiGround.copy(a.hemiGround).lerp(b.hemiGround, t);
    _hillTint.copy(a.hillTint).lerp(b.hillTint, t);

    return {
      night: THREE.MathUtils.lerp(a.night, b.night, t),
      glowAmt: THREE.MathUtils.lerp(a.glowAmt, b.glowAmt, t),
      sunIntensity: THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, t),
      hemiIntensity: THREE.MathUtils.lerp(a.hemiIntensity, b.hemiIntensity, t),
    };
  }

  private syncUniforms(): void {
    const s = this.sampleStops();
    const rainAmt = this.rain ? 1 : 0;
    NIGHT_UNIFORM.value = s.night;
    RAIN_UNIFORM.value = rainAmt;

    // Sun arcs east (+X) at 6:00 → overhead/south-west at 12:30 → west (-X) at 18:30.
    const sunAngle = ((this.timeHours - 6) / 12) * Math.PI;
    const elev = Math.sin(sunAngle);
    const horiz = Math.cos(sunAngle);
    _sunVec.set(horiz * 0.88, elev * 0.92, 0.36).normalize();
    SUN_DIR_UNIFORM.value.copy(_sunVec);

    SKY_HORIZON_UNIFORM.value
      .copy(_horizon)
      .lerp(s.night > 0.5 ? _rainHorizonNight : _rainHorizonDay, rainAmt * 0.82);
    SKY_ZENITH_UNIFORM.value
      .copy(_zenith)
      .lerp(s.night > 0.5 ? _rainZenithNight : _rainZenithDay, rainAmt * 0.85);
    SKY_GLOW_UNIFORM.value.copy(_glow);
    SKY_GLOW_AMT_UNIFORM.value = s.glowAmt;
  }

  /** Applies current time-of-day & rain atmosphere to a place scene (or tunnel scene). */
  applyScene(scene: THREE.Scene, kind: PlaceKind | "tunnel"): void {
    const s = this.sampleStops();
    this.syncUniforms();
    const rainAmt = this.rain ? 1 : 0;

    // Subtle per-biome horizon tint during daytime.
    const bg = SKY_HORIZON_UNIFORM.value.clone();
    if (!this.rain && s.night < 0.6) {
      if (kind === "desert") bg.lerp(_desertWarm, (1 - s.night) * 0.24);
      else if (kind === "mountain") bg.lerp(_mountainCrisp, (1 - s.night) * 0.15);
    }

    if (scene.background instanceof THREE.Color) scene.background.copy(bg);
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.color.copy(bg);
      scene.fog.near = this.rain
        ? 95
        : THREE.MathUtils.lerp(HAZE_NEAR, 155, s.night);
      scene.fog.far = this.rain
        ? 920
        : THREE.MathUtils.lerp(HAZE_FAR, 1500, s.night);
    }

    // Smooth light direction: follows sun by day, rises gently to moon angle at night.
    const useMoon = s.night > 0.65;
    if (useMoon) {
      _lightVec.set(-_sunVec.x * 0.7, Math.max(0.45, -_sunVec.y * 0.6 + 0.45), -_sunVec.z * 0.7).normalize();
    } else {
      _lightVec.set(_sunVec.x, Math.max(0.22, _sunVec.y), _sunVec.z).normalize();
    }

    for (const child of scene.children) {
      if (child instanceof THREE.DirectionalLight) {
        child.position.copy(_lightVec).multiplyScalar(220);
        child.color.copy(_sunCol).lerp(_overcastSun, rainAmt * (1 - s.night) * 0.7);
        child.intensity = s.sunIntensity * (1 - rainAmt * (s.night > 0.5 ? 0.25 : 0.45));
      } else if (child instanceof THREE.HemisphereLight) {
        child.color.copy(_hemiSky).lerp(_rainHemiSkyDay, rainAmt * (1 - s.night) * 0.7);
        child.groundColor.copy(_hemiGround).lerp(_rainHemiGroundDay, rainAmt * (1 - s.night) * 0.7);
        child.intensity = s.hemiIntensity * (1 - rainAmt * (s.night > 0.5 ? 0.14 : 0.22));
      } else if (child.userData.isSkyHills && child instanceof THREE.Mesh) {
        const mat = child.material as THREE.MeshBasicMaterial;
        mat.color
          .copy(_hillTint)
          .lerp(s.night > 0.5 ? _rainHillNight : _rainHillDay, rainAmt * 0.75);
      }
    }

    this.rainMat.color.setHex(s.night > 0.5 ? 0x9ec4eb : 0xd8e5f0);
    this.rainMat.opacity = s.night > 0.5 ? 0.54 : 0.58;
  }

  /** Updates rain streaks and the car's terrain-conforming painted headlight pool each rendered frame. */
  update(
    dt: number,
    cameraPos: THREE.Vector3,
    carPos: THREE.Vector3,
    carQuat: THREE.Quaternion,
    wheels: readonly WheelState[],
    wheelRadius: number,
    inTunnel: boolean,
    groundHeight?: (x: number, z: number) => number,
  ): void {
    // --- Rain streaks around camera ---
    if (!this.rain || inTunnel) {
      this.rainMesh.visible = false;
    } else {
      this.rainMesh.visible = true;
      const cx = cameraPos.x;
      const cy = cameraPos.y;
      const cz = cameraPos.z;
      const pos = this.linePositions;
      const windX = 2.6;
      const windZ = 1.1;

      for (let i = 0; i < DROP_COUNT; i++) {
        const d = i * 4;
        const speed = this.drops[d + 3];
        let x = this.drops[d] + windX * dt;
        let y = this.drops[d + 1] - speed * dt;
        let z = this.drops[d + 2] + windZ * dt;

        x = wrap(x - cx, BOX_W) + cx;
        z = wrap(z - cz, BOX_D) + cz;
        if (y < cy - 5 || y > cy + BOX_H) {
          y = cy + BOX_H - (Math.abs(y) % 4);
        }
        this.drops[d] = x;
        this.drops[d + 1] = y;
        this.drops[d + 2] = z;

        const o = i * 6;
        pos[o] = x;
        pos[o + 1] = y;
        pos[o + 2] = z;
        pos[o + 3] = x - windX * 0.045;
        pos[o + 4] = y + speed * 0.045;
        pos[o + 5] = z - windZ * 0.045;
      }
      const attr = this.rainMesh.geometry.getAttribute("position") as THREE.BufferAttribute;
      attr.needsUpdate = true;
    }

    // --- Painted terrain-conforming headlight pool + real 3D SpotLight ---
    const nightAmt = NIGHT_UNIFORM.value;
    const showLights = nightAmt > 0.14 || this.rain || inTunnel;
    if (!showLights) {
      this.headlightMesh.visible = false;
      this.headlightSpot.visible = false;
      this.headlightSpot.intensity = 0;
      return;
    }
    _avgPoint.set(0, 0, 0);
    _avgNormal.set(0, 0, 0);
    _down.set(0, -1, 0).applyQuaternion(carQuat);
    let contacts = 0;
    for (const w of wheels) {
      if (!w.contact) continue;
      _attach.copy(w.local).applyQuaternion(carQuat).add(carPos);
      _wheelCenter.copy(_attach).addScaledVector(_down, w.droop);
      _avgPoint.addScaledVector(_down, wheelRadius).add(_wheelCenter);
      _avgNormal.add(w.normal);
      contacts++;
    }
    if (contacts === 0) {
      this.headlightMesh.visible = false;
      this.headlightSpot.visible = false;
      this.headlightSpot.intensity = 0;
      return;
    }
    _avgPoint.multiplyScalar(1 / contacts);
    _avgNormal.multiplyScalar(1 / contacts).normalize();

    this.headlightMesh.visible = true;
    const strength = Math.max(
      nightAmt * (this.rain ? 1.0 : 0.95),
      inTunnel ? 0.55 : 0,
      this.rain ? 0.25 : 0,
    );
    // Keep the road pool soft so the real SpotLight does the 3D illumination without blowing out asphalt or white cars.
    this.headlightMat.opacity = strength * 0.34;
    _fwd.set(0, 0, -1).applyQuaternion(carQuat);
    _fwd.addScaledVector(_avgNormal, -_fwd.dot(_avgNormal)).normalize();
    _right.copy(_fwd).cross(_avgNormal).normalize();
    _back.copy(_fwd).negate();

    // Position the SpotLight right at the car's front nose shining forward and slightly downward.
    this.headlightSpot.visible = true;
    this.headlightSpot.intensity = strength * 34;
    this.headlightSpot.position.copy(carPos).addScaledVector(_fwd, 1.9).addScaledVector(_avgNormal, 0.45);
    this.headlightTarget.position.copy(this.headlightSpot.position).addScaledVector(_fwd, 26).addScaledVector(_avgNormal, -1.6);
    this.headlightTarget.updateMatrixWorld();

    // Conform every subdivided grid vertex directly to the road/hill surface ahead
    // so the beam flows smoothly uphill, downhill, and over crests without clipping.
    this.headlightMesh.position.set(0, 0, 0);
    this.headlightMesh.quaternion.identity();
    const posAttr = this.headlightMesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const rest = this.poolRestLocal;
    const useTerrain = Boolean(groundHeight) && !inTunnel;
    for (let i = 0; i < posAttr.count; i++) {
      const o = i * 3;
      const lx = rest[o];
      const lz = rest[o + 2];
      const wx = _avgPoint.x + _right.x * lx + _back.x * lz;
      const wy = _avgPoint.y + _right.y * lx + _back.y * lz;
      const wz = _avgPoint.z + _right.z * lx + _back.z * lz;
      let y = wy + 0.11;
      if (useTerrain && groundHeight) {
        const gy = groundHeight(wx, wz);
        if (Number.isFinite(gy)) {
          // Lift cleanly above draped country road surfaces (LIFT = 0.035) and paint (0.047).
          y = THREE.MathUtils.clamp(gy, wy - 4.2, wy + 4.2) + 0.14;
        }
      }
      arr[o] = wx;
      arr[o + 1] = y;
      arr[o + 2] = wz;
    }
    posAttr.needsUpdate = true;
  }
}

export function makeHeadlightTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);

  // Soft feathered twin headlight pools (no hard polygon edges).
  for (const cx of [w * 0.42, w * 0.58]) {
    ctx.save();
    ctx.translate(cx, h * 0.56);
    ctx.scale(0.32, 0.88);
    const g = ctx.createRadialGradient(0, h * 0.34, 4, 0, 0, h * 0.5);
    g.addColorStop(0, "rgba(255, 246, 214, 0.88)");
    g.addColorStop(0.35, "rgba(255, 238, 195, 0.46)");
    g.addColorStop(0.72, "rgba(220, 232, 255, 0.14)");
    g.addColorStop(1, "rgba(180, 210, 255, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, h * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.save();
  ctx.translate(w * 0.5, h * 0.44);
  ctx.scale(0.58, 0.94);
  const wide = ctx.createRadialGradient(0, h * 0.24, 6, 0, 0, h * 0.48);
  wide.addColorStop(0, "rgba(255, 242, 206, 0.48)");
  wide.addColorStop(0.5, "rgba(226, 236, 255, 0.17)");
  wide.addColorStop(1, "rgba(180, 210, 255, 0)");
  ctx.fillStyle = wide;
  ctx.beginPath();
  ctx.arc(0, 0, h * 0.48, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function wrap(v: number, span: number): number {
  const half = span * 0.5;
  let r = (v + half) % span;
  if (r < 0) r += span;
  return r - half;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

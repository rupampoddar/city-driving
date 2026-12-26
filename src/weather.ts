import * as THREE from "three";
import { HAZE_FAR, HAZE_NEAR, NIGHT_UNIFORM, RAIN_UNIFORM } from "./city/geometry";
import type { WheelState } from "./vehicle";
import type { PlaceKind } from "./places/route";

/**
 * Night and rain (Step 14 / T257).
 *
 * Kept intentionally lightweight with zero dynamic light sources:
 * - Lit city windows via the shared `NIGHT_UNIFORM` in `makeFacadeMaterial()`.
 * - Painted twin-beam headlight pools projected flat onto the road ahead.
 * - A single wrapped `LineSegments` rain mesh around the camera (1 draw call
 *   when raining, 0 when dry) plus gentle wet-road grip and soft rain audio.
 */

const NIGHT_KEY = "city-driving.night.v1";
const RAIN_KEY = "city-driving.rain.v1";

const DROP_COUNT = 560;
const BOX_W = 46;
const BOX_H = 24;
const BOX_D = 46;

interface DayAtmosphere {
  bg: THREE.Color;
  fogColor: THREE.Color;
  fogNear: number;
  fogFar: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
}

const _avgPoint = new THREE.Vector3();
const _avgNormal = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _back = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _down = new THREE.Vector3();
const _attach = new THREE.Vector3();
const _wheelCenter = new THREE.Vector3();

const _nightBg = new THREE.Color(0x0d1729);
const _nightRainBg = new THREE.Color(0x0a111d);
const _dayRainBg = new THREE.Color(0x7c8c99);
const _nightDesertBg = new THREE.Color(0x161425);
const _nightMountainBg = new THREE.Color(0x0c1628);

const _moonColor = new THREE.Color(0x88b0e6);
const _overcastColor = new THREE.Color(0xdbe4ed);
const _nightHemiSky = new THREE.Color(0x3a5b8c);
const _nightHemiGround = new THREE.Color(0x1b2333);
const _rainHemiSky = new THREE.Color(0x8fa3b5);
const _rainHemiGround = new THREE.Color(0x525c64);

export class Weather {
  night: boolean;
  rain: boolean;

  readonly rainMesh: THREE.LineSegments;
  readonly headlightMesh: THREE.Mesh;

  private readonly drops: Float32Array; // [x, y, z, speed] per drop in local wrapped box
  private readonly linePositions: Float32Array;
  private readonly headlightMat: THREE.MeshBasicMaterial;
  private readonly rainMat: THREE.LineBasicMaterial;

  constructor() {
    this.night = readStorage(NIGHT_KEY) === "1";
    this.rain = readStorage(RAIN_KEY) === "1";
    NIGHT_UNIFORM.value = this.night ? 1 : 0;
    RAIN_UNIFORM.value = this.rain ? 1 : 0;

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

    // --- Painted headlight pools (0 real light sources, 1 draw call) -------
    const poolGeo = new THREE.PlaneGeometry(14.5, 34).rotateX(-Math.PI / 2);
    // Shift so local z=0 sits at the front bumper and beam extends toward -Z (car forward).
    poolGeo.translate(0, 0, -18.5);
    this.headlightMat = new THREE.MeshBasicMaterial({
      map: makeHeadlightTexture(),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.62,
      polygonOffset: true,
      polygonOffsetFactor: -4,
    });
    this.headlightMesh = new THREE.Mesh(poolGeo, this.headlightMat);
    this.headlightMesh.frustumCulled = false;
    this.headlightMesh.renderOrder = 1;
    this.headlightMesh.visible = false;
  }

  toggleNight(): boolean {
    this.night = !this.night;
    writeStorage(NIGHT_KEY, this.night ? "1" : "0");
    NIGHT_UNIFORM.value = this.night ? 1 : 0;
    return this.night;
  }

  toggleRain(): boolean {
    this.rain = !this.rain;
    writeStorage(RAIN_KEY, this.rain ? "1" : "0");
    RAIN_UNIFORM.value = this.rain ? 1 : 0;
    return this.rain;
  }

  set(night: boolean, rain: boolean): void {
    this.night = night;
    this.rain = rain;
    writeStorage(NIGHT_KEY, night ? "1" : "0");
    writeStorage(RAIN_KEY, rain ? "1" : "0");
    NIGHT_UNIFORM.value = night ? 1 : 0;
    RAIN_UNIFORM.value = rain ? 1 : 0;
  }

  /** Applies current night & rain atmosphere to a place scene (or tunnel scene). */
  applyScene(scene: THREE.Scene, kind: PlaceKind | "tunnel"): void {
    const day = captureDayAtmosphere(scene);
    NIGHT_UNIFORM.value = this.night ? 1 : 0;
    RAIN_UNIFORM.value = this.rain ? 1 : 0;

    const bg = this.night
      ? this.rain
        ? _nightRainBg
        : kind === "desert"
          ? _nightDesertBg
          : kind === "mountain"
            ? _nightMountainBg
            : _nightBg
      : this.rain
        ? _dayRainBg
        : day.bg;

    if (scene.background instanceof THREE.Color) scene.background.copy(bg);
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.color.copy(bg);
      scene.fog.near = this.rain ? Math.min(day.fogNear, 95) : this.night ? Math.min(day.fogNear, 150) : day.fogNear;
      scene.fog.far = this.rain ? Math.min(day.fogFar, 920) : this.night ? Math.min(day.fogFar, 1550) : day.fogFar;
    }

    for (const child of scene.children) {
      if (child instanceof THREE.DirectionalLight) {
        if (this.night) {
          child.color.copy(_moonColor);
          child.intensity = this.rain ? 0.44 : 0.62;
        } else if (this.rain) {
          child.color.copy(_overcastColor);
          child.intensity = 1.35;
        } else {
          child.color.copy(day.sunColor);
          child.intensity = day.sunIntensity;
        }
      } else if (child instanceof THREE.HemisphereLight) {
        if (this.night) {
          child.color.copy(_nightHemiSky);
          child.groundColor.copy(_nightHemiGround);
          child.intensity = this.rain ? 0.66 : 0.78;
        } else if (this.rain) {
          child.color.copy(_rainHemiSky);
          child.groundColor.copy(_rainHemiGround);
          child.intensity = 1.6;
        } else {
          child.color.copy(day.hemiSky);
          child.groundColor.copy(day.hemiGround);
          child.intensity = day.hemiIntensity;
        }
      } else if (child.userData.isSkyHills && child instanceof THREE.Mesh) {
        const mat = child.material as THREE.MeshBasicMaterial;
        mat.color.setHex(this.night ? (this.rain ? 0x162233 : 0x1f3047) : this.rain ? 0x8697a4 : 0xffffff);
      }
    }

    this.rainMat.color.setHex(this.night ? 0x9ec4eb : 0xd8e5f0);
    this.rainMat.opacity = this.night ? 0.54 : 0.58;
  }

  /** Updates rain streaks and the car's painted headlight pool each rendered frame. */
  update(
    dt: number,
    cameraPos: THREE.Vector3,
    carPos: THREE.Vector3,
    carQuat: THREE.Quaternion,
    wheels: readonly WheelState[],
    wheelRadius: number,
    inTunnel: boolean,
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

        // Wrap relative to moving camera seamlessly.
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

    // --- Painted headlight pools ahead of the car ---
    const showLights = this.night || this.rain || inTunnel;
    if (!showLights) {
      this.headlightMesh.visible = false;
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
      return;
    }
    _avgPoint.multiplyScalar(1 / contacts);
    _avgNormal.multiplyScalar(1 / contacts).normalize();

    this.headlightMesh.visible = true;
    this.headlightMat.opacity = this.night ? (this.rain ? 0.68 : 0.62) : inTunnel ? 0.34 : 0.24;
    this.headlightMesh.position.copy(_avgPoint).addScaledVector(_avgNormal, 0.055);
    _fwd.set(0, 0, -1).applyQuaternion(carQuat);
    _fwd.addScaledVector(_avgNormal, -_fwd.dot(_avgNormal)).normalize();
    _right.copy(_fwd).cross(_avgNormal).normalize();
    _back.copy(_fwd).negate();
    _basis.makeBasis(_right, _avgNormal, _back);
    this.headlightMesh.quaternion.setFromRotationMatrix(_basis);
  }
}

function captureDayAtmosphere(scene: THREE.Scene): DayAtmosphere {
  if (scene.userData.dayAtmosphere) return scene.userData.dayAtmosphere as DayAtmosphere;
  let sunColor = new THREE.Color(0xffe9c8);
  let sunIntensity = 2.5;
  let hemiSky = new THREE.Color(0xcfe2f5);
  let hemiGround = new THREE.Color(0x9a917f);
  let hemiIntensity = 2.1;
  for (const child of scene.children) {
    if (child instanceof THREE.DirectionalLight) {
      sunColor = child.color.clone();
      sunIntensity = child.intensity;
    } else if (child instanceof THREE.HemisphereLight) {
      hemiSky = child.color.clone();
      hemiGround = child.groundColor.clone();
      hemiIntensity = child.intensity;
    }
  }
  const bg = scene.background instanceof THREE.Color ? scene.background.clone() : new THREE.Color(0xdfe6e4);
  const fog = scene.fog instanceof THREE.Fog ? scene.fog : null;
  const saved: DayAtmosphere = {
    bg,
    fogColor: fog ? fog.color.clone() : bg.clone(),
    fogNear: fog ? fog.near : HAZE_NEAR,
    fogFar: fog ? fog.far : HAZE_FAR,
    sunColor,
    sunIntensity,
    hemiSky,
    hemiGround,
    hemiIntensity,
  };
  scene.userData.dayAtmosphere = saved;
  return saved;
}

function makeHeadlightTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);

  // Soft feathered twin headlight pools (no hard straight polygon edges).
  for (const cx of [w * 0.42, w * 0.58]) {
    ctx.save();
    ctx.translate(cx, h * 0.56);
    ctx.scale(0.32, 0.86);
    const g = ctx.createRadialGradient(0, h * 0.34, 4, 0, 0, h * 0.5);
    g.addColorStop(0, "rgba(255, 245, 210, 0.78)");
    g.addColorStop(0.35, "rgba(255, 236, 190, 0.38)");
    g.addColorStop(0.72, "rgba(215, 228, 255, 0.11)");
    g.addColorStop(1, "rgba(180, 210, 255, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, h * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // Soft wider central throw pool ahead of the car.
  ctx.save();
  ctx.translate(w * 0.5, h * 0.46);
  ctx.scale(0.56, 0.92);
  const wide = ctx.createRadialGradient(0, h * 0.24, 6, 0, 0, h * 0.48);
  wide.addColorStop(0, "rgba(255, 242, 206, 0.42)");
  wide.addColorStop(0.5, "rgba(224, 234, 255, 0.14)");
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

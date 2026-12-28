import * as THREE from "three";
import { NIGHT_UNIFORM, SKY_HORIZON_UNIFORM, SKY_ZENITH_UNIFORM } from "./geometry";

/**
 * Street lamps, headlights and reflections, for every lit material at once.
 *
 * Real light sources cost the graphics card for each one, on every pixel. Here a
 * small map around the car stores how much lamp light falls on each square metre,
 * so a pixel looks its light up once however many lamps there are. Whatever passes
 * under a lamp is lit by it: road, walls, trees, people and cars.
 *
 * `installNightLights` hooks this into the Lambert and Phong shaders. A material
 * with its own `onBeforeCompile` calls `addNightLights` itself. Road paint marks
 * itself with `defines = ROAD_PAINT`, or `ROAD_STRIP` when it shares a mesh with
 * the asphalt, and then shines back at the headlights.
 */

/** Side of the square of lamp light kept around the car: metres, and one texel each. */
const SIZE = 512;
/** Moves the square once the car is this far from its middle. */
const RECENTRE = 56;
const LAMP_REACH = 17;
/** Heights are stored in a byte: metres below zero it can go, and metres per step. */
const LOWEST = 30;
const STEP = 1;

const lampLight = new Uint8Array(SIZE * SIZE * 2);
const lampMap = new THREE.DataTexture(lampLight, SIZE, SIZE, THREE.RGFormat, THREE.UnsignedByteType);
lampMap.magFilter = lampMap.minFilter = THREE.LinearFilter;

const uniforms = {
  uLampMap: { value: lampMap },
  /** Corner of the square, one over its size, and how brightly the lamps burn. */
  uLampArea: { value: new THREE.Vector4(0, 0, 1 / SIZE, 0) },
  /** Headlights: where they are, where they point, and how bright. */
  uBeamAt: { value: new THREE.Vector3() },
  uBeamAhead: { value: new THREE.Vector3(0, 0, -1) },
  uBeamRight: { value: new THREE.Vector3(1, 0, 0) },
  uBeam: { value: 0 },
  /** Tunnel lamps shining on the car, 0 to 1. */
  uCover: { value: 0 },
};

const DECLARE = /* glsl */ `
uniform sampler2D uLampMap;
uniform vec4 uLampArea;
uniform float uNightAmt;
uniform vec3 uBeamAt; uniform vec3 uBeamAhead; uniform vec3 uBeamRight; uniform float uBeam; uniform float uCover;
uniform vec3 uSkyLow; uniform vec3 uSkyHigh;
// Lamp light at a spot, and the height of the ground those lamps stand on.
vec2 lampAt(vec2 xz) {
  vec2 uv = (xz - uLampArea.xy) * uLampArea.z;
  vec2 rim = smoothstep(0.0, 0.08, uv) * smoothstep(0.0, 0.08, 1.0 - uv);
  vec2 lamp = texture2D(uLampMap, uv).rg;
  return vec2(lamp.r * rim.x * rim.y, lamp.g * 255.0 * ${STEP.toFixed(1)} - ${LOWEST.toFixed(1)});
}
`;

const LIGHT = /* glsl */ `
{
  vec3 toEye = (vec4(vViewPosition, 0.0) * viewMatrix).xyz;
  vec3 spot = cameraPosition - toEye;
  vec3 facing = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  vec3 extra = vec3(0.0);
  vec2 lamp = vec2(0.0);
  float marking = 0.0;
  #ifdef ROAD_PAINT
    marking = 1.0;
  #endif
  #ifdef ROAD_STRIP
    marking = smoothstep(0.42, 0.52, diffuseColor.r);
  #endif

  if (uLampArea.w > 0.0) {
    lamp = lampAt(spot.xz);
    float up = spot.y - lamp.y;
    float reach = smoothstep(8.5, 3.5, up) * smoothstep(-5.0, -2.0, up);
    extra += vec3(1.0, 0.74, 0.43) * (lamp.x * uLampArea.w * reach * (0.45 + 0.55 * max(facing.y, 0.0)));
  }
  if (uBeam > 0.0) {
    vec3 away = spot - uBeamAt;
    float ahead = dot(away, uBeamAhead);
    if (ahead > 0.0 && ahead < 110.0) {
      float side = dot(away, uBeamRight);
      float above = dot(away, cross(uBeamRight, uBeamAhead));
      float wide = 1.6 + ahead * 0.3;
      float beam = exp(-side * side / (wide * wide)) * smoothstep(0.0, 3.0, ahead)
        * exp(-ahead / 46.0) * smoothstep(110.0, 60.0, ahead)
        * smoothstep(1.2 + ahead * 0.16, ahead * 0.05, above);
      float square = max(dot(facing, -normalize(away)), 0.0);
      extra += vec3(1.0, 0.92, 0.76) * (uBeam * beam * (0.5 + 0.6 * square) * (1.0 + 1.6 * marking));
    }
  }
  if (uCover > 0.0) {
    extra += vec3(1.0, 0.9, 0.74) * (uCover * uNightAmt * smoothstep(9.0, 6.0, distance(spot, uBeamAt)) * (0.5 + 0.5 * max(facing.y, 0.0)));
  }
  // Road paint keeps a faint glow of its own, so the lanes read in the dark.
  extra += vec3(0.85, 0.92, 1.0) * (marking * uNightAmt * 0.26);
  #ifdef LIT_WINDOWS
    extra += vec3(1.0, 0.86, 0.62) * (step(0.97, diffuseColor.r) * uNightAmt);
  #endif
  reflectedLight.directDiffuse += extra * diffuseColor.rgb;

  #ifdef PHONG
    // Bodywork and glass mirror the sky, the dark streets below it, and passing lamps.
    vec3 eye = normalize(toEye);
    vec3 bounce = reflect(-eye, facing);
    float edge = pow(1.0 - max(dot(eye, facing), 0.0), 4.0);
    float gloss = (specular.r + specular.g + specular.b) * 0.333;
    #ifdef GLASS
      gloss *= 3.0;
    #endif
    vec3 mirrored = mix(uSkyLow * 0.3, mix(uSkyLow, uSkyHigh, smoothstep(0.25, 0.95, bounce.y)), smoothstep(0.02, 0.3, bounce.y));
    reflectedLight.directSpecular += mirrored * gloss * (0.16 + 0.84 * edge) * (1.0 + uNightAmt * 0.8);
    if (uLampArea.w > 0.0 && bounce.y > 0.05) {
      vec2 hit = spot.xz + bounce.xz * min((lamp.y + 5.8 - spot.y) / bounce.y, 40.0);
      float glint = lampAt(hit).x;
      glint *= glint;
      reflectedLight.directSpecular += vec3(1.0, 0.8, 0.52) * (glint * glint * uLampArea.w * gloss * (0.5 + edge));
    }
  #endif
}
`;

export const ROAD_PAINT = { ROAD_PAINT: "" };
export const ROAD_STRIP = { ROAD_STRIP: "" };
/** Panes painted in full, warm white shine at night. */
export const LIT_WINDOWS = { LIT_WINDOWS: "" };
/** Windows mirror their surroundings more than paint does. */
export const GLASS = { GLASS: "" };

type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

export function addNightLights(shader: Shader): void {
  if (!shader.fragmentShader.includes("#include <lights_fragment_end>")) return;
  Object.assign(shader.uniforms, uniforms, {
    uNightAmt: NIGHT_UNIFORM,
    uSkyLow: SKY_HORIZON_UNIFORM,
    uSkyHigh: SKY_ZENITH_UNIFORM,
  });
  shader.fragmentShader = shader.fragmentShader
    .replace("void main() {", `${DECLARE}\nvoid main() {`)
    .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>\n${LIGHT}`);
}

/** Every lit material made from here on gets the lamps and headlights. Call before building anything. */
export function installNightLights(): void {
  THREE.Material.prototype.onBeforeCompile = addNightLights;
}

export interface Lamp {
  x: number;
  /** Ground under the lamp. */
  y: number;
  z: number;
  /** False once it has been knocked over. */
  lit: boolean;
}

/** Keeps the square of lamp light around the car up to date. */
export class LampField {
  private readonly middle = new THREE.Vector2(1e9, 1e9);
  private stale = true;

  constructor(private readonly lamps: readonly Lamp[]) {}

  /** A lamp fell over or was put back. */
  changed(): void {
    this.stale = true;
  }

  update(x: number, z: number, brightness: number): void {
    uniforms.uLampArea.value.w = brightness;
    if (brightness <= 0) return;
    if (!this.stale && Math.max(Math.abs(x - this.middle.x), Math.abs(z - this.middle.y)) < RECENTRE) return;
    this.stale = false;
    this.middle.set(Math.round(x), Math.round(z));
    const x0 = this.middle.x - SIZE / 2;
    const z0 = this.middle.y - SIZE / 2;
    uniforms.uLampArea.value.set(x0, z0, 1 / SIZE, brightness);

    lampLight.fill(0);
    for (const lamp of this.lamps) {
      if (!lamp.lit) continue;
      const u = lamp.x - x0;
      const v = lamp.z - z0;
      if (u < -LAMP_REACH || v < -LAMP_REACH || u > SIZE + LAMP_REACH || v > SIZE + LAMP_REACH) continue;
      const ground = Math.max(0, Math.min(255, Math.round((lamp.y + LOWEST) / STEP)));
      for (let j = Math.max(0, Math.ceil(v - LAMP_REACH)); j < Math.min(SIZE, v + LAMP_REACH); j++) {
        for (let i = Math.max(0, Math.ceil(u - LAMP_REACH)); i < Math.min(SIZE, u + LAMP_REACH); i++) {
          const far = ((i + 0.5 - u) ** 2 + (j + 0.5 - v) ** 2) / LAMP_REACH ** 2;
          if (far >= 1) continue;
          const at = (j * SIZE + i) * 2;
          const light = (1 - far) ** 2 * 200;
          if (light > lampLight[at]) lampLight[at + 1] = ground;
          lampLight[at] = Math.min(255, lampLight[at] + light);
        }
      }
    }
    lampMap.needsUpdate = true;
  }
}

/** Tunnels are always lit, so a car inside one must be too. */
export function setTunnelLight(inside: boolean, dt: number): void {
  const { uCover } = uniforms;
  uCover.value += ((inside ? 1 : 0) - uCover.value) * (1 - Math.exp(-dt * 5));
  if (!inside && uCover.value < 0.01) uCover.value = 0;
}

/** Away from the city, or in a tunnel. */
export function lampsOff(): void {
  uniforms.uLampArea.value.w = 0;
}

export function setHeadlights(at: THREE.Vector3, ahead: THREE.Vector3, right: THREE.Vector3, brightness: number): void {
  uniforms.uBeam.value = brightness;
  uniforms.uBeamAt.value.copy(at);
  uniforms.uBeamAhead.value.copy(ahead);
  uniforms.uBeamRight.value.copy(right);
}

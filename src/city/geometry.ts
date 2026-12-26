import * as THREE from "three";
import { WORLD_HALF } from "./layout";

/**
 * Batched geometry and the shared "sun".
 *
 * Everything flat and static in the city goes through a Batch, so all paving is
 * one draw call and all road paint is another. Building shadows are baked once
 * into a single texture covering the whole city and multiplied in by world
 * position — long afternoon shadows everywhere, at no per-frame cost.
 */

export const SUN_DIRECTION = new THREE.Vector3(-0.5, 1, 0.42).normalize();
/** Shared night/rain uniforms so lit building windows and sky update with zero dynamic lights. */
export const NIGHT_UNIFORM = { value: 0 };
export const RAIN_UNIFORM = { value: 0 };
/** Horizontal shadow offset per metre of height. */
const SHADOW_X = -SUN_DIRECTION.x / SUN_DIRECTION.y;
const SHADOW_Z = -SUN_DIRECTION.z / SUN_DIRECTION.y;

/** Where haze starts and where it hides everything, in metres. */
export const HAZE_NEAR = 220;
export const HAZE_FAR = 2300;
/** Radii of the two rings of distant hills, nearest last. */
const HILL_RINGS = [2850, 2450];
/** Beyond the hills from anywhere in the city; the camera has to reach further. */
const SKY_RADIUS = 3300;
export const VIEW_DISTANCE = 3500;

const _color = new THREE.Color();

export class Batch {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];

  /** Horizontal rectangle facing up. */
  flat(x0: number, z0: number, x1: number, z1: number, y: number, color: number): void {
    this.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], [0, 1, 0], color);
  }

  /** Axis-aligned box without its underside. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number, side = color): void {
    this.flat(x0, z0, x1, z1, y1, color);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], side);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], side);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], side);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], side);
  }

  /** Counter-clockwise quad as seen from the side the normal points to. */
  quad(a: number[], b: number[], c: number[], d: number[], normal: number[], color: number): void {
    _color.setHex(color);
    for (const v of [a, b, c, a, c, d]) {
      this.positions.push(v[0], v[1], v[2]);
      this.normals.push(normal[0], normal[1], normal[2]);
      this.colors.push(_color.r, _color.g, _color.b);
    }
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    this.positions.length = this.normals.length = this.colors.length = 0;
    return geometry;
  }
}

export interface ShadowCaster {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Height of the base above ground, for setbacks and rooftop boxes. */
  y0?: number;
  height: number;
  round?: boolean;
  /** Footprint of something that isn't square to the grid, instead of the box. */
  corners?: readonly (readonly [number, number])[];
}

/** Draws every caster's ground shadow as one opaque union, so overlaps never double up. */
export function* bakeShadows(casters: ShadowCaster[], size: number, half = WORLD_HALF): Generator<void, THREE.CanvasTexture> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, size, size);
  const scale = size / (half * 2);
  ctx.setTransform(scale, 0, 0, scale, size / 2, size / 2);
  ctx.fillStyle = "#a0a8c6";

  let drawn = 0;
  for (const c of casters) {
    const base = c.y0 ?? 0;
    const ax = SHADOW_X * base;
    const az = SHADOW_Z * base;
    const bx = SHADOW_X * (base + c.height);
    const bz = SHADOW_Z * (base + c.height);
    ctx.beginPath();
    if (c.corners) {
      const at = c.corners.flatMap(([x, z]) => [[x + ax, z + az], [x + bx, z + bz]]);
      hull(at).forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
      ctx.closePath();
    } else if (c.round) {
      const r = (c.x1 - c.x0) / 2;
      const cx = (c.x0 + c.x1) / 2 + (ax + bx) / 2;
      const cz = (c.z0 + c.z1) / 2 + (az + bz) / 2;
      ctx.ellipse(cx, cz, r * 1.25, r, Math.atan2(SHADOW_Z, SHADOW_X), 0, Math.PI * 2);
    } else {
      // The sun sits to the south-west, so shadows run north-east: the hull of
      // the footprint and its shifted copy is this hexagon.
      ctx.moveTo(c.x0 + ax, c.z0 + az);
      ctx.lineTo(c.x0 + bx, c.z0 + bz);
      ctx.lineTo(c.x1 + bx, c.z0 + bz);
      ctx.lineTo(c.x1 + bx, c.z1 + bz);
      ctx.lineTo(c.x1 + ax, c.z1 + az);
      ctx.lineTo(c.x0 + ax, c.z1 + az);
      ctx.closePath();
    }
    ctx.fill();
    if (++drawn % 64 === 0) yield;
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.anisotropy = 4;
  return texture;
}

/** Convex outline of a handful of points. */
function hull(points: number[][]): number[][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const side = (list: number[][]) => {
    const out: number[][] = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...side(sorted), ...side(sorted.reverse())];
}

/** Multiplies the baked shadows into a material by world XZ. */
export function receiveBakedShadow(material: THREE.Material, texture: THREE.Texture, half = WORLD_HALF): void {
  material.userData.bakedShadow = texture;
  material.customProgramCacheKey = () => `shade${half}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uShade = { value: texture };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vShadeUv;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vShadeUv = (modelMatrix * vec4(position, 1.0)).xz / ${(half * 2).toFixed(1)} + 0.5;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vShadeUv;\nuniform sampler2D uShade;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= texture2D(uShade, vShadeUv).rgb;");
  };
}

/** Façade styles, passed per instance. */
export const STYLE = { plain: 0, punched: 1, curtain: 2, corrugated: 3, mega: 4 } as const;

/**
 * One material for every building. Windows, shopfronts and cladding are drawn in
 * the fragment shader from the wall position in metres, so a 6 m house and a
 * 120 m tower share a unit box and still have correctly sized windows.
 */
export function makeFacadeMaterial(): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = NIGHT_UNIFORM;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute vec3 aFacade;
        varying vec3 vWall;
        varying vec3 vWallNormal;
        varying float vHeight;
        varying float vSpan;
        varying vec3 vFacade;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vec3 wallScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vWall = (position + vec3(0.5, 0.0, 0.5)) * wallScale;
        vHeight = wallScale.y;
        vSpan = abs(normal.x) > 0.5 ? wallScale.z : wallScale.x;
        vWallNormal = normal;
        vFacade = aFacade;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uNight;
        varying vec3 vWall;
        varying vec3 vWallNormal;
        varying float vHeight;
        varying float vSpan;
        varying vec3 vFacade;
        vec3 vNightGlow;
        float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        // Antialiased 0..1 box between lo and hi within a unit cell.
        float cellBox(float v, float lo, float hi) {
          float w = fwidth(v) + 1e-4;
          float f = fract(v);
          float inside = smoothstep(lo - w, lo + w, f) * (1.0 - smoothstep(hi - w, hi + w, f));
          return mix(inside, hi - lo, clamp(w * 2.0 - 0.3, 0.0, 1.0));
        }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        vNightGlow = vec3(0.0);
        float style = floor(vFacade.x + 0.5);
        float seed = vFacade.y;
        if (abs(vWallNormal.y) < 0.5) {
          float u = abs(vWallNormal.x) > 0.5 ? vWall.z : vWall.x;
          float y = vWall.y;
          vec3 wall = diffuseColor.rgb;
          // Only the storey standing on the street has shops.
          float grounded = step(vFacade.z, 0.5);
          float sill = mix(0.6, 4.6, grounded);
          if (style > 0.5 && style < 2.5) {
            bool curtain = style > 1.5;
            float cellW = curtain ? 2.4 : 3.1 + seed * 0.9;
            float cellH = curtain ? 3.6 : 3.3;
            vec2 cell = vec2(u / cellW, (y - sill) / cellH);
            float win = curtain
              ? cellBox(cell.x, 0.05, 0.95) * cellBox(cell.y, 0.16, 0.97)
              : cellBox(cell.x, 0.27, 0.73) * cellBox(cell.y, 0.22, 0.78);
            float upper = step(sill, y) * step(y, vHeight - 0.9);
            float h = hash21(floor(cell) + seed * 91.0);
            vec3 glass = mix(vec3(0.075, 0.13, 0.19), vec3(0.22, 0.36, 0.46), h * 0.7 + 0.3 * clamp(y / 90.0, 0.0, 1.0));
            diffuseColor.rgb = mix(wall, glass, win * upper);
            float qSeed = floor(seed * 200.0 + 0.5);
            float lit = step(0.56, hash21(floor(cell) + vec2(qSeed, qSeed * 0.37))) * win * upper;
            vec3 warm = mix(vec3(0.95, 0.72, 0.36), vec3(0.92, 0.86, 0.70), hash21(floor(cell) + vec2(qSeed * 1.7, 13.0)));
            vNightGlow = max(vNightGlow, warm * lit * 0.72);

            // Shopfront: glazing between piers under a coloured fascia.
            if (y < 4.4 && grounded > 0.5) {
              float bay = 5.2;
              float shop = floor(u / bay);
              float hs = hash21(vec2(shop, qSeed * 0.57));
              vec3 fascia = hs < 0.2 ? vec3(0.55, 0.09, 0.07) : hs < 0.4 ? vec3(0.05, 0.24, 0.2)
                : hs < 0.6 ? vec3(0.75, 0.42, 0.05) : hs < 0.8 ? vec3(0.06, 0.13, 0.32) : vec3(0.16, 0.16, 0.17);
              float open = cellBox(u / bay, 0.07, 0.93);
              float glazed = open * smoothstep(0.42, 0.5, y) * (1.0 - smoothstep(3.0, 3.08, y));
              float band = open * smoothstep(3.2, 3.26, y) * (1.0 - smoothstep(4.0, 4.06, y));
              diffuseColor.rgb = mix(wall * 0.82, vec3(0.1, 0.14, 0.16) + hs * 0.05, glazed);
              diffuseColor.rgb = mix(diffuseColor.rgb, fascia, band);
              vNightGlow = max(vNightGlow, vec3(0.96, 0.76, 0.46) * glazed * step(0.54, hs) * 0.56);
            }
          } else if (style > 3.5) {
            // A giant: glass that takes on the sky as it climbs, stone fins, and a
            // dark plant floor every so often to give the eye something to count.
            float total = vFacade.z + y;
            vec2 cell = vec2(u / 1.9, total / 4.0);
            float win = cellBox(cell.x, 0.1, 0.9) * cellBox(cell.y, 0.12, 0.97);
            float edge = min(u, vSpan - u);
            float inside = smoothstep(0.7, 0.8, edge) * step(y, vHeight - 1.6);
            float qSeed = floor(seed * 200.0 + 0.5);
            float h = hash21(floor(cell) + vec2(qSeed * 0.91, 7.0));
            float lift = clamp(total / 260.0, 0.0, 1.0);
            vec3 glass = mix(vec3(0.07, 0.12, 0.17), vec3(0.4, 0.55, 0.66), 0.1 + 0.62 * lift + 0.16 * h);
            glass = mix(glass, glass * wall * 2.6, 0.45);
            float fin = cellBox(u / 7.6, 0.0, 0.09);
            float plant = cellBox(total / 46.0, 0.905, 1.0) * inside;
            diffuseColor.rgb = mix(wall, glass, win * inside * (1.0 - fin));
            diffuseColor.rgb = mix(diffuseColor.rgb, wall * 0.34, plant);
            float officeLit = step(0.58, hash21(floor(cell) + vec2(qSeed * 0.53, 19.0))) * win * inside * (1.0 - fin) * (1.0 - plant);
            vec3 officeCol = mix(vec3(0.96, 0.78, 0.44), vec3(0.76, 0.88, 1.0), step(0.70, h));
            vNightGlow = max(vNightGlow, officeCol * officeLit * 0.72);
            // A tall glazed lobby at street level.
            float lobby = grounded * step(y, 9.0) * step(0.6, y) * cellBox(u / 6.4, 0.08, 0.92) * inside;
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.17, 0.19), lobby);
            vNightGlow = max(vNightGlow, vec3(0.95, 0.82, 0.58) * lobby * 0.62);
          } else if (style > 2.5) {
            diffuseColor.rgb *= 0.86 + 0.14 * cellBox(u / 0.55, 0.0, 0.55);
          }
          // Contact darkening where a wall meets the ground.
          diffuseColor.rgb *= mix(mix(1.0, 0.72, grounded), 1.0, smoothstep(0.0, 2.2, y));
        } else {
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.3, 0.31), (style > 0.5 && style < 2.5) || style > 3.5 ? 0.75 : 0.0);
        }`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += vNightGlow * uNight;`,
      );
  };
  return material;
}

export function buildSky(scene: THREE.Scene, horizon: THREE.Color, zenith: THREE.Color): THREE.Mesh {
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(SKY_RADIUS, 24, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        horizon: { value: horizon },
        zenith: { value: zenith },
        sun: { value: SUN_DIRECTION },
        uNight: NIGHT_UNIFORM,
        uRain: RAIN_UNIFORM,
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 horizon; uniform vec3 zenith; uniform vec3 sun;
        uniform float uNight; uniform float uRain;
        varying vec3 vDir;
        float skyHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main() {
          vec3 d = normalize(vDir);
          vec3 dayH = mix(horizon, vec3(0.49, 0.55, 0.60), uRain);
          vec3 dayZ = mix(zenith, vec3(0.32, 0.38, 0.44), uRain);
          vec3 nightH = mix(vec3(0.08, 0.14, 0.25), vec3(0.05, 0.08, 0.14), uRain);
          vec3 nightZ = mix(vec3(0.02, 0.04, 0.11), vec3(0.02, 0.03, 0.07), uRain);
          vec3 hCol = mix(dayH, nightH, uNight);
          vec3 zCol = mix(dayZ, nightZ, uNight);
          vec3 c = mix(hCol, zCol, pow(clamp(d.y, 0.0, 1.0), 0.55));
          float s = max(dot(d, normalize(sun)), 0.0);
          float daySun = (1.0 - uNight) * (1.0 - uRain * 0.85);
          c += vec3(1.0, 0.8, 0.5) * (pow(s, 12.0) * 0.18 + pow(s, 900.0) * 1.5) * daySun;
          float moon = uNight * (1.0 - uRain * 0.8);
          c += vec3(0.75, 0.86, 1.0) * (pow(s, 28.0) * 0.12 + pow(s, 700.0) * 1.15) * moon;
          if (uNight > 0.5 && uRain < 0.5 && d.y > 0.08) {
            vec2 grid = floor(vec2(atan(d.z, d.x), asin(clamp(d.y, -1.0, 1.0))) * 75.0);
            float star = step(0.994, skyHash(grid)) * smoothstep(0.08, 0.35, d.y);
            c += vec3(0.82, 0.9, 1.0) * star * 0.85 * uNight;
          }
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    }),
  );
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  // The horizon is a backdrop, even when a road extends past the rings.
  const positions: number[] = [];
  const colors: number[] = [];
  const low = horizon.clone().lerp(new THREE.Color(0x8fa9b5), 0.25);
  const steps = 120;
  const heightAt = (i: number) => {
    const t = ((i % steps) / steps) * Math.PI * 2;
    // None over the sea, which runs from the south-east round to the north-west.
    const land = 0.5 + 0.5 * Math.tanh(4 * Math.cos(t + 0.87) + 0.5);
    return land * (156 + 70 * Math.sin(t * 5 + 1) + 45 * Math.sin(t * 11) + 25 * Math.sin(t * 23 + 2)) - 30;
  };
  for (let ring = 0; ring < 2; ring++) {
    const radius = HILL_RINGS[ring];
    const top = horizon.clone().lerp(new THREE.Color(0x5f8391), ring === 0 ? 0.3 : 0.5);
    for (let i = 0; i < steps; i++) {
      const a0 = (i / steps) * Math.PI * 2;
      const a1 = ((i + 1) / steps) * Math.PI * 2;
      const h0 = heightAt(i + ring * 37) * (ring === 0 ? 1.25 : 0.7);
      const h1 = heightAt(i + 1 + ring * 37) * (ring === 0 ? 1.25 : 0.7);
      const p = (a: number, y: number) => [Math.cos(a) * radius, y, Math.sin(a) * radius];
      const corners = [p(a0, -30), p(a1, -30), p(a1, h1), p(a0, -30), p(a1, h1), p(a0, h0)];
      corners.forEach((v, k) => {
        positions.push(...v);
        const c = k === 2 || k >= 4 ? top : low;
        colors.push(c.r, c.g, c.b);
      });
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const hills = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide, depthWrite: false }),
  );
  hills.userData.isSkyHills = true;
  hills.renderOrder = sky.renderOrder + 1;
  scene.add(hills);
  return sky;
}

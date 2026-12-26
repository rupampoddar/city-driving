import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { buildSky, HAZE_FAR, HAZE_NEAR, SUN_DIRECTION } from "../city/geometry";
import data from "./desert.json";
import { buildStrip, tunnelSign } from "./highway";
import { Place } from "./place";
import { DESERT_BOUNDS, ease, MOUTH_DESERT, TUNNEL_HALF, TUNNEL_Y, desertHighway, nearestOn, tunnel, tunnelRoad } from "./route";

export class DesertPlace extends Place {
  readonly kind = "desert";
  private sky!: THREE.Mesh;

  *build(rapier: typeof RAPIER, tunnelVisuals?: THREE.Group): Generator<void> {
    const horizon = new THREE.Color(0xdfe6e4);
    const { scene, world } = this;
    scene.background = horizon;
    scene.fog = new THREE.Fog(horizon, HAZE_NEAR, HAZE_FAR);
    this.sky = buildSky(scene, horizon, new THREE.Color(0x4f93cf));
    const sun = new THREE.DirectionalLight(0xffe9c8, 2.5);
    sun.position.copy(SUN_DIRECTION).multiplyScalar(200);
    scene.add(sun, new THREE.HemisphereLight(0xcfe2f5, 0x9a917f, 2.1));

    const { x0, x1, z0, z1 } = DESERT_BOUNDS;
    const sand = new THREE.MeshLambertMaterial({ vertexColors: true });
    const ochre = new THREE.Color(0xb07c52), dune = new THREE.Color(0xd8b382);
    const tint = new THREE.Color();
    for (let start = x0; start < x1; start += 230) {
      const width = Math.min(230, x1 - start);
      const geometry = new THREE.PlaneGeometry(width, z1 - z0, Math.ceil(width / 18), 100).rotateX(-Math.PI / 2);
      geometry.translate(start + width / 2, 0, (z0 + z1) / 2);
      const positions = geometry.getAttribute("position");
      const colors = new Float32Array(positions.count * 3);
      for (let i = 0; i < positions.count; i++) {
        if (i > 0 && i % 256 === 0) yield;
        const x = positions.getX(i), z = positions.getZ(i);
        const y = sandHeight(x, z);
        positions.setY(i, y);
        tint.copy(ochre).lerp(dune, 0.55 + 0.25 * Math.sin(x * 0.019 + z * 0.024));
        tint.toArray(colors, 3 * i);
      }
      geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      geometry.computeVertexNormals();
      scene.add(new THREE.Mesh(geometry, sand));
      world.createCollider(rapier.ColliderDesc.trimesh(
        new Float32Array(positions.array), new Uint32Array(geometry.index!.array), rapier.TriMeshFlags.FIX_INTERNAL_EDGES,
      ));
      yield;
    }
    const stone = new THREE.MeshLambertMaterial({ color: 0x9d593e, flatShading: true });
    const chunk = new THREE.DodecahedronGeometry(1);
    for (const { x, z, size } of data.rocks) {
      const rock = new THREE.Mesh(chunk, stone);
      const y = sandHeight(x, z);
      rock.position.set(x, y, z);
      rock.rotation.set(x * 0.021, z * 0.05, 0.23);
      rock.scale.set(size, size * 0.65, size * 0.8);
      scene.add(rock);
      world.createCollider(rapier.ColliderDesc.ball(size * 0.75).setTranslation(x, y - size * 0.2, z));
      yield;
    }
    yield* buildStrip(this, rapier, desertHighway, { openFrom: 54 });
    yield* buildStrip(this, rapier, tunnel, { enclosed: true, visuals: tunnelVisuals });
    tunnelSign(this, false);
  }

  render(camera: THREE.Camera): void {
    this.sky.position.copy(camera.position);
  }

  road(x: number, z: number) {
    return x < MOUTH_DESERT ? tunnelRoad(x, z) : nearestOn(desertHighway, x, z);
  }

  outside(x: number, z: number): boolean {
    const { x0, x1, z0, z1 } = DESERT_BOUNDS;
    if (x < MOUTH_DESERT && tunnelRoad(x, z).distance <= TUNNEL_HALF + 8) return false;
    return x < x0 || x > x1 || z < z0 || z > z1;
  }

  heightAt(x: number, z: number, carY = Infinity): number {
    const road = this.road(x, z);
    return road.distance <= road.half + 0.35 && carY >= road.y - 1 ? road.y : sandHeight(x, z);
  }
}

function sandHeight(x: number, z: number): number {
  const road = nearestOn(desertHighway, x, z);
  const rises = 10 * Math.sin(x * 0.008 + 0.4) * Math.cos(z * 0.012) + 6 * Math.sin(x * 0.019 + z * 0.008);
  const flat = Math.min(1, Math.max(0, (road.distance - 36) / 90));
  const blend = ease(Math.min(1, Math.max(0, (road.distance - 125) / 70)));
  const base = road.y + (TUNNEL_Y - road.y) * blend;
  return base - 0.14 - 6 * flat + flat * rises;
}

import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { buildSky, HAZE_FAR, HAZE_NEAR, SUN_DIRECTION } from "../city/geometry";
import { bowl, bowlApproach, bowlHeight, bowlOffset, bowlShoulder, bowlTrackX, desertPlan, jump, jumpMesas, oval, rest, salt, saltRadius, smooth, town, townRoad, trap } from "./desert-features";
import { DX, DZ, GRID_X, GRID_Z, groundHeight, mesaRadius, sandHeight } from "./desert-ground";
import { buildStop } from "./desert-stop";
import { buildStrip, sign, tunnelSign } from "./highway";
import { Place } from "./place";
import { DESERT_BOUNDS, MOUTH_DESERT, TUNNEL_HALF, desertHighway, nearestOn, tunnel, tunnelRoad } from "./route";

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
    yield;

    const { x0, z0 } = DESERT_BOUNDS;
    const sand = new THREE.MeshLambertMaterial({ vertexColors: true });
    const ochre = new THREE.Color(0xb56a45), dune = new THREE.Color(0xd99b62);
    const crust = new THREE.Color(0xf0e8d9), band = new THREE.Color(0x833d2e);
    const tint = new THREE.Color();
    const mesas = [...(desertPlan.mesas ?? []), ...jumpMesas];
    const tile = 12;
    for (let ix = 0; ix < GRID_X; ix += tile) {
      for (let iz = 0; iz < GRID_Z; iz += tile) {
        const nx = Math.min(tile, GRID_X - ix), nz = Math.min(tile, GRID_Z - iz);
        const geometry = new THREE.PlaneGeometry(nx * DX, nz * DZ, nx, nz).rotateX(-Math.PI / 2);
        const positions = geometry.getAttribute("position");
        const colors = new Float32Array(positions.count * 3);
        for (let i = 0; i < positions.count; i++) {
          const x = x0 + (ix + i % (nx + 1)) * DX;
          const z = z0 + (iz + Math.floor(i / (nx + 1))) * DZ;
          const y = sandHeight(x, z);
          positions.setXYZ(i, x, y, z);
          tint.copy(ochre).lerp(dune, 0.36 + 0.26 * Math.sin(x * 0.029 + z * 0.034));
          const mesa = mesas.find((m) => Math.abs(x - m.x) < m.size && Math.abs(z - m.z) < m.size && mesaRadius(m, x, z) < 0.93);
          if (mesa) tint.lerp(band, 0.24 + 0.35 * Math.sin(y * 0.71) ** 2);
          tint.lerp(crust, (1 - smooth((saltRadius(x, z) - 0.94) / 0.12)) * (0.93 + 0.07 * Math.sin(z * 1.3 + x)));
          tint.toArray(colors, 3 * i);
        }
        geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        geometry.computeVertexNormals();
        scene.add(new THREE.Mesh(geometry, sand));
        if (ix === 0 && iz === 0) yield;
        world.createCollider(rapier.ColliderDesc.trimesh(
          new Float32Array(positions.array), new Uint32Array(geometry.index!.array), rapier.TriMeshFlags.FIX_INTERNAL_EDGES,
        ));
        yield;
      }
    }
    const stone = new THREE.MeshLambertMaterial({ color: 0x9d593e, flatShading: true });
    const chunk = new THREE.DodecahedronGeometry(1);
    for (const { x, z, size } of desertPlan.rocks) {
      const rock = new THREE.Mesh(chunk, stone);
      const y = groundHeight(x, z);
      rock.position.set(x, y, z);
      rock.rotation.set(x * 0.021, z * 0.05, 0.23);
      rock.scale.set(size, size * 0.65, size * 0.8);
      scene.add(rock);
      world.createCollider(rapier.ColliderDesc.ball(size * 0.75).setTranslation(x, y - size * 0.2, z));
      yield;
    }
    yield* buildStrip(this, rapier, desertHighway, { openFrom: 3 });
    yield* buildStrip(this, rapier, townRoad, { openFrom: 0, half: 5.5, guide: false, crossing: true });
    yield* buildStrip(this, rapier, oval, {
      openFrom: 0, half: bowl.half, bank: bowlHeight, guide: false,
      shoulder: {
        width: bowlShoulder,
        height: ovalShoulderHeight,
      },
    });
    yield* buildStop(this, rapier, rest.x, rest.z, false);
    yield* buildStop(this, rapier, town.x, town.z, true);
    for (const [x, label, side] of [
      [3780, "Mesa Lookout", 1], [trap.x, trap.name, 1], [4670, "Rest Stop / Mesa Gap", 1],
      [4980, "Salt Flat / Speedbowl", -1], [5435, town.name, 1],
    ] as const) {
      const road = nearestOn(desertHighway, x, -194);
      const z = road.z + side * 11;
      sign(this, road.x, groundHeight(road.x, z), z, true, label);
      yield;
    }
    sign(this, jump.x - 178, groundHeight(jump.x - 178, jump.z + 18), jump.z + 18, true, jump.name);
    sign(this, salt.x - 250, 61, salt.z - 160, true, "Top Speed / Drift");
    yield* buildStrip(this, rapier, tunnel, { enclosed: true, visuals: tunnelVisuals });
    tunnelSign(this, false);
  }

  render(camera: THREE.Camera): void {
    this.sky.position.copy(camera.position);
  }

  road(x: number, z: number) {
    if (x < MOUTH_DESERT) return tunnelRoad(x, z);
    const highway = nearestOn(desertHighway, x, z);
    if (Math.abs(x - bowl.x) < 340 && Math.abs(z - bowl.z) < 205) {
      const lap = nearestOn(oval, x, z, bowl.half, bowl.name);
      if (lap.distance < highway.distance) return lap;
    }
    if (Math.abs(x - town.x) < 135 && Math.abs(z - town.z) < 140) {
      const local = nearestOn(townRoad, x, z, 5.5, town.name);
      if (local.distance < highway.distance) return local;
    }
    return highway;
  }

  outside(x: number, z: number): boolean {
    const { x0, x1, z0, z1 } = DESERT_BOUNDS;
    if (x < MOUTH_DESERT && tunnelRoad(x, z).distance <= TUNNEL_HALF + 8) return false;
    return x < x0 || x > x1 || z < z0 || z > z1;
  }

  heightAt(x: number, z: number, carY = Infinity): number {
    const road = this.road(x, z);
    if (Math.abs(x - bowl.x) < 350 && Math.abs(z - bowl.z) < 200) {
      const offset = bowlOffset(x, z);
      const centerX = bowlTrackX(x, offset);
      if (Math.abs(offset) <= bowl.half) return bowlHeight(centerX, offset);
      if (Math.abs(offset) <= bowl.half + bowlShoulder) return ovalShoulderHeight(centerX, offset, x, z);
    }
    return road.distance <= road.half + 0.35 && carY >= road.y - 1 ? road.y : groundHeight(x, z);
  }
}

function ovalShoulderHeight(centerX: number, offset: number, x: number, z: number): number {
  const grade = bowlApproach(centerX, offset);
  const blend = smooth((Math.abs(offset) - bowl.half - 12) / (bowlShoulder - 12));
  return grade + (groundHeight(x, z) - grade) * blend;
}

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type RAPIER from "@dimforge/rapier3d-compat";
import { Batch, buildSky, HAZE_FAR, HAZE_NEAR, SUN_DIRECTION } from "../city/geometry";
import { makeRandom } from "../city/layout";
import {
  BELLTOWER,
  LAKE,
  MOUNTAIN_ROADS,
  PIER_SPOT,
  TOWN_SQUARE,
  clockTower,
  lakeRadius,
  mountainPlan,
  nearestMountainRoad,
  overLookJump,
  smooth,
  type Chalet,
} from "./mountain-features";
import { M_DX, M_DZ, M_GRID_X, M_GRID_Z, alpineHeight, mountainGroundHeight } from "./mountain-ground";
import { LIT_WINDOWS } from "../city/night-lights";
import { buildCorridorColliders, buildStrip, corridorPortal, roadSign } from "./highway";
import { Place } from "./place";
import { PlaceTraffic } from "./place-traffic";
import {
  HIGHCREST_TUNNEL_CORRIDOR,
  MOUNTAIN_BOUNDS,
  PASS_GALLERY_MOUNTAIN_Z,
  PINE_RIDGE_GALLERY_CORRIDOR,
  corridorRoad,
  type RoadSpot,
} from "./route";

export class MountainPlace extends Place {
  readonly kind = "mountain";
  traffic!: PlaceTraffic;
  private sky!: THREE.Mesh;
  private lakeMesh!: THREE.Mesh;

  *build(rapier: typeof RAPIER): Generator<void> {
    const horizon = new THREE.Color(0xdce8ef);
    const { scene, world } = this;
    scene.background = horizon;
    scene.fog = new THREE.Fog(horizon, HAZE_NEAR, HAZE_FAR);
    this.sky = buildSky(scene, horizon, new THREE.Color(0x3b7ec7));
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.55);
    sun.position.copy(SUN_DIRECTION).multiplyScalar(200);
    scene.add(sun, new THREE.HemisphereLight(0xcbe2f7, 0x768576, 2.15));
    yield;

    // --- Alpine terrain chunks ----------------------------------------------
    const { x0, z0 } = MOUNTAIN_BOUNDS;
    const terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const shore = new THREE.Color(0xb8b29b);
    const meadow = new THREE.Color(0x638c49);
    const forest = new THREE.Color(0x3f673c);
    const granite = new THREE.Color(0x7c838a);
    const snow = new THREE.Color(0xeef4f8);
    const tint = new THREE.Color();
    const tile = 16;
    for (let ix = 0; ix < M_GRID_X; ix += tile) {
      const colGeos: THREE.BufferGeometry[] = [];
      for (let iz = 0; iz < M_GRID_Z; iz += tile) {
        const nx = Math.min(tile, M_GRID_X - ix), nz = Math.min(tile, M_GRID_Z - iz);
        const geometry = new THREE.PlaneGeometry(nx * M_DX, nz * M_DZ, nx, nz).rotateX(-Math.PI / 2);
        const positions = geometry.getAttribute("position");
        const colors = new Float32Array(positions.count * 3);
        for (let i = 0; i < positions.count; i++) {
          const x = x0 + (ix + i % (nx + 1)) * M_DX;
          const z = z0 + (iz + Math.floor(i / (nx + 1))) * M_DZ;
          const y = alpineHeight(x, z);
          positions.setXYZ(i, x, y, z);
          const patch = 0.5 + 0.5 * Math.sin(x * 0.032 + z * 0.025);
          tint.copy(meadow).lerp(forest, clamp01(0.2 + patch * 0.45 + smooth((y - 145) / 55) * 0.45));
          if (y < LAKE.y + 6) tint.lerp(shore, 1 - smooth((y - LAKE.y + 1) / 6.5));
          if (y > 192) tint.lerp(granite, smooth((y - 192) / 40) * 0.9);
          if (y > 232) tint.lerp(snow, smooth((y - 232) / 34) * 0.96);
          tint.toArray(colors, 3 * i);
        }
        geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        geometry.computeVertexNormals();
        colGeos.push(geometry);
        world.createCollider(rapier.ColliderDesc.trimesh(
          new Float32Array(positions.array), new Uint32Array(geometry.index!.array), rapier.TriMeshFlags.FIX_INTERNAL_EDGES,
        ).setFriction(1));
        yield;
      }
      const merged = mergeGeometries(colGeos);
      for (const g of colGeos) g.dispose();
      scene.add(new THREE.Mesh(merged, terrainMat));
    }

    // --- Lake Highcrest water surface ---------------------------------------
    const lakeGeo = new THREE.PlaneGeometry(LAKE.rx * 2.5, LAKE.rz * 2.5).rotateX(-Math.PI / 2);
    this.lakeMesh = new THREE.Mesh(lakeGeo, makeLakeMaterial());
    this.lakeMesh.position.set(LAKE.x, LAKE.y, LAKE.z);
    scene.add(this.lakeMesh);
    yield;

    // --- Paved roads & mountain routes --------------------------------------
    for (const def of MOUNTAIN_ROADS) {
      const startNormal = def.name === "Highcrest Freeway" || def.name === "Pine Ridge Pass" ? ([1, 0] as const) : undefined;
      yield* buildStrip(this, rapier, def.route, {
        openFrom: def.guard ? def.route.length - 6 : 0,
        half: def.half,
        crossing: !def.guard,
        startNormal,
      });
    }

    // --- Alpine chalets, clock tower, pier & overlook ramp ------------------
    yield* this.buildChalets(rapier, mountainPlan.chalets);
    this.buildLandmarks(rapier);
    yield;

    // --- Granite boulders ---------------------------------------------------
    const rockMat = new THREE.MeshLambertMaterial({ color: 0x7b8289, flatShading: true });
    const rockGeo = new THREE.DodecahedronGeometry(1);
    for (const { x, z, size } of mountainPlan.rocks) {
      const rock = new THREE.Mesh(rockGeo, rockMat);
      const y = mountainGroundHeight(x, z);
      rock.position.set(x, y + size * 0.12, z);
      rock.rotation.set(x * 0.03, z * 0.04, 0.2);
      rock.scale.set(size, size * 0.72, size * 0.85);
      scene.add(rock);
      world.createCollider(rapier.ColliderDesc.ball(size * 0.72).setTranslation(x, y, z));
      yield;
    }

    // --- Conifer pine forest ------------------------------------------------
    yield* this.buildPines();

    // --- Signs & corridors --------------------------------------------------
    roadSign(this, TOWN_SQUARE.x + 28, mountainGroundHeight(TOWN_SQUARE.x + 28, TOWN_SQUARE.z - 22), TOWN_SQUARE.z - 22, -0.4, "Town Square");
    roadSign(this, 1085, mountainGroundHeight(1085, -4452), -4452, 0.3, "Panorama Ridge");
    roadSign(this, PIER_SPOT.x + 20, mountainGroundHeight(PIER_SPOT.x + 20, PIER_SPOT.z - 14), PIER_SPOT.z - 14, Math.PI, "Lake Highcrest");
    roadSign(this, BELLTOWER.x - 18, mountainGroundHeight(BELLTOWER.x - 18, BELLTOWER.z - 14), BELLTOWER.z - 14, -0.5, "Belltower Overlook");

    yield* buildCorridorColliders(this, rapier, HIGHCREST_TUNNEL_CORRIDOR);
    corridorPortal(this, HIGHCREST_TUNNEL_CORRIDOR, false);
    yield* buildCorridorColliders(this, rapier, PINE_RIDGE_GALLERY_CORRIDOR);
    corridorPortal(this, PINE_RIDGE_GALLERY_CORRIDOR, false);
    const freewayDef = MOUNTAIN_ROADS.find((r) => r.name === "Highcrest Freeway");
    const lakeDef = MOUNTAIN_ROADS.find((r) => r.name === "Lakefront Road");
    this.traffic = new PlaceTraffic(scene, rapier, world, [
      ...(freewayDef ? [{ route: freewayDef.route, count: 6, laneOffset: 3.2, speed: 22 }] : []),
      ...(lakeDef ? [{ route: lakeDef.route, count: 3, laneOffset: 2.6, speed: 15 }] : []),
    ]);
  }

  private *buildChalets(rapier: typeof RAPIER, chalets: readonly Chalet[]): Generator<void> {
    const batch = new Batch();
    const walls = [0xefe5d4, 0xe4d5bc, 0xd8cbb4, 0xeae0cc, 0xd6bfa2];
    const timbers = [0x5e3e2a, 0x4d3323, 0x6b4730];
    const roofs = [0x8b4437, 0x4a5763, 0x734132, 0x3f4c59];

    for (let idx = 0; idx < chalets.length; idx++) {
      const c = chalets[idx];
      const hw = c.w / 2, hd = c.d / 2;
      const cos = Math.cos(c.yaw), sin = Math.sin(c.yaw);
      const cornerHeights = [
        [-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd], [0, 0],
      ].map(([u, v]) => mountainGroundHeight(c.x + u * cos + v * sin, c.z - u * sin + v * cos));
      const ground = Math.max(...cornerHeights);
      const base = Math.min(...cornerHeights) - 6;
      const top = ground + c.h;
      const wallCol = walls[idx % walls.length];
      const timberCol = timbers[idx % timbers.length];
      const roofCol = roofs[idx % roofs.length];
      const pt = (u: number, y: number, v: number): number[] => [
        c.x + u * cos + v * sin,
        y,
        c.z - u * sin + v * cos,
      ];
      const addBox = (bw: number, bd: number, y0: number, y1: number, col: number, topCol = col) => {
        const a = pt(-bw, y0, bd), b = pt(bw, y0, bd), d = pt(bw, y0, -bd), e = pt(-bw, y0, -bd);
        const A = pt(-bw, y1, bd), B = pt(bw, y1, bd), D = pt(bw, y1, -bd), E = pt(-bw, y1, -bd);
        const nF = [sin, 0, cos], nB = [-sin, 0, -cos], nR = [cos, 0, -sin], nL = [-cos, 0, sin];
        batch.quad(a, b, B, A, nF, col);
        batch.quad(d, e, E, D, nB, col);
        batch.quad(b, d, D, B, nR, col);
        batch.quad(e, a, A, E, nL, col);
        batch.quad(A, B, D, E, [0, 1, 0], topCol);
      };

      // Stone plinth extending deep into the hillside so chalets never float.
      addBox(hw + 0.3, hd + 0.3, base, ground + 1.4, 0x86827c);
      // Warm cream alpine plaster lower story.
      addBox(hw, hd, ground + 1.4, ground + c.h * 0.65, wallCol);
      // Warm timber upper alpine story + overhanging balcony ledge.
      addBox(hw + 0.5, hd + 0.5, ground + c.h * 0.62, ground + c.h * 0.7, timberCol);
      addBox(hw, hd, ground + c.h * 0.65, top, timberCol);

      // Warm lit window panes along front & back facades.
      const cols = Math.max(2, Math.floor(c.w / 5.5));
      for (let k = 0; k < cols; k++) {
        const u = -hw + ((k + 0.5) / cols) * c.w;
        for (const side of [-1, 1]) {
          const v = side * (hd + 0.08);
          const n = [side * sin, 0, side * cos];
          for (const wy of [ground + 2.6, ground + c.h * 0.72]) {
            const p0 = pt(u - 0.8, wy, v), p1 = pt(u + 0.8, wy, v);
            const p2 = pt(u + 0.8, wy + 1.6, v), p3 = pt(u - 0.8, wy + 1.6, v);
            if (side > 0) batch.quad(p0, p1, p2, p3, n, 0xffe4a8);
            else batch.quad(p1, p0, p3, p2, n, 0xffe4a8);
          }
        }
      }

      // Pitched alpine gable roof with generous eaves.
      const ridgeH = Math.min(5.2, c.d * 0.42);
      const rw = hw + 1.1, rd = hd + 1.2;
      const fL = pt(-rw, top - 0.1, rd), fR = pt(rw, top - 0.1, rd);
      const bL = pt(-rw, top - 0.1, -rd), bR = pt(rw, top - 0.1, -rd);
      const rL = pt(-rw, top + ridgeH, 0), rR = pt(rw, top + ridgeH, 0);
      batch.quad(fL, fR, rR, rL, [sin * 0.5, 0.85, cos * 0.5], roofCol);
      batch.quad(bR, bL, rL, rR, [-sin * 0.5, 0.85, -cos * 0.5], roofCol);
      // Gable end triangles.
      batch.quad(fR, bR, rR, rR, [cos, 0, -sin], timberCol);
      batch.quad(bL, fL, rL, rL, [-cos, 0, sin], timberCol);

      // Solid physics collider for the chalet.
      this.world.createCollider(
        rapier.ColliderDesc.cuboid(hw, (top - base) / 2, hd)
          .setTranslation(c.x, (top + base) / 2, c.z)
          .setRotation({ x: 0, y: Math.sin(c.yaw / 2), z: 0, w: Math.cos(c.yaw / 2) })
          .setFriction(1),
      );
      if (idx % 6 === 5) yield;
    }
    const facades = new THREE.MeshLambertMaterial({ vertexColors: true });
    facades.defines = LIT_WINDOWS;
    this.scene.add(new THREE.Mesh(batch.build(), facades));
  }

  private buildLandmarks(rapier: typeof RAPIER): void {
    const batch = new Batch();

    // 1. Highcrest Clock Tower at Town Square.
    const ctY = mountainGroundHeight(clockTower.x, clockTower.z);
    batch.box(clockTower.x - 4.2, ctY - 5, clockTower.z - 4.2, clockTower.x + 4.2, ctY + 4, clockTower.z + 4.2, 0x84807a);
    batch.box(clockTower.x - 3.4, ctY + 4, clockTower.z - 3.4, clockTower.x + 3.4, ctY + 19, clockTower.z + 3.4, 0xf2e9d8);
    batch.box(clockTower.x - 3.8, ctY + 19, clockTower.z - 3.8, clockTower.x + 3.8, ctY + 21.2, clockTower.z + 3.8, 0x4f3828);
    // Clock dials on all four faces.
    batch.box(clockTower.x - 1.6, ctY + 14.5, clockTower.z + 3.42, clockTower.x + 1.6, ctY + 17.7, clockTower.z + 3.55, 0xfff8e2);
    batch.box(clockTower.x - 1.6, ctY + 14.5, clockTower.z - 3.55, clockTower.x + 1.6, ctY + 17.7, clockTower.z - 3.42, 0xfff8e2);
    batch.box(clockTower.x + 3.42, ctY + 14.5, clockTower.z - 1.6, clockTower.x + 3.55, ctY + 17.7, clockTower.z + 1.6, 0xfff8e2);
    batch.box(clockTower.x - 3.55, ctY + 14.5, clockTower.z - 1.6, clockTower.x - 3.42, ctY + 17.7, clockTower.z + 1.6, 0xfff8e2);
    // Steep alpine spire.
    const peak = [clockTower.x, ctY + 30.5, clockTower.z];
    const basePts = [
      [clockTower.x - 3.9, ctY + 21.2, clockTower.z + 3.9],
      [clockTower.x + 3.9, ctY + 21.2, clockTower.z + 3.9],
      [clockTower.x + 3.9, ctY + 21.2, clockTower.z - 3.9],
      [clockTower.x - 3.9, ctY + 21.2, clockTower.z - 3.9],
    ];
    for (let i = 0; i < 4; i++) {
      const a = basePts[i], b = basePts[(i + 1) % 4];
      batch.quad(a, b, peak, peak, [0, 0.5, 0], 0x3b4d5a);
    }
    this.world.createCollider(
      rapier.ColliderDesc.cuboid(4.2, 12, 4.2).setTranslation(clockTower.x, ctY + 7, clockTower.z),
    );

    // 2. Lakeside Wooden Pier jutting south into Lake Highcrest from PIER_SPOT.
    const pierX = PIER_SPOT.x;
    const pierZ0 = PIER_SPOT.z + 6;
    const pierZ1 = PIER_SPOT.z + 52;
    const pierY = LAKE.y + 1.8;
    // Gentle timber ramp from Lakefront Road (103 m) down to pier deck (99.8 m).
    batch.quad(
      [pierX - 5.5, PIER_SPOT.y + 0.05, pierZ0],
      [pierX + 5.5, PIER_SPOT.y + 0.05, pierZ0],
      [pierX + 5.5, pierY, pierZ0 + 18],
      [pierX - 5.5, pierY, pierZ0 + 18],
      [0, 1, 0], 0x8c6745,
    );
    const rampHull = rapier.ColliderDesc.convexHull(new Float32Array([
      pierX - 5.5, PIER_SPOT.y + 0.05, pierZ0,
      pierX + 5.5, PIER_SPOT.y + 0.05, pierZ0,
      pierX + 5.5, pierY, pierZ0 + 18,
      pierX - 5.5, pierY, pierZ0 + 18,
      pierX - 5.5, pierY - 3, pierZ0,
      pierX + 5.5, pierY - 3, pierZ0,
      pierX + 5.5, pierY - 3, pierZ0 + 18,
      pierX - 5.5, pierY - 3, pierZ0 + 18,
    ]));
    if (rampHull) this.world.createCollider(rampHull.setFriction(1));

    batch.box(pierX - 5.5, pierY - 0.6, pierZ0 + 18, pierX + 5.5, pierY, pierZ1, 0x8c6745, 0x61442c);
    // Wooden stop bumper at pier end so you can admire the view without rolling straight in.
    batch.box(pierX - 5.5, pierY, pierZ1 - 0.7, pierX + 5.5, pierY + 0.85, pierZ1, 0x5c3e26);
    for (let z = pierZ0 + 22; z <= pierZ1 - 2; z += 10) {
      batch.box(pierX - 5.1, LAKE.y - 6, z - 0.35, pierX - 4.4, pierY - 0.5, z + 0.35, 0x4d3421);
      batch.box(pierX + 4.4, LAKE.y - 6, z - 0.35, pierX + 5.1, pierY - 0.5, z + 0.35, 0x4d3421);
    }
    this.world.createCollider(
      rapier.ColliderDesc.cuboid(5.5, 0.5, (pierZ1 - (pierZ0 + 18)) / 2)
        .setTranslation(pierX, pierY - 0.5, (pierZ0 + 18 + pierZ1) / 2)
        .setFriction(1),
    );
    this.world.createCollider(
      rapier.ColliderDesc.cuboid(5.5, 0.5, 0.4).setTranslation(pierX, pierY + 0.45, pierZ1 - 0.35),
    );

    // 3. Belltower Overlook alpine pavilion & wooden vista kicker ramp.
    const btY = mountainGroundHeight(BELLTOWER.x + 12, BELLTOWER.z + 10);
    batch.box(BELLTOWER.x + 8, btY - 5, BELLTOWER.z + 6, BELLTOWER.x + 16, btY + 12, BELLTOWER.z + 14, 0x7b7872);
    batch.box(BELLTOWER.x + 8.5, btY + 12, BELLTOWER.z + 6.5, BELLTOWER.x + 15.5, btY + 15.5, BELLTOWER.z + 13.5, 0x5f3e29);
    const btPeak = [BELLTOWER.x + 12, btY + 21, BELLTOWER.z + 10];
    const btBase = [
      [BELLTOWER.x + 7.5, btY + 15.5, BELLTOWER.z + 14.5],
      [BELLTOWER.x + 16.5, btY + 15.5, BELLTOWER.z + 14.5],
      [BELLTOWER.x + 16.5, btY + 15.5, BELLTOWER.z + 5.5],
      [BELLTOWER.x + 7.5, btY + 15.5, BELLTOWER.z + 5.5],
    ];
    for (let i = 0; i < 4; i++) batch.quad(btBase[i], btBase[(i + 1) % 4], btPeak, btPeak, [0, 0.5, 0], 0x7c3f31);
    this.world.createCollider(
      rapier.ColliderDesc.cuboid(4, 8, 4).setTranslation(BELLTOWER.x + 12, btY + 5, BELLTOWER.z + 10),
    );

    // Panorama Overlook jump ramp pointing north-west over the upper terrace.
    this.buildOverlookRamp(rapier, batch);

    const facades = new THREE.MeshLambertMaterial({ vertexColors: true });
    facades.defines = LIT_WINDOWS;
    this.scene.add(new THREE.Mesh(batch.build(), facades));
  }

  private buildOverlookRamp(rapier: typeof RAPIER, batch: Batch): void {
    const { x, z, yaw } = overLookJump;
    const baseY = mountainGroundHeight(x, z);
    const width = 9, length = 18, height = 4.2, slices = 6;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const toWorld = (u: number, y: number, along: number) => [
      x + u * cos - along * sin,
      baseY + y,
      z - u * sin - along * cos,
    ];
    for (let i = 0; i < slices; i++) {
      const t0 = i / slices, t1 = (i + 1) / slices;
      const y0 = height * t0 ** 1.65, y1 = height * t1 ** 1.65;
      const a0 = t0 * length, a1 = t1 * length;
      const a = toWorld(-width / 2, y0, a0);
      const b = toWorld(width / 2, y0, a0);
      const c = toWorld(width / 2, y1, a1);
      const d = toWorld(-width / 2, y1, a1);
      const floor = (v: number[]) => [v[0], baseY - 4, v[2]];
      batch.quad(a, b, c, d, [0, 1, 0], i % 2 ? 0xd8a63a : 0x5c4430);
      batch.quad(b, floor(b), floor(c), c, [cos, 0, -sin], 0x6f685f);
      batch.quad(a, d, floor(d), floor(a), [-cos, 0, sin], 0x6f685f);
      if (i === slices - 1) batch.quad(d, c, floor(c), floor(d), [-sin, 0, -cos], 0x6f685f);
      const hull = rapier.ColliderDesc.convexHull(
        new Float32Array([a, b, c, d, floor(a), floor(b), floor(c), floor(d)].flat()),
      );
      if (hull) this.world.createCollider(hull.setFriction(1));
    }
  }

  private *buildPines(): Generator<void> {
    const rand = makeRandom(4177);
    const { x0, x1, z0, z1 } = MOUNTAIN_BOUNDS;
    const trees: { x: number; y: number; z: number; s: number }[] = [];
    for (let k = 0; k < 2800 && trees.length < 620; k++) {
      const x = x0 + 60 + rand() * (x1 - x0 - 120);
      const z = z0 + 60 + rand() * (z1 - z0 - 120);
      if (lakeRadius(x, z) < 1.12) continue;
      const y = mountainGroundHeight(x, z);
      if (y < LAKE.y + 3 || y > 224) continue;
      const road = nearestMountainRoad(x, z);
      if (road.distance < road.half + 8.5) continue;
      if (mountainPlan.chalets.some((c) => Math.hypot(c.x - x, c.z - z) < Math.max(c.w, c.d) * 0.7 + 7)) continue;
      if (Math.hypot(x - TOWN_SQUARE.x, z - TOWN_SQUARE.z) < 42) continue;
      if (Math.hypot(x - BELLTOWER.x, z - BELLTOWER.z) < 34) continue;
      trees.push({ x, y, z, s: 0.85 + rand() * 0.75 });
      if (k % 200 === 0) yield;
    }

    const trunkGeo = new THREE.CylinderGeometry(0.28, 0.45, 3.2, 5).translate(0, 1.4, 0);
    const lowCone = new THREE.ConeGeometry(2.8, 6.2, 6).translate(0, 5.2, 0);
    const topCone = new THREE.ConeGeometry(2.0, 5.4, 6).translate(0, 8.6, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x543a27 });
    const leafMat = new THREE.MeshLambertMaterial({ color: 0x2f5a34 });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
    const lower = new THREE.InstancedMesh(lowCone, leafMat, trees.length);
    const upper = new THREE.InstancedMesh(topCone, leafMat, trees.length);
    const matrix = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const rot = new THREE.Quaternion();
    const color = new THREE.Color();
    const shades = [0x2b5531, 0x346339, 0x24492b, 0x3b6c40];

    trees.forEach((t, i) => {
      pos.set(t.x, t.y - 0.35, t.z);
      scale.setScalar(t.s);
      matrix.compose(pos, rot, scale);
      trunks.setMatrixAt(i, matrix);
      lower.setMatrixAt(i, matrix);
      upper.setMatrixAt(i, matrix);
      color.setHex(shades[i % shades.length]);
      lower.setColorAt(i, color);
      upper.setColorAt(i, color);
    });
    this.scene.add(trunks, lower, upper);
  }

  render(camera: THREE.Camera, seconds = 0): void {
    this.sky.position.copy(camera.position);
    (this.lakeMesh.material as THREE.ShaderMaterial).uniforms.time.value = seconds;
  }

  road(x: number, z: number): RoadSpot {
    const mountain = nearestMountainRoad(x, z);
    if (z > HIGHCREST_TUNNEL_CORRIDOR.endCoord) {
      const tun = corridorRoad(HIGHCREST_TUNNEL_CORRIDOR, x, z);
      if (tun.distance < mountain.distance) return tun;
    }
    if (z > PASS_GALLERY_MOUNTAIN_Z) {
      const gal = corridorRoad(PINE_RIDGE_GALLERY_CORRIDOR, x, z);
      if (gal.distance < mountain.distance) return gal;
    }
    return mountain;
  }

  outside(x: number, z: number): boolean {
    if (z >= HIGHCREST_TUNNEL_CORRIDOR.endCoord - 4 && corridorRoad(HIGHCREST_TUNNEL_CORRIDOR, x, z).distance <= HIGHCREST_TUNNEL_CORRIDOR.half + 8) {
      return false;
    }
    if (z >= PASS_GALLERY_MOUNTAIN_Z - 4 && corridorRoad(PINE_RIDGE_GALLERY_CORRIDOR, x, z).distance <= PINE_RIDGE_GALLERY_CORRIDOR.half + 8) {
      return false;
    }
    const { x0, x1, z0, z1 } = MOUNTAIN_BOUNDS;
    return x < x0 || x > x1 || z < z0 || z > z1;
  }

  isWater(x: number, y: number, z: number): boolean {
    return y < LAKE.y + 0.65 && lakeRadius(x, z) < 1.02 && mountainGroundHeight(x, z) < LAKE.y - 0.3;
  }

  heightAt(x: number, z: number, carY = Infinity): number {
    const road = this.road(x, z);
    if (road.distance <= road.half + 0.35 && carY >= road.y - 1.2) return road.y;
    return mountainGroundHeight(x, z);
  }
}

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function makeLakeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      deep: { value: new THREE.Color(0x286f93) },
      shallow: { value: new THREE.Color(0x5bb2c7) },
      fogColor: { value: new THREE.Color(0xdce8ef) },
      fogNear: { value: HAZE_NEAR },
      fogFar: { value: HAZE_FAR },
    },
    vertexShader: `
      varying vec3 vWorld;
      varying float vFogDepth;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorld = worldPos.xyz;
        vec4 mv = viewMatrix * worldPos;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform float time;
      uniform vec3 deep;
      uniform vec3 shallow;
      uniform vec3 fogColor;
      uniform float fogNear;
      uniform float fogFar;
      varying vec3 vWorld;
      varying float vFogDepth;
      void main() {
        float w1 = sin(vWorld.x * 0.14 + time * 1.4) * cos(vWorld.z * 0.12 - time * 1.1);
        float w2 = sin((vWorld.x + vWorld.z) * 0.24 - time * 1.9);
        float glint = smoothstep(0.55, 0.98, 0.5 + 0.3 * w1 + 0.2 * w2);
        vec3 col = mix(deep, shallow, 0.38 + 0.18 * w1);
        col += vec3(0.32, 0.38, 0.42) * glint * 0.45;
        float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
        gl_FragColor = vec4(mix(col, fogColor, fogFactor), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

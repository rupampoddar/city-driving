import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { Batch } from "../city/geometry";
import { groundHeight } from "./desert-ground";
import { sign } from "./highway";
import type { Place } from "./place";

export function* buildStop(place: Place, rapier: typeof RAPIER, x: number, z: number, town: boolean): Generator<void> {
  const batch = new Batch();
  const box = (cx: number, cz: number, width: number, depth: number, height: number, color: number) => {
    const y = groundHeight(cx, cz) - 0.5;
    batch.box(cx - width / 2, y, cz - depth / 2, cx + width / 2, y + height, cz + depth / 2, color);
    place.world.createCollider(rapier.ColliderDesc.cuboid(width / 2, height / 2, depth / 2)
      .setTranslation(cx, y + height / 2, cz));
    return y + height;
  };
  const shopZ = z - (town ? 34 : 38);
  const roof = box(x - 31, shopZ, 25, 12, 4.6, 0xdbb58c);
  batch.box(x - 44.5, roof - 0.18, shopZ - 6.7, x - 17.5, roof + 0.38, shopZ + 6.7, 0x975044);
  for (let i = 0; i < 3; i++) {
    const wx = x - 40 + i * 7;
    batch.box(wx, roof - 3.5, shopZ + 5.9, wx + 4.2, roof - 1, shopZ + 6.08, 0x35484a);
  }
  sign(place, x - 50, groundHeight(x - 50, shopZ + 11), shopZ + 11, true, town ? "GAS / DINER" : "Rest Stop");

  if (town) {
    const canopyX = x - 30, canopyZ = z - 18;
    const y = groundHeight(canopyX, canopyZ);
    for (const dx of [-8, 8]) {
      box(canopyX + dx, canopyZ, 0.6, 0.6, 4.3, 0xcae0d5);
      box(canopyX + dx / 2, canopyZ, 0.8, 0.65, 1.55, 0xc34f30);
    }
    batch.box(canopyX - 12, y + 3.7, canopyZ - 4, canopyX + 12, y + 4.3, canopyZ + 4, 0xad4839);
    for (const [dx, dz, color] of [[27, 32, 0xd19c66], [58, 29, 0xe4c0a1], [32, -39, 0xb68760]]) {
      const top = box(x + dx, z + dz, 17, 12, 4.2, color);
      batch.box(x + dx - 9, top - 0.15, z + dz - 6.6, x + dx + 9, top + 0.3, z + dz + 6.6, 0x795446);
    }
    const tx = x + 56, tz = z - 59, base = groundHeight(tx, tz);
    for (const dx of [-2, 2]) for (const dz of [-2, 2]) box(tx + dx, tz + dz, 0.45, 0.45, 13, 0x66594c);
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 3.8, 4.8, 10),
      new THREE.MeshLambertMaterial({ color: 0x9abab3, flatShading: true }));
    tank.position.set(tx, base + 14.8, tz);
    place.scene.add(tank);
  } else {
    for (const dx of [0, 9, 18]) box(x + dx, shopZ + 5, 3.5, 1.5, 1.15, 0x865743);
  }
  place.scene.add(new THREE.Mesh(batch.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));
  yield;
}

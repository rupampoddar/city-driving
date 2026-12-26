import RAPIER from "@dimforge/rapier3d-compat";
import { Scene } from "three";
import data from "../city/plan.json";
import { buildingCorners, type MapEdits } from "../city/edits";
import type { Plan } from "./rules";

/**
 * Works out where the game puts its own buildings and trees, for the editor map.
 *
 * It builds the real city, so the two can't disagree. That takes over a second,
 * so it runs in a worker, and once: the city reads the plan while it loads, so
 * every changed plan needs a new worker.
 */
export interface Scenery {
  /** `kept` buildings are landmarks, which a cleared area leaves standing. */
  buildings: { x: number; z: number; corners: (readonly [number, number])[]; kept: boolean }[];
  trees: { x: number; z: number; r: number }[];
}

// The editor hears about errors, but not about promises that fail.
self.onunhandledrejection = ({ reason }) => setTimeout(() => { throw reason; });
self.onmessage = async ({ data: plan }: MessageEvent<Plan>) => {
  // The shadow maps are drawn on a canvas, which a worker has to make itself.
  Object.assign(globalThis, { document: { createElement: () => new OffscreenCanvas(1, 1) } });
  // Nothing cleared and nothing added: the editor draws those itself.
  const none: MapEdits = { BUILDINGS: [], TREES: [], CLEARINGS: [], TRACKS: [] };
  Object.assign(data, plan, none);
  await RAPIER.init();
  const { City } = await import("../city/city");
  const { NORTH_TOWERS, towerAt } = await import("../city/towers");
  const city = new City(new Scene(), RAPIER, new RAPIER.World({ x: 0, y: -9.81, z: 0 }));
  const scenery: Scenery = {
    buildings: [
      ...city.footprints.map((f) => {
        const x = (f.x0 + f.x1) / 2;
        const z = (f.z0 + f.z1) / 2;
        return { x, z, corners: buildingCorners(x, z, f.x1 - f.x0, f.z1 - f.z0, 0), kept: !!towerAt(x, z) };
      }),
      ...city.country.outlines.map((outline) => {
        const x = (outline[0][0] + outline[2][0]) / 2;
        const z = (outline[0][1] + outline[2][1]) / 2;
        return { x, z, corners: [...outline], kept: NORTH_TOWERS.some((t) => Math.hypot(t.x - x, t.z - z) < 1) };
      }),
    ],
    trees: city.trees.map(({ x, z, scale }) => ({ x, z, r: 2.1 * scale })),
  };
  self.postMessage(scenery);
};

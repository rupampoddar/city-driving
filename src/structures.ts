/**
 * Reserved for future track decorations (curbs, barriers, grandstands).
 * Empty for now — the F1 circuit is just cones on the pad.
 */

import type * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";

export function buildStructures(
  _scene: THREE.Scene,
  _rapier: typeof RAPIER,
  _world: RAPIER.World,
): void {
  // intentionally empty
}
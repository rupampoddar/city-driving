import { bowl, desertMarkers, jumpMesas, oval, salt, townRoad, type Mesa, type SaltSize } from "./desert-features";
import type { Route } from "./route";

export function paintDesert(
  ctx: CanvasRenderingContext2D,
  mesas: readonly Mesa[],
  selected?: Mesa,
  saltSize: SaltSize = salt,
): void {
  ctx.fillStyle = "#eadfd1";
  ctx.beginPath();
  ctx.roundRect(salt.x - saltSize.rx, salt.z - saltSize.rz, saltSize.rx * 2, saltSize.rz * 2, 115);
  ctx.fill();
  for (const mesa of [...mesas, ...jumpMesas]) {
    ctx.fillStyle = mesa === selected ? "#60e6d4" : "#854c3d";
    ctx.beginPath();
    ctx.roundRect(mesa.x - mesa.size, mesa.z - mesa.size * 0.78, mesa.size * 2, mesa.size * 1.56, mesa.size * 0.64);
    ctx.fill();
  }
  const path = (route: Route, width: number) => {
    ctx.beginPath();
    for (const { x, z } of route) ctx.lineTo(x, z);
    ctx.lineWidth = width;
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#44424a";
    ctx.stroke();
  };
  path(townRoad, 14);
  path(oval, bowl.half * 2);
  ctx.fillStyle = "#754e41";
  for (const p of desertMarkers) ctx.fillRect(p.x - 6, p.z - 6, 12, 12);
}

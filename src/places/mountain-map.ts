import {
  LAKE,
  MOUNTAIN_ROADS,
  PEAKS,
  mountainMarkers,
  type Chalet,
} from "./mountain-features";
import type { Route } from "./route";

export function paintMountain(
  ctx: CanvasRenderingContext2D,
  chalets: readonly Chalet[],
  selected?: Chalet,
): void {
  // Subtle elevation bands for peaks so the mountain relief reads on the map.
  for (const peak of PEAKS) {
    ctx.fillStyle = "rgba(110, 122, 128, 0.35)";
    ctx.beginPath();
    ctx.ellipse(peak.x, peak.z, peak.rx * 0.85, peak.rz * 0.85, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(232, 240, 246, 0.58)";
    ctx.beginPath();
    ctx.ellipse(peak.x, peak.z, peak.rx * 0.42, peak.rz * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Lake Highcrest.
  ctx.fillStyle = "#3f8fb2";
  ctx.beginPath();
  ctx.ellipse(LAKE.x, LAKE.z, LAKE.rx, LAKE.rz, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#88b6c2";
  ctx.lineWidth = 8;
  ctx.stroke();

  // Mountain town roads and routes.
  const drawRoad = (route: Route, width: number, color: string) => {
    ctx.beginPath();
    for (const { x, z } of route) ctx.lineTo(x, z);
    ctx.lineWidth = width;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  for (const road of MOUNTAIN_ROADS) {
    drawRoad(road.route, road.half * 2, road.name === "Highcrest Freeway" ? "#c9cfd0" : "#aab2b6");
  }

  // Alpine chalets.
  for (const c of chalets) {
    ctx.save();
    ctx.translate(c.x, c.z);
    ctx.rotate(c.yaw);
    ctx.fillStyle = c === selected ? "#60e6d4" : "#8b4b3b";
    ctx.fillRect(-c.w / 2, -c.d / 2, c.w, c.d);
    ctx.restore();
  }

  // Landmark pins.
  ctx.fillStyle = "#e6f0f4";
  for (const marker of mountainMarkers) {
    if (marker.name === "Lake Highcrest") continue;
    ctx.fillRect(marker.x - 5, marker.z - 5, 10, 10);
  }
}

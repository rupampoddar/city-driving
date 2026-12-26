import { enablePlaceSwitch } from "./place-select";
import { paintMountain } from "../places/mountain-map";
import type { AlpineRock, Chalet, MountainPlan } from "../places/mountain-features";
import { validAlpineRock, validChalet } from "./mountain-rules";
import { CITY_NAME, MOUNTAIN_BOUNDS, highcrestTunnel, pineRidgeGallery, type Route } from "../places/route";

const find = (id: string) => document.getElementById(id)!;
const canvas = document.querySelector("canvas")!;
const side = document.querySelector("aside")!;
const ctx = canvas.getContext("2d")!;
const endpoint = "/__map?place=mountain";
const status = find("status");
const response = await fetch(endpoint);
if (!response.ok) throw new Error((status.textContent = await response.text()));
const { plan, version: loadedVersion }: { plan: MountainPlan; version: string } = await response.json();
const snapshot = () => JSON.stringify(plan);
let saved = snapshot(), version = loadedVersion, busy = false;
let tool: "select" | "chalet" | "rock" | "from" = "select";
let selected: Chalet | AlpineRock | undefined;
let zoom = 1, w = 0, h = 0, cx = 0, cz = 0;
const { x0, x1, z0, z1 } = MOUNTAIN_BOUNDS;
const screen = (x: number, z: number): [number, number] => [(x - cx) * zoom + w / 2, (z - cz) * zoom + h / 2];

function line(route: Route, color: string): void {
  ctx.beginPath();
  for (const p of route) ctx.lineTo(...screen(p.x, p.z));
  ctx.lineWidth = Math.max(3, 14 * zoom);
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.stroke();
}

function paint(): void {
  ctx.fillStyle = "#4e6d45";
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2 - cx * zoom, h / 2 - cz * zoom);
  ctx.scale(zoom, zoom);
  paintMountain(ctx, plan.chalets, selected && "w" in selected ? selected : undefined);
  ctx.restore();
  line(highcrestTunnel.slice(38), "#418e7c");
  line(pineRidgeGallery.slice(19), "#418e7c");
  ctx.font = "600 13px system-ui";
  ctx.fillStyle = "#fff";
  const [fx, fz] = screen(highcrestTunnel[highcrestTunnel.length - 1].x, highcrestTunnel[highcrestTunnel.length - 1].z);
  ctx.fillText(`To ${CITY_NAME.toLowerCase()} (Freeway)`, fx - 40, fz - 12);
  const [gx, gz] = screen(pineRidgeGallery[pineRidgeGallery.length - 1].x, pineRidgeGallery[pineRidgeGallery.length - 1].z);
  ctx.fillText(`To ${CITY_NAME.toLowerCase()} (Pass)`, gx - 20, gz - 12);
  for (const rock of plan.rocks) {
    ctx.beginPath();
    ctx.arc(...screen(rock.x, rock.z), Math.max(4, rock.size * zoom), 0, Math.PI * 2);
    ctx.fillStyle = rock === selected ? "#60e6d4" : "#6c747c";
    ctx.fill();
  }
  find("scale").textContent = `${Math.round(100 / zoom)} m`;
  find("count").textContent = `${plan.chalets.length} chalets · ${plan.rocks.length} boulders`;
}

function fit(): void {
  cx = (x0 + x1) / 2;
  cz = (z0 + z1) / 2;
  zoom = Math.min(w / (x1 - x0 + 120), h / (z1 - z0 + 120));
  paint();
}

function choose(mode: typeof tool): void {
  tool = mode;
  find("hint").textContent = mode === "chalet" ? "Click to place a chalet" :
    mode === "rock" ? "Click to place a boulder" :
    mode === "from" ? "Click to save and drive" : "Click a chalet or boulder";
  for (const [id, value] of [["mountain-select", "select"], ["chalet", "chalet"], ["mountain-rock", "rock"], ["mountain-from", "from"]]) {
    find(id).classList.toggle("active", value === mode);
  }
}

function refresh(): void {
  status.textContent = busy ? "Saving…" : snapshot() !== saved ? "Unsaved changes" : "Saved";
  for (const id of ["save", "drive"]) (find(id) as HTMLButtonElement).disabled = busy;
  side.replaceChildren();
  if (selected && "w" in selected) {
    edit("Chalet", selected, [["x", "East"], ["z", "South"], ["w", "Width"], ["d", "Depth"], ["h", "Height"], ["yaw", "Angle (rad)"]],
      validChalet, "Keep chalets clear of roads and Lake Highcrest.", plan.chalets);
  } else if (selected) {
    edit("Boulder", selected, [["x", "East"], ["z", "South"], ["size", "Size"]],
      validAlpineRock, "Keep boulders clear of roads and the lake.", plan.rocks);
  }
  paint();
}

function edit<T extends object>(
  name: string, feature: T, fields: [keyof T, string][],
  valid: (value: T) => boolean, error: string, collection: T[],
): void {
  const title = document.createElement("h3");
  title.textContent = name;
  side.append(title);
  for (const [key, caption] of fields) {
    const label = document.createElement("label");
    const field = document.createElement("input");
    field.type = "number";
    field.step = key === "yaw" ? "0.1" : "1";
    field.value = String(feature[key]);
    field.onchange = () => {
      const next = { ...feature, [key]: field.valueAsNumber };
      if (valid(next)) {
        Object.assign(feature, next);
        refresh();
      } else {
        field.value = String(feature[key]);
        status.textContent = error;
      }
    };
    label.append(caption, field);
    side.append(label);
  }
  const remove = document.createElement("button");
  remove.className = "delete";
  remove.textContent = "Remove " + name.toLowerCase();
  remove.onclick = () => {
    collection.splice(collection.indexOf(feature), 1);
    selected = undefined;
    refresh();
  };
  side.append(remove);
}

async function save(drive?: [number, number]): Promise<void> {
  if (busy) return;
  const tab = drive ? window.open("", "city-drive") : null;
  const sent = snapshot();
  busy = true;
  refresh();
  try {
    const result = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan: JSON.parse(sent), version }),
    });
    if (!result.ok) throw new Error(await result.text());
    version = await result.text();
    saved = sent;
    busy = false;
    refresh();
    if (tab && drive) {
      tab.location.href = "/?place=mountain&drive=" + drive.join(",");
      tab.focus();
    } else if (drive) status.textContent = "Allow pop-ups to drive";
  } catch (error) {
    busy = false;
    refresh();
    status.textContent = String(error);
  }
}

canvas.onclick = (event) => {
  const x = Math.round(cx + (event.offsetX - w / 2) / zoom);
  const z = Math.round(cz + (event.offsetY - h / 2) / zoom);
  if (tool === "from") {
    void save([x, z]);
    return;
  }
  if (tool === "chalet") {
    const chalet: Chalet = { x, z, w: 18, d: 12, h: 9, yaw: 0 };
    if (plan.chalets.length >= 120 || !validChalet(chalet)) {
      status.textContent = "Keep chalets clear of roads and Lake Highcrest.";
      return;
    }
    plan.chalets.push(chalet);
    selected = chalet;
    choose("select");
  } else if (tool === "rock") {
    const rock: AlpineRock = { x, z, size: 12 };
    if (plan.rocks.length >= 120 || !validAlpineRock(rock)) {
      status.textContent = "Keep boulders clear of roads and the lake.";
      return;
    }
    plan.rocks.push(rock);
    selected = rock;
    choose("select");
  } else {
    selected = plan.chalets.find((c) => Math.hypot(c.x - x, c.z - z) < Math.max(c.w, c.d) * 0.7) ??
      plan.rocks.find((r) => Math.hypot(r.x - x, r.z - z) * zoom < Math.max(8, r.size * zoom));
  }
  refresh();
};

canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  const old = zoom;
  zoom = Math.max(0.06, Math.min(4, zoom * Math.exp(-event.deltaY / 500)));
  cx += (event.offsetX - w / 2) * (1 / old - 1 / zoom);
  cz += (event.offsetY - h / 2) * (1 / old - 1 / zoom);
  paint();
}, { passive: false });

find("save").onclick = () => void save();
find("drive").onclick = () => void save([cx, cz]);
find("mountain-select").onclick = () => choose("select");
find("chalet").onclick = () => choose("chalet");
find("mountain-rock").onclick = () => choose("rock");
find("mountain-from").onclick = () => choose("from");
find("mountain-fit").onclick = fit;
enablePlaceSwitch(() => snapshot() !== saved, () => busy);
window.onbeforeunload = (event) => {
  if (snapshot() !== saved) event.preventDefault();
};
new ResizeObserver(() => {
  const first = !w;
  w = canvas.clientWidth;
  h = canvas.clientHeight;
  canvas.width = w * devicePixelRatio;
  canvas.height = h * devicePixelRatio;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  if (first) fit();
  else paint();
}).observe(canvas);
choose("select");
refresh();

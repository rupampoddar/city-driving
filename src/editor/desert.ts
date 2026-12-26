import { enablePlaceSwitch } from "./place-select";
import { validRock } from "./desert-rules";
import { CITY_NAME, DESERT_BOUNDS, desertHighway, tunnel, type DesertPlan, type Route } from "../places/route";

const find = (id: string) => document.getElementById(id)!;
const canvas = document.querySelector("canvas")!;
const side = document.querySelector("aside")!;
const ctx = canvas.getContext("2d")!;
const endpoint = "/__map?place=desert";
const status = find("status");
const response = await fetch(endpoint);
if (!response.ok) throw new Error((status.textContent = await response.text()));
const { plan, version: loadedVersion }: { plan: DesertPlan; version: string } = await response.json();
const snapshot = () => JSON.stringify(plan);
let saved = snapshot(), version = loadedVersion, busy = false;
let tool: "select" | "rock" | "from" = "select";
let selected: DesertPlan["rocks"][number] | undefined;
let zoom = 1, w = 0, h = 0, cx = 0, cz = 0;
const { x0, x1, z0, z1 } = DESERT_BOUNDS;
const screen = (x: number, z: number): [number, number] => [(x - cx) * zoom + w / 2, (z - cz) * zoom + h / 2];

function line(route: Route, color: string): void {
  ctx.beginPath();
  for (const p of route) ctx.lineTo(...screen(p.x, p.z));
  ctx.lineWidth = Math.max(3, 16 * zoom);
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.stroke();
}

function paint(): void {
  ctx.fillStyle = "#9d7d62";
  ctx.fillRect(0, 0, w, h);
  line(tunnel.slice(37), "#418e7c");
  line(desertHighway, "#353840");
  const [tx, tz] = screen(tunnel[tunnel.length - 1].x, tunnel[tunnel.length - 1].z);
  ctx.font = "600 14px system-ui";
  ctx.fillStyle = "#fff";
  ctx.fillText("To " + CITY_NAME.toLowerCase(), tx + 4, tz - 12);
  for (const rock of plan.rocks) {
    ctx.beginPath();
    ctx.arc(...screen(rock.x, rock.z), Math.max(4, rock.size * zoom), 0, Math.PI * 2);
    ctx.fillStyle = rock === selected ? "#60e6d4" : "#5a382c";
    ctx.fill();
  }
  find("scale").textContent = `${Math.round(100 / zoom)} m`;
  find("count").textContent = `${plan.rocks.length} rocks`;
}

function fit(): void {
  cx = (x0 + x1) / 2;
  cz = (z0 + z1) / 2;
  zoom = Math.min(w / (x1 - x0 + 100), h / (z1 - z0 + 100));
  paint();
}

function choose(mode: typeof tool): void {
  tool = mode;
  find("hint").textContent = mode === "rock" ? "Click to place a rock" :
    mode === "from" ? "Click to save and drive" : "Click a rock to edit it";
  for (const [id, value] of [["desert-select", "select"], ["rock", "rock"], ["desert-from", "from"]]) {
    find(id).classList.toggle("active", value === mode);
  }
}

function refresh(): void {
  status.textContent = busy ? "Saving…" : snapshot() !== saved ? "Unsaved changes" : "Saved";
  for (const id of ["save", "drive"]) (find(id) as HTMLButtonElement).disabled = busy;
  side.replaceChildren();
  if (selected) {
    const rock = selected;
    const title = document.createElement("h3");
    title.textContent = "Rock";
    side.append(title);
    for (const [key, name] of [["x", "East"], ["z", "South"], ["size", "Size"]] as const) {
      const label = document.createElement("label");
      const field = document.createElement("input");
      field.type = "number";
      field.value = String(rock[key]);
      field.onchange = () => {
        const next = { ...rock, [key]: field.valueAsNumber };
        if (validRock(next)) {
          Object.assign(rock, next);
          refresh();
        } else {
          field.value = String(rock[key]);
          status.textContent = "Keep rocks on the sand and clear of the road.";
        }
      };
      label.append(name, field);
      side.append(label);
    }
    const remove = document.createElement("button");
    remove.className = "delete";
    remove.textContent = "Remove rock";
    remove.onclick = () => {
      plan.rocks.splice(plan.rocks.indexOf(rock), 1);
      selected = undefined;
      refresh();
    };
    side.append(remove);
  }
  paint();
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
      tab.location.href = "/?place=desert&drive=" + drive.join(",");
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
  if (tool === "rock") {
    const rock = { x, z, size: 8 };
    if (plan.rocks.length >= 160 || !validRock(rock)) {
      status.textContent = "Keep rocks on the sand and clear of the road.";
      return;
    }
    plan.rocks.push(rock);
    selected = rock;
    choose("select");
  } else {
    selected = plan.rocks.find((rock) => Math.hypot(rock.x - x, rock.z - z) * zoom < Math.max(8, rock.size * zoom));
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
find("desert-select").onclick = () => choose("select");
find("rock").onclick = () => choose("rock");
find("desert-from").onclick = () => choose("from");
find("desert-fit").onclick = fit;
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

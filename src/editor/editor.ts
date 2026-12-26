import { enablePlaceSwitch } from "./place-select";
import {
  geometry,
  closest,
  problems,
  xy,
  attach,
  pair,
  type P,
  type Line,
} from "./geometry";
import {
  distance,
  inMap,
  locked,
  limits,
  tunnelPoint,
  type Route,
  type Plan,
  type Axis,
} from "./rules";
import { TUNNEL, RIVER, type RoadKind } from "../city/plan";
import {
  BUILDING_LOOKS, EDIT_LIMITS, MAX_CHECKPOINTS, buildingCorners, cleared, insideBuilding,
  type PlacedBuilding, type PlantedTree, type Clearing, type Track,
} from "../city/edits";
import type { Scenery } from "./scenery";

const ROAD_NAMES: Record<RoadKind, string> = { highway: "Highway", street: "Street", dirt: "Dirt track" };
const ROAD_WIDTHS: Record<RoadKind, number> = { highway: 14, street: 7.5, dirt: 5 };
const TOOLS = ["select", "from", "building", "tree", "brush", "erase", "clear", "tracks"] as const;
type Tool = typeof TOOLS[number] | "draw" | "start-track" | "checkpoint";

const $ = (id: string) => document.getElementById(id)!;
const canvas = document.querySelector("canvas")!,
  ctx = canvas.getContext("2d")!;
const side = document.querySelector("aside")!;
const response = await fetch("/__map?place=city");
if (!response.ok)
  throw new Error(($("status").textContent = await response.text()));
let { plan: m, version }: { plan: Plan; version: string } =
  await response.json();
const snapshot = () => JSON.stringify(m);
let saved = snapshot(),
  g = geometry(m);
const base = geometry(structuredClone(m)),
  undo: string[] = [],
  redo: string[] = [];
type Site = { x: number; z: number };
type Selection = {
  title: string;
  road?: Route;
  point?: P;
  site?: Site;
  building?: PlacedBuilding;
  tree?: PlantedTree;
  clearing?: Clearing;
  track?: Track;
  marker?: number;
  district?: Plan["GRID_DISTRICTS"][number];
  axis?: Axis;
  index?: number;
  reason?: string;
};
let sel: Selection | undefined,
  tool: Tool = "select",
  drawing: Route | undefined,
  blocked = false,
  busy = false;
let roadKind: RoadKind = "street",
  brushRadius = 18,
  brushPoint: P | undefined,
  brushLast: P | undefined,
  areaStart: P | undefined,
  areaPreview: Clearing | undefined;
let zoom = 1,
  cx = 0,
  cz = 0,
  w = 0,
  h = 0;
let drag: ((p: P) => void) | undefined,
  preview: P | undefined,
  snap: P | undefined;
const tracks = () => m.TRACKS ?? [];
const trackPoints = (track: Track) => [track.start, ...track.checkpoints];
const place = (p: P) => pair(p.map(Math.round));
const trackRoad = (p: P) => {
  const tolerance = Math.min(20, 10 / zoom);
  const hit = closest(p, g.lines, 24 + tolerance);
  if (hit && hit.d <= hit.line.width / 2 + tolerance && inMap(hit.p)) return place(hit.p);
};
const areaBetween = (a: P, b: P): Clearing => ({
  x0: Math.round(Math.max(-1075, Math.min(a[0], b[0]))),
  z0: Math.round(Math.max(-1507, Math.min(a[1], b[1]))),
  x1: Math.round(Math.min(1480, Math.max(a[0], b[0]))),
  z1: Math.round(Math.min(1280, Math.max(a[1], b[1]))),
});
const areaCentre = (a: Clearing) => [(a.x0 + a.x1) / 2, (a.z0 + a.z1) / 2];
function nearAreaBorder(a: Clearing, [x, z]: P) {
  const [cx, cz] = areaCentre(a);
  const edge = Math.max(
    Math.abs(x - cx) - (a.x1 - a.x0) / 2,
    Math.abs(z - cz) - (a.z1 - a.z0) / 2,
  );
  return Math.abs(edge) * zoom < 5;
}
const districts = () => [...m.GRID_DISTRICTS, ...m.OUTER_DISTRICTS];
const sites = (): Selection[] => [
  { title: "King's Circle", site: m.CIRCLE },
  { title: "Lighthouse", site: m.LIGHTHOUSE },
  ...m.TOWER_SITES.map((site) => ({ title: "Tower", site })),
  ...m.REPAIR_PLOTS.map((site) => ({ title: "Repair plot", site })),
];
const screen = ([x, z]: P) =>
  [(x - cx) * zoom + w / 2, (z - cz) * zoom + h / 2] as const;
const world = (e: MouseEvent) => {
  const rect = canvas.getBoundingClientRect();
  return [
    (e.clientX - rect.left - w / 2) / zoom + cx,
    (e.clientY - rect.top - h / 2) / zoom + cz,
  ];
};
const fit = () => {
  cx = 200;
  cz = -200;
  zoom = Math.min(w / 2700, h / 2670);
  paint();
};
const focusAt = ([x, z]: P) => {
  cx = x;
  cz = z;
  zoom = Math.max(zoom, 1.4);
  paint();
};
const selected = (l: Line) =>
  l.route
    ? l.route === sel?.road
    : !!sel?.axis && m[sel.axis][sel.index!] === l.street;
const mint = "#47f0d0";
function path(points: P[]) {
  ctx.beginPath();
  for (const p of points) ctx.lineTo(...screen(p));
}
function stroke(points: P[], color: string, size: number) {
  path(points);
  ctx.strokeStyle = color;
  ctx.lineWidth = size;
  ctx.stroke();
}
function dot(p: P, color: string, size = 4) {
  ctx.beginPath();
  ctx.arc(...screen(p), size, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = "#0a1926";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}
function paintArea(a: Clearing, active: boolean) {
  const [x, y] = screen([a.x0, a.z0]);
  const width = (a.x1 - a.x0) * zoom;
  const height = (a.z1 - a.z0) * zoom;
  ctx.fillStyle = "#e4bd7a26";
  ctx.fillRect(x, y, width, height);
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = active ? mint : "#e4bd7a";
  ctx.lineWidth = active ? 2 : 1;
  ctx.strokeRect(x, y, width, height);
  ctx.setLineDash([]);
}

// --- The game's own buildings and trees -------------------------------------

let scenery: Scenery | undefined,
  sceneryPaths: { standing: Path2D; gone: Path2D; trees: Path2D } | undefined,
  sceneryWorker: Worker | undefined,
  sceneryTimer = 0,
  sceneryFor = "",
  sceneryFailed = false;

/** Only the roads, coast and landmarks move the game's scenery. */
function sceneryKey() {
  const { BUILDINGS, TREES, CLEARINGS, TRACKS, ...rest } = m;
  return JSON.stringify(rest);
}

/** Works the scenery out again shortly after a change that could move it. */
function updateScenery() {
  if (blocked || drag) return;
  const key = sceneryKey();
  if (key === sceneryFor) return;
  sceneryFor = key;
  sceneryWorker?.terminate();
  clearTimeout(sceneryTimer);
  sceneryTimer = window.setTimeout(() => {
    const worker = new Worker(new URL("./scenery.ts", import.meta.url), { type: "module" });
    sceneryWorker = worker;
    const done = (result?: Scenery) => {
      worker.terminate();
      if (worker !== sceneryWorker) return;
      if (result) scenery = result;
      sceneryFailed = !result;
      sortScenery();
      showHint();
      paint();
    };
    worker.onmessage = (e: MessageEvent<Scenery>) => done(e.data);
    worker.onerror = () => done();
    worker.postMessage(JSON.parse(key));
  }, scenery ? 500 : 0);
}

function trace(path: Path2D, corners: readonly (readonly [number, number])[]) {
  corners.forEach(([x, z], i) => (i ? path.lineTo(x, z) : path.moveTo(x, z)));
  path.closePath();
}

function sortScenery() {
  if (!scenery) return;
  const areas = m.CLEARINGS ?? [];
  const standing = new Path2D(), gone = new Path2D(), trees = new Path2D();
  for (const b of scenery.buildings)
    trace(!b.kept && cleared(areas, b.x, b.z) ? gone : standing, b.corners);
  for (const { x, z, r } of scenery.trees) {
    if (cleared(areas, x, z)) continue;
    trees.moveTo(x + r, z);
    trees.arc(x, z, r, 0, Math.PI * 2);
  }
  sceneryPaths = { standing, gone, trees };
}

function paintScenery() {
  if (!scenery || !sceneryPaths) return;
  ctx.save();
  ctx.translate(w / 2 - cx * zoom, h / 2 - cz * zoom);
  ctx.scale(zoom, zoom);
  ctx.fillStyle = "#3f6b55";
  ctx.fill(sceneryPaths.trees);
  ctx.fillStyle = "#4b627a";
  ctx.fill(sceneryPaths.standing);
  ctx.strokeStyle = "#7d8792";
  ctx.lineWidth = 1 / zoom;
  ctx.stroke(sceneryPaths.gone);
  if (areaPreview) {
    // What letting go would hide.
    const going = new Path2D();
    for (const b of scenery.buildings)
      if (!b.kept && cleared([areaPreview], b.x, b.z)) trace(going, b.corners);
    for (const { x, z, r } of scenery.trees) {
      if (!cleared([areaPreview], x, z)) continue;
      going.moveTo(x + r, z);
      going.arc(x, z, r, 0, Math.PI * 2);
    }
    ctx.fillStyle = "#e4bd7a";
    ctx.fill(going);
  }
  ctx.restore();
}

function paint() {
  ctx.fillStyle = "#10283e";
  ctx.fillRect(0, 0, w, h);
  path(g.coast);
  ctx.fillStyle = "#223444";
  ctx.fill();
  ctx.fillStyle = "#10283e";
  ctx.fillRect(
    ...screen([-552, RIVER.z0]),
    4000 * zoom,
    (RIVER.z1 - RIVER.z0) * zoom,
  );
  paintScenery();
  ctx.lineJoin = ctx.lineCap = "round";
  const colors: Record<string, string> = {
    street: "#bccddc",
    dirt: "#c78d64",
    highway: "#ffbe59",
  };
  for (const l of g.lines)
    stroke(l.points, "#132434", Math.max(2, l.width * zoom + 2));
  for (const l of g.lines)
    stroke(
      l.points,
      colors[l.route?.kind ?? (l.street ? "street" : "dirt")],
      Math.max(1.4, l.width * zoom),
    );
  for (const l of g.lines)
    if (selected(l)) stroke(l.points, mint, Math.max(4, l.width * zoom));
  stroke(
    [
      [TUNNEL.x0, TUNNEL.z],
      [TUNNEL.x1, TUNNEL.z],
    ],
    "#696177",
    Math.max(5, 26 * zoom),
  );
  for (const area of m.CLEARINGS ?? [])
    dot(areaCentre(area), area === sel?.clearing ? mint : "#e4bd7a");
  for (const b of m.BUILDINGS ?? []) {
    path(buildingCorners(b.x, b.z, b.w, b.d, b.turn * Math.PI / 180));
    ctx.closePath();
    ctx.fillStyle = "#bf9d83";
    ctx.fill();
    ctx.strokeStyle = b === sel?.building ? mint : "#e1c2a9";
    ctx.lineWidth = b === sel?.building ? 2 : 1;
    ctx.stroke();
  }
  for (const t of m.TREES ?? []) dot(xy(t), t === sel?.tree ? mint : "#92c47c", Math.max(2.5, 2 * t.scale * zoom));
  for (const area of m.CLEARINGS ?? []) paintArea(area, area === sel?.clearing);
  if (areaPreview) paintArea(areaPreview, true);
  if (brushPoint && (tool === "brush" || tool === "erase")) {
    ctx.beginPath();
    ctx.arc(...screen(brushPoint), brushRadius * zoom, 0, 2 * Math.PI);
    ctx.strokeStyle = tool === "erase" ? "#ffaba8" : mint;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  for (const p of m.COAST_POINTS)
    dot(p, p === sel?.point ? mint : "#66b8de", 3.5);
  for (const { site } of sites())
    if (site) dot(xy(site), site === sel?.site ? mint : "#ceabff", 5);
  if (tool === "draw" || drag) for (const n of g.nodes) dot(n, "#91e3da", 3);
  for (const r of m.ROUTES)
    if (r === sel?.road || zoom > 0.65)
      for (const p of r.points)
        dot(
          p,
          p === sel?.point ? mint : r === sel?.road ? "white" : "#7e9bb5",
          r === sel?.road ? 5 : 3,
        );
  for (const track of tracks()) {
    const points = trackPoints(track);
    const selected = sel?.track === track;
    if (selected) {
      ctx.setLineDash([4, 5]);
      stroke(track.lap ? [...points, track.start] : points, "#ffd28a", 2);
      ctx.setLineDash([]);
    }
    points.forEach((p, i) => {
      if (i && !selected && tool !== "tracks") return;
      dot(p, selected && sel?.marker === i ? mint : i ? "#ffe3ae" : "#ffb020", selected ? 8 : 5);
      if (selected) {
        ctx.font = "600 10px system-ui";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#162331";
        ctx.fillText(i ? String(i) : "S", ...screen(p));
      }
    });
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "600 12px system-ui";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#102032";
  ctx.fillStyle = "white";
  for (const d of districts()) {
    const [x, y] = screen(d.label);
    if (
      zoom < 0.36 &&
      districts().some(
        (o) =>
          o !== d &&
          o.label[1] < d.label[1] &&
          Math.abs(o.label[1] - d.label[1]) * zoom < 14 &&
          Math.abs(o.label[0] - d.label[0]) * zoom < 85,
      )
    )
      continue;
    ctx.fillStyle = d === sel?.district ? mint : "#f4f8ff";
    ctx.strokeText(d.name, x, y);
    ctx.fillText(d.name, x, y);
  }
  if (drawing && preview) stroke([drawing.points.at(-1)!, preview], mint, 3);
  if (snap) {
    const [x, y] = screen(snap);
    ctx.beginPath();
    ctx.arc(x, y, 11, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = mint;
    ctx.stroke();
    ctx.fillStyle = "#06282b";
    ctx.fillRect(x - 30, y - 39, 60, 21);
    ctx.fillStyle = mint;
    ctx.fillText(tool === "draw" || tool === "select" ? "Join" : "Road", x, y - 29);
  }
  $("scale").textContent = Math.round(zoom * 100) + "%";
}
function showHint() {
  const hint =
    tool === "draw"
      ? "Click to draw · Enter to finish"
      : tool === "from"
        ? "Click to save and drive"
        : tool === "checkpoint" || tool === "start-track"
          ? "Click a road"
          : "Scroll to zoom · Drag to pan";
  const note = sceneryFailed
    ? "Couldn't show the game's own buildings"
    : scenery ? "" : "Adding the game's buildings…";
  $("hint").textContent = [hint, note].filter(Boolean).join(" · ");
}
function refresh() {
  g = geometry(m);
  sortScenery();
  paint();
  side.replaceChildren();
  const add = (tag: string, value: string) => {
    const e = document.createElement(tag);
    e.textContent = value;
    side.append(e);
    return e;
  };
  const action = (label: string, fn: () => void, className = "") => {
    const button = add("button", label) as HTMLButtonElement;
    button.onclick = fn;
    button.className = className;
    return button;
  };
  function field(
    label: string,
    value: string | number,
    set: (v: string) => void,
    min = 0,
    max = 60,
    choices?: Record<string, string>,
  ) {
    const el = choices ? document.createElement("select") : document.createElement("input");
    if (el instanceof HTMLSelectElement)
      for (const [value, title] of Object.entries(choices!))
        el.add(new Option(title, value));
    else if (typeof value === "number") {
      el.type = "number";
      el.min = String(min);
      el.max = String(max);
      el.step = "0.5";
    } else el.maxLength = 80;
    el.value = String(value);
    add("label", label).append(el);
    el.onchange = () => change(() => {
      if (typeof value !== "number") set(el.value.trim());
      else if (el instanceof HTMLInputElement && Number.isFinite(el.valueAsNumber)) set(String(Math.max(min, Math.min(max, el.valueAsNumber))));
    });
  }
  const guides: Partial<Record<Tool, [string, string]>> = {
    from: ["Pick a starting spot", "Click anywhere to save and start on the closest road."],
    draw: [`Draw a ${ROAD_NAMES[roadKind].toLowerCase()}`, "Click to place points. A green ring marks a join. Press Enter to finish."],
    building: ["Place a building", "Click to place a building. Drag it to move it, or change its size, angle and look here."],
    tree: ["Plant a tree", "Click where you want a tree."],
    brush: ["Plant a group", "Click or drag to plant trees."],
    erase: ["Erase planted trees", "Click or drag across your trees to erase them."],
    clear: ["Clear an area", "Drag a rectangle over the buildings and trees you want gone. They light up as you drag. Press Escape while dragging to cancel. To bring it back, switch to Select, click the dashed border or centre dot, and choose Restore scenery."],
    tracks: ["Race tracks", "Choose a track to edit it or add a new one."],
    "start-track": ["Set the start", "Click a road to set the start of the race."],
  };
  add("h3", sel ? "Selection" : "Quick guide");
  const r = sel?.road;
  if (!sel) {
    const [title, help] = guides[tool] ?? ["Shape the city", "Select a road to see its points. Drag a point to bend the road or click the selected line to add one."];
    add("h2", title);
    add("p", help);
    if (tool === "select") {
      add("p", "Drag a purple landmark, district name or blue coast point to move it.");
      add("p", "Scroll to zoom. Drag empty ground to pan. Escape clears the selection.");
    }
    if (tool === "brush" || tool === "erase")
      field("Brush radius (m)", brushRadius, (v) => (brushRadius = +v), 8, 65);
    if (tool === "tracks") {
      action("New track", () => switchTo("start-track")).disabled = tracks().length >= EDIT_LIMITS.TRACKS;
      for (const track of tracks()) {
        action(track.name || "Unnamed track", () => {
          openTrack(track);
          focusAt(track.start);
          refresh();
        });
      }
    }
  } else {
    add("h2", sel.title);
    if (sel.reason) add("p", sel.reason);
    const named =
      r ?? sel.district ?? (sel.axis ? m[sel.axis][sel.index!] : undefined);
    if (named && !r?.fixed) field("Name", named.name, (v) => (named.name = v));
    if (r) {
      if (!r.fixed) {
        field("Type", r.kind, (v) => (r.kind = v), 0, 60, ROAD_NAMES);
        field("Width (m)", 2 * r.half, (v) => (r.half = +v / 2), 4, 48);
        field("Curve softness", r.softness, (v) => (r.softness = +v));
      }
      if (drawing) action("Finish road ↵", finish);
      add(
        "p",
        "Drag joined points together. Hold Alt to separate one. Click the selected line to add a point.",
      );
      if (sel.point && r.points.length > 2 && !sel.reason)
        action("Delete point", remove);
      if (!r.fixed)
        action("Delete road", () => {
          sel!.point = undefined;
          remove();
        }, "delete");
    }
    const b = sel.building;
    if (b) {
      field("Look", b.look, (v) => (b.look = v as PlacedBuilding["look"]), 0, 60, BUILDING_LOOKS);
      field("Width (m)", b.w, (v) => (b.w = +v), 3, 150);
      field("Depth (m)", b.d, (v) => (b.d = +v), 3, 150);
      field("Height (m)", b.h, (v) => (b.h = +v), 2, 300);
      field("Turn (degrees)", b.turn, (v) => (b.turn = +v), -180, 180);
      action("Delete building", remove, "delete");
    }
    if (sel.tree) action("Delete tree", remove, "delete");
    if (sel.clearing) {
      add("p", "Delete this area to restore the scenery the game adds here. Landmarks stay in place.");
      action("Restore scenery", remove, "delete");
    }
    if (sel.track) {
      const t = sel.track;
      const marker = sel.marker;
      field("Name", t.name, (v) => (t.name = v));
      field("Finish", t.lap ? "lap" : "open", (v) => (t.lap = v === "lap"), 0, 60, { open: "At last checkpoint", lap: "Back at the start (lap)" });
      add("p", tool === "checkpoint" ? "Click a road to add a checkpoint." : "Drag a marker to move it along a road.");
      action(tool === "checkpoint" ? "Finish adding checkpoints" : "Add checkpoints", () => {
        tool = tool === "checkpoint" ? "select" : "checkpoint";
        snap = undefined;
        refresh();
      }).disabled = tool !== "checkpoint" && t.checkpoints.length >= MAX_CHECKPOINTS;
      const pins = add("div", "");
      pins.className = "track-points";
      trackPoints(t).forEach((p, i) => {
        const button = action(i ? `Checkpoint ${i}` : "Start", () => {
          openTrack(t, i);
          focusAt(p);
          refresh();
        }, marker === i ? "selected" : "");
        pins.append(button);
      });
      if (marker !== undefined && marker > 0) {
        if (marker > 1) action("Move earlier", () => reorderCheckpoint(-1));
        if (marker < t.checkpoints.length) action("Move later", () => reorderCheckpoint(1));
        action("Delete checkpoint", remove, "delete");
      }
      action("Delete track", () => {
        sel!.marker = undefined;
        remove();
      }, "delete");
    }
  }
  showHint();
  for (const id of TOOLS)
    $(id).classList.toggle("active", tool === id || (id === "tracks" && (tool === "checkpoint" || tool === "start-track" || !!sel?.track)));
  for (const kind of Object.keys(ROAD_NAMES))
    $(kind).classList.toggle("active", tool === "draw" && roadKind === kind);
  const issues = problems(m, g, base);
  blocked = issues.some((i) => i.block);
  $("issues").replaceChildren();
  $("count").textContent = issues.length
    ? issues.length + " to check"
    : "No problems";
  for (const { message, p, block } of issues) {
    const el = document.createElement("button");
    el.textContent = message;
    if (block) el.className = "error";
    if (p) el.onclick = () => focusAt(p);
    else el.disabled = true;
    $("issues").append(el);
  }
  $("streets").replaceChildren(
    ...[...m.ROUTES, ...m.AVENUES, ...m.CROSS_STREETS].map(
      (r) => new Option(r.name, r.name),
    ),
  );
  $("status").textContent = busy
    ? "Saving…"
    : saved === snapshot()
      ? "Saved"
      : blocked
        ? "Fix before saving"
        : "Unsaved changes";
  for (const id of ["save", "drive"])
    ($(id) as HTMLButtonElement).disabled = busy || blocked;
  ($("undo") as HTMLButtonElement).disabled = !undo.length;
  ($("redo") as HTMLButtonElement).disabled = !redo.length;
  updateScenery();
}
function record(before: string) {
  if (before !== snapshot()) {
    if (tracks().length) {
      const previous = new Map(((JSON.parse(before) as Plan).TRACKS ?? []).map((track) => [track.id, JSON.stringify(track)]));
      for (const track of tracks()) {
        const prior = previous.get(track.id);
        if (prior && prior !== JSON.stringify(track)) track.revision = crypto.randomUUID();
      }
    }
    undo.push(before);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
  }
  refresh();
}
function change(fn: () => void) {
  const before = snapshot();
  fn();
  record(before);
}
function switchTo(next: Tool = "select") {
  if (drawing && drawing.points.length === 1 && m.ROUTES.includes(drawing)) {
    m.ROUTES.splice(m.ROUTES.indexOf(drawing), 1);
  }
  sel = undefined;
  drawing = undefined;
  tool = next;
  areaStart = areaPreview = undefined;
  snap = preview = brushPoint = undefined;
  refresh();
}
function historyStep(from: string[], to: string[]) {
  if (!from.length) return;
  to.push(snapshot());
  m = JSON.parse(from.pop()!);
  switchTo();
  const last = m.ROUTES.at(-1);
  if (last?.points.length === 1) {
    drawing = last;
    sel = { title: "New road", road: last };
    tool = "draw";
    roadKind = last.kind as RoadKind;
    refresh();
  }
}
function finish() {
  if (drawing && drawing.points.length < 2) {
    remove();
    return;
  }
  const road = drawing;
  drawing = undefined;
  tool = "select";
  snap = preview = undefined;
  sel = road ? { title: "Road", road } : undefined;
  refresh();
}
function openTrack(track: Track, marker?: number) {
  tool = "select";
  snap = undefined;
  sel = { title: "Race track", track, marker };
}

function reorderCheckpoint(by: number) {
  const { track, marker } = sel!;
  if (!track || !marker) return;
  change(() => {
    const index = marker - 1;
    const [point] = track.checkpoints.splice(index, 1);
    track.checkpoints.splice(index + by, 0, point);
    sel!.marker = marker + by;
  });
}

function remove() {
  if (sel?.building || sel?.tree || sel?.clearing || sel?.track) {
    change(() => {
      if (sel?.building) m.BUILDINGS = m.BUILDINGS?.filter((b) => b !== sel!.building);
      if (sel?.tree) m.TREES = m.TREES?.filter((t) => t !== sel!.tree);
      if (sel?.clearing) m.CLEARINGS = m.CLEARINGS?.filter((a) => a !== sel!.clearing);
      if (sel?.track && sel.marker) {
        sel.track.checkpoints.splice(sel.marker - 1, 1);
        sel.marker = undefined;
        return;
      }
      if (sel?.track && sel.marker === 0) return;
      if (sel?.track) m.TRACKS = tracks().filter((t) => t !== sel!.track);
      tool = sel?.track ? "tracks" : "select";
      sel = undefined;
    });
    return;
  }
  const r = sel?.road,
    p = sel?.point;
  if (!r || sel?.reason) return;
  change(() => {
    if (p && r.points.length > 2) {
      r.points.splice(r.points.indexOf(p), 1);
      sel!.point = undefined;
    } else if (!p && !r.fixed) {
      m.ROUTES.splice(m.ROUTES.indexOf(r), 1);
      drawing = sel = undefined;
      tool = "select";
    }
  });
}
function street(axis: Axis, index: number): Selection {
  return {
    title: "Old city street",
    axis,
    index,
    reason: locked(axis, index)
      ? "Fixed in place for the river, ramps and bridges."
      : "Drag sideways to slide the street and its junctions.",
  };
}
function slide(axis: Axis, i: number, p: P) {
  if (locked(axis, i)) return;
  const a = m[axis][i],
    k = axis === "AVENUES" ? 0 : 1,
    [min, max] = limits(m, axis, i);
  const value = Math.max(min, Math.min(max, Math.round(p[k])));
  for (const r of m.ROUTES)
    for (const q of [r.points[0], r.points.at(-1)!])
      if (q[k] === a.at && g.nodes.some((n) => !distance(n, q))) q[k] = value;
  a.at = value;
}
function moveSite(s: Site, p: P) {
  const [x, z] = p.map(Math.round);
  if (s === m.CIRCLE) {
    const ring = m.ROUTES.filter((r) => r.fixed === "circle").flatMap((r) =>
      r.points.map((q) => q.slice()),
    );
    for (const q of m.ROUTES.flatMap((r) => r.points))
      if (ring.some((a) => !distance(a, q))) {
        q[0] += x - s.x;
        q[1] += z - s.z;
      }
  }
  Object.assign(s, { x, z });
}
let host: Route | undefined;
function join(p: P, exclude: Route[] = []) {
  host = undefined;
  snap = undefined;
  const node = g.nodes.find((n) => distance(n, p) < Math.min(30, 12 / zoom));
  if (node) return (snap = node.slice());
  const hit = closest(
    p,
    g.roads.filter((l) => !exclude.includes(l.route!)),
    24,
  );
  if (!hit) return p.map(Math.round);
  host = hit.line.route!;
  const control = host.points.find(
    (q) => distance(q, p) < Math.min(18, 10 / zoom) && distance(q, hit.p) < 20,
  );
  return (snap = (control ?? hit.p).map(Math.round));
}
function startPoint(r: Route, q: P, alt: boolean) {
  if (r.fixed === "circle") {
    sel = { title: "King's Circle", site: m.CIRCLE };
    drag = (p) => moveSite(m.CIRCLE, p);
    return;
  }
  const shared = m.ROUTES.filter((a) => a.points.some((v) => !distance(q, v)));
  const group = alt ? [r] : shared;
  if (
    group.some(
      (a) => a.fixed === "circle" || (a.fixed === "ridge" && tunnelPoint(q)),
    )
  ) {
    sel = {
      title: "Fixed junction",
      reason:
        "Move King's Circle from its centre. The tunnel and its approaches must stay aligned.",
    };
    return;
  }
  sel = { title: "Road point", road: r, point: q };
  const points = group.flatMap((a) => a.points.filter((v) => !distance(q, v)));
  const end = q === r.points[0] || q === r.points.at(-1);
  drag = (p) => {
    const next = end && group.length === 1 ? join(p, group) : p.map(Math.round);
    if (group.some((a) => a.fixed === "ridge") && tunnelPoint(next)) return;
    for (const v of points) v.splice(0, 2, ...next);
  };
}
function pick(p: P, alt: boolean) {
  const near = (q: P) => distance(q, p) * zoom < 8;
  const clearings = m.CLEARINGS?.slice().reverse() ?? [];
  const allTracks = sel?.track ? [sel.track, ...tracks().filter((t) => t !== sel?.track)] : tracks();
  for (const t of allTracks) {
    const marker = trackPoints(t).findIndex((q, i) => (i === 0 || sel?.track === t || tool === "tracks") && near(q));
    if (marker < 0) continue;
    openTrack(t, marker);
    drag = (next) => {
      const q = trackRoad(next);
      if (!q) return;
      if (!marker) t.start = q;
      else t.checkpoints[marker - 1] = q;
    };
    return;
  }
  const border = clearings.find((a) => nearAreaBorder(a, p));
  if (border) {
    sel = { title: "Cleared area", clearing: border };
    return;
  }
  const building = m.BUILDINGS?.slice().reverse().find((b) => insideBuilding(b, p, 4 / zoom));
  if (building) {
    sel = { title: "Building", building };
    const dx = building.x - p[0], dz = building.z - p[1];
    drag = (v) => {
      const [x, z] = place([v[0] + dx, v[1] + dz]);
      if (inMap([x, z])) Object.assign(building, { x, z });
    };
    return;
  }
  const tree = m.TREES?.slice().reverse().find((t) => near(xy(t)));
  if (tree) {
    sel = { title: "Planted tree", tree };
    return;
  }
  const clearing = clearings.find((a) => near(areaCentre(a)));
  if (clearing) {
    sel = { title: "Cleared area", clearing };
    return;
  }
  const site = sites().find((s) => near(xy(s.site!)));
  const coast = m.COAST_POINTS.find(near);
  const label = districts().find(
    (d) =>
      Math.abs(d.label[1] - p[1]) * zoom < 7 &&
      Math.abs(d.label[0] - p[0]) * zoom < d.name.length * 3.5,
  );
  const road = sel?.road;
  if (road) {
    const q = road.points.find(near);
    if (q) return startPoint(road, q, alt);
  }
  if (site) {
    sel = site;
    drag = (v) => moveSite(site.site!, v);
    return;
  }
  if (coast) {
    sel = {
      title: "Coast point",
      point: coast,
      reason: "Drag this point to reshape the coast.",
    };
    drag = (v) => coast.splice(0, 2, ...v.map(Math.round));
    return;
  }
  if (label) {
    sel = { title: "District", district: label };
    drag = (v) => (label.label = v.map(Math.round));
    return;
  }
  if (
    Math.abs(p[1] - TUNNEL.z) < 16 &&
    p[0] >= TUNNEL.x0 &&
    p[0] <= TUNNEL.x1
  ) {
    sel = { title: "Tunnel", reason: "The road must stay inside the tunnel." };
    return;
  }
  if (zoom > 0.65)
    for (const r of m.ROUTES) {
      const q = r.points.find(near);
      if (q) return startPoint(r, q, alt);
    }
  const hit = closest(p, [...g.roads, ...g.grid]);
  if (hit && hit.d < Math.max(7 / zoom, hit.line.width / 2)) {
    const r = hit.line.route;
    if (r) {
      if (r.fixed === "circle") {
        sel = { title: "King's Circle", site: m.CIRCLE };
        drag = (v) => moveSite(m.CIRCLE, v);
        return;
      }
      if (r === road && !drawing) {
        const edge = closest(p, [{ points: r.points, width: 0 }]);
        if (
          !edge ||
          (r.fixed === "ridge" &&
            (tunnelPoint(hit.p) ||
              (tunnelPoint(r.points[edge.index - 1]) &&
                tunnelPoint(r.points[edge.index]))))
        )
          return;
        const q = hit.p.map(Math.round);
        r.points.splice(edge.index, 0, q);
        startPoint(r, q, false);
      } else
        sel = {
          title: "Road",
          road: r,
          reason: r.fixed
            ? "The tunnel section and road settings are fixed."
            : undefined,
        };
    } else {
      const axis = m.AVENUES.includes(hit.line.street!)
        ? "AVENUES"
        : "CROSS_STREETS";
      const i = m[axis].indexOf(hit.line.street!);
      sel = street(axis, i);
      drag = (v) => slide(axis, i, v);
    }
    return;
  }
  sel =
    p[1] > RIVER.z0 && p[1] < RIVER.z1 && p[0] > -552
      ? {
          title: "River",
          reason: "The river is fixed to its bridges and quays.",
        }
      : undefined;
  const [x, z] = p;
  drag = (v) => {
    cx += x - v[0];
    cz += z - v[1];
  };
}
function placeTree(p: P) {
  const [x, z] = place(p);
  const trees = m.TREES ?? [];
  if (!inMap([x, z]) || trees.length >= EDIT_LIMITS.TREES ||
      trees.some((t) => Math.hypot(t.x - x, t.z - z) < 2)) return;
  (m.TREES ??= []).push({ x, z, scale: 1 });
}

function dab(p: P) {
  if (tool === "erase") {
    if (m.TREES) m.TREES = m.TREES.filter((t) => distance(xy(t), p) > brushRadius);
    return;
  }
  for (let i = 0; i < 5; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * brushRadius;
    placeTree([p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r]);
  }
}

function brushTo(p: P) {
  brushPoint = p;
  if (!brushLast) {
    dab(p);
    brushLast = p;
    return;
  }
  const step = brushRadius * 0.65;
  const reach = distance(brushLast, p);
  const [x, z] = brushLast;
  for (let n = step; n <= reach; n += step) {
    const t = n / reach;
    brushLast = [x + (p[0] - x) * t, z + (p[1] - z) * t];
    dab(brushLast);
  }
}

function beginRoad(kind: RoadKind) {
  roadKind = kind;
  switchTo("draw");
}

let before = "",
  activePointer: number | undefined,
  lastPointer: P = [];
canvas.onpointerdown = (e) => {
  if (activePointer !== undefined) return;
  const p = world(e);
  if (e.button === 0 && tool === "from") {
    void save(p);
    return;
  }
  if (e.button === 0 && tool === "draw") {
    if (!inMap(p)) return;
    change(() => {
      const q = join(p, drawing ? [drawing] : []);
      if (drawing && distance(q, drawing.points.at(-1)!) < 2) return;
      if (!drawing) {
        drawing = {
          name: "New " + ROAD_NAMES[roadKind].toLowerCase(),
          points: [],
          kind: roadKind,
          half: ROAD_WIDTHS[roadKind],
          softness: 7,
        };
        m.ROUTES.push(drawing);
      }
      drawing.points.push(q.slice());
      sel = { title: "New road", road: drawing };
    });
    return;
  }
  if (e.button === 0 && tool === "building") {
    if (!inMap(p) || (m.BUILDINGS?.length ?? 0) >= EDIT_LIMITS.BUILDINGS) return;
    change(() => {
      const [x, z] = place(p);
      const building: PlacedBuilding = { x, z, w: 16, d: 12, h: 8, turn: 0, look: "house" };
      (m.BUILDINGS ??= []).push(building);
      sel = { title: "Building", building };
      tool = "select";
    });
    return;
  }
  if (e.button === 0 && tool === "tree") {
    change(() => placeTree(p));
    return;
  }
  if (e.button === 0 && (tool === "start-track" || tool === "checkpoint")) {
    const q = trackRoad(p);
    if (!q) return;
    change(() => {
      if (tool === "start-track" && tracks().length < EDIT_LIMITS.TRACKS) {
        const track: Track = {
          id: crypto.randomUUID(), revision: crypto.randomUUID(),
          name: "New track", lap: false, start: q, checkpoints: [],
        };
        (m.TRACKS ??= []).push(track);
        openTrack(track, 0);
        tool = "checkpoint";
      } else if (sel?.track && sel.track.checkpoints.length < MAX_CHECKPOINTS) {
        const points = sel.track.checkpoints;
        points.push(q);
        sel.marker = points.length;
      }
    });
    return;
  }
  before = snapshot();
  activePointer = e.pointerId;
  lastPointer = [e.clientX, e.clientY];
  host = undefined;
  canvas.setPointerCapture(e.pointerId);
  if (e.button === 0 && (tool === "brush" || tool === "erase")) {
    brushTo(p);
  } else if (e.button === 0 && tool === "clear") {
    if (inMap(p) && (m.CLEARINGS?.length ?? 0) < EDIT_LIMITS.CLEARINGS) areaStart = p;
  } else if (e.button === 0) pick(p, e.altKey);
  else
    drag = (v) => {
      cx += p[0] - v[0];
      cz += p[1] - v[1];
    };
  paint();
};
function movePointer(e: PointerEvent) {
  if (activePointer !== undefined && activePointer !== e.pointerId) return;
  lastPointer = [e.clientX, e.clientY];
  const p = world(e);
  if (drag) {
    drag(p);
    if (sel?.road || sel?.axis || sel?.site || sel?.point) g = geometry(m);
    paint();
  } else if (areaStart) {
    areaPreview = areaBetween(areaStart, p);
    paint();
  } else if (tool === "brush" || tool === "erase") {
    if (brushLast) brushTo(p);
    else brushPoint = p;
    paint();
  } else if (tool === "draw") {
    preview = join(p, drawing ? [drawing] : []);
    paint();
  } else if (tool === "start-track" || tool === "checkpoint") {
    snap = trackRoad(p);
    paint();
  }
}
canvas.onpointermove = movePointer;
canvas.onpointerleave = () => {
  if (activePointer === undefined && (brushPoint || snap || preview)) {
    brushPoint = snap = preview = undefined;
    paint();
  }
};
function endGesture() {
  if (activePointer === undefined) return;
  if (host && sel?.road && !sel.road.fixed)
    attach(m, sel.road, host, g.parents);
  if (areaPreview && areaPreview.x1 - areaPreview.x0 >= 3 && areaPreview.z1 - areaPreview.z0 >= 3) {
    (m.CLEARINGS ??= []).push(areaPreview);
    sel = { title: "Cleared area", clearing: areaPreview };
    tool = "select";
  }
  activePointer = undefined;
  drag = host = snap = brushLast = areaStart = areaPreview = undefined;
  record(before);
}
// A capture-loss event can arrive on the next press. Finish on release or
// cancellation and listen on the window in case the drag ends off the canvas.
window.addEventListener("pointerup", (e) => {
  if (e.pointerId !== activePointer) return;
  if (e.clientX !== lastPointer[0] || e.clientY !== lastPointer[1]) movePointer(e);
  endGesture();
});
window.addEventListener("pointercancel", (e) => {
  if (e.pointerId === activePointer) endGesture();
});
window.addEventListener("blur", endGesture);
canvas.onwheel = (e) => {
  e.preventDefault();
  const a = world(e);
  zoom = Math.max(0.07, Math.min(10, zoom * Math.exp(-e.deltaY * 0.0015)));
  const b = world(e);
  cx += a[0] - b[0];
  cz += a[1] - b[1];
  paint();
};
$("search").onchange = (e) => {
  const value = (e.target as HTMLInputElement).value.toLowerCase();
  const line = g.lines.find((l) =>
    (l.route ?? l.street)?.name.toLowerCase().includes(value),
  );
  if (!line) return;
  switchTo();
  const axis = m.AVENUES.includes(line.street!) ? "AVENUES" : "CROSS_STREETS";
  sel = line.route
    ? { title: "Road", road: line.route }
    : street(axis, m[axis].indexOf(line.street!));
  focusAt(line.points[Math.floor(line.points.length / 2)]);
  refresh();
};
async function save(p?: P) {
  if (busy) return;
  if (blocked) {
    $("status").textContent = "Fix the problems below first.";
    return;
  }
  const tab = p ? window.open("", "city-drive") : null;
  const sent = snapshot();
  busy = true;
  refresh();
  try {
    const result = await fetch("/__map?place=city", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version, plan: m }),
    });
    if (!result.ok) throw new Error(await result.text());
    version = await result.text();
    saved = sent;
    busy = false;
    refresh();
    if (tab && p) {
      tab.location.href = "/?drive=" + p.join(",");
      tab.focus();
    } else if (p) $("status").textContent = "Allow pop-ups to drive";
  } catch (e) {
    busy = false;
    refresh();
    $("status").textContent = String(e);
  }
}
$("save").onclick = () => save();
$("drive").onclick = () => save([cx, cz]);
$("fit").onclick = fit;
$("undo").onclick = () => historyStep(undo, redo);
$("redo").onclick = () => historyStep(redo, undo);
for (const id of TOOLS) $(id).onclick = () => switchTo(id);
for (const kind of Object.keys(ROAD_NAMES) as RoadKind[]) $(kind).onclick = () => beginRoad(kind);
enablePlaceSwitch(() => snapshot() !== saved, () => busy);
window.onbeforeunload = (e) => {
  if (snapshot() !== saved) {
    e.preventDefault();
    e.returnValue = true;
  }
};
window.onkeydown = (e) => {
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && key === "s") {
    e.preventDefault();
    (document.activeElement as HTMLElement)?.blur();
    void save();
    return;
  }
  if (key === "escape") {
    switchTo();
    return;
  }
  if (
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement
  )
    return;
  if (e.ctrlKey || e.metaKey) {
    if (key === "z") {
      e.preventDefault();
      $(e.shiftKey ? "redo" : "undo").click();
    }
    return;
  }
  if (key === "delete") remove();
  if (key === "enter" && drawing) finish();
  if (key === "enter" && tool === "checkpoint" && sel?.track) {
    openTrack(sel.track, sel.marker);
    refresh();
  }
  if (key === "v") switchTo();
  if (key === "r") beginRoad(roadKind);
  if (key === "d") switchTo("from");
};
new ResizeObserver(() => {
  const first = !w;
  w = canvas.clientWidth;
  h = canvas.clientHeight;
  canvas.width = w * devicePixelRatio;
  canvas.height = h * devicePixelRatio;
  ctx.scale(devicePixelRatio, devicePixelRatio);
  if (first) fit();
  else paint();
}).observe(canvas);
refresh();

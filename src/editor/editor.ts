import {
  geometry,
  closest,
  problems,
  xy,
  attach,
  type P,
  type Line,
} from "./geometry";
import {
  distance,
  locked,
  limits,
  tunnelPoint,
  type Route,
  type Plan,
  type Axis,
} from "./rules";
import { TUNNEL, RIVER } from "../city/plan";

const $ = (id: string) => document.getElementById(id)!;
const canvas = document.querySelector("canvas")!,
  ctx = canvas.getContext("2d")!;
const side = document.querySelector("aside")!;
const response = await fetch("/__map");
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
  district?: Plan["GRID_DISTRICTS"][number];
  axis?: Axis;
  index?: number;
  reason?: string;
};
let sel: Selection | undefined,
  tool = "select",
  drawing: Route | undefined,
  blocked = false,
  busy = false;
let zoom = 1,
  cx = 0,
  cz = 0,
  w = 0,
  h = 0;
let drag: ((p: P) => void) | undefined,
  preview: P | undefined,
  snap: P | undefined;
const districts = () => [...m.GRID_DISTRICTS, ...m.OUTER_DISTRICTS];
const sites = (): Selection[] => [
  { title: "King's Circle", site: m.CIRCLE },
  { title: "Lighthouse", site: m.LIGHTHOUSE },
  ...m.TOWER_SITES.map((site) => ({ title: "Tower", site })),
  ...m.REPAIR_PLOTS.map((site) => ({ title: "Repair plot", site })),
];
const screen = ([x, z]: P) =>
  [(x - cx) * zoom + w / 2, (z - cz) * zoom + h / 2] as const;
const world = (e: MouseEvent) => [
  (e.offsetX - w / 2) / zoom + cx,
  (e.offsetY - h / 2) / zoom + cz,
];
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
    ctx.fillText("Join", x, y - 29);
  }
  $("scale").textContent = Math.round(zoom * 100) + "%";
}
function refresh() {
  g = geometry(m);
  paint();
  side.replaceChildren();
  const add = (tag: string, value: string) => {
    const e = document.createElement(tag);
    e.textContent = value;
    side.append(e);
    return e;
  };
  const action = (label: string, fn: () => void) =>
    (add("button", label).onclick = fn);
  function field(
    label: string,
    value: string | number,
    set: (v: string) => void,
    min = 0,
    max = 60,
  ) {
    const el =
      label === "Type"
        ? document.createElement("select")
        : document.createElement("input");
    if (el instanceof HTMLSelectElement)
      for (const kind of ["street", "highway", "dirt"])
        el.add(new Option(kind, kind));
    else if (typeof value === "number") {
      el.type = "number";
      el.min = String(min);
      el.max = String(max);
      el.step = "0.5";
    } else el.maxLength = 80;
    el.value = String(value);
    add("label", label).append(el);
    el.onchange = () =>
      change(() =>
        set(
          typeof value === "number"
            ? String(Math.max(min, Math.min(max, +el.value)))
            : el.value.trim(),
        ),
      );
  }
  add("h3", sel ? "Selection" : "Quick guide");
  const r = sel?.road;
  if (!sel) {
    add(
      "h2",
      tool === "from"
        ? "Pick a starting spot"
        : tool === "draw"
          ? "Draw a road"
          : "Shape the city",
    );
    add(
      "p",
      tool === "from"
        ? "Click anywhere to save and start on the closest road."
        : tool === "draw"
          ? "Click to place points. A green ring means the road will join there. Press Enter to finish."
          : "Select a road to see its points. Drag a point to bend the road or click the selected line to add one.",
    );
    add(
      "p",
      "Drag a purple landmark, district name or blue coast point to move it.",
    );
    add(
      "p",
      "Scroll to zoom. Drag empty ground to pan. Escape clears the selection.",
    );
  } else {
    add("h2", sel.title);
    if (sel.reason) add("p", sel.reason);
    const named =
      r ?? sel.district ?? (sel.axis ? m[sel.axis][sel.index!] : undefined);
    if (named && !r?.fixed) field("Name", named.name, (v) => (named.name = v));
    if (r) {
      if (!r.fixed) {
        field("Type", r.kind, (v) => (r.kind = v));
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
        });
    }
  }
  $("hint").textContent =
    tool === "draw"
      ? "Click to draw · Enter to finish"
      : tool === "from"
        ? "Click to save and drive"
        : "Scroll to zoom · Drag to pan";
  for (const id of ["select", "draw", "from"])
    $(id).classList.toggle("active", tool === id);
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
}
function record(before: string) {
  if (before !== snapshot()) {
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
function switchTo(next = "select") {
  if (drawing && drawing.points.length === 1 && m.ROUTES.includes(drawing)) {
    m.ROUTES.splice(m.ROUTES.indexOf(drawing), 1);
  }
  sel = undefined;
  drawing = undefined;
  tool = next;
  snap = preview = undefined;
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
function remove() {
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
let before = "",
  down = false;
canvas.onpointerdown = (e) => {
  const p = world(e);
  if (tool === "from") {
    void save(p);
    return;
  }
  if (tool === "draw" && e.button === 0) {
    change(() => {
      const q = join(p, drawing ? [drawing] : []);
      if (!drawing) {
        drawing = {
          name: "New road",
          points: [],
          kind: "street",
          half: 7.5,
          softness: 7,
        };
        m.ROUTES.push(drawing);
      }
      drawing.points.push(q.slice());
      sel = { title: "New road", road: drawing };
    });
    return;
  }
  before = snapshot();
  down = true;
  host = undefined;
  canvas.setPointerCapture(e.pointerId);
  if (e.button === 0) pick(p, e.altKey);
  else
    drag = (v) => {
      cx += p[0] - v[0];
      cz += p[1] - v[1];
    };
  paint();
};
canvas.onpointermove = (e) => {
  if (drag) {
    drag(world(e));
    g = geometry(m);
    paint();
  } else if (tool === "draw") {
    preview = join(world(e), drawing ? [drawing] : []);
    paint();
  }
};
canvas.onlostpointercapture = () => {
  if (!down) return;
  if (host && sel?.road && !sel.road.fixed)
    attach(m, sel.road, host, g.parents);
  down = false;
  drag = host = snap = undefined;
  record(before);
};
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
    const result = await fetch("/__map", {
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
for (const id of ["select", "draw", "from"]) $(id).onclick = () => switchTo(id);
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
  if (key === "v" || key === "r" || key === "d")
    switchTo(key === "v" ? "select" : key === "r" ? "draw" : "from");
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

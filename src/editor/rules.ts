import { BUILDING_LOOKS, EDIT_LIMITS, MAX_CHECKPOINTS, type MapEdits, type Track } from "../city/edits";

type BasePlan = Omit<typeof import("../city/plan.json"), keyof MapEdits>;
export type Plan = BasePlan & MapEdits;
export type Route = Plan["ROUTES"][number];
export type Axis = "AVENUES" | "CROSS_STREETS";
export const locked = (axis: Axis, i: number) =>
  (axis === "AVENUES" ? [0, 2, 3, 5, 7, 9] : [5, 6]).includes(i);
export function limits(plan: Plan, axis: Axis, i: number) {
  const a = plan[axis];
  return [
    i ? a[i - 1].at + 80 : -535,
    i + 1 < a.length ? a[i + 1].at - 80 : 535,
  ];
}
export const inMap = ([x, z]: number[]) =>
  x >= -1075 && x <= 1480 && z >= -1507 && z <= 1280;
const named = ({ name }: { name: string }) =>
  typeof name === "string" && !!name.trim() && name.length <= 80;
const point = (p: number[]) =>
  Array.isArray(p) &&
  p.length === 2 &&
  p.every((n) => Number.isFinite(n) && Math.abs(n) <= 4000);
export const validRoad = (r: Route) =>
  named(r) &&
  ["highway", "street", "dirt"].includes(r.kind) &&
  Number.isFinite(r.half) &&
  r.half >= 2 &&
  r.half <= 24 &&
  Number.isFinite(r.softness) &&
  r.softness >= 0 &&
  r.softness <= 60 &&
  (r.floor === undefined ||
    (Number.isFinite(r.floor) && Math.abs(r.floor) < 100)) &&
  Array.isArray(r.points) &&
  r.points.length >= 2 &&
  r.points.every(
    (p, i, a) => point(p) && inMap(p) && (!i || distance(p, a[i - 1]) >= 2),
  );
export const distance = ([x, z]: number[], [u, v]: number[]) =>
  Math.hypot(x - u, z - v);
export const tunnelPoint = ([x, z]: number[]) =>
  z <= -1050 && x >= -250 && x <= 340;

const within = (value: number, min: number, max: number) =>
  Number.isFinite(value) && value >= min && value <= max;
const mapPoint = (p: number[]) => point(p) && inMap(p);
const uuid = (id: string) =>
  typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
export const hasTrackLegs = (t: Track) =>
  t.checkpoints.length > 0 &&
  t.checkpoints.every((p, i) => distance(p, t.checkpoints[i - 1] ?? t.start) >= 24) &&
  (!t.lap || distance(t.start, t.checkpoints.at(-1)!) >= 24);
const fields = (item: object, keys: string[]) =>
  item && typeof item === "object" && Object.keys(item).every((k) => keys.includes(k));
function validEdits(plan: Plan) {
  for (const key of Object.keys(EDIT_LIMITS) as (keyof MapEdits)[]) {
    const list = plan[key];
    if (list !== undefined && (!Array.isArray(list) || list.length > EDIT_LIMITS[key])) return false;
  }
  const tracks = plan.TRACKS ?? [];
  return (plan.BUILDINGS ?? []).every((b) =>
    fields(b, ["x", "z", "w", "d", "h", "turn", "look"]) && mapPoint([b.x, b.z]) &&
    within(b.w, 3, 150) && within(b.d, 3, 150) && within(b.h, 2, 300) &&
    within(b.turn, -180, 180) && typeof b.look === "string" && Object.hasOwn(BUILDING_LOOKS, b.look)
  ) && (plan.TREES ?? []).every((t) =>
    fields(t, ["x", "z", "scale"]) && mapPoint([t.x, t.z]) && within(t.scale, 0.5, 3)
  ) && (plan.CLEARINGS ?? []).every((a) =>
    fields(a, ["x0", "x1", "z0", "z1"]) && mapPoint([a.x0, a.z0]) && mapPoint([a.x1, a.z1]) &&
    a.x1 - a.x0 >= 3 && a.z1 - a.z0 >= 3
  ) && tracks.every((t) =>
    fields(t, ["id", "revision", "name", "lap", "start", "checkpoints"]) &&
    uuid(t.id) && uuid(t.revision) && named(t) && typeof t.lap === "boolean" &&
    mapPoint(t.start) && Array.isArray(t.checkpoints) && t.checkpoints.length <= MAX_CHECKPOINTS &&
    t.checkpoints.every(mapPoint) && hasTrackLegs(t)
  ) && new Set(tracks.map((t) => t.id)).size === tracks.length;
}

export function validate(p: Plan, old: Plan) {
  // The lists other than roads have fixed slots. Compare immutable fields with disk.
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const baseKeys = (plan: Plan) => Object.keys(plan)
    .filter((key) => !Object.hasOwn(EDIT_LIMITS, key)).sort() as (keyof BasePlan)[];
  if (!p || !same(baseKeys(p), baseKeys(old)) || !validEdits(p)) return false;
  for (const key of baseKeys(old)) {
    if (Array.isArray(old[key]) !== Array.isArray(p[key])) return false;
  }
  for (const axis of ["AVENUES", "CROSS_STREETS"] as const) {
    if (
      p[axis].length !== old[axis].length ||
      !p[axis].every((s, i) => {
        const [min, max] = limits(p, axis, i);
        return (
          named(s) &&
          Number.isFinite(s.at) &&
          s.at >= min &&
          s.at <= max &&
          (!locked(axis, i) || s.at === old[axis][i].at) &&
          same(s, { ...old[axis][i], at: s.at, name: s.name })
        );
      })
    )
      return false;
  }
  for (const key of ["GRID_DISTRICTS", "OUTER_DISTRICTS"] as const) {
    if (
      p[key].length !== old[key].length ||
      !p[key].every(
        (d, i) =>
          named(d) &&
          point(d.label) &&
          same(d, { ...old[key][i], name: d.name, label: d.label }),
      )
    )
      return false;
  }
  const sites = (m: Plan) => [
    m.CIRCLE,
    m.LIGHTHOUSE,
    ...m.REPAIR_PLOTS,
    ...m.TOWER_SITES,
  ];
  const before = sites(old);
  if (
    p.REPAIR_PLOTS.length !== old.REPAIR_PLOTS.length ||
    p.TOWER_SITES.length !== old.TOWER_SITES.length ||
    !sites(p).every(
      (s, i) => point([s.x, s.z]) && same(s, { ...before[i], x: s.x, z: s.z }),
    )
  )
    return false;
  if (
    p.COAST_POINTS.length !== old.COAST_POINTS.length ||
    !p.COAST_POINTS.every(point)
  )
    return false;
  if (
    !Array.isArray(p.ROUTES) ||
    !p.ROUTES.every(
      (r) =>
        validRoad(r) &&
        Object.keys(r).every((k) =>
          [
            "name",
            "points",
            "half",
            "softness",
            "kind",
            "floor",
            "fixed",
          ].includes(k),
        ),
    )
  )
    return false;
  const fixed = (m: Plan) =>
    m.ROUTES.filter((r) => r.fixed).map((r) =>
      r.fixed === "circle"
        ? {
            ...r,
            points: r.points.map(([x, z]) => [x - m.CIRCLE.x, z - m.CIRCLE.z]),
          }
        : {
            ...r,
            points: r.points.slice(
              r.points.findIndex(tunnelPoint),
              r.points.length - [...r.points].reverse().findIndex(tunnelPoint),
            ),
          },
    );
  return same(fixed(p), fixed(old));
}

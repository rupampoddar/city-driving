import * as THREE from "three";
import { CITY_HALF, NODES, PARK, type Node } from "./city/layout";
import { CLIMB } from "./city/hill";

/**
 * 3D on-road guidance: a continuous solid route ribbon visible far down the
 * street (so turning points read well ahead) paired with animated directional
 * chevrons riding on top.
 *
 * Resource-light for moderate hardware:
 * - Solid ribbon: 1 pre-allocated dynamic Mesh (0 per-frame allocations)
 * - Chevrons: 1 InstancedMesh (max 16 instances)
 * Total: 2 draw calls when active, 0 when hidden.
 */

export type RouteGuideMode = "race" | "taxi-pickup" | "taxi-dropoff" | "bus" | "courier";

const MAX_CHEVRONS = 16;
const SPACING = 16;
const START_AHEAD = 10;
const CHEVRON_LOOKAHEAD = 220;
const RIBBON_LOOKAHEAD = 540; // far enough to see upcoming turns blocks away
const MAX_RIBBON_VERTS = 112; // 111 quads max
const RIBBON_HALF_W = 0.78;

const COLORS: Record<RouteGuideMode, THREE.Color> = {
  race: new THREE.Color(0x2ee6d2),
  "taxi-pickup": new THREE.Color(0xffd43b),
  "taxi-dropoff": new THREE.Color(0x2cd689),
  bus: new THREE.Color(0x38bdf8),
  courier: new THREE.Color(0xff8c3a),
};

const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _col = new THREE.Color();
const WHITE = new THREE.Color(0xffffff);

export class RouteGuide {
  private readonly mesh: THREE.InstancedMesh;
  private readonly ribbonMesh: THREE.Mesh;
  private readonly ribbonGeo: THREE.BufferGeometry;
  private readonly ribbonPos: Float32Array;
  private readonly ribbonMat: THREE.MeshBasicMaterial;

  private path: { x: number; z: number }[] = [];
  private lastOriginX = 1e9;
  private lastOriginZ = 1e9;
  private lastTargetX = 1e9;
  private lastTargetZ = 1e9;
  private lastMode: RouteGuideMode | null = null;
  private replanTimer = 0;
  private clock = 0;
  visibleCount = 0;
  ribbonSegments = 0;

  constructor(
    scene: THREE.Scene,
    private readonly heightAt: (x: number, z: number, carY?: number) => number,
  ) {
    // 1. Solid continuous road ribbon (pre-allocated dynamic geometry, 1 draw call)
    this.ribbonPos = new Float32Array(MAX_RIBBON_VERTS * 2 * 3);
    const ribbonIndices: number[] = [];
    for (let i = 0; i < MAX_RIBBON_VERTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      ribbonIndices.push(a, c, b, b, c, d);
    }
    this.ribbonGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.ribbonPos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    this.ribbonGeo.setAttribute("position", posAttr);
    this.ribbonGeo.setIndex(ribbonIndices);
    this.ribbonGeo.setDrawRange(0, 0);

    this.ribbonMat = new THREE.MeshBasicMaterial({
      color: 0xffd43b,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -10,
    });
    this.ribbonMesh = new THREE.Mesh(this.ribbonGeo, this.ribbonMat);
    this.ribbonMesh.frustumCulled = false;
    this.ribbonMesh.visible = false;
    this.ribbonMesh.renderOrder = 1;
    scene.add(this.ribbonMesh);

    // 2. Animated directional chevrons riding slightly above the solid ribbon (1 draw call)
    const geo = buildChevronGeometry();
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -7,
      polygonOffsetUnits: -14,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_CHEVRONS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  attachScene(scene: THREE.Scene): void {
    this.ribbonMesh.removeFromParent();
    this.mesh.removeFromParent();
    scene.add(this.ribbonMesh, this.mesh);
    this.replanTimer = 0;
  }

  hide(): void {
    this.mesh.visible = false;
    this.mesh.count = 0;
    this.ribbonMesh.visible = false;
    this.ribbonGeo.setDrawRange(0, 0);
    this.visibleCount = 0;
    this.ribbonSegments = 0;
    this.lastMode = null;
  }

  update(
    dt: number,
    playerPos: THREE.Vector3,
    playerHeading: THREE.Vector3,
    target: { x: number; z: number } | null,
    mode: RouteGuideMode | null,
    roadHint?: readonly { x: number; z: number }[],
  ): void {
    if (!target || !mode) {
      this.hide();
      return;
    }

    this.clock += dt;
    this.replanTimer -= dt;
    const moved = Math.hypot(playerPos.x - this.lastOriginX, playerPos.z - this.lastOriginZ);
    const targetMoved = Math.hypot(target.x - this.lastTargetX, target.z - this.lastTargetZ);
    if (this.replanTimer <= 0 || moved > 14 || targetMoved > 4 || mode !== this.lastMode) {
      this.replanTimer = 0.35;
      this.lastOriginX = playerPos.x;
      this.lastOriginZ = playerPos.z;
      this.lastTargetX = target.x;
      this.lastTargetZ = target.z;
      this.lastMode = mode;
      this.path = roadHint && roadHint.length >= 2
        ? buildHintPolyline(playerPos.x, playerPos.z, target.x, target.z, roadHint)
        : buildRoutePolyline(playerPos.x, playerPos.z, playerHeading.x, playerHeading.z, target.x, target.z);
    }

    if (this.path.length < 2) {
      this.hide();
      return;
    }

    const dists = cumulativeDistances(this.path);
    const totalLen = dists[dists.length - 1];
    if (totalLen < 10) {
      this.hide();
      return;
    }

    const projS = projectAlong(this.path, dists, playerPos.x, playerPos.z);
    const baseColor = COLORS[mode];

    // --- Update continuous solid road ribbon up to 540 m ahead (shows turns from afar!) ---
    const ribStart = Math.min(totalLen, projS + 5.5);
    const ribEnd = Math.min(totalLen - 3.5, ribStart + RIBBON_LOOKAHEAD);
    if (ribEnd > ribStart + 2) {
      const span = ribEnd - ribStart;
      const desiredSteps = Math.min(MAX_RIBBON_VERTS - 1, Math.max(2, Math.ceil(span / 5.5)));
      const stepLen = span / desiredSteps;
      let vIdx = 0;
      for (let i = 0; i <= desiredSteps && vIdx < MAX_RIBBON_VERTS; i++) {
        const s = ribStart + i * stepLen;
        const p = sampleAt(this.path, dists, s);
        const pA = sampleAt(this.path, dists, Math.min(totalLen, s + 2.0));
        const pB = sampleAt(this.path, dists, Math.max(0, s - 2.0));
        let dx = pA.x - pB.x;
        let dz = pA.z - pB.z;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        const rx = -dz * RIBBON_HALF_W;
        const rz = dx * RIBBON_HALF_W;
        const yL = this.heightAt(p.x - rx, p.z - rz, playerPos.y + 4) + 0.14;
        const yR = this.heightAt(p.x + rx, p.z + rz, playerPos.y + 4) + 0.14;
        const base = vIdx * 6;
        this.ribbonPos[base] = p.x - rx;
        this.ribbonPos[base + 1] = yL;
        this.ribbonPos[base + 2] = p.z - rz;
        this.ribbonPos[base + 3] = p.x + rx;
        this.ribbonPos[base + 4] = yR;
        this.ribbonPos[base + 5] = p.z + rz;
        vIdx++;
      }
      const segs = Math.max(0, vIdx - 1);
      this.ribbonSegments = segs;
      this.ribbonGeo.setDrawRange(0, segs * 6);
      (this.ribbonGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      this.ribbonMat.color.copy(baseColor);
      this.ribbonMesh.visible = segs > 0;
    } else {
      this.ribbonMesh.visible = false;
      this.ribbonSegments = 0;
    }

    // --- Update animated directional chevrons riding over the solid line ---
    const startS = Math.min(totalLen, projS + START_AHEAD);
    const endS = Math.min(totalLen - 7, startS + CHEVRON_LOOKAHEAD);
    if (endS <= startS) {
      this.mesh.visible = false;
      this.mesh.count = 0;
      this.visibleCount = 0;
      return;
    }

    let count = 0;
    for (let s = startS; s <= endS && count < MAX_CHEVRONS; s += SPACING) {
      const p = sampleAt(this.path, dists, s);
      const ahead = sampleAt(this.path, dists, Math.min(totalLen, s + 2.5));
      let dx = ahead.x - p.x;
      let dz = ahead.z - p.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      dx /= len;
      dz /= len;

      const yC = this.heightAt(p.x, p.z, playerPos.y + 4);
      const yF = this.heightAt(p.x + dx * 1.4, p.z + dz * 1.4, playerPos.y + 4);
      const yR = this.heightAt(p.x - dz * 1.2, p.z + dx * 1.2, playerPos.y + 4);
      const yL = this.heightAt(p.x + dz * 1.2, p.z - dx * 1.2, playerPos.y + 4);

      _fwd.set(dx * 1.4, yF - yC, dz * 1.4).normalize();
      _right.set(-dz * 2.4, yR - yL, dx * 2.4).normalize();
      _up.crossVectors(_right, _fwd).normalize();
      if (_up.y < 0) _up.negate();
      _right.crossVectors(_fwd, _up).normalize();

      const wave = 0.5 + 0.5 * Math.sin(this.clock * 6.0 - count * 0.85);
      const fadeEnd = Math.min(1, (endS - s) / 28);
      const sc = (0.92 + 0.2 * wave) * (0.72 + 0.28 * fadeEnd);

      _pos.set(p.x, Math.max(yC, (yF + yR + yL) / 3) + 0.2, p.z);
      _scale.set(sc, 1, sc);
      _mat.makeBasis(_right, _up, _fwd.clone().negate());
      _mat.scale(_scale);
      _mat.setPosition(_pos);
      this.mesh.setMatrixAt(count, _mat);

      _col.copy(baseColor).lerp(WHITE, 0.28 + 0.48 * wave);
      this.mesh.setColorAt(count, _col);
      count++;
    }

    this.mesh.count = count;
    this.visibleCount = count;
    this.mesh.visible = count > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

/** Builds a clean double-chevron ("<<") pointing along -Z on the XZ plane. */
function buildChevronGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const addBar = (zTip: number, halfW: number, sweep: number, thick: number) => {
    const tipF: [number, number] = [0, zTip];
    const tipB: [number, number] = [0, zTip + thick];
    const lF: [number, number] = [-halfW, zTip + sweep];
    const lB: [number, number] = [-halfW, zTip + sweep + thick];
    const rF: [number, number] = [halfW, zTip + sweep];
    const rB: [number, number] = [halfW, zTip + sweep + thick];
    const tri = (a: [number, number], b: [number, number], c: [number, number]) => {
      positions.push(a[0], 0, a[1], b[0], 0, b[1], c[0], 0, c[1]);
    };
    tri(tipF, lF, lB);
    tri(tipF, lB, tipB);
    tri(tipF, rB, rF);
    tri(tipF, tipB, rB);
  };
  addBar(-1.5, 1.65, 1.32, 0.56);
  addBar(-0.24, 1.38, 1.12, 0.48);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Traces along a known highway spline (e.g. Redrock Highway / Highcrest Freeway). */
function buildHintPolyline(
  sx: number,
  sz: number,
  tx: number,
  tz: number,
  hint: readonly { x: number; z: number }[],
): { x: number; z: number }[] {
  let i0 = 0, d0 = Infinity;
  let i1 = 0, d1 = Infinity;
  for (let i = 0; i < hint.length; i++) {
    const a = Math.hypot(hint[i].x - sx, hint[i].z - sz);
    if (a < d0) { d0 = a; i0 = i; }
    const b = Math.hypot(hint[i].x - tx, hint[i].z - tz);
    if (b < d1) { d1 = b; i1 = i; }
  }
  const out: { x: number; z: number }[] = [{ x: sx, z: sz }];
  if (d0 < 120 && d1 < 220 && i0 !== i1) {
    const step = i1 > i0 ? 1 : -1;
    const stride = Math.max(1, Math.floor(Math.abs(i1 - i0) / 48));
    for (let i = i0; step > 0 ? i <= i1 : i >= i1; i += step * stride) {
      out.push({ x: hint[i].x, z: hint[i].z });
    }
  }
  out.push({ x: tx, z: tz });
  return out;
}

/** Computes a road-following polyline from (sx, sz) to (tx, tz). */
function buildRoutePolyline(
  sx: number,
  sz: number,
  hx: number,
  hz: number,
  tx: number,
  tz: number,
): { x: number; z: number }[] {
  const directDist = Math.hypot(tx - sx, tz - sz);
  if (directDist < 42) {
    return [{ x: sx, z: sz }, { x: tx, z: tz }];
  }

  const inPark = (x: number, z: number) =>
    x >= PARK.x0 - 20 && x <= PARK.x1 + 20 && z >= PARK.z0 - 20 && z <= PARK.z1 + 20;
  if (inPark(tx, tz) && (inPark(sx, sz) || Math.hypot(sx - CLIMB[0].x, sz - CLIMB[0].z) < 90)) {
    const i0 = nearestClimbIndex(sx, sz);
    const i1 = nearestClimbIndex(tx, tz);
    const pts: { x: number; z: number }[] = [{ x: sx, z: sz }];
    const step = i1 >= i0 ? 1 : -1;
    for (let i = i0; i !== i1; i += step) {
      pts.push({ x: CLIMB[i].x, z: CLIMB[i].z });
    }
    pts.push({ x: tx, z: tz });
    return pts;
  }

  if (Math.max(Math.abs(sx), Math.abs(sz), Math.abs(tx), Math.abs(tz)) > CITY_HALF + 60) {
    return [{ x: sx, z: sz }, { x: tx, z: tz }];
  }

  const startNode = nearestNode(sx + hx * 16, sz + hz * 16);
  const endNode = nearestNode(tx, tz);
  if (!startNode || !endNode) return [{ x: sx, z: sz }, { x: tx, z: tz }];

  const nodePath = shortestNodePath(startNode, endNode);
  if (nodePath.length === 0) return [{ x: sx, z: sz }, { x: tx, z: tz }];

  let firstIdx = 0;
  if (nodePath.length >= 2) {
    const a = nodePath[0];
    const b = nodePath[1];
    const segX = b.x - a.x;
    const segZ = b.z - a.z;
    const t = ((sx - a.x) * segX + (sz - a.z) * segZ) / (segX * segX + segZ * segZ || 1);
    if (t > 0.15 && t < 1.05) firstIdx = 1;
  }

  const raw: { x: number; z: number }[] = [{ x: sx, z: sz }];
  for (let i = firstIdx; i < nodePath.length; i++) {
    raw.push({ x: nodePath[i].x, z: nodePath[i].z });
  }
  const last = raw[raw.length - 1];
  if (Math.hypot(tx - last.x, tz - last.z) > 6) raw.push({ x: tx, z: tz });

  return roundCorners(raw, 12);
}

function nearestClimbIndex(x: number, z: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < CLIMB.length; i++) {
    const d = Math.hypot(CLIMB[i].x - x, CLIMB[i].z - z);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function nearestNode(x: number, z: number): Node | null {
  let best: Node | null = null;
  let bestD = Infinity;
  for (const n of NODES) {
    if (n.edges.length === 0) continue;
    const d = Math.hypot(n.x - x, n.z - z);
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  return best;
}

function shortestNodePath(start: Node, goal: Node): Node[] {
  if (start === goal) return [start];
  const n = NODES.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const visited = new Uint8Array(n);
  dist[start.id] = 0;

  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      if (!visited[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u === -1 || u === goal.id) break;
    visited[u] = 1;
    const node = NODES[u];
    for (const edge of node.edges) {
      const nb = edge.a === node ? edge.b : edge.a;
      if (visited[nb.id]) continue;
      const w = Math.hypot(nb.x - node.x, nb.z - node.z);
      const cand = dist[u] + w;
      if (cand < dist[nb.id]) {
        dist[nb.id] = cand;
        prev[nb.id] = u;
      }
    }
  }

  if (prev[goal.id] === -1) return [start, goal];
  const out: Node[] = [];
  let cur = goal.id;
  while (cur !== -1) {
    out.push(NODES[cur]);
    cur = prev[cur];
  }
  out.reverse();
  return out;
}

function roundCorners(pts: { x: number; z: number }[], radius: number): { x: number; z: number }[] {
  if (pts.length < 3) return pts;
  const out: { x: number; z: number }[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const da = Math.hypot(b.x - a.x, b.z - a.z);
    const dc = Math.hypot(c.x - b.x, c.z - b.z);
    if (da < 4 || dc < 4) {
      out.push(b);
      continue;
    }
    const r = Math.min(radius, da * 0.4, dc * 0.4);
    const p0 = { x: b.x - ((b.x - a.x) / da) * r, z: b.z - ((b.z - a.z) / da) * r };
    const p2 = { x: b.x + ((c.x - b.x) / dc) * r, z: b.z + ((c.z - b.z) / dc) * r };
    const p1 = { x: 0.25 * p0.x + 0.5 * b.x + 0.25 * p2.x, z: 0.25 * p0.z + 0.5 * b.z + 0.25 * p2.z };
    out.push(p0, p1, p2);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function cumulativeDistances(pts: readonly { x: number; z: number }[]): number[] {
  const d = [0];
  for (let i = 1; i < pts.length; i++) {
    d.push(d[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  return d;
}

function projectAlong(pts: readonly { x: number; z: number }[], dists: readonly number[], x: number, z: number): number {
  let bestD = Infinity;
  let bestS = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenSq = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lenSq));
    const px = a.x + dx * t;
    const pz = a.z + dz * t;
    const dist = Math.hypot(x - px, z - pz);
    if (dist < bestD) {
      bestD = dist;
      bestS = dists[i] + t * (dists[i + 1] - dists[i]);
    }
  }
  return bestS;
}

function sampleAt(pts: readonly { x: number; z: number }[], dists: readonly number[], s: number): { x: number; z: number } {
  const n = pts.length;
  if (s <= 0) return pts[0];
  if (s >= dists[n - 1]) return pts[n - 1];
  let i = 0;
  while (i < n - 2 && dists[i + 1] < s) i++;
  const span = dists[i + 1] - dists[i] || 1;
  const t = (s - dists[i]) / span;
  return {
    x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
    z: pts[i].z + (pts[i + 1].z - pts[i].z) * t,
  };
}

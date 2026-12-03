/**
 * Real parcel outlines for the site plan.
 *
 * Lots are often not rectangles: corner cut-offs, curves, flag lots. This
 * module turns a parcel ring from a public GIS service into the plan's own
 * frame (x left→right along the front street, y from the front going back),
 * works out which edges face a street, insets each edge by its own setback,
 * and finds where a house footprint fits inside what's left.
 *
 * All pure geometry, in feet. The fetchers at the bottom are thin.
 */

import type { Compass, Rect } from "./types";
import { normalizeStreet, type Road } from "./terrain";

export type Pt = [number, number];
export type EdgeKind = "front" | "street" | "rear" | "side";

/** A lot outline in the plan's frame. Edge i runs from pts[i] to pts[i+1]. */
export type PipeKind = "storm" | "sewer" | "water";

/** A public utility main, as the city's GIS draws it (ft east/north of the house). */
export interface PipeLine {
  kind: PipeKind;
  /** Inside diameter, inches, when recorded. */
  diameterIn: number | null;
  pts: Pt[];
}

/** A strip of the lot to keep buildings off: a pipe's line and the clearance each side. */
export interface KeepClear {
  kind: PipeKind;
  label: string;
  pts: Pt[];
  halfFt: number;
}

export interface LotShape {
  /** Counter-clockwise, not closed (first point is not repeated). */
  pts: Pt[];
  kinds: EdgeKind[];
  /** Street each edge faces, when it faces one. */
  streets: (string | null)[];
  /** Utility mains crossing the lot, in the plan's frame. */
  keepClear?: KeepClear[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function polygonArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

export function bbox(pts: Pt[]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

function distToSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * Drop the tiny segments GIS uses to draw curves (Douglas–Peucker on a closed
 * ring), and return it counter-clockwise without the repeated end point.
 */
export function simplifyRing(ring: Pt[], tolFt = 1.5): Pt[] {
  let pts = ring.slice();
  if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 0.05) pts.pop();
  if (pts.length < 4) return polygonArea(pts) < 0 ? pts.reverse() : pts;
  // Anchor on the two points furthest apart so the ring splits into two open chains.
  let ia = 0, ib = 1, best = -1;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
    if (d > best) { best = d; ia = i; ib = j; }
  }
  const dp = (chain: Pt[]): Pt[] => {
    if (chain.length < 3) return chain;
    let idx = 0, max = 0;
    for (let i = 1; i < chain.length - 1; i++) {
      const d = distToSeg(chain[i], chain[0], chain[chain.length - 1]);
      if (d > max) { max = d; idx = i; }
    }
    if (max <= tolFt) return [chain[0], chain[chain.length - 1]];
    return [...dp(chain.slice(0, idx + 1)).slice(0, -1), ...dp(chain.slice(idx))];
  };
  const c1 = dp(pts.slice(ia, ib + 1));
  const c2 = dp([...pts.slice(ib), ...pts.slice(0, ia + 1)]);
  pts = [...c1.slice(0, -1), ...c2.slice(0, -1)];
  return polygonArea(pts) < 0 ? pts.reverse() : pts;
}

/** Which street, if any, each edge of an east/north ring faces. */
export function edgeStreets(ring: Pt[], roads: Road[]): (string | null)[] {
  const out: (string | null)[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let bestD = Infinity, bestName: string | null = null, bestAngle = 90;
    for (const r of roads) {
      for (let k = 0; k + 1 < r.path.length; k++) {
        const d = distToSeg(mid, r.path[k], r.path[k + 1]);
        if (d < bestD) {
          bestD = d;
          bestName = r.name || "the street";
          const ra = Math.atan2(r.path[k + 1][1] - r.path[k][1], r.path[k + 1][0] - r.path[k][0]);
          const ea = Math.atan2(b[1] - a[1], b[0] - a[0]);
          let diff = Math.abs(ra - ea) % Math.PI;
          if (diff > Math.PI / 2) diff = Math.PI - diff;
          bestAngle = (diff * 180) / Math.PI;
        }
      }
    }
    // A street edge runs alongside a road centre line roughly half a
    // right-of-way away. Short edges (corner cut-offs) only need to be close.
    const faces = len < 12 ? bestD <= 45 : bestD <= 65 && bestAngle <= 35;
    out.push(faces ? bestName : null);
  }
  return out;
}

/** East/north → the plan's frame, for a lot whose front street is on `frontSide` (a compass side, or a bearing in degrees). */
function toFrame(p: Pt, frontSide: Compass | number): Pt {
  if (typeof frontSide === "number") {
    const b = (frontSide * Math.PI) / 180;
    return [-p[0] * Math.cos(b) + p[1] * Math.sin(b), -p[0] * Math.sin(b) - p[1] * Math.cos(b)];
  }
  switch (frontSide) {
    case "S": return [p[0], p[1]];
    case "N": return [-p[0], -p[1]];
    case "E": return [p[1], -p[0]];
    case "W": return [-p[1], p[0]];
  }
}

/**
 * Build the plan-frame lot shape: rotate so the front street is at the
 * bottom, move the bounding box to the origin, and label every edge.
 */
export function buildLotShape(
  ringEN: Pt[],
  streetsByEdge: (string | null)[],
  frontStreetName: string,
  frontSide: Compass | number,
  extras: { pipes?: PipeLine[]; clearFt?: number } = {},
): LotShape {
  const rot = ringEN.map((p) => toFrame(p, frontSide));
  const bb = bbox(rot);
  const pts: Pt[] = rot.map(([x, y]) => [r1(x - bb.x0), r1(y - bb.y0)]);
  const keepClear: KeepClear[] =
    extras.clearFt && extras.clearFt > 0
      ? (extras.pipes ?? []).slice(0, 12).map((pl) => ({
          kind: pl.kind,
          label: `${pl.diameterIn ? `${pl.diameterIn}" ` : ""}${pl.kind === "storm" ? "storm drain" : pl.kind === "sewer" ? "sewer main" : "water main"}`,
          pts: pl.pts.slice(0, 20).map((p) => {
            const [x, y] = toFrame(p, frontSide);
            return [r1(x - bb.x0), r1(y - bb.y0)] as Pt;
          }),
          halfFt: extras.clearFt!,
        }))
      : [];
  const want = normalizeStreet(frontStreetName);
  const n = pts.length;
  const lens = pts.map((p, i) => Math.hypot(pts[(i + 1) % n][0] - p[0], pts[(i + 1) % n][1] - p[1]));
  // Outward normal of a counter-clockwise ring's edge is (dy, −dx).
  const outY = pts.map((p, i) => -(pts[(i + 1) % n][0] - p[0]) / (lens[i] || 1));

  const anyNamedFront = streetsByEdge.some((s) => s && want && normalizeStreet(s) === want);
  const kinds: EdgeKind[] = streetsByEdge.map((s, i) => {
    if (!s) return "side";
    // Facing a chosen edge: the front is whatever street edge looks that way.
    if (typeof frontSide === "number") return outY[i] < -0.77 ? "front" : "street";
    if (anyNamedFront) return normalizeStreet(s) === want ? "front" : "street";
    // Road data didn't name the address's street: the street edge facing the bottom is the front.
    return outY[i] < -0.5 ? "front" : "street";
  });
  // No street edge recognised at all → treat the bottom-facing edges as the front.
  if (!kinds.some((k) => k === "front")) {
    let best = -1, score = 0;
    for (let i = 0; i < n; i++) if (-outY[i] * lens[i] > score && kinds[i] !== "street") { score = -outY[i] * lens[i]; best = i; }
    if (best >= 0) kinds[best] = "front";
  }
  // Rear: the interior edge that most faces away from the front.
  let rear = -1, rearScore = 0;
  for (let i = 0; i < n; i++) {
    if (kinds[i] !== "side" || outY[i] < 0.5) continue;
    const s = outY[i] * lens[i];
    if (s > rearScore) { rearScore = s; rear = i; }
  }
  if (rear >= 0) kinds[rear] = "rear";
  return { pts, kinds, streets: streetsByEdge.map((s) => s ?? null), ...(keepClear.length ? { keepClear } : {}) };
}

/** Keep the part of `poly` on the inner side of the line through a→b moved `off` ft inward (ring is CCW). */
function clipHalfPlane(poly: Pt[], a: Pt, b: Pt, off: number): Pt[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-6 || poly.length === 0) return poly;
  // Inward normal of a CCW edge.
  const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
  const side = (p: Pt) => (p[0] - a[0]) * nx + (p[1] - a[1]) * ny - off;
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const sp = side(p), sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp >= 0) !== (sq >= 0)) {
      const t = sp / (sp - sq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out;
}

/**
 * The buildable envelope: every edge pushed inward by its own setback.
 * Exact for convex lots; for lots with inside corners it errs on the small side.
 */
export function insetShape(shape: LotShape, offsetFor: (kind: EdgeKind) => number): Pt[] {
  let poly = shape.pts.slice();
  const n = shape.pts.length;
  for (let i = 0; i < n; i++) {
    poly = clipHalfPlane(poly, shape.pts[i], shape.pts[(i + 1) % n], Math.max(0, offsetFor(shape.kinds[i])));
    if (poly.length < 3) return [];
  }
  return poly;
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function rectInside(r: Rect, poly: Pt[]): boolean {
  const e = 0.05;
  for (let i = 0; i <= 4; i++) {
    const fx = r.x + e + ((r.w - 2 * e) * i) / 4;
    const fy = r.y + e + ((r.h - 2 * e) * i) / 4;
    if (!pointInPolygon([fx, r.y + e], poly) || !pointInPolygon([fx, r.y + r.h - e], poly)) return false;
    if (!pointInPolygon([r.x + e, fy], poly) || !pointInPolygon([r.x + r.w - e, fy], poly)) return false;
  }
  return true;
}

/**
 * Place a house rectangle of about `area` sq ft inside the envelope. Prefers
 * a bar about 1.5 × as wide as deep, as near the front as it fits; shrinks
 * the area when the shape can't hold it. Null when nothing sensible fits.
 */
export function fitHouse(env: Pt[], area: number, opts: { minSide?: number; minArea?: number; avoid?: KeepClear[] } = {}): Rect | null {
  const avoid = (opts.avoid ?? []).filter((k) => k.halfFt > 0 && k.pts.length >= 2);
  const clear = (r: Rect) => avoid.every((k) => !stripHitsRect(k, r));
  if (env.length < 3 || area <= 0) return null;
  const minSide = opts.minSide ?? 20;
  const minArea = opts.minArea ?? 600;
  const bb = bbox(env);
  const ratios = [1.5, 1.25, 1.8, 1.0, 2.2, 0.8, 2.7, 0.62];
  const step = Math.max(1, Math.min(3, (bb.x1 - bb.x0) / 40));
  const cx = (bb.x0 + bb.x1) / 2;
  // Try the asked-for size, then walk down a ladder anchored to the envelope
  // (not to the ask), so two different asks that both overshoot land on the
  // same house.
  const envArea = Math.abs(polygonArea(env));
  const sizes: number[] = [area];
  for (let a = envArea; a >= minArea; a *= 0.97) if (a < area) sizes.push(a);
  for (const a of sizes) {
    if (a < minArea) break;
    for (const ratio of ratios) {
      const w = Math.sqrt(a * ratio), h = a / w;
      if (w < minSide || h < minSide || w > bb.x1 - bb.x0 || h > bb.y1 - bb.y0) continue;
      for (let y = bb.y0; y + h <= bb.y1 + 1e-6; y += step) {
        // Try positions nearest the middle first.
        let found: Rect | null = null, bestOff = Infinity;
        for (let x = bb.x0; x + w <= bb.x1 + 1e-6; x += step) {
          const off = Math.abs(x + w / 2 - cx);
          if (off < bestOff && rectInside({ x, y, w, h }, env) && clear({ x, y, w, h })) { bestOff = off; found = { x, y, w, h }; }
        }
        if (found) return { x: r1(found.x), y: r1(found.y), w: r1(w), h: r1(h) };
      }
    }
  }
  return null;
}

function segsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}

/** True when a rectangle comes within the strip's clearance of its line. */
export function stripHitsRect(k: KeepClear, r: Rect): boolean {
  const cs: Pt[] = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  for (let i = 0; i + 1 < k.pts.length; i++) {
    const a = k.pts[i], b = k.pts[i + 1];
    const inside = (p: Pt) => p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h;
    if (inside(a) || inside(b)) return true;
    for (let j = 0; j < 4; j++) {
      const c = cs[j], d = cs[(j + 1) % 4];
      if (segsCross(a, b, c, d)) return true;
      if (distToSeg(c, a, b) < k.halfFt || distToSeg(a, c, d) < k.halfFt || distToSeg(b, c, d) < k.halfFt) return true;
    }
  }
  return false;
}

/** Keep only the mains that actually run through (or right along) the lot. */
export function pipesOnLot(pipes: PipeLine[], ring: Pt[], nearFt = 3): PipeLine[] {
  const n = ring.length;
  const out: PipeLine[] = [];
  for (const pl of pipes) {
    let lenInside = 0;
    for (let i = 0; i + 1 < pl.pts.length; i++) {
      const a = pl.pts[i], b = pl.pts[i + 1];
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(segLen / 4));
      for (let s = 0; s <= steps; s++) {
        const p: Pt = [a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps];
        const near = ring.some((q, j) => distToSeg(p, q, ring[(j + 1) % n]) <= nearFt);
        if (pointInPolygon(p, ring) && !near) lenInside += segLen / (steps + 1);
      }
    }
    // A main out in the street just clips the corner at most; ignore those.
    if (lenInside >= 12) out.push(pl);
  }
  return out;
}

/** The streets a house on this lot could face: one entry per street, longest edge first. */
export function frontChoices(ringEN: Pt[], streetsByEdge: (string | null)[]): { name: string; lengthFt: number; bearing: number }[] {
  const n = ringEN.length;
  const by = new Map<string, { total: number; best: number; bearing: number }>();
  for (let i = 0; i < n; i++) {
    const s = streetsByEdge[i];
    if (!s) continue;
    const a = ringEN[i], b = ringEN[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // Outward normal of a counter-clockwise ring, as a compass bearing.
    const bearing = ((Math.atan2(b[1] - a[1], -(b[0] - a[0])) * 180) / Math.PI + 360) % 360;
    const key = normalizeStreet(s);
    const cur = by.get(key) ?? { total: 0, best: 0, bearing: 0 };
    cur.total += len;
    if (len > cur.best) { cur.best = len; cur.bearing = bearing; }
    by.set(key, cur);
  }
  const names = new Map<string, string>();
  for (const s of streetsByEdge) if (s && !names.has(normalizeStreet(s))) names.set(normalizeStreet(s), s);
  return [...by.entries()]
    .map(([k, v]) => ({ name: names.get(k) ?? k, lengthFt: Math.round(v.best), bearing: Math.round(v.bearing * 10) / 10 }))
    .sort((x, y) => y.lengthFt - x.lengthFt);
}

/**
 * A wing for an L-shaped house: the largest rectangle (up to `maxArea`) that
 * sits against the main block's left, right or back wall, inside the envelope
 * and clear of any utility strip. Null when no worthwhile wing fits.
 */
export function fitWing(env: Pt[], main: Rect, maxArea: number, opts: { avoid?: KeepClear[]; minSide?: number } = {}): Rect | null {
  if (env.length < 3 || maxArea < 150) return null;
  const minSide = opts.minSide ?? 12;
  const avoid = (opts.avoid ?? []).filter((k) => k.halfFt > 0 && k.pts.length >= 2);
  const ok = (r: Rect) => rectInside(r, env) && avoid.every((k) => !stripHitsRect(k, r));
  const bb = bbox(env);
  const step = 3;
  let best: Rect | null = null;
  let bestArea = 150;
  const consider = (r: Rect) => {
    const a = r.w * r.h;
    if (a > bestArea + 0.5) { bestArea = a; best = r; }
  };
  // Side wings: fixed against the main block's left or right wall, any height
  // that shares at least `minSide` of that wall; grow outward as far as it fits.
  for (const dir of [1, -1] as const) {
    for (let y = bb.y0; y + minSide <= bb.y1; y += step) {
      for (let h = minSide; y + h <= bb.y1 + 1e-6; h += step) {
        const shared = Math.min(y + h, main.y + main.h) - Math.max(y, main.y);
        if (shared < minSide) continue;
        const maxW = Math.min(maxArea / h, dir === 1 ? bb.x1 - (main.x + main.w) : main.x - bb.x0);
        let w = 0;
        for (let t = minSide; t <= maxW + 1e-6; t += step) {
          const r = { x: dir === 1 ? main.x + main.w : main.x - t, y, w: t, h };
          if (!ok(r)) break;
          w = t;
        }
        // Use the last of the allowance when the grid stopped just short.
        if (w >= minSide && maxW - w > 0.5 && maxW - w < step) {
          const r = { x: dir === 1 ? main.x + main.w : main.x - maxW, y, w: maxW, h };
          if (ok(r)) w = maxW;
        }
        if (w >= minSide) consider({ x: dir === 1 ? main.x + main.w : main.x - w, y, w, h });
      }
    }
  }
  // Rear wing: against the back wall, growing toward the rear lot line.
  for (let x = bb.x0; x + minSide <= bb.x1; x += step) {
    for (let w = minSide; x + w <= bb.x1 + 1e-6; w += step) {
      const shared = Math.min(x + w, main.x + main.w) - Math.max(x, main.x);
      if (shared < minSide) continue;
      const maxH = Math.min(maxArea / w, bb.y1 - (main.y + main.h));
      let h = 0;
      for (let t = minSide; t <= maxH + 1e-6; t += step) {
        if (!ok({ x, y: main.y + main.h, w, h: t })) break;
        h = t;
      }
      if (h >= minSide && maxH - h > 0.5 && maxH - h < step && ok({ x, y: main.y + main.h, w, h: maxH })) h = maxH;
      if (h >= minSide) consider({ x, y: main.y + main.h, w, h });
    }
  }
  const b = best as Rect | null;
  return b ? { x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) } : null;
}

/** Lowest boundary crossing of the vertical line x = `x` (the lot line you hit walking toward the front). */
export function frontBoundaryY(pts: Pt[], x: number): number | null {
  let lo: number | null = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a[0] <= x && b[0] >= x) || (b[0] <= x && a[0] >= x)) {
      if (Math.abs(b[0] - a[0]) < 1e-9) { lo = Math.min(lo ?? Infinity, a[1], b[1]); continue; }
      const y = a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
      lo = Math.min(lo ?? Infinity, y);
    }
  }
  return lo;
}

/** Highest boundary crossing of x = `x` (the rear lot line above that point). */
export function rearBoundaryY(pts: Pt[], x: number): number | null {
  let hi: number | null = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a[0] <= x && b[0] >= x) || (b[0] <= x && a[0] >= x)) {
      if (Math.abs(b[0] - a[0]) < 1e-9) { hi = Math.max(hi ?? -Infinity, a[1], b[1]); continue; }
      const y = a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
      hi = Math.max(hi ?? -Infinity, y);
    }
  }
  return hi;
}

/** Total length of the edges of each kind, ft. */
export function edgeLengths(shape: LotShape): { i: number; kind: EdgeKind; street: string | null; len: number }[] {
  const n = shape.pts.length;
  return shape.pts.map((p, i) => ({
    i, kind: shape.kinds[i], street: shape.streets[i],
    len: Math.hypot(shape.pts[(i + 1) % n][0] - p[0], shape.pts[(i + 1) % n][1] - p[1]),
  }));
}

/** Validate a lot shape that came over the wire. Null when it isn't a usable outline. */
export function coerceLotShape(v: unknown): LotShape | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { pts?: unknown; kinds?: unknown; streets?: unknown };
  if (!Array.isArray(o.pts) || o.pts.length < 3 || o.pts.length > 60) return null;
  const pts: Pt[] = [];
  for (const p of o.pts) {
    if (!Array.isArray(p) || p.length !== 2) return null;
    const x = Number(p[0]), y = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < -1 || y < -1 || x > 3000 || y > 3000) return null;
    pts.push([r1(x), r1(y)]);
  }
  const area = polygonArea(pts);
  if (area < 500) return null; // also rejects clockwise rings
  const KINDS: EdgeKind[] = ["front", "street", "rear", "side"];
  const kindsIn = Array.isArray(o.kinds) ? o.kinds : [];
  const streetsIn = Array.isArray(o.streets) ? o.streets : [];
  const kinds = pts.map((_, i) => (KINDS.includes(kindsIn[i] as EdgeKind) ? (kindsIn[i] as EdgeKind) : "side"));
  const streets = pts.map((_, i) => {
    const s = streetsIn[i];
    return typeof s === "string" && s.trim() ? s.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 60) : null;
  });
  if (!kinds.includes("front")) return null;
  const PIPES: PipeKind[] = ["storm", "sewer", "water"];
  const keepClear: KeepClear[] = [];
  const kc = (v as { keepClear?: unknown }).keepClear;
  if (Array.isArray(kc)) {
    for (const k of kc.slice(0, 12)) {
      if (!k || typeof k !== "object") continue;
      const q = k as { kind?: unknown; label?: unknown; pts?: unknown; halfFt?: unknown };
      const half = Number(q.halfFt);
      if (!PIPES.includes(q.kind as PipeKind) || !Array.isArray(q.pts) || !Number.isFinite(half) || half <= 0) continue;
      const line: Pt[] = [];
      for (const p of q.pts.slice(0, 20)) {
        if (!Array.isArray(p) || p.length !== 2) continue;
        const x = Number(p[0]), y = Number(p[1]);
        if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) < 4000 && Math.abs(y) < 4000) line.push([r1(x), r1(y)]);
      }
      if (line.length < 2) continue;
      keepClear.push({
        kind: q.kind as PipeKind,
        label: typeof q.label === "string" ? q.label.replace(/[\u0000-\u001f<>]/g, "").slice(0, 40) : "utility main",
        pts: line,
        halfFt: Math.min(50, r1(half)),
      });
    }
  }
  return { pts, kinds, streets, ...(keepClear.length ? { keepClear } : {}) };
}

// ─── Fetchers ────────────────────────────────────────────────────────────────

const FT_PER_DEG_LAT = 364_567.2;

/** Washington's statewide parcel layer (WaTech + the counties). */
const WA_PARCELS = "https://services.arcgis.com/jsIt88o09Q0r1j8h/arcgis/rest/services/Current_Parcels/FeatureServer/0/query";
const KING_PARCELS = "https://gismaps.kingcounty.gov/arcgis/rest/services/Property/KingCo_Parcels/MapServer/0/query";

export interface ParcelOutline {
  /** Ring in ft east/north of the query point, simplified, counter-clockwise. */
  ring: Pt[];
  areaSqft: number;
  source: string;
}

async function queryParcel(url: string, lat: number, lng: number, timeoutMs: number): Promise<Pt[] | null> {
  const q = new URLSearchParams({
    geometry: `${lng},${lat}`, geometryType: "esriGeometryPoint", inSR: "4326", outSR: "4326",
    spatialRel: "esriSpatialRelIntersects", outFields: "OBJECTID", returnGeometry: "true", f: "json",
  });
  const res = await fetch(`${url}?${q}`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return null;
  const data = (await res.json()) as { features?: { geometry?: { rings?: number[][][] } }[] };
  const rings = data.features?.[0]?.geometry?.rings;
  if (!rings?.length) return null;
  const kx = Math.cos((lat * Math.PI) / 180) * FT_PER_DEG_LAT;
  // Outer ring = the largest one.
  let best: Pt[] | null = null, bestArea = 0;
  for (const r of rings) {
    const pts: Pt[] = r.map(([x, y]) => [(x - lng) * kx, (y - lat) * FT_PER_DEG_LAT]);
    const a = Math.abs(polygonArea(pts));
    if (a > bestArea) { bestArea = a; best = pts; }
  }
  return best;
}

/**
 * The parcel under a point. Covers Washington State today (statewide layer,
 * King County's own as a fallback); elsewhere returns null and the plan
 * falls back to a rectangle.
 */
export async function fetchParcel(lat: number, lng: number, state: string, timeoutMs = 15_000): Promise<ParcelOutline | null> {
  if (state.toUpperCase() !== "WA") return null;
  const sources: [string, string][] = [[WA_PARCELS, "Washington State parcels"], [KING_PARCELS, "King County parcels"]];
  for (const [url, source] of sources) {
    try {
      const raw = await queryParcel(url, lat, lng, timeoutMs);
      if (!raw) continue;
      const ring = simplifyRing(raw).map(([x, y]) => [r1(x), r1(y)] as Pt);
      const areaSqft = Math.round(polygonArea(ring));
      // Not a house lot (a road tract, a whole subdivision) → don't draw it.
      if (ring.length < 3 || areaSqft < 800 || areaSqft > 5 * 43_560) continue;
      return { ring, areaSqft, source };
    } catch {
      // try the next source
    }
  }
  return null;
}

/** City of Bellevue's public utility mains (sewer, storm, water). */
const BELLEVUE = "https://services1.arcgis.com/EYzEZbDhXZjURPbP/arcgis/rest/services";
const BELLEVUE_MAINS: [PipeKind, string][] = [
  ["sewer", `${BELLEVUE}/Side_Sewer_Web_Layer/FeatureServer/2/query`],
  ["storm", `${BELLEVUE}/Utilities_Storm_Sewer_System/FeatureServer/17/query`],
  ["water", `${BELLEVUE}/Utilities_Water_System/FeatureServer/7/query`],
];

/**
 * Public utility mains within about 200 ft of a point. Only cities whose
 * utility GIS we know are covered (Bellevue, WA today); elsewhere this
 * returns nothing, which means "not checked", not "none".
 */
export async function fetchPipes(lat: number, lng: number, city: string, state: string, timeoutMs = 15_000): Promise<PipeLine[]> {
  if (state.toUpperCase() !== "WA" || city.trim().toUpperCase() !== "BELLEVUE") return [];
  const kx = Math.cos((lat * Math.PI) / 180) * FT_PER_DEG_LAT;
  const span = 200;
  const env = [lng - span / kx, lat - span / FT_PER_DEG_LAT, lng + span / kx, lat + span / FT_PER_DEG_LAT].join(",");
  const results = await Promise.allSettled(
    BELLEVUE_MAINS.map(async ([kind, url]) => {
      const q = new URLSearchParams({
        geometry: env, geometryType: "esriGeometryEnvelope", inSR: "4326", outSR: "4326",
        spatialRel: "esriSpatialRelIntersects", outFields: "DIAMETER,Status", returnGeometry: "true", f: "json",
      });
      const res = await fetch(`${url}?${q}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return [] as PipeLine[];
      const data = (await res.json()) as { features?: { attributes?: { DIAMETER?: number | null; Status?: string | null }; geometry?: { paths?: number[][][] } }[] };
      const out: PipeLine[] = [];
      for (const f of data.features ?? []) {
        const status = (f.attributes?.Status ?? "").toLowerCase();
        if (status.includes("abandon") || status.includes("decommission") || status.includes("removed")) continue;
        const d = Number(f.attributes?.DIAMETER);
        for (const path of f.geometry?.paths ?? []) {
          if (path.length < 2) continue;
          out.push({ kind, diameterIn: Number.isFinite(d) && d > 0 ? d : null, pts: path.map(([x, y]) => [r1((x - lng) * kx), r1((y - lat) * FT_PER_DEG_LAT)] as Pt) });
        }
      }
      return out;
    }),
  );
  return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
}

/** True when this city's utility mains can be looked up. */
export function pipesCovered(city: string, state: string): boolean {
  return state.toUpperCase() === "WA" && city.trim().toUpperCase() === "BELLEVUE";
}

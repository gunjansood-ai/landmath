/**
 * A plain 3D block model of the house on its lot, drawn from one camera.
 *
 * The image model follows a picture far better than a paragraph: handed a
 * labelled 2D plan it invents its own house, handed a block model from the
 * right viewpoint it re-skins what it sees. So every render is given this
 * massing view as its geometry: the real lot outline, the streets, the slope
 * of the ground, and the house as boxes (main block, wing, storeys, roof
 * form, garage doors, front door). The same model drives every view, which is
 * what keeps the shape consistent from picture to picture.
 *
 * Pure geometry → SVG. Plan frame: x to the right along the front street,
 * y back from the front lot line, z up; feet throughout.
 */

import { effectiveRoof, type DesignPicks, type Rect, type SitePlan, type ViewId } from "./types";

type V3 = [number, number, number];

interface Face {
  pts: V3[];
  fill: string;
  stroke?: string;
  strokeW?: number;
  /** Drawn in order before any building face. */
  ground?: number;
  /** Lines and panels drawn straight after this face (doors, floor lines). */
  decals?: { pts: V3[]; fill?: string; stroke?: string; strokeW?: number; closed?: boolean }[];
  /** Outward normal, for hiding faces that look away and for shading. */
  n?: V3;
}

/** Colour of the garage doors on the model (named in the brief). */
export const GARAGE_DOOR = "#1f6fa8";
/** Colour of the sliding glass doors on the model's garden face. */
export const GARDEN_GLASS = "#a9dcec";

const OUT_W = 1536;
const OUT_H = 1024;
const STOREY = 10;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

function shade(hex: string, k: number): string {
  const c = (i: number) => Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * k)));
  return `#${[1, 3, 5].map((i) => c(i).toString(16).padStart(2, "0")).join("")}`;
}

const LIGHT = norm([-0.45, -0.6, 0.66]);
const lit = (hex: string, n: V3) => shade(hex, 0.62 + 0.38 * Math.max(0, dot(n, LIGHT)));

export interface MassingCamera {
  eye: V3;
  target: V3;
  /** Horizontal field of view, degrees. */
  fov: number;
}

/** Where each view's camera stands, matching the numbered cameras on the plan. */
export function cameraFor(view: ViewId, plan: SitePlan, picks: DesignPicks, ground: (x: number, y: number) => number, floorZ: number): MassingCamera {
  const W = plan.lot.w, D = plan.lot.d;
  const h = plan.house;
  const top = floorZ + picks.levels * STOREY;
  const centre: V3 = [h.x + h.w / 2, h.y + h.h / 2, floorZ + (top - floorZ) * 0.4];
  if (view === "birdseye") {
    // High over the front, looking almost straight down: the whole lot and its streets.
    const S = Math.max(W, D) + 70;
    return { eye: [W / 2, D / 2 - S * 0.42, S * 1.15], target: [W / 2, D / 2 + S * 0.03, ground(W / 2, D / 2)], fov: 52 };
  }
  const cam = plan.cameras.find((c) => c.viewId === view) ?? plan.cameras[0];
  if (view === "aerial") {
    // Drone: pulled back along the plan camera's bearing, about 85 ft up.
    const dx = cam.x - centre[0], dy = cam.y - centre[1];
    const l = Math.hypot(dx, dy) || 1;
    const back = Math.max(W, D) * 0.75 + 40;
    return { eye: [centre[0] + (dx / l) * back, centre[1] + (dy / l) * back, floorZ + 85], target: [centre[0], centre[1], floorZ + 4], fov: 55 };
  }
  const eye: V3 = [cam.x, cam.y, ground(cam.x, cam.y) + 5.5];
  const fov = view === "front" ? 46 : view === "garden" ? 68 : 58;
  // Look almost level, as a photographer keeping the verticals straight would.
  return { eye, target: [cam.tx, cam.ty, eye[2] + Math.min(6, (top - eye[2]) * 0.3)], fov };
}

function boxFaces(r: Rect, ground: (x: number, y: number) => number, top: number, wall: string): Face[] {
  const c: [number, number][] = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  const normals: V3[] = [[0, -1, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0]];
  return c.map((a, i) => {
    const b = c[(i + 1) % 4];
    return {
      // Walls run down to the ground at each corner, so a slope shows as more wall on the low side.
      pts: [[a[0], a[1], ground(a[0], a[1])], [b[0], b[1], ground(b[0], b[1])], [b[0], b[1], top], [a[0], a[1], top]] as V3[],
      fill: lit(wall, normals[i]),
      stroke: "#4a4a48",
      strokeW: 1.4,
      n: normals[i],
      decals: [],
    };
  });
}

function roofFaces(r: Rect, top: number, roof: ReturnType<typeof effectiveRoof>, color: string): Face[] {
  const x0 = r.x, x1 = r.x + r.w, y0 = r.y, y1 = r.y + r.h;
  const flat = (z: number): Face => ({ pts: [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], fill: lit(color, [0, 0, 1]), stroke: "#3a3a38", strokeW: 1.4, n: [0, 0, 1] });
  if (roof === "flat") return [flat(top + 1)];
  if (roof === "shed") {
    const rise = Math.min(5, r.h * 0.12);
    const n = norm([0, -rise, r.h]);
    return [{ pts: [[x0, y0, top + 0.5], [x1, y0, top + 0.5], [x1, y1, top + 0.5 + rise], [x0, y1, top + 0.5 + rise]], fill: lit(color, n), stroke: "#3a3a38", strokeW: 1.4, n }];
  }
  // Ridge along the longer side.
  const alongX = r.w >= r.h;
  const half = (alongX ? r.h : r.w) / 2;
  const rise = Math.min(9, half * 0.5);
  const inset = roof === "hip" ? Math.min(half, (alongX ? r.w : r.h) / 2 - 1) : 0;
  const z = top, zr = top + rise;
  const faces: Face[] = [];
  const quad = (pts: V3[], n: V3) => faces.push({ pts, fill: lit(color, norm(n)), stroke: "#3a3a38", strokeW: 1.4, n: norm(n) });
  if (alongX) {
    const ym = (y0 + y1) / 2, a = x0 + inset, b = x1 - inset;
    quad([[x0, y0, z], [x1, y0, z], [b, ym, zr], [a, ym, zr]], [0, -rise, half]);
    quad([[x1, y1, z], [x0, y1, z], [a, ym, zr], [b, ym, zr]], [0, rise, half]);
    quad([[x0, y1, z], [x0, y0, z], [a, ym, zr]], [-(inset ? rise : 1), 0, inset]);
    quad([[x1, y0, z], [x1, y1, z], [b, ym, zr]], [inset ? rise : 1, 0, inset]);
  } else {
    const xm = (x0 + x1) / 2, a = y0 + inset, b = y1 - inset;
    quad([[x0, y1, z], [x0, y0, z], [xm, a, zr], [xm, b, zr]], [-rise, 0, half]);
    quad([[x1, y0, z], [x1, y1, z], [xm, b, zr], [xm, a, zr]], [rise, 0, half]);
    quad([[x0, y0, z], [x1, y0, z], [xm, a, zr]], [0, -(inset ? rise : 1), inset]);
    quad([[x1, y1, z], [x0, y1, z], [xm, b, zr]], [0, inset ? rise : 1, inset]);
  }
  return faces;
}

/** The scene: ground, streets, lot, driveway and the house as boxes. */
function buildScene(plan: SitePlan, picks: DesignPicks): { faces: Face[]; ground: (x: number, y: number) => number; floorZ: number; mustSee: V3[]; lotPts: V3[] } {
  const W = plan.lot.w, D = plan.lot.d;
  const crossRise = picks.crossRiseFt ?? 0, depthRise = picks.depthRiseFt ?? 0;
  // The measured slope as one tilted plane across the lot.
  const ground = (x: number, y: number) => crossRise * (x / W - 0.5) + depthRise * (y / D - 0.5);
  const g = (x: number, y: number, lift = 0): V3 => [x, y, ground(x, y) + lift];
  const faces: Face[] = [];

  const FAR = 700;
  faces.push({ pts: [g(-FAR, -FAR), g(W + FAR, -FAR), g(W + FAR, D + FAR), g(-FAR, D + FAR)], fill: "#c5d1bb", ground: 0 });

  // Streets: a band outside every street-facing lot edge.
  const road = (a: [number, number], b: [number, number], ext: number) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const tx = (b[0] - a[0]) / len, ty = (b[1] - a[1]) / len;
    const nx = ty, ny = -tx; // outward for a counter-clockwise outline
    const p = (base: [number, number], along: number, out: number) => g(base[0] + tx * along + nx * out, base[1] + ty * along + ny * out, 0.05);
    faces.push({ pts: [p(a, -ext, 12), p(b, ext, 12), p(b, ext, 44), p(a, -ext, 44)], fill: "#8f8f8c", ground: 1 });
  };
  const shape = plan.shape;
  if (shape && shape.kinds.some((k) => k === "front" || k === "street")) {
    const n = shape.pts.length;
    for (let i = 0; i < n; i++) {
      if (shape.kinds[i] !== "front" && shape.kinds[i] !== "street") continue;
      const prev = shape.kinds[(i - 1 + n) % n], next = shape.kinds[(i + 1) % n];
      const open = (k: string) => k !== "front" && k !== "street";
      // Run on past the lot where the street continues; just overlap at corners.
      road(shape.pts[i], shape.pts[(i + 1) % n], open(prev) || open(next) ? 260 : 46);
    }
  } else {
    faces.push({ pts: [g(-FAR, -44, 0.05), g(W + FAR, -44, 0.05), g(W + FAR, -12, 0.05), g(-FAR, -12, 0.05)], fill: "#8f8f8c", ground: 1 });
    if (picks.cornerLot) {
      const x0 = picks.sideStreetOn === "left" ? -44 : W + 12;
      faces.push({ pts: [g(x0, -FAR, 0.05), g(x0 + 32, -FAR, 0.05), g(x0 + 32, D + FAR, 0.05), g(x0, D + FAR, 0.05)], fill: "#8f8f8c", ground: 1 });
    }
  }

  // The lot, with its boundary drawn so its shape reads from above.
  const outline: [number, number][] = shape ? shape.pts : [[0, 0], [W, 0], [W, D], [0, D]];
  faces.push({ pts: outline.map(([x, y]) => g(x, y, 0.1)), fill: "#a8cd8e", stroke: "#2f4a22", strokeW: 3, ground: 2 });

  if (plan.driveway) {
    const d = plan.driveway;
    const y0 = d.from === "front" ? d.y - 13 : d.y;
    faces.push({ pts: [g(d.x, y0, 0.15), g(d.x + d.w, y0, 0.15), g(d.x + d.w, d.y + d.h, 0.15), g(d.x, d.y + d.h, 0.15)], fill: "#dcd9d1", stroke: "#a9a69e", strokeW: 1, ground: 3 });
  }

  // A terrace along the back of the main block.
  {
    const h = plan.house;
    const depth = Math.min(14, Math.max(0, (shape ? D : D) - (h.y + h.h) - 4));
    if (h.w > 2 && depth >= 6) {
      const x0 = h.x + h.w * 0.12, x1 = h.x + h.w * 0.88, y0 = h.y + h.h, y1 = y0 + depth;
      faces.push({ pts: [g(x0, y0, 0.2), g(x1, y0, 0.2), g(x1, y1, 0.2), g(x0, y1, 0.2)], fill: "#e3ddd0", stroke: "#a9a69e", strokeW: 1, ground: 3 });
    }
  }

  // The house. One floor level for every block; on a slope the low side
  // shows more wall, and a lower level opens there.
  const blocks: Rect[] = [plan.house, ...(plan.wing ? [plan.wing] : [])].filter((r) => r.w > 1 && r.h > 1);
  const cornersZ = blocks.flatMap((r) => [ground(r.x, r.y), ground(r.x + r.w, r.y), ground(r.x + r.w, r.y + r.h), ground(r.x, r.y + r.h)]);
  const hi = cornersZ.length ? Math.max(...cornersZ) : 0, lo = cornersZ.length ? Math.min(...cornersZ) : 0;
  const floorZ = picks.basement ? Math.max(hi + 0.5, lo + 9) : hi + 0.5;
  const top = floorZ + picks.levels * STOREY;
  const roof = effectiveRoof(picks);

  for (const r of blocks) {
    const walls = boxFaces(r, ground, top, "#efe9dd");
    for (const w of walls) {
      const [a, b] = w.pts;
      const lines: number[] = [];
      for (let k = 1; k < picks.levels; k++) lines.push(floorZ + k * STOREY);
      if (floorZ - Math.min(a[2], b[2]) > 3) lines.push(floorZ); // exposed lower level
      for (const z of lines) w.decals!.push({ pts: [[a[0], a[1], z], [b[0], b[1], z]], stroke: "#6b6a66", strokeW: 1.6 });
    }
    // Street face (y = r.y): garage doors and the front door, pushed a hair off the wall.
    const front = walls[0];
    const off = r.y - 0.08;
    if (r === plan.house) {
      const gar = plan.garage;
      if (gar && picks.garageBays > 0 && picks.garageDoors === "front" && Math.abs(gar.y - r.y) < 0.5) {
        const bays = picks.garageBays;
        const gap = 1.6;
        const dw = (gar.w - gap * (bays + 1)) / bays;
        for (let i = 0; i < bays; i++) {
          const x0 = gar.x + gap + i * (dw + gap);
          // Bright blue with panel joints, so they can't be read as wall or window.
          front.decals!.push({ pts: [[x0, off, floorZ], [x0 + dw, off, floorZ], [x0 + dw, off, floorZ + 8], [x0, off, floorZ + 8]], fill: GARAGE_DOOR, stroke: "#0f3a57", strokeW: 2.2, closed: true });
          for (const z of [2, 4, 6]) front.decals!.push({ pts: [[x0, off - 0.02, floorZ + z], [x0 + dw, off - 0.02, floorZ + z]], stroke: "#0f3a57", strokeW: 1.4 });
        }
      }
      const ex = plan.entry.x;
      front.decals!.push({ pts: [[ex - 2, off, floorZ], [ex + 2, off, floorZ], [ex + 2, off, floorZ + 8], [ex - 2, off, floorZ + 8]], fill: "#9b5a2a", stroke: "#4a2a12", strokeW: 1.4, closed: true });
    }
    // Garden face (y = r.y + r.h) of the main block: big sliding glass doors
    // onto a terrace, so the back reads as the back and not as a blank wall.
    if (r === plan.house) {
      const rear = walls[2];
      const yb = r.y + r.h + 0.08;
      const span = r.w * 0.62, x0 = r.x + (r.w - span) / 2;
      const n = Math.max(2, Math.min(4, Math.round(span / 12)));
      const gap = 1.2, pw = (span - gap * (n - 1)) / n;
      for (let i = 0; i < n; i++) {
        const a = x0 + i * (pw + gap);
        rear.decals!.push({ pts: [[a + pw, yb, floorZ], [a, yb, floorZ], [a, yb, floorZ + 8.5], [a + pw, yb, floorZ + 8.5]], fill: GARDEN_GLASS, stroke: "#2c6f80", strokeW: 2, closed: true });
      }
    }
    faces.push(...walls, ...roofFaces(r, top, roof, "#6f747b"));
  }
  // Points every picture must keep in frame: the corners of the building, top and bottom.
  const mustSee: V3[] = blocks.flatMap((r) =>
    ([[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]] as [number, number][]).flatMap(([x, y]) => [[x, y, ground(x, y)] as V3, [x, y, top + 2] as V3]),
  );
  return { faces, ground, floorZ, mustSee, lotPts: outline.map(([x, y]) => g(x, y)) };
}

/** Clip a polygon to the part in front of the camera (camera-space z ≥ near). */
function clipNear(pts: V3[], near: number, closed: boolean): V3[] {
  const out: V3[] = [];
  const n = pts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const ain = a[2] >= near, bin = b[2] >= near;
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (near - a[2]) / (b[2] - a[2]);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), near]);
    }
  }
  if (!closed && pts[n - 1][2] >= near) out.push(pts[n - 1]);
  return out;
}

/**
 * The block model as an SVG, 3:2, seen from the given view's camera.
 * Empty string when there is no house to draw.
 */
export function massingSvg(view: ViewId, plan: SitePlan, picks: DesignPicks): string {
  if (plan.house.w < 2 || plan.house.h < 2) return "";
  const { faces, ground, floorZ, mustSee, lotPts } = buildScene(plan, picks);
  const cam = cameraFor(view, plan, picks, ground, floorZ);
  const overhead = view === "aerial" || view === "birdseye";
  // Overhead views must show the whole lot; the others the whole building.
  const keep = overhead ? [...mustSee, ...lotPts] : mustSee;
  let f: V3 = [0, 1, 0], r: V3 = [1, 0, 0], u: V3 = [0, 0, 1];
  let toCam = (p: V3): V3 => p;
  const focal = OUT_W / 2 / Math.tan((cam.fov * Math.PI) / 360);
  // Step the camera straight back until everything that must be seen is in frame.
  for (let step = 0; step < 60; step++) {
    f = norm(sub(cam.target, cam.eye));
    r = norm(cross(f, [0, 0, 1]));
    u = cross(r, f);
    const eye = cam.eye, rr = r, uu = u, ff = f;
    toCam = (p: V3): V3 => {
      const d = sub(p, eye);
      return [dot(d, rr), dot(d, uu), dot(d, ff)];
    };
    const fits = keep.every((p) => {
      const c = toCam(p);
      if (c[2] < 4) return false;
      const sx = OUT_W / 2 + (focal * c[0]) / c[2], sy = OUT_H / 2 - (focal * c[1]) / c[2];
      return sx > OUT_W * 0.06 && sx < OUT_W * 0.94 && sy > OUT_H * 0.08 && sy < OUT_H * 0.9;
    });
    if (fits) break;
    const back = Math.max(4, Math.hypot(...sub(cam.target, cam.eye)) * 0.07);
    const ex = cam.eye[0] - f[0] * back, ey = cam.eye[1] - f[1] * back;
    // Ground cameras stay at eye height; overhead ones rise as they pull back.
    cam.eye = [ex, ey, overhead ? cam.eye[2] - f[2] * back : ground(ex, ey) + 5.5];
  }
  const NEAR = 1.5;
  const proj = (p: V3) => `${(OUT_W / 2 + (focal * p[0]) / p[2]).toFixed(1)},${(OUT_H / 2 - (focal * p[1]) / p[2]).toFixed(1)}`;
  const draw = (pts: V3[], o: { fill?: string; stroke?: string; strokeW?: number; closed?: boolean }): string => {
    const closed = o.closed !== false && pts.length > 2;
    const c = clipNear(pts.map(toCam), NEAR, closed);
    if (c.length < 2 || (closed && c.length < 3)) return "";
    const d = c.map(proj).join(" ");
    const style = `fill="${closed ? o.fill ?? "none" : "none"}" stroke="${o.stroke ?? "none"}" stroke-width="${o.strokeW ?? 0}" stroke-linejoin="round"`;
    return closed ? `<polygon points="${d}" ${style}/>` : `<polyline points="${d}" ${style}/>`;
  };

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${OUT_W} ${OUT_H}" width="${OUT_W}" height="${OUT_H}">`,
    `<rect width="${OUT_W}" height="${OUT_H}" fill="#dce9f4"/>`,
  ];
  for (const face of faces.filter((x) => x.ground !== undefined).sort((a, b) => a.ground! - b.ground!)) {
    parts.push(draw(face.pts, face));
  }
  // Building faces: hide the ones facing away, then paint far to near.
  const centre = (pts: V3[]): V3 => [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length, pts.reduce((a, p) => a + p[2], 0) / pts.length];
  const visible = faces
    .filter((x) => x.ground === undefined)
    .map((x) => ({ x, c: centre(x.pts) }))
    .filter(({ x, c }) => !x.n || dot(x.n, sub(cam.eye, c)) > 0)
    .sort((a, b) => Math.hypot(...sub(b.c, cam.eye)) - Math.hypot(...sub(a.c, cam.eye)));
  for (const { x } of visible) {
    parts.push(draw(x.pts, x));
    for (const dcl of x.decals ?? []) parts.push(draw(dcl.pts, dcl));
  }
  parts.push("</svg>");
  return parts.filter(Boolean).join("");
}

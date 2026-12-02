/**
 * Site context for the renderings: how the ground slopes and which way the
 * lot faces.
 *
 *   • Ground elevations come from the USGS 3D Elevation Program (bare-earth
 *     lidar, US-wide, no key). We sample a small grid around the house and
 *     fit a plane, which gives a slope and a direction.
 *   • Street geometry comes from the US Census TIGER road lines (US-wide, no
 *     key). The nearest stretch of the address's street tells us which side
 *     the front is on, and whether another street meets it opposite the lot
 *     (a T-junction).
 *
 * The maths is pure and tested; the two fetchers are thin. Both sources are
 * approximate at lot scale: good for "rises about 9 ft to the right", not for
 * a grading plan.
 */

import type { Compass } from "./types";
import type { PipeLine } from "./parcel";

const FT_PER_DEG_LAT = 364_567.2;
const M_TO_FT = 3.28084;

export interface GroundSample {
  /** Feet east of the house point. */
  x: number;
  /** Feet north of the house point. */
  y: number;
  /** Ground elevation, ft. */
  z: number;
}

export interface GroundFit {
  /** Rise in ft per ft going east / north. */
  gx: number;
  gy: number;
  /** Steepest slope, percent. */
  slopePct: number;
  /** Compass bearing (0 = N, 90 = E) of the UPHILL direction. */
  uphillBearing: number;
  /** Highest minus lowest sample, ft. */
  reliefFt: number;
  /** How far samples sit from the fitted plane (RMS, ft): high = lumpy ground. */
  roughnessFt: number;
  centerFt: number;
  samples: number;
}

/** Least-squares plane through the samples. Null when there are too few. */
export function fitGround(samples: GroundSample[]): GroundFit | null {
  const pts = samples.filter((s) => Number.isFinite(s.z));
  if (pts.length < 4) return null;
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n;
  const my = pts.reduce((a, p) => a + p.y, 0) / n;
  const mz = pts.reduce((a, p) => a + p.z, 0) / n;
  let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0;
  for (const p of pts) {
    const dx = p.x - mx, dy = p.y - my, dz = p.z - mz;
    sxx += dx * dx; sxy += dx * dy; syy += dy * dy; sxz += dx * dz; syz += dy * dz;
  }
  const det = sxx * syy - sxy * sxy;
  if (Math.abs(det) < 1e-6) return null;
  const gx = (sxz * syy - syz * sxy) / det;
  const gy = (syz * sxx - sxz * sxy) / det;
  let ss = 0;
  for (const p of pts) {
    const r = p.z - (mz + gx * (p.x - mx) + gy * (p.y - my));
    ss += r * r;
  }
  const zs = pts.map((p) => p.z);
  return {
    gx, gy,
    slopePct: Math.hypot(gx, gy) * 100,
    uphillBearing: (Math.atan2(gx, gy) * 180 / Math.PI + 360) % 360,
    reliefFt: Math.max(...zs) - Math.min(...zs),
    roughnessFt: Math.sqrt(ss / n),
    centerFt: mz - gx * mx - gy * my,
    samples: n,
  };
}

/** Unit vectors (east, north) for "to the right" and "toward the back",
 *  standing in the front street facing the house. */
export function lotAxes(frontSide: Compass | number): { right: [number, number]; back: [number, number] } {
  if (typeof frontSide === "number") {
    // `frontSide` is the compass bearing from the house toward its front street.
    const b = (frontSide * Math.PI) / 180;
    return { right: [-Math.cos(b), Math.sin(b)], back: [-Math.sin(b), -Math.cos(b)] };
  }
  switch (frontSide) {
    case "S": return { right: [1, 0], back: [0, 1] };
    case "N": return { right: [-1, 0], back: [0, -1] };
    case "E": return { right: [0, 1], back: [-1, 0] };
    case "W": return { right: [0, -1], back: [1, 0] };
  }
}

export interface LotSlope {
  /** Rise from the lot's left edge to its right edge, ft (+ = right is higher). */
  crossRiseFt: number;
  /** Rise from the street to the rear lot line, ft (+ = the back is higher). */
  depthRiseFt: number;
}

/** The plane's slope expressed across this lot, as seen from the front street. */
export function slopeAcrossLot(
  fit: Pick<GroundFit, "gx" | "gy">,
  frontSide: Compass | number,
  frontageFt: number,
  depthFt: number,
): LotSlope {
  const { right, back } = lotAxes(frontSide);
  const half = (n: number) => Math.round(n * 2) / 2;
  return {
    crossRiseFt: half((fit.gx * right[0] + fit.gy * right[1]) * frontageFt),
    depthRiseFt: half((fit.gx * back[0] + fit.gy * back[1]) * depthFt),
  };
}

export type TerrainClass = "flat" | "gentle" | "steep";

/** Below this, a rise across the lot is not worth showing. */
export const LEVEL_FT = 1.5;

export function classifyTerrain(crossRiseFt: number, depthRiseFt: number, frontageFt: number, depthFt: number): TerrainClass {
  if (Math.abs(crossRiseFt) < LEVEL_FT && Math.abs(depthRiseFt) < LEVEL_FT) return "flat";
  const pct = Math.hypot(crossRiseFt / Math.max(1, frontageFt), depthRiseFt / Math.max(1, depthFt)) * 100;
  return pct >= 12 ? "steep" : "gentle";
}

// ─── Streets ─────────────────────────────────────────────────────────────────

export interface Road {
  name: string;
  /** Polyline in ft east/north of the house point. */
  path: [number, number][];
}

const DIRS: Record<string, string> = {
  NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W",
  NORTHEAST: "NE", NORTHWEST: "NW", SOUTHEAST: "SE", SOUTHWEST: "SW",
};
const SUFFIX: Record<string, string> = {
  STREET: "ST", AVENUE: "AVE", BOULEVARD: "BLVD", DRIVE: "DR", ROAD: "RD", LANE: "LN", COURT: "CT",
  PLACE: "PL", WAY: "WAY", CIRCLE: "CIR", TERRACE: "TER", PARKWAY: "PKWY", HIGHWAY: "HWY", TRAIL: "TRL",
};

/** "Northeast 26th Street" and "NE 26th St" compare equal. */
export function normalizeStreet(s: string): string {
  return s
    .toUpperCase()
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => DIRS[w] ?? SUFFIX[w] ?? w)
    .join(" ");
}

function nearestOnSegment(a: [number, number], b: [number, number]): { x: number; y: number; d: number } {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / len2));
  const x = a[0] + t * dx, y = a[1] + t * dy;
  return { x, y, d: Math.hypot(x, y) };
}

function nearestOnRoad(r: Road): { x: number; y: number; d: number } | null {
  let best: { x: number; y: number; d: number } | null = null;
  for (let i = 0; i + 1 < r.path.length; i++) {
    const n = nearestOnSegment(r.path[i], r.path[i + 1]);
    if (!best || n.d < best.d) best = n;
  }
  return best;
}

export interface StreetContext {
  /** Which way the front street lies from the house. */
  frontSide: Compass;
  /** Name as the road data has it. */
  name: string;
  distanceFt: number;
  /** True when the address's own street was found close by (not just the nearest road). */
  matched: boolean;
  /** Another street ends at (or crosses) the front street directly opposite the lot. */
  facingStreet: string | null;
}

/**
 * Which side the front street is on, from the road lines near the house.
 * `streetName` is the address's street; without a match we fall back to the
 * nearest road and say so.
 */
export function readStreets(roads: Road[], streetName: string, frontageFt = 80): StreetContext | null {
  const want = normalizeStreet(streetName);
  const near = roads
    .map((r) => ({ r, n: nearestOnRoad(r) }))
    .filter((c): c is { r: Road; n: { x: number; y: number; d: number } } => c.n !== null)
    .sort((a, b) => a.n.d - b.n.d);
  if (near.length === 0) return null;
  const hit = want ? near.find((c) => normalizeStreet(c.r.name) === want && c.n.d <= 350) : undefined;
  const front = hit ?? near[0];
  if (front.n.d > 350 || front.n.d < 5) return null;
  const { x, y } = front.n;
  const frontSide: Compass = Math.abs(x) > Math.abs(y) ? (x > 0 ? "E" : "W") : y > 0 ? "N" : "S";

  // A T-junction: some other road touches the front street within the lot's
  // frontage, and runs off on the far side of the street from the house.
  const ux = x / front.n.d, uy = y / front.n.d; // house → street
  const span = frontageFt / 2 + 10; // a corner lot's side street sits further out than this
  let facingStreet: string | null = null;
  for (const c of near) {
    if (c.r === front.r || normalizeStreet(c.r.name) === normalizeStreet(front.r.name)) continue;
    const touches = c.r.path.some((p) => {
      const along = Math.abs((p[0] - x) * -uy + (p[1] - y) * ux);
      const out = (p[0] - x) * ux + (p[1] - y) * uy;
      return along <= span && Math.abs(out) <= 30;
    });
    const runsAway = c.r.path.some((p) => (p[0] - x) * ux + (p[1] - y) * uy > 120);
    if (touches && runsAway) { facingStreet = c.r.name; break; }
  }
  return { frontSide, name: front.r.name, distanceFt: Math.round(front.n.d), matched: Boolean(hit), facingStreet };
}

// ─── Fetchers ────────────────────────────────────────────────────────────────

function ftPerDegLng(lat: number): number {
  return Math.cos((lat * Math.PI) / 180) * FT_PER_DEG_LAT;
}

/** Offsets (ft) of the sample grid: 5 × 5 at 30 ft, about the size of a suburban lot. */
export function gridOffsets(stepFt = 30, half = 2): [number, number][] {
  const out: [number, number][] = [];
  for (let j = -half; j <= half; j++) for (let i = -half; i <= half; i++) out.push([i * stepFt, j * stepFt]);
  return out;
}

const USGS_SAMPLES =
  "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples";
const TIGER_ROADS =
  "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8/query";

export async function fetchGround(lat: number, lng: number, timeoutMs = 30_000): Promise<GroundSample[]> {
  const kx = ftPerDegLng(lat);
  const offs = gridOffsets();
  const geometry = JSON.stringify({
    points: offs.map(([dx, dy]) => [+(lng + dx / kx).toFixed(7), +(lat + dy / FT_PER_DEG_LAT).toFixed(7)]),
    spatialReference: { wkid: 4326 },
  });
  const q = new URLSearchParams({ geometry, geometryType: "esriGeometryMultipoint", returnFirstValueOnly: "true", f: "json" });
  const res = await fetch(`${USGS_SAMPLES}?${q}`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`USGS elevation service returned ${res.status}`);
  const data = (await res.json()) as { samples?: { locationId: number; value: string }[] };
  const out: GroundSample[] = [];
  for (const s of data.samples ?? []) {
    const m = Number(s.value);
    const o = offs[s.locationId];
    // The service reports "NoData" and large negatives where it has no coverage.
    if (!o || !Number.isFinite(m) || m < -500 || m > 9000) continue;
    out.push({ x: o[0], y: o[1], z: m * M_TO_FT });
  }
  return out;
}

export async function fetchRoads(lat: number, lng: number, timeoutMs = 15_000): Promise<Road[]> {
  const q = new URLSearchParams({
    geometry: `${lng},${lat}`, geometryType: "esriGeometryPoint", inSR: "4326", outSR: "4326",
    distance: "130", units: "esriSRUnit_Meter", spatialRel: "esriSpatialRelIntersects",
    outFields: "NAME", returnGeometry: "true", f: "json",
  });
  const res = await fetch(`${TIGER_ROADS}?${q}`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Census road service returned ${res.status}`);
  const data = (await res.json()) as {
    features?: { attributes?: { NAME?: string | null }; geometry?: { paths?: number[][][] } }[];
  };
  const kx = ftPerDegLng(lat);
  const roads: Road[] = [];
  for (const f of data.features ?? []) {
    const name = (f.attributes?.NAME ?? "").trim();
    for (const path of f.geometry?.paths ?? []) {
      if (path.length < 2) continue;
      roads.push({ name, path: path.map(([x, y]) => [(x - lng) * kx, (y - lat) * FT_PER_DEG_LAT]) });
    }
  }
  return roads;
}

export interface SiteContext {
  ground: GroundFit | null;
  street: StreetContext | null;
  /** Real parcel outline (ft east/north of the house point), or null where no parcel layer covers the address. */
  parcel: { ring: [number, number][]; streets: (string | null)[]; areaSqft: number; source: string; pipes: PipeLine[] } | null;
  /** Plain-English reasons a part is missing. */
  notes: string[];
}

/** Everything the studio needs about the site, from the two public sources. */
export async function readSite(lat: number, lng: number, streetName: string, frontageFt?: number, state = "", city = ""): Promise<SiteContext> {
  const notes: string[] = [];
  const { fetchParcel, fetchPipes, edgeStreets, pipesOnLot } = await import("./parcel");
  const [g, r, pc, pp] = await Promise.allSettled([fetchGround(lat, lng), fetchRoads(lat, lng), fetchParcel(lat, lng, state), fetchPipes(lat, lng, city, state)]);
  const outline = pc.status === "fulfilled" ? pc.value : null;
  const parcel = outline
    ? {
        ring: outline.ring,
        streets: edgeStreets(outline.ring, r.status === "fulfilled" ? r.value : []),
        areaSqft: outline.areaSqft,
        source: outline.source,
        pipes: pp.status === "fulfilled" ? pipesOnLot(pp.value, outline.ring) : [],
      }
    : null;
  let ground: GroundFit | null = null;
  if (g.status === "fulfilled") {
    ground = fitGround(g.value);
    if (!ground) notes.push("No elevation data for this spot.");
  } else notes.push("The elevation service didn't answer.");
  let street: StreetContext | null = null;
  if (r.status === "fulfilled") {
    street = readStreets(r.value, streetName, frontageFt);
    if (!street) notes.push("Couldn't find the street next to this lot in the road data.");
  } else notes.push("The road data service didn't answer.");
  return { ground, street, parcel, notes };
}

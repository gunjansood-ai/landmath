/**
 * Neighborhood context — "what is actually built around this lot?"
 * ────────────────────────────────────────────────────────────────
 * The optimizer ranks scenarios by risk-adjusted profit. Profit alone keeps
 * surfacing products that are LEGAL but out of character for the street
 * (classic case: "SFR + 2 ADUs" in a pocket with zero ADUs within a mile).
 *
 * This module measures the built context at two fixed rings — ¼ mile (the
 * immediate street grid a buyer walks) and 1 mile (the wider comp market):
 *
 *   • Housing mix per ring from the KC parcel layer (exact counts by present
 *     use, via an ArcGIS statistics query — not a 200-parcel sample).
 *   • ADU precedent from city permit feeds. KC's present-use codes have NO
 *     ADU category (an SFR with a DADU is still "Single Family"), so parcels
 *     can never prove or disprove ADUs. Permits can — where a feed exists
 *     (Seattle, Bellevue). Elsewhere ADU precedent is "unverified".
 *
 * Types + pure helpers are client-safe; the fetchers run server-side only.
 */

const KC_PARCELS_QUERY =
  "https://gismaps.kingcounty.gov/arcgis/rest/services/Property/KingCo_PropertyInfo/MapServer/2/query";
const SEATTLE_PERMITS_URL = "https://data.seattle.gov/resource/76t5-zqzr.json";
const BELLEVUE_PERMITS_URL =
  "https://services1.arcgis.com/EYzEZbDhXZjURPbP/arcgis/rest/services/Bellevue_Permits/FeatureServer/0/query";

export const QUARTER_MILE_M = 402;
export const ONE_MILE_M = 1609;
export const ADU_PERMIT_LOOKBACK_YEARS = 5;

/** Built-housing mix inside one ring (counts of parcels by product type). */
export interface RingMix {
  radiusMiles: number;
  /** Parcels with a residential structure we could classify. */
  total: number;
  sfr: number;
  duplex: number;
  triplex: number;
  fourplex: number;
  townhome: number;
  apartment: number;
  condo: number;
}

export interface AduPrecedent {
  /** ADU / DADU permits issued inside the radius during the lookback. */
  count: number;
  radiusMiles: number;
  lookbackYears: number;
  source: "seattle_permits" | "bellevue_permits";
  /** True when the feed only partly covers the radius (point cities next to Bellevue). */
  partial?: boolean;
}

export interface NeighborhoodContext {
  quarterMile: RingMix | null;
  oneMile: RingMix | null;
  /** null = no permit feed for this city → ADU precedent cannot be verified. */
  adu: AduPrecedent | null;
}

// ─── Pure helpers ────────────────────────────────────────────────────────────

type MixKey = Exclude<keyof RingMix, "radiusMiles" | "total">;

/** KC PREUSE_DESC → product bucket (null = not a housing product we track). */
export function classifyPresentUse(desc: string | null | undefined): MixKey | null {
  if (!desc) return null;
  const d = desc.trim().toLowerCase();
  if (d.startsWith("vacant")) return null;
  if (d.startsWith("single family")) return "sfr";
  if (d.startsWith("duplex")) return "duplex";
  if (d.startsWith("triplex")) return "triplex";
  if (d.startsWith("4-plex") || d.startsWith("fourplex")) return "fourplex";
  if (d.startsWith("townhouse")) return "townhome";
  if (d.startsWith("apartment")) return "apartment";
  if (d.startsWith("condominium(res") || d === "condominium") return "condo";
  return null;
}

export function emptyRing(radiusMiles: number): RingMix {
  return { radiusMiles, total: 0, sfr: 0, duplex: 0, triplex: 0, fourplex: 0, townhome: 0, apartment: 0, condo: 0 };
}

export function ringFromStats(
  radiusMiles: number,
  rows: Array<{ desc: string | null; n: number }>,
): RingMix {
  const ring = emptyRing(radiusMiles);
  for (const r of rows) {
    const key = classifyPresentUse(r.desc);
    if (!key) continue;
    ring[key] += r.n;
    ring.total += r.n;
  }
  return ring;
}

// ─── Server-side fetchers ────────────────────────────────────────────────────

async function fetchRing(lat: number, lng: number, radiusM: number, radiusMiles: number): Promise<RingMix | null> {
  const params = new URLSearchParams({
    geometry: `${lng},${lat}`,
    geometryType: "esriGeometryPoint",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    distance: String(radiusM),
    units: "esriSRUnit_Meter",
    where: "PREUSE_DESC IS NOT NULL",
    outStatistics: JSON.stringify([
      { statisticType: "count", onStatisticField: "PIN", outStatisticFieldName: "n" },
    ]),
    groupByFieldsForStatistics: "PREUSE_DESC",
    f: "json",
  });
  try {
    const res = await fetch(`${KC_PARCELS_QUERY}?${params}`, {
      signal: AbortSignal.timeout(9_000),
      next: { revalidate: 86400 },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data.features)) return null;
    const rows = data.features.map((f: { attributes: { PREUSE_DESC: string | null; n: number } }) => ({
      desc: f.attributes.PREUSE_DESC,
      n: Number(f.attributes.n) || 0,
    }));
    return ringFromStats(radiusMiles, rows);
  } catch {
    return null;
  }
}

function cutoffDate(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - ADU_PERMIT_LOOKBACK_YEARS);
  return d.toISOString().slice(0, 10);
}

async function seattleAduPermits(lat: number, lng: number): Promise<number | null> {
  const where =
    `within_circle(location1,${lat},${lng},${ONE_MILE_M}) AND issueddate > '${cutoffDate()}' AND (` +
    `upper(description) like '% ADU%' OR upper(description) like '%DADU%' OR upper(description) like '%AADU%' ` +
    `OR upper(description) like '%ACCESSORY DWELLING%' OR upper(description) like '%BACKYARD COTTAGE%')`;
  const params = new URLSearchParams({ $select: "count(*)", $where: where });
  try {
    const res = await fetch(`${SEATTLE_PERMITS_URL}?${params}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(9_000),
      next: { revalidate: 86400 },
    });
    if (!res.ok) return null;
    const rows = await res.json();
    const n = Number(rows?.[0]?.count);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

async function bellevueAduPermits(lat: number, lng: number): Promise<number | null> {
  const params = new URLSearchParams({
    geometry: `${lng},${lat}`,
    geometryType: "esriGeometryPoint",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    distance: String(ONE_MILE_M),
    units: "esriSRUnit_Meter",
    where: `SQFOOTAGEADU > 0 AND ISSUEDDATE > DATE '${cutoffDate()}'`,
    returnCountOnly: "true",
    f: "json",
  });
  try {
    const res = await fetch(`${BELLEVUE_PERMITS_URL}?${params}`, {
      signal: AbortSignal.timeout(9_000),
      next: { revalidate: 86400 },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data.count === "number" ? data.count : null;
  } catch {
    return null;
  }
}

const BELLEVUE_ADJACENT = ["medina", "clyde hill", "yarrow point", "hunts point", "beaux arts"];

async function fetchAduPrecedent(lat: number, lng: number, city: string | null): Promise<AduPrecedent | null> {
  const c = (city ?? "").toLowerCase();
  const base = { radiusMiles: 1, lookbackYears: ADU_PERMIT_LOOKBACK_YEARS };
  if (c.includes("seattle")) {
    const count = await seattleAduPermits(lat, lng);
    return count == null ? null : { ...base, count, source: "seattle_permits" };
  }
  if (c.includes("bellevue")) {
    const count = await bellevueAduPermits(lat, lng);
    return count == null ? null : { ...base, count, source: "bellevue_permits" };
  }
  if (BELLEVUE_ADJACENT.some((k) => c.includes(k))) {
    const count = await bellevueAduPermits(lat, lng);
    return count == null ? null : { ...base, count, source: "bellevue_permits", partial: true };
  }
  return null;
}

/** Fetch both rings + ADU precedent in parallel. Never throws. */
export async function fetchNeighborhoodContext(
  lat: number,
  lng: number,
  city: string | null,
): Promise<NeighborhoodContext> {
  const [quarterMile, oneMile, adu] = await Promise.all([
    fetchRing(lat, lng, QUARTER_MILE_M, 0.25),
    fetchRing(lat, lng, ONE_MILE_M, 1),
    fetchAduPrecedent(lat, lng, city),
  ]);
  return { quarterMile, oneMile, adu };
}

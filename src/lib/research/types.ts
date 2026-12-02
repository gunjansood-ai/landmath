/**
 * Live zoning research — shared types.
 * ────────────────────────────────────
 * LandMath's hand-built registry (src/lib/zoning/registry.ts) covers 37 King
 * County cities and mostly stops at minimum lot size. To serve any US address
 * the app instead RESEARCHES the city's code on demand, saves what it finds,
 * and reuses it until it goes stale. This file is the shape of what gets
 * saved.
 *
 * Rules of the road:
 *   • Every number carries its own citation (code section + link). A value
 *     with no citation is an estimate and is labelled as one.
 *   • The cache is keyed by state + city + zone, NOT by address. One lookup
 *     of "Medina R-16" serves every R-16 lot in Medina.
 *   • Lot-specific parts (lot-size bands, corner-lot rules) are resolved per
 *     parcel at read time by resolveForLot() in resolve.ts.
 *   • The AI finds inputs; the calculator does the math. Nothing here is
 *     computed by the model except reading numbers off the code.
 */

/** How much the numbers can be trusted, shown as a badge in the UI. */
export type ResearchTier =
  | "verified"    // a person checked it against the current official code
  | "researched"  // read live from the code by the research engine, with citations
  | "estimated";  // partial / secondary data (e.g. registry carry-over, vendor table)

/** One researched value plus where it came from. */
export interface Cited<T> {
  value: T | null;
  /** Code section, e.g. "MMC 16.22.030" or "Ord. 1059 §3". */
  section?: string;
  /** Link to the section or ordinance. */
  url?: string;
  /** Short plain-English qualifier ("measured from original grade"). */
  note?: string;
}

/** Numeric dimensional standards that can vary by lot size. */
export interface DimensionalValues {
  frontSetbackFt?: number | null;
  rearSetbackFt?: number | null;
  sideSetbackFt?: number | null;
  /** Side yard facing a street on a corner lot, when the code sets one. */
  streetSideSetbackFt?: number | null;
  maxHeightFt?: number | null;
  maxLotCoveragePct?: number | null;
  maxImperviousPct?: number | null;
  maxFAR?: number | null;
}

export const DIMENSION_KEYS = [
  "frontSetbackFt",
  "rearSetbackFt",
  "sideSetbackFt",
  "streetSideSetbackFt",
  "maxHeightFt",
  "maxLotCoveragePct",
  "maxImperviousPct",
  "maxFAR",
] as const;
export type DimensionKey = (typeof DIMENSION_KEYS)[number];

/** Human labels + units for the dimension keys (UI and prompts). */
export const DIMENSION_LABELS: Record<DimensionKey, { label: string; unit: "ft" | "%" | "ratio" }> = {
  frontSetbackFt: { label: "Front setback", unit: "ft" },
  rearSetbackFt: { label: "Rear setback", unit: "ft" },
  sideSetbackFt: { label: "Side setback", unit: "ft" },
  streetSideSetbackFt: { label: "Street-side setback (corner)", unit: "ft" },
  maxHeightFt: { label: "Max height", unit: "ft" },
  maxLotCoveragePct: { label: "Max lot coverage", unit: "%" },
  maxImperviousPct: { label: "Max impervious surface", unit: "%" },
  maxFAR: { label: "Max floor-area ratio", unit: "ratio" },
};

/** Standards that apply only to lots within a size range (Medina, Mercer Island…). */
export interface LotSizeBand extends DimensionalValues {
  /** Inclusive lower bound, sqft. Omitted = no lower bound. */
  minLotSqft?: number | null;
  /** Inclusive upper bound, sqft. Omitted = no upper bound. */
  maxLotSqft?: number | null;
  section?: string;
  url?: string;
}

/** A setback that grows above a height (upper-storey stepback). */
export interface Stepback {
  appliesTo: "front" | "rear" | "side" | "streetSide";
  /** The larger setback applies to building parts above this height. */
  aboveHeightFt: number;
  setbackFt: number;
  section?: string;
  url?: string;
}

/** Something a buyer must confirm that no dataset can answer. */
export interface ResearchFlag {
  kind: "interim_ordinance" | "overlay" | "covenant" | "tree_code" | "shoreline" | "corner_lot" | "other";
  text: string;
  section?: string;
  url?: string;
}

/** Values a person verified for one specific lot size (ground truth). */
export interface VerifiedExample extends DimensionalValues {
  lotSqft: number;
  note?: string;
  verifiedAt: string; // ISO date
}

export interface ZoneRules {
  /** Official district name, e.g. "Single-Family Residence R-16". */
  zoneName?: string;
  frontSetbackFt: Cited<number>;
  rearSetbackFt: Cited<number>;
  sideSetbackFt: Cited<number>;
  streetSideSetbackFt: Cited<number>;
  maxHeightFt: Cited<number>;
  maxLotCoveragePct: Cited<number>;
  maxImperviousPct: Cited<number>;
  maxFAR: Cited<number>;
  minLotSqft: Cited<number>;
  minLotWidthFt: Cited<number>;
  /** Dwelling units allowed per lot (incl. adopted middle-housing rules). */
  maxUnitsPerLot: Cited<number>;
  /** Accessory dwelling units allowed per lot. */
  maxAdusPerLot: Cited<number>;
  /** True when setbacks/coverage depend on the lot's size (see lotSizeBands). */
  variesByLotSize: boolean;
  lotSizeBands: LotSizeBand[];
  stepbacks: Stepback[];
  /** Plain-English corner-lot rule, when the code has one. */
  cornerLotRule?: Cited<string>;
  /** How height is measured (original grade, average grade, …). */
  heightMeasurement?: Cited<string>;
  flags: ResearchFlag[];
}

export interface ResearchSource {
  title: string;
  url: string;
}

export interface CorrectionEntry {
  at: string; // ISO
  field: string;
  from: number | string | null;
  to: number | string | null;
  note?: string;
}

/** A value the research engine found that disagrees with a verified one. */
export interface ResearchConflict {
  field: string;
  verified: number | string | null;
  researched: number | string | null;
  note?: string;
}

export interface ZoningRecord {
  /** Cache key — see zoningKey(). */
  key: string;
  state: string;   // 2-letter, upper
  city: string;    // display case; "" for unincorporated
  county: string;  // display case, without "County"
  zone: string;    // normalized upper-case code
  rules: ZoneRules;
  tier: ResearchTier;
  /** 0–100. Engine self-assessment adjusted for missing fields / weak sources. */
  confidence: number;
  /** Fields a person has verified; live research never overwrites these. */
  fieldsVerified: string[];
  examples: VerifiedExample[];
  conflicts: ResearchConflict[];
  corrections: CorrectionEntry[];
  sources: ResearchSource[];
  /** One-paragraph plain-English summary of the district. */
  summary?: string;
  /** When the numbers were last read from the code (ISO). */
  fetchedAt: string;
  /** When someone last verified it (ISO), if ever. */
  verifiedAt?: string;
  /** Last time we checked the city for recent amendments (ISO). */
  lastChangeCheckAt?: string;
  /** Set when a change check found a newer ordinance; forces a refresh. */
  staleReason?: string;
  /** Last time a background refresh failed (ISO) — backs off automatic retries. */
  refreshFailedAt?: string;
  /** Where the record came from. */
  origin: "seed" | "research" | "manual";
  /** Model that did the research, when origin = research. */
  model?: string;
  schemaVersion: 1;
}

export interface ZoningQuery {
  state: string;
  city?: string | null;
  county?: string | null;
  zone?: string | null;
  lotSqft?: number | null;
  /** Street address — only used to help find the zone when it's unknown. */
  address?: string | null;
  cornerLot?: boolean;
}

/** What the page actually draws: one number per standard for THIS lot. */
export interface ResolvedZoning extends Required<DimensionalValues> {
  stepbacks: Stepback[];
  /** Which standards came from a lot-size band or a verified example. */
  basis: "base" | "band" | "verified_example";
  /** Where each resolved number came from (base citation, band, or example). */
  cites: Partial<Record<DimensionKey, { section?: string; url?: string }>>;
  /** Essential standards still unknown for this lot. */
  missing: DimensionKey[];
  /** True when nothing essential is missing. */
  complete: boolean;
}

// ─── Keys ────────────────────────────────────────────────────────────────────

export function normalizeToken(s: string | null | undefined): string {
  return (s ?? "").trim().toUpperCase().replace(/\s+/g, " ");
}

/** Zone codes are compared without spaces/hyphens: "SF 5000" == "SF-5000". */
export function normalizeZone(s: string | null | undefined): string {
  return normalizeToken(s).replace(/[\s_]+/g, "-");
}

function squash(s: string): string {
  return s.replace(/[\s\-_.]+/g, "");
}

/** Strip a trailing "County" so "King County" and "King" share a key. */
export function normalizeCounty(s: string | null | undefined): string {
  return normalizeToken(s).replace(/\s+COUNTY$/, "");
}

/**
 * zoning|WA|MEDINA|R16 — unincorporated areas use "CO:<county>" in the city slot.
 * Returns null when there isn't enough to identify a district.
 */
export function zoningKey(q: Pick<ZoningQuery, "state" | "city" | "county" | "zone">): string | null {
  const state = normalizeToken(q.state);
  const city = normalizeToken(q.city);
  const county = normalizeCounty(q.county);
  const zone = squash(normalizeZone(q.zone));
  if (!state || !zone) return null;
  const place = city && !/^UNINCORPORATED/.test(city) ? city : county ? `CO:${county}` : "";
  if (!place) return null;
  return `zoning|${state}|${place}|${zone}`;
}

export function emptyCited<T>(): Cited<T> {
  return { value: null };
}

export function emptyRules(): ZoneRules {
  return {
    frontSetbackFt: emptyCited(),
    rearSetbackFt: emptyCited(),
    sideSetbackFt: emptyCited(),
    streetSideSetbackFt: emptyCited(),
    maxHeightFt: emptyCited(),
    maxLotCoveragePct: emptyCited(),
    maxImperviousPct: emptyCited(),
    maxFAR: emptyCited(),
    minLotSqft: emptyCited(),
    minLotWidthFt: emptyCited(),
    maxUnitsPerLot: emptyCited(),
    maxAdusPerLot: emptyCited(),
    variesByLotSize: false,
    lotSizeBands: [],
    stepbacks: [],
    flags: [],
  };
}

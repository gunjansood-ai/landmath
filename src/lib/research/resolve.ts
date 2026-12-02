/**
 * Turn a cached district record into the numbers that apply to ONE lot, and
 * decide whether the cache is good enough to use as-is.
 *
 * Pure functions only — no network, no storage — so they're cheap to test.
 */

import {
  DIMENSION_KEYS,
  type DimensionKey,
  type DimensionalValues,
  type LotSizeBand,
  type ResolvedZoning,
  type ZoningRecord,
} from "./types";

/** Days before a record is re-read from the code. Codes move slowly; Medina
 *  still changed twice in 2026, hence the separate change check below. */
export const DEFAULT_TTL_DAYS = 90;
/** Minimum days between cheap "any new ordinance?" checks per district. */
export const DEFAULT_CHANGE_CHECK_DAYS = 14;
/** A verified example applies to lots within this fraction of its size. */
const EXAMPLE_TOLERANCE = 0.01;

const DAY_MS = 86_400_000;

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export function ttlDays(): number {
  return envInt("RESEARCH_TTL_DAYS", DEFAULT_TTL_DAYS);
}

export function changeCheckDays(): number {
  return envInt("RESEARCH_CHANGE_CHECK_DAYS", DEFAULT_CHANGE_CHECK_DAYS);
}

export function ageDays(iso: string | undefined, now: Date = new Date()): number {
  if (!iso) return Infinity;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return Infinity;
  return (now.getTime() - t) / DAY_MS;
}

function inBand(b: LotSizeBand, lotSqft: number): boolean {
  const lo = b.minLotSqft ?? -Infinity;
  const hi = b.maxLotSqft ?? Infinity;
  return lotSqft >= lo && lotSqft <= hi;
}

function bandWidth(b: LotSizeBand): number {
  return (b.maxLotSqft ?? Number.MAX_SAFE_INTEGER) - (b.minLotSqft ?? 0);
}

/** The narrowest lot-size band containing this lot, if any. */
export function bandForLot(record: ZoningRecord, lotSqft: number | null | undefined): LotSizeBand | null {
  if (!lotSqft || !Number.isFinite(lotSqft)) return null;
  const hits = record.rules.lotSizeBands.filter((b) => inBand(b, lotSqft));
  if (hits.length === 0) return null;
  return hits.sort((a, b) => bandWidth(a) - bandWidth(b))[0];
}

function overlay(base: Required<DimensionalValues>, over: DimensionalValues): Required<DimensionalValues> {
  const out = { ...base };
  for (const k of DIMENSION_KEYS) {
    const v = over[k];
    if (v !== undefined && v !== null && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/**
 * One number per standard for this lot.
 *
 * Precedence: verified example at (almost exactly) this lot size → lot-size
 * band → district base values. Unknowns stay null — never guessed.
 */
export function resolveForLot(
  record: ZoningRecord,
  lotSqft?: number | null,
  opts: { cornerLot?: boolean } = {},
): ResolvedZoning {
  const r = record.rules;
  let values: Required<DimensionalValues> = {
    frontSetbackFt: r.frontSetbackFt.value,
    rearSetbackFt: r.rearSetbackFt.value,
    sideSetbackFt: r.sideSetbackFt.value,
    streetSideSetbackFt: r.streetSideSetbackFt.value,
    maxHeightFt: r.maxHeightFt.value,
    maxLotCoveragePct: r.maxLotCoveragePct.value,
    maxImperviousPct: r.maxImperviousPct.value,
    maxFAR: r.maxFAR.value,
  };
  let basis: ResolvedZoning["basis"] = "base";
  const cites: ResolvedZoning["cites"] = {};
  for (const k of DIMENSION_KEYS) {
    if (r[k].section || r[k].url) cites[k] = { section: r[k].section, url: r[k].url };
  }
  const citeFrom = (src: DimensionalValues, cite: { section?: string; url?: string }) => {
    for (const k of DIMENSION_KEYS) {
      const v = src[k];
      if (v !== undefined && v !== null && (cite.section || cite.url)) cites[k] = cite;
    }
  };

  const band = bandForLot(record, lotSqft);
  if (band) {
    values = overlay(values, band);
    basis = "band";
    citeFrom(band, { section: band.section ?? r.frontSetbackFt.section, url: band.url });
  }

  if (lotSqft && Number.isFinite(lotSqft)) {
    const ex = record.examples.find(
      (e) => Math.abs(e.lotSqft - lotSqft) / lotSqft <= EXAMPLE_TOLERANCE,
    );
    if (ex) {
      values = overlay(values, ex);
      basis = "verified_example";
      citeFrom(ex, { section: `Verified by hand, ${ex.verifiedAt}`, url: record.sources[0]?.url });
    }
  }

  // A district whose standards depend on lot size, with no band or example
  // covering this lot, can't answer for it: the base numbers belong to some
  // other lot size. Null the size-dependent ones so we research, not mislead.
  if (r.variesByLotSize && basis === "base" && lotSqft) {
    const dependent = dependentKeys(record);
    for (const k of dependent) {
      values[k] = null;
      delete cites[k];
    }
  }

  const missing: DimensionKey[] = [];
  for (const k of ["frontSetbackFt", "rearSetbackFt", "sideSetbackFt", "maxHeightFt"] as const) {
    if (values[k] === null) missing.push(k);
  }
  // A district needs SOME bulk limit: coverage or FAR.
  if (values.maxLotCoveragePct === null && values.maxFAR === null) missing.push("maxLotCoveragePct");
  // A corner lot with no street-side setback on file is NOT treated as
  // incomplete: many codes simply apply the front setback to both frontages.
  void opts;

  return { ...values, stepbacks: r.stepbacks, basis, cites, missing, complete: missing.length === 0 };
}

/** Standards that some band or example overrides — i.e. the lot-size-dependent ones. */
function dependentKeys(record: ZoningRecord): DimensionKey[] {
  const keys = new Set<DimensionKey>();
  for (const src of [...record.rules.lotSizeBands, ...record.examples]) {
    for (const k of DIMENSION_KEYS) {
      const v = (src as DimensionalValues)[k];
      if (v !== undefined && v !== null) keys.add(k);
    }
  }
  return [...keys];
}

export type CacheDecision =
  | { action: "use" }
  /** Serve what we have now and re-read the code in the background. */
  | { action: "use_and_refresh"; reason: string }
  /** Nothing usable for this lot — research before answering. */
  | { action: "research"; reason: string };

export function decide(
  record: ZoningRecord | null,
  lotSqft: number | null | undefined,
  now: Date = new Date(),
  opts: { cornerLot?: boolean } = {},
): CacheDecision {
  if (!record) return { action: "research", reason: "not in cache" };
  const resolved = resolveForLot(record, lotSqft, opts);
  if (!resolved.complete) {
    return { action: "research", reason: `missing ${resolved.missing.join(", ")}` };
  }
  if (record.staleReason) return { action: "use_and_refresh", reason: record.staleReason };
  const age = ageDays(record.fetchedAt, now);
  if (age > ttlDays()) {
    return { action: "use_and_refresh", reason: `last read ${Math.round(age)} days ago` };
  }
  return { action: "use" };
}

export function needsChangeCheck(record: ZoningRecord, now: Date = new Date()): boolean {
  if (record.staleReason) return false; // already queued for a full refresh
  const last = record.lastChangeCheckAt ?? record.fetchedAt;
  return ageDays(last, now) > changeCheckDays();
}

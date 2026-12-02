/**
 * What the cache already knows on day one.
 *
 * Two sources:
 *   1. The hand-built registry (37 King County cities). It mostly holds
 *      minimum lot size and units per lot — useful, but not enough to draw an
 *      envelope, so these seeds are "estimated" and incomplete on purpose:
 *      the first real use triggers live research that fills in the setbacks.
 *   2. Districts verified by hand against the current code. Today that's
 *      Medina R-16, worked out for 7920 NE 26th St and 7611 NE 8th St in
 *      Aug–Sep 2026 under interim Ordinances 1052 and 1059.
 *
 * Seeds are built lazily for the district being asked about — there is no
 * migration step and nothing to keep in sync with the database.
 */

import { lookupZoning } from "@/lib/zoning/registry";
import {
  emptyRules,
  normalizeCounty,
  normalizeToken,
  normalizeZone,
  zoningKey,
  type ZoningQuery,
  type ZoningRecord,
} from "./types";

/** Date of the registry's last full verification pass. */
const REGISTRY_PASS_DATE = "2026-07-05T12:00:00.000Z";

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function baseRecord(q: ZoningQuery, key: string): ZoningRecord {
  return {
    key,
    state: normalizeToken(q.state),
    city: q.city ? titleCase(normalizeToken(q.city)) : "",
    county: q.county ? titleCase(normalizeCounty(q.county)) : "",
    zone: normalizeZone(q.zone),
    rules: emptyRules(),
    tier: "estimated",
    confidence: 40,
    fieldsVerified: [],
    examples: [],
    conflicts: [],
    corrections: [],
    sources: [],
    fetchedAt: REGISTRY_PASS_DATE,
    origin: "seed",
    schemaVersion: 1,
  };
}

// ─── Hand-verified districts ─────────────────────────────────────────────────

const MEDINA_CODE_URL = "https://library.municode.com/wa/medina/codes/code_of_ordinances";
const MEDINA_INTERIM = "Medina Ord. 1052 (Feb 23, 2026) as modified by Ord. 1059 (Jul 27, 2026)";

/**
 * Medina, WA · R-16 — verified for two lot sizes only:
 *   • under 10,001 sf (7611 NE 8th St, 60 × 160 ft)
 *   • 10,756 sf       (7920 NE 26th St, corner lot)
 * Front/rear setbacks and structural coverage step with lot size in Medina,
 * so nothing is asserted for other sizes — those go to live research.
 */
function medinaR16(q: ZoningQuery, key: string): ZoningRecord {
  const rec = baseRecord(q, key);
  const r = rec.rules;
  r.zoneName = "Single-Family Residence R-16";
  r.maxHeightFt = {
    value: 25,
    section: MEDINA_INTERIM,
    url: MEDINA_CODE_URL,
    note: "25 ft above original grade (28 ft above finished grade), capped at 36 ft from the lowest point. The earlier height bonus was removed by the interim ordinances.",
  };
  r.maxFAR = { value: null, note: "Not used by this code — Medina limits bulk by structural coverage only." };
  r.minLotSqft = { value: 16000, section: "Medina MMC 16.73 · R-16", url: MEDINA_CODE_URL };
  r.maxUnitsPerLot = { value: 2, section: "HB 1110 Tier 3 (2 units per lot)", url: MEDINA_CODE_URL };
  r.variesByLotSize = true;
  r.lotSizeBands = [
    {
      minLotSqft: null,
      maxLotSqft: 10000,
      frontSetbackFt: 25,
      rearSetbackFt: 25,
      sideSetbackFt: 15,
      maxLotCoveragePct: 30,
      maxImperviousPct: 55,
      section: MEDINA_INTERIM,
      url: MEDINA_CODE_URL,
    },
  ];
  r.stepbacks = [
    { appliesTo: "side", aboveHeightFt: 16, setbackFt: 20, section: MEDINA_INTERIM, url: MEDINA_CODE_URL },
  ];
  r.cornerLotRule = {
    value:
      "On a corner lot the standard front setback on both streets can be traded for 20 ft on one street frontage and 30 ft on the other (verified on a 10,756 sf lot, where the standard is 26 ft on each).",
    section: "MMC 16.22.050",
    url: MEDINA_CODE_URL,
  };
  r.heightMeasurement = {
    value: "Measured from original grade; a geotechnical survey is needed to establish it before height can be verified.",
    section: MEDINA_INTERIM,
    url: MEDINA_CODE_URL,
  };
  r.flags = [
    {
      kind: "interim_ordinance",
      text:
        "Interim controls raised side setbacks (10 ft to 15 ft), added a 20 ft side stepback above 16 ft and removed the height bonus. Published code tables online may still show the earlier numbers. Confirm what a permit filed today vests to with Medina Development Services.",
      section: MEDINA_INTERIM,
      url: MEDINA_CODE_URL,
    },
    {
      kind: "tree_code",
      text: "Medina's tree code can make removal slow or impossible; a tree survey should come before design.",
    },
    {
      kind: "other",
      text: "Structural coverage counts eaves, decks and patios over 30 inches, and pools. Fully underground structures and on-grade patios up to 30 inches are excluded.",
    },
  ];
  rec.examples = [
    {
      lotSqft: 10756,
      frontSetbackFt: 26,
      rearSetbackFt: 26,
      sideSetbackFt: 15,
      maxLotCoveragePct: 29.17,
      maxImperviousPct: 55,
      note: "7920 NE 26th St (corner lot) — worked out by hand against the interim ordinances.",
      verifiedAt: "2026-08-20",
    },
  ];
  rec.summary =
    "Medina R-16 single-family district. Setbacks and structural coverage step with lot size, and interim ordinances adopted in 2026 tightened side setbacks and height. Verified here only for lots under 10,001 sf and at 10,756 sf.";
  rec.tier = "verified";
  rec.confidence = 92;
  rec.fieldsVerified = ["maxHeightFt", "minLotSqft", "stepbacks", "lotSizeBands"];
  rec.sources = [{ title: "Medina Municipal Code (Municode)", url: MEDINA_CODE_URL }];
  rec.fetchedAt = "2026-08-20T12:00:00.000Z";
  rec.verifiedAt = "2026-08-20T12:00:00.000Z";
  rec.origin = "manual";
  return rec;
}

const VERIFIED_SEEDS: Record<string, (q: ZoningQuery, key: string) => ZoningRecord> = {
  "zoning|WA|MEDINA|R16": medinaR16,
};

// ─── Registry carry-over ─────────────────────────────────────────────────────

/**
 * Seed record for a district, or null when nothing is known about it.
 * Never touches the network or the store.
 */
export function seedFor(q: ZoningQuery): ZoningRecord | null {
  const key = zoningKey(q);
  if (!key) return null;

  const verified = VERIFIED_SEEDS[key];
  if (verified) return verified(q, key);

  const rule = lookupZoning({ state: q.state, city: q.city, code: q.zone });
  if (!rule) return null;

  const rec = baseRecord(q, key);
  const cite = { section: rule.codeSection, url: rule.codeUrl };
  const r = rec.rules;
  if (rule.minLotSqft !== null) r.minLotSqft = { value: rule.minLotSqft, ...cite };
  if (rule.middleHousingUnitsPerLot) r.maxUnitsPerLot = { value: rule.middleHousingUnitsPerLot, ...cite };
  const env = rule.envelope;
  if (env?.maxLotCoveragePct) r.maxLotCoveragePct = { value: env.maxLotCoveragePct, ...cite };
  if (env?.maxImperviousPct) r.maxImperviousPct = { value: env.maxImperviousPct, ...cite };
  if (env?.maxFAR) r.maxFAR = { value: env.maxFAR, ...cite };
  if (env?.maxHeightFt) r.maxHeightFt = { value: env.maxHeightFt, ...cite };
  if (rule.note) r.flags.push({ kind: "other", text: rule.note, ...cite });

  if (rule.verified === "verified") {
    // The July 2026 pass checked lot size and unit counts against official
    // text. Envelope numbers were carried over and are NOT treated as verified.
    if (rule.minLotSqft !== null) rec.fieldsVerified.push("minLotSqft");
    if (rule.middleHousingUnitsPerLot) rec.fieldsVerified.push("maxUnitsPerLot");
    rec.confidence = 55;
  } else if (rule.verified === "unverified") {
    rec.confidence = 25;
  }
  rec.sources = [{ title: rule.codeSection, url: rule.codeUrl }];
  rec.summary = "Carried over from LandMath's built-in zoning table. Setbacks have not been researched yet.";
  return rec;
}

/** Numbers worth handing to the research step as "previously on file — verify". */
export function hintsFrom(record: ZoningRecord | null): Record<string, number> {
  if (!record) return {};
  const out: Record<string, number> = {};
  const r = record.rules;
  const pairs: Array<[string, number | null]> = [
    ["minLotSqft", r.minLotSqft.value],
    ["maxUnitsPerLot", r.maxUnitsPerLot.value],
    ["maxHeightFt", r.maxHeightFt.value],
    ["maxLotCoveragePct", r.maxLotCoveragePct.value],
    ["maxImperviousPct", r.maxImperviousPct.value],
    ["maxFAR", r.maxFAR.value],
    ["frontSetbackFt", r.frontSetbackFt.value],
    ["rearSetbackFt", r.rearSetbackFt.value],
    ["sideSetbackFt", r.sideSetbackFt.value],
  ];
  for (const [k, v] of pairs) if (v !== null) out[k] = v;
  return out;
}

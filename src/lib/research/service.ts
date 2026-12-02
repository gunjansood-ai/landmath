/**
 * Zoning lookup orchestration: cache → seed → live research.
 *
 *   lookupZoning()   read-only. Answers from the cache (or a built-in seed),
 *                    says whether research is needed, never spends money.
 *   researchNow()    runs live research for a district, merges it with
 *                    anything a person has verified, and saves it.
 *   changeCheck()    cheap "any new ordinance since we last read?" probe.
 *   applyCorrection() a person fixes or confirms a number.
 *
 * Spend guards: one run per district at a time, and a rolling 24-hour cap on
 * runs across the whole app (RESEARCH_DAILY_CAP, default 25). A first-time
 * district costs roughly $1.50–2 in API fees; a change check is a few cents.
 */

import {
  checkForChanges,
  researchZoning,
  ResearchError,
  type MessagesClient,
  type ResearchDraft,
} from "./engine";
import { ageDays, decide, needsChangeCheck, resolveForLot, type CacheDecision } from "./resolve";
import { hintsFrom, seedFor } from "./seed";
import { getStore, type ResearchStore } from "./store";
import {
  DIMENSION_KEYS,
  normalizeCounty,
  normalizeToken,
  zoningKey,
  type Cited,
  type DimensionKey,
  type LotSizeBand,
  type ResearchConflict,
  type ResolvedZoning,
  type ZoneRules,
  type ZoningQuery,
  type ZoningRecord,
} from "./types";

export const DEFAULT_DAILY_CAP = 25;
/** After a failed background refresh, wait this long before trying again on its own. */
export const REFRESH_BACKOFF_HOURS = 6;

export function dailyCap(): number {
  const v = Number(process.env.RESEARCH_DAILY_CAP);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_DAILY_CAP;
}

export type ZoningStatus =
  | "ready"        // record + resolved are usable now
  | "needs_research" // nothing usable for this lot yet
  | "pending"      // someone's research run for this district is in flight
  | "needs_zone"   // can't key the cache without a zone code
  | "capped"       // daily research cap reached
  | "error";

export interface ZoningAnswer {
  status: ZoningStatus;
  key: string | null;
  record?: ZoningRecord;
  resolved?: ResolvedZoning;
  /** Record is usable but past its refresh date / flagged stale. */
  stale?: boolean;
  /** Stale AND a background refresh should start now (false while backing off after a failure). */
  refreshDue?: boolean;
  /** A change check is due for this district. */
  changeCheckDue?: boolean;
  reason?: string;
  backend: ResearchStore["backend"];
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** Read-only lookup. Seeds the store on first sight of a known district. */
export async function lookupZoning(q: ZoningQuery, now: Date = new Date()): Promise<ZoningAnswer> {
  const store = await getStore();
  const key = zoningKey(q);
  if (!key) {
    return { status: "needs_zone", key: null, reason: "No zoning district on file for this property", backend: store.backend };
  }

  let record = await store.get(key);
  if (!record) {
    const seed = seedFor(q);
    if (seed) {
      await store.put(seed);
      record = seed;
    }
  }

  const decision: CacheDecision = decide(record, q.lotSqft, now, { cornerLot: q.cornerLot });
  if (decision.action === "research") {
    const pending = await store.isPending(key, now);
    return {
      status: pending ? "pending" : "needs_research",
      key,
      record: record ?? undefined,
      resolved: record ? resolveForLot(record, q.lotSqft, { cornerLot: q.cornerLot }) : undefined,
      reason: decision.reason,
      backend: store.backend,
    };
  }

  return {
    status: "ready",
    key,
    record: record!,
    resolved: resolveForLot(record!, q.lotSqft, { cornerLot: q.cornerLot }),
    stale: decision.action === "use_and_refresh",
    refreshDue:
      decision.action === "use_and_refresh" &&
      ageDays(record!.refreshFailedAt, now) * 24 > REFRESH_BACKOFF_HOURS,
    changeCheckDue: decision.action === "use" && needsChangeCheck(record!, now),
    reason: decision.action === "use_and_refresh" ? decision.reason : undefined,
    backend: store.backend,
  };
}

// ─── Merge ───────────────────────────────────────────────────────────────────

const CITED_NUMBER_FIELDS = [
  ...DIMENSION_KEYS,
  "minLotSqft",
  "minLotWidthFt",
  "maxUnitsPerLot",
  "maxAdusPerLot",
] as const;
type CitedNumberField = (typeof CITED_NUMBER_FIELDS)[number];

function differs(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return false; // a missing value is not a disagreement
  return Math.abs(a - b) > 0.011;
}

function bandMid(b: LotSizeBand): number {
  const lo = b.minLotSqft ?? 0;
  const hi = b.maxLotSqft ?? lo + 1;
  return (lo + hi) / 2;
}

function within(inner: LotSizeBand, outer: LotSizeBand): boolean {
  const mid = bandMid(inner);
  return mid >= (outer.minLotSqft ?? -Infinity) && mid <= (outer.maxLotSqft ?? Infinity);
}

/**
 * Combine a fresh research draft with what's on file.
 *
 * Anything a person verified wins. Where fresh research disagrees with a
 * verified value, the verified value is kept and the disagreement is recorded
 * as a conflict for review — a new ordinance may have overtaken it.
 */
export function mergeResearch(
  existing: ZoningRecord | null,
  q: ZoningQuery,
  draft: ResearchDraft,
  now: Date = new Date(),
): ZoningRecord {
  const key = zoningKey({ ...q, zone: draft.zone || q.zone });
  if (!key) throw new Error("mergeResearch: cannot build a cache key");

  const verified = new Set(existing?.fieldsVerified ?? []);
  const conflicts: ResearchConflict[] = [];
  const rules: ZoneRules = { ...draft.rules };

  if (existing) {
    for (const f of CITED_NUMBER_FIELDS) {
      if (!verified.has(f)) continue;
      const kept: Cited<number> = existing.rules[f as CitedNumberField];
      const fresh: Cited<number> = draft.rules[f as CitedNumberField];
      if (differs(kept.value, fresh.value)) {
        conflicts.push({ field: f, verified: kept.value, researched: fresh.value, note: fresh.section });
      }
      rules[f as CitedNumberField] = kept;
    }

    if (verified.has("stepbacks") && existing.rules.stepbacks.length) {
      for (const s of existing.rules.stepbacks) {
        const fresh = draft.rules.stepbacks.find((d) => d.appliesTo === s.appliesTo);
        // "Research found no stepback" is a disagreement too — an ordinance
        // may have removed it since it was verified.
        if (!fresh || differs(fresh.setbackFt, s.setbackFt) || differs(fresh.aboveHeightFt, s.aboveHeightFt)) {
          conflicts.push({
            field: `stepback.${s.appliesTo}`,
            verified: `${s.setbackFt} ft above ${s.aboveHeightFt} ft`,
            researched: fresh ? `${fresh.setbackFt} ft above ${fresh.aboveHeightFt} ft` : "no stepback found",
          });
        }
      }
      rules.stepbacks = existing.rules.stepbacks;
    }

    if (verified.has("lotSizeBands") && existing.rules.lotSizeBands.length) {
      const merged = draft.rules.lotSizeBands.map((b) => ({ ...b }));
      for (const vb of existing.rules.lotSizeBands) {
        const targets = merged.filter((b) => within(b, vb));
        if (targets.length === 0) {
          merged.push(vb);
          continue;
        }
        for (const t of targets) {
          for (const k of DIMENSION_KEYS) {
            const v = vb[k];
            if (v === undefined || v === null) continue;
            if (differs(v, t[k] ?? null)) {
              conflicts.push({
                field: `band ${t.minLotSqft ?? 0}-${t.maxLotSqft ?? "up"} sf · ${k}`,
                verified: v,
                researched: t[k] ?? null,
              });
            }
            t[k] = v;
          }
        }
      }
      rules.lotSizeBands = merged;
      rules.variesByLotSize = true;
    }

    // Verified text rules and flags a person wrote are kept alongside fresh ones.
    if (existing.origin === "manual") {
      rules.cornerLotRule = existing.rules.cornerLotRule ?? rules.cornerLotRule;
      rules.heightMeasurement = existing.rules.heightMeasurement ?? rules.heightMeasurement;
      const seen = new Set(rules.flags.map((f) => f.text));
      for (const f of existing.rules.flags) if (!seen.has(f.text)) rules.flags.push(f);
    }
  }

  // Verified examples are checked against the fresh table too.
  if (existing) {
    const probe: ZoningRecord = { ...existing, rules, examples: [] };
    for (const ex of existing.examples) {
      const fresh = resolveForLot(probe, ex.lotSqft);
      for (const k of DIMENSION_KEYS) {
        const v = ex[k];
        if (v === undefined || v === null) continue;
        if (differs(v, fresh[k])) {
          conflicts.push({
            field: `${k} at ${ex.lotSqft.toLocaleString("en-US")} sf`,
            verified: v,
            researched: fresh[k],
          });
        }
      }
    }
  }

  const keepsVerified = existing?.tier === "verified" && conflicts.length === 0;
  return {
    key,
    state: normalizeToken(q.state),
    city: q.city ? titleCase(normalizeToken(q.city)) : "",
    county: q.county ? titleCase(normalizeCounty(q.county)) : "",
    zone: draft.zone,
    rules,
    tier: keepsVerified ? "verified" : "researched",
    confidence: keepsVerified ? Math.max(draft.confidence, existing!.confidence) : draft.confidence,
    fieldsVerified: [...verified],
    examples: existing?.examples ?? [],
    conflicts,
    corrections: existing?.corrections ?? [],
    sources: draft.sources.length ? draft.sources : existing?.sources ?? [],
    summary: draft.summary ?? existing?.summary,
    fetchedAt: now.toISOString(),
    verifiedAt: existing?.verifiedAt,
    lastChangeCheckAt: now.toISOString(),
    origin: existing?.origin === "manual" ? "manual" : "research",
    model: draft.model,
    schemaVersion: 1,
  };
}

// ─── Research ────────────────────────────────────────────────────────────────

export interface ResearchOutcome extends ZoningAnswer {
  /** Present when a run actually happened. */
  usage?: { searches: number; fetches: number; inputTokens: number; outputTokens: number; ms: number; estCostUsd: number };
}

/**
 * Run live research for a district and save it. Safe to call concurrently:
 * a second caller gets `pending` instead of starting a duplicate run.
 */
export async function researchNow(
  q: ZoningQuery,
  opts: { client?: MessagesClient; now?: Date; store?: ResearchStore; model?: string } = {},
): Promise<ResearchOutcome> {
  const store = opts.store ?? (await getStore());
  const now = opts.now ?? new Date();
  const knownKey = zoningKey(q);
  // With no zone code the run is keyed by address until the zone is found.
  const runKey = knownKey ?? `zoning-by-address|${normalizeToken(q.state)}|${normalizeToken(q.address)}`;
  if (!knownKey && !q.address) {
    return { status: "needs_zone", key: null, reason: "Need a zone code or an address to research", backend: store.backend };
  }

  const usedToday = await store.runsSince(new Date(now.getTime() - 86_400_000));
  if (usedToday >= dailyCap()) {
    return {
      status: "capped",
      key: knownKey,
      reason: `Daily research limit reached (${dailyCap()} runs in 24 hours). Try again later.`,
      backend: store.backend,
    };
  }

  const runId = await store.beginRun(runKey, now);
  if (runId === null) {
    return { status: "pending", key: knownKey, reason: "Research for this district is already running", backend: store.backend };
  }

  const existing = knownKey ? (await store.get(knownKey)) ?? seedFor(q) : null;
  try {
    const { draft, usage } = await researchZoning(
      q,
      { known: hintsFrom(existing), knownNote: existing?.origin === "seed" ? "from LandMath's built-in table" : undefined },
      { client: opts.client, today: now, model: opts.model },
    );
    // The run may have discovered the zone; pick up anything already on file for it.
    const finalQ: ZoningQuery = { ...q, zone: draft.zone };
    const finalKey = zoningKey(finalQ);
    const onFile = existing ?? (finalKey ? (await store.get(finalKey)) ?? seedFor(finalQ) : null);
    const record = mergeResearch(onFile, finalQ, draft, new Date());
    await store.put(record);
    await store.endRun(runId, {
      ok: true,
      searches: usage.searches,
      inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
      outputTokens: usage.outputTokens,
      costUsd: usage.estCostUsd,
    });
    const resolved = resolveForLot(record, q.lotSqft, { cornerLot: q.cornerLot });
    return {
      status: "ready",
      key: record.key,
      record,
      resolved,
      backend: store.backend,
      usage: {
        searches: usage.searches,
        fetches: usage.fetches,
        inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
        outputTokens: usage.outputTokens,
        ms: usage.ms,
        estCostUsd: usage.estCostUsd,
      },
    };
  } catch (e) {
    const err = e as Error;
    const usage = e instanceof ResearchError ? e.usage : undefined;
    await store
      .endRun(runId, {
        ok: false,
        error: err.message,
        searches: usage?.searches,
        inputTokens: usage?.inputTokens,
        outputTokens: usage?.outputTokens,
        costUsd: usage?.estCostUsd,
      })
      .catch(() => {});
    const needsZone = e instanceof ResearchError && e.code === "zone_unknown";
    // Config problems are for the server log, not the visitor.
    const reason =
      e instanceof ResearchError && e.code === "no_api_key"
        ? "Live research isn't set up on this server yet"
        : err.message;
    if (reason !== err.message) console.error("[research]", err.message);
    return {
      status: needsZone ? "needs_zone" : "error",
      key: knownKey,
      record: existing ?? undefined,
      reason,
      backend: store.backend,
    };
  }
}

/**
 * Re-read a stale district after the page has been served. A failure is
 * remembered on the record so the next visitors don't each trigger (and pay
 * for) another failing attempt.
 */
export async function backgroundRefresh(
  q: ZoningQuery,
  opts: { client?: MessagesClient; now?: Date; store?: ResearchStore } = {},
): Promise<ResearchOutcome> {
  const store = opts.store ?? (await getStore());
  const out = await researchNow(q, { ...opts, store });
  if (out.status === "error" || out.status === "capped") {
    const key = zoningKey(q);
    const record = key ? await store.get(key) : null;
    if (record) await store.put({ ...record, refreshFailedAt: (opts.now ?? new Date()).toISOString() });
  }
  return out;
}

/** Probe for new ordinances; marks the record stale when one is found. */
export async function changeCheck(
  q: ZoningQuery,
  opts: { client?: MessagesClient; now?: Date; store?: ResearchStore } = {},
): Promise<{ checked: boolean; changed?: boolean; reason?: string }> {
  const store = opts.store ?? (await getStore());
  const now = opts.now ?? new Date();
  const key = zoningKey(q);
  if (!key) return { checked: false, reason: "no key" };
  const record = await store.get(key);
  if (!record || !needsChangeCheck(record, now)) return { checked: false, reason: "not due" };

  const usedToday = await store.runsSince(new Date(now.getTime() - 86_400_000));
  if (usedToday >= dailyCap()) return { checked: false, reason: "capped" };
  const runId = await store.beginRun(`check|${key}`, now);
  if (runId === null) return { checked: false, reason: "already running" };

  try {
    const { result, usage } = await checkForChanges(q, record.fetchedAt, { client: opts.client, today: now });
    const latest = (await store.get(key)) ?? record;
    const next: ZoningRecord = { ...latest, lastChangeCheckAt: now.toISOString() };
    if (result.changed) {
      next.staleReason = [result.ordinance, result.summary].filter(Boolean).join(" — ") || "A newer ordinance was found";
      if (result.url || result.summary) {
        next.rules = {
          ...next.rules,
          flags: [
            ...next.rules.flags,
            {
              kind: "interim_ordinance",
              text: `Possible change since these numbers were read: ${result.summary ?? result.ordinance ?? "new ordinance"}`,
              section: result.ordinance,
              url: result.url,
            },
          ],
        };
      }
    }
    await store.put(next);
    await store.endRun(runId, {
      ok: true,
      searches: usage.searches,
      inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
      outputTokens: usage.outputTokens,
      costUsd: usage.estCostUsd,
    });
    return { checked: true, changed: result.changed };
  } catch (e) {
    await store.endRun(runId, { ok: false, error: (e as Error).message }).catch(() => {});
    return { checked: false, reason: (e as Error).message };
  }
}

// ─── Corrections ─────────────────────────────────────────────────────────────

const ESSENTIAL: DimensionKey[] = ["frontSetbackFt", "rearSetbackFt", "sideSetbackFt", "maxHeightFt"];

export interface Correction {
  field: CitedNumberField;
  /** New value. Omit (undefined) to confirm the current value as verified. */
  value?: number | null;
  /** When the district varies by lot size, the lot this value applies to. */
  lotSqft?: number | null;
  note?: string;
}

export function isCorrectableField(f: string): f is CitedNumberField {
  return (CITED_NUMBER_FIELDS as readonly string[]).includes(f);
}

/** A person fixes or confirms one number. Pure — caller saves the result. */
export function applyCorrection(record: ZoningRecord, c: Correction, now: Date = new Date()): ZoningRecord {
  const next: ZoningRecord = {
    ...record,
    rules: { ...record.rules },
    examples: record.examples.map((e) => ({ ...e })),
    fieldsVerified: [...record.fieldsVerified],
    corrections: [...record.corrections],
    conflicts: record.conflicts.filter((x) => !x.field.startsWith(c.field)),
  };
  const isDimension = (DIMENSION_KEYS as readonly string[]).includes(c.field);
  const resolvedBefore = resolveForLot(record, c.lotSqft);
  const current = isDimension ? resolvedBefore[c.field as DimensionKey] : record.rules[c.field].value;
  const value = c.value === undefined ? current : c.value;

  if (isDimension && record.rules.variesByLotSize && c.lotSqft) {
    // Lot-size-dependent district: pin the value to this lot size only.
    const key = c.field as DimensionKey;
    let ex = next.examples.find((e) => Math.abs(e.lotSqft - c.lotSqft!) / c.lotSqft! <= 0.01);
    if (!ex) {
      ex = { lotSqft: Math.round(c.lotSqft), verifiedAt: now.toISOString().slice(0, 10) };
      next.examples.push(ex);
    }
    ex[key] = value;
    ex.verifiedAt = now.toISOString().slice(0, 10);
    if (c.note) ex.note = c.note;
  } else {
    next.rules[c.field] = { ...record.rules[c.field], value, ...(c.note ? { note: c.note } : {}) };
    if (!next.fieldsVerified.includes(c.field)) next.fieldsVerified.push(c.field);
  }

  next.corrections.push({ at: now.toISOString(), field: c.field, from: current, to: value, note: c.note });
  if (next.corrections.length > 100) next.corrections = next.corrections.slice(-100);
  next.verifiedAt = now.toISOString();

  // "Verified" once every essential standard for this lot has a person behind it.
  const exNow = c.lotSqft
    ? next.examples.find((e) => Math.abs(e.lotSqft - c.lotSqft!) / c.lotSqft! <= 0.01)
    : undefined;
  const backed = (k: DimensionKey) =>
    next.fieldsVerified.includes(k) || (exNow?.[k] !== undefined && exNow?.[k] !== null);
  const bulkBacked = backed("maxLotCoveragePct") || backed("maxFAR");
  if (ESSENTIAL.every(backed) && bulkBacked && next.conflicts.length === 0) {
    next.tier = "verified";
    next.confidence = Math.max(next.confidence, 92);
  }
  return next;
}

export async function saveCorrection(key: string, c: Correction): Promise<ZoningRecord | null> {
  const store = await getStore();
  const record = await store.get(key);
  if (!record) return null;
  const next = applyCorrection(record, c);
  await store.put(next);
  return next;
}

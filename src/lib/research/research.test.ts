/**
 * Smoke tests for the live-research cache.  Run: npx tsx src/lib/research/research.test.ts
 *
 * No network: the Anthropic client is faked, and the Postgres store runs
 * against an in-process Postgres (pglite) so the real SQL is exercised.
 */

import { PGlite } from "@electric-sql/pglite";
import { buildUserPrompt, coerceDraft, researchZoning, type MessagesClient } from "./engine";
import { decide, needsChangeCheck, resolveForLot } from "./resolve";
import { seedFor } from "./seed";
import { applyCorrection, backgroundRefresh, changeCheck, lookupZoning, mergeResearch, researchNow } from "./service";
import { __setStoreForTests, MemoryStore, PostgresStore, type ResearchStore, type Sql } from "./store";
import { zoningKey, type ZoningQuery, type ZoningRecord } from "./types";

let passed = 0;
let failed = 0;
function assert(cond: unknown, msg: string) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.log(`  ✗ ${msg}`);
  }
}

const MEDINA: ZoningQuery = { state: "WA", city: "Medina", county: "King", zone: "R-16" };
const NOW = new Date("2026-12-01T12:00:00Z");

/** What a good research run returns for Medina R-16 (shape of the tool input). */
function medinaToolInput(overrides: Record<string, unknown> = {}) {
  const c = (value: number | null, section = "Ord. 1059") => ({
    value,
    section,
    url: "https://library.municode.com/wa/medina/codes/code_of_ordinances",
  });
  return {
    zone_code: "R-16",
    zone_name: "Single-Family Residence R-16",
    front_setback_ft: c(26),
    rear_setback_ft: c(26),
    side_setback_ft: c(15),
    street_side_setback_ft: c(null),
    max_height_ft: c(25),
    max_lot_coverage_pct: c(29.17),
    max_impervious_pct: c(55),
    max_far: { value: null, note: "not used by this code" },
    min_lot_sqft: c(16000, "MMC 16.73"),
    max_units_per_lot: c(2),
    varies_by_lot_size: true,
    lot_size_bands: [
      { min_lot_sqft: null, max_lot_sqft: 10000, front_setback_ft: 25, rear_setback_ft: 25, side_setback_ft: 15, max_lot_coverage_pct: 30, max_impervious_pct: 55 },
      { min_lot_sqft: 10001, max_lot_sqft: 13000, front_setback_ft: 26, rear_setback_ft: 26, side_setback_ft: 15, max_lot_coverage_pct: 29.17, max_impervious_pct: 55 },
      { min_lot_sqft: 13001, max_lot_sqft: 20000, front_setback_ft: 30, rear_setback_ft: 30, side_setback_ft: 15, max_lot_coverage_pct: 25, max_impervious_pct: 55 },
    ],
    stepbacks: [{ applies_to: "side", above_height_ft: 16, setback_ft: 20, section: "Ord. 1059" }],
    flags: [{ kind: "interim_ordinance", text: "Interim controls in effect." }],
    sources: [{ title: "Medina Municipal Code", url: "https://library.municode.com/wa/medina/codes/code_of_ordinances" }],
    summary: "R-16 district.",
    confidence: 85,
    ...overrides,
  };
}

/** Fake Anthropic client: optional pause_turn first, then the tool call. */
function fakeClient(toolName: string, input: unknown, opts: { pauseFirst?: boolean; talkFirst?: boolean; truncateFirst?: boolean } = {}) {
  const calls: Array<Record<string, unknown>> = [];
  let step = 0;
  const client: MessagesClient = {
    messages: {
      async create(body) {
        calls.push(body);
        step++;
        const usage = { input_tokens: 1000, output_tokens: 200, server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 } };
        if (opts.pauseFirst && step === 1) {
          return { content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: {} }], stop_reason: "pause_turn", usage };
        }
        if (opts.truncateFirst && step === 1) {
          // Ran out of output room half-way through the tool call.
          return {
            content: [
              { type: "server_tool_use", id: "s1", name: "web_search", input: {} },
              { type: "web_search_tool_result", tool_use_id: "s1", content: [] },
              { type: "tool_use", id: "t0", name: toolName, input: { zone_code: "R-16" } },
            ],
            stop_reason: "max_tokens",
            usage,
          };
        }
        if (opts.talkFirst && step === 1) {
          return { content: [{ type: "text", text: "Here is what I found…" }], stop_reason: "end_turn", usage };
        }
        return { content: [{ type: "tool_use", id: "t1", name: toolName, input }], stop_reason: "tool_use", usage };
      },
    },
  };
  return { client, calls };
}

async function main() {
  console.log("── Keys ──");
  {
    assert(zoningKey(MEDINA) === "zoning|WA|MEDINA|R16", "Medina R-16 key");
    assert(zoningKey({ state: "wa", city: " medina ", zone: "r 16" }) === "zoning|WA|MEDINA|R16", "key ignores case, spaces, hyphens");
    assert(zoningKey({ state: "WA", city: "", county: "King County", zone: "R-4" }) === "zoning|WA|CO:KING|R4", "unincorporated → county key");
    assert(zoningKey({ state: "WA", city: "Medina", zone: "" }) === null, "no zone → no key");
    assert(zoningKey({ state: "WA", city: "", county: "", zone: "R-4" }) === null, "no place → no key");
  }

  console.log("── Seeds ──");
  const seed = seedFor(MEDINA)!;
  {
    assert(seed?.tier === "verified" && seed.origin === "manual", "Medina R-16 seed is verified");
    const small = resolveForLot(seed, 9600);
    assert(small.frontSetbackFt === 25 && small.rearSetbackFt === 25 && small.sideSetbackFt === 15, "9,600 sf lot → 25/25/15 (7611 NE 8th)");
    assert(small.maxLotCoveragePct === 30 && small.maxHeightFt === 25 && small.complete, "9,600 sf lot → 30% coverage, 25 ft, complete");
    assert(small.stepbacks[0]?.setbackFt === 20 && small.stepbacks[0]?.aboveHeightFt === 16, "side stepback 20 ft above 16 ft");
    const corner = resolveForLot(seed, 10756);
    assert(corner.frontSetbackFt === 26 && corner.rearSetbackFt === 26 && corner.maxLotCoveragePct === 29.17, "10,756 sf lot → 26/26, 29.17% (7920 NE 26th)");
    assert(corner.basis === "verified_example" && corner.complete, "10,756 sf resolves from the verified example");
    const big = resolveForLot(seed, 16200);
    assert(!big.complete && big.frontSetbackFt === null && big.maxLotCoveragePct === null, "16,200 sf lot → unknown, not guessed");
    assert(decide(seed, 16200, NOW).action === "research", "16,200 sf lot → research");
    assert(decide(seed, 10756, NOW).action === "use_and_refresh", "verified Aug 2026 seed is used but due a refresh in Dec");

    const bellevue = seedFor({ state: "WA", city: "Bellevue", county: "King", zone: "SR-3" })!;
    assert(bellevue?.tier === "estimated" && bellevue.rules.minLotSqft.value === 8500, "Bellevue SR-3 seed carries 8,500 sf min lot");
    assert(bellevue.fieldsVerified.includes("minLotSqft"), "registry-verified min lot is protected");
    assert(decide(bellevue, 9000, NOW).action === "research", "registry seed has no setbacks → research");
    assert(seedFor({ state: "TX", city: "Austin", zone: "SF-3" }) === null, "unknown city → no seed");
  }

  console.log("── Draft validation ──");
  {
    const d = coerceDraft(medinaToolInput(), "test-model");
    assert(d.zone === "R-16" && d.rules.frontSetbackFt.value === 26 && d.rules.lotSizeBands.length === 3, "good input parses");
    assert(d.rules.maxFAR.value === null && d.rules.maxFAR.note === "not used by this code", "null with a note survives");
    assert(d.confidence <= 90 && d.confidence >= 70, `confidence capped for live research (${d.confidence})`);
    const gov = coerceDraft(medinaToolInput({ sources: [{ title: "Council packet", url: "https://mccmeetings.blob.core.usgovcloudapi.net/medinawa-pubu/MEET-Packet.pdf" }] }), "m");
    assert(gov.confidence === d.confidence, "city council packet host counts as an official source");

    const bad = coerceDraft(
      medinaToolInput({
        front_setback_ft: { value: 9999, url: "javascript:alert(1)" },
        rear_setback_ft: { value: "abc" },
        max_lot_coverage_pct: { value: 350 },
        max_far: { value: null },
        sources: [{ title: "blog", url: "https://example.com/post" }, { title: "x", url: "notaurl" }],
        lot_size_bands: [{ min_lot_sqft: null, max_lot_sqft: null, front_setback_ft: 20 }, "junk"],
        stepbacks: [{ applies_to: "roof", above_height_ft: 16, setback_ft: 20 }],
        confidence: 99,
      }),
      "test-model",
    );
    assert(bad.rules.frontSetbackFt.value === null && bad.rules.frontSetbackFt.url === undefined, "out-of-range number and bad URL dropped");
    assert(bad.rules.rearSetbackFt.value === null && bad.rules.maxLotCoveragePct.value === null, "non-numbers and 350% dropped");
    assert(bad.rules.lotSizeBands.length === 0 && bad.rules.stepbacks.length === 0, "unbounded band and invalid stepback dropped");
    assert(bad.sources.length === 1, "non-URL source dropped");
    assert(bad.confidence < 50, `missing essentials + no official source lowers confidence (${bad.confidence})`);
    assert(coerceDraft(null, "m").zone === "" && coerceDraft("x", "m").rules.frontSetbackFt.value === null, "garbage input → empty draft, no throw");
  }

  console.log("── Engine loop ──");
  {
    const a = fakeClient("record_zoning_rules", medinaToolInput(), { pauseFirst: true });
    const r = await researchZoning({ ...MEDINA, lotSqft: 10756 }, {}, { client: a.client, today: NOW });
    assert(r.draft.rules.frontSetbackFt.value === 26 && r.usage.turns === 2 && r.usage.searches === 4, "continues through pause_turn and sums usage");
    assert(Array.isArray(a.calls[1].messages) && (a.calls[1].messages as unknown[]).length === 2, "paused assistant turn is sent back");

    const b = fakeClient("record_zoning_rules", medinaToolInput(), { talkFirst: true });
    await researchZoning(MEDINA, {}, { client: b.client, today: NOW });
    assert((b.calls[1].tool_choice as { name?: string })?.name === "record_zoning_rules", "nudges with a forced tool call if the model only talks");

    const t = fakeClient("record_zoning_rules", medinaToolInput(), { truncateFirst: true });
    const tr = await researchZoning(MEDINA, {}, { client: t.client, today: NOW });
    const replayed = (t.calls[1].messages as Array<{ role: string; content: Array<{ type: string }> }>)[1];
    assert(tr.draft.rules.lotSizeBands.length === 3 && tr.usage.turns === 2, "a tool call cut off by the output limit is not accepted; it retries");
    assert(replayed.role === "assistant" && !replayed.content.some((b) => b.type === "tool_use"), "the half-written call is dropped before replaying the turn");

    const prompt = buildUserPrompt({ state: "TX", city: "Austin", address: "100 Main St", lotSqft: 7000 }, {}, NOW);
    assert(/UNKNOWN/.test(prompt) && /100 Main St/.test(prompt) && /7,000 sq ft/.test(prompt), "prompt asks for zone discovery when zone is missing");

    const c = fakeClient("record_zoning_rules", medinaToolInput({ zone_code: "UNKNOWN" }));
    let threw = "";
    try {
      await researchZoning({ state: "TX", city: "Austin", address: "100 Main St" }, {}, { client: c.client });
    } catch (e) {
      threw = (e as { code?: string }).code ?? "";
    }
    assert(threw === "zone_unknown", "unknown zone is an error, not a record");
  }

  console.log("── Merge ──");
  {
    const draft = coerceDraft(medinaToolInput(), "m");
    const fresh = mergeResearch(null, MEDINA, draft, NOW);
    assert(fresh.tier === "researched" && fresh.origin === "research" && fresh.key === "zoning|WA|MEDINA|R16", "first research → researched tier");
    assert(resolveForLot(fresh, 16200).frontSetbackFt === 30, "band table answers other lot sizes");

    const merged = mergeResearch(seed, MEDINA, draft, NOW);
    assert(merged.tier === "verified" && merged.conflicts.length === 0, "agreeing research keeps verified tier, no conflicts");
    assert(merged.examples.length === 1 && merged.origin === "manual", "verified example and origin survive a refresh");
    assert(resolveForLot(merged, 16200).complete, "refresh fills in the lot sizes the seed didn't cover");
    assert(merged.rules.flags.some((f) => f.kind === "tree_code"), "hand-written flags are kept");

    const disagreeing = coerceDraft(
      medinaToolInput({
        max_height_ft: { value: 30, section: "MMC 16.23" },
        lot_size_bands: [{ min_lot_sqft: null, max_lot_sqft: 10000, front_setback_ft: 25, rear_setback_ft: 25, side_setback_ft: 10, max_lot_coverage_pct: 30 }],
      }),
      "m",
    );
    const conflicted = mergeResearch(seed, MEDINA, disagreeing, NOW);
    assert(conflicted.rules.maxHeightFt.value === 25, "verified height is not overwritten");
    assert(conflicted.conflicts.some((x) => x.field === "maxHeightFt" && x.researched === 30), "height disagreement recorded");
    assert(conflicted.conflicts.some((x) => /sideSetbackFt/.test(x.field) && x.researched === 10), "band disagreement recorded (10 ft vs verified 15 ft)");
    assert(resolveForLot(conflicted, 9600).sideSetbackFt === 15, "verified band value wins");
    assert(conflicted.tier === "researched", "conflicts drop the verified badge until reviewed");

    const noStep = mergeResearch(seed, MEDINA, coerceDraft(medinaToolInput({ stepbacks: [] }), "m"), NOW);
    assert(noStep.rules.stepbacks.length === 1, "verified stepback is kept when research finds none");
    assert(noStep.conflicts.some((x) => x.field === "stepback.side" && x.researched === "no stepback found"), "…and the disagreement is flagged for review");
  }

  console.log("── Freshness ──");
  {
    const rec = mergeResearch(null, MEDINA, coerceDraft(medinaToolInput(), "m"), new Date("2026-11-01T00:00:00Z"));
    assert(decide(rec, 10756, NOW).action === "use", "30-day-old record is used as-is");
    assert(needsChangeCheck(rec, NOW), "…but is due a change check after 14 days");
    assert(decide(rec, 10756, new Date("2027-03-01T00:00:00Z")).action === "use_and_refresh", "120-day-old record refreshes in background");
    assert(decide({ ...rec, staleReason: "Ord. 1070" }, 10756, NOW).action === "use_and_refresh", "flagged-stale record refreshes");
    assert(decide(null, 10756, NOW).action === "research", "nothing cached → research");
  }

  console.log("── Corrections ──");
  {
    const rec = mergeResearch(null, { state: "WA", city: "Kirkland", county: "King", zone: "RSX 7.2" }, coerceDraft(medinaToolInput({ varies_by_lot_size: false, lot_size_bands: [] }), "m"), NOW);
    let next = applyCorrection(rec, { field: "frontSetbackFt", value: 20, note: "KZC 15.30" }, NOW);
    assert(next.rules.frontSetbackFt.value === 20 && next.fieldsVerified.includes("frontSetbackFt"), "correction changes the value and marks it verified");
    assert(next.corrections[0].from === 26 && next.corrections[0].to === 20 && next.tier === "researched", "correction is logged; one field doesn't flip the badge");
    for (const f of ["rearSetbackFt", "sideSetbackFt", "maxHeightFt", "maxLotCoveragePct"] as const) next = applyCorrection(next, { field: f }, NOW);
    assert(next.tier === "verified", "confirming every essential standard → verified");
    assert(rec.rules.frontSetbackFt.value === 26, "original record untouched (pure)");

    const medina = applyCorrection(seed, { field: "frontSetbackFt", value: 30, lotSqft: 16200 }, NOW);
    assert(resolveForLot(medina, 16200).frontSetbackFt === 30 && resolveForLot(medina, 9600).frontSetbackFt === 25, "lot-size district: correction applies to that lot size only");
  }

  console.log("── Service (memory store) ──");
  {
    const store = new MemoryStore();
    __setStoreForTests(store);
    const first = await lookupZoning({ ...MEDINA, lotSqft: 10756 }, NOW);
    assert(first.status === "ready" && first.stale === true && first.resolved?.frontSetbackFt === 26, "seeded Medina answers instantly, flagged for refresh");
    assert((await store.get("zoning|WA|MEDINA|R16")) !== null, "seed was written to the store");
    assert(first.refreshDue === true, "…and a background refresh is due");
    const boom: MessagesClient = { messages: { create: async () => { throw new Error("down"); } } };
    const bg = await backgroundRefresh({ ...MEDINA, lotSqft: 10756 }, { client: boom, now: NOW, store });
    const afterFail = await lookupZoning({ ...MEDINA, lotSqft: 10756 }, new Date(NOW.getTime() + 3_600_000));
    assert(bg.status === "error" && afterFail.status === "ready" && afterFail.stale === true && afterFail.refreshDue === false, "a failed background refresh backs off (no retry storm), data still served");
    const afterBackoff = await lookupZoning({ ...MEDINA, lotSqft: 10756 }, new Date(NOW.getTime() + 7 * 3_600_000));
    assert(afterBackoff.refreshDue === true, "…and tries again after 6 hours");
    const noZone = await lookupZoning({ state: "TX", city: "Austin" }, NOW);
    assert(noZone.status === "needs_zone", "no zone code → needs_zone");
    const unknown = await lookupZoning({ state: "TX", city: "Austin", zone: "SF-3", lotSqft: 7000 }, NOW);
    assert(unknown.status === "needs_research", "unknown district → needs_research");

    const good = fakeClient("record_zoning_rules", medinaToolInput({ zone_code: "SF-3" }));
    const out = await researchNow({ state: "TX", city: "Austin", zone: "SF-3", lotSqft: 7000 }, { client: good.client, now: NOW, store });
    assert(out.status === "ready" && out.record?.tier === "researched" && out.usage?.searches === 2, "research run saves a researched record");
    assert(good.calls[0].model === "claude-haiku-5-5" && out.record?.model === "claude-haiku-5-5", "everyday research uses the low-cost model");
    const deep = fakeClient("record_zoning_rules", medinaToolInput({ zone_code: "R-1" }));
    const deepOut = await researchNow({ state: "TX", city: "Dallas", zone: "R-1" }, { client: deep.client, now: NOW, store, model: "claude-sonnet-5-5" });
    assert(deep.calls[0].model === "claude-sonnet-5-5" && deepOut.record?.model === "claude-sonnet-5-5", "a requested thorough run uses the stronger model");
    const again = await lookupZoning({ state: "TX", city: "Austin", zone: "SF-3", lotSqft: 7000 }, new Date());
    assert(again.status === "ready" && !again.stale, "second lookup is served from cache");

    // Zone discovered from an address.
    const disc = fakeClient("record_zoning_rules", medinaToolInput({ zone_code: "R-5", zone_determination: { method: "county parcel viewer", confidence: 80 } }));
    const byAddr = await researchNow({ state: "OR", city: "Portland", address: "1 SW Main St" }, { client: disc.client, now: NOW, store });
    assert(byAddr.status === "ready" && byAddr.key === "zoning|OR|PORTLAND|R5", "address-only research keys the record by the discovered zone");

    // Dedupe + cap.
    const run = await store.beginRun("zoning|WA|SEATTLE|NR3", NOW);
    const dup = await researchNow({ state: "WA", city: "Seattle", zone: "NR3" }, { client: good.client, now: NOW, store });
    assert(run !== null && dup.status === "pending", "second run for the same district → pending");
    const lookPending = await lookupZoning({ state: "WA", city: "Seattle", county: "King", zone: "NR3", lotSqft: 5000 }, NOW);
    assert(lookPending.status === "pending", "lookup reports the in-flight run");
    process.env.RESEARCH_DAILY_CAP = "2";
    const capped = await researchNow({ state: "WA", city: "Tacoma", zone: "R-2" }, { client: good.client, now: NOW, store });
    assert(capped.status === "capped", "daily cap blocks further runs");
    delete process.env.RESEARCH_DAILY_CAP;

    // Failure path.
    const failing: MessagesClient = { messages: { create: async () => { throw new Error("boom"); } } };
    const failedRun = await researchNow({ state: "WA", city: "Tacoma", zone: "R-2" }, { client: failing, now: NOW, store });
    assert(failedRun.status === "error" && /boom/.test(failedRun.reason ?? ""), "API failure → error, not a record");
    assert((await store.get("zoning|WA|TACOMA|R2")) === null, "nothing saved on failure");
    assert(!(await store.isPending("zoning|WA|TACOMA|R2", NOW)), "failed run releases the district");

    // Change check.
    const old = { ...(await store.get("zoning|TX|AUSTIN|SF3"))!, lastChangeCheckAt: "2026-10-01T00:00:00Z", fetchedAt: "2026-10-01T00:00:00Z" } as ZoningRecord;
    await store.put(old);
    const chg = fakeClient("report_code_changes", { changed: true, ordinance: "Ord. 2026-11", summary: "Side setbacks reduced", url: "https://austintexas.gov/ord" });
    const res = await changeCheck({ state: "TX", city: "Austin", zone: "SF-3" }, { client: chg.client, now: NOW, store });
    const after = (await store.get("zoning|TX|AUSTIN|SF3"))!;
    assert(res.changed === true && /Ord\. 2026-11/.test(after.staleReason ?? ""), "change check marks the record stale");
    assert(decide(after, 7000, NOW).action === "use_and_refresh", "stale record → refresh on next use");
    const notDue = await changeCheck({ state: "TX", city: "Austin", zone: "SF-3" }, { client: chg.client, now: NOW, store });
    assert(notDue.checked === false, "no second check once flagged");
    __setStoreForTests(null);
  }

  console.log("── Postgres store (real SQL on in-process Postgres) ──");
  {
    const db = new PGlite();
    const sql: Sql = async (text, params = []) => (await db.query(text, params as unknown[])).rows as Array<Record<string, unknown>>;
    const pg: ResearchStore = new PostgresStore(sql);
    assert((await pg.get("zoning|WA|MEDINA|R16")) === null, "empty table → null (schema auto-created)");
    await pg.put(seed);
    const back = await pg.get(seed.key);
    assert(back?.rules.lotSizeBands[0].frontSetbackFt === 25 && back.examples[0].lotSqft === 10756, "record round-trips through jsonb");
    await pg.put({ ...seed, tier: "researched", confidence: 70 });
    assert((await pg.get(seed.key))?.tier === "researched" && (await pg.list()).length === 1, "put upserts, list returns one row");

    const id1 = await pg.beginRun("k1", NOW);
    const id2 = await pg.beginRun("k1", NOW);
    assert(id1 !== null && id2 === null && (await pg.isPending("k1", NOW)), "one run per district at a time");
    await pg.endRun(id1!, { ok: true, searches: 5, inputTokens: 1000, outputTokens: 100 }, NOW);
    assert(!(await pg.isPending("k1", NOW)) && (await pg.beginRun("k1", NOW)) !== null, "finished run releases the district");
    const later = new Date(NOW.getTime() + 10 * 60_000);
    assert((await pg.beginRun("k1", later)) !== null, "a run abandoned >6 min ago no longer blocks");
    assert((await pg.runsSince(new Date(NOW.getTime() - 86_400_000))) === 3, "runsSince counts the last 24 h");
    assert((await pg.runsSince(new Date(later.getTime() + 1000))) === 0, "…and nothing after");
    await db.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

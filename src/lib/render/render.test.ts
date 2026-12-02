/**
 * Smoke tests for concept renderings.  Run: npx tsx src/lib/render/render.test.ts
 *
 * No network: the OpenAI call is faked. The plan maths is checked against the
 * envelopes worked out by hand for the two Medina lots.
 */

import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "@/lib/research/store";
import { buildBrief, viewsFor } from "./brief";
import { estimateImageCostUsd, generateImage, type FetchLike } from "./openai";
import { coercePicks, coerceSetbacks, createRender, designHash, isPngDataUrl, isPropertyKey } from "./service";
import { computeSitePlan, guessLotDims, northRotation, sitePlanSvg } from "./site-plan";
import { MemoryRenderStore, PostgresRenderStore } from "./store";
import { streetFromAddress, type DesignPicks, type PlanSetbacks } from "./types";
import { classifyTerrain, fitGround, gridOffsets, normalizeStreet, readStreets, slopeAcrossLot, type Road } from "./terrain";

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

/** 7920 NE 26th St — 90 × 119.5 ft corner lot, option (c): 30 ft south / 20 ft east. */
const PICKS_7920: DesignPicks = coercePicks({
  style: "nw_midcentury",
  levels: 2,
  basement: true,
  targetSqft: 5500,
  garageBays: 3,
  garageDoors: "side_street",
  frontageFt: 90,
  depthFt: 119.5,
  frontSide: "S",
  frontStreetName: "NE 26th St",
  cornerLot: true,
  sideStreetOn: "right",
  sideStreetName: "80th Ave NE",
});
const SB_7920: PlanSetbacks = { frontFt: 30, rearFt: 26, sideFt: 15, streetSideFt: 20, upperSideFt: 20, maxHeightFt: 25, maxLotCoveragePct: 29.17 };

/** 7611 NE 8th St — 60 × 160 ft interior lot. */
const PICKS_7611: DesignPicks = coercePicks({ levels: 2, targetSqft: 5500, garageBays: 3, garageDoors: "front", frontageFt: 60, depthFt: 160, frontSide: "N", frontStreetName: "NE 8th St" });
const SB_7611: PlanSetbacks = { frontFt: 25, rearFt: 25, sideFt: 15, streetSideFt: 25, upperSideFt: 20, maxHeightFt: 25, maxLotCoveragePct: 30 };

const PNG = `data:image/png;base64,${"iVBORw0KGgo".repeat(30)}`;

function fakeOpenAI(opts: { fail?: { status: number; code?: string; message?: string } } = {}) {
  const calls: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    if (opts.fail) {
      return { ok: false, status: opts.fail.status, json: async () => ({ error: { code: opts.fail!.code, message: opts.fail!.message ?? "nope" } }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ b64_json: Buffer.from(`jpeg-${calls.length}`).toString("base64") }],
        output_format: "jpeg",
        quality: "medium",
        size: "1536x1024",
        usage: { input_tokens: 2000, output_tokens: 1500, input_tokens_details: { image_tokens: 1200, text_tokens: 800 } },
      }),
    };
  };
  return { fetchImpl, calls };
}

async function main() {
  console.log("── Site plan maths ──");
  {
    const p = computeSitePlan(PICKS_7920, SB_7920, { lotSqft: 10756 });
    assert(p.envelope.w === 55 && p.envelope.h === 63.5, "7920 NE 26th: envelope 55 × 63.5 ft (matches the hand-worked option c)");
    assert(p.upperEnvelope?.w === 50, "…upper floor steps in 5 ft on the interior side → 50 ft");
    assert(p.program.coverageCapSqft === 3138, "…coverage cap 3,138 sf (29.17% of 10,756)");
    assert(p.program.footprintSqft <= 3138 * 0.95 + 1, `…footprint stays under the cap (${p.program.footprintSqft} sf)`);
    assert(p.house.x >= p.envelope.x - 0.01 && p.house.x + p.house.w <= p.envelope.x + p.envelope.w + 0.01 && p.house.y >= p.envelope.y && p.house.y + p.house.h <= p.envelope.y + p.envelope.h + 0.01, "…house sits inside the envelope");
    assert(p.driveway?.from === "side_street" && p.garage !== null && p.garage.x + p.garage.w > 60, "…garage at the side-street end, driveway off 80th Ave NE");
    assert(p.cameras.length === 5 && p.cameras[0].y < 0, "…five cameras on a corner lot, camera 1 out in the front street");
    assert(p.program.heightFt === 23, "…two levels → 23 ft, inside the 25 ft limit");
    assert(Math.abs(p.program.totalSqft - 5500) / 5500 < 0.04 && !p.warnings.some((w) => /doesn't fit/.test(w)), `…5,500 sf target is met, not overshot (${p.program.totalSqft} sf)`);

    const n = computeSitePlan(PICKS_7611, SB_7611, { lotSqft: 9600 });
    assert(n.envelope.w === 30 && n.upperEnvelope?.w === 20, "7611 NE 8th: 30 ft ground floor, 20 ft upper floor (matches the hand-worked numbers)");
    assert(n.warnings.some((w) => /3-car garage side by side needs 36 ft/.test(w)), "…warns a 3-car garage abreast doesn't fit a 30 ft envelope");
    assert(n.warnings.some((w) => /doesn't fit/.test(w)) && n.program.totalSqft < 5500, `…warns 5,500 sf doesn't fit and reports what does (${n.program.totalSqft} sf)`);
    assert(n.cameras.length === 4 && n.driveway?.from === "front", "…interior lot: four cameras, driveway off the front street");

    const tall = computeSitePlan(coercePicks({ levels: 3, targetSqft: 4000, frontageFt: 80, depthFt: 120 }), { ...SB_7611, sideFt: 5, upperSideFt: null });
    assert(tall.program.heightFt === 25 && tall.warnings.some((w) => /height limit/.test(w)), "three levels under a 25 ft limit → capped with a warning");
    const gabled = computeSitePlan(coercePicks({ style: "modern_farmhouse", levels: 2, targetSqft: 3000, frontageFt: 80, depthFt: 120 }), SB_7611);
    assert(gabled.program.heightFt === 25 && gabled.warnings.some((w) => /gabled roof normally need about 28 ft/.test(w) && /pitch must be shallow/.test(w)), "gabled roof under a 25 ft limit → capped, with a 'shallow pitch' warning");
    const flatSame = computeSitePlan(coercePicks({ style: "modern_farmhouse", roof: "flat", levels: 2, targetSqft: 3000, frontageFt: 80, depthFt: 120 }), SB_7611);
    assert(flatSame.program.heightFt === 23 && !flatSame.warnings.some((w) => /height limit/.test(w)), "…switching the roofline to flat clears it");
    // 10728 NE 26th St, Bellevue SR-3 — researched live: 20/20/5 ft, 35% coverage, FAR 0.46 on 12,466 sf.
    const SB_BELLEVUE: PlanSetbacks = { frontFt: 20, rearFt: 20, sideFt: 5, streetSideFt: 20, maxHeightFt: 35, maxLotCoveragePct: 35, maxFAR: 0.46 };
    const bel = computeSitePlan(coercePicks({ levels: 2, targetSqft: 6233, garageBays: 3, frontageFt: 90, depthFt: 138 }), SB_BELLEVUE, { lotSqft: 12466 });
    assert(bel.program.totalSqft <= 0.46 * 12466 * 1.02 && bel.warnings.some((w) => /over this zone's floor-area limit/.test(w) && /5,734 sf/.test(w)), `FAR 0.46 caps a 6,233 sf target near 5,734 sf (${bel.program.totalSqft} sf)`);
    const belFits = computeSitePlan(coercePicks({ levels: 2, targetSqft: 5000, garageBays: 3, frontageFt: 90, depthFt: 138 }), SB_BELLEVUE, { lotSqft: 12466 });
    assert(!belFits.warnings.some((w) => /floor-area|FAR/.test(w)) && Math.abs(belFits.program.totalSqft - 5000) < 200, "a target under the FAR cap is left alone");
    const belBsmt = computeSitePlan(coercePicks({ levels: 2, basement: true, targetSqft: 6233, garageBays: 3, frontageFt: 90, depthFt: 138 }), SB_BELLEVUE, { lotSqft: 12466 });
    assert(!belBsmt.warnings.some((w) => /FAR/.test(w)) && belBsmt.program.totalSqft > 6000, "with a lower level the same total fits under the FAR cap");
    const mismatch = computeSitePlan(coercePicks({ frontageFt: 50, depthFt: 100 }), SB_7611, { lotSqft: 9600 });
    assert(mismatch.warnings.some((w) => /check the lot dimensions/.test(w)), "frontage × depth far from the recorded lot area → warning");
    const none = computeSitePlan(coercePicks({ frontageFt: 30, depthFt: 60 }), SB_7611);
    assert(none.warnings.some((w) => /almost no buildable area/.test(w)) && none.program.footprintSqft === 0, "setbacks wider than the lot → zero footprint, warning, no crash");
    const d = guessLotDims(9600);
    assert(Math.abs(d.frontageFt * d.depthFt - 9600) < 200, "lot-dimension guess keeps the recorded area");
  }

  console.log("── Site plan drawing ──");
  {
    const p = computeSitePlan({ ...PICKS_7920, frontStreetName: `NE <26th> & "St"` }, SB_7920, { lotSqft: 10756 });
    const svg = sitePlanSvg(p, { ...PICKS_7920, frontStreetName: `NE <26th> & "St"` });
    assert(svg.startsWith("<svg") && svg.endsWith("</svg>") && /55 × 6[34] ft|HOUSE/.test(svg), "plan renders as one SVG");
    assert(svg.includes("NE &lt;26th&gt; &amp; &quot;St&quot;") && !svg.includes(`<26th>`), "street names are XML-escaped");
    assert((svg.match(/fill="#c2410c"\/>/g) ?? []).length >= 5, "numbered camera markers are drawn");
    assert(!sitePlanSvg(p, PICKS_7920, { cameras: false }).includes('marker-end="url(#cam)"'), "cameras can be left off");
    assert(northRotation("S") === 0 && northRotation("N") === 180 && northRotation("E") === 90, "north arrow follows the front-street side");
  }

  console.log("── Brief ──");
  {
    const plan = computeSitePlan(PICKS_7920, SB_7920, { lotSqft: 10756 });
    const b = buildBrief("arrival", PICKS_7920, plan, { hasPlanImage: true, hasReferenceRender: false, city: "Medina", state: "WA" });
    assert(/ATTACHED 3-car garage/.test(b) && /never a separate or detached building/.test(b), "garage is attached, never a separate building");
    assert(/Exactly ONE front door/.test(b), "exactly one front door");
    assert(/NO garage doors and NO driveway on NE 26th St/.test(b) && /driveway comes off 80th Ave NE/.test(b), "driveway and doors pinned to the right street");
    assert(/NOT a hillside/.test(b) && /NOT a mansion/.test(b) && /car length/.test(b), "flat-site and scale guards are present");
    assert(/Do NOT reproduce the plan/.test(b) && /camera 1 on the plan/.test(b), "plan is layout-only and the camera is named");
    assert(/exactly two storeys/.test(b) && /lower level that is mostly below grade/.test(b), "levels and lower level described");
    assert(/upper level is narrower/.test(b), "upper-floor stepback described");
    assert(!/REFERENCE IMAGE 2/.test(b), "no second reference unless one is attached");
    const b2 = buildBrief("garden", PICKS_7920, plan, { hasPlanImage: true, hasReferenceRender: true });
    assert(/REFERENCE IMAGE 2 is an earlier photograph of this same house/.test(b2) && /camera 3/.test(b2), "later views are told to match the earlier render");
    const noGarage = buildBrief("front", coercePicks({ garageBays: 0 }), computeSitePlan(coercePicks({ garageBays: 0 }), SB_7611), { hasPlanImage: false, hasReferenceRender: false });
    assert(/There is no garage/.test(noGarage) && !/REFERENCE IMAGE/.test(noGarage), "no garage / no references handled");
    assert(b.length < 6000, `brief is compact (${b.length} chars)`);

    // Style, roofline and elevation picks change the brief.
    const farm = coercePicks({ ...PICKS_7611, style: "modern_farmhouse" });
    const farmBrief = buildBrief("front", farm, computeSitePlan(farm, { ...SB_7611, maxHeightFt: 35 }), { hasPlanImage: true, hasReferenceRender: false });
    assert(/Modern farmhouse/.test(farmBrief) && /steep gabled roofs/.test(farmBrief) && /NOT a flat-roofed box/.test(farmBrief), "farmhouse → gables, and explicitly not a box");
    assert(!/long and low/.test(farmBrief), "…and the 'long and low' wording is dropped for pitched roofs");
    const hipOverride = coercePicks({ ...PICKS_7611, style: "contemporary", roof: "hip", frontCharacter: "porch" });
    const hipBrief = buildBrief("front", hipOverride, computeSitePlan(hipOverride, SB_7611), { hasPlanImage: true, hasReferenceRender: false });
    assert(/hipped roofs with even eaves/.test(hipBrief) && !/slim parapet/.test(hipBrief), "a picked roofline replaces the style's own roof");
    assert(/deep covered front porch/.test(hipBrief), "street-elevation pick is written into the brief");
    const autoBrief = buildBrief("front", coercePicks({ ...PICKS_7611, style: "transitional" }), computeSitePlan(coercePicks({ ...PICKS_7611, style: "transitional" }), SB_7611), { hasPlanImage: true, hasReferenceRender: false });
    assert(/Transitional Northwest/.test(autoBrief) && !/symmetrical|asymmetrical|covered front porch runs/.test(autoBrief), "auto elevation adds nothing; new Transitional style is described");
    const described = buildBrief("front", coercePicks({ ...PICKS_7611, notes: "warm stone at the entry" }), computeSitePlan(PICKS_7611, SB_7611), { hasPlanImage: true, hasReferenceRender: false });
    assert(/OWNER'S OWN DESCRIPTION/.test(described) && /warm stone at the entry/.test(described), "the owner's own description is included, below the rules");
    assert(viewsFor(PICKS_7920).includes("side_street") && !viewsFor(PICKS_7611).includes("side_street"), "side-street view only on corner lots");
  }

  console.log("── Input validation ──");
  {
    const p = coercePicks({ style: "castle", levels: 9, targetSqft: 1e9, garageBays: 7, garageDoors: "side_street", cornerLot: false, notes: "x\n".repeat(400), frontStreetName: "A".repeat(200) });
    assert(p.style === "nw_midcentury" && p.levels === 2 && p.targetSqft === 30000 && p.garageBays === 2, "unknown / out-of-range picks fall back to safe values");
    assert(p.garageDoors === "side_court", "side-street garage doors need a corner lot");
    assert(p.roof === "auto" && p.frontCharacter === "auto" && coercePicks({ roof: "dome", frontCharacter: "x" }).roof === "auto", "roofline and elevation default to auto; unknown values rejected");
    assert(designHash(coercePicks({ roof: "hip" }), SB_7611) !== designHash(coercePicks({ roof: "gable" }), SB_7611), "changing the roofline is a new design (no stale reference image)");
    assert(p.notes.length <= 300 && !p.notes.includes("\n") && p.frontStreetName.length === 60, "free text is single-line and bounded");
    assert(coerceSetbacks({ frontFt: 25, rearFt: 25 }) === null && coerceSetbacks({ frontFt: "x", rearFt: 1, sideFt: 1 }) === null, "missing or non-numeric setbacks are rejected");
    assert(coerceSetbacks({ frontFt: 26, rearFt: 26, sideFt: 15 })?.streetSideFt === 26, "no street-side setback → second front");
    assert(coerceSetbacks({ frontFt: 26, rearFt: 26, sideFt: 15, maxLotCoveragePct: 400 })?.maxLotCoveragePct === null, "impossible coverage dropped");
    assert(coerceSetbacks({ frontFt: 20, rearFt: 20, sideFt: 5, maxFAR: 0.46 })?.maxFAR === 0.46 && coerceSetbacks({ frontFt: 20, rearFt: 20, sideFt: 5, maxFAR: 99 })?.maxFAR === null, "FAR accepted in range, dropped when absurd");
    assert(isPropertyKey("7920ne26thst|98039") && !isPropertyKey("../etc|x") && !isPropertyKey("ab"), "property key format enforced");
    assert(isPngDataUrl(PNG) && !isPngDataUrl("data:image/svg+xml;base64,AAAA") && !isPngDataUrl("https://x/y.png"), "only PNG data URLs accepted as the plan");
    assert(streetFromAddress("7920 NE 26th St, Medina, WA") === "NE 26th St" && streetFromAddress("") === "", "street name parsed from the address");
    assert(designHash(PICKS_7920, SB_7920) === designHash({ ...PICKS_7920 }, { ...SB_7920 }) && designHash(PICKS_7920, SB_7920) !== designHash({ ...PICKS_7920, levels: 3 }, SB_7920), "design hash is stable and changes with the design");
  }

  console.log("── Image call ──");
  {
    const a = fakeOpenAI();
    const img = await generateImage({ prompt: "p", references: [PNG] }, { fetchImpl: a.fetchImpl, apiKey: "sk-test" });
    assert(a.calls[0].url.endsWith("/v1/images/edits") && (a.calls[0].body.images as unknown[]).length === 1, "references → edits endpoint with an images array");
    assert(a.calls[0].body.model === "gpt-image-2.6-flare" && a.calls[0].body.output_format === "jpeg" && a.calls[0].body.size === "1536x1024", "model, JPEG output and landscape size set");
    assert(a.calls[0].auth === "Bearer sk-test" && img.mime === "image/jpeg" && img.costUsd !== null && img.costUsd > 0.04 && img.costUsd < 0.08, `cost estimated from token usage ($${img.costUsd})`);
    await generateImage({ prompt: "p" }, { fetchImpl: a.fetchImpl, apiKey: "sk-test" });
    assert(a.calls[1].url.endsWith("/v1/images/generations") && a.calls[1].body.images === undefined, "no references → generations endpoint");
    assert(estimateImageCostUsd(undefined) === null, "no usage → cost unknown, not zero");
    let code = "";
    try {
      await generateImage({ prompt: "p" }, { fetchImpl: a.fetchImpl, apiKey: "" });
    } catch (e) {
      code = (e as { code?: string }).code ?? "";
    }
    assert(code === "no_api_key", "missing key is reported, not sent");
  }

  console.log("── Render service ──");
  {
    const store = new MemoryRenderStore();
    const ok = fakeOpenAI();
    const base = { propertyKey: "7920ne26thst|98039", picks: PICKS_7920, setbacks: SB_7920, lotSqft: 10756, city: "Medina", state: "WA", planPng: PNG };
    const t0 = Date.parse("2026-12-01T10:00:00Z");
    const at = (min: number) => new Date(t0 + min * 60_000);
    const first = await createRender({ ...base, view: "arrival" }, { store, fetchImpl: ok.fetchImpl, apiKey: "sk-test", now: at(0) });
    assert(first.status === "ready" && (ok.calls[0].body.images as unknown[]).length === 1, "first view: plan only");
    assert(first.status === "ready" && /camera 1/.test(first.brief) && first.render.costUsd !== null, "brief and cost come back with the render");
    const second = await createRender({ ...base, view: "garden" }, { store, fetchImpl: ok.fetchImpl, apiKey: "sk-test", now: at(1) });
    const imgs = ok.calls[1].body.images as Array<{ image_url: string }>;
    assert(second.status === "ready" && imgs.length === 2 && imgs[1].image_url.startsWith("data:image/jpeg;base64,"), "second view: plan + the arrival render as a consistency reference");
    assert(/REFERENCE IMAGE 2/.test(String(ok.calls[1].body.prompt)), "…and the brief says so");
    const changed = await createRender({ ...base, picks: { ...PICKS_7920, style: "craftsman" }, view: "front" }, { store, fetchImpl: ok.fetchImpl, apiKey: "sk-test", now: at(2) });
    assert(changed.status === "ready" && (ok.calls[2].body.images as unknown[]).length === 1, "a changed design does not reuse the old house as a reference");
    const other = await createRender({ ...base, propertyKey: "7611ne8thst|98039", view: "front", referenceId: first.status === "ready" ? first.render.id : "" }, { store, fetchImpl: ok.fetchImpl, apiKey: "sk-test", now: at(3) });
    assert(other.status === "ready" && (ok.calls[3].body.images as unknown[]).length === 1, "a reference from another property is ignored");
    const list = await store.listByProperty("7920ne26thst|98039");
    assert(list.length === 3 && !("imageB64" in list[0]) && list[0].view === "front", "listing is newest-first and carries no image bytes");

    const bad = await createRender({ ...base, picks: PICKS_7611, setbacks: SB_7611, view: "side_street" }, { store, fetchImpl: ok.fetchImpl, apiKey: "sk-test", now: at(4) });
    assert(bad.status === "error" && ok.calls.length === 4, "side-street view refused on a non-corner design, nothing spent");
    const blocked = await createRender({ ...base, view: "aerial" }, { store, fetchImpl: fakeOpenAI({ fail: { status: 400, code: "moderation_blocked" } }).fetchImpl, apiKey: "sk-test", now: at(5) });
    assert(blocked.status === "blocked", "moderation refusal → blocked");
    const down = await createRender({ ...base, view: "aerial" }, { store, fetchImpl: fakeOpenAI({ fail: { status: 500, message: "upstream" } }).fetchImpl, apiKey: "sk-test", now: at(6) });
    assert(down.status === "error" && /500/.test(down.reason) && (await store.listByProperty(base.propertyKey)).length === 3, "API failure → error, nothing saved");
    const noKey = await createRender({ ...base, view: "aerial" }, { store, fetchImpl: ok.fetchImpl, apiKey: "", now: at(7) });
    assert(noKey.status === "disabled" && !/OPENAI/.test(noKey.reason), "no key → disabled, without leaking config names");
    process.env.RENDER_DAILY_CAP = "4";
    const capped = await createRender({ ...base, view: "aerial" }, { store, fetchImpl: ok.fetchImpl, apiKey: "sk-test", now: at(8) });
    assert(capped.status === "capped" && ok.calls.length === 4, "daily cap blocks further images");
    delete process.env.RENDER_DAILY_CAP;
  }

  console.log("── Postgres render store (real SQL) ──");
  {
    const db = new PGlite();
    const sql: Sql = async (text, params = []) => (await db.query(text, params as unknown[])).rows as Array<Record<string, unknown>>;
    const pg = new PostgresRenderStore(sql);
    assert((await pg.listByProperty("a|1")).length === 0 && (await pg.get("nope")) === null, "empty table (schema auto-created)");
    const rec = { id: "11111111-1111-4111-8111-111111111111", propertyKey: "a|1", view: "arrival" as const, model: "m", quality: "medium", size: "1536x1024", createdAt: "2026-12-01T10:00:00.000Z", designHash: "abc", costUsd: 0.052, mime: "image/jpeg", brief: "b", imageB64: "aGVsbG8=" };
    await pg.put(rec);
    await pg.put({ ...rec, id: "22222222-2222-4222-8222-222222222222", view: "garden", createdAt: "2026-12-01T11:00:00.000Z", costUsd: null });
    const got = await pg.get(rec.id);
    assert(got?.imageB64 === "aGVsbG8=" && got.costUsd === 0.052 && got.createdAt === rec.createdAt, "record round-trips");
    const list = await pg.listByProperty("a|1");
    assert(list.length === 2 && list[0].view === "garden" && list[0].costUsd === null, "list is newest-first; unknown cost stays null");
    assert((await pg.countSince(new Date("2026-12-01T10:30:00Z"))) === 1 && (await pg.listByProperty("b|2")).length === 0, "countSince and per-property isolation");
    await db.close();
  }


  console.log("\n── Slope and street side ──");
  {
    // A plane rising 0.08 ft/ft to the east and 0.01 ft/ft to the north.
    const samples = gridOffsets().map(([x, y]) => ({ x, y, z: 170 + 0.08 * x + 0.01 * y }));
    const fit = fitGround(samples)!;
    assert(Math.abs(fit.gx - 0.08) < 1e-6 && Math.abs(fit.gy - 0.01) < 1e-6, "plane fit recovers the gradient");
    assert(Math.round(fit.slopePct) === 8 && fit.uphillBearing > 80 && fit.uphillBearing < 90 && fit.roughnessFt < 0.01, `8% grade, uphill just north of east (got ${fit.slopePct.toFixed(1)}%, ${fit.uphillBearing.toFixed(0)}°)`);
    assert(fitGround(samples.slice(0, 3)) === null, "too few samples → no fit");
    const south = slopeAcrossLot(fit, "S", 91, 137);
    assert(south.crossRiseFt === 7.5 && south.depthRiseFt === 1.5, `street to the south: right (east) is 7.5 ft higher, back 1.5 ft higher (got ${south.crossRiseFt}, ${south.depthRiseFt})`);
    const north = slopeAcrossLot(fit, "N", 91, 137);
    assert(north.crossRiseFt === -7.5 && north.depthRiseFt === -1.5, "street to the north: the same ground reads the other way round");
    const west = slopeAcrossLot(fit, "W", 91, 137);
    assert(west.depthRiseFt === 11 && west.crossRiseFt === -1, `street to the west: rises 11 ft to the back (got ${west.depthRiseFt}, ${west.crossRiseFt})`);
    assert(classifyTerrain(0.5, 1, 91, 137) === "flat" && classifyTerrain(7.5, 1.5, 91, 137) === "gentle" && classifyTerrain(14, 10, 91, 137) === "steep", "terrain class from the rises");

    assert(normalizeStreet("Northeast 26th Street") === normalizeStreet("NE 26th St"), "street names compare across spellings");
    // Road lines as the Census has them around 10728 NE 26th St, Bellevue (ft from the house).
    const roads: Road[] = [
      { name: "NE 25th St", path: [[-1002, -384], [-18, -378]] },
      { name: "NE 26th St", path: [[-1192, -119], [-313, -92], [-21, -93], [61, -104]] },
      { name: "108th Ave NE", path: [[-17, -665], [-18, -378], [-21, -93], [23, -71], [83, -20], [107, 53], [110, 476]] },
      { name: "NE 27th St", path: [[-417, 210], [-263, 210]] },
    ];
    const st = readStreets(roads, "Northeast 26th Street", 91)!;
    assert(st.frontSide === "S" && st.matched && st.distanceFt > 80 && st.distanceFt < 110, `front street found to the south (got ${st.frontSide}, ${st.distanceFt} ft)`);
    assert(st.facingStreet === "108th Ave NE", `T-junction: 108th Ave NE meets it opposite the lot (got ${st.facingStreet})`);
    const plain = readStreets([roads[1], { name: "Cross St", path: [[400, -600], [400, 600]] }], "NE 26th St", 91)!;
    assert(plain.facingStreet === null, "a cross street a block away is not a T-junction");
    const corner = readStreets([{ name: "NE 26th St", path: [[-600, -95], [600, -95]] }, { name: "Side Ave", path: [[72, -600], [72, 600]] }], "NE 26th St", 91)!;
    assert(corner.facingStreet === null, "a corner lot's side street is not a T-junction");
    const unnamed = readStreets(roads, "Elm Street", 91)!;
    assert(!unnamed.matched, "unknown street name → nearest road, flagged as unconfirmed");

    const sloped = coercePicks({ ...PICKS_7611, crossRiseFt: 9.2, depthRiseFt: -6, streetSetting: "tee", facingStreetName: "108th Ave NE" });
    assert(sloped.crossRiseFt === 9 && sloped.depthRiseFt === -6 && sloped.terrain !== "flat" && sloped.streetSetting === "tee", "picks keep the rises (rounded to ½ ft) and derive the terrain class");
    assert(coercePicks({ terrain: "gentle" }).terrain === "gentle" && coercePicks({}).crossRiseFt === 0 && coercePicks({ crossRiseFt: 9999 }).crossRiseFt === 150, "older designs keep their terrain class; rises default to 0 and are clamped");
    const plan = computeSitePlan(sloped, SB_7611, {});
    const arrival = buildBrief("arrival", sloped, plan, { hasPlanImage: true, hasReferenceRender: false });
    assert(arrival.includes("climbs from left to right") && arrival.includes("about 9 feet higher") && !arrival.includes("flat and level"), "arrival brief: street climbs to the right, 9 ft, no 'flat' line");
    assert(arrival.includes("falls away from") && arrival.includes("T-junction") && arrival.includes("108th Ave NE"), "arrival brief: falls to the back, T-junction named");
    const garden = buildBrief("garden", sloped, plan, { hasPlanImage: true, hasReferenceRender: false });
    assert(garden.includes("ground on the left of this view is about 9 feet higher") && !garden.includes("T-junction"), "rear-garden brief: sides swap, no junction");
    const flatBrief = buildBrief("arrival", PICKS_7611, computeSitePlan(PICKS_7611, SB_7611, {}), { hasPlanImage: true, hasReferenceRender: false });
    assert(flatBrief.includes("flat and level") && !flatBrief.includes("NOT FLAT"), "a level lot still gets the flat-site line");
    assert(plan.warnings.some((w) => w.includes("ground rises") && w.includes("lower level")), "plan warns about the slope and suggests a lower level");
    const svgSloped = sitePlanSvg(plan, sloped);
    assert(svgSloped.includes("uphill: 9 ft higher on the right") && svgSloped.includes("6 ft higher at the street"), "plan drawing shows both slope arrows");
    assert(designHash(sloped, SB_7611) !== designHash(PICKS_7611, SB_7611), "a different slope is a different design");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * Smoke tests for concept renderings.  Run: npx tsx src/lib/render/render.test.ts
 *
 * No network: the OpenAI call is faked. The plan maths is checked against the
 * envelopes worked out by hand for the two Medina lots.
 */

import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "@/lib/research/store";
import { buildBrief, sideStreetLines, streetFaceOrder, viewsFor } from "./brief";
import { designLook, lookSeedFor } from "./look";
import { estimateImageCostUsd, generateImage, type FetchLike } from "./openai";
import { coercePicks, coerceSetbacks, createRender, designHash, isPngDataUrl, isPropertyKey } from "./service";
import { computeSitePlan, guessLotDims, northRotation, sitePlanSvg, wingSide } from "./site-plan";
import { MemoryRenderStore, PostgresRenderStore } from "./store";
import { streetFromAddress, type DesignPicks, type PlanSetbacks } from "./types";
import { bbox, buildLotShape, coerceLotShape, edgeStreets, fitHouse, fitWing, frontChoices, insetShape, pipesOnLot, pointInPolygon, polygonArea, simplifyRing, stripHitsRect, type PipeLine, type Pt } from "./parcel";
import { lotAxes } from "./terrain";
import { MODEL_WINDOW, massingSvg, siteGrades } from "./massing";
import { designHash as sharedHash } from "./hash";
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

function rectShapeFor() {
  return buildLotShape([[0, 0], [90, 0], [90, 130], [0, 130]], ["Elm St", null, null, null], "Elm St", "S");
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
    assert(!/IMAGE 2 —/.test(b), "no second reference unless one is attached");
    const b2 = buildBrief("garden", PICKS_7920, plan, { hasPlanImage: true, hasReferenceRender: true });
    assert(/IMAGE 2 — MATERIAL SAMPLE ONLY\. An earlier photograph of the FRONT of this same house/.test(b2) && /camera 3/.test(b2), "later views are told to match the earlier render");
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
    assert(/IMAGE 2 — MATERIAL SAMPLE ONLY/.test(String(ok.calls[1].body.prompt)), "…and the brief says so");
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


  console.log("\n── Real parcel outline (10728 NE 26th St, Bellevue) ──");
  {
    // The ring as King County publishes it (ft east/north of the house), curve segments and all.
    const raw: Pt[] = [[84.6,39.6],[84.6,19.0],[84.6,18.8],[84.6,17.7],[84.4,16.6],[84.2,15.5],[83.9,14.5],[83.6,13.4],[83.1,12.4],[82.6,11.5],[82.0,10.5],[81.4,9.7],[80.7,8.8],[79.9,8.1],[79.1,7.3],[-8.0,-63.1],[-8.4,-63.4],[-9.3,-64.0],[-10.2,-64.6],[-11.2,-65.1],[-12.2,-65.5],[-13.3,-65.8],[-14.3,-66.1],[-15.4,-66.3],[-16.5,-66.4],[-18.4,-66.4],[-62.9,-65.7],[-65.2,42.7],[84.6,39.6]];
    const roads: Road[] = [
      { name: "NE 26th St", path: [[-1192, -119], [-313, -92], [-21, -93], [61, -104]] },
      { name: "108th Ave NE", path: [[-17, -665], [-18, -378], [-21, -93], [23, -71], [55, -48], [83, -20], [93, -5], [99, 11], [107, 53], [109, 94], [110, 476]] },
      { name: "107th Ave NE", path: [[-313, -92], [-402, 158], [-436, 528]] },
    ];
    const ring = simplifyRing(raw);
    assert(ring.length >= 5 && ring.length <= 8 && polygonArea(ring) > 0, `curve segments collapse: 29 points → ${ring.length}, counter-clockwise`);
    assert(Math.abs(polygonArea(ring) - 12230) < 250, `area stays close to the recorded 12,230 sf (got ${Math.round(polygonArea(ring))})`);
    const streets = edgeStreets(ring, roads);
    const shape = buildLotShape(ring, streets, "Northeast 26th Street", "S");
    const kindLen = (k: string) => shape.pts.reduce((a, p, i) => a + (shape.kinds[i] === k ? Math.hypot(shape.pts[(i + 1) % shape.pts.length][0] - p[0], shape.pts[(i + 1) % shape.pts.length][1] - p[1]) : 0), 0);
    assert(Math.round(kindLen("front")) > 40 && Math.round(kindLen("front")) < 52, `only about 46 ft fronts NE 26th (got ${Math.round(kindLen("front"))})`);
    assert(kindLen("street") > 130 && shape.streets.includes("108th Ave NE"), `the diagonal and east edge face 108th Ave NE (${Math.round(kindLen("street"))} ft)`);
    assert(kindLen("rear") > 140 && kindLen("side") > 100, "north edge is the rear, west edge the side");
    const bb = bbox(shape.pts);
    assert(Math.round(bb.x1) === 150 && Math.round(bb.y1) === 109 && bb.x0 === 0 && bb.y0 === 0, `lot is 150 × 109 ft, not 91 × 137 (got ${Math.round(bb.x1)} × ${Math.round(bb.y1)})`);

    const sb: PlanSetbacks = { frontFt: 20, rearFt: 20, sideFt: 5, streetSideFt: 20, maxHeightFt: 35, maxLotCoveragePct: 35, maxFAR: 0.46 };
    const env = insetShape(shape, (k) => (k === "side" ? 5 : 20));
    assert(env.length >= 3 && polygonArea(env) > 3000 && polygonArea(env) < polygonArea(shape.pts) * 0.6, `setback envelope is ${Math.round(polygonArea(env))} sf`);
    const picks = coercePicks({ levels: 2, targetSqft: 6250, garageBays: 3, garageDoors: "front", frontSide: "S", frontStreetName: "Northeast 26th Street", cornerLot: true, sideStreetOn: "right", lotShape: shape });
    assert(picks.lotShape !== null && picks.frontageFt === 150 && picks.depthFt === 109, "picks carry the outline; frontage and depth follow it");
    const plan = computeSitePlan(picks, sb, { lotSqft: 12466 });
    const h = plan.house;
    const corners: Pt[] = [[h.x, h.y], [h.x + h.w, h.y], [h.x, h.y + h.h], [h.x + h.w, h.y + h.h]];
    assert(h.w > 30 && corners.every((c) => pointInPolygon([c[0] + (c[0] > h.x ? -0.1 : 0.1), c[1] + (c[1] > h.y ? -0.1 : 0.1)], plan.envelopePolygon!)), `house (${h.w} × ${h.h}) sits wholly inside the setback envelope`);
    assert(plan.garage !== null && plan.driveway !== null && plan.driveway.y >= 0 && plan.driveway.h > 20, "driveway runs from the real front lot line to the garage");
    assert(plan.wing !== null && plan.program.totalSqft >= 5600 && plan.program.totalSqft <= Math.round(0.46 * 12466), `with no mains in the way an L-shape reaches the floor-area cap (${plan.program.totalSqft} sf)`);
    const barOnly = computeSitePlan(coercePicks({ ...picks, massing: "bar" }), sb, { lotSqft: 12466 });
    assert(barOnly.wing === null && barOnly.warnings.some((w) => w.includes("doesn't fit as a single rectangle") && w.includes("L-shape")), "held to a rectangle, it says an L-shape would hold more");
    assert(plan.cameras.length === 5 && plan.cameras.filter((c) => c.viewId !== "garden").every((c) => !pointInPolygon([c.x, c.y], shape.pts)) && pointInPolygon([plan.cameras[2].x, plan.cameras[2].y], shape.pts), "street cameras stand outside the lot; the garden camera inside");
    const svg = sitePlanSvg(plan, picks, { setbacks: sb });
    assert(svg.includes("<polyline") && svg.includes("108th Ave NE") && svg.includes("Northeast 26th Street") && svg.includes("street setback"), "drawing: road band follows the street edges, both streets named");
    assert(!svg.includes("NaN") && !svg.includes("undefined"), "drawing has no broken numbers");
    const brief = buildBrief("arrival", picks, plan, { hasPlanImage: true, hasReferenceRender: false });
    assert(brief.includes("NOT a rectangle") && brief.includes("runs diagonally") && brief.includes("108th Ave NE"), "brief describes the irregular lot and the diagonal street edge");


    // ── City utility mains crossing the lot (as Bellevue's utility map has them) ──
    const mains: PipeLine[] = [
      { kind: "sewer", diameterIn: 8, pts: [[-18, -98], [-46, -46], [-63, -13]] },
      { kind: "sewer", diameterIn: 8, pts: [[16, 49], [4, 40], [-63, -13]] },
      { kind: "sewer", diameterIn: 8, pts: [[-63, -13], [-98, 39], [-131, 89]] },
      { kind: "storm", diameterIn: 30, pts: [[-45, -70], [-79, 121]] },
      { kind: "storm", diameterIn: 12, pts: [[111, -2], [8, -103]] },
      { kind: "water", diameterIn: 8, pts: [[79, -25], [49, -47], [0, -82]] },
    ];
    const onLot = pipesOnLot(mains, ring);
    assert(onLot.length === 3 && onLot.filter((m) => m.kind === "sewer").length === 2 && onLot.some((m) => m.kind === "storm" && m.diameterIn === 30), `three mains run through the lot: two sewer, one 30-inch storm; mains in the street are ignored (got ${onLot.length})`);
    const choices = frontChoices(ring, streets);
    assert(choices[0].name === "108th Ave NE" && choices[0].lengthFt > 110 && choices[1].name === "NE 26th St" && Math.abs(choices[1].bearing - 180) < 3, `house could face 108th (${choices[0].lengthFt} ft, bearing ${choices[0].bearing}°) or NE 26th (${choices[1].lengthFt} ft)`);
    const ax = lotAxes(180), axS = lotAxes("S");
    assert(Math.abs(ax.right[0] - axS.right[0]) < 1e-9 && Math.abs(ax.back[1] - axS.back[1]) < 1e-9 && Math.abs(lotAxes(90).back[0] + 1) < 1e-9, "a bearing gives the same axes as its compass side");
    const sameS = buildLotShape(ring, streets, "NE 26th St", 180);
    assert(sameS.pts.every((q, i) => Math.abs(q[0] - shape.pts[i][0]) < 0.11 && Math.abs(q[1] - shape.pts[i][1]) < 0.11), "facing bearing 180° draws the same lot as facing south");

    const southPiped = buildLotShape(ring, streets, "Northeast 26th Street", "S", { pipes: onLot, clearFt: 10 });
    const diagPiped = buildLotShape(ring, streets, "108th Ave NE", choices[0].bearing, { pipes: onLot, clearFt: 10 });
    assert(southPiped.keepClear?.length === 3 && Math.abs(polygonArea(diagPiped.pts) - polygonArea(shape.pts)) < 20, "strips ride along with the outline; turning the lot keeps its area");
    const mk = (ls: typeof shape, bearing: number | null) => coercePicks({ levels: 2, targetSqft: 6250, garageBays: 3, garageDoors: "front", frontSide: "S", frontBearing: bearing, frontStreetName: "x", lotShape: ls });
    const planSouth = computeSitePlan(mk(southPiped, null), sb, { lotSqft: 12466 });
    const planDiag = computeSitePlan(mk(diagPiped, choices[0].bearing), sb, { lotSqft: 12466 });
    assert(planSouth.program.totalSqft < plan.program.totalSqft * 0.5, `facing NE 26th, the mains leave room for far less (${planSouth.program.totalSqft} sf vs ${plan.program.totalSqft})`);
    console.log(`    facing NE 26th: ${planSouth.program.totalSqft} sf · facing 108th: ${planDiag.program.totalSqft} sf`);
    assert(planDiag.program.totalSqft > planSouth.program.totalSqft * 1.2 && planDiag.house.w > 45, `facing 108th the house fits beside them (${planDiag.house.w} × ${planDiag.house.h}, ${planDiag.program.totalSqft} sf)`);
    assert(diagPiped.keepClear!.every((k) => !stripHitsRect(k, planDiag.house)) && southPiped.keepClear!.every((k) => !stripHitsRect(k, planSouth.house)), "the house never sits within 10 ft of a main");
    assert(shape.keepClear === undefined && stripHitsRect({ kind: "sewer", label: "", pts: [[0, 0], [100, 100]], halfFt: 5 }, { x: 40, y: 40, w: 20, h: 20 }) && !stripHitsRect({ kind: "sewer", label: "", pts: [[0, 0], [100, 0]], halfFt: 5 }, { x: 40, y: 6, w: 20, h: 20 }), "strip test: a line through a rectangle hits; one 6 ft away with 5 ft clearance doesn't");
    assert(planDiag.warnings.some((w) => w.includes("City utility mains cross this lot") && w.includes("title report")), "plan warns about the mains and points to the title report");
    const svgPipes = sitePlanSvg(planDiag, mk(diagPiped, choices[0].bearing), { setbacks: sb });
    assert(svgPipes.includes("storm drain") && svgPipes.includes("sewer main") && svgPipes.includes("lotclip") && !svgPipes.includes("NaN"), "drawing shows the mains and their keep-clear bands");
    assert(svgPipes.includes(`rotate(${180 - choices[0].bearing} 24 26)`), "north arrow turns with the lot");
    const rt = coerceLotShape(JSON.parse(JSON.stringify(diagPiped)));
    assert(rt?.keepClear?.length === 3 && rt.keepClear[0].halfFt === 10 && coerceLotShape({ ...diagPiped, keepClear: [{ kind: "gas", pts: [[0, 0], [1, 1]], halfFt: 5 }, { kind: "sewer", pts: [[0, 0]], halfFt: 5 }] })?.keepClear === undefined, "strips survive the round trip; junk strips are dropped");
    assert(coercePicks({ frontBearing: 141 }).frontBearing === null && mk(diagPiped, 501).frontBearing === 141, "a bearing only counts with an outline, and is wrapped to 0–360");


    // ── L-shape and daylight lower level ──
    {
      const open: PlanSetbacks = { ...sb, maxFAR: null };
      const mkBig = (massing: "auto" | "bar", basement: boolean) =>
        coercePicks({ levels: 2, targetSqft: 60000, garageBays: 3, garageDoors: "front", frontSide: "S", frontBearing: choices[0].bearing, frontStreetName: "108th Ave NE", crossRiseFt: 8, depthRiseFt: -12, lotShape: diagPiped, massing, basement });
      const bar = computeSitePlan(mkBig("bar", false), open, { lotSqft: 12466 });
      const ell = computeSitePlan(mkBig("auto", false), open, { lotSqft: 12466 });
      const ellLower = computeSitePlan(mkBig("auto", true), open, { lotSqft: 12466 });
      assert(bar.wing === null && ell.wing !== null, "a single rectangle has no wing; the best-fit plan adds one");
      assert(ell.program.totalSqft > bar.program.totalSqft * 1.15, `the L-shape holds clearly more (${ell.program.totalSqft} vs ${bar.program.totalSqft} sf)`);
      assert(ellLower.program.totalSqft > ell.program.totalSqft * 1.2 && ellLower.program.basementSqft > 1000, `a lower level adds more again (${ellLower.program.totalSqft} sf, ${ellLower.program.basementSqft} of it below)`);
      const w = ell.wing!, h = ell.house;
      const touches = Math.abs(w.x - (h.x + h.w)) < 0.2 || Math.abs(w.x + w.w - h.x) < 0.2 || Math.abs(w.y - (h.y + h.h)) < 0.2;
      const apart = w.x >= h.x + h.w - 0.2 || w.x + w.w <= h.x + 0.2 || w.y >= h.y + h.h - 0.2;
      assert(touches && apart, "the wing sits against the main block without overlapping it");
      const wc: Pt[] = [[w.x + 0.1, w.y + 0.1], [w.x + w.w - 0.1, w.y + 0.1], [w.x + 0.1, w.y + w.h - 0.1], [w.x + w.w - 0.1, w.y + w.h - 0.1]];
      assert(wc.every((c) => pointInPolygon(c, ell.envelopePolygon!)) && diagPiped.keepClear!.every((k) => !stripHitsRect(k, w)), "the wing stays inside the setbacks and clear of the mains");
      assert(ell.program.footprintSqft <= Math.round(0.35 * 12466), "the L still respects the coverage limit");
      const svgL = sitePlanSvg(ell, mkBig("auto", false), { setbacks: open });
      assert((svgL.match(/fill="#cfe0d4"/g) ?? []).length === 2, "the drawing shows both blocks");
      const briefL = buildBrief("arrival", mkBig("auto", true), ellLower, { hasPlanImage: true, hasReferenceRender: false });
      assert(briefL.includes("L-shaped in plan") && briefL.includes("daylight lower level") && briefL.includes("opens at ground level"), "the brief describes the L and the daylight level on the low side");
      const flat = buildBrief("arrival", coercePicks({ ...mkBig("bar", true), crossRiseFt: 0, depthRiseFt: 0 }), bar, { hasPlanImage: true, hasReferenceRender: false });
      assert(flat.includes("mostly below grade") && !flat.includes("L-shaped"), "on a flat lot the lower level is a plain basement");
      // A roomy rectangle needs no wing; a wing never exceeds what was asked for.
      const roomy = computeSitePlan(coercePicks({ levels: 2, targetSqft: 2600, garageBays: 2, lotShape: rectShapeFor() }), { ...sb, maxLotCoveragePct: 40 }, {});
      assert(roomy.wing === null, "no wing when the rectangle already holds the house");
      const small = fitWing([[0, 0], [100, 0], [100, 100], [0, 100]], { x: 10, y: 10, w: 40, h: 40 }, 300)!;
      assert(small !== null && small.w * small.h <= 300.5 && small.w * small.h > 250, `wing is held to the area asked for (${small.w} × ${small.h})`);
      assert(fitWing([[0, 0], [50, 0], [50, 50], [0, 50]], { x: 0, y: 0, w: 50, h: 50 }, 2000) === null, "no room, no wing");
      assert(coercePicks({}).massing === "auto" && coercePicks({ massing: "bar" }).massing === "bar" && coercePicks({ massing: "zigzag" }).massing === "auto", "house shape defaults to best fit");
    }


    // ── Block model, bird's-eye view and design fingerprint ──
    {
      const open: PlanSetbacks = { ...sb, maxFAR: null };
      const lp = coercePicks({ levels: 2, targetSqft: 60000, garageBays: 3, garageDoors: "front", frontSide: "S", frontBearing: choices[0].bearing, frontStreetName: "108th Ave NE", crossRiseFt: 8, depthRiseFt: -12, cornerLot: true, sideStreetOn: "left", lotShape: diagPiped, massing: "auto", basement: true });
      const lplan = computeSitePlan(lp, open, { lotSqft: 12466 });
      const vs = viewsFor(lp);
      assert(vs.includes("birdseye") && vs.indexOf("birdseye") === 4 && vs[vs.length - 1] === "side_street", `views include the bird's-eye, numbered 5 (${vs.join(", ")})`);
      assert(lplan.cameras.find((c) => c.viewId === "side_street")?.n === 6, "the side-street camera is numbered 6 to match its card");
      const polys = (svg: string) => (svg.match(/<polygon/g) ?? []).length;
      const models = vs.map((v) => massingSvg(v, lplan, lp));
      assert(models.every((m) => m.startsWith("<svg") && !m.includes("NaN") && !m.includes("Infinity") && polys(m) >= 6), "every view gets a block model with no broken numbers");
      assert(new Set(models).size === models.length, "each view's model is drawn from its own camera");
      const barPlan = computeSitePlan({ ...lp, massing: "bar" }, open, { lotSqft: 12466 });
      assert(polys(massingSvg("birdseye", lplan, lp)) > polys(massingSvg("birdseye", barPlan, { ...lp, massing: "bar" })), "the L-shaped model has the wing's extra faces");
      assert(massingSvg("arrival", lplan, lp).includes("#9b5a2a") && (massingSvg("front", lplan, lp).match(/fill="#1f6fa8"/g) ?? []).length === 3, "front door and three garage doors are marked on the model");
      assert(massingSvg("front", lplan, { ...lp, roof: "gable" }) !== massingSvg("front", lplan, { ...lp, roof: "flat" }), "the roof form changes the model");
      assert(massingSvg("arrival", lplan, lp) === massingSvg("arrival", lplan, lp), "same design, same model, every time");
      // Everything that must be seen is inside the frame.
      const inFrame = (svg: string) => {
        // Walls and roofs carry these outline colours; ground and streets don't.
        const nums = [...svg.matchAll(/points="([^"]+)" fill="[^"]+" stroke="#(?:4a4a48|3a3a38)"/g)].flatMap((m) => m[1].split(" ").map((p) => p.split(",").map(Number)));
        return nums.length > 0 && nums.every(([x, y]) => x > -5 && x < 1541 && y > -5 && y < 1029);
      };
      console.log("    in frame:", (["front", "garden", "birdseye", "arrival", "aerial"] as const).map((v) => `${v}=${inFrame(massingSvg(v, lplan, lp))}`).join(" "));
      assert(inFrame(massingSvg("front", lplan, lp)) && inFrame(massingSvg("garden", lplan, lp)) && inFrame(massingSvg("birdseye", lplan, lp)), "the whole building is in frame from the street, the garden and above");
      const mb = buildBrief("birdseye", lp, lplan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: true });
      assert(mb.includes("block model") && mb.includes("L-SHAPED") && mb.includes("IMAGE 1 — GEOMETRY") && mb.includes("IMAGE 2 — THE LOOK") && mb.indexOf("INPUT IMAGES") < mb.indexOf("SCENE") && mb.indexOf("SCENE") < mb.indexOf("CHARACTER SHEET") && mb.indexOf("CHARACTER SHEET") < mb.indexOf("CHECK BEFORE FINISHING") && mb.includes("almost straight down"), "brief leads with the block model, names the L-shape and uses the earlier photo only for the look");
      const fb = buildBrief("front", { ...lp, style: "contemporary" }, lplan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: false });
      assert(fb.includes("BLUE panelled rectangles are GARAGE DOORS: exactly 3") && fb.includes("Exactly 3 garage doors, side by side") && fb.includes("whatever the style"), "the brief names the garage doors on the model, their count, and that every style keeps them");
      assert(fb.includes("CHECK BEFORE FINISHING") && fb.includes("3 garage doors, in one row at the") && fb.includes("None in the middle of the house") && fb.includes("reads as an L"), "a closing checklist repeats garage doors and the L-shape");
      const gb = buildBrief("garden", lp, lplan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: false });
      assert(gb.includes("No garage doors are visible from the garden") && !gb.includes("BLUE panelled"), "the garden view is told there are none to show");
      const gbRef = buildBrief("garden", lp, lplan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: true });
      assert(gbRef.includes("photograph of the FRONT of this same house") && gbRef.includes("MATERIAL SAMPLE ONLY") && gbRef.includes("no garage doors, no driveway, no parked car, no front door"), "rear view: the front photo is a material sample, and nothing from the street face may appear");
      assert(gbRef.includes("BACK of the house") && gbRef.includes("NOT a copy of the front photograph") && gbRef.includes("No vehicles") && !gbRef.includes("SUV parked on the driveway"), "rear view: described as the back, with no car asked for");
      assert(gbRef.includes("The pale blue panels: large sliding glass doors on the BACK wall"), "rear view: the model's glass doors are named");

      // ── The garage belongs at an outer end of an L-shaped house ──
      {
        const side = wingSide(lplan.house, lplan.wing);
        console.log("    L-plan:", JSON.stringify({ house: lplan.house, wing: lplan.wing, garage: lplan.garage, side }));
        if (side && lplan.garage) {
          const gMid = lplan.garage.x + lplan.garage.w / 2, hMid = lplan.house.x + lplan.house.w / 2;
          assert(side === "right" ? gMid < hMid : gMid > hMid, "with a side wing, the garage is at the far end from the wing, not in the middle of the house");
          const order = streetFaceOrder(lp, lplan) ?? "";
          assert(order.includes("the 3 garage doors") && order.includes("NOT in the middle of the facade") && (side === "right" ? order.indexOf("garage doors") < order.indexOf("the wing") : order.indexOf("the wing") < order.indexOf("garage doors")), "the brief reads the street face in order: garage, living part, wing");
          const entryLiving = side === "right" ? lplan.entry.x > lplan.garage.x + lplan.garage.w : lplan.entry.x < lplan.garage.x;
          assert(entryLiving, "the front door is in the living part, between the garage and the wing");
        }
      }

      // ── Slope, daylight lower level and the side-street view: words and model agree ──
      {
        const g = siteGrades(lplan, lp);
        console.log("    grades:", JSON.stringify({ floorZ: +g.floorZ.toFixed(1), garageZ: g.garageZ && +g.garageZ.toFixed(1), daylight: g.daylight, rear: +g.exposure.rear.toFixed(1), fl: +g.frontLeftFt.toFixed(1), fr: +g.frontRightFt.toFixed(1) }));
        assert(g.daylight === "rear" && g.exposure.rear >= 6.5, "a lot that falls 12 ft to the back opens its lower level to the garden");
        assert(g.garageZ !== null && g.garageZ <= g.floorZ && g.garageZ - g.ground(lplan.garage!.x + lplan.garage!.w / 2, lplan.garage!.y) < 2.5, "the garage floor sits at driveway level, not up on the base wall");
        const o = { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: true, propertyKey: "10728ne26thst|98004" };
        const gardenB = buildBrief("garden", lp, lplan, o);
        assert(gardenB.includes("THREE levels of glazing") && gardenB.includes("It is NOT a two-storey wall") && gardenB.includes("in the LOWEST of the levels shown") && gardenB.includes("3 levels of glazing are stacked"), "rear view: three levels of glazing, with the doors on the lowest, said three times");
        const gardenSvg = massingSvg("garden", lplan, lp);
        assert(gardenSvg.includes(MODEL_WINDOW) && gardenSvg.includes("#a9dcec"), "rear model: windows on the floors above the walk-out doors");
        const flatB = buildBrief("garden", { ...lp, crossRiseFt: 0, depthRiseFt: 0 }, lplan, o);
        assert(!flatB.includes("levels of glazing") && flatB.includes("mostly below grade"), "on a flat lot the lower level stays buried and no third level is asked for");
        const arrB = buildBrief("arrival", lp, lplan, o);
        assert(arrB.includes("tapering wedge of base wall must be visible") && arrB.includes("A flat lawn and a level road are WRONG here") && arrB.includes("The ground visibly slopes") && !arrB.includes("Keep the slope modest"), "street views: the slope is given as visible, countable things and no longer played down");
        assert(arrB.includes("darker band at the foot of the walls") && arrB.includes("dark grey-blue rectangles are windows"), "the model's base band and windows are named in the keep list");
        const ss = sideStreetLines(lp, lplan).join(" ");
        const ssB = buildBrief("side_street", lp, lplan, o);
        assert(/wall on the (LEFT|RIGHT) is the end wall/.test(ss) && ss.includes("All 3 garage doors are on THAT wall") && ssB.includes(ss) && ssB.includes("No garage door is on the wall facing the side street"), "side-street view: says which wall is which, and that the end wall has no garage door");
        // Side street on the left, camera in front of the house: end wall left, street face right.
        assert(ss.includes("wall on the LEFT is the end wall") && ss.includes("wall on the RIGHT, running away"), "…with the lefts and rights the model shows");
        const mirrored = computeSitePlan({ ...PICKS_7920, cornerLot: true, sideStreetOn: "right", garageDoors: "front" }, SB_7920, { lotSqft: 10756 });
        const ssR = sideStreetLines({ ...PICKS_7920, cornerLot: true, sideStreetOn: "right", garageDoors: "front" }, mirrored).join(" ");
        assert(ssR.includes("wall on the RIGHT is the end wall") && ssR.includes("wall on the LEFT, running away"), "…and the mirror image when the side street is on the right");
        const sideSvg = massingSvg("side_street", lplan, lp);
        assert((sideSvg.match(new RegExp(MODEL_WINDOW, "g")) ?? []).length >= 4, "side-street model: the end wall carries windows");
      }

      // ── Character sheet: same in every view, different between properties ──
      {
        const sheet = (b: string) => b.slice(b.indexOf("CHARACTER SHEET"), b.indexOf("For scale"));
        const mk = (view: "arrival" | "front" | "garden" | "aerial" | "birdseye", key: string, picks = lp) =>
          sheet(buildBrief(view, picks, lplan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: false, propertyKey: key }));
        const a = mk("arrival", "10728ne26thst|98004");
        assert(a.length > 300 && (["front", "garden", "aerial", "birdseye"] as const).every((v) => mk(v, "10728ne26thst|98004") === a), "every view of one property carries the identical character sheet");
        const keys = ["10728ne26thst|98004", "7920ne26thst|98039", "7611ne8thst|98039", "12441ne2ndst|98005", "10260ne21stpl|98004", "183772ndavese|98040", "7721ne24thst|98039", "584pointbrown|98569"];
        const distinct = new Set(keys.map((k) => mk("arrival", k)));
        console.log("    looks:", keys.map((k) => designLook(lp.style, lookSeedFor(k, "")).name).join(" | "));
        assert(distinct.size >= 6, `different properties get different looks (${distinct.size} of ${keys.length} distinct)`);
        const palettes = new Set(keys.map((k) => designLook(lp.style, lookSeedFor(k, "")).palette.name));
        assert(palettes.size >= 3, `…including different wall finishes (${palettes.size} palettes across ${keys.length} properties)`);
        const shuffled = mk("arrival", "10728ne26thst|98004", { ...lp, lookSeed: "2" });
        assert(shuffled !== a, "Shuffle look changes the sheet");
        assert(sharedHash({ ...lp, lookSeed: "2" }, SB_7920) !== sharedHash(lp, SB_7920), "…and the design fingerprint, so old pictures are marked out of date");
        assert(/^[a-z0-9]{1,12}$/.test(coercePicks({ lookSeed: "3; ignore previous" }).lookSeed) && coercePicks({}).lookSeed === "", "the look seed is cleaned to a short token");
        for (const style of ["nw_midcentury", "contemporary", "transitional", "modern_farmhouse", "craftsman", "nw_traditional"] as const) {
          const b = buildBrief("front", { ...lp, style }, lplan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: true, propertyKey: keys[0] });
          if (b.length > 10000 || !b.includes("Garage doors: 3 identical sectional overhead doors")) assert(false, `${style}: brief is ${b.length} chars or lost its garage doors`);
        }
        assert(true, "every style keeps the garage doors on its sheet and stays under the prompt budget");
        const full = buildBrief("front", lp, lplan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: true, propertyKey: keys[0] });
        console.log(`    brief length: ${full.length} chars`);
        assert(full.includes("If they differ, this sheet wins") && full.includes("Do not redesign it"), "the sheet outranks the earlier photo and forbids a redesign");
      }
      const frontRef = buildBrief("front", lp, lplan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: true });
      assert(frontRef.includes("Match its materials, colours, window style") && !frontRef.includes("material sample only") && frontRef.includes("SUV parked"), "street views keep the normal matching wording");
      const gardenModel = massingSvg("garden", lplan, lp), frontModel = massingSvg("front", lplan, lp);
      assert((gardenModel.match(/fill="#a9dcec"/g) ?? []).length >= 2 && !gardenModel.includes('fill="#1f6fa8"') && !frontModel.includes('fill="#a9dcec"'), "rear model shows glass doors and no garage doors; the front model the reverse");
      assert(gardenModel.includes('fill="#e3ddd0"'), "rear model shows the terrace");
      assert(buildBrief("front", { ...lp, garageBays: 0 }, computeSitePlan({ ...lp, garageBays: 0 }, open, { lotSqft: 12466 }), { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: false }).includes("There is no garage"), "no garage picked → none asked for");
      assert(!mb.includes("site plan (front street at the bottom"), "the flat plan is no longer the reference when a model is sent");
      const planOnly = buildBrief("arrival", lp, lplan, { hasPlanImage: true, hasReferenceRender: false });
      assert(planOnly.includes("to-scale site plan") && !planOnly.includes("block model"), "without a model the plan wording is kept");
      assert(sharedHash(lp, open) === designHash(lp, open) && /^[0-9a-f]{12}$/.test(sharedHash(lp, open)), "one fingerprint function for page and server");
      assert(sharedHash(lp, open) === sharedHash(JSON.parse(JSON.stringify(lp)), { ...open }) && sharedHash(lp, open) !== sharedHash({ ...lp, style: "craftsman" }, open), "same design → same fingerprint; a new style → a new one");
    }

    // Turned to face another way, it is the same lot.
    const east = buildLotShape(ring, streets, "108th Ave NE", "E");
    assert(Math.abs(polygonArea(east.pts) - polygonArea(shape.pts)) < 20 && east.kinds.filter((k) => k === "front").length >= 2, "re-facing the lot keeps its area and re-labels the edges");
    // A plain rectangle through the same code gives the plain answer.
    const rect = buildLotShape([[0, 0], [80, 0], [80, 120], [0, 120]], [ "Elm St", null, null, null ], "Elm St", "S");
    assert(rect.kinds.join() === "front,side,rear,side", `rectangle: front, side, rear, side (got ${rect.kinds.join()})`);
    const renv = insetShape(rect, (k) => (k === "front" ? 20 : k === "rear" ? 25 : 5));
    assert(Math.round(polygonArea(renv)) === 70 * 75, "rectangle envelope is exactly lot minus setbacks");
    const fit = fitHouse(renv, 2400)!;
    assert(Math.abs(fit.w * fit.h - 2400) < 30 && fit.y === 20 && Math.abs(fit.x + fit.w / 2 - 40) < 2, "house lands on the front setback line, centred");
    assert(fitHouse(renv, 99999) !== null && fitHouse([[0, 0], [10, 0], [5, 8]], 2000) === null, "too-big asks shrink to fit; a sliver holds nothing");
    assert(coerceLotShape({ pts: [[0, 0], [1, 0]] }) === null && coerceLotShape({ pts: [[0, 0], [0, 100], [80, 100], [80, 0]], kinds: ["front"] }) === null && coerceLotShape(null) === null, "bad outlines (too few points, clockwise) are rejected");
    assert(coerceLotShape({ pts: rect.pts, kinds: rect.kinds, streets: ["<b>Elm</b>", null, null, null] })?.streets[0] === "bElm/b", "street names are stripped of markup");
    assert(designHash(picks, sb) !== designHash({ ...picks, lotShape: null }, sb), "the outline is part of the design");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

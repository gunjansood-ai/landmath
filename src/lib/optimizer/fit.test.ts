/**
 * Neighborhood-fit, plan-memory and share-link smoke tests.
 * Run: npx tsx src/lib/optimizer/fit.test.ts
 */
import { optimizeProperty, assessNeighborhoodFit } from "./index";
import { classifyPresentUse, ringFromStats, emptyRing, type NeighborhoodContext, type RingMix } from "@/lib/neighborhood-context";
import { buildShareUrl, decodeShare, SHARE_PARAM } from "@/lib/share-link";
import { geoFromAddress } from "@/lib/load-property";
import { planKeyFor, isEmptyPlan, type PropertyData, type FinancingConfig } from "@/store/useStore";
import type { NeighborhoodData } from "@/lib/buildability";

let pass = 0;
let fail = 0;
function assert(cond: boolean, msg: string) {
  if (cond) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.error(`  ✗ ${msg}`); }
}

const financing: FinancingConfig = {
  type: "traditional", downPaymentPct: 20, interestRate: 6.75,
  loanTermYears: 30, points: 0,
  constructionFinancing: "hard_money", constructionLtcPct: 0.8,
  constructionRate: 10, constructionPoints: 2,
};

const ring = (radiusMiles: number, mix: Partial<RingMix>): RingMix => {
  const r = { ...emptyRing(radiusMiles), ...mix };
  r.total = r.sfr + r.duplex + r.triplex + r.fourplex + r.townhome + r.apartment + r.condo;
  return r;
};

function neighborhood(context: NeighborhoodContext | undefined): NeighborhoodData {
  const zero = { sfr: 0, sfr_with_adu: 0, duplex: 0, triplex: 0, fourplex: 0, five_plus: 0, condo: 0, other: 0 };
  return {
    radiusM: 400, parcelCount: 180, parcels: [], sales: [],
    typology: { total: 180, counts: { ...zero, sfr: 180 }, shares: { ...zero, sfr: 1 } },
    recentMultiUnitCount: 0, medianHomeSqft: null, p25HomeSqft: null, p75HomeSqft: null,
    medianLotSqft: 12000, isSparse: false, sourceCity: "Bellevue", context,
  };
}

function makeProperty(o: Partial<PropertyData>): PropertyData {
  return {
    id: "test", address: "10728 Northeast 26th Street", city: "Bellevue", state: "WA",
    zip: "98004", county: "King", lotSizeSqft: 12466, zoningCode: "SR-3",
    beds: 3, baths: 2, currentSqft: 1800, yearBuilt: 1962,
    listingPrice: 1500000, taxAssessedValue: 1400000, annualPropertyTax: 12900,
    stories: 1, garage: true, hoaMonthly: 0, floodZone: false,
    isKingCounty: true, lat: 47.6332, lng: -122.1975,
    ...o,
  };
}

const allSfr: Pick<NeighborhoodContext, "quarterMile" | "oneMile"> = {
  quarterMile: ring(0.25, { sfr: 210 }),
  oneMile: ring(1, { sfr: 1900 }),
};

console.log("── KC present-use classification ──");
{
  assert(classifyPresentUse("Single Family(Res Use/Zone)                       ") === "sfr", "padded KC 'Single Family' → sfr");
  assert(classifyPresentUse("4-Plex   ") === "fourplex", "'4-Plex' → fourplex");
  assert(classifyPresentUse("Townhouse Plat") === "townhome", "'Townhouse Plat' → townhome");
  assert(classifyPresentUse("Vacant(Single-family)") === null, "vacant land is not a built product");
  assert(classifyPresentUse("Park, Public(Zoo/Arbor)") === null, "non-housing ignored");
  const r = ringFromStats(1, [
    { desc: "Single Family(Res Use/Zone)", n: 1774 }, { desc: "Duplex", n: 20 },
    { desc: "Townhouse Plat", n: 92 }, { desc: "Vacant(Single-family)", n: 73 }, { desc: null, n: 2 },
  ]);
  assert(r.total === 1886 && r.sfr === 1774 && r.duplex === 20 && r.townhome === 92, `ring totals built housing only (got ${r.total})`);
}

console.log("── No ADUs within a mile → ADU plan is never the headline ──");
{
  const p = makeProperty({
    neighborhood: neighborhood({ ...allSfr, adu: { count: 0, radiusMiles: 1, lookbackYears: 5, source: "bellevue_permits" } }),
  });
  const report = optimizeProperty(p, "premium", 300, financing);
  const adus = report.all.filter((s) => s.adusPerLot > 0);
  assert(adus.length > 0, "ADU scenarios are still evaluated and listed");
  assert(adus.every((s) => s.fit.level === "absent" && !s.fit.headlineEligible), "every ADU scenario is 'absent' and not headline-eligible");
  assert(report.best !== null && report.best.adusPerLot === 0, `headline pick has no ADUs (got ${report.best?.label})`);
  assert(report.best?.fit.level === "common", "headline pick fits the neighborhood");
  const topAdu = adus.filter((s) => s.financials.profit > 0).sort((a, b) => b.financials.profit - a.financials.profit)[0];
  if (topAdu && report.best && topAdu.financials.profit > report.best.financials.profit) {
    assert(report.passedOver?.id === topAdu.id, "the higher-profit ADU plan is surfaced as 'passed over', not hidden");
  } else {
    assert(report.passedOver === null || report.passedOver.financials.profit > (report.best?.financials.profit ?? 0), "passedOver only set when it out-earns the pick");
  }
  console.log(`  BEST: ${report.best?.label} $${report.best?.financials.profit.toLocaleString()} | passed over: ${report.passedOver?.label ?? "—"} $${report.passedOver?.financials.profit.toLocaleString() ?? ""}`);
}

console.log("── Real pocket: 10728 NE 26th St, Bellevue (2 ADU permits among 2,342 homes) ──");
{
  const p = makeProperty({
    lotSizeSqft: 18000,
    neighborhood: neighborhood({
      quarterMile: ring(0.25, { sfr: 236, duplex: 2, fourplex: 1, apartment: 1, condo: 1 }),
      oneMile: ring(1, { sfr: 2216, duplex: 12, triplex: 1, fourplex: 1, townhome: 57, apartment: 28, condo: 27 }),
      adu: { count: 2, radiusMiles: 1, lookbackYears: 5, source: "bellevue_permits" },
    }),
  });
  const report = optimizeProperty(p, "premium", 300, financing);
  assert(report.best !== null && report.best.adusPerLot === 0, `headline has no ADUs (got ${report.best?.label})`);
  assert(report.all.filter((s) => s.adusPerLot > 0).every((s) => s.fit.level === "rare"), "ADU scenarios graded 'rare'");
  const ranked = report.scenarios.concat(report.longShots);
  console.log(`  BEST: ${report.best?.label} $${report.best?.financials.profit.toLocaleString()} [${report.best?.fit.level}]`);
  console.log(`  passed over: ${report.passedOver ? `${report.passedOver.label} $${report.passedOver.financials.profit.toLocaleString()} [${report.passedOver.fit.level}]` : "—"}`);
  for (const s of ranked.slice(0, 6)) console.log(`    ${s.score.toLocaleString().padStart(10)}  ${s.fit.level.padEnd(10)} conf ${s.confidence}  $${s.financials.profit.toLocaleString().padStart(10)}  ${s.label}`);
}

console.log("── The reported bug: ADUs out-earn everything on paper, but none exist nearby ──");
{
  // 8,000 sqft lot where comps cap the house near 2,800 sqft — the classic
  // setup where stacking 2 ADUs adds 2,000 sellable sqft and "wins" on profit.
  const sales = Array.from({ length: 8 }, (_, i) => ({
    pin: "", address: `${100 + i} Test Ave`, salePrice: 2_400_000 + i * 20_000, saleDate: "2026-06-01",
    principalUse: "Single Family", typology: "sfr" as const, sqftLiving: 2300 + i * 40, yearBuilt: 2023,
    isNewConstructionAtSale: true, distanceMiles: 0.3, pricePerSqft: Math.round((2_400_000 + i * 20_000) / (2300 + i * 40)),
    sourceUrl: "",
  }));
  const build = (aduPermits: number) => {
    const nb = neighborhood({ ...allSfr, adu: { count: aduPermits, radiusMiles: 1, lookbackYears: 5, source: "bellevue_permits" } });
    nb.sales = sales;
    return optimizeProperty(makeProperty({ lotSizeSqft: 8000, zoningCode: "SR-4", listingPrice: 1_300_000, neighborhood: nb }), "premium", 300, financing);
  };
  const none = build(0);
  const sells = none.all.filter((s) => s.exit === "sell" && s.financials.profit > 0);
  const topAdu = sells.filter((s) => s.adusPerLot > 0).sort((a, b) => b.financials.profit - a.financials.profit)[0];
  assert(none.best !== null && none.best.adusPerLot === 0 && none.best.fit.headlineEligible, `with 0 ADUs in a mile the headline is in-character (${none.best?.label}, $${none.best?.financials.profit.toLocaleString()})`);
  assert(topAdu !== undefined && topAdu.financials.profit > (none.best?.financials.profit ?? 0), `…even though an ADU plan out-earns it on paper (${topAdu?.label}, $${topAdu?.financials.profit.toLocaleString()})`);
  assert(none.passedOver !== null && !none.passedOver.fit.headlineEligible && none.passedOver.financials.profit > (none.best?.financials.profit ?? 0), `…and the top out-of-character plan is disclosed, not hidden (${none.passedOver?.label}, $${none.passedOver?.financials.profit.toLocaleString()})`);
  assert(none.all.some((s) => s.id === topAdu?.id), "…and the ADU plan stays available to promote as 'my plan'");
  const proven = build(14);
  assert(proven.best !== null && proven.best.adusPerLot > 0, `same lot where ADUs ARE established (14 permits) → ADU plan headlines (${proven.best?.label})`);
  assert(proven.passedOver === null || proven.passedOver.adusPerLot === 0, "an established product is never reported as passed over");
}

console.log("── ADU precedent levels ──");
{
  const lvl = (ctx: NeighborhoodContext | undefined, city = "Bellevue") =>
    assessNeighborhoodFit(makeProperty({ city, neighborhood: neighborhood(ctx) }), { form: "sfr_adu", unitsPerLot: 1, adusPerLot: 2, exit: "sell" });
  const permits = (count: number, partial?: boolean) => ({ ...allSfr, adu: { count, radiusMiles: 1, lookbackYears: 5, source: "bellevue_permits" as const, partial } });
  assert(lvl(permits(14)).level === "common" && lvl(permits(14)).headlineEligible, "14 ADU permits in a mile → common, eligible");
  assert(lvl(permits(4)).level === "present", "4 → present");
  assert(lvl(permits(2)).level === "rare" && !lvl(permits(2)).headlineEligible, "2 in a mile → rare, NOT headline-eligible (a couple of examples is not a market)");
  assert(lvl(permits(0)).level === "absent", "0 with a full permit feed → absent");
  const kirkland = lvl({ ...allSfr, adu: null }, "Kirkland");
  assert(kirkland.level === "unverified" && !kirkland.headlineEligible, "no permit feed (Kirkland) → unverified, not headline-eligible");
  assert(lvl(permits(0, true), "Medina").level === "unverified", "partial feed (Medina) with 0 → unverified, not 'absent'");
  assert(lvl(undefined).level === "unverified", "older saved property without ring data → unverified");
}

console.log("── Attached / multi-unit fit from the housing mix ──");
{
  const fit = (q: Partial<RingMix>, m: Partial<RingMix>, form: "plex" | "townhome" | "multifamily" = "plex", units = 2) =>
    assessNeighborhoodFit(
      makeProperty({ neighborhood: neighborhood({ quarterMile: ring(0.25, q), oneMile: ring(1, m), adu: null }) }),
      { form, unitsPerLot: units, adusPerLot: 0, exit: "sell" },
    );
  const none = fit({ sfr: 200 }, { sfr: 1900 });
  assert(none.level === "absent" && !none.headlineEligible, "all-SFR mile → duplex is absent, not headline-eligible");
  assert(/100% single-family/.test(none.summary), `summary cites the ¼-mile mix (${none.summary})`);
  const two = fit({ sfr: 200 }, { sfr: 1900, duplex: 2 });
  assert(two.level === "rare" && !two.headlineEligible, "2 duplexes in a mile → rare, not headline-eligible");
  assert(fit({ sfr: 200, duplex: 1 }, { sfr: 1900, duplex: 2 }).level === "present", "one within ¼ mile → present");
  assert(fit({ sfr: 150, townhome: 40 }, { sfr: 1500, townhome: 300 }, "townhome", 4).level === "common", "townhome pocket → common");
  assert(fit({ sfr: 200, duplex: 6 }, { sfr: 1900, duplex: 30 }, "multifamily", 12).level === "absent", "duplexes don't count as precedent for an apartment building");
  const sfr = assessNeighborhoodFit(makeProperty({ neighborhood: neighborhood({ ...allSfr, adu: null }) }), { form: "sfr", unitsPerLot: 1, adusPerLot: 0, exit: "sell" });
  assert(sfr.level === "common" && sfr.headlineEligible, "new SFR always fits");
}

console.log("── Plan memory key + share link ──");
{
  const p = makeProperty({});
  assert(planKeyFor(p) === planKeyFor({ ...p, address: "10728  NORTHEAST 26TH street" }), "plan key ignores case/spacing");
  assert(planKeyFor(p) !== planKeyFor({ ...p, address: "10730 Northeast 26th Street" }), "different house → different key");
  assert(isEmptyPlan({}) && isEmptyPlan({ planId: null }) && !isEmptyPlan({ planId: "sfr-1x1+0-sell" }) && !isEmptyPlan({ timelineMonths: 18 }), "isEmptyPlan");
  const plan = { planId: "sfr_adu-1x1+2-sell", sellPricePerSqft: 910, timelineMonths: 20, listPriceOverride: 1450000, financing };
  const url = buildShareUrl(p, plan, "https://landmath.vercel.app", { label: "SFR + 2 ADUs — sell", profit: 512345.6 })!;
  assert(url.startsWith("https://landmath.vercel.app/property/shared?s="), "share URL points at /property/shared");
  const decoded = decodeShare(new URL(url).searchParams.get(SHARE_PARAM));
  assert(decoded !== null && decoded.loc.address === p.address && decoded.loc.lat === p.lat, "payload round-trips the location");
  assert(JSON.stringify(decoded?.plan) === JSON.stringify(plan), "payload round-trips the plan + overrides (incl. non-ASCII-safe encoding)");
  assert(decoded?.ref?.profit === 512346 && decoded.ref.label.includes("—"), "ref headline round-trips (unicode label intact)");
  assert(planKeyFor(decoded!.loc) === planKeyFor(p), "recipient derives the same plan key as the sender");
  const geo = geoFromAddress(decoded!.loc);
  assert(geo.streetNumber === "10728" && geo.street === "Northeast 26th Street", "address splits into KC lookup hints");
  assert(`${geo.streetNumber} ${geo.street}` === p.address, "rebuilt address matches the sender's exactly");
  assert(buildShareUrl(p, plan, "capacitor://localhost")!.startsWith("https://landmath.vercel.app/"), "iOS shell origin falls back to the public URL");
  assert(decodeShare("not-a-payload") === null && decodeShare(null) === null && decodeShare("e30") === null, "malformed links decode to null");
  assert(buildShareUrl({ ...p, lat: undefined }, plan) === null, "no coordinates → no link");
  console.log(`  link length: ${url.length} chars`);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);

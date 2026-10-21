/**
 * Smoke tests for the shared deal-cost model.
 * Run: npx tsx src/lib/deal-costs.test.ts
 */
import {
  exciseTaxOnSale, sellingCosts, permitMonthsFor, softCosts, equityIrr,
  afterTaxProfit, buildMonthsFor, monthlyPropertyTaxSeries,
} from "./deal-costs";

let pass = 0, fail = 0;
function assert(cond: boolean, msg: string) {
  if (cond) { pass++; console.log(`  ✓ ${msg}`); } else { fail++; console.error(`  ✗ ${msg}`); }
}
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;

console.log("── WA REET (RCW 82.45.060) ──");
{
  const d26 = new Date(Date.UTC(2026, 5, 1));
  const d27 = new Date(Date.UTC(2027, 5, 1));
  const small = exciseTaxOnSale(500_000, "WA", "Renton", d26);
  assert(near(small.state, 5_500), `$500k → state $5,500 (got ${small.state})`);
  assert(near(small.local, 2_500), `$500k → local 0.5% $2,500 (got ${small.local})`);
  const big = exciseTaxOnSale(7_500_000, "WA", "Medina", d26);
  // 525k×1.1% + 1M×1.28% + 1.5M×2.75% + 4.475M×3% = 194,075
  assert(near(big.state, 194_075), `$7.5M (2026 bands) → state $194,075 (got ${Math.round(big.state)})`);
  assert(near(big.total, 231_575), `$7.5M → total $231,575 (got ${Math.round(big.total)})`);
  const big27 = exciseTaxOnSale(7_500_000, "WA", "Medina", d27);
  assert(big27.state < big.state, "2027 bands (+$26k thresholds) lower the tax slightly");
  // 551k×1.1% + 1M×1.28% + 1.5M×2.75% + 4.449M×3%
  assert(near(big27.state, 6_061 + 12_800 + 41_250 + 133_470), `$7.5M (2027 bands) → $193,581 (got ${Math.round(big27.state)})`);
  const or = exciseTaxOnSale(1_000_000, "OR", "Portland", d26);
  assert(near(or.total, 10_000), "non-WA → generic 1%");
}

console.log("── Selling costs per sale ──");
{
  const one = sellingCosts({ totalRevenue: 6_000_000, units: 1, state: "WA", city: "Bellevue" });
  const four = sellingCosts({ totalRevenue: 6_000_000, units: 4, state: "WA", city: "Bellevue" });
  assert(four.excise < one.excise, "four $1.5M sales pay less REET than one $6M sale");
  assert(near(one.commission, 300_000), "5% commission");
}

console.log("── Permit months ──");
{
  assert(permitMonthsFor("Medina", "sfr") === 8, "Medina SFR 8 months");
  assert(permitMonthsFor("Bellevue", "sfr") === 6, "Bellevue SFR 6 months");
  assert(permitMonthsFor("Bellevue", "short_plat") === 10, "short plat adds 4 months");
  assert(permitMonthsFor("Nowhere", "sfr") === 6, "unknown city → 6");
}

console.log("── Soft costs ──");
{
  const teardown = softCosts({ hardCost: 2_720_000, newSqft: 6800, demoSqft: 2400, units: 1, existingUnits: 1, lots: 1, city: "Medina", state: "WA" });
  assert(!teardown.lines.some((l) => l.key === "impact"), "1-for-1 teardown gets impact-fee credit");
  assert(teardown.lines.some((l) => l.key === "buildersRisk"), "builder's risk included");
  assert(teardown.contingency === 326_400, "12% contingency");
  const split = softCosts({ hardCost: 1_800_000, newSqft: 6000, demoSqft: 1800, units: 2, existingUnits: 1, lots: 2, city: "Sammamish", state: "WA" });
  const impact = split.lines.find((l) => l.key === "impact");
  assert(impact?.amount === 35_000, `2-lot split in Sammamish → 1 net-new unit impact fee (got ${impact?.amount})`);
  const hz = softCosts({ hardCost: 1e6, newSqft: 3000, demoSqft: 0, units: 1, existingUnits: 0, lots: 1, city: "Kirkland", state: "WA", geoHazard: true });
  assert(hz.lines.find((l) => l.key === "geotech")?.amount === 12_000, "geo hazard → full geotech");
}

console.log("── Build months ──");
{
  assert(buildMonthsFor(3000, "premium") === 8, "3,000 sqft premium → 8 months");
  const m = buildMonthsFor(6800, "luxury");
  assert(m >= 13 && m <= 16, `6,800 sqft luxury → 13–16 months (got ${m})`);
}

console.log("── Property tax reassessment ──");
{
  const s = monthlyPropertyTaxSeries({ annualTax: 12_000, assessedValue: 1_200_000, newConstructionValue: 1_000_000, permitMonths: 2, buildMonths: 2, sellMonths: 2 });
  assert(s.length === 6 && near(s[0], 1000) && s[5] > s[3] && s[3] > s[0], "tax steps up during build and after completion");
}

console.log("── IRR / after-tax ──");
{
  // 100 in at t0, 121 back after 24 months → 10%/yr
  const irr = equityIrr(100, Array(24).fill(100), 21);
  assert(irr !== null && near(irr, 10, 0.2), `IRR 10% (got ${irr})`);
  assert(afterTaxProfit(100_000, 37) === 63_000, "after-tax at 37%");
  assert(afterTaxProfit(-50_000, 37) === -50_000, "losses not taxed");
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);

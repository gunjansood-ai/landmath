/**
 * Shared deal-cost model — ONE source of truth for every engine
 * (calculations.ts legacy strategies, townhome / MF wizards, scenario
 * optimizer, sensitivity stress tests).
 *
 * Before this module each engine carried its own flat constants
 * (1.8% excise, $20k demo, $20k permits, $25k landscaping, 6-month permits
 * everywhere). Those were roughly right for a $1M Renton build and badly wrong
 * for a $7M Medina spec house. Everything here scales with the project.
 *
 * Every number is a DEFAULT ESTIMATE, not a quote. Each line carries a
 * human-readable `basis` so the UI can show exactly how it was computed and
 * the user can override it.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 1. Washington real estate excise tax (REET) — graduated, date-aware
// ─────────────────────────────────────────────────────────────────────────────
//
// RCW 82.45.060. State rate is graduated on the portion of the selling price
// in each band; thresholds are CPI-adjusted every 4 years by DOR.
//   2023-01-01 → 2026-12-31:  $525k / $1.525M / $3.025M
//   2027-01-01 → 2030-12-31:  $551k / $1.551M / $3.051M
// Rates: 1.10% / 1.28% / 2.75% / 3.00%.
// Local REET (cities/counties) sits on top: 0.50% in nearly every King County
// city (REET 1 + REET 2), 0.25% in a few small jurisdictions.

const REET_RATES = [0.011, 0.0128, 0.0275, 0.03];
const REET_THRESHOLDS: Array<{ from: number; bands: [number, number, number] }> = [
  { from: Date.UTC(2027, 0, 1), bands: [551_000, 1_551_000, 3_051_000] },
  { from: Date.UTC(2023, 0, 1), bands: [525_000, 1_525_000, 3_025_000] },
];

/** WA jurisdictions known to levy less than the standard 0.50% local REET. */
const WA_LOCAL_REET_OVERRIDES: Record<string, number> = {
  // Add verified exceptions here (city lower-case → rate). Default is 0.005.
};

export interface ExciseTaxResult {
  state: number;
  local: number;
  total: number;
  effectivePct: number;
  basis: string;
}

function isWA(state: string | undefined | null): boolean {
  const s = (state || "").trim().toUpperCase();
  return s === "WA" || s === "WASHINGTON";
}

/** Excise / transfer tax on ONE sale. Multi-unit exits must call per unit. */
export function exciseTaxOnSale(
  salePrice: number,
  state: string | undefined | null,
  city: string | undefined | null,
  saleDate: Date = new Date(),
): ExciseTaxResult {
  const price = Math.max(0, salePrice);
  if (!isWA(state)) {
    // Outside WA we don't have a rate table yet — 1% is a middle-of-the-road
    // US transfer tax (many states are 0–0.5%, a few are 2%+).
    const total = price * 0.01;
    return { state: total, local: 0, total, effectivePct: 1, basis: "Generic 1% transfer tax (non-WA — verify locally)" };
  }
  const t = saleDate.getTime();
  const bands = (REET_THRESHOLDS.find((r) => t >= r.from) ?? REET_THRESHOLDS[REET_THRESHOLDS.length - 1]).bands;
  const edges = [0, ...bands, Infinity];
  let stateTax = 0;
  for (let i = 0; i < REET_RATES.length; i++) {
    const lo = edges[i];
    const hi = edges[i + 1];
    if (price > lo) stateTax += (Math.min(price, hi) - lo) * REET_RATES[i];
  }
  const localRate = WA_LOCAL_REET_OVERRIDES[(city || "").trim().toLowerCase()] ?? 0.005;
  const local = price * localRate;
  const total = stateTax + local;
  const yr = saleDate.getUTCFullYear();
  return {
    state: stateTax,
    local,
    total,
    effectivePct: price > 0 ? (total / price) * 100 : 0,
    basis:
      `WA graduated REET (${yr >= 2027 ? "2027–30" : "2023–26"} bands: 1.1% to $${(bands[0] / 1000).toFixed(0)}k, ` +
      `1.28% to $${(bands[1] / 1e6).toFixed(3)}M, 2.75% to $${(bands[2] / 1e6).toFixed(3)}M, 3.0% above) ` +
      `+ ${(localRate * 100).toFixed(2)}% local`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Selling costs
// ─────────────────────────────────────────────────────────────────────────────

export const SELLING_DEFAULTS = {
  commissionPct: 5,
  concessionsPct: 1,
  stagingNewBuild: 5000,
  stagingFlip: 3000,
};

export interface SellingCostResult {
  commission: number;
  excise: number;
  concessions: number;
  staging: number;
  total: number;
  /** effective excise % across all units */
  excisePct: number;
  basis: string;
}

/**
 * Selling costs for `units` separate sales of `pricePerUnit` each (REET is
 * per transaction — four $1.5M townhomes pay much less than one $6M house).
 */
export function sellingCosts(opts: {
  totalRevenue: number;
  units?: number;
  state: string | undefined | null;
  city: string | undefined | null;
  saleDate?: Date;
  staging?: number;
}): SellingCostResult {
  const units = Math.max(1, Math.round(opts.units ?? 1));
  const revenue = Math.max(0, opts.totalRevenue);
  const perUnit = revenue / units;
  const ex = exciseTaxOnSale(perUnit, opts.state, opts.city, opts.saleDate);
  const excise = ex.total * units;
  const commission = revenue * (SELLING_DEFAULTS.commissionPct / 100);
  const concessions = revenue * (SELLING_DEFAULTS.concessionsPct / 100);
  const staging = opts.staging ?? SELLING_DEFAULTS.stagingNewBuild;
  const total = commission + excise + concessions + staging;
  return {
    commission,
    excise,
    concessions,
    staging,
    total,
    excisePct: ex.effectivePct,
    basis:
      `${SELLING_DEFAULTS.commissionPct}% commission + excise ${ex.effectivePct.toFixed(2)}% ` +
      `(${ex.basis}${units > 1 ? `, applied per unit on ${units} sales` : ""}) + ` +
      `${SELLING_DEFAULTS.concessionsPct}% concessions + $${staging.toLocaleString()} staging`,
  };
}

/** Sale date = today + project timeline (drives which REET bands apply). */
export function projectedSaleDate(timelineMonths: number, from: Date = new Date()): Date {
  const d = new Date(from.getTime());
  d.setUTCMonth(d.getUTCMonth() + Math.max(0, Math.round(timelineMonths)));
  return d;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Permit timeline by jurisdiction
// ─────────────────────────────────────────────────────────────────────────────
//
// Months from submittal to issued building permit for a new single-family
// house (complete application, no variances). Estimates from typical
// turnaround — override with your own experience.

const SFR_PERMIT_MONTHS: Record<string, number> = {
  seattle: 8,
  medina: 8,
  "hunts point": 8,
  "yarrow point": 7,
  "clyde hill": 7,
  "beaux arts": 6,
  "beaux arts village": 6,
  "mercer island": 8,
  bellevue: 6,
  kirkland: 6,
  redmond: 6,
  sammamish: 7,
  issaquah: 7,
  newcastle: 6,
  renton: 5,
  bothell: 6,
  kenmore: 6,
  woodinville: 6,
  shoreline: 6,
  "lake forest park": 6,
  "king county": 10,
  "unincorporated king county": 10,
};
const DEFAULT_SFR_PERMIT_MONTHS = 6;

export type PermitKind =
  | "sfr"
  | "short_plat"
  | "adu"
  | "keep_dadu"
  | "flip"
  | "townhome"
  | "plex"
  | "multifamily";

export function cityPermitMonths(city: string | undefined | null): { months: number; known: boolean } {
  const key = (city || "").trim().toLowerCase();
  if (key in SFR_PERMIT_MONTHS) return { months: SFR_PERMIT_MONTHS[key], known: true };
  return { months: DEFAULT_SFR_PERMIT_MONTHS, known: false };
}

/** Permit-phase months for a project type in a city. */
export function permitMonthsFor(city: string | undefined | null, kind: PermitKind): number {
  const base = cityPermitMonths(city).months;
  switch (kind) {
    case "flip":
      return 2;
    case "keep_dadu":
      return Math.max(3, base - 2);
    case "adu":
      return Math.max(4, base - 1);
    case "townhome":
    case "plex":
      return base + 2;
    case "multifamily":
      return base + 4;
    case "short_plat":
      return base + 4; // preliminary + final short plat before building permits
    case "sfr":
    default:
      return base;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Soft + site costs (everything that isn't sticks-and-bricks $/sqft)
// ─────────────────────────────────────────────────────────────────────────────

/** Impact fees (school + transportation + parks) per NET NEW dwelling unit. */
const IMPACT_FEE_PER_NEW_UNIT: Record<string, number> = {
  sammamish: 35000,
  issaquah: 30000,
  redmond: 30000,
  kirkland: 25000,
  bellevue: 25000,
  "mercer island": 20000,
  bothell: 25000,
  kenmore: 20000,
  woodinville: 20000,
  newcastle: 20000,
  renton: 18000,
  seattle: 0, // Seattle has no residential impact fees (MHA applies to some zones)
  medina: 12000,
  "clyde hill": 12000,
  "hunts point": 12000,
  "yarrow point": 12000,
};
const DEFAULT_IMPACT_FEE_WA = 15000;
const DEFAULT_IMPACT_FEE_OTHER = 10000;

export interface SoftCostLine {
  key: string;
  label: string;
  amount: number;
  basis: string;
}

export interface SoftCostInput {
  /** Pure construction $ (sqft × $/sqft), before contingency. */
  hardCost: number;
  /** New conditioned sqft being built. */
  newSqft: number;
  /** Sqft of the existing house being torn down (0 = no demo). */
  demoSqft: number;
  /** Total dwelling units delivered (main + ADUs + attached units). */
  units: number;
  /** Units that existed before (1 for a teardown of a house, 0 for raw land). Impact-fee credit. */
  existingUnits: number;
  /** Number of lots at the end (1 = no subdivision). */
  lots: number;
  city: string | undefined | null;
  state: string | undefined | null;
  /** Steep slope / landslide / seismic / liquefaction flagged → full geotech. */
  geoHazard?: boolean;
  /** Architect + engineering design as % of hard cost (5% SFR, 6% MF). */
  designPct?: number;
  /** Contingency as % of hard cost. */
  contingencyPct?: number;
  /** Renovation project — no demo/impact/utility/landscape-from-scratch. */
  renovation?: boolean;
}

export interface SoftCostResult {
  lines: SoftCostLine[];
  /** Sum of lines EXCLUDING hard cost. */
  softTotal: number;
  contingency: number;
}

const r = (n: number) => Math.round(n);
const k = (n: number) => `$${Math.round(n / 1000).toLocaleString()}k`;

export function softCosts(i: SoftCostInput): SoftCostResult {
  const lines: SoftCostLine[] = [];
  const cityKey = (i.city || "").trim().toLowerCase();
  const wa = isWA(i.state);
  const designPct = i.designPct ?? 5;
  const contingencyPct = i.contingencyPct ?? 12;
  const contingency = i.hardCost * (contingencyPct / 100);

  if (i.renovation) {
    const permits = Math.max(3000, i.hardCost * 0.02);
    lines.push({ key: "permits", label: "Permits & plan review", amount: r(permits), basis: `2% of renovation cost, min $3k` });
    return { lines, softTotal: r(permits), contingency: r(contingency) };
  }

  // Demolition — scales with the house being removed. WA (PSCAA in King,
  // Pierce, Snohomish, Kitsap) requires an asbestos survey before any
  // demolition; abatement is common on pre-1980 houses.
  if (i.demoSqft > 0) {
    const demo = Math.min(75000, Math.max(18000, i.demoSqft * 10));
    lines.push({ key: "demo", label: "Demolition", amount: r(demo), basis: `${i.demoSqft.toLocaleString()} sqft × $10/sqft (min $18k, max $75k)` });
    lines.push({ key: "hazmat", label: "Asbestos survey & abatement", amount: 6000, basis: "Required survey before demo (PSCAA) + typical abatement" });
  }

  // Design
  const design = i.hardCost * (designPct / 100);
  lines.push({ key: "design", label: "Architect & design", amount: r(design), basis: `${designPct}% of hard cost` });
  const structural = Math.max(5000, i.hardCost * 0.015);
  lines.push({ key: "structural", label: "Structural engineering", amount: r(structural), basis: "1.5% of hard cost, min $5k" });

  // Site studies — per lot
  const survey = 5000 * i.lots;
  lines.push({ key: "survey", label: "Boundary & topo survey", amount: survey, basis: `$5k × ${i.lots} lot${i.lots > 1 ? "s" : ""}` });
  const geotech = (i.geoHazard ? 12000 : 5000) + (i.lots - 1) * 3000;
  lines.push({
    key: "geotech",
    label: "Geotechnical report",
    amount: geotech,
    basis: i.geoHazard ? "$12k — critical-area / slope hazard flagged, full report required" : "$5k basic soils report",
  });
  if (wa) {
    lines.push({ key: "arborist", label: "Arborist report", amount: 3000, basis: "Tree inventory required by most Eastside tree codes" });
  }
  const civil = 10000 + (i.lots - 1) * 5000;
  lines.push({ key: "civil", label: "Civil / drainage design", amount: civil, basis: `$10k${i.lots > 1 ? " + $5k per extra lot" : ""}` });

  // Permits — valuation-based fee schedules in practice; $5/new sqft tracks
  // building + plan review + MEP + energy for WA cities.
  const permits = Math.max(10000, i.newSqft * 5);
  lines.push({ key: "permits", label: "Building permit & plan review", amount: r(permits), basis: `${i.newSqft.toLocaleString()} new sqft × $5 (min $10k)` });

  const netNew = Math.max(0, i.units - i.existingUnits);
  if (netNew > 0) {
    const perUnit = IMPACT_FEE_PER_NEW_UNIT[cityKey] ?? (wa ? DEFAULT_IMPACT_FEE_WA : DEFAULT_IMPACT_FEE_OTHER);
    if (perUnit > 0) {
      lines.push({
        key: "impact",
        label: "Impact fees (school/traffic/park)",
        amount: perUnit * netNew,
        basis: `${netNew} net-new unit${netNew > 1 ? "s" : ""} × ${k(perUnit)} (${cityKey in IMPACT_FEE_PER_NEW_UNIT ? i.city : "default"} estimate; existing house gets a credit)`,
      });
    }
  }

  // Utilities: reconnecting a teardown lot reuses services; new lots / units
  // need new water meter, side sewer, power. King County sewer capacity
  // charge applies to each new connection.
  const extraLots = Math.max(0, i.lots - 1);
  const extraUnits = Math.max(0, i.units - i.lots);
  const utilities = 15000 + extraLots * 35000 + extraUnits * 12000;
  lines.push({
    key: "utilities",
    label: "Utility connections",
    amount: utilities,
    basis: `$15k main service${extraLots ? ` + $35k × ${extraLots} new lot${extraLots > 1 ? "s" : ""}` : ""}${extraUnits ? ` + $12k × ${extraUnits} added unit${extraUnits > 1 ? "s" : ""}` : ""}`,
  });

  const landscaping = Math.max(15000, i.hardCost * 0.02) + extraUnits * 3000;
  lines.push({ key: "landscaping", label: "Landscaping & hardscape", amount: r(landscaping), basis: `2% of hard cost (min $15k)${extraUnits ? ` + $3k × ${extraUnits} added units` : ""}` });

  // Builder's risk insurance — covers the structure during construction
  // (the vacant-land / dwelling policy only covers what was there at purchase).
  const buildersRisk = Math.max(3000, i.hardCost * 0.01);
  lines.push({ key: "buildersRisk", label: "Builder's risk insurance", amount: r(buildersRisk), basis: "1% of hard cost, min $3k" });

  const softTotal = lines.reduce((s, l) => s + l.amount, 0);
  return { lines, softTotal: r(softTotal), contingency: r(contingency) };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Property tax while holding — reassessment of new construction
// ─────────────────────────────────────────────────────────────────────────────
//
// WA assessors add new construction to the roll as it's built. We keep the
// current bill through permitting, add ~half the new hard cost during the build
// and the full hard cost once complete (sell phase).

export function levyRate(annualTax: number, assessedValue: number): number {
  if (annualTax > 0 && assessedValue > 0) {
    const rate = annualTax / assessedValue;
    if (rate > 0.003 && rate < 0.03) return rate;
  }
  return 0.0092; // King County average
}

export function monthlyPropertyTaxSeries(opts: {
  annualTax: number;
  assessedValue: number;
  newConstructionValue: number;
  permitMonths: number;
  buildMonths: number;
  sellMonths: number;
}): number[] {
  const rate = levyRate(opts.annualTax, opts.assessedValue);
  const base = opts.annualTax > 0 ? opts.annualTax : opts.assessedValue * rate;
  const out: number[] = [];
  const P = Math.round(opts.permitMonths);
  const B = Math.max(1, Math.round(opts.buildMonths));
  const S = Math.max(0, Math.round(opts.sellMonths));
  for (let t = 0; t < P; t++) out.push(base / 12);
  for (let t = 0; t < B; t++) out.push((base + opts.newConstructionValue * 0.5 * rate) / 12);
  for (let t = 0; t < S; t++) out.push((base + opts.newConstructionValue * rate) / 12);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Return metrics — IRR, equity multiple, after-tax
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Equity IRR from the draw schedule's cumulative cash-deployed series.
 * Outflows = month-over-month increase in equity tied up; at the final month
 * all equity comes back plus profit (loans are repaid from the sale).
 * Returns annualized % (e.g. 24.3) or null if not computable.
 */
export function equityIrr(
  upfrontEquity: number,
  cashDeployed: number[],
  profit: number,
): number | null {
  if (cashDeployed.length === 0) return null;
  const flows: number[] = [-Math.max(0, upfrontEquity)];
  let prev = upfrontEquity;
  for (let t = 0; t < cashDeployed.length; t++) {
    const delta = cashDeployed[t] - prev;
    flows.push(-Math.max(0, delta));
    prev = cashDeployed[t];
  }
  const finalEquity = cashDeployed[cashDeployed.length - 1];
  flows[flows.length - 1] += finalEquity + profit;

  const npv = (rate: number) => flows.reduce((s, f, t) => s + f / Math.pow(1 + rate, t), 0);
  let lo = -0.99, hi = 1.0; // monthly
  let fLo = npv(lo), fHi = npv(hi);
  if (isNaN(fLo) || isNaN(fHi) || fLo * fHi > 0) return null;
  for (let it = 0; it < 200; it++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 0.5) { lo = hi = mid; break; }
    if (fLo * fMid < 0) { hi = mid; fHi = fMid; } else { lo = mid; fLo = fMid; }
  }
  const monthly = (lo + hi) / 2;
  const annual = (Math.pow(1 + monthly, 12) - 1) * 100;
  if (!isFinite(annual)) return null;
  return Math.round(Math.max(-100, Math.min(999, annual)) * 10) / 10;
}

export function equityMultiple(peakEquity: number, profit: number): number {
  if (peakEquity <= 0) return 0;
  return Math.round(((peakEquity + profit) / peakEquity) * 100) / 100;
}

/**
 * Federal income tax on spec-build profit. Builders who build-to-sell are
 * generally treated as dealers: profit is ordinary income (no long-term
 * capital gains rate). WA's capital-gains tax exempts real estate.
 */
export const DEFAULT_INCOME_TAX_RATE_PCT = 37;

export function afterTaxProfit(profit: number, taxRatePct: number = DEFAULT_INCOME_TAX_RATE_PCT): number {
  if (profit <= 0) return Math.round(profit);
  return Math.round(profit * (1 - Math.max(0, Math.min(60, taxRatePct)) / 100));
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** True when KC GIS flags slope / landslide / seismic — geotech gets pricier. */
export function hasGeoHazard(hazards: {
  geohazard?: Record<string, { hit?: boolean } | undefined>;
  seismic?: Record<string, { hit?: boolean } | undefined>;
} | null | undefined): boolean {
  if (!hazards) return false;
  const g = hazards.geohazard ?? {};
  const s = hazards.seismic ?? {};
  return Boolean(
    g.steepSlope?.hit || g.landslideHazard2016?.hit || g.landslideBuffer50ft?.hit ||
    g.historicalLandslide?.hit || s.seismicHazard?.hit,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. Build duration
// ─────────────────────────────────────────────────────────────────────────────
//
// The old model was linear (400 sqft/month × tier multiplier) — a 6,800 sqft
// luxury house came out at 26 months. Real crews scale with the job, so
// duration grows sub-linearly with size. Calibrated to a 3,000 sqft house:
// standard 7 / premium 8 / luxury 10 / ultra 13 months.

const BUILD_MONTHS_AT_3000: Record<string, number> = {
  standard: 7,
  premium: 8,
  luxury: 10,
  ultra_luxury: 13,
};
const FORM_SPEED: Record<string, number> = {
  sfr: 1,
  adu: 1,
  townhome: 0.85,
  plex: 0.9,
  multifamily: 0.8,
};

export function buildMonthsFor(
  totalSqft: number,
  tier: string,
  form: "sfr" | "adu" | "townhome" | "plex" | "multifamily" = "sfr",
  lots = 1,
): number {
  const base = BUILD_MONTHS_AT_3000[tier] ?? 8;
  const size = Math.max(300, totalSqft) / 3000;
  const months = base * Math.pow(size, 0.45) * (FORM_SPEED[form] ?? 1) * (lots > 1 ? 1.15 : 1);
  return Math.max(3, Math.ceil(months));
}

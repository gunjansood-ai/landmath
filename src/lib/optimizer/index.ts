/**
 * Development Scenario Optimizer
 * ──────────────────────────────
 * Answers one question: "What is the MOST PROFITABLE legal thing I can do
 * with this land?" — by enumerating every development combination the zoning
 * envelope + WA state law allows (lot splits × building forms × unit counts ×
 * ADUs × exit strategies), pricing each one with the same calibrated cost
 * model as calculations.ts, and ranking them by risk-adjusted profit.
 *
 * Differences from the fixed 6-strategy list in calculations.ts:
 *   - Considers 2/3/4-lot short plats (not just 2), where min-lot math allows.
 *   - Considers ADU/DADU stacking on every lot of a split (HB 1337).
 *   - Considers 2/4/6-unit middle housing per lot (HB 1110 tiers + each
 *     city's ADOPTED ordinance from the registry, which may exceed the floor).
 *   - Considers three exits where they make sense: SELL, HOLD (rent, with
 *     cash-out refi = BRRRR mechanics), for every physical configuration.
 *   - Every scenario carries a confidence score; the headline recommendation
 *     is the highest risk-adjusted profit at MEDIUM-or-better confidence.
 *
 * All zoning verdicts cite the registry rule (municipal code section) and/or
 * the state statute that makes the configuration legal.
 */

import type { PropertyData, QualityTier, FinancingConfig } from "@/store/useStore";
import {
  lookupZoning,
  allowsTownhomes,
  allowsMultifamily,
  type ZoningRule,
} from "@/lib/zoning/registry";
import { applyStateLaws, type StateLawAdjustedRule } from "@/lib/zoning/wa-state-laws";
import {
  QUALITY_TIERS,
  calculateMonthlyPayment,
  getDefaultSellPricePerSqft,
  getMarketRentDefaults,
  estimateDistrictMinLotSqft,
  getSellMonths,
} from "@/lib/calculations";
import { computeDrawSchedule } from "@/lib/draw-schedule";
import {
  softCosts,
  sellingCosts as computeSellingCosts,
  projectedSaleDate,
  permitMonthsFor,
  buildMonthsFor,
  monthlyPropertyTaxSeries,
  equityIrr,
  equityMultiple,
  afterTaxProfit,
  hasGeoHazard,
  DEFAULT_INCOME_TAX_RATE_PCT,
  type SoftCostLine,
} from "@/lib/deal-costs";
import {
  hazardFeasibilityFloor,
  combineFeasibility,
  hazardConfidencePenalty,
} from "@/lib/hazards/kc-gis";
import { computeNeighborhoodGuardrails } from "@/lib/buildability";
import { resolveForLot } from "@/lib/research/resolve";
import type { ZoningRecord } from "@/lib/research/types";

// ─── Types ───────────────────────────────────────────────────────────────────

export type ScenarioForm =
  | "sfr"            // detached single-family (per lot)
  | "sfr_adu"        // SFR + 1..2 ADUs per lot
  | "plex"           // 2-6 attached/stacked units on one lot (middle housing)
  | "townhome"       // rowhouse run, unit-lot subdivision exit
  | "multifamily"    // stacked apartments at zone density
  | "flip"           // renovate existing structure
  | "keep_dadu";     // keep existing house, add DADUs

export type ScenarioExit = "sell" | "hold";

export interface Citation { label: string; url: string }

/** Where a size limit came from, most trustworthy first. */
export type LimitSource = "verified" | "researched" | "estimated" | "registry" | "assumed";

/** The bulk limits that apply to ONE lot of a given size. */
export interface EnvelopeLimits {
  /** Floor-area ratio from the code; null = the code sets none we know of. */
  far: number | null;
  /** Code section for the FAR, when researched. */
  farSection?: string;
  coveragePct: number | null;
  heightFt: number | null;
  /** Source of the tightest known limit set (researched record vs registry). */
  source: LimitSource;
}

/**
 * What the site plan says physically fits on THIS lot as one simple house,
 * after the real parcel outline, per-edge setbacks and any utility mains.
 * Comes from the page's site lookup; absent = only the code limits apply.
 */
export interface SiteCapacity {
  /** Finished sqft a simple rectangular house holds at the chosen levels. */
  fitSqft: number;
  /** The same with no utility mains in the way (null = no mains on the lot). */
  fitNoPipesSqft: number | null;
  /** Utility mains crossing the lot. */
  pipes: number;
  /** Of fitSqft, lower-level (daylight basement) area. It sells for less than main-floor area. */
  lowerSqft?: number;
  /** The design that gives fitSqft, in words. */
  label?: string | null;
}

/** A finished lower level is worth less per sqft than the floors above it. */
export const LOWER_LEVEL_VALUE = 0.6;

/** Which limit set the size of a new single house. */
export type SizeBinding = "code" | "shape" | "pipes" | "shape_pipes" | "market" | "pinned";

export interface ConfidenceDriver {
  /** Plain-English reason confidence was reduced. */
  label: string;
  /** Points taken off (out of 100). */
  points: number;
  /** What kind of input this is, for grouping. */
  kind: "price" | "zoning" | "site" | "market" | "scale" | "data";
}

export interface DevelopmentEnvelope {
  /** Site-plan capacity for one house on the whole lot, when known. */
  site: SiteCapacity | null;
  /** Researched district record feeding the limits below, if one is cached. */
  zoning: ZoningRecord | null;
  /** Bulk limits for a lot of this size (lot-size bands resolved). */
  limitsFor: (perLotSqft: number) => EnvelopeLimits;
  rule: ZoningRule | null;
  stateLaw: StateLawAdjustedRule;
  minLotSqft: number | null;
  maxLots: number;
  /** Max units on a single lot after HB 1110 / adopted ordinances. */
  maxUnitsPerLot: number;
  /** Whole-parcel unit cap from density (du/acre) zones; null = not density-governed. */
  maxUnitsByDensity: number | null;
  maxAdusPerLot: number;
  unitLotSubdivision: boolean;
  citations: Citation[];
  /** Buildable sqft cap per lot from coverage/height envelope (null = unknown). */
  perLotBuildableCap: (perLotSqft: number) => number;
}

export interface ScenarioFinancials {
  revenue: number;
  acquisitionCost: number;
  constructionCost: number;
  holdingCost: number;
  sellingCosts: number;
  totalProjectCost: number;
  /** Peak cash tied up — sizes the bankroll ("Cash needed" in the UI). */
  totalCashInvested: number;
  /** Weighted-average cash deployed over the project life (draw schedule). ROI denominator. */
  avgCashDeployed: number;
  profit: number;             // sell: net profit. hold: development equity created.
  roi: number;                // % on avg cash deployed (matches calculations.ts convention)
  annualizedRoi: number;
  timelineMonths: number;
  // hold-exit extras
  noi?: number;
  capRate?: number;
  stabilizedValue?: number;
  refiLoan?: number;
  cashLeftInDeal?: number;    // after cash-out refi (BRRRR)
  annualCashFlow?: number;
  cashOnCash?: number;        // % on cash left in deal (capped at 999)
  monthlyGrossRent?: number;
  /** Annualized equity IRR (%) from monthly draw-schedule cash flows (sell exit). */
  irr?: number | null;
  /** (Peak equity + profit) / peak equity. */
  equityMultiple?: number;
  /** Profit after federal income tax (sell exit). */
  afterTaxProfit?: number;
  incomeTaxRatePct?: number;
  /** Itemized construction cost lines. */
  costLines?: SoftCostLine[];
  /** Effective excise-tax % on the sale(s). */
  excisePct?: number;
  sellingBasis?: string;
}

/** How well a scenario's PRODUCT matches what is actually built nearby. */
export type FitLevel = "common" | "present" | "rare" | "absent" | "unverified";

export interface NeighborhoodFit {
  level: FitLevel;
  /** The product we looked for nearby, e.g. "homes with ADUs". */
  product: string;
  /** Matching properties within ¼ mile (null = not measured at that ring). */
  quarterMile: number | null;
  /** Matching properties within 1 mile (null = not measured). */
  oneMile: number | null;
  /** One-line plain-English read, shown on every scenario. */
  summary: string;
  /** False → never LandMath's headline pick. The headline needs REAL
   *  precedent ("common" / "present"): one or two examples in a mile of
   *  houses is not a market. Still listed; the user can promote it. */
  headlineEligible: boolean;
}

export interface ScenarioResult {
  id: string;
  label: string;
  shortLabel: string;
  form: ScenarioForm;
  exit: ScenarioExit;
  lots: number;
  unitsPerLot: number;
  adusPerLot: number;
  totalUnits: number;
  totalBuildSqft: number;
  feasibility: "permitted" | "conditional";
  confidence: number;             // 0–100
  confidenceLabel: "High" | "Medium" | "Low";
  /** Everything that lowered confidence, biggest first. The first entry is the weakest input. */
  confidenceDrivers: ConfidenceDriver[];
  /** What a 10% lower sale price does to profit (sell exits; null otherwise). */
  priceSwing10: number | null;
  /** For a new single house: which limit set its size. */
  sizeBinding: SizeBinding | null;
  score: number;                  // risk-adjusted ranking metric
  /** Neighborhood-context fit — gates the headline pick and scales the score. */
  fit: NeighborhoodFit;
  financials: ScenarioFinancials;
  why: string[];                  // plain-english reasoning bullets
  citations: Citation[];
  notes: string[];                // caveats / verification flags
}

export interface OptimizerReport {
  best: ScenarioResult | null;    // top scenario at Medium+ confidence
  scenarios: ScenarioResult[];    // Medium+ confidence, ranked
  longShots: ScenarioResult[];    // Low confidence, ranked (shown collapsed)
  /** Every evaluated scenario (unsliced) — lets a saved plan be found even
   *  after re-pricing pushes it out of the visible lists. */
  all: ScenarioResult[];
  /** A scenario that out-earns `best` on paper but was passed over because
   *  nothing like it exists nearby. Surfaced so the trade-off is explicit. */
  passedOver: ScenarioResult | null;
  envelopeSummary: {
    zoningCode: string;
    city: string;
    codeSection: string | null;
    minLotSqft: number | null;
    maxLots: number;
    maxUnitsPerLot: number;
    maxAdusPerLot: number;
    registryHit: boolean;
    verified: "verified" | "secondary" | "unverified" | null;
    /** Bulk limits applied to the whole lot, and where they came from. */
    limits: EnvelopeLimits;
    /** Most floor area the envelope allows on the whole lot (null = no lot size). */
    maxBuildSqft: number | null;
    /** Site-plan capacity used for single-house scenarios, when known. */
    site: SiteCapacity | null;
  };
  citations: Citation[];
}

// ─── Calibration constants (aligned with calculations.ts) ───────────────────

const FORM_COST_MULT: Record<string, number> = {
  sfr: 1.0,
  adu: 1.08,        // small detached structures cost slightly more per sqft
  plex: 0.88,       // shared walls/foundation, still townhouse-grade
  townhome: 0.82,   // matches calculateTownhomeAnalysis
  multifamily: 0.75, // matches calculateMultiFamilyAnalysis
};

const FORM_PRICE_MULT: Record<string, number> = {
  sfr: 1.0,
  adu: 0.85,        // ADU sqft sells at a discount to main-house sqft
  plex: 0.85,       // stacked condo/flat discount vs detached
  townhome: 0.90,   // matches calculateTownhomeAnalysis
  multifamily: 0.80, // condo exit discount
};


const UNIT_SQFT = { adu: 1000, plex: 1050, townhome: 1400, mf: 800 };

/** Small-residential cap rates for stabilized value (KC 2026 ballpark). */
const CAP_RATE = { sfr: 5.8, plex: 5.6, townhome: 5.6, multifamily: 5.4 };


// ─── Envelope ────────────────────────────────────────────────────────────────

/** FAR assumed for a detached house when the code gives none (legacy parity). */
export const ASSUMED_SFR_FAR = 0.5;

export function computeEnvelope(property: PropertyData, zoning?: ZoningRecord | null, site?: SiteCapacity | null): DevelopmentEnvelope {
  const zrec = zoning ?? null;
  const rule = lookupZoning({
    state: property.state, city: property.city, code: property.zoningCode,
  });
  const stateLaw = applyStateLaws({
    city: property.city,
    state: property.state,
    baseRule: rule,
    // KC parcels our GIS resolves are effectively all inside the UGA when the
    // zone is urban residential. Rural RA zones are excluded below anyway.
    inUrbanGrowthArea: property.isKingCounty !== false,
    nearMajorTransit: false, // conservative: we don't have the transit signal yet
  });

  const minLotSqft =
    rule?.minLotSqft ??
    zrec?.rules.minLotSqft.value ??
    estimateDistrictMinLotSqft(property.zoningCode, property.city, property.state) ??
    null;

  const lot = property.lotSizeSqft || 0;
  const canPlat = rule ? rule.allowsShortPlat : true;
  const maxLots =
    canPlat && minLotSqft && minLotSqft > 0
      ? Math.max(1, Math.min(4, Math.floor(lot / minLotSqft)))
      : 1;

  const maxUnitsByDensity = rule?.maxDuPerAcre
    ? Math.max(1, Math.floor((lot / 43560) * rule.maxDuPerAcre))
    : null;

  // Per-lot unit ceiling: state-law overlay (2/4/6) or, for true MF zones,
  // whatever density supports on the whole parcel.
  const maxUnitsPerLot = Math.min(
    stateLaw.effectiveMaxUnitsPerLot >= 99
      ? Math.max(4, maxUnitsByDensity ?? 4)
      : stateLaw.effectiveMaxUnitsPerLot,
    24,
  );

  const isRural = rule?.kind === "rural";
  const maxAdusPerLot = isRural ? 1 : (stateLaw.adu?.maxAduPerLot ?? 0);

  const citations: Citation[] = [];
  if (rule) citations.push({ label: rule.codeSection, url: rule.codeUrl });
  citations.push(...stateLaw.citations);

  const env = rule?.envelope;
  // Researched limits (read from the city's code, cached per district) win
  // over the hand-built registry; anything the research didn't find falls
  // back to the registry, then to the generic assumption.
  const limitsFor = (perLotSqft: number): EnvelopeLimits => {
    const rz = zrec ? resolveForLot(zrec, perLotSqft) : null;
    const far = rz?.maxFAR ?? env?.maxFAR ?? null;
    const coveragePct =
      rz?.maxLotCoveragePct ?? env?.maxLotCoveragePct ?? rz?.maxImperviousPct ?? env?.maxImperviousPct ?? null;
    const heightFt = rz?.maxHeightFt ?? env?.maxHeightFt ?? null;
    const fromResearch = rz != null && (rz.maxFAR != null || rz.maxLotCoveragePct != null || rz.maxHeightFt != null);
    const source: LimitSource = fromResearch
      ? zrec!.tier
      : far != null || coveragePct != null || heightFt != null ? "registry" : "assumed";
    return { far, farSection: rz?.maxFAR != null ? rz.cites.maxFAR?.section : undefined, coveragePct, heightFt, source };
  };
  const perLotBuildableCap = (perLotSqft: number): number => {
    const lim = limitsFor(perLotSqft);
    const footprint = perLotSqft * ((lim.coveragePct ?? 40) / 100);
    const stories = lim.heightFt ? Math.min(3, Math.max(1.5, lim.heightFt / 11)) : 2.5;
    const byCoverage = footprint * stories;
    const byFar = lim.far ? perLotSqft * lim.far : Infinity;
    return Math.round(Math.min(byCoverage, byFar));
  };

  return {
    site: site && site.fitSqft > 0 ? site : null,
    zoning: zrec, limitsFor,
    rule, stateLaw, minLotSqft, maxLots, maxUnitsPerLot, maxUnitsByDensity,
    maxAdusPerLot,
    unitLotSubdivision: stateLaw.unitLot?.available ?? false,
    citations, perLotBuildableCap,
  };
}

// ─── Scenario enumeration ────────────────────────────────────────────────────

interface RawScenario {
  form: ScenarioForm;
  exit: ScenarioExit;
  lots: number;
  unitsPerLot: number;
  adusPerLot: number;
  zoningVerdict: "permitted" | "conditional";
  legal: Citation[];
  legalWhy: string;
  notes: string[];
}

function splitVerdict(
  lot: number, minLot: number, lots: number,
): "permitted" | "conditional" | "not_allowed" {
  if (lot >= minLot * lots * 1.10) return "permitted";
  if (lot >= minLot * lots) return "conditional";
  return "not_allowed";
}

function enumerateScenarios(
  property: PropertyData,
  env: DevelopmentEnvelope,
): RawScenario[] {
  const out: RawScenario[] = [];
  const lot = property.lotSizeSqft || 0;
  const rule = env.rule;
  const mh = env.stateLaw.middleHousing;
  const adoptedUnits = rule?.middleHousingUnitsPerLot ?? 0;
  const exits: ScenarioExit[] = ["sell", "hold"];

  const ruleCite: Citation[] = rule ? [{ label: rule.codeSection, url: rule.codeUrl }] : [];
  const mhCite: Citation[] = mh ? [{ label: mh.statute ?? "HB 1110", url: mh.codeUrl }] : [];
  const aduCite: Citation[] = env.stateLaw.adu
    ? [{ label: "HB 1337 (RCW 36.70A.681) — 2 ADUs by right", url: env.stateLaw.adu.codeUrl }]
    : [];
  const ulCite: Citation[] = env.stateLaw.unitLot
    ? [{ label: "SB 5258 unit-lot subdivision", url: env.stateLaw.unitLot.codeUrl }]
    : [];

  // How many lots can we plausibly plat? (feasibility computed per count)
  const lotCounts: Array<{ lots: number; verdict: "permitted" | "conditional" }> = [{ lots: 1, verdict: "permitted" }];
  if (env.minLotSqft && rule?.allowsShortPlat !== false) {
    for (let n = 2; n <= env.maxLots; n++) {
      const v = splitVerdict(lot, env.minLotSqft, n);
      if (v !== "not_allowed") lotCounts.push({ lots: n, verdict: v });
    }
  } else if (!env.minLotSqft && lot >= 15000 && rule?.allowsShortPlat !== false) {
    lotCounts.push({ lots: 2, verdict: "conditional" });
  }

  for (const { lots, verdict } of lotCounts) {
    const perLot = lot / lots;
    const splitWhy = lots > 1
      ? `Short plat into ${lots} lots of ~${Math.round(perLot).toLocaleString()} sqft each (min lot ${env.minLotSqft?.toLocaleString()} sqft${rule ? `, ${rule.codeSection}` : ""}).`
      : "";

    // 1) SFR per lot
    for (const exit of exits) {
      out.push({
        form: "sfr", exit, lots, unitsPerLot: 1, adusPerLot: 0,
        zoningVerdict: verdict, legal: ruleCite,
        legalWhy: splitWhy || `Detached single-family home is permitted outright${rule ? ` (${rule.codeSection})` : ""}.`,
        notes: [],
      });
    }

    // 2) SFR + ADUs per lot (HB 1337) — needs reasonable per-lot area
    if (env.maxAdusPerLot > 0 && perLot >= 4000) {
      const aduVerdict = perLot >= 5000 ? verdict : worst(verdict, "conditional");
      for (const aduCount of env.maxAdusPerLot >= 2 ? [1, 2] : [1]) {
        for (const exit of exits) {
          out.push({
            form: "sfr_adu", exit, lots, unitsPerLot: 1, adusPerLot: aduCount,
            zoningVerdict: aduVerdict, legal: [...ruleCite, ...aduCite],
            legalWhy: `${splitWhy ? splitWhy + " " : ""}HB 1337 requires ${property.city || "the city"} to allow ${aduCount} ADU${aduCount > 1 ? "s" : ""} (up to 1,000 sqft each) on every residential lot in a UGA — no owner-occupancy requirement, and ADUs can be sold as condos.`,
            notes: exit === "sell"
              ? ["Sell revenue assumes ADUs are condo-ized and sold separately (HB 1337 permits this) or captured in a premium package sale — validate ADU resale demand with an agent."]
              : [],
          });
        }
      }
    }

    // 3) Middle-housing plex per lot (duplex → sixplex)
    const plexCounts = [2, 3, 4, 6].filter((u) => u <= env.maxUnitsPerLot);
    for (const u of plexCounts) {
      // Verdict: adopted local ordinance ≥ u → permitted; base zone kind allows → permitted;
      // otherwise state-law floor → conditional (city process still applies).
      const byRight =
        (rule?.kind === "duplex" && u <= 2) ||
        (rule?.kind === "multifamily") ||
        adoptedUnits >= u;
      const v = byRight ? verdict : mh && mh.maxUnitsPerLot >= u ? worst(verdict, "conditional") : null;
      if (!v) continue;
      // Physical sanity: need ~1,500 sqft of lot per unit at least
      if (perLot / u < 1200) continue;
      for (const exit of exits) {
        out.push({
          form: "plex", exit, lots, unitsPerLot: u, adusPerLot: 0,
          zoningVerdict: v,
          legal: byRight ? [...ruleCite] : [...ruleCite, ...mhCite],
          legalWhy: `${splitWhy ? splitWhy + " " : ""}${byRight
            ? adoptedUnits >= u
              ? `${property.city} has ADOPTED middle-housing rules allowing ${adoptedUnits} units/lot${rule ? ` (${rule.codeSection})` : ""}.`
              : `Zone permits ${u} units on this lot by right${rule ? ` (${rule.codeSection})` : ""}.`
            : `${mh?.statute} requires ${property.city} to allow ${mh?.maxUnitsPerLot} units per residential lot — ${u}-plex qualifies as middle housing.`}`,
          notes: byRight ? [] : ["City middle-housing implementation details (design review, parking) may add conditions — verify with the planning counter."],
        });
      }
    }

    if (lots > 1) continue; // townhome rows / MF / flip / keep only modeled on the parent lot

    // 4) Townhome row with unit-lot subdivision (fee-simple sale)
    const thAllowed = allowsTownhomes(rule) || (mh && mh.maxUnitsPerLot >= 2);
    if (thAllowed) {
      const thMax = Math.min(
        env.maxUnitsPerLot >= 4 ? env.maxUnitsPerLot : 0,
        env.maxUnitsByDensity ?? 12,
        Math.floor(lot / 1600), // ~1,600 sqft of land per TH unit incl. access
        10,
      );
      for (const u of [4, 6, 8, 10].filter((n) => n <= thMax)) {
        const byRight = allowsTownhomes(rule) && (env.maxUnitsByDensity == null || u <= env.maxUnitsByDensity) && (adoptedUnits >= u || allowsMultifamily(rule) || rule?.kind === "sf_attached");
        for (const exit of exits) {
          out.push({
            form: "townhome", exit, lots: 1, unitsPerLot: u, adusPerLot: 0,
            zoningVerdict: byRight ? "permitted" : "conditional",
            legal: [...ruleCite, ...(byRight ? [] : mhCite), ...ulCite],
            legalWhy: `${u} attached rowhouses${env.unitLotSubdivision ? ", each sellable fee-simple on its own unit lot (SB 5258 — parent-lot minimums don't apply to unit lots)" : ""}. ${byRight ? `Attached housing is permitted in this zone${rule ? ` (${rule.codeSection})` : ""}.` : `${mh?.statute} pre-empts the single-family limit here.`}`,
            notes: [],
          });
        }
      }
    }

    // 5) Stacked multifamily at zone density
    if (allowsMultifamily(rule) && env.maxUnitsByDensity && env.maxUnitsByDensity >= 4) {
      const u = Math.min(env.maxUnitsByDensity, 24);
      for (const exit of exits) {
        out.push({
          form: "multifamily", exit, lots: 1, unitsPerLot: u, adusPerLot: 0,
          zoningVerdict: "permitted", legal: ruleCite,
          legalWhy: `Zone allows stacked multifamily at ${rule?.maxDuPerAcre} du/acre → up to ${u} units on this ${(lot / 43560).toFixed(2)}-acre parcel (${rule?.codeSection}).`,
          notes: u >= 10 ? ["10+ unit projects trigger more design review and longer lease-up — modeled conservatively."] : [],
        });
      }
    }

    // 6) Flip existing structure (sell only — modeled as renovate & resell)
    if ((property.currentSqft ?? 0) >= 800 && (property.yearBuilt ?? 0) > 0) {
      out.push({
        form: "flip", exit: "sell", lots: 1, unitsPerLot: 1, adusPerLot: 0,
        zoningVerdict: "permitted", legal: [],
        legalWhy: "Renovating the existing structure needs no zoning change.",
        notes: [],
      });
    }

    // 7) Keep existing house + add DADUs (cheapest construction path)
    if ((property.currentSqft ?? 0) >= 1000 && env.maxAdusPerLot > 0 && lot >= 5000) {
      const aduCount = env.maxAdusPerLot >= 2 ? 2 : 1;
      for (const exit of exits) {
        out.push({
          form: "keep_dadu", exit, lots: 1, unitsPerLot: 1, adusPerLot: aduCount,
          zoningVerdict: "permitted", legal: aduCite,
          legalWhy: `Keep the existing ${property.currentSqft?.toLocaleString()} sqft house and add ${aduCount} DADU${aduCount > 1 ? "s" : ""} (HB 1337 right) — no demo, no plat, fastest permit path.`,
          notes: [],
        });
      }
    }
  }

  // Dedupe
  const seen = new Set<string>();
  return out.filter((s) => {
    const key = `${s.form}|${s.exit}|${s.lots}|${s.unitsPerLot}|${s.adusPerLot}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function worst(
  a: "permitted" | "conditional",
  b: "permitted" | "conditional",
): "permitted" | "conditional" {
  return a === "conditional" || b === "conditional" ? "conditional" : "permitted";
}

// ─── Neighborhood fit ────────────────────────────────────────────────────────
//
// Profit says what is most lucrative ON PAPER; this says whether buyers on
// this street have ever been offered the product. A scenario with zero
// (or next to no) precedent inside a mile can still be listed (and the user
// can promote it), but it never becomes LandMath's headline recommendation.

const FIT_SCORE_MULT: Record<FitLevel, number> = {
  common: 1, present: 0.97, rare: 0.85, absent: 0.55, unverified: 0.9,
};

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

export function assessNeighborhoodFit(
  property: PropertyData,
  raw: Pick<RawScenario, "form" | "unitsPerLot" | "adusPerLot" | "exit">,
): NeighborhoodFit {
  const nb = property.neighborhood;
  const ctx = nb?.context;
  const q = ctx?.quarterMile ?? null;
  const m = ctx?.oneMile ?? null;
  const city = property.city || "this city";

  // ── Single-family products always match a residential street ─────────────
  if (raw.form === "sfr" || raw.form === "flip") {
    const share = q && q.total > 0 ? Math.round((q.sfr / q.total) * 100) : null;
    return {
      level: "common",
      product: "single-family homes",
      quarterMile: q ? q.sfr : null,
      oneMile: m ? m.sfr : null,
      summary: share != null
        ? `Single-family is ${share >= 50 ? "the norm" : "established"} here — ${share}% of homes within ¼ mile.`
        : "Single-family home — the default product on a residential street.",
      headlineEligible: true,
    };
  }

  // ── ADUs: parcels can't show them (no county use code); permits can ──────
  if (raw.form === "sfr_adu" || raw.form === "keep_dadu") {
    const saleComps = nb?.sales.filter((s) => s.typology === "sfr_with_adu").length ?? 0;
    const typologyCount = nb?.typology?.counts?.sfr_with_adu ?? 0;
    const permits = ctx?.adu ?? null;
    const n = Math.max(permits?.count ?? 0, saleComps, typologyCount);
    const src = permits
      ? `${permits.source === "seattle_permits" ? "Seattle" : "Bellevue"} permit records, last ${permits.lookbackYears} yrs`
      : "nearby sales";
    let level: FitLevel;
    let summary: string;
    if (n >= 10) {
      level = "common";
      summary = `ADUs are established here — ${plural(n, "ADU permit", "ADU permits")} within 1 mile (${src}).`;
    } else if (n >= 3) {
      level = "present";
      summary = `Some ADU precedent — ${plural(n, "ADU", "ADUs")} within 1 mile (${src}).`;
    } else if (n >= 1) {
      level = "rare";
      const homes = m && m.total > 0 ? ` among ~${m.total.toLocaleString()} homes` : "";
      summary = `Almost no ADU precedent — only ${plural(n, "ADU", "ADUs")} within 1 mile${homes} (${src}). You'd be among the first.`;
    } else if (permits && !permits.partial) {
      level = "absent";
      summary = `No ADUs found within 1 mile (${src}). Legal under HB 1337, but buyers here have never been offered one.`;
    } else {
      level = "unverified";
      summary = permits?.partial
        ? `No ADUs found nearby, but ${city} permits aren't in a public feed (only neighboring Bellevue's are) — ADU demand is unproven here.`
        : `Couldn't confirm a single ADU nearby — ${city} has no public permit feed and county records don't flag ADUs. Treated as unproven.`;
    }
    return {
      level, product: "homes with ADUs",
      quarterMile: null, oneMile: n,
      summary,
      // No real precedent — or none we can verify — never headlines.
      headlineEligible: level === "common" || level === "present",
    };
  }

  // ── Attached / multi-unit products: measure the housing mix ──────────────
  const isMf = raw.form === "multifamily";
  const dense = isMf || (raw.form === "plex" && raw.unitsPerLot >= 6);
  const product = isMf ? "apartment / condo buildings"
    : raw.form === "townhome" ? "townhomes & attached housing"
    : dense ? "4+ unit buildings"
    : "duplexes, plexes & townhomes";
  const pick = (r: NonNullable<typeof q>): number =>
    isMf ? r.apartment + r.condo
    : dense ? r.fourplex + r.apartment + r.condo + r.townhome
    : r.duplex + r.triplex + r.fourplex + r.townhome + (raw.form === "townhome" ? r.condo : 0);

  if (q || m) {
    const qn = q ? pick(q) : null;
    const mn = m ? pick(m) : null;
    const share1 = m && m.total > 0 && mn != null ? mn / m.total : 0;
    let level: FitLevel;
    if ((qn ?? 0) >= 3 || share1 >= 0.05) level = "common";
    else if ((qn ?? 0) >= 1 || (mn ?? 0) >= 5) level = "present";
    else if ((mn ?? 0) >= 1) level = "rare";
    else level = m ? "absent" : "unverified";
    const counts =
      `${qn != null ? `${qn.toLocaleString()} within ¼ mile` : ""}` +
      `${qn != null && mn != null ? ", " : ""}` +
      `${mn != null ? `${mn.toLocaleString()} within 1 mile` : ""}`;
    const sfrShare = q && q.total > 0 ? Math.round((q.sfr / q.total) * 100) : null;
    const summary =
      level === "common" ? `${cap(product)} are established here (${counts}).`
      : level === "present" ? `Some ${product} nearby (${counts}).`
      : level === "rare" ? `Almost no ${product} nearby (${counts}${m && m.total > 0 ? ` among ~${m.total.toLocaleString()} homes` : ""}) — out of character for this pocket.`
      : level === "absent" ? `No ${product} within 1 mile${sfrShare != null ? ` — the ¼-mile around this lot is ${sfrShare}% single-family` : ""}. You'd be the only one.`
      : `Only partial data on ${product} nearby (${counts}).`;
    return { level, product, quarterMile: qn, oneMile: mn, summary, headlineEligible: level !== "absent" && level !== "rare" };
  }

  // Fallback: older saved properties carry one adaptive-radius parcel sample.
  if (nb && nb.typology.total >= 20) {
    const c = nb.typology.counts;
    const n = isMf ? c.five_plus + c.condo
      : dense ? c.fourplex + c.five_plus + c.condo
      : c.duplex + c.triplex + c.fourplex + (raw.form === "townhome" ? c.condo : 0);
    const share = n / nb.typology.total;
    const miles = (nb.radiusM / 1609).toFixed(nb.radiusM >= 1609 ? 0 : 2).replace(/^0\./, ".");
    const level: FitLevel = share >= 0.05 ? "common" : n >= 3 ? "present" : n >= 1 ? "rare" : "absent";
    return {
      level, product, quarterMile: null, oneMile: null,
      summary: n > 0
        ? `${plural(n, "example", "examples")} of ${product} among ${nb.typology.total} sampled parcels within ~${miles} mi.`
        : `No ${product} among ${nb.typology.total} sampled parcels within ~${miles} mi. Re-run the address for the full ¼-mile / 1-mile read.`,
      headlineEligible: level !== "absent" && level !== "rare",
    };
  }

  return {
    level: "unverified", product, quarterMile: null, oneMile: null,
    summary: `No neighborhood data to confirm ${product} exist nearby — treat demand as unproven.`,
    headlineEligible: true,
  };
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ─── Evaluation ──────────────────────────────────────────────────────────────

const FORM_LABEL: Record<ScenarioForm, string> = {
  sfr: "New SFR",
  sfr_adu: "SFR + ADU",
  plex: "Middle housing",
  townhome: "Townhomes",
  multifamily: "Apartments",
  flip: "Fix & flip",
  keep_dadu: "Keep house + DADU",
};

function buildLabel(s: RawScenario): { label: string; shortLabel: string } {
  const parts: string[] = [];
  if (s.lots > 1) parts.push(`Split into ${s.lots} lots`);
  switch (s.form) {
    case "sfr": parts.push(s.lots > 1 ? "new SFR on each" : "Tear down → new SFR"); break;
    case "sfr_adu": parts.push(`${s.lots > 1 ? "SFR" : "New SFR"} + ${s.adusPerLot} ADU${s.adusPerLot > 1 ? "s" : ""}${s.lots > 1 ? " on each" : ""}`); break;
    case "plex": parts.push(`${s.unitsPerLot}-unit middle housing${s.lots > 1 ? " on each" : ""}`); break;
    case "townhome": parts.push(`${s.unitsPerLot} townhomes (fee-simple)`); break;
    case "multifamily": parts.push(`${s.unitsPerLot}-unit apartment building`); break;
    case "flip": parts.push("Renovate existing house"); break;
    case "keep_dadu": parts.push(`Keep house, add ${s.adusPerLot} DADU${s.adusPerLot > 1 ? "s" : ""}`); break;
  }
  parts.push(s.exit === "sell" ? "sell" : "hold & rent (refi)");
  const label = parts.join(" · ");
  const totalUnits = s.lots * (s.unitsPerLot + s.adusPerLot);
  const shortLabel = `${FORM_LABEL[s.form]}${totalUnits > 1 ? ` ×${totalUnits}` : ""}`;
  return { label, shortLabel };
}

/** User-pinned assumptions from the quick-tweak bar. Applied to every scenario. */
export interface OptimizerOverrides {
  /** Pin sale $/sqft — replaces the comps/ZIP-derived value. */
  sellPricePerSqft?: number;
  /** Pin main-house build sqft for SFR-type scenarios (still capped by the zoning envelope). */
  sfrBuildSqft?: number;
  /** Pin the TOTAL project timeline in months — permit/build/sell phases scale proportionally in every scenario. */
  timelineMonths?: number;
}

export function evaluateScenario(
  property: PropertyData,
  env: DevelopmentEnvelope,
  raw: RawScenario,
  tier: QualityTier,
  costPerSqft: number,
  financing: FinancingConfig,
  overrides?: OptimizerOverrides,
): ScenarioResult | null {
  const lot = property.lotSizeSqft || 0;
  const perLot = lot / raw.lots;
  const isFlip = raw.form === "flip";
  const keepHouse = raw.form === "keep_dadu";

  // ── Program: units & sqft ──────────────────────────────────────────────────
  const perLotCap = env.perLotBuildableCap(perLot);
  const limits = env.limitsFor(perLot);
  // Code cap for one house on the whole lot, to judge how tight the site is.
  const wholeLot = property.lotSizeSqft || 0;
  const siteCodeCapWhole = wholeLot > 0 ? Math.min(wholeLot * (env.limitsFor(wholeLot).far ?? ASSUMED_SFR_FAR), env.perLotBuildableCap(wholeLot)) : 0;
  // Detached-house floor area: the code's FAR when we know it, else the
  // long-standing 0.5 assumption.
  const sfrFar = limits.far ?? ASSUMED_SFR_FAR;
  let sizeBinding: SizeBinding | null = null;
  let pinnedOverFit = false;
  let siteFitUsed: number | null = null;
  let siteCodeCap = 0;
  let lowerSqftBuilt = 0;
  let mainSqftPerLot = 0;
  const aduSqftPerLot = raw.adusPerLot * UNIT_SQFT.adu;
  let unitSqft = 0;

  switch (raw.form) {
    case "sfr": {
      // PARITY with the legacy engine (getMaxBuildableSqft "fresh_build"):
      // size by FAR 0.5 on the lot — NO flat square-footage cap. The old
      // arbitrary 3,400 sqft cap shrank a 12,466 sqft Bellevue lot to a
      // 3,400 sqft house and flipped a $1.3M teardown win into a fake loss
      // (regression found at 10728 NE 26th St).
      const codeCap = Math.min(perLot * sfrFar, perLotCap);
      // What the site plan says physically fits (real outline, setbacks,
      // utility mains). Only known for one house on the whole lot.
      const fit = raw.lots === 1 && env.site ? env.site.fitSqft : null;
      let cap = fit !== null ? Math.min(codeCap, fit) : codeCap;
      sizeBinding = fit !== null && fit < codeCap * 0.97 ? siteBinding(env.site!, codeCap) : "code";
      // Same neighborhood guardrail the legacy engine applies: don't model a
      // house materially bigger than what the surrounding comps support.
      if (property.neighborhood) {
        const g = computeNeighborhoodGuardrails({
          strategy: "fresh_build",
          neighborhood: property.neighborhood,
          maxBuildableByZoning: cap,
        });
        if (g.size.medianSqft && g.size.safeMaxSqft < cap - 1) { cap = g.size.safeMaxSqft; sizeBinding = "market"; }
      }
      // User-pinned build size wins over the neighborhood guardrail and the
      // simple-plan fit (an architect may fit more than a rectangle), but
      // never over the zoning envelope.
      if (overrides?.sfrBuildSqft && overrides.sfrBuildSqft > 0) {
        mainSqftPerLot = Math.min(overrides.sfrBuildSqft, codeCap);
        pinnedOverFit = fit !== null && mainSqftPerLot > fit * 1.03;
        sizeBinding = mainSqftPerLot >= codeCap - 2 ? "code" : "pinned";
      } else {
        mainSqftPerLot = cap;
      }
      siteFitUsed = fit;
      siteCodeCap = codeCap;
      // When the fit relies on a lower level, that share of the house sells at a discount.
      if (fit !== null && env.site?.lowerSqft && env.site.fitSqft > 0) {
        lowerSqftBuilt = Math.round(mainSqftPerLot * Math.min(0.6, env.site.lowerSqft / env.site.fitSqft));
      }
      if (mainSqftPerLot < 1400) return null; // lot too small to pencil a new house
      break;
    }
    case "sfr_adu": {
      // PARITY with legacy "main_adu": main house at 70% of FAR budget,
      // capped at 3,500 sqft (house-with-ADU product sells mid-market, not
      // as a mega-home), ADUs at 1,000 sqft each on top.
      let cap = Math.min(perLot * sfrFar * 0.7, 3500, Math.max(0, perLotCap - aduSqftPerLot));
      // The ADUs are separate small buildings; hold the main house to what the site plan fits.
      if (raw.lots === 1 && env.site) cap = Math.min(cap, env.site.fitSqft);
      if (property.neighborhood) {
        const g = computeNeighborhoodGuardrails({
          strategy: "main_adu",
          neighborhood: property.neighborhood,
          maxBuildableByZoning: cap,
        });
        if (g.size.medianSqft) cap = Math.min(cap, g.size.safeMaxSqft);
      }
      mainSqftPerLot = overrides?.sfrBuildSqft && overrides.sfrBuildSqft > 0
        ? Math.min(overrides.sfrBuildSqft, perLot * sfrFar, Math.max(0, perLotCap - aduSqftPerLot))
        : cap;
      if (mainSqftPerLot < 1400) return null;
      break;
    }
    case "plex": {
      unitSqft = UNIT_SQFT.plex;
      let total = raw.unitsPerLot * unitSqft;
      if (total > perLotCap) {
        unitSqft = Math.floor(perLotCap / raw.unitsPerLot);
        if (unitSqft < 750) return null;
        total = raw.unitsPerLot * unitSqft;
      }
      mainSqftPerLot = total;
      break;
    }
    case "townhome": {
      unitSqft = UNIT_SQFT.townhome;
      let total = raw.unitsPerLot * unitSqft;
      if (total > perLotCap) {
        unitSqft = Math.floor(perLotCap / raw.unitsPerLot);
        if (unitSqft < 950) return null;
        total = raw.unitsPerLot * unitSqft;
      }
      mainSqftPerLot = total;
      break;
    }
    case "multifamily": {
      unitSqft = UNIT_SQFT.mf;
      let total = raw.unitsPerLot * unitSqft;
      if (total > perLotCap * 1.2) { // MF gets a bit more envelope benefit (stacked)
        unitSqft = Math.floor((perLotCap * 1.2) / raw.unitsPerLot);
        if (unitSqft < 600) return null;
        total = raw.unitsPerLot * unitSqft;
      }
      mainSqftPerLot = total;
      break;
    }
    case "flip": {
      mainSqftPerLot = property.currentSqft || 0;
      break;
    }
    case "keep_dadu": {
      mainSqftPerLot = 0; // no new main-house construction
      break;
    }
  }

  const totalUnits = raw.lots * (raw.unitsPerLot + raw.adusPerLot);
  const totalBuildSqft = raw.lots * (mainSqftPerLot + aduSqftPerLot);

  // ── Pricing ───────────────────────────────────────────────────────────────
  const ppsfInfo = getDefaultSellPricePerSqft(property, tier, isFlip ? "flip_fix" : "fresh_build");
  const ppsfOverridden = overrides?.sellPricePerSqft != null && overrides.sellPricePerSqft > 0;
  const ppsf = ppsfOverridden ? overrides!.sellPricePerSqft! : ppsfInfo.value;

  // ── Construction cost ─────────────────────────────────────────────────────
  const costMultKey = raw.form === "sfr" || raw.form === "sfr_adu" ? "sfr" : raw.form === "keep_dadu" ? "adu" : raw.form === "plex" ? "plex" : raw.form;
  const formCost = Math.round(costPerSqft * (FORM_COST_MULT[costMultKey] ?? 1));
  const aduCost = Math.round(costPerSqft * FORM_COST_MULT.adu);

  let hardCost: number;
  if (isFlip) {
    // Aligned with the flip renovation model's magnitude: ~$90/sqft premium reno
    hardCost = mainSqftPerLot * Math.min(costPerSqft * 0.38, 120);
  } else {
    hardCost =
      raw.lots * mainSqftPerLot * formCost +
      raw.lots * aduSqftPerLot * aduCost;
  }

  const tearsDown = !(isFlip || keepHouse || (property.currentSqft ?? 0) === 0);
  const platFees = raw.lots > 1 ? 20000 + (raw.lots - 2) * 5000 : 0; // short plat application, legal, recording
  const unitLotSubCost = raw.form === "townhome" ? (env.unitLotSubdivision ? 25000 : 18000 + 25000) : 0; // plat or HOA setup
  const commonArea = raw.form === "multifamily" ? totalUnits * 8000 : 0;
  const sc = softCosts({
    hardCost: hardCost,
    newSqft: isFlip ? 0 : totalBuildSqft,
    demoSqft: tearsDown ? property.currentSqft ?? 0 : 0,
    units: totalUnits,
    existingUnits: (property.currentSqft ?? 0) > 0 ? 1 : 0,
    lots: raw.lots,
    city: property.city,
    state: property.state,
    geoHazard: hasGeoHazard(property.hazards ?? null),
    designPct: raw.form === "multifamily" ? 6 : 5,
    renovation: isFlip,
  });
  const costLines: SoftCostLine[] = [
    { key: "hard", label: isFlip ? "Renovation (hard cost)" : "Construction (hard cost)", amount: Math.round(hardCost), basis: isFlip ? `${mainSqftPerLot.toLocaleString()} sqft renovation` : `${totalBuildSqft.toLocaleString()} sqft × $${formCost}/sqft${aduSqftPerLot ? ` (ADU sqft at $${aduCost})` : ""}` },
    ...sc.lines,
    ...(platFees ? [{ key: "plat", label: "Short plat fees & legal", amount: platFees, basis: `$20k${raw.lots > 2 ? ` + $5k × ${raw.lots - 2} extra lots` : ""}` }] : []),
    ...(unitLotSubCost ? [{ key: "unitlot", label: env.unitLotSubdivision ? "Unit-lot subdivision" : "Plat + HOA setup", amount: unitLotSubCost, basis: "Fixed estimate" }] : []),
    ...(commonArea ? [{ key: "common", label: "Common areas", amount: commonArea, basis: `$8k × ${totalUnits} units` }] : []),
    { key: "contingency", label: "Contingency", amount: sc.contingency, basis: "12% of hard cost" },
  ];
  const constructionCost = Math.round(
    hardCost + sc.softTotal + sc.contingency + platFees + unitLotSubCost + commonArea,
  );

  const purchase = property.listingPrice || 0;
  if (purchase <= 0) return null;

  // ── Revenue (computed before timeline: sell-phase length depends on price) ─
  // Sale-comp revenue is computed for BOTH exits (hold uses it as an
  // appraisal sanity bound on the income value).
  let revenue = 0;
  {
    switch (raw.form) {
      case "sfr":
        // Lower-level area sells at a discount to the floors above.
        revenue = raw.lots * (mainSqftPerLot - lowerSqftBuilt * (1 - LOWER_LEVEL_VALUE)) * ppsf;
        break;
      case "sfr_adu":
        revenue = raw.lots * (mainSqftPerLot * ppsf + aduSqftPerLot * ppsf * FORM_PRICE_MULT.adu);
        break;
      case "plex":
        revenue = raw.lots * mainSqftPerLot * ppsf * FORM_PRICE_MULT.plex;
        break;
      case "townhome":
        revenue = mainSqftPerLot * ppsf * FORM_PRICE_MULT.townhome;
        break;
      case "multifamily":
        revenue = mainSqftPerLot * ppsf * FORM_PRICE_MULT.multifamily;
        break;
      case "flip":
        revenue = mainSqftPerLot * ppsf; // flip ppsf already discounted by strategy
        break;
      case "keep_dadu":
        revenue = purchase * 1.02 + aduSqftPerLot * ppsf * 0.80;
        break;
    }
  }
  revenue = Math.round(revenue);

  // ── Timeline ──────────────────────────────────────────────────────────────
  const permitKind =
    isFlip ? "flip" :
    keepHouse ? "keep_dadu" :
    raw.form === "multifamily" ? "multifamily" :
    raw.form === "townhome" ? "townhome" :
    raw.form === "plex" ? "plex" :
    raw.lots > 1 ? "short_plat" : "sfr";
  let permitMonths = permitMonthsFor(property.city, permitKind);
  const buildForm = (costMultKey === "sfr" || costMultKey === "adu" || costMultKey === "townhome" || costMultKey === "plex" || costMultKey === "multifamily") ? costMultKey : "sfr";
  let buildMonths = isFlip
    ? Math.max(2, Math.ceil((totalBuildSqft / 400) * QUALITY_TIERS[tier].timeMultiplier))
    : buildMonthsFor(totalBuildSqft, tier, buildForm, raw.lots);
  // Sell-phase length: same days-on-market curve as calculations.ts
  // (getSellMonths — price-aware, so a $2M+ unit carries 4 months), applied to
  // PER-UNIT price, floored by the multi-unit absorption rule (more units take
  // longer to clear even when each is cheap).
  const perUnitPrice = revenue / Math.max(1, totalUnits);
  let sellMonths =
    raw.exit === "hold"
      ? 2
      : Math.max(
          Math.ceil(getSellMonths(tier, perUnitPrice)),
          totalUnits > 4 ? 4 : totalUnits > 1 ? 3 : 2,
        );
  let timelineMonths = permitMonths + buildMonths + sellMonths;
  // User-pinned total timeline: scale the phases proportionally so the draw
  // schedule (and therefore construction interest) stays coherent. Minimum
  // 3 months (1 per phase).
  if (overrides?.timelineMonths && overrides.timelineMonths >= 3) {
    const target = Math.round(overrides.timelineMonths);
    const ratio = target / timelineMonths;
    permitMonths = Math.max(1, Math.round(permitMonths * ratio));
    buildMonths = Math.max(1, Math.round(buildMonths * ratio));
    if (permitMonths + buildMonths >= target) {
      buildMonths = Math.max(1, target - permitMonths - 1);
      if (permitMonths + buildMonths >= target) permitMonths = Math.max(1, target - buildMonths - 1);
    }
    sellMonths = Math.max(1, target - permitMonths - buildMonths);
    timelineMonths = permitMonths + buildMonths + sellMonths;
  }

  // ── Acquisition + holding + construction financing ────────────────────────
  const closing = purchase * 0.025;
  const isAllCash = financing.type === "cash";
  const downPct = isAllCash ? 100 : financing.downPaymentPct;
  const downPayment = purchase * (downPct / 100);
  const acqLoan = purchase - downPayment;
  const acqPoints = acqLoan > 0 && financing.points > 0 ? acqLoan * (financing.points / 100) : 0;
  const isIO = financing.type === "interest_only" || financing.type === "hard_money";
  const acqMonthly = isAllCash ? 0 : calculateMonthlyPayment(acqLoan, financing.interestRate, financing.loanTermYears, isIO);

  const ltc = Math.min(0.9, Math.max(0, financing.constructionLtcPct ?? 0.8));
  const cRate = financing.constructionRate ?? 10;
  const cPoints = financing.constructionPoints ?? 2;
  const constructionLoan = constructionCost * ltc;

  // Carry costs: property tax steps up as the new structure is assessed.
  const taxSeries = monthlyPropertyTaxSeries({
    annualTax: property.annualPropertyTax || 0,
    assessedValue: property.taxAssessedValue || purchase,
    newConstructionValue: isFlip ? 0 : hardCost,
    permitMonths,
    buildMonths,
    sellMonths,
  });
  const otherFixed = (purchase * 0.004) / 12 + (property.hoaMonthly || 0) + 300;
  const fixedSeries = taxSeries.map((t) => t + otherFixed);

  // Same S-curve draw schedule as calculations.ts: interest accrues on the
  // DRAWN balance only (AIA G702 curve), not on the full loan from day one.
  const draw = computeDrawSchedule({
    constructionCost,
    permitMonths,
    buildMonths,
    sellMonths,
    constructionLtcPct: ltc,
    constructionRate: cRate,
    constructionPoints: cPoints,
    upfrontEquity: downPayment + closing + acqPoints,
    acquisitionLoanBalance: acqLoan,
    acquisitionMonthlyPayment: acqMonthly,
    fixedMonthlyCosts: fixedSeries,
  });

  const holdingCost = Math.round(
    acqMonthly * timelineMonths +
    draw.totalFixedCosts +
    draw.totalConstructionInterest +
    draw.originationFees,
  );

  const acquisitionCost = Math.round(purchase + closing + acqPoints);
  // Peak cash = the most ever tied up (sizes the bankroll; shown as "Cash needed").
  const totalCashInvested = Math.round(
    draw.peakCashDeployed > 0
      ? draw.peakCashDeployed
      : downPayment + closing + acqPoints + constructionCost * (1 - ltc) + holdingCost,
  );
  // ROI denominator = weighted-average cash deployed over the project life
  // (same convention as calculations.ts — capital ramps in via the draw
  // schedule, so average tied-up cash is well below peak).
  const avgCashDeployed =
    draw.weightedAvgCashDeployed > 0 ? draw.weightedAvgCashDeployed : totalCashInvested;

  const notes = [...raw.notes];
  const why: string[] = [raw.legalWhy];

  // ── Exit math ─────────────────────────────────────────────────────────────
  let fin: ScenarioFinancials;
  if (raw.exit === "sell") {
    // Separate sales (each pays its own graduated REET) only for fee-simple
    // townhomes and split lots; plexes / SFR+ADU / MF sell as one deed per lot.
    const saleCount = raw.form === "townhome" ? totalUnits : raw.lots;
    const sell = computeSellingCosts({
      totalRevenue: revenue,
      units: saleCount,
      state: property.state,
      city: property.city,
      saleDate: projectedSaleDate(timelineMonths),
      staging: 5000,
    });
    const sellingCosts = Math.round(sell.total);
    const totalProjectCost = acquisitionCost + constructionCost + holdingCost + sellingCosts;
    const profit = Math.round(revenue - totalProjectCost);
    const roi = avgCashDeployed > 0 ? (profit / avgCashDeployed) * 100 : 0;
    const taxRate = financing.incomeTaxRatePct ?? DEFAULT_INCOME_TAX_RATE_PCT;
    fin = {
      revenue, acquisitionCost, constructionCost, holdingCost, sellingCosts,
      totalProjectCost, totalCashInvested, avgCashDeployed,
      profit, roi: round1(roi),
      annualizedRoi: round1(timelineMonths > 0 ? roi * (12 / timelineMonths) : 0),
      timelineMonths,
      irr: equityIrr(downPayment + closing + acqPoints, draw.monthly.map((m) => m.cashDeployed), profit),
      equityMultiple: equityMultiple(totalCashInvested, profit),
      afterTaxProfit: afterTaxProfit(profit, taxRate),
      incomeTaxRatePct: taxRate,
      costLines,
      excisePct: Math.round(sell.excisePct * 100) / 100,
      sellingBasis: sell.basis,
    };
    const priceTag = ppsfOverridden
      ? `your pinned price $${ppsf}/sqft`
      : `comps: ${ppsfSourceLabel(ppsfInfo.source)} $${ppsf}/sqft`;
    if (raw.form === "keep_dadu") {
      // The house and the DADUs are priced on different bases — don't average
      // them into a misleading "per unit" number.
      const housePart = Math.round(purchase * 1.02);
      const perDadu = Math.round(UNIT_SQFT.adu * ppsf * 0.80);
      why.push(
        `Existing house resells at ~$${housePart.toLocaleString()} (≈2% over today's ask) + ${raw.adusPerLot} DADU${raw.adusPerLot > 1 ? "s" : ""} at ~$${perDadu.toLocaleString()} each (80% of ${priceTag}).`,
      );
    } else {
      why.push(
        `${totalUnits > 1 ? `${totalUnits} sellable units` : "Single sale"} at ~$${Math.round(revenue / Math.max(totalUnits, 1)).toLocaleString()} each (${priceTag}).`,
      );
    }
  } else {
    // HOLD: stabilize, refi (BRRRR mechanics), keep the cash flow.
    const rents = getMarketRentDefaults(property.zip);
    const monthlyGrossRent = Math.round(estimateMonthlyRent(raw, rents, mainSqftPerLot, aduSqftPerLot, unitSqft));
    const egi = monthlyGrossRent * 12 * 0.95;
    const opexRatio = raw.form === "multifamily" ? 0.35 : 0.30;
    const noi = Math.round(egi * (1 - opexRatio));
    const capKey = raw.form === "multifamily" ? "multifamily" : raw.form === "townhome" ? "townhome" : raw.form === "plex" ? "plex" : "sfr";
    const capRate = CAP_RATE[capKey];
    // Value the asset at the LOWER of income value and 95% of sale-comp value —
    // lenders appraise small resi off comps, not just cap rates.
    const incomeValue = noi / (capRate / 100);
    const stabilizedValue = Math.round(Math.min(incomeValue, revenue * 0.95) || incomeValue);
    const totalProjectCost = acquisitionCost + constructionCost + holdingCost;
    const refiLoan = Math.round(stabilizedValue * 0.72);
    const debtAtCompletion = acqLoan + constructionLoan;
    const cashOut = Math.max(0, refiLoan - debtAtCompletion - refiLoan * 0.015);
    const cashLeftInDeal = Math.max(0, totalCashInvested - cashOut);
    const annualDebtService = calculateMonthlyPayment(refiLoan, financing.interestRate + 0.4, 30) * 12;
    const annualCashFlow = Math.round(noi - annualDebtService);
    const cashOnCash = cashLeftInDeal > 500
      ? Math.min(999, round1((annualCashFlow / cashLeftInDeal) * 100))
      : annualCashFlow > 0 ? 999 : 0;
    const equityCreated = Math.round(stabilizedValue - totalProjectCost);
    const roi = avgCashDeployed > 0 ? (equityCreated / avgCashDeployed) * 100 : 0;
    fin = {
      revenue: stabilizedValue, acquisitionCost, constructionCost, holdingCost,
      sellingCosts: 0, totalProjectCost, totalCashInvested, avgCashDeployed,
      profit: equityCreated, roi: round1(roi),
      annualizedRoi: round1(timelineMonths > 0 ? roi * (12 / timelineMonths) : 0),
      timelineMonths,
      noi, capRate, stabilizedValue, refiLoan, cashLeftInDeal, annualCashFlow,
      cashOnCash, monthlyGrossRent,
      costLines,
    };
    why.push(
      `Rents ~$${monthlyGrossRent.toLocaleString()}/mo gross → NOI $${noi.toLocaleString()} → value $${stabilizedValue.toLocaleString()} at ${capRate}% cap. 72% refi returns $${Math.round(cashOut).toLocaleString()} of your cash${cashLeftInDeal <= 500 ? " (nearly all of it — BRRRR complete)" : ""}.`,
    );
    if (annualCashFlow < 0) {
      notes.push("Negative leverage at current rates — the refi'd asset does not cash-flow. Hold exit only makes sense if rates drop or rents outperform.");
    }
    if (rents.source === "national") {
      notes.push("Rent estimate uses the national fallback (no ZIP data) — verify local rents before trusting the hold math.");
    }
  }

  // ── Confidence ────────────────────────────────────────────────────────────
  let confidence = ({
    sfr: 80, sfr_adu: 75, flip: 74, keep_dadu: 72,
    townhome: 64, plex: 62, multifamily: 55,
  } as Record<ScenarioForm, number>)[raw.form];

  // Neighborhood fit: legality ≠ market. A product nobody nearby has built
  // (or that we can't verify anyone has) is penalized here, scaled down in
  // the score below, and — when there is zero precedent — barred from being
  // the headline pick in optimizeProperty().
  const fit = assessNeighborhoodFit(property, raw);
  const isAduForm = raw.adusPerLot > 0;
  const fitPenalty: Record<FitLevel, number> = raw.exit === "sell"
    ? { common: 0, present: 3, rare: 8, absent: 18, unverified: isAduForm ? 14 : 5 }
    // Renting an unusual product is less risky than selling it.
    : { common: 0, present: 2, rare: 4, absent: 10, unverified: isAduForm ? 7 : 3 };
  const drivers: ConfidenceDriver[] = [];
  const dock = (points: number, label: string, kind: ConfidenceDriver["kind"]) => {
    if (points <= 0) return;
    confidence -= points;
    drivers.push({ label, points, kind });
  };
  dock(fitPenalty[fit.level], fit.level === "unverified" ? "Couldn't confirm anything like this has been built nearby" : `This kind of project is ${fit.level === "absent" ? "not found" : fit.level} nearby`, "market");
  if (fit.level === "common" || fit.level === "present") why.push(fit.summary);
  else notes.push(fit.summary);

  // Lot-split context: new lots much smaller than the street's typical lot.
  const medianLot = property.neighborhood?.medianLotSqft ?? null;
  if (raw.lots > 1 && medianLot && perLot < medianLot * 0.6) {
    dock(4, "New lots would be much smaller than the street's typical lot", "market");
    notes.push(
      `Each new lot (~${Math.round(perLot).toLocaleString()} sqft) would be ${Math.round((perLot / medianLot) * 100)}% of the typical lot nearby (${medianLot.toLocaleString()} sqft) — smaller than what this street is used to.`,
    );
  }

  const feasibility = combineFeasibility(raw.zoningVerdict, hazardFeasibilityFloor(property.hazards ?? null));
  if (feasibility === "not_allowed") return null; // hazard floor kills it
  if (feasibility === "conditional") dock(12, "Needs a discretionary approval, not allowed outright", "zoning");
  // Say so when the zoning envelope, not the market, set the size.
  if (!isFlip && !keepHouse && limits.source !== "assumed") {
    const perLotBuilt = mainSqftPerLot + aduSqftPerLot;
    const farCap = limits.far ? Math.round(perLot * limits.far) : null;
    if (farCap && perLotBuilt >= farCap - 2) {
      notes.push(
        `Size is at this zone's floor-area limit: FAR ${limits.far} on a ${Math.round(perLot).toLocaleString()} sqft lot allows about ${farCap.toLocaleString()} sqft${limits.farSection ? ` (${limits.farSection})` : ""}.`,
      );
    } else if (perLotBuilt >= perLotCap - 2) {
      notes.push(
        `Size is at this zone's coverage and height limit (about ${perLotCap.toLocaleString()} sqft per lot${limits.coveragePct ? ` at ${limits.coveragePct}% coverage` : ""}).`,
      );
    }
  }
  const researched = env.zoning && env.zoning.tier !== "estimated" ? env.zoning : null;
  if (!env.rule && researched) {
    // Bulk limits are read from the code, but lot-split and unit counts still
    // come from generic parsing of the zone name.
    dock(researched.tier === "verified" ? 8 : 14, "Lot-split and unit-count rules come from generic parsing of the zone name", "zoning");
    notes.push(`Size limits for ${property.zoningCode} were read from the city's code${researched.tier === "verified" ? " and verified by hand" : " automatically (not hand-verified)"}; lot-split and unit counts use generic parsing. Verify with the city.`);
  }
  else if (!env.rule) { dock(25, "This zoning district isn't in LandMath's table and hasn't been read from the code", "zoning"); notes.push(`Zoning code "${property.zoningCode}" not in the ${property.city} registry — feasibility uses generic parsing. Verify with the city.`); }
  else if (env.rule.verified === "unverified") { dock(18, "Zoning rules for this district are unverified against the current code", "zoning"); notes.push("Zoning data for this district is UNVERIFIED against current code text — confirm before offering."); }
  else if (env.rule.verified === "secondary") { dock(5, "Zoning rules come from a secondary source, not the code text", "zoning"); }
  // The sale price drives revenue more than any other input, so weak price
  // evidence costs the most.
  if (!ppsfOverridden && ppsfInfo.source === "zip_premium") {
    dock(8, `Sale price is a ZIP-wide figure ($${ppsf.toLocaleString()}/sqft), not sales of new homes near this lot`, "price");
    notes.push("Sale $/sqft comes from a ZIP-wide table, not nearby new-home sales. Check it against recent sales before trusting the revenue.");
  }
  if (!ppsfOverridden && ppsfInfo.source === "flat_fallback") { dock(15, "Sale price is a flat fallback with no local sales behind it", "price"); notes.push("Sale $/sqft uses a flat fallback (no local comps) — pull comps before trusting revenue."); }
  // Site: what the plan found on the real lot.
  if (!isFlip && env.site) {
    if (env.site.pipes > 0) {
      dock(8, `City utility mains cross the lot (${env.site.pipes}); easement widths aren't confirmed`, "site");
    }
    if (pinnedOverFit && siteFitUsed !== null) {
      dock(6, `Build size is above the ${Math.round(siteFitUsed).toLocaleString()} sqft a simple plan fits on this lot`, "site");
    } else if (raw.form !== "sfr" || raw.lots > 1) {
      if (!keepHouse && (env.site.pipes > 0 || (siteCodeCapWhole > 0 && env.site.fitSqft < siteCodeCapWhole * 0.9))) {
        dock(8, "This layout hasn't been tested against the lot's real shape" + (env.site.pipes > 0 ? " and utility mains" : ""), "site");
      }
    }
  }
  if (sizeBinding && sizeBinding !== "code" && sizeBinding !== "market" && sizeBinding !== "pinned" && siteFitUsed !== null) {
    const what = sizeBinding === "pipes" ? "the city utility mains crossing it" : sizeBinding === "shape_pipes" ? "its shape and the city utility mains crossing it" : "its shape";
    notes.push(
      `Sized to what fits this lot${env.site?.label ? ` (${env.site.label})` : " as one house"}: about ${Math.round(siteFitUsed).toLocaleString()} sqft. The code allows ${Math.round(siteCodeCap).toLocaleString()}; the lot loses the rest to ${what}. If your architect can fit more, type a build size in Assumptions.`,
    );
  }
  if (lowerSqftBuilt > 0) {
    notes.push(
      `About ${lowerSqftBuilt.toLocaleString()} sqft of this house is a daylight lower level, priced at ${Math.round(LOWER_LEVEL_VALUE * 100)}% of the main-floor $/sqft and built at the same cost. The total is kept within the floor-area limit; some codes don't count a lower level toward it, which would allow more. Confirm with the city.`,
    );
  }
  if (raw.lots >= 3) dock(8, "Three or more lots: a longer, riskier subdivision", "scale");
  if (totalUnits >= 8) dock(6, "Eight or more units: a bigger, slower project", "scale");
  if (raw.exit === "hold") dock(4, "Hold value depends on rent and refinance assumptions", "market");
  if (property.isKingCounty === false) dock(10, "Limited parcel and sales data outside King County", "data");
  dock(hazardConfidencePenalty(property.hazards ?? null), "Mapped hazards on or near the lot", "site");
  // Ranking uses the score as it always has; the BADGE is stricter. A verdict
  // whose revenue rests on a table price can't be shown as "High", however
  // clean the rest is.
  const rankConfidence = Math.max(5, Math.min(95, Math.round(confidence)));
  const priceDriver = drivers.find((d) => d.kind === "price");
  const HIGH = 68;
  if (priceDriver && confidence >= HIGH) {
    priceDriver.points += confidence - (HIGH - 1);
    confidence = HIGH - 1;
  }
  drivers.sort((a, b) => b.points - a.points);
  confidence = Math.max(5, Math.min(95, Math.round(confidence)));

  const confidenceLabel: ScenarioResult["confidenceLabel"] =
    confidence >= 68 ? "High" : confidence >= 48 ? "Medium" : "Low";

  // ── Score: risk-adjusted profit, small bonus for speed ────────────────────
  const holdBonus = raw.exit === "hold" && (fin.annualCashFlow ?? 0) > 0 ? (fin.annualCashFlow ?? 0) * 2 : 0;
  // An ADU we can't even verify nearby is scaled harder than other unknowns.
  const fitMult = fit.level === "unverified" && isAduForm ? 0.7 : FIT_SCORE_MULT[fit.level];
  const baseScore =
    (fin.profit + holdBonus) * (0.45 + 0.55 * (rankConfidence / 100)) *
    (1 + Math.min(0.15, (fin.annualizedRoi || 0) / 400));
  // Only scale GAINS down — shrinking a loss would make a bad fit look better.
  const score = baseScore > 0 ? baseScore * fitMult : baseScore;

  const { label, shortLabel } = buildLabel(raw);
  return {
    id: `${raw.form}-${raw.lots}x${raw.unitsPerLot}+${raw.adusPerLot}-${raw.exit}`,
    label, shortLabel,
    form: raw.form, exit: raw.exit,
    lots: raw.lots, unitsPerLot: raw.unitsPerLot, adusPerLot: raw.adusPerLot,
    totalUnits, totalBuildSqft: Math.round(totalBuildSqft),
    feasibility, confidence, confidenceLabel,
    confidenceDrivers: drivers,
    priceSwing10: raw.exit === "sell" && fin.revenue > 0 ? Math.round(fin.revenue * 0.1 * (1 - fin.sellingCosts / fin.revenue)) : null,
    sizeBinding,
    score: Math.round(score),
    fit,
    financials: fin,
    why, citations: dedupeCitations([...raw.legal, ...env.stateLaw.citations]),
    notes,
  };
}

function estimateMonthlyRent(
  raw: RawScenario,
  rents: { studioRent: number; oneBrRent: number; twoBrRent: number },
  mainSqftPerLot: number,
  aduSqftPerLot: number,
  unitSqft: number,
): number {
  const houseRent = rents.twoBrRent * 1.55; // SFH premium over 2BR apartment
  const aduRent = rents.oneBrRent * 1.05;
  const aduCount = raw.adusPerLot;
  switch (raw.form) {
    case "sfr": return raw.lots * houseRent;
    case "sfr_adu": return raw.lots * (houseRent + aduCount * aduRent);
    case "keep_dadu": return houseRent * 0.9 + aduCount * aduRent; // older main house
    case "plex": return raw.lots * raw.unitsPerLot * (unitSqft >= 1000 ? rents.twoBrRent : rents.oneBrRent) * 0.98;
    case "townhome": return raw.unitsPerLot * rents.twoBrRent * 1.15;
    case "multifamily": {
      const u = raw.unitsPerLot;
      return u * (0.25 * rents.studioRent + 0.5 * rents.oneBrRent + 0.25 * rents.twoBrRent);
    }
    case "flip": return rents.twoBrRent * 1.4;
  }
}

function ppsfSourceLabel(source: string): string {
  switch (source) {
    case "neighborhood_new": return "new-construction comps";
    case "neighborhood_resale": return "resale comps";
    case "neighborhood_all": return "neighborhood comps";
    case "zip_premium": return "ZIP-level table";
    default: return "flat fallback";
  }
}

function dedupeCitations(cites: Citation[]): Citation[] {
  const seen = new Set<string>();
  return cites.filter((c) => {
    if (seen.has(c.label)) return false;
    seen.add(c.label);
    return true;
  });
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Whether the lot's shape, the mains on it, or both hold the house below the code cap. */
function siteBinding(site: SiteCapacity, codeCap: number): SizeBinding {
  if (site.pipes === 0 || site.fitNoPipesSqft === null) return "shape";
  const pipesCost = site.fitNoPipesSqft - site.fitSqft;
  if (pipesCost < 150) return "shape";
  return site.fitNoPipesSqft >= codeCap * 0.97 ? "pipes" : "shape_pipes";
}

// ─── Entry point ─────────────────────────────────────────────────────────────

export function optimizeProperty(
  property: PropertyData,
  tier: QualityTier,
  costPerSqft: number,
  financing: FinancingConfig,
  overrides?: OptimizerOverrides,
  /** Researched district record (see /api/research/zoning). Optional: without
   *  it the registry and generic assumptions are used, as before. */
  zoning?: ZoningRecord | null,
  /** What the site plan fits on the real lot (see SiteCapacity). */
  site?: SiteCapacity | null,
): OptimizerReport {
  const env = computeEnvelope(property, zoning, site);
  const lotLimits = env.limitsFor(property.lotSizeSqft || 0);
  const raws = enumerateScenarios(property, env);
  const evaluated = raws
    .map((r) => evaluateScenario(property, env, r, tier, costPerSqft, financing, overrides))
    .filter((r): r is ScenarioResult => r !== null)
    .sort((a, b) => b.score - a.score);

  const confident = evaluated.filter((s) => s.confidenceLabel !== "Low");
  const longShots = evaluated.filter((s) => s.confidenceLabel === "Low").slice(0, 6);

  // Best = highest score among Medium+ confidence with positive economics
  // AND a product that has precedent nearby; fall back to the best positive
  // in-character scenario overall. A scenario with no precedent within a mile
  // is never the headline, however much it earns on paper.
  const pencils = (s: ScenarioResult) => s.financials.profit > 0;
  // A low-confidence idea is never the headline: when nothing better
  // pencils, the honest verdict is "pass", with the long shots listed below.
  const best = confident.find((s) => pencils(s) && s.fit.headlineEligible) ?? null;

  // Be explicit about what the fit gate cost: the top out-of-character
  // scenario, when it beats the pick on paper.
  const topOffCharacter = evaluated
    .filter((s) => pencils(s) && !s.fit.headlineEligible)
    .sort((a, b) => b.financials.profit - a.financials.profit)[0] ?? null;
  const passedOver =
    topOffCharacter && (!best || topOffCharacter.financials.profit > best.financials.profit)
      ? topOffCharacter
      : null;

  return {
    best,
    scenarios: confident.slice(0, 12),
    longShots,
    all: evaluated,
    passedOver,
    envelopeSummary: {
      zoningCode: property.zoningCode,
      city: property.city,
      codeSection: env.rule?.codeSection ?? null,
      minLotSqft: env.minLotSqft,
      maxLots: env.maxLots,
      maxUnitsPerLot: env.maxUnitsPerLot,
      maxAdusPerLot: env.maxAdusPerLot,
      registryHit: env.rule !== null,
      verified: env.rule?.verified ?? (env.rule ? "secondary" : null),
      limits: lotLimits,
      maxBuildSqft: property.lotSizeSqft ? env.perLotBuildableCap(property.lotSizeSqft) : null,
      site: env.site,
    },
    citations: env.citations,
  };
}

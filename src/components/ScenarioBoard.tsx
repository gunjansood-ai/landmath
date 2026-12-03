"use client";

/**
 * ScenarioBoard — verdict-first display of the development scenario optimizer.
 *
 * Mobile-first: the first thing on screen is ONE answer ("best play"), with a
 * ranked list of alternatives behind progressive disclosure. Every scenario
 * shows its legal basis (municipal code + state statute citations) and a
 * confidence grade; low-confidence ideas are tucked into a collapsed section.
 */

import { useEffect, useMemo, useState } from "react";
import {
  Trophy, ChevronDown, ChevronUp, Scale, TrendingUp, Clock,
  AlertTriangle, ExternalLink, Layers, Home, Building2, Hammer,
  CircleDollarSign, KeyRound, SlidersHorizontal, HelpCircle, ArrowUpToLine, Undo2,
  MapPin, BookmarkCheck, Sparkles, Loader2,
} from "lucide-react";
import type { PropertyData, QualityTier, FinancingConfig } from "@/store/useStore";
import { formatCurrency, getDefaultSellPricePerSqft } from "@/lib/calculations";
import type { SoftCostLine } from "@/lib/deal-costs";
import type { ZoningRecord } from "@/lib/research/types";
import {
  optimizeProperty,
  type OptimizerOverrides,
  type ScenarioResult,
  type ScenarioExit,
  type ScenarioForm,
  type FitLevel,
  type SiteCapacity,
} from "@/lib/optimizer";

const FORM_ICON: Record<ScenarioForm, typeof Home> = {
  sfr: Home,
  sfr_adu: Layers,
  plex: Building2,
  townhome: Building2,
  multifamily: Building2,
  flip: Hammer,
  keep_dadu: KeyRound,
};

function ConfidencePill({ s }: { s: ScenarioResult }) {
  const cls =
    s.confidenceLabel === "High"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
      : s.confidenceLabel === "Medium"
      ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
      : "bg-gray-100 text-gray-500 dark:bg-slate-700 dark:text-gray-400";
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${cls}`}>
      {s.confidenceLabel} {s.confidence}
    </span>
  );
}

const FIT_LABEL: Record<FitLevel, string> = {
  common: "Fits the area",
  present: "Some nearby",
  rare: "Rare nearby",
  absent: "None nearby",
  unverified: "Unproven nearby",
};

/** Neighborhood-fit pill: does anything like this exist around the lot? */
function FitPill({ s }: { s: ScenarioResult }) {
  const level = s.fit.level;
  const cls =
    level === "common" || level === "present"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
      : level === "rare"
      ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
      : level === "absent"
      ? "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300"
      : "bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-gray-300";
  return (
    <span title={s.fit.summary} className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold ${cls}`}>
      <MapPin size={9} /> {FIT_LABEL[level]}
    </span>
  );
}

function FeasBadge({ s }: { s: ScenarioResult }) {
  return s.feasibility === "permitted" ? (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
      Permitted
    </span>
  ) : (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300">
      Conditional
    </span>
  );
}

function MetricChip({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white/15 rounded-lg px-2.5 py-1.5 backdrop-blur-sm">
      <p className="text-[9px] uppercase tracking-wide opacity-80">{label}</p>
      <p className="text-xs font-bold">{value}</p>
    </div>
  );
}

/** Small "?" that reveals a how-is-this-calculated tooltip on hover (desktop)
 *  or tap (mobile). stopPropagation so tapping it doesn't collapse the card. */
function Hint({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex items-center">
      <button
        type="button"
        aria-label="How this is calculated"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        className="ml-1 text-gray-300 dark:text-gray-500 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
      >
        <HelpCircle size={11} />
      </button>
      {open && (
        <span className="absolute left-0 bottom-full mb-1.5 z-30 w-64 p-2.5 rounded-lg bg-gray-900 dark:bg-black text-gray-100 text-[10px] leading-relaxed shadow-xl pointer-events-none whitespace-normal">
          {text}
        </span>
      )}
    </span>
  );
}

function Row({ label, value, bold, hint }: { label: string; value: string; bold?: boolean; hint?: string }) {
  return (
    <div className="flex justify-between items-start py-1">
      <span className={`text-xs flex items-center ${bold ? "font-bold text-gray-900 dark:text-white" : "text-gray-500 dark:text-gray-400"}`}>
        {label}
        {hint && <Hint text={hint} />}
      </span>
      <span className={`text-xs text-right ${bold ? "font-bold text-gray-900 dark:text-white" : "font-medium text-gray-700 dark:text-gray-300"}`}>{value}</span>
    </div>
  );
}

/** Construction total that expands into its itemized lines. */
function ConstructionRow({ total, lines, hint }: { total: number; lines?: SoftCostLine[]; hint: string }) {
  const [open, setOpen] = useState(false);
  if (!lines || lines.length === 0) return <Row label="Construction (all-in)" value={formatCurrency(total)} hint={hint} />;
  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(!open); } }}
        className="w-full flex justify-between items-start py-1 text-left cursor-pointer"
      >
        <span className="text-xs flex items-center text-gray-500 dark:text-gray-400">
          Construction (all-in)
          {open ? <ChevronUp size={12} className="ml-1" /> : <ChevronDown size={12} className="ml-1" />}
          <Hint text={hint} />
        </span>
        <span className="text-xs text-right font-medium text-gray-700 dark:text-gray-300">{formatCurrency(total)}</span>
      </div>
      {open && (
        <div className="ml-2 pl-3 border-l-2 border-gray-100 dark:border-slate-700 mb-1">
          {lines.map((l) => (
            <div key={l.key} className="flex justify-between items-start py-0.5 gap-3">
              <span className="text-[11px] text-gray-500 dark:text-gray-400 flex items-center">
                {l.label}
                <Hint text={l.basis} />
              </span>
              <span className="text-[11px] text-gray-600 dark:text-gray-300 tabular-nums">{formatCurrency(l.amount)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ScenarioDetail({ s }: { s: ScenarioResult }) {
  const f = s.financials;
  const avgCash = f.avgCashDeployed ?? f.totalCashInvested;
  const blendedPpsf = s.totalBuildSqft > 0 ? Math.round(f.revenue / s.totalBuildSqft) : 0;

  // How-is-this-calculated hints, with this scenario's actual numbers.
  const hints = {
    revenue:
      s.exit === "hold"
        ? `Stabilized value for the refi appraisal: the LOWER of income value (NOI ÷ cap rate) and 95% of what the units would sell for — lenders appraise small residential off comps, not just cap rates.`
        : s.form === "keep_dadu"
        ? `Existing house at ~2% over today's ask + DADUs at 80% of the sale $/sqft. The house isn't rebuilt, so it doesn't reprice at new-construction $/sqft.`
        : `${s.totalBuildSqft.toLocaleString()} sqft × ~$${blendedPpsf.toLocaleString()}/sqft blended. Main-house sqft sells at full $/sqft (comps or your pin); ADU sqft at 85%, plex 85%, townhome 90%, apartment condo-exit 80%.`,
    acquisition: `Purchase price + ~2.5% closing costs (title, escrow, inspection) + any loan origination points.`,
    construction: `Hard cost + itemized soft costs (demo, design, engineering, surveys, permits, impact fees on net-new units, utility connections, landscaping, builder's risk) + 12% contingency. Tap the row to see every line.`,
    holding: `Every month for ${f.timelineMonths} months: acquisition mortgage payment + property tax (steps up as the new house is assessed) + insurance (0.4%/yr) + HOA + $300 utilities. Plus construction-loan interest charged only on the DRAWN balance (S-curve draw schedule) and loan origination points.`,
    selling: f.sellingBasis
      ? `${f.sellingBasis}. Excise is graduated, so expensive sales pay a higher effective rate (${f.excisePct ?? "—"}% here).`
      : `Agent commission + WA excise tax (graduated REET) + concessions + staging.`,
    peakCash: `The most cash tied up at once, from the month-by-month draw schedule: down payment + closing + your equity share of each construction draw + interest, tax, insurance and HOA paid along the way.`,
    avgCash: `Month-by-month average of cash actually tied up, per the draw schedule — capital ramps in as the build progresses, so the average (${formatCurrency(avgCash)}) sits well below peak (${formatCurrency(f.totalCashInvested)}). This is the ROI denominator.`,
    profit:
      s.exit === "hold"
        ? `Stabilized value − total project cost (acquisition + construction + holding). This is equity created, realized via the refi, not a cash sale.`
        : `${formatCurrency(f.revenue)} sale − ${formatCurrency(f.totalProjectCost)} all-in cost (acquisition + construction + holding + selling).`,
    roi: `${formatCurrency(f.profit)} profit ÷ ${formatCurrency(avgCash)} avg cash deployed. Uses average (not peak) cash, since that's what was actually tied up over the project's life.`,
    annualized: `ROI × 12 ÷ ${f.timelineMonths} months — a simple per-year view. IRR is the more accurate yearly figure.`,
    irr: `Internal rate of return on your equity: every monthly cash call from the draw schedule in, all equity + profit back at sale. The best single number for comparing deals of different lengths.`,
    multiple: `(Peak cash + profit) ÷ peak cash — how many dollars come back per dollar you put in.`,
    afterTax: `Profit less federal income tax at ${f.incomeTaxRatePct ?? 37}% (change in Settings). Spec-build profit is usually ordinary income for a dealer, not long-term capital gain; WA's capital-gains tax exempts real estate.`,
    grossRent: `ZIP-level market rents applied to the unit mix (main house, ADUs, or per-unit for plex/MF).`,
    noi: `Gross rent × 12, less 5% vacancy, less ${s.form === "multifamily" ? "35%" : "30%"} operating expenses (tax, insurance, maintenance, management). Cap rate is the market yield for this asset type.`,
    refi: `Cash-out refinance at 72% of stabilized value once leased (BRRRR). Proceeds first pay off the acquisition + construction loans; the rest returns your cash.`,
    cashLeft: `Cash you put in, minus what the refi returned. Smaller is better — $0 means infinite cash-on-cash.`,
    cashFlow: `NOI − annual debt service on the refi loan (30-yr at ~0.4% above your rate). CoC = cash flow ÷ cash left in deal.`,
  };

  return (
    <div className="px-4 pb-4 border-t border-gray-100 dark:border-slate-700/60">
      <div className="pt-3 space-y-0.5">
        <p className="text-[9px] font-bold uppercase tracking-widest text-gray-400 pb-0.5">Money in &amp; out</p>
        <Row label={s.exit === "hold" ? "Stabilized value" : "Sale revenue"} value={formatCurrency(f.revenue)} hint={hints.revenue} />
        <Row label="Acquisition (incl. closing)" value={formatCurrency(f.acquisitionCost)} hint={hints.acquisition} />
        <ConstructionRow total={f.constructionCost} lines={f.costLines} hint={hints.construction} />
        <Row label="Holding + loan costs" value={formatCurrency(f.holdingCost)} hint={hints.holding} />
        {s.exit === "sell" && <Row label="Selling costs" value={formatCurrency(f.sellingCosts)} hint={hints.selling} />}
        <p className="text-[9px] font-bold uppercase tracking-widest text-gray-400 pt-2 pb-0.5">Your cash</p>
        <Row label="Cash required (peak)" value={formatCurrency(f.totalCashInvested)} hint={hints.peakCash} />
        <Row label="Avg cash deployed (ROI basis)" value={formatCurrency(avgCash)} hint={hints.avgCash} />
        <p className="text-[9px] font-bold uppercase tracking-widest text-gray-400 pt-2 pb-0.5">Returns</p>
        <Row
          label={s.exit === "hold" ? "Equity created" : "Net profit"}
          value={formatCurrency(f.profit)}
          bold
          hint={hints.profit}
        />
        {s.exit === "sell" && f.afterTaxProfit != null && (
          <Row label="After-tax profit" value={formatCurrency(f.afterTaxProfit)} hint={hints.afterTax} />
        )}
        {s.exit === "sell" && f.irr != null && <Row label="IRR (on equity)" value={`${f.irr}%/yr`} hint={hints.irr} />}
        {s.exit === "sell" && f.equityMultiple != null && f.equityMultiple > 0 && (
          <Row label="Equity multiple" value={`${f.equityMultiple.toFixed(2)}×`} hint={hints.multiple} />
        )}
        <Row label="ROI (on avg cash)" value={`${f.roi}%`} hint={hints.roi} />
        <Row label="Annualized ROI (simple)" value={`${f.annualizedRoi}%`} hint={hints.annualized} />
        {s.exit === "hold" && (
          <>
            <Row label="Gross rent" value={`${formatCurrency(f.monthlyGrossRent ?? 0)}/mo`} hint={hints.grossRent} />
            <Row label="NOI / cap rate" value={`${formatCurrency(f.noi ?? 0)} @ ${f.capRate}%`} hint={hints.noi} />
            <Row label="Refi loan (72% LTV)" value={formatCurrency(f.refiLoan ?? 0)} hint={hints.refi} />
            <Row label="Cash left in deal after refi" value={formatCurrency(f.cashLeftInDeal ?? 0)} hint={hints.cashLeft} />
            <Row
              label="Annual cash flow / CoC"
              value={`${formatCurrency(f.annualCashFlow ?? 0)}${(f.cashOnCash ?? 0) > 0 && (f.cashOnCash ?? 0) < 999 ? ` (${f.cashOnCash}%)` : (f.cashOnCash ?? 0) >= 999 ? " (∞ — no cash left in)" : ""}`}
              hint={hints.cashFlow}
            />
          </>
        )}
      </div>

      <div className="mt-3 rounded-xl bg-gray-50 dark:bg-slate-700/40 px-3 py-2">
        <p className="text-[9px] font-bold uppercase tracking-widest text-gray-400 pb-0.5 flex items-center gap-1">
          <MapPin size={9} /> Neighborhood fit · {FIT_LABEL[s.fit.level]}
        </p>
        <p className="text-[11px] leading-relaxed text-gray-600 dark:text-gray-300">{s.fit.summary}</p>
        {(s.fit.quarterMile != null || s.fit.oneMile != null) && (
          <p className="text-[10px] text-gray-400 mt-0.5">
            {cap(s.fit.product)}:
            {s.fit.quarterMile != null && <> {s.fit.quarterMile.toLocaleString()} within ¼ mi</>}
            {s.fit.quarterMile != null && s.fit.oneMile != null && " ·"}
            {s.fit.oneMile != null && <> {s.fit.oneMile.toLocaleString()} within 1 mi</>}
          </p>
        )}
      </div>

      <div className="mt-3 space-y-1.5">
        {s.why.filter((w) => w !== s.fit.summary).map((w, i) => (
          <p key={i} className="text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">• {w}</p>
        ))}
        {s.notes.filter((n) => n !== s.fit.summary).map((n, i) => (
          <p key={`n${i}`} className="text-[11px] leading-relaxed text-orange-700 dark:text-orange-400 flex gap-1.5">
            <AlertTriangle size={11} className="flex-shrink-0 mt-0.5" /> <span>{n}</span>
          </p>
        ))}
      </div>

      {s.citations.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {s.citations.map((c) => (
            <a key={c.label} href={c.url} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2 py-1 bg-gray-50 dark:bg-slate-700/60 border border-gray-200 dark:border-slate-600 rounded-lg text-[10px] text-gray-600 dark:text-gray-300 hover:bg-gray-100">
              <Scale size={9} /> {c.label} <ExternalLink size={8} />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function cap(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function ScenarioCard({
  s, rank, isRecommended, onPromote,
}: {
  s: ScenarioResult;
  rank: number;
  /** This is LandMath's own top pick (shown when the user has promoted a different one). */
  isRecommended?: boolean;
  /** Move this scenario into the hero spot. */
  onPromote?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const Icon = FORM_ICON[s.form];
  const f = s.financials;
  return (
    <div className={`bg-white dark:bg-slate-800 border rounded-2xl overflow-hidden ${isRecommended ? "border-emerald-300 dark:border-emerald-700" : "border-gray-100 dark:border-slate-700"}`}>
      <button onClick={() => setOpen(!open)} className="w-full text-left px-4 py-3 active:bg-gray-50 dark:active:bg-slate-700/40">
        <div className="flex items-center gap-3">
          <div className="flex-shrink-0 w-8 h-8 rounded-xl bg-gray-100 dark:bg-slate-700 flex items-center justify-center text-[11px] font-bold text-gray-500 dark:text-gray-300">
            #{rank}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <Icon size={13} className="text-gray-400 flex-shrink-0" />
              <p className="text-[13px] font-semibold text-gray-900 dark:text-white truncate">{s.label}</p>
            </div>
            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
              {isRecommended && (
                <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                  <Trophy size={9} /> LandMath pick
                </span>
              )}
              <ConfidencePill s={s} />
              <FeasBadge s={s} />
              <FitPill s={s} />
              <span className="text-[10px] text-gray-400">{f.timelineMonths} mo</span>
            </div>
          </div>
          <div className="text-right flex-shrink-0">
            <p className={`text-sm font-bold ${f.profit >= 0 ? "text-emerald-600" : "text-red-500"}`}>
              {formatCurrency(f.profit)}
            </p>
            <p className="text-[10px] text-gray-400">
              {s.exit === "hold" ? `equity · ${((f.cashOnCash ?? 0) >= 999) ? "∞" : `${f.cashOnCash ?? 0}%`} CoC` : (f.irr != null ? `${f.irr}% IRR` : `${f.roi}% ROI`)}
            </p>
          </div>
          {open ? <ChevronUp size={16} className="text-gray-300 flex-shrink-0" /> : <ChevronDown size={16} className="text-gray-300 flex-shrink-0" />}
        </div>
      </button>
      {onPromote && (
        <div className="px-4 pb-2 -mt-1">
          <button
            onClick={(e) => { e.stopPropagation(); onPromote(); }}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
          >
            <ArrowUpToLine size={11} /> Make this my plan
          </button>
        </div>
      )}
      {open && <ScenarioDetail s={s} />}
    </div>
  );
}

/** Compact numeric field for the quick-tweak bar. Commits on blur/Enter. */
function TweakField({
  label, unit, value, placeholder, onCommit, width = "w-full",
}: {
  label: string;
  unit?: string;
  value: number | undefined;
  placeholder?: string;
  onCommit: (v: number | undefined) => void;
  width?: string;
}) {
  const [text, setText] = useState(value != null ? String(value) : "");
  // Keep in sync when parent resets the value (e.g. tier change updates cost/sqft).
  useEffect(() => { setText(value != null ? String(value) : ""); }, [value]);
  const commit = () => {
    const v = parseFloat(text);
    onCommit(Number.isFinite(v) && v > 0 ? v : undefined);
  };
  return (
    <label className="block">
      <span className="text-[9px] uppercase tracking-wide text-gray-400 dark:text-gray-500 font-semibold block mb-0.5">
        {label}
      </span>
      <div className="flex items-center gap-1">
        <input
          type="number"
          inputMode="decimal"
          value={text}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className={`${width} text-xs font-semibold px-2 py-1.5 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-white placeholder-gray-300 dark:placeholder-gray-600 focus:outline-none focus:ring-2 focus:ring-emerald-500`}
        />
        {unit && <span className="text-[10px] text-gray-400 flex-shrink-0">{unit}</span>}
      </div>
    </label>
  );
}

const BINDING_TEXT: Record<string, string> = {
  code: "the zoning limits",
  shape: "the lot's shape",
  pipes: "the city utility mains crossing the lot",
  shape_pipes: "the lot's shape and the city utility mains crossing it",
  market: "what homes nearby support",
  pinned: "the size you typed",
};

/**
 * "How solid is this?" — the confidence score with its reasons, the weakest
 * input called out, and which limit set the house size. Sits next to the
 * profit so the caveats are read with the number, not three screens later.
 */
function DealChecks({
  s, codeCapSqft, site, siteChecking, zoningResearching,
}: {
  s: ScenarioResult;
  codeCapSqft: number | null;
  site: SiteCapacity | null;
  siteChecking?: boolean;
  zoningResearching?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const weakest = s.confidenceDrivers[0] ?? null;
  const rest = s.confidenceDrivers.slice(1);
  const tone =
    s.confidenceLabel === "High" ? "bg-emerald-500" : s.confidenceLabel === "Medium" ? "bg-amber-500" : "bg-red-500";
  const newHouse = s.form === "sfr" && s.lots === 1;
  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm font-semibold text-gray-900 dark:text-white">How solid is this?</p>
        <p className="text-xs font-semibold text-gray-700 dark:text-gray-200">
          {s.confidenceLabel} confidence · {s.confidence}/100
        </p>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-slate-700" role="img" aria-label={`Confidence ${s.confidence} out of 100`}>
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${s.confidence}%` }} />
      </div>

      {weakest ? (
        <div className="mt-3 rounded-xl bg-amber-50 px-3 py-2.5 dark:bg-amber-900/20">
          <p className="text-[11px] font-bold uppercase tracking-wide text-amber-800 dark:text-amber-300">Weakest input</p>
          <p className="mt-0.5 text-sm leading-snug text-amber-950 dark:text-amber-100">{weakest.label}.</p>
          {weakest.kind === "price" && s.priceSwing10 ? (
            <p className="mt-1 text-xs leading-snug text-amber-900/90 dark:text-amber-200/90">
              A 10% lower sale price takes about {formatCurrency(s.priceSwing10)} off the profit. Type your own $/sqft in Assumptions to firm this up.
            </p>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 text-xs text-gray-600 dark:text-gray-300">Nothing is holding this back: the price, zoning and site inputs are all well supported.</p>
      )}

      {newHouse && s.sizeBinding && (
        <p className="mt-3 text-xs leading-relaxed text-gray-700 dark:text-gray-300">
          <span className="font-semibold text-gray-900 dark:text-white">House size {s.totalBuildSqft.toLocaleString()} sqft</span>, set by {BINDING_TEXT[s.sizeBinding]}.
          {s.sizeBinding !== "code" && codeCapSqft ? <> The code would allow {codeCapSqft.toLocaleString()}.</> : null}
          {s.sizeBinding === "pinned" && site && s.totalBuildSqft > site.fitSqft * 1.03 ? <> A simple plan fits about {site.fitSqft.toLocaleString()} on this lot.</> : null}
        </p>
      )}
      {(siteChecking || zoningResearching) && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-blue-700 dark:text-blue-300">
          <Loader2 size={12} className="animate-spin" />
          {zoningResearching ? "Reading the city's zoning code. The numbers will update." : "Checking the lot's shape, slope and utilities. The size may change."}
        </p>
      )}

      {rest.length > 0 && (
        <>
          <button
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className="mt-3 flex w-full items-center justify-between rounded-lg py-1.5 text-left text-xs font-semibold text-gray-700 dark:text-gray-200"
          >
            {rest.length} more thing{rest.length > 1 ? "s" : ""} lowering confidence
            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {open && (
            <ul className="mt-1 space-y-1.5">
              {rest.map((d) => (
                <li key={d.label} className="flex items-start justify-between gap-3 text-xs leading-snug text-gray-700 dark:text-gray-300">
                  <span>{d.label}</span>
                  <span className="shrink-0 tabular-nums text-gray-500 dark:text-gray-400">−{d.points}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

const LIMIT_SOURCE_LABEL: Record<string, string> = {
  verified: "verified by hand against the code",
  researched: "read from the city's code, not hand-verified",
  estimated: "estimate from LandMath's built-in table",
  registry: "from LandMath's built-in table",
};

export default function ScenarioBoard({
  property, tier, costPerSqft, financing,
  onCostPerSqftChange, onFinancingChange, onBestChange, onOverridesChange,
  moreAssumptions, initialPlanId, initialOverrides, onPlanIdChange, planSaved, onVisualize,
  zoning, zoningResearching, site, siteChecking, renderLayout, onOpenSite,
}: {
  /** Opens the Site section (plan, outline, utility mains). */
  onOpenSite?: () => void;
  /** What the site plan fits on the real lot; sizes the single-house scenarios. */
  site?: SiteCapacity | null;
  /** True while the lot's outline, slope and utilities are still being looked up. */
  siteChecking?: boolean;
  /** Lay the board's parts out yourself (the property page's summary rail and tabs).
   *  Without it the parts stack in one column. */
  renderLayout?: (parts: { verdict: React.ReactNode; checks: React.ReactNode; numbers: React.ReactNode; assumptions: React.ReactNode; plays: React.ReactNode }) => React.ReactNode;
  /** Researched zoning for this district; sizes every scenario by the city's real limits. */
  zoning?: ZoningRecord | null;
  /** True while this district's code is being read for the first time. */
  zoningResearching?: boolean;
  /** Opens the concept-rendering studio for this property (button in the verdict card). */
  onVisualize?: () => void;
  property: PropertyData;
  tier: QualityTier;
  costPerSqft: number;
  financing: FinancingConfig;
  onCostPerSqftChange?: (v: number) => void;
  onFinancingChange?: (f: FinancingConfig) => void;
  onBestChange?: (best: ScenarioResult | null) => void;
  /** Fires when the user pins/unpins quick-tweak overrides, so the page can
   *  keep the legacy engine (workbench, share, lender report) in sync. */
  onOverridesChange?: (o: OptimizerOverrides) => void;
  /** Less-used inputs (quality tier, loan types, points, LTC, HOA, tax)
   *  rendered behind "More assumptions" inside the same panel. */
  moreAssumptions?: React.ReactNode;
  /** Remembered plan for this address — seeds the board's state on mount.
   *  (Remount with a new `key` to re-seed.) */
  initialPlanId?: string | null;
  initialOverrides?: OptimizerOverrides;
  /** Fires when the user marks / unmarks a scenario as their plan. */
  onPlanIdChange?: (id: string | null) => void;
  /** True once the page has stored this plan for the address. */
  planSaved?: boolean;
}) {
  const [exitFilter, setExitFilter] = useState<"all" | ScenarioExit>("all");
  const [showLongShots, setShowLongShots] = useState(false);
  const [showAllScenarios, setShowAllScenarios] = useState(false);
  const [bestOpen, setBestOpen] = useState(true); // winner arrives expanded
  const [tweaksOpen, setTweaksOpen] = useState(true); // prominent, open by default
  const [moreOpen, setMoreOpen] = useState(false);
  // User-pinned assumptions (quick-tweak bar)
  const [sellPpsfOverride, setSellPpsfOverride] = useState<number | undefined>(initialOverrides?.sellPricePerSqft);
  const [buildSqftOverride, setBuildSqftOverride] = useState<number | undefined>(initialOverrides?.sfrBuildSqft);
  const [timelineOverride, setTimelineOverride] = useState<number | undefined>(initialOverrides?.timelineMonths);

  const defaultPpsf = useMemo(
    () => getDefaultSellPricePerSqft(property, tier, "fresh_build").value,
    [property, tier],
  );

  const overrides: OptimizerOverrides = useMemo(
    () => ({
      sellPricePerSqft: sellPpsfOverride,
      sfrBuildSqft: buildSqftOverride,
      timelineMonths: timelineOverride,
    }),
    [sellPpsfOverride, buildSqftOverride, timelineOverride],
  );

  const report = useMemo(
    () => optimizeProperty(property, tier, costPerSqft, financing, overrides, zoning, site),
    [property, tier, costPerSqft, financing, overrides, zoning, site],
  );

  // User-promoted scenario: LandMath still sorts by its recommendation, but
  // the user can pin the plan THEY intend to execute into the hero spot.
  const [promotedId, setPromotedId] = useState<string | null>(initialPlanId ?? null);
  // Look the plan up in the FULL evaluated set — a remembered plan must be
  // found even when re-pricing drops it out of the visible top lists.
  const promoted = useMemo(
    () => (promotedId ? report.all.find((s) => s.id === promotedId) ?? null : null),
    [promotedId, report],
  );
  const { best, passedOver } = report;
  // The hero = the user's plan when set (ids are stable across re-pricing,
  // so it survives quick-tweak changes), else LandMath's recommendation.
  const hero = promoted ?? best;
  const heroIsUserPick = promoted != null;
  const planMatchesPick = promoted != null && promoted.id === best?.id;
  useEffect(() => { onPlanIdChange?.(promotedId); }, [promotedId, onPlanIdChange]);

  // Surface the hero (what the user is actually planning) to the page —
  // the share flow describes THIS scenario.
  useEffect(() => { onBestChange?.(hero); }, [hero, onBestChange]);
  useEffect(() => { onOverridesChange?.(overrides); }, [overrides, onOverridesChange]);

  const filtered = useMemo(
    () => report.scenarios.filter((s) => exitFilter === "all" || s.exit === exitFilter),
    [report.scenarios, exitFilter],
  );

  const env = report.envelopeSummary;

  // What the site costs: the single new house as the lot really holds it,
  // against the same house at the full zoning allowance. Shown whenever the
  // lot's shape or utility mains are what limit the size.
  const siteGap = useMemo(() => {
    if (!site) return null;
    const one = (r: typeof report) => r.all.find((x) => x.form === "sfr" && x.lots === 1 && x.exit === "sell") ?? null;
    const fitted = one(report);
    if (!fitted || !(fitted.sizeBinding === "shape" || fitted.sizeBinding === "pipes" || fitted.sizeBinding === "shape_pipes")) return null;
    const full = one(optimizeProperty(property, tier, costPerSqft, financing, overrides, zoning, null));
    if (!full || full.totalBuildSqft <= fitted.totalBuildSqft) return null;
    return { fitted, full };
  }, [report, site, property, tier, costPerSqft, financing, overrides, zoning]);

  // The hero is expanded up top — the ranked list shows the OTHER top 3,
  // with the rest behind a "show all" toggle. When the user has promoted a
  // scenario, LandMath's own pick shows in the list with a badge.
  const others = useMemo(
    () => filtered.filter((s) => s.id !== hero?.id),
    [filtered, hero],
  );
  const visibleOthers = showAllScenarios ? others : others.slice(0, 3);
  const hiddenCount = others.length - 3;
  const tweaksActive = sellPpsfOverride != null || buildSqftOverride != null || timelineOverride != null;

  const split = Boolean(renderLayout);

  const verdictPart = (
    <>
      {/* ── Verdict hero — LandMath's pick, or the user's promoted plan ──── */}
      {hero ? (
        <div className={`rounded-3xl overflow-hidden text-white shadow-lg bg-gradient-to-br ${
          heroIsUserPick
            ? "from-indigo-600 via-indigo-700 to-violet-800"
            : "from-emerald-600 via-emerald-700 to-teal-800"
        }`}>
          <div className="px-5 pt-5 pb-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                {heroIsUserPick ? (
                  <ArrowUpToLine size={14} className="text-amber-300" />
                ) : (
                  <Trophy size={14} className="text-amber-300" />
                )}
                <p className="text-[10px] font-bold uppercase tracking-widest text-white/80">
                  {heroIsUserPick ? "Your plan" : "Best play for this land"}
                </p>
                {heroIsUserPick && planSaved && (
                  <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold text-white/80 bg-white/15 px-1.5 py-0.5 rounded-full">
                    <BookmarkCheck size={9} /> Saved for this address
                  </span>
                )}
              </div>
              {heroIsUserPick ? (
                <button
                  onClick={() => setPromotedId(null)}
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-white/85 hover:text-white bg-white/15 px-2 py-1 rounded-full"
                >
                  <Undo2 size={10} /> {planMatchesPick ? "Unpin plan" : "Back to LandMath\u2019s pick"}
                </button>
              ) : (
                <button
                  onClick={() => setPromotedId(hero.id)}
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-white/90 hover:text-white bg-white/15 px-2 py-1 rounded-full"
                >
                  <ArrowUpToLine size={10} /> Make this my plan
                </button>
              )}
            </div>
            {heroIsUserPick && (
              <p className="text-[10px] text-white/70 -mt-1 mb-1.5">
                {planMatchesPick
                  ? "Also LandMath\u2019s top pick."
                  : best
                  ? `LandMath\u2019s pick is ${best.shortLabel} at ${formatCurrency(best.financials.profit)} — shown below.`
                  : "LandMath\u2019s own verdict is to pass at this price."}
              </p>
            )}
            <h2 className="text-lg font-bold leading-snug mb-1">{hero.label}</h2>
            <p className="text-3xl font-extrabold tracking-tight">
              {formatCurrency(hero.financials.profit)}
              <span className="text-sm font-semibold text-white/75 ml-2">
                {hero.exit === "hold" ? "equity created" : "projected profit"}
              </span>
            </p>
            <div className="flex gap-2 mt-3 overflow-x-auto scrollbar-hide">
              {hero.exit === "sell" && hero.financials.irr != null ? (
                <MetricChip label="IRR" value={`${hero.financials.irr}%/yr`} />
              ) : (
                <MetricChip label="ROI" value={`${hero.financials.roi}%`} />
              )}
              {hero.exit === "sell" && hero.financials.afterTaxProfit != null && (
                <MetricChip label="After tax" value={formatCurrency(hero.financials.afterTaxProfit)} />
              )}
              <MetricChip label="Timeline" value={`${hero.financials.timelineMonths} mo`} />
              <MetricChip label="Cash needed" value={formatCurrency(hero.financials.totalCashInvested)} />
              {hero.exit === "hold" && (
                <MetricChip label="Cash flow" value={`${formatCurrency(hero.financials.annualCashFlow ?? 0)}/yr`} />
              )}
            </div>
            <div className="flex items-center gap-1.5 mt-3 flex-wrap">
              <ConfidencePill s={hero} />
              <FeasBadge s={hero} />
              <FitPill s={hero} />
              <span className="text-[11px] text-white/80">
                {hero.totalUnits} unit{hero.totalUnits > 1 ? "s" : ""} · {hero.totalBuildSqft.toLocaleString()} sqft new
              </span>
            </div>
            <p className="text-[11px] text-white/85 mt-2 leading-relaxed flex gap-1.5">
              <MapPin size={11} className="flex-shrink-0 mt-0.5" /> <span>{hero.fit.summary}</span>
            </p>
            {onVisualize && (
              <button
                onClick={onVisualize}
                className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-gray-900 shadow-sm hover:bg-gray-100"
              >
                <Sparkles size={13} /> See what it could look like
              </button>
            )}
          </div>
          {!split && (
          <button
            onClick={() => setBestOpen(!bestOpen)}
            className="w-full px-5 py-2.5 bg-black/15 text-left flex items-center justify-between text-xs font-semibold text-white/90"
          >
            {heroIsUserPick ? "Full numbers for your plan" : "Why this wins + full numbers"}
            {bestOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          )}
          {!split && bestOpen && (
            <div className="bg-white dark:bg-slate-800 text-gray-900 dark:text-white">
              <ScenarioDetail s={hero} />
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-3xl bg-gradient-to-br from-gray-600 to-gray-800 text-white px-5 py-5 shadow-lg">
          <div className="flex items-center gap-2 mb-1">
            <AlertTriangle size={14} className="text-amber-300" />
            <p className="text-[10px] font-bold uppercase tracking-widest text-gray-200">Verdict</p>
          </div>
          <h2 className="text-lg font-bold">Pass at this price</h2>
          <p className="text-xs text-gray-300 mt-1 leading-relaxed">
            {passedOver
              ? "Nothing that fits this neighborhood pencils at the current ask. The only scenarios that do are out of character for the area (see below)."
              : `None of the ${report.all.length} legal development scenarios pencil at the current ask.`}
            {" "}Try lowering the acquisition price (tap the Ask chip above) to find your maximum viable offer.
          </p>
        </div>
      )}

      {/* ── What the site costs ───────────────────────────────────────────── */}
      {siteGap && (
        <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800/50 dark:bg-amber-900/20">
          <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">The lot itself limits this deal</p>
          <p className="mt-1 text-xs leading-relaxed text-amber-900 dark:text-amber-100">
            One new house is held to <strong>{siteGap.fitted.totalBuildSqft.toLocaleString()} sqft</strong> by {BINDING_TEXT[siteGap.fitted.sizeBinding ?? "shape"]}:{" "}
            <strong>{formatCurrency(siteGap.fitted.financials.profit)}</strong>. At the {siteGap.full.totalBuildSqft.toLocaleString()} sqft the zoning allows it
            would be <strong>{formatCurrency(siteGap.full.financials.profit)}</strong>.
          </p>
          <p className="mt-1 text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
            That is the best of the designs tested{site?.label ? <>: {site.label}</> : null}. If your architect can fit more, type a build size in Assumptions and the verdict re-prices.
          </p>
          {onOpenSite && (
            <button onClick={onOpenSite} className="mt-2 inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-amber-900 underline underline-offset-2 dark:text-amber-200">
              <MapPin size={12} /> See the site plan
            </button>
          )}
        </div>
      )}

      {/* ── What the neighborhood-fit rule passed over ────────────────────
          Shown only while LandMath's own pick is the hero: the scenario
          that earns more on paper but has no precedent nearby. */}
      {passedOver && !heroIsUserPick && (
        <div className="mt-3 rounded-2xl border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-900/20 px-4 py-3">
          <p className="text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
            <strong>Higher on paper, but out of character:</strong> {passedOver.label} shows{" "}
            {formatCurrency(passedOver.financials.profit)}
            {best ? ` vs ${formatCurrency(best.financials.profit)} for the pick above` : ""}. {passedOver.fit.summary}
          </p>
          <button
            onClick={() => { setPromotedId(passedOver.id); setBestOpen(true); }}
            className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:underline"
          >
            <ArrowUpToLine size={11} /> I know this market — make it my plan
          </button>
        </div>
      )}

    </>
  );

  const checksPart = hero ? (
    <DealChecks s={hero} codeCapSqft={env.maxBuildSqft} site={env.site} siteChecking={siteChecking} zoningResearching={zoningResearching} />
  ) : null;

  const numbersPart = hero ? (
    <div className="rounded-2xl border border-gray-100 bg-white dark:border-slate-700 dark:bg-slate-800 overflow-hidden">
      <p className="px-4 pt-3 text-sm font-semibold text-gray-900 dark:text-white">
        {heroIsUserPick ? "Full numbers for your plan" : "Why this wins, and the full numbers"}
      </p>
      <ScenarioDetail s={hero} />
    </div>
  ) : null;

  const assumptionsPart = (
    <>
      {/* ── Assumptions — the ONE place for every input ────────────────────
          Prominent, directly under the verdict: the numbers investors argue
          about most up top; everything else behind "More assumptions".
          Change anything and the verdict + every scenario re-price live. */}
      <div className="mt-3 rounded-2xl overflow-hidden border-2 border-emerald-200 dark:border-emerald-800/60 bg-white dark:bg-slate-800 shadow-sm">
        <button
          onClick={() => setTweaksOpen(!tweaksOpen)}
          className="w-full flex items-center justify-between px-4 py-3 bg-gradient-to-r from-emerald-50 to-teal-50 dark:from-emerald-900/30 dark:to-teal-900/30 text-sm font-bold text-emerald-800 dark:text-emerald-300"
        >
          <span className="flex items-center gap-2">
            <SlidersHorizontal size={15} />
            Assumptions
            <span className="font-medium text-emerald-600/80 dark:text-emerald-400/80 text-xs hidden sm:inline">
              — size, price, cost, timeline, financing
            </span>
            {tweaksActive && (
              <span className="px-1.5 py-0.5 rounded-full bg-emerald-600 text-white text-[9px] font-bold">
                pinned
              </span>
            )}
          </span>
          {tweaksOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        {tweaksOpen && (
          <div className="p-3.5">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <TweakField
                label="Build sqft"
                unit="sqft"
                value={buildSqftOverride}
                placeholder={best ? String(best.totalBuildSqft) : "auto"}
                onCommit={setBuildSqftOverride}
              />
              <TweakField
                label="Sell price"
                unit="$/sqft"
                value={sellPpsfOverride}
                placeholder={String(defaultPpsf)}
                onCommit={setSellPpsfOverride}
              />
              <TweakField
                label="Build cost"
                unit="$/sqft"
                value={costPerSqft}
                onCommit={(v) => v != null && onCostPerSqftChange?.(v)}
              />
              <TweakField
                label="Total timeline"
                unit="mo"
                value={timelineOverride}
                placeholder={best ? String(best.financials.timelineMonths) : "auto"}
                onCommit={setTimelineOverride}
              />
              <TweakField
                label="Down payment"
                unit="%"
                value={financing.downPaymentPct}
                onCommit={(v) => v != null && onFinancingChange?.({ ...financing, downPaymentPct: Math.min(100, v) })}
              />
              <TweakField
                label="Purchase loan rate"
                unit="%/yr"
                value={financing.type === "cash" ? undefined : financing.interestRate}
                placeholder={financing.type === "cash" ? "all cash" : undefined}
                onCommit={(v) => v != null && financing.type !== "cash" && onFinancingChange?.({ ...financing, interestRate: v })}
              />
              <TweakField
                label="Construction loan rate"
                unit="%/yr"
                value={(financing.constructionFinancing ?? "hard_money") === "cash" ? undefined : financing.constructionRate ?? 10}
                placeholder={(financing.constructionFinancing ?? "hard_money") === "cash" ? "all cash" : undefined}
                onCommit={(v) =>
                  v != null && (financing.constructionFinancing ?? "hard_money") !== "cash" &&
                  onFinancingChange?.({ ...financing, constructionFinancing: "custom", constructionRate: v })
                }
              />
            </div>
            <div className="flex items-center justify-between mt-2.5">
              <p className="text-[10px] text-gray-400 leading-relaxed">
                Build sqft & sell price apply to SFR scenarios (capped by zoning); timeline pins every scenario&apos;s total (phases scale). Blank = auto. The verdict re-prices live.
              </p>
              {tweaksActive && (
                <button
                  onClick={() => { setSellPpsfOverride(undefined); setBuildSqftOverride(undefined); setTimelineOverride(undefined); }}
                  className="text-[10px] font-semibold text-emerald-600 hover:underline flex-shrink-0 ml-3"
                >
                  Reset
                </button>
              )}
            </div>
            {moreAssumptions && (
              <div className="mt-3 pt-3 border-t border-gray-100 dark:border-slate-700">
                <button
                  onClick={() => setMoreOpen(!moreOpen)}
                  className="w-full flex items-center justify-between text-xs font-semibold text-gray-600 dark:text-gray-300"
                >
                  <span>More assumptions <span className="font-normal text-gray-400">— quality, loan types &amp; points, HOA, tax</span></span>
                  {moreOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {moreOpen && <div className="mt-3">{moreAssumptions}</div>}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Zoning envelope summary ──────────────────────────────────────── */}
      <div className="mt-3 px-1 flex items-start gap-2">
        <Scale size={12} className="text-gray-400 flex-shrink-0 mt-0.5" />
        <p className="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">
          <strong className="text-gray-700 dark:text-gray-300">{env.zoningCode}</strong>
          {env.codeSection ? <> · {env.codeSection}</> : <> · not in registry (generic parsing)</>}
          {env.minLotSqft ? <> · min lot {env.minLotSqft.toLocaleString()} sqft</> : null}
          {" "}· up to <strong>{env.maxLots} lot{env.maxLots > 1 ? "s" : ""}</strong>, <strong>{env.maxUnitsPerLot} units/lot</strong>, <strong>{env.maxAdusPerLot} ADUs</strong>
          {env.verified === "unverified" && <span className="text-orange-500 font-semibold"> · UNVERIFIED zone data</span>}
          {env.limits.source !== "assumed" && (env.limits.far || env.limits.coveragePct || env.limits.heightFt) ? (
            <>
              <br />
              Size limits used in the numbers:
              {env.limits.far ? <> floor-area ratio <strong>{env.limits.far}</strong>{env.maxBuildSqft ? <> (about {env.maxBuildSqft.toLocaleString()} sqft on this lot)</> : null}</> : null}
              {env.limits.coveragePct ? <>{env.limits.far ? "," : ""} lot coverage <strong>{env.limits.coveragePct}%</strong></> : null}
              {env.limits.heightFt ? <>, height <strong>{env.limits.heightFt} ft</strong></> : null}
              {" "}· {LIMIT_SOURCE_LABEL[env.limits.source]}
            </>
          ) : (
            <>
              <br />
              {zoningResearching
                ? "Reading this city's zoning code for the real size limits. The numbers will update when it finishes (about a minute)."
                : "Size limits are a generic assumption (floor-area ratio 0.5, 40% coverage), not this city's code."}
            </>
          )}
          {zoningResearching && env.limits.source !== "assumed" ? " · re-reading the code now" : null}
        </p>
      </div>

    </>
  );

  const playsPart = (
    <>
      {/* ── Exit filter ──────────────────────────────────────────────────── */}
      {report.scenarios.length > 0 && (
        <div className="flex gap-1 bg-gray-100 dark:bg-slate-700 p-1 rounded-xl mt-4 mb-3">
          {([
            { key: "all", label: "All exits", icon: TrendingUp },
            { key: "sell", label: "Build & sell", icon: CircleDollarSign },
            { key: "hold", label: "Hold & rent", icon: Clock },
          ] as const).map(({ key, label }) => (
            <button key={key} onClick={() => setExitFilter(key)}
              className={`flex-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-all ${
                exitFilter === key
                  ? "bg-white dark:bg-slate-600 text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-500 hover:text-gray-700"
              }`}>
              {label}
            </button>
          ))}
        </div>
      )}

      {/* ── Runner-up scenarios: next 3 best, rest behind "show all" ─────── */}
      {others.length > 0 && (
        <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 dark:text-gray-500 px-1 mb-2">
          Next best plays
        </p>
      )}
      <div className="space-y-2">
        {visibleOthers.map((s, i) => (
          <ScenarioCard
            key={s.id}
            s={s}
            rank={i + 2}
            isRecommended={heroIsUserPick && s.id === best?.id}
            onPromote={() => { setPromotedId(s.id); setBestOpen(true); }}
          />
        ))}
        {filtered.length === 0 && report.scenarios.length > 0 && (
          <p className="text-xs text-gray-400 text-center py-3">No {exitFilter === "hold" ? "hold" : "sell"} scenarios at medium+ confidence.</p>
        )}
      </div>
      {hiddenCount > 0 && (
        <button
          onClick={() => setShowAllScenarios(!showAllScenarios)}
          className="mt-2 w-full flex items-center justify-center gap-1.5 px-4 py-2.5 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-2xl text-xs font-medium text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-slate-700/40"
        >
          {showAllScenarios ? (
            <>Show top 3 only <ChevronUp size={14} /></>
          ) : (
            <>Show {hiddenCount} more scenario{hiddenCount > 1 ? "s" : ""} <ChevronDown size={14} /></>
          )}
        </button>
      )}

      {/* ── Long shots (low confidence) ──────────────────────────────────── */}
      {report.longShots.length > 0 && (
        <div className="mt-3">
          <button onClick={() => setShowLongShots(!showLongShots)}
            className="w-full flex items-center justify-between px-4 py-2.5 bg-gray-50 dark:bg-slate-800/60 border border-dashed border-gray-200 dark:border-slate-700 rounded-2xl text-xs font-medium text-gray-500">
            <span>{report.longShots.length} low-confidence idea{report.longShots.length > 1 ? "s" : ""} (verify before pursuing)</span>
            {showLongShots ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {showLongShots && (
            <div className="space-y-2 mt-2">
              {report.longShots.map((s, i) => (
                <ScenarioCard
                  key={s.id}
                  s={s}
                  rank={report.scenarios.length + i + 1}
                  onPromote={() => { setPromotedId(s.id); setBestOpen(true); }}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );

  if (renderLayout) {
    return <>{renderLayout({ verdict: verdictPart, checks: checksPart, numbers: numbersPart, assumptions: assumptionsPart, plays: playsPart })}</>;
  }
  return (
    <section className="mb-6">
      {verdictPart}
      {checksPart && <div className="mt-3">{checksPart}</div>}
      {assumptionsPart}
      {playsPart}
    </section>
  );
}

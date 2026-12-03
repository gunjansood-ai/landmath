"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import React from "react";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  Scissors,
  Home,
  Wrench,
  XCircle,
  Share2,
  CheckCircle2,
  AlertTriangle,
  Ban,
  TrendingUp,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  ShieldCheck,
  Info,
  AlertOctagon,
  Rows3,
  Star,
  RefreshCw,
  Pencil,
  Check,
  Loader2,
  Users,
  Sparkles,
} from "lucide-react";
import Navigation from "@/components/Navigation";
import PermitRadar from "@/components/PermitRadar";
import LenderReport from "@/components/LenderReport";
import DownloadReportButton from "@/components/DownloadReportButton";
import FeasibilityReasoningModal from "@/components/FeasibilityReasoningModal";
import ScenarioBoard from "@/components/ScenarioBoard";
import ZoningRulesCard from "@/components/ZoningRulesCard";
import { useZoning } from "@/lib/research/useZoning";
import SitePanel from "@/components/SitePanel";
import ConceptRenderings, { type DesignSummary } from "@/components/ConceptRenderings";
import type { SiteCapacity } from "@/lib/optimizer";
import type { RenderMeta } from "@/lib/render/types";
import { resolveForLot } from "@/lib/research/resolve";

/** The property page's sections. */
type PageTab = "numbers" | "site" | "design" | "research";
const TABS_ID = "property-tabs";
import type { OptimizerOverrides, ScenarioResult } from "@/lib/optimizer";
import { loadProperty, geoFromAddress } from "@/lib/load-property";
import { buildShareUrl, decodeShare, SHARE_PARAM, type SharePayload } from "@/lib/share-link";
import {
  useStore,
  Strategy,
  QualityTier,
  FinancingConfig,
  PropertyData,
  AnalysisResult,
  TownhomeInputs,
  MultiFamilyInputs,
  MFExitType,
  DEFAULT_TOWNHOME_INPUTS,
  DEFAULT_MF_INPUTS,
  planKeyFor,
  type PlanState,
  type Settings,
} from "@/store/useStore";
import {
  analyzeAllStrategies,
  formatCurrency,
  formatPercent,
  STRATEGIES,
  QUALITY_TIERS,
  getDefaultSellPricePerSqft,
  StrategyOverrides,
  calculateTownhomeAnalysis,
  calculateMultiFamilyAnalysis,
  getMarketRentDefaults,
} from "@/lib/calculations";
import type { TypologyBucket, Comp } from "@/lib/buildability";

// ─── Icons ───────────────────────────────────────────────────────────────────

const strategyIcons: Record<Strategy, React.ReactNode> = {
  fresh_build: <Building2 size={18} />,
  split_build: <Scissors size={18} />,
  main_adu: <Home size={18} />,
  flip_fix: <Wrench size={18} />,
  townhome: <Rows3 size={18} />,
  multifamily: <Building2 size={18} />,
  pass: <XCircle size={18} />,
};

const STRATEGY_ORDER: Strategy[] = [
  "fresh_build",
  "split_build",
  "main_adu",
  "flip_fix",
  "townhome",
  "multifamily",
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

// feasibilityBadge replaced by FeasibilityReasoningModal component

function confidenceChip(score?: number, label?: string) {
  if (typeof score !== "number") return null;
  const tone =
    score >= 85
      ? "bg-green-50 text-green-700 border-green-200"
      : score >= 65
      ? "bg-blue-50 text-blue-700 border-blue-200"
      : score >= 40
      ? "bg-amber-50 text-amber-700 border-amber-200"
      : "bg-red-50 text-red-700 border-red-200";
  return (
    <span
      className={`inline-flex items-center gap-1 text-[10px] font-medium border ${tone} px-2 py-0.5 rounded-full`}
      title={`Confidence: ${score}/100`}
    >
      <ShieldCheck size={10} /> {label ?? "—"} · {score}
    </span>
  );
}

function caveatIcon(sev: "info" | "warning" | "block") {
  if (sev === "block") return <AlertOctagon size={12} className="text-red-500 flex-shrink-0 mt-0.5" />;
  if (sev === "warning") return <AlertTriangle size={12} className="text-amber-500 flex-shrink-0 mt-0.5" />;
  return <Info size={12} className="text-blue-500 flex-shrink-0 mt-0.5" />;
}

function caveatTone(sev: "info" | "warning" | "block") {
  if (sev === "block") return "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800/40 text-red-900 dark:text-red-300";
  if (sev === "warning") return "bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800/40 text-amber-900 dark:text-amber-300";
  return "bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800/40 text-blue-900 dark:text-blue-300";
}

function formatSaleDate(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short" });
}

const TYPOLOGY_LABELS: Record<TypologyBucket, string> = {
  sfr: "Single-family", sfr_with_adu: "SFR + ADU", duplex: "Duplex",
  triplex: "Triplex", fourplex: "Fourplex", five_plus: "5+ units",
  condo: "Condo", other: "Other",
};
const TYPOLOGY_COLORS: Record<TypologyBucket, string> = {
  sfr: "bg-green-500", sfr_with_adu: "bg-emerald-500", duplex: "bg-blue-500",
  triplex: "bg-indigo-500", fourplex: "bg-violet-500", five_plus: "bg-purple-500",
  condo: "bg-pink-500", other: "bg-gray-400",
};

// ─── Strategy-matched comparable sales helpers ───────────────────────────────

const COMP_STRATEGY_LABEL: Partial<Record<Strategy, string>> = {
  fresh_build:  "new-construction",
  split_build:  "new-construction",
  flip_fix:     "fix-and-flip",
  main_adu:     "ADU",
  townhome:     "townhome",
  multifamily:  "multi-family",
};

const STRATEGY_COMP_MIN = 3;   // minimum matched comps before we widen the radius

function isStrategyMatchedComp(c: Comp, strategy: Strategy): boolean {
  const currentYear = new Date().getFullYear();
  switch (strategy) {
    case "fresh_build":
    case "split_build":
      // New build sold after recent construction (yearBuilt ≥ saleYear − 10)
      return !!c.isNewConstructionAtSale;
    case "flip_fix":
      // True flip: bought and re-sold within 6–24 months
      if (c.buyHoldMonths !== undefined && c.buyHoldMonths >= 6 && c.buyHoldMonths <= 24)
        return true;
      // Proxy: older home (>15 yrs) sold recently — likely a renovation comp
      return !!(c.yearBuilt && c.yearBuilt < currentYear - 15);
    case "main_adu":
      return c.typology === "sfr_with_adu";
    case "townhome":
      return c.typology === "duplex" || !!c.principalUse?.toLowerCase().includes("townhome");
    case "multifamily":
      return (["duplex", "triplex", "fourplex", "five_plus"] as Comp["typology"][]).includes(
        c.typology
      );
    default:
      return false;
  }
}

// ─── Number input helper ──────────────────────────────────────────────────────

function NumInput({
  label,
  value,
  onChange,
  prefix,
  suffix,
  min = 0,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  prefix?: string;
  suffix?: string;
  min?: number;
  step?: number;
}) {
  const [local, setLocal] = useState(String(value));
  useEffect(() => { setLocal(String(value)); }, [value]);
  const commit = () => {
    const n = parseFloat(local.replace(/[^0-9.]/g, ""));
    if (!isNaN(n) && n >= min) onChange(n);
    else setLocal(String(value));
  };
  return (
    <div className="flex items-center justify-between py-2 border-b border-gray-100 dark:border-slate-700/60 last:border-0">
      <span className="text-xs text-gray-600 dark:text-gray-400">{label}</span>
      <div className="flex items-center gap-1">
        {prefix && <span className="text-[11px] text-gray-400">{prefix}</span>}
        <input
          type="number"
          inputMode="numeric"
          value={local}
          min={min}
          step={step}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          className="w-24 text-right px-2 py-1 text-xs font-semibold bg-gray-50 dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded-lg text-gray-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-green-500"
        />
        {suffix && <span className="text-[11px] text-gray-400">{suffix}</span>}
      </div>
    </div>
  );
}

// ─── Strategy Rail Pill ───────────────────────────────────────────────────────

function StrategyPill({
  strategy,
  analysis,
  isActive,
  isBest,
  onClick,
}: {
  strategy: Strategy;
  analysis: AnalysisResult | null;
  isActive: boolean;
  isBest: boolean;
  onClick: () => void;
}) {
  const feasible = analysis && analysis.feasibility !== "not_allowed";
  const metric = analysis
    ? analysis.exitType === "rent"
      ? `${analysis.capRate?.toFixed(1) ?? "—"}% cap`
      : analysis.profit > 0
      ? `+${formatPercent(analysis.roi)}`
      : "—"
    : null;

  return (
    <button
      onClick={onClick}
      className={`flex-shrink-0 flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
        isActive
          ? "bg-gray-900 dark:bg-white text-white dark:text-gray-900 shadow-sm"
          : feasible
          ? "bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-gray-300 hover:border-gray-400"
          : "bg-gray-50 dark:bg-slate-800/50 border border-gray-100 dark:border-slate-700/50 text-gray-400 dark:text-gray-600"
      }`}
    >
      {isBest && !isActive && (
        <Star size={10} className="text-green-500 fill-green-500 flex-shrink-0" />
      )}
      <span className={`text-base leading-none ${isActive ? "" : feasible ? "" : "opacity-50"}`}>
        {strategy === "townhome" ? "🏘" : strategy === "multifamily" ? "🏢" : ""}
      </span>
      <span className="whitespace-nowrap">{STRATEGIES[strategy].label}</span>
      {metric && (
        <span
          className={`text-[10px] font-bold ${
            isActive
              ? "text-green-400 dark:text-green-500"
              : analysis?.profit && analysis.profit > 0
              ? "text-green-600"
              : "text-gray-400"
          }`}
        >
          {metric}
        </span>
      )}
    </button>
  );
}

// ─── Existing Strategy Detail Card ────────────────────────────────────────────

function ExistingStrategyDetail({
  analysis,
  isBest,
  override,
  onCommitOverride,
  onResetOverride,
  defaultSellPpsf,
  defaultSellSource,
  defaultSellHint,
  redfinUrl,
}: {
  analysis: AnalysisResult;
  isBest: boolean;
  override?: StrategyOverrides;
  onCommitOverride: (field: keyof StrategyOverrides, v: number | undefined) => void;
  onResetOverride: () => void;
  defaultSellPpsf: number;
  defaultSellSource: "neighborhood" | "wa_fallback";
  defaultSellHint: string;
  redfinUrl: string;
}) {
  const [localBuildSqft, setLocalBuildSqft] = useState(
    String(override?.buildSqft ?? analysis.buildSqft)
  );
  const [localSellPpsf, setLocalSellPpsf] = useState(
    String(override?.sellPricePerSqft ?? defaultSellPpsf)
  );
  // Three new editable financial fields. Local state holds the in-progress
  // input string; on blur/Enter we parse and commit (undefined = "use default").
  const [localSellingCosts, setLocalSellingCosts] = useState(
    String(override?.sellingCosts ?? analysis.sellingCosts)
  );
  const [localTimeline, setLocalTimeline] = useState(
    String(override?.timelineMonths ?? analysis.timelineMonths)
  );
  const [localHolding, setLocalHolding] = useState(
    String(override?.holdingCostMonthly ?? analysis.holdingCostMonthly)
  );

  const commitBuild = () => {
    const v = Math.round(Number(localBuildSqft));
    onCommitOverride("buildSqft", v > 0 ? v : undefined);
  };
  const commitSell = () => {
    const v = Math.round(Number(localSellPpsf));
    onCommitOverride("sellPricePerSqft", v > 0 ? v : undefined);
  };
  const commitSellingCosts = () => {
    const v = Math.round(Number(localSellingCosts));
    onCommitOverride("sellingCosts", v > 0 ? v : undefined);
  };
  const commitTimeline = () => {
    const v = Math.round(Number(localTimeline));
    onCommitOverride("timelineMonths", v > 0 ? v : undefined);
  };
  const commitHolding = () => {
    const v = Math.round(Number(localHolding));
    onCommitOverride("holdingCostMonthly", v > 0 ? v : undefined);
  };

  return (
    <div className={`bg-white dark:bg-slate-800 border-2 rounded-2xl overflow-hidden ${
      isBest ? "border-green-500 shadow-lg shadow-green-500/10" : "border-gray-200 dark:border-slate-600"
    }`}>
      <div className="p-5">
        {isBest && (
          <div className="inline-flex items-center gap-1 px-2 py-0.5 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400 text-[10px] font-bold uppercase tracking-wider rounded-full mb-3">
            <TrendingUp size={10} /> Best Option
          </div>
        )}

        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${
              isBest ? "bg-green-100 dark:bg-green-900/40 text-green-600" : "bg-gray-100 dark:bg-slate-700 text-gray-500"
            }`}>
              {strategyIcons[analysis.strategy]}
            </div>
            <div>
              <h3 className="font-bold text-gray-900 dark:text-white text-sm">
                {STRATEGIES[analysis.strategy].label}
              </h3>
              <p className="text-[11px] text-gray-500 dark:text-gray-400">
                {STRATEGIES[analysis.strategy].tagline}
              </p>
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <FeasibilityReasoningModal analysis={analysis} />
            {confidenceChip(analysis.confidence, analysis.confidenceLabel)}
          </div>
        </div>

        {/* Hero metrics */}
        <div className="grid grid-cols-3 gap-3 mb-4">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Profit</p>
            <p className={`text-xl font-bold ${analysis.profit > 0 ? "text-green-600" : "text-red-500"}`}>
              {formatCurrency(analysis.profit)}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">ROI</p>
            <p className={`text-xl font-bold ${analysis.roi > 15 ? "text-green-600" : analysis.roi > 0 ? "text-amber-600" : "text-red-500"}`}>
              {formatPercent(analysis.roi)}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Timeline</p>
            <p className="text-xl font-bold text-gray-900 dark:text-white">{analysis.timelineMonths}mo</p>
          </div>
        </div>

        {/* Caveats */}
        {analysis.caveats && analysis.caveats.length > 0 && (
          <div className="space-y-1.5 mb-4">
            {analysis.caveats.slice(0, 3).map((c, i) => (
              <div key={i} className={`flex items-start gap-2 text-[11px] leading-relaxed border rounded-lg px-2.5 py-1.5 ${caveatTone(c.severity)}`}>
                {caveatIcon(c.severity)}
                <span>{c.text}</span>
              </div>
            ))}
          </div>
        )}

        {/* Per-strategy overrides */}
        <div className="p-3 bg-gray-50 dark:bg-slate-700/50 rounded-xl space-y-2 mb-4">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="flex items-center gap-1.5">
              <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Build</label>
              <input
                type="number" inputMode="numeric"
                value={localBuildSqft}
                onChange={(e) => setLocalBuildSqft(e.target.value)}
                onBlur={commitBuild}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                className="w-20 px-2 py-1 text-xs bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded-lg text-gray-900 dark:text-white text-right"
              />
              <span className="text-[10px] text-gray-400">sqft</span>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Sell</label>
              <span className="text-[10px] text-gray-400">$</span>
              <input
                type="number" inputMode="numeric"
                value={localSellPpsf}
                onChange={(e) => setLocalSellPpsf(e.target.value)}
                onBlur={commitSell}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                className="w-20 px-2 py-1 text-xs bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded-lg text-gray-900 dark:text-white text-right"
              />
              <span className="text-[10px] text-gray-400">/sqft</span>
              <a href={redfinUrl} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-[10px] text-blue-500 hover:text-blue-700 underline">
                Redfin <ExternalLink size={9} />
              </a>
            </div>
            {(override?.buildSqft || override?.sellPricePerSqft) && (
              <button onClick={() => { onResetOverride(); setLocalBuildSqft(String(analysis.buildSqft)); setLocalSellPpsf(String(defaultSellPpsf)); }}
                className="text-[10px] text-gray-400 hover:text-red-500 underline ml-auto">
                Reset
              </button>
            )}
          </div>
          <p className="text-[10px] text-gray-400 leading-snug">
            Default sell: <span className="font-medium text-gray-600 dark:text-gray-400">${defaultSellPpsf}/sqft</span>{" "}
            <span className={defaultSellSource === "neighborhood" ? "text-emerald-600" : "text-amber-600"}>
              ({defaultSellHint})
            </span>
          </p>
        </div>

        {/* Timeline bar */}
        <div>
          <div className="flex h-2 rounded-full overflow-hidden bg-gray-100 dark:bg-slate-700">
            <div className="bg-amber-400 rounded-l-full"
              style={{ width: `${(analysis.permitMonths / Math.max(1, analysis.timelineMonths)) * 100}%` }}
              title={`Permit: ${analysis.permitMonths}mo`} />
            <div className="bg-blue-400"
              style={{ width: `${(analysis.buildMonths / Math.max(1, analysis.timelineMonths)) * 100}%` }}
              title={`Build: ${analysis.buildMonths}mo`} />
            <div className="bg-green-400 rounded-r-full"
              style={{ width: `${(analysis.sellMonths / Math.max(1, analysis.timelineMonths)) * 100}%` }}
              title={`Sell: ${analysis.sellMonths}mo`} />
          </div>
          <div className="flex justify-between mt-1 text-[10px] text-gray-400">
            <span>Permit ({analysis.permitMonths}mo)</span>
            <span>Build ({analysis.buildMonths}mo)</span>
            <span>Sell ({analysis.sellMonths}mo)</span>
          </div>
        </div>

        {/* Full breakdown — three rows are inline-editable.
            Click the value to set a manual override. Empty/zero = revert to model default. */}
        <div className="mt-4 pt-4 border-t border-gray-100 dark:border-slate-700 space-y-2 text-sm">
          <div className="flex justify-between text-xs">
            <span className="text-gray-500">Build Area</span>
            <span className="font-medium text-gray-900 dark:text-white">{analysis.buildSqft.toLocaleString()} sqft</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-500">Acquisition</span>
            <span className="font-medium text-gray-900 dark:text-white">{formatCurrency(analysis.acquisitionCost)}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-500">
              {analysis.strategy === "flip_fix" ? "Renovation" : "Construction"}
            </span>
            <span className="font-medium text-gray-900 dark:text-white">{formatCurrency(analysis.constructionCost)}</span>
          </div>
          {/* Itemized renovation breakdown — flip_fix only */}
          {analysis.strategy === "flip_fix" && analysis.flipRenovationBreakdown && (() => {
            const b = analysis.flipRenovationBreakdown;
            return (
              <div className="ml-3 space-y-1 border-l-2 border-gray-100 dark:border-slate-700 pl-3">
                <div className="flex justify-between text-[10px] text-gray-400">
                  <span>Flooring &amp; paint ({analysis.buildSqft.toLocaleString()} sqft)</span>
                  <span>{formatCurrency(b.flooringPaintCost)}</span>
                </div>
                {b.largeBaths > 0 && (
                  <div className="flex justify-between text-[10px] text-gray-400">
                    <span>{b.largeBaths} large bath{b.largeBaths !== 1 ? "s" : ""}</span>
                    <span>{formatCurrency(b.largeBathroomCost)}</span>
                  </div>
                )}
                {b.smallBaths > 0 && (
                  <div className="flex justify-between text-[10px] text-gray-400">
                    <span>{b.smallBaths} small bath{b.smallBaths !== 1 ? "s" : ""}</span>
                    <span>{formatCurrency(b.smallBathroomCost)}</span>
                  </div>
                )}
                <div className="flex justify-between text-[10px] text-gray-400">
                  <span>Kitchen</span>
                  <span>{formatCurrency(b.kitchenCost)}</span>
                </div>
                <div className="flex justify-between text-[10px] text-gray-400">
                  <span>Landscaping</span>
                  <span>{formatCurrency(b.landscapingCost)}</span>
                </div>
                <div className="flex justify-between text-[10px] text-gray-400 border-t border-gray-100 dark:border-slate-700 pt-1 mt-1">
                  <span>+ permit &amp; contingency (12%)</span>
                  <span>{formatCurrency(analysis.constructionCost - b.baseRenovationCost)}</span>
                </div>
              </div>
            );
          })()}

          {/* Timeline — editable months */}
          <div className="flex justify-between items-center text-xs group">
            <span className="text-gray-500 flex items-center gap-1.5">
              Timeline
              {override?.timelineMonths != null && (
                <button onClick={() => { onCommitOverride("timelineMonths", undefined); setLocalTimeline(String(analysis.timelineMonths)); }}
                  className="text-[9px] text-amber-600 hover:text-red-500 underline">reset</button>
              )}
            </span>
            <div className="flex items-center gap-1">
              <input
                type="number" inputMode="numeric"
                value={localTimeline}
                onChange={(e) => setLocalTimeline(e.target.value)}
                onBlur={commitTimeline}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                className="w-14 px-1.5 py-0.5 text-xs bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded text-gray-900 dark:text-white text-right font-medium hover:border-blue-400"
                title="Edit total timeline in months"
              />
              <span className="text-[10px] text-gray-400">mo</span>
            </div>
          </div>

          {/* Holding — editable monthly $, total computed */}
          <div className="flex justify-between items-center text-xs group">
            <span className="text-gray-500 flex items-center gap-1.5">
              Holding (${Math.round(analysis.holdingCostMonthly).toLocaleString()}/mo × {analysis.timelineMonths}mo)
              {override?.holdingCostMonthly != null && (
                <button onClick={() => { onCommitOverride("holdingCostMonthly", undefined); setLocalHolding(String(analysis.holdingCostMonthly)); }}
                  className="text-[9px] text-amber-600 hover:text-red-500 underline">reset</button>
              )}
            </span>
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-gray-400">$</span>
              <input
                type="number" inputMode="numeric"
                value={localHolding}
                onChange={(e) => setLocalHolding(e.target.value)}
                onBlur={commitHolding}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                className="w-20 px-1.5 py-0.5 text-xs bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded text-gray-900 dark:text-white text-right font-medium hover:border-blue-400"
                title="Edit monthly holding cost"
              />
              <span className="text-[10px] text-gray-400">/mo</span>
            </div>
          </div>

          {/* Selling Costs — editable flat $ */}
          <div className="flex justify-between items-center text-xs group">
            <span className="text-gray-500 flex items-center gap-1.5">
              Selling Costs
              {override?.sellingCosts != null && (
                <button onClick={() => { onCommitOverride("sellingCosts", undefined); setLocalSellingCosts(String(analysis.sellingCosts)); }}
                  className="text-[9px] text-amber-600 hover:text-red-500 underline">reset</button>
              )}
            </span>
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-gray-400">$</span>
              <input
                type="number" inputMode="numeric"
                value={localSellingCosts}
                onChange={(e) => setLocalSellingCosts(e.target.value)}
                onBlur={commitSellingCosts}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                className="w-24 px-1.5 py-0.5 text-xs bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded text-gray-900 dark:text-white text-right font-medium hover:border-blue-400"
                title="Edit total selling costs (commission + tax + concessions + staging)"
              />
            </div>
          </div>
          <div className="flex justify-between text-xs font-bold pt-2 border-t border-gray-100 dark:border-slate-700">
            <span className="text-gray-700 dark:text-gray-300">Total Cost</span>
            <span className="text-gray-900 dark:text-white">{formatCurrency(analysis.totalProjectCost)}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-500">Expected Sale</span>
            <span className="font-bold text-green-600">{formatCurrency(analysis.expectedSalePrice)}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-500">Annualized ROI</span>
            <span className="font-bold text-gray-900 dark:text-white">{formatPercent(analysis.annualizedRoi)}</span>
          </div>
          <div className="mt-2 p-3 bg-gray-50 dark:bg-slate-700 rounded-xl">
            <p className="text-xs text-gray-600 dark:text-gray-300">{analysis.recommendation}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Townhome Detail Card ─────────────────────────────────────────────────────

function TownhomeDetail({
  property,
  inputs,
  onInputChange,
  analysis,
  isBest,
}: {
  property: PropertyData;
  inputs: TownhomeInputs;
  onInputChange: (updates: Partial<TownhomeInputs>) => void;
  analysis: AnalysisResult;
  isBest: boolean;
}) {
  return (
    <div className={`bg-white dark:bg-slate-800 border-2 rounded-2xl overflow-hidden ${
      isBest ? "border-green-500 shadow-lg shadow-green-500/10" : "border-gray-200 dark:border-slate-600"
    }`}>
      <div className="p-5">
        {isBest && (
          <div className="inline-flex items-center gap-1 px-2 py-0.5 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400 text-[10px] font-bold uppercase tracking-wider rounded-full mb-3">
            <TrendingUp size={10} /> Best Option
          </div>
        )}

        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg ${isBest ? "bg-green-100 dark:bg-green-900/40" : "bg-gray-100 dark:bg-slate-700"}`}>
              🏘
            </div>
            <div>
              <h3 className="font-bold text-gray-900 dark:text-white text-sm">Townhome / Row House</h3>
              <p className="text-[11px] text-gray-500">Build {inputs.unitCount} attached units, sell each</p>
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <FeasibilityReasoningModal analysis={analysis} />
          </div>
        </div>

        {/* Hero metrics */}
        <div className="grid grid-cols-4 gap-2 mb-5">
          {[
            { label: "Profit", val: formatCurrency(analysis.profit), color: analysis.profit > 0 ? "text-green-600" : "text-red-500" },
            { label: "ROI", val: formatPercent(analysis.roi), color: analysis.roi > 15 ? "text-green-600" : analysis.roi > 0 ? "text-amber-600" : "text-red-500" },
            { label: "Per Unit", val: formatCurrency(analysis.profitPerUnit ?? 0), color: (analysis.profitPerUnit ?? 0) > 0 ? "text-green-600" : "text-red-500" },
            { label: "Timeline", val: `${analysis.timelineMonths}mo`, color: "text-gray-900 dark:text-white" },
          ].map(({ label, val, color }) => (
            <div key={label}>
              <p className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">{label}</p>
              <p className={`text-base font-bold ${color}`}>{val}</p>
            </div>
          ))}
        </div>

        {/* Inputs */}
        <div className="bg-gray-50 dark:bg-slate-700/50 rounded-xl p-4 mb-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-2">Unit Design</p>
          <NumInput label="Number of units" value={inputs.unitCount} min={2} onChange={(v) => onInputChange({ unitCount: Math.max(2, Math.round(v)) })} />
          <NumInput label="Avg unit size" value={inputs.avgUnitSqft} suffix="sqft" onChange={(v) => onInputChange({ avgUnitSqft: v })} />
          <NumInput label="Sale price / unit" value={inputs.salePricePerUnit} prefix="$" onChange={(v) => onInputChange({ salePricePerUnit: v })} />
          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-2 mt-3">Extras</p>
          <NumInput label="HOA setup cost" value={inputs.hoaSetupCost} prefix="$" onChange={(v) => onInputChange({ hoaSetupCost: v })} />
          <NumInput label="Shared infra (drive, utilities)" value={inputs.sharedInfraCost} prefix="$" onChange={(v) => onInputChange({ sharedInfraCost: v })} />
        </div>

        {/* Cost breakdown */}
        <div className="space-y-1.5 text-xs mb-4">
          {[
            ["Land (acquisition)", formatCurrency(analysis.acquisitionCost)],
            ["Construction", formatCurrency(analysis.constructionCost)],
            [`Holding (${analysis.timelineMonths}mo)`, formatCurrency(analysis.totalHoldingCost)],
            ["Selling costs", formatCurrency(analysis.sellingCosts)],
          ].map(([label, val]) => (
            <div key={label} className="flex justify-between">
              <span className="text-gray-500">{label}</span>
              <span className="font-medium text-gray-900 dark:text-white">{val}</span>
            </div>
          ))}
          <div className="flex justify-between font-bold pt-1.5 border-t border-gray-100 dark:border-slate-700">
            <span className="text-gray-700 dark:text-gray-300">Total Cost</span>
            <span>{formatCurrency(analysis.totalProjectCost)}</span>
          </div>
          <div className="flex justify-between text-green-600 font-bold">
            <span>Total Revenue</span>
            <span>{formatCurrency(analysis.expectedSalePrice)}</span>
          </div>
        </div>

        {/* Timeline bar */}
        <div>
          <div className="flex h-2 rounded-full overflow-hidden bg-gray-100 dark:bg-slate-700">
            <div className="bg-amber-400 rounded-l-full" style={{ width: `${(analysis.permitMonths / Math.max(1, analysis.timelineMonths)) * 100}%` }} />
            <div className="bg-blue-400" style={{ width: `${(analysis.buildMonths / Math.max(1, analysis.timelineMonths)) * 100}%` }} />
            <div className="bg-green-400 rounded-r-full" style={{ width: `${(analysis.sellMonths / Math.max(1, analysis.timelineMonths)) * 100}%` }} />
          </div>
          <div className="flex justify-between mt-1 text-[10px] text-gray-400">
            <span>Permit ({analysis.permitMonths}mo)</span>
            <span>Build ({analysis.buildMonths}mo)</span>
            <span>Sell ({analysis.sellMonths}mo)</span>
          </div>
        </div>

        <div className="mt-4 p-3 bg-gray-50 dark:bg-slate-700 rounded-xl">
          <p className="text-xs text-gray-600 dark:text-gray-300">{analysis.recommendation}</p>
        </div>
      </div>
    </div>
  );
}

// ─── Multi-Family Detail Card ─────────────────────────────────────────────────

function MultiFamilyDetail({
  property,
  inputs,
  onInputChange,
  analysis,
  isBest,
  rentCompsLoading,
  onFetchRentComps,
  rentCompsSource,
}: {
  property: PropertyData;
  inputs: MultiFamilyInputs;
  onInputChange: (updates: Partial<MultiFamilyInputs>) => void;
  analysis: AnalysisResult;
  isBest: boolean;
  rentCompsLoading: boolean;
  onFetchRentComps: () => void;
  rentCompsSource: "apillow" | "zip" | "national" | null;
}) {
  const totalUnits = inputs.studioCount + inputs.oneBrCount + inputs.twoBrCount;
  const isRent = inputs.exitType === "rent";

  return (
    <div className={`bg-white dark:bg-slate-800 border-2 rounded-2xl overflow-hidden ${
      isBest ? "border-green-500 shadow-lg shadow-green-500/10" : "border-blue-400 dark:border-blue-600"
    }`}>
      <div className="p-5">
        {isBest && (
          <div className="inline-flex items-center gap-1 px-2 py-0.5 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400 text-[10px] font-bold uppercase tracking-wider rounded-full mb-3">
            <TrendingUp size={10} /> Best Option
          </div>
        )}

        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center text-lg bg-blue-50 dark:bg-blue-900/30">🏢</div>
            <div>
              <h3 className="font-bold text-gray-900 dark:text-white text-sm">Multi-Family</h3>
              <p className="text-[11px] text-gray-500">{totalUnits} units · {isRent ? "hold & rent" : "condo conversion"}</p>
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <FeasibilityReasoningModal analysis={analysis} />
          </div>
        </div>

        {/* Hero metrics — different for rent vs sell */}
        {isRent ? (
          <div className="grid grid-cols-4 gap-2 mb-5">
            {[
              { label: "NOI / yr", val: formatCurrency(analysis.noi ?? 0), color: (analysis.noi ?? 0) > 0 ? "text-blue-600" : "text-red-500" },
              { label: "Cap Rate", val: `${analysis.capRate?.toFixed(1) ?? "—"}%`, color: (analysis.capRate ?? 0) >= 6 ? "text-blue-600" : "text-amber-600" },
              { label: "GRM", val: `${analysis.grm?.toFixed(1) ?? "—"}×`, color: "text-gray-900 dark:text-white" },
              { label: "Cash-on-Cash", val: `${analysis.cashOnCash?.toFixed(1) ?? "—"}%`, color: (analysis.cashOnCash ?? 0) > 8 ? "text-blue-600" : "text-amber-600" },
            ].map(({ label, val, color }) => (
              <div key={label}>
                <p className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">{label}</p>
                <p className={`text-base font-bold ${color}`}>{val}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-2 mb-5">
            {[
              { label: "Profit", val: formatCurrency(analysis.profit), color: analysis.profit > 0 ? "text-green-600" : "text-red-500" },
              { label: "ROI", val: formatPercent(analysis.roi), color: analysis.roi > 15 ? "text-green-600" : "text-amber-600" },
              { label: "Per Unit", val: formatCurrency(analysis.profitPerUnit ?? 0), color: (analysis.profitPerUnit ?? 0) > 0 ? "text-green-600" : "text-red-500" },
              { label: "Timeline", val: `${analysis.timelineMonths}mo`, color: "text-gray-900 dark:text-white" },
            ].map(({ label, val, color }) => (
              <div key={label}>
                <p className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">{label}</p>
                <p className={`text-base font-bold ${color}`}>{val}</p>
              </div>
            ))}
          </div>
        )}

        {/* Step 1 — Exit type toggle */}
        <div className="mb-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-2">Step 1 — Exit Strategy</p>
          <div className="grid grid-cols-2 gap-2">
            {(["rent", "sell"] as MFExitType[]).map((et) => (
              <button
                key={et}
                onClick={() => onInputChange({ exitType: et })}
                className={`p-3 rounded-xl border-2 text-left transition-all ${
                  inputs.exitType === et
                    ? et === "rent"
                      ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20"
                      : "border-green-500 bg-green-50 dark:bg-green-900/20"
                    : "border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 opacity-60"
                }`}
              >
                <div className="text-sm font-bold text-gray-900 dark:text-white mb-0.5">
                  {et === "rent" ? "🏠 Hold & Rent" : "💰 Condo Sell"}
                </div>
                <div className="text-[10px] text-gray-500">
                  {et === "rent" ? "NOI · Cap Rate · Cash-on-Cash" : "Profit per unit · Margin · ROI"}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Step 2 — Unit mix */}
        <div className="bg-gray-50 dark:bg-slate-700/50 rounded-xl p-4 mb-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-2">Step 2 — Unit Mix</p>
          <NumInput label="Studio units" value={inputs.studioCount} min={0} onChange={(v) => onInputChange({ studioCount: Math.max(0, Math.round(v)) })} />
          <NumInput label="1-BR units" value={inputs.oneBrCount} min={0} onChange={(v) => onInputChange({ oneBrCount: Math.max(0, Math.round(v)) })} />
          <NumInput label="2-BR units" value={inputs.twoBrCount} min={0} onChange={(v) => onInputChange({ twoBrCount: Math.max(0, Math.round(v)) })} />
          <NumInput label="Avg unit size" value={inputs.avgUnitSqft} suffix="sqft" onChange={(v) => onInputChange({ avgUnitSqft: v })} />
          <p className="text-[10px] text-gray-400 mt-2">Total: {totalUnits} units · {(totalUnits * inputs.avgUnitSqft).toLocaleString()} sqft</p>
        </div>

        {/* Step 3 — Rents (rent exit only) or sale price (sell exit) */}
        {isRent ? (
          <div className="bg-gray-50 dark:bg-slate-700/50 rounded-xl p-4 mb-4">
            <div className="flex items-center justify-between mb-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Step 3 — Monthly Rents</p>
              <div className="flex items-center gap-2">
                {rentCompsSource && (
                  <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full ${
                    rentCompsSource === "apillow"
                      ? "text-blue-600 bg-blue-50 dark:bg-blue-900/30"
                      : rentCompsSource === "zip"
                      ? "text-emerald-600 bg-emerald-50 dark:bg-emerald-900/30"
                      : "text-gray-500 bg-gray-100 dark:bg-slate-700"
                  }`}>
                    {rentCompsSource === "apillow" ? "Live · APIllow" : rentCompsSource === "zip" ? "ZIP estimate" : "National avg"}
                  </span>
                )}
                <button
                  onClick={onFetchRentComps}
                  disabled={rentCompsLoading}
                  className="flex items-center gap-1 text-[10px] text-gray-500 hover:text-blue-600 transition-colors"
                  title="Refresh rent comps from APIllow"
                >
                  <RefreshCw size={11} className={rentCompsLoading ? "animate-spin" : ""} />
                  {rentCompsLoading ? "Fetching…" : "Refresh"}
                </button>
              </div>
            </div>
            {inputs.studioCount > 0 && (
              <NumInput label="Studio rent / mo" value={inputs.studioRent} prefix="$" onChange={(v) => onInputChange({ studioRent: v })} />
            )}
            <NumInput label="1-BR rent / mo" value={inputs.oneBrRent} prefix="$" onChange={(v) => onInputChange({ oneBrRent: v })} />
            <NumInput label="2-BR rent / mo" value={inputs.twoBrRent} prefix="$" onChange={(v) => onInputChange({ twoBrRent: v })} />
            <NumInput label="Vacancy rate" value={Math.round(inputs.vacancyRate * 100)} suffix="%" min={0} onChange={(v) => onInputChange({ vacancyRate: v / 100 })} />
            <NumInput label="Operating expense ratio" value={Math.round(inputs.operatingExpenseRatio * 100)} suffix="%" min={0} onChange={(v) => onInputChange({ operatingExpenseRatio: v / 100 })} />
          </div>
        ) : (
          <div className="bg-gray-50 dark:bg-slate-700/50 rounded-xl p-4 mb-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-2">Step 3 — Sale Pricing</p>
            <NumInput label="Sale price / unit" value={inputs.salePricePerUnit} prefix="$" onChange={(v) => onInputChange({ salePricePerUnit: v })} />
            <NumInput label="Condo conversion cost / unit" value={inputs.condoConversionCost} prefix="$" onChange={(v) => onInputChange({ condoConversionCost: v })} />
          </div>
        )}

        {/* Results grid */}
        <div className="grid grid-cols-2 gap-2 mb-4">
          {isRent ? (
            <>
              <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl p-3">
                <p className="text-[10px] text-blue-500 font-medium uppercase">Gross Rent / yr</p>
                <p className="text-sm font-bold text-blue-900 dark:text-blue-200">{formatCurrency(analysis.grossRentalIncome ?? 0)}</p>
              </div>
              <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl p-3">
                <p className="text-[10px] text-blue-500 font-medium uppercase">EGI (after vacancy)</p>
                <p className="text-sm font-bold text-blue-900 dark:text-blue-200">{formatCurrency(analysis.effectiveGrossIncome ?? 0)}</p>
              </div>
              <div className="bg-green-50 dark:bg-green-900/20 rounded-xl p-3">
                <p className="text-[10px] text-green-600 font-medium uppercase">NOI / yr</p>
                <p className="text-sm font-bold text-green-900 dark:text-green-200">{formatCurrency(analysis.noi ?? 0)}</p>
              </div>
              <div className="bg-gray-50 dark:bg-slate-700 rounded-xl p-3">
                <p className="text-[10px] text-gray-500 font-medium uppercase">Break-even Occ.</p>
                <p className="text-sm font-bold text-gray-900 dark:text-white">{analysis.breakEvenOccupancy?.toFixed(1) ?? "—"}%</p>
              </div>
            </>
          ) : (
            <>
              <div className="bg-green-50 dark:bg-green-900/20 rounded-xl p-3">
                <p className="text-[10px] text-green-600 font-medium uppercase">Total Revenue</p>
                <p className="text-sm font-bold text-green-900 dark:text-green-200">{formatCurrency(analysis.expectedSalePrice)}</p>
              </div>
              <div className="bg-green-50 dark:bg-green-900/20 rounded-xl p-3">
                <p className="text-[10px] text-green-600 font-medium uppercase">Net Profit</p>
                <p className="text-sm font-bold text-green-900 dark:text-green-200">{formatCurrency(analysis.profit)}</p>
              </div>
              <div className="bg-gray-50 dark:bg-slate-700 rounded-xl p-3">
                <p className="text-[10px] text-gray-500 font-medium uppercase">Total Cost</p>
                <p className="text-sm font-bold text-gray-900 dark:text-white">{formatCurrency(analysis.totalProjectCost)}</p>
              </div>
              <div className="bg-gray-50 dark:bg-slate-700 rounded-xl p-3">
                <p className="text-[10px] text-gray-500 font-medium uppercase">Cost / Unit</p>
                <p className="text-sm font-bold text-gray-900 dark:text-white">{formatCurrency(analysis.costPerUnit ?? 0)}</p>
              </div>
            </>
          )}
        </div>

        <div className="p-3 bg-gray-50 dark:bg-slate-700 rounded-xl">
          <p className="text-xs text-gray-600 dark:text-gray-300">{analysis.recommendation}</p>
        </div>
      </div>
    </div>
  );
}

// ─── Editable Ask Price chip ──────────────────────────────────────────────────

// Price source labels with reliability tier in the color:
//   green  = confirmed live listing data (best)
//   blue   = subject-specific Zillow estimate
//   amber  = KC-assessed × 1.1 (per-property but not market-real-time)
//   red    = comp median / generic estimate (least specific — VERIFY)
const PRICE_SOURCE_LABELS: Record<string, { label: string; color: string; verify: boolean }> = {
  apillow_listing: { label: "Live listing", color: "text-green-600 dark:text-green-400", verify: false },
  apillow_zestimate: { label: "Zestimate", color: "text-blue-500 dark:text-blue-400", verify: false },
  appraised: { label: "KC assessed", color: "text-amber-600 dark:text-amber-400", verify: true },
  neighborhood_median: { label: "Comp median ⚠", color: "text-red-500 dark:text-red-400", verify: true },
  estimate: { label: "Estimate ⚠", color: "text-red-500 dark:text-red-400", verify: true },
};

function AskPriceChip({
  listingPrice,
  priceSource,
  override,
  onOverride,
}: {
  listingPrice: number;
  priceSource?: string;
  override?: number;
  onOverride: (v: number | undefined) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [raw, setRaw] = useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);

  const displayPrice = override ?? listingPrice;
  const isOverridden = override !== undefined && override !== listingPrice;
  const srcKey = priceSource ?? "estimate";
  const srcMeta = PRICE_SOURCE_LABELS[srcKey] ?? PRICE_SOURCE_LABELS.estimate;

  function startEdit() {
    setRaw(String(Math.round(displayPrice / 1000)));
    setEditing(true);
  }

  function commit() {
    const k = parseFloat(raw.replace(/[^0-9.]/g, ""));
    if (!isNaN(k) && k > 0) {
      const dollars = Math.round(k * 1000);
      onOverride(dollars === listingPrice ? undefined : dollars);
    }
    setEditing(false);
  }

  return (
    <div
      className={`flex-shrink-0 bg-white dark:bg-slate-800 border rounded-xl px-3 py-2 cursor-pointer group ${
        isOverridden
          ? "border-blue-400 dark:border-blue-500"
          : "border-gray-100 dark:border-slate-700 hover:border-blue-300 dark:hover:border-blue-600"
      }`}
      onClick={() => !editing && startEdit()}
      title="Click to override ask price"
    >
      <div className="flex items-center gap-1">
        <p className="text-[10px] text-gray-400">Ask</p>
        {!editing && (
          <span className={`text-[9px] font-medium ${isOverridden ? "text-blue-500" : srcMeta.color}`}>
            {isOverridden ? "edited" : srcMeta.label}
          </span>
        )}
      </div>
      {editing ? (
        <div className="flex items-center gap-0.5">
          <span className="text-xs text-gray-400">$</span>
          <input
            ref={inputRef}
            type="number"
            autoFocus
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }}
            className="w-16 text-xs font-bold bg-transparent text-gray-900 dark:text-white outline-none"
            placeholder="850"
          />
          <span className="text-xs text-gray-400">K</span>
        </div>
      ) : (
        <p className="text-xs font-bold text-gray-900 dark:text-white flex items-center gap-1">
          ${(displayPrice / 1000).toFixed(0)}K
          <Pencil size={9} className="text-gray-300 dark:text-gray-600 group-hover:text-blue-400 transition-colors" />
        </p>
      )}
      {isOverridden && (
        <button
          onClick={(e) => { e.stopPropagation(); onOverride(undefined); }}
          className="text-[9px] text-blue-400 hover:text-blue-600 leading-none mt-0.5"
        >
          reset
        </button>
      )}
    </div>
  );
}

// ─── Price cross-check chip ──────────────────────────────────────────────────
//
// Shows the three independent price signals side-by-side: current Zestimate,
// last sold price+date, and a "verify on Redfin" deep link. Helps the user
// catch APIllow data errors (e.g. when their "current list price" is actually
// the last sold price).
function PriceCrossCheckChip({ property }: { property: PropertyData }) {
  const z = property.subjectZestimate;
  const last = property.subjectLastSoldPrice;
  const listed = property.subjectListDate;
  const addrForUrl = encodeURIComponent(`${property.address}, ${property.city}, ${property.state} ${property.zip}`);
  const redfinUrl = `https://www.redfin.com/zipcode/${property.zip}/filter/property-type=house?query=${addrForUrl}`;
  const zillowUrl = `https://www.zillow.com/homes/${addrForUrl}_rb/`;

  // If we have nothing to cross-check, still show the verify links so the
  // user can confirm the headline price.
  const fmtK = (n: number) => `$${Math.round(n / 1000).toLocaleString()}K`;
  const daysSince = (iso: string | null | undefined) => {
    if (!iso) return null;
    const t = Date.parse(iso);
    if (isNaN(t)) return null;
    const days = Math.round((Date.now() - t) / (24 * 60 * 60 * 1000));
    if (days < 0) return null;
    if (days < 60) return `${days}d ago`;
    if (days < 365) return `${Math.round(days / 30)}mo ago`;
    return `${(days / 365).toFixed(1)}yr ago`;
  };

  return (
    <div className="flex-shrink-0 bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 rounded-xl px-3 py-2">
      <p className="text-[10px] text-gray-400 leading-none mb-1">Cross-check</p>
      <div className="flex flex-col gap-0.5 text-[11px] leading-tight">
        {listed && (
          <span className="text-gray-600 dark:text-gray-300">Listed {daysSince(listed) || listed}</span>
        )}
        {z != null && z > 0 && (
          <span className="text-blue-600 dark:text-blue-400">Zest {fmtK(z)}</span>
        )}
        {last != null && last > 0 && (
          <span className="text-amber-600 dark:text-amber-400">Last sold {fmtK(last)}</span>
        )}
        <div className="flex gap-2 mt-0.5">
          <a href={redfinUrl} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 text-[10px] text-red-500 hover:text-red-700 underline">
            Redfin <ExternalLink size={9} />
          </a>
          <a href={zillowUrl} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 text-[10px] text-blue-500 hover:text-blue-700 underline">
            Zillow <ExternalLink size={9} />
          </a>
        </div>
      </div>
    </div>
  );
}

// ─── Accordion wrapper ────────────────────────────────────────────────────────

function Accordion({ label, defaultOpen = false, children }: { label: string; defaultOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 rounded-2xl overflow-hidden">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-5 py-4 text-left"
      >
        <span className="text-sm font-semibold text-gray-900 dark:text-white">{label}</span>
        {open ? <ChevronUp size={16} className="text-gray-400" /> : <ChevronDown size={16} className="text-gray-400" />}
      </button>
      {open && <div className="px-5 pb-5 border-t border-gray-100 dark:border-slate-700 pt-4">{children}</div>}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

const tierLabels: QualityTier[] = ["standard", "premium", "luxury", "ultra_luxury"];

/** Financing defaults for a fresh analysis (hard-money construction loan:
 *  80% LTC @ 10%, 2 pts — the common WA spec / split / SFR pattern). */
function defaultFinancingFor(settings: Settings): FinancingConfig {
  return {
    type: settings.defaultFinancingType,
    downPaymentPct: settings.defaultDownPaymentPct,
    interestRate: settings.defaultInterestRate,
    loanTermYears: 30,
    points: 0,
    constructionFinancing: "hard_money",
    constructionLtcPct: 0.80,
    constructionRate: 10,
    constructionPoints: 2,
    incomeTaxRatePct: settings.incomeTaxRatePct ?? 37,
  };
}

export default function PropertyAnalysis() {
  const router = useRouter();
  const routeParams = useParams<{ id: string }>();
  const isSharedRoute = routeParams?.id === "shared";
  const property = useStore((s) => s.currentProperty);
  const settings = useStore((s) => s.settings);
  const setCurrentProperty = useStore((s) => s.setCurrentProperty);
  const savePlan = useStore((s) => s.savePlan);
  const savedPlans = useStore((s) => s.plans);
  const saveAnalysis = useStore((s) => s.saveAnalysis);
  const setCurrentAnalyses = useStore((s) => s.setCurrentAnalyses);
  const setRecommendedStrategy = useStore((s) => s.setRecommendedStrategy);

  const [qualityTier, setQualityTier] = useState<QualityTier>(settings.defaultQualityTier);
  const [costPerSqft, setCostPerSqft] = useState(settings.customCostPerSqft[settings.defaultQualityTier]);
  const [financing, setFinancing] = useState<FinancingConfig>(() => defaultFinancingFor(settings));
  const [listPriceOverride, setListPriceOverride] = useState<number | undefined>(undefined);
  const [hoaOverride, setHoaOverride] = useState<number | undefined>(undefined);
  const [strategyOverrides, setStrategyOverrides] = useState<Partial<Record<Strategy, StrategyOverrides>>>({});
  // The scenario optimizer's current hero (best play or the user's pinned
  // plan) — Share uses it so the shared text matches the verdict on screen.
  const [optimizerBest, setOptimizerBest] = useState<ScenarioResult | null>(null);
  // Concept-rendering studio (open/closed) — opened from the header button or its own card.
  // The page's sections. On a wide screen they sit beside the pinned verdict;
  // on a phone they sit under it, behind the same tab bar.
  const [tab, setTab] = useState<PageTab>("numbers");
  const openTab = (t: PageTab) => {
    setTab(t);
    // Bring the tab bar to the top when the reader is scrolled away from it.
    requestAnimationFrame(() => {
      const el = document.getElementById(TABS_ID);
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight * 0.6) el.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  // The design studio's current plan: the Site tab draws it and the verdict is sized by it.
  const [design, setDesign] = useState<DesignSummary | null>(null);
  const [renders, setRenders] = useState<RenderMeta[]>([]);
  // Quick-tweak pins from the ScenarioBoard (sell $/sqft, build sqft).
  const [quickPins, setQuickPins] = useState<OptimizerOverrides | null>(null);
  const [showComps, setShowComps] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  // ── Shared link ───────────────────────────────────────────────────────────
  // /property/shared?s=<payload> carries the address + the sender's plan. A
  // recipient has no local copy of the property, so rebuild it from the link.
  const [shared, setShared] = useState<SharePayload | null>(null);
  const [linkChecked, setLinkChecked] = useState(false);
  const [sharedError, setSharedError] = useState<string | null>(null);
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get(SHARE_PARAM);
    const payload = decodeShare(raw);
    setShared(payload);
    setLinkChecked(true);
    if (!payload) {
      if (raw || isSharedRoute) setSharedError("This share link is incomplete or damaged. Ask the sender to share it again.");
      return;
    }
    const local = useStore.getState().currentProperty;
    if (local && planKeyFor(local) === planKeyFor(payload.loc)) return; // already on this device
    let cancelled = false;
    loadProperty(geoFromAddress(payload.loc), payload.loc.address)
      .then((result) => {
        if (cancelled) return;
        if (result.ok) setCurrentProperty(result.property);
        else setSharedError(result.message);
      })
      .catch(() => {
        if (!cancelled) setSharedError("Couldn't load this property right now. Check your connection and reload.");
      });
    return () => { cancelled = true; };
  }, [isSharedRoute, setCurrentProperty]);
  // True while a shared link's property is still being rebuilt (or the store
  // still holds some OTHER address from an earlier session).
  const sharedPending =
    (isSharedRoute && !linkChecked) ||
    (shared != null && (!property || planKeyFor(property) !== planKeyFor(shared.loc)));

  // ── Per-address plan memory ───────────────────────────────────────────────
  // The plan (which scenario is "mine") and every override are remembered by
  // ADDRESS, so they come back whenever this address is opened again — from a
  // new search, Recents, or a shared link (whose plan takes precedence).
  const planKey = property ? planKeyFor(property) : null;
  const [planReadyKey, setPlanReadyKey] = useState<string | null>(null);
  const [planId, setPlanId] = useState<string | null>(null);
  const [boardSeed, setBoardSeed] = useState<{ planId: string | null; overrides: OptimizerOverrides }>({ planId: null, overrides: {} });
  const planBaseline = useRef<string | null>(null);
  useEffect(() => {
    if (!planKey || !linkChecked || sharedPending || planReadyKey === planKey) return;
    const fromLink = shared && planKeyFor(shared.loc) === planKey ? shared.plan : null;
    const plan: PlanState = fromLink ?? useStore.getState().plans[planKey] ?? {};
    const tier = plan.qualityTier ?? settings.defaultQualityTier;
    const pins: OptimizerOverrides = {
      sellPricePerSqft: plan.sellPricePerSqft,
      sfrBuildSqft: plan.sfrBuildSqft,
      timelineMonths: plan.timelineMonths,
    };
    setQualityTier(tier);
    setCostPerSqft(plan.costPerSqft ?? settings.customCostPerSqft[tier]);
    setFinancing(plan.financing ?? defaultFinancingFor(settings));
    setListPriceOverride(plan.listPriceOverride);
    setHoaOverride(plan.hoaOverride);
    setPlanId(plan.planId ?? null);
    setQuickPins(pins);
    setBoardSeed({ planId: plan.planId ?? null, overrides: pins });
    planBaseline.current = null; // first snapshot after hydrate becomes the baseline
    setPlanReadyKey(planKey);
  }, [planKey, linkChecked, sharedPending, planReadyKey, shared, settings]);
  const planReady = planKey != null && planReadyKey === planKey;

  // New strategy inputs — seed MF rents from ZIP table immediately so the form
  // is never blank, then override with APIllow data when it loads.
  const [townhomeInputs, setTownhomeInputs] = useState<TownhomeInputs>(DEFAULT_TOWNHOME_INPUTS);
  const [mfInputs, setMfInputs] = useState<MultiFamilyInputs>(() => {
    const rentDefaults = getMarketRentDefaults(property?.zip);
    return { ...DEFAULT_MF_INPUTS, ...rentDefaults };
  });
  const [rentCompsLoading, setRentCompsLoading] = useState(false);
  const [rentCompsSource, setRentCompsSource] = useState<"apillow" | "zip" | "national" | null>(() => {
    const d = getMarketRentDefaults(property?.zip);
    return d.source; // "zip" or "national" — shown immediately, upgraded to "apillow" if fetch succeeds
  });

  // Active strategy (which pill is focused)
  const [activeStrategy, setActiveStrategy] = useState<Strategy>("fresh_build");
  const [hasSetInitialStrategy, setHasSetInitialStrategy] = useState(false);

  const handleTierChange = (tier: QualityTier) => {
    setQualityTier(tier);
    setCostPerSqft(settings.customCostPerSqft[tier]);
  };

  // Researched zoning for this district (cached for everyone; read live the
  // first time). Feeds the size limits in BOTH engines below.
  const zoning = useZoning({
    state: property?.state, city: property?.city, county: property?.county,
    zone: property?.zoningCode, lotSqft: property?.lotSizeSqft,
  });
  const zoningRecord = zoning.record;
  const lotSqftForZoning = property?.lotSizeSqft ?? 0;
  const zoningLimits = useMemo(() => {
    if (!zoningRecord || !lotSqftForZoning) return null;
    const rz = resolveForLot(zoningRecord, lotSqftForZoning);
    if (rz.maxFAR == null && rz.maxLotCoveragePct == null && rz.maxHeightFt == null) return null;
    return { far: rz.maxFAR, coveragePct: rz.maxLotCoveragePct, heightFt: rz.maxHeightFt };
  }, [zoningRecord, lotSqftForZoning]);
  // What the site plan fits on the real lot. Primitive deps keep the object
  // stable so the verdict only re-prices when the fit really changes.
  const fitSqft = design?.fitSqft ?? null;
  const fitNoPipesSqft = design?.fitNoPipesSqft ?? null;
  const pipeCount = design?.pipes.length ?? 0;
  const fitLowerSqft = design?.fitLowerSqft ?? 0;
  const fitLabel = design?.fitLabel ?? null;
  const siteCap: SiteCapacity | null = useMemo(
    () => (fitSqft && fitSqft > 0 ? { fitSqft, fitNoPipesSqft, pipes: pipeCount, lowerSqft: fitLowerSqft, label: fitLabel } : null),
    [fitSqft, fitNoPipesSqft, pipeCount, fitLowerSqft, fitLabel],
  );

  const effectiveProperty: PropertyData | null = useMemo(() => {
    if (!property) return null;
    const priceChanged = listPriceOverride !== undefined && listPriceOverride !== property.listingPrice;
    const hoaChanged = hoaOverride !== undefined && hoaOverride !== property.hoaMonthly;
    if (!priceChanged && !hoaChanged && !zoningLimits && !fitSqft) return property;
    return {
      ...property,
      ...(priceChanged ? { listingPrice: listPriceOverride! } : {}),
      ...(hoaChanged ? { hoaMonthly: hoaOverride!, hoaKnown: true } : {}),
      ...(zoningLimits || fitSqft
        ? { zoningLimits: { far: zoningLimits?.far ?? null, coveragePct: zoningLimits?.coveragePct ?? null, heightFt: zoningLimits?.heightFt ?? null, siteFitSqft: fitSqft } }
        : {}),
    };
  }, [property, listPriceOverride, hoaOverride, zoningLimits, fitSqft]);

  // Only NON-default choices are stored — untouched fields keep following Settings.
  const currentPlan: PlanState = useMemo(() => {
    const p: PlanState = {};
    if (planId) p.planId = planId;
    if (quickPins?.sellPricePerSqft) p.sellPricePerSqft = quickPins.sellPricePerSqft;
    if (quickPins?.sfrBuildSqft) p.sfrBuildSqft = quickPins.sfrBuildSqft;
    if (quickPins?.timelineMonths) p.timelineMonths = quickPins.timelineMonths;
    if (qualityTier !== settings.defaultQualityTier) p.qualityTier = qualityTier;
    if (costPerSqft !== settings.customCostPerSqft[qualityTier]) p.costPerSqft = costPerSqft;
    if (JSON.stringify(financing) !== JSON.stringify(defaultFinancingFor(settings))) p.financing = financing;
    if (property && listPriceOverride !== undefined && listPriceOverride !== property.listingPrice) p.listPriceOverride = listPriceOverride;
    if (property && hoaOverride !== undefined && hoaOverride !== property.hoaMonthly) p.hoaOverride = hoaOverride;
    return p;
  }, [planId, quickPins, qualityTier, costPerSqft, financing, listPriceOverride, hoaOverride, property, settings]);

  // Autosave on every real change. The snapshot taken right after hydrate is
  // the baseline, so merely OPENING an address (or someone's shared link)
  // never writes — only the user's own edits do.
  useEffect(() => {
    if (!planReady || !planKey || !property) return;
    const snap = JSON.stringify(currentPlan);
    if (planBaseline.current === null) { planBaseline.current = snap; return; }
    if (snap === planBaseline.current) return;
    planBaseline.current = snap;
    savePlan(planKey, property.address, currentPlan);
  }, [currentPlan, planReady, planKey, property, savePlan]);

  // Core 4 strategies
  //
  // Quick-tweak pins from the ScenarioBoard (sell $/sqft, build sqft) flow
  // into the legacy engine too, so the workbench, share text, and Download
  // Report tell the SAME story as the optimizer verdict. A per-strategy
  // workbench override is more specific and still wins over a pin.
  const mergedOverrides = useMemo(() => {
    const pin: StrategyOverrides = {};
    if (quickPins?.sellPricePerSqft) pin.sellPricePerSqft = quickPins.sellPricePerSqft;
    if (quickPins?.sfrBuildSqft) pin.buildSqft = quickPins.sfrBuildSqft;
    if (quickPins?.timelineMonths) pin.timelineMonths = quickPins.timelineMonths;
    if (Object.keys(pin).length === 0) return strategyOverrides;
    const merged: typeof strategyOverrides = { ...strategyOverrides };
    // buildSqft pin = MAIN-house sqft. fresh_build takes it directly;
    // main_adu's legacy buildSqft is main + ADUs, so add the ADU sqft the
    // legacy model assumes (min(1000, 10% of lot) × 1-2 ADUs by lot size).
    merged.fresh_build = { ...pin, ...(strategyOverrides.fresh_build ?? {}) };
    const nonBuildPin: StrategyOverrides = {
      ...(pin.sellPricePerSqft ? { sellPricePerSqft: pin.sellPricePerSqft } : {}),
      ...(pin.timelineMonths ? { timelineMonths: pin.timelineMonths } : {}),
    };
    if (Object.keys(nonBuildPin).length > 0) {
      merged.split_build = { ...nonBuildPin, ...(strategyOverrides.split_build ?? {}) };
    }
    const lot = effectiveProperty?.lotSizeSqft ?? 0;
    const aduTotal = lot > 0 ? Math.min(1000, lot * 0.1) * (lot >= 8000 ? 2 : 1) : 0;
    merged.main_adu = {
      ...nonBuildPin,
      ...(pin.buildSqft && lot > 0 ? { buildSqft: Math.round(pin.buildSqft + aduTotal) } : {}),
      ...(strategyOverrides.main_adu ?? {}),
    };
    return merged;
  }, [strategyOverrides, quickPins, effectiveProperty]);

  const { analyses: coreAnalyses, recommended } = useMemo(() => {
    if (!effectiveProperty) return { analyses: [], recommended: "pass" as Strategy };
    return analyzeAllStrategies(effectiveProperty, qualityTier, costPerSqft, financing, mergedOverrides);
  }, [effectiveProperty, qualityTier, costPerSqft, financing, mergedOverrides]);

  // Townhome analysis
  const townhomeAnalysis = useMemo(() => {
    if (!effectiveProperty) return null;
    return calculateTownhomeAnalysis(effectiveProperty, townhomeInputs, qualityTier, costPerSqft, financing);
  }, [effectiveProperty, townhomeInputs, qualityTier, costPerSqft, financing]);

  // Multi-family analysis
  const mfAnalysis = useMemo(() => {
    if (!effectiveProperty) return null;
    return calculateMultiFamilyAnalysis(effectiveProperty, mfInputs, qualityTier, costPerSqft, financing);
  }, [effectiveProperty, mfInputs, qualityTier, costPerSqft, financing]);

  // Combined results keyed by strategy
  const allResults = useMemo<Partial<Record<Strategy, AnalysisResult>>>(() => {
    const map: Partial<Record<Strategy, AnalysisResult>> = {};
    for (const a of coreAnalyses) map[a.strategy] = a;
    if (townhomeAnalysis) map.townhome = townhomeAnalysis;
    if (mfAnalysis) map.multifamily = mfAnalysis;
    return map;
  }, [coreAnalyses, townhomeAnalysis, mfAnalysis]);

  // Set initial active strategy to recommended once computed
  useEffect(() => {
    if (!hasSetInitialStrategy && recommended && recommended !== "pass") {
      setActiveStrategy(recommended);
      setHasSetInitialStrategy(true);
    }
  }, [recommended, hasSetInitialStrategy]);

  // Save to store
  useEffect(() => {
    if (coreAnalyses.length > 0) {
      setCurrentAnalyses(coreAnalyses);
      setRecommendedStrategy(recommended);
      const best = coreAnalyses.find((a) => a.strategy === recommended);
      if (best) saveAnalysis(best);
    }
  }, [coreAnalyses, recommended, setCurrentAnalyses, setRecommendedStrategy, saveAnalysis]);

  // Fetch rent comps from APIllow
  const fetchRentComps = useCallback(async () => {
    if (!effectiveProperty) return;
    setRentCompsLoading(true);
    try {
      const params = new URLSearchParams({
        ...(effectiveProperty.zip ? { zip: effectiveProperty.zip } : {}),
        ...(effectiveProperty.city ? { city: effectiveProperty.city } : {}),
      });
      const res = await fetch(`/api/rent-comps?${params}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.studioRent || data.oneBrRent || data.twoBrRent) {
        setMfInputs((prev) => ({
          ...prev,
          ...(data.studioRent ? { studioRent: data.studioRent } : {}),
          ...(data.oneBrRent ? { oneBrRent: data.oneBrRent } : {}),
          ...(data.twoBrRent ? { twoBrRent: data.twoBrRent } : {}),
        }));
        setRentCompsSource("apillow");
      }
    } catch {
      // silently fail — user can enter manually
    } finally {
      setRentCompsLoading(false);
    }
  }, [effectiveProperty]);

  // Rent comps are pre-seeded from ZIP table; user refreshes manually via APIllow button.

  // ── Strategy-matched comparable sales ──────────────────────────────────────
  // Priority: 0.5 mi radius strategy-match → 1.0 mi strategy-match → all comps
  const strategyComps = useMemo(() => {
    const sales = property?.neighborhood?.sales ?? [];
    if (!activeStrategy || activeStrategy === "pass" || sales.length === 0) {
      return { comps: sales, isStrategyFiltered: false, radiusMiles: null as number | null };
    }
    const hasDist = sales.some((c) => c.distanceMiles !== undefined);
    if (hasDist) {
      for (const radiusMiles of [0.5, 1.0] as const) {
        const inRadius = sales.filter((c) => (c.distanceMiles ?? 99) <= radiusMiles);
        const matched = inRadius.filter((c) => isStrategyMatchedComp(c, activeStrategy));
        if (matched.length >= STRATEGY_COMP_MIN) {
          return { comps: matched, isStrategyFiltered: true, radiusMiles };
        }
      }
    } else {
      // Older persisted data has no distanceMiles — fall back to strategy-only filter
      const matched = sales.filter((c) => isStrategyMatchedComp(c, activeStrategy));
      if (matched.length >= STRATEGY_COMP_MIN) {
        return { comps: matched, isStrategyFiltered: true, radiusMiles: null };
      }
    }
    return { comps: sales, isStrategyFiltered: false, radiusMiles: null };
  }, [property?.neighborhood?.sales, activeStrategy]);

  const updateOverride = (strategy: Strategy, field: keyof StrategyOverrides, value: number | undefined) => {
    setStrategyOverrides((prev) => ({ ...prev, [strategy]: { ...prev[strategy], [field]: value } }));
  };

  const getRedfin = () => {
    if (!property) return "#";
    const city = property.city.toLowerCase().replace(/\s+/g, "-");
    return `https://www.redfin.com/city/${city}-${property.state.toUpperCase()}/filter/sort=lo-days,property-type=house,status=sold-3mo`;
  };

  if (sharedError || sharedPending) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navigation />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="text-center max-w-sm">
            {sharedError ? (
              <>
                <AlertTriangle size={28} className="mx-auto text-amber-500 mb-3" />
                <p className="text-sm text-gray-700 dark:text-gray-300 mb-4">{sharedError}</p>
                <button onClick={() => router.push("/")} className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm">
                  Go to Search
                </button>
              </>
            ) : (
              <>
                <Loader2 size={28} className="mx-auto text-emerald-600 animate-spin mb-3" />
                <p className="text-sm font-semibold text-gray-900 dark:text-white">
                  {shared ? `Loading ${shared.loc.address}…` : "Opening shared analysis…"}
                </p>
                <p className="text-xs text-gray-500 mt-1">Pulling parcel, zoning and comps for the shared plan.</p>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!property) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navigation />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <p className="text-gray-500 mb-4">No property selected</p>
            <button onClick={() => router.push("/")} className="px-4 py-2 bg-green-600 text-white rounded-lg">
              Go to Search
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleShare = async () => {
    let text: string;
    if (optimizerBest) {
      const f = optimizerBest.financials;
      text =
        `LandMath Analysis: ${property.address}\n\n` +
        `Plan: ${optimizerBest.label}\n` +
        `Profit: ${formatCurrency(f.profit)}` +
        (f.afterTaxProfit != null ? ` (${formatCurrency(f.afterTaxProfit)} after tax)` : "") + `\n` +
        (f.irr != null ? `IRR: ${f.irr}%/yr\n` : "") +
        `Cash needed: ${formatCurrency(f.totalCashInvested)}\n` +
        `Timeline: ${f.timelineMonths} months`;
    } else {
      const best = coreAnalyses.find((a) => a.strategy === recommended);
      if (!best) return;
      text = `LandMath Analysis: ${property.address}\n\nRecommended: ${STRATEGIES[recommended].label}\nProfit: ${formatCurrency(best.profit)}\nROI: ${formatPercent(best.roi)}\nTimeline: ${best.timelineMonths} months\n\n${best.recommendation}`;
    }
    // The link rebuilds THIS view for the recipient: same address, same plan,
    // same overrides. The ask price is always pinned so both sides underwrite
    // the same number; `ref` lets their page flag any drift in live data.
    const url = buildShareUrl(
      property,
      { ...currentPlan, listPriceOverride: effectiveProperty?.listingPrice ?? property.listingPrice },
      window.location.origin,
      optimizerBest ? { label: optimizerBest.label, profit: optimizerBest.financials.profit } : undefined,
    );
    try {
      if (navigator.share) {
        await navigator.share({ title: `LandMath: ${property.address}`, text, ...(url ? { url } : {}) });
      } else {
        await navigator.clipboard.writeText(url ? `${text}\n\n${url}` : text);
        setShareCopied(true);
        setTimeout(() => setShareCopied(false), 2500);
      }
    } catch {
      // Share sheet dismissed — nothing to do.
    }
  };

  const activeAnalysis = allResults[activeStrategy] ?? null;
  const isBest = activeStrategy === recommended && (activeAnalysis?.profit ?? 0) > 0;

  // Sell price hint for core strategies
  const getSellInfo = (strategy: Strategy) => {
    if (!effectiveProperty || ["townhome", "multifamily", "pass"].includes(strategy)) return null;
    return getDefaultSellPricePerSqft(effectiveProperty, qualityTier, strategy as Strategy);
  };

  // Less-used assumptions, rendered inside the ScenarioBoard's single
  // Assumptions panel (build cost, down payment and loan rates live in its
  // top grid — one place for every input).
  const moreAssumptions = (
        <div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <label className="text-xs font-semibold text-gray-600 dark:text-gray-400 mb-2 block">Construction quality <span className="font-normal text-gray-400">(sets build cost)</span></label>
              <div className="flex gap-1 bg-gray-100 dark:bg-slate-700 p-1 rounded-xl">
                {tierLabels.map((t) => (
                  <button key={t} onClick={() => handleTierChange(t)}
                    className={`flex-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      qualityTier === t ? "bg-white dark:bg-slate-600 text-gray-900 dark:text-white shadow-sm" : "text-gray-500 hover:text-gray-700"
                    }`}>
                    {QUALITY_TIERS[t].label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs font-semibold text-gray-600 dark:text-gray-400 mb-2 block">Purchase loan type</label>
              <div className="flex gap-1 bg-gray-100 dark:bg-slate-700 p-1 rounded-xl mb-2">
                {(["traditional", "interest_only", "hard_money", "cash"] as const).map((ft) => (
                  <button key={ft} onClick={() => {
                    // Auto-snap related fields when switching modes so the
                    // numbers reflect what the chip actually means:
                    //   Cash      → 100% down, 0 loan, 0 rate
                    //   Hard $    → 20% down, 10% rate, 2 pts (typical hard-money terms)
                    //   IO / 30yr → keep current down/rate/points
                    const next: typeof financing = (() => {
                      if (ft === "cash") {
                        return { ...financing, type: ft, downPaymentPct: 100, points: 0 };
                      }
                      if (ft === "hard_money") {
                        return {
                          ...financing, type: ft,
                          downPaymentPct: financing.downPaymentPct === 100 ? 20 : financing.downPaymentPct,
                          interestRate: financing.interestRate < 8 ? 10 : financing.interestRate,
                          points: financing.points === 0 ? 2 : financing.points,
                        };
                      }
                      return {
                        ...financing, type: ft,
                        downPaymentPct: financing.downPaymentPct === 100 ? 20 : financing.downPaymentPct,
                      };
                    })();
                    setFinancing(next);
                  }}
                    className={`flex-1 px-1 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      financing.type === ft ? "bg-white dark:bg-slate-600 text-gray-900 dark:text-white shadow-sm" : "text-gray-500 hover:text-gray-700"
                    }`}>
                    {ft === "traditional" ? "30yr" : ft === "interest_only" ? "IO" : ft === "hard_money" ? "Hard$" : "Cash"}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-4">
                {/* Points field — visible for hard money + IO since both can
                    have origination fees. One point = 1% of loan size, paid
                    upfront at closing, added to acquisitionCost. */}
                {(financing.type === "hard_money" || financing.type === "interest_only") && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-gray-500">Pts:</span>
                    <input type="number" step="0.25" min="0" value={financing.points}
                      onChange={(e) => setFinancing({ ...financing, points: Number(e.target.value) })}
                      className="w-14 px-2 py-1 text-xs bg-gray-50 dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded-lg text-gray-900 dark:text-white" />
                    <span className="text-[11px] text-gray-400">% upfront</span>
                  </div>
                )}
              </div>
              {/* Mode hint */}
              <p className="text-[10px] text-gray-400 leading-snug mt-1.5">
                {financing.type === "cash" && "All cash — no acquisition loan, no monthly mortgage."}
                {financing.type === "hard_money" && "Hard money — interest-only on the loan balance, balloons at sale. Points charged upfront."}
                {financing.type === "interest_only" && "Interest-only — no principal paydown during the project."}
                {financing.type === "traditional" && "30-yr amortizing — principal + interest each month."}
              </p>
            </div>
          </div>

          {/* ── Construction Financing ──────────────────────────────────
              Models how the BUILD is funded. Hard money (~80% LTC @ 10%, 2 pts)
              is the WA developer default and is the most realistic model for
              cash-flow projections — interest accrues only on the drawn
              balance, drawn per AIA G702 S-curve schedule. */}
          <div className="mt-3 pt-3 border-t border-gray-200 dark:border-slate-700">
            <label className="text-xs font-semibold text-gray-600 dark:text-gray-400 mb-2 block">
              Construction Financing
              <span className="ml-2 text-[10px] font-normal text-gray-400">
                how the BUILD is funded (separate from purchase mortgage)
              </span>
            </label>
            <div className="flex gap-1 bg-gray-100 dark:bg-slate-700 p-1 rounded-xl mb-2">
              {(["cash", "hard_money", "bank_construction", "custom"] as const).map((cf) => {
                const labels = { cash: "All Cash", hard_money: "Hard $", bank_construction: "Bank", custom: "Custom" } as const;
                const presets: Record<typeof cf, { ltc: number; rate: number; pts: number }> = {
                  cash: { ltc: 0, rate: 0, pts: 0 },
                  hard_money: { ltc: 0.80, rate: 10, pts: 2 },
                  bank_construction: { ltc: 0.80, rate: 8, pts: 1 },
                  custom: {
                    ltc: financing.constructionLtcPct ?? 0.75,
                    rate: financing.constructionRate ?? 9,
                    pts: financing.constructionPoints ?? 1.5,
                  },
                };
                const active = (financing.constructionFinancing ?? "hard_money") === cf;
                return (
                  <button key={cf}
                    onClick={() => {
                      const p = presets[cf];
                      setFinancing({
                        ...financing,
                        constructionFinancing: cf,
                        constructionLtcPct: p.ltc,
                        constructionRate: p.rate,
                        constructionPoints: p.pts,
                      });
                    }}
                    className={`flex-1 px-1 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      active ? "bg-white dark:bg-slate-600 text-gray-900 dark:text-white shadow-sm" : "text-gray-500 hover:text-gray-700"
                    }`}>
                    {labels[cf]}
                  </button>
                );
              })}
            </div>
            {/* Editable LTC / Rate / Points (hidden for All Cash). Edits flip mode to "custom". */}
            {(financing.constructionFinancing ?? "hard_money") !== "cash" && (
              <div className="flex items-center gap-3 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-gray-500">LTC:</span>
                  <input type="number" step="5" min="0" max="100"
                    value={Math.round((financing.constructionLtcPct ?? 0.80) * 100)}
                    onChange={(e) => setFinancing({
                      ...financing,
                      constructionFinancing: "custom",
                      constructionLtcPct: Math.max(0, Math.min(1, Number(e.target.value) / 100)),
                    })}
                    className="w-14 px-2 py-1 text-xs bg-gray-50 dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded-lg text-gray-900 dark:text-white" />
                  <span className="text-[11px] text-gray-400">%</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-gray-500">Points:</span>
                  <input type="number" step="0.25" min="0"
                    value={financing.constructionPoints ?? 2}
                    onChange={(e) => setFinancing({
                      ...financing,
                      constructionFinancing: "custom",
                      constructionPoints: Number(e.target.value),
                    })}
                    className="w-14 px-2 py-1 text-xs bg-gray-50 dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded-lg text-gray-900 dark:text-white" />
                  <span className="text-[11px] text-gray-400">% upfront</span>
                </div>
              </div>
            )}
            <p className="text-[10px] text-gray-400 leading-snug mt-2">
              Interest accrues only on drawn balance, drawn per AIA G702 S-curve.
              ROI denominator uses weighted-avg capital deployed across the timeline,
              not peak.
            </p>
          </div>

          {/* ── Carrying costs & tax ───────────────────────────────────── */}
          <div className="mt-3 pt-3 border-t border-gray-200 dark:border-slate-700">
            <label className="text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1 block">Carrying costs &amp; tax</label>
            <NumInput
              label={property.hoaKnown || hoaOverride !== undefined ? "HOA dues" : "HOA dues (not in listing — assumed $0)"}
              value={effectiveProperty?.hoaMonthly ?? 0}
              prefix="$"
              suffix="/mo"
              onChange={(v) => setHoaOverride(v)}
            />
            <NumInput
              label="Income tax rate on profit"
              value={financing.incomeTaxRatePct ?? 37}
              suffix="%"
              step={1}
              onChange={(v) => setFinancing({ ...financing, incomeTaxRatePct: Math.min(60, v) })}
            />
            <p className="text-[10px] text-gray-400 leading-snug mt-2">
              Spec-build profit is usually ordinary income (dealer property). Sale excise tax uses WA&apos;s
              graduated REET bands for the projected sale date, per sale.
            </p>
          </div>
        </div>
  );

  const canDesign = Boolean(property.state && (property.city || property.county));
  const heroIsOneHouse = Boolean(optimizerBest && optimizerBest.form === "sfr" && optimizerBest.lots === 1);
  const codeCapSqft = zoningLimits?.far && property.lotSizeSqft ? Math.round(property.lotSizeSqft * zoningLimits.far) : null;
  const siteNeedsALook = pipeCount > 0 || (fitSqft !== null && codeCapSqft !== null && fitSqft < codeCapSqft * 0.97);
  const heroRender = renders.find((r) => r.view === "arrival") ?? renders[0];

  const researchPane = (
    <>
        {/* ── Research — neighborhood, comps, permits ──────────────────────── */}
        
        <div className="space-y-3">

          {/* Zoning rules — researched live from the city's code, cached for everyone */}
          {property.state && (property.city || property.county) && (
            <Accordion label="Zoning rules & setbacks">
              <ZoningRulesCard
                address={property.address}
                city={property.city}
                state={property.state}
                county={property.county}
                zoningCode={property.zoningCode}
                lotSizeSqft={property.lotSizeSqft}
              />
            </Accordion>
          )}

          {/* Neighborhood Context */}
          {property.neighborhood && (
            <Accordion label="Neighborhood">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-2">Home size (recent sales)</p>
                  {property.neighborhood.medianHomeSqft ? (
                    <div className="space-y-1 text-sm">
                      <div className="flex items-center gap-3">
                        <span className="text-gray-500 text-xs">Median</span>
                        <span className="font-semibold text-gray-900 dark:text-white">{property.neighborhood.medianHomeSqft.toLocaleString()} sqft</span>
                      </div>
                      <div className="flex gap-3 text-xs text-gray-500">
                        <span>P25 {property.neighborhood.p25HomeSqft?.toLocaleString()} sqft</span>
                        <span>P75 {property.neighborhood.p75HomeSqft?.toLocaleString()} sqft</span>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-gray-400 italic">Living sqft not available for recent comps.</p>
                  )}
                </div>
                {property.isKingCounty !== false && property.neighborhood.typology.total > 0 && (
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-2">Structure types nearby</p>
                    <div className="flex h-3 rounded-full overflow-hidden bg-gray-100 dark:bg-slate-700">
                      {(Object.keys(property.neighborhood.typology.counts) as TypologyBucket[])
                        .filter((b) => property.neighborhood!.typology.counts[b] > 0)
                        .map((b) => (
                          <div key={b} className={TYPOLOGY_COLORS[b]}
                            style={{ width: `${property.neighborhood!.typology.shares[b] * 100}%` }}
                            title={`${TYPOLOGY_LABELS[b]}: ${(property.neighborhood!.typology.shares[b] * 100).toFixed(1)}%`} />
                        ))}
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2">
                      {(Object.keys(property.neighborhood.typology.counts) as TypologyBucket[])
                        .filter((b) => property.neighborhood!.typology.counts[b] > 0)
                        .sort((a, b) => property.neighborhood!.typology.counts[b] - property.neighborhood!.typology.counts[a])
                        .map((b) => (
                          <span key={b} className="inline-flex items-center gap-1 text-[10px] text-gray-500">
                            <span className={`w-2 h-2 rounded-full ${TYPOLOGY_COLORS[b]}`} />
                            {TYPOLOGY_LABELS[b]} ({property.neighborhood!.typology.counts[b]})
                          </span>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            </Accordion>
          )}

          {/* Comparable sales */}
          {property.neighborhood && property.neighborhood.sales.length > 0 && (() => {
            const stratLabel = COMP_STRATEGY_LABEL[activeStrategy];
            const accordionLabel = strategyComps.isStrategyFiltered && stratLabel
              ? `${stratLabel.charAt(0).toUpperCase() + stratLabel.slice(1)} comps (${strategyComps.comps.length}${strategyComps.radiusMiles != null ? ` · ${strategyComps.radiusMiles} mi` : ""})`
              : `Comparable sales (${strategyComps.comps.length})`;
            return (
            <Accordion label={accordionLabel}>
              <div className="overflow-x-auto -mx-5 px-5">
                {/* Fallback notice */}
                {!strategyComps.isStrategyFiltered && activeStrategy && activeStrategy !== "pass" && stratLabel && (
                  <div className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/40 px-3 py-2 rounded-lg mb-3">
                    No {stratLabel} comps found within 1 mi — showing all nearby sales
                  </div>
                )}
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wider text-gray-400 border-b border-gray-100 dark:border-slate-700">
                      <th className="py-2 pr-3 font-medium">Address</th>
                      <th className="py-2 pr-3 font-medium">Sold</th>
                      <th className="py-2 pr-3 font-medium text-right">Price</th>
                      <th className="py-2 pr-3 font-medium text-right">Sqft</th>
                      <th className="py-2 pr-3 font-medium text-right">$/sqft</th>
                      <th className="py-2 pr-3 font-medium">Signal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {strategyComps.comps.map((c) => {
                      // Determine the signal badge for this comp
                      const currentYear = new Date().getFullYear();
                      const isFlip = c.buyHoldMonths !== undefined && c.buyHoldMonths >= 6 && c.buyHoldMonths <= 24;
                      const isNewBuild = !!c.isNewConstructionAtSale;
                      const isOlder = !!(c.yearBuilt && c.yearBuilt < currentYear - 15);
                      let signalBadge: React.ReactNode = null;
                      if (activeStrategy === "fresh_build" || activeStrategy === "split_build") {
                        signalBadge = isNewBuild
                          ? <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-green-100 text-green-700">New build</span>
                          : <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-gray-100 text-gray-500">Resale</span>;
                      } else if (activeStrategy === "flip_fix") {
                        signalBadge = isFlip
                          ? <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 text-amber-700" title={`Held ${c.buyHoldMonths} mo`}>Flip ({c.buyHoldMonths}mo)</span>
                          : isOlder
                          ? <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-orange-50 text-orange-600">Older ({c.yearBuilt})</span>
                          : <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-gray-100 text-gray-500">General</span>;
                      } else {
                        signalBadge = (
                          <span className={`inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full text-white ${TYPOLOGY_COLORS[c.typology]}`}>
                            {TYPOLOGY_LABELS[c.typology]}
                          </span>
                        );
                      }
                      return (
                        <tr
                          key={c.pin + c.saleDate}
                          className="border-b border-gray-50 dark:border-slate-700/50 last:border-0 hover:bg-blue-50/50 dark:hover:bg-blue-900/10 transition-colors cursor-pointer"
                          onClick={() => c.sourceUrl && window.open(c.sourceUrl, "_blank", "noopener,noreferrer")}
                        >
                          <td className="py-2 pr-3">
                            <span className="text-blue-600 dark:text-blue-400 inline-flex items-center gap-1">
                              {c.address.split(",")[0]} <ExternalLink size={9} className="opacity-60 flex-shrink-0" />
                            </span>
                            <div className="flex items-center gap-1.5">
                              {c.parcelViewerUrl && (
                                <a
                                  href={c.parcelViewerUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="text-[10px] text-gray-400 hover:text-blue-500 underline"
                                >
                                  parcel
                                </a>
                              )}
                              {c.distanceMiles != null && (
                                <span className="text-[10px] text-gray-400">{c.distanceMiles} mi</span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 pr-3 text-gray-600 dark:text-gray-400">{formatSaleDate(c.saleDate)}</td>
                          <td className="py-2 pr-3 text-right font-medium text-gray-900 dark:text-white">{formatCurrency(c.salePrice)}</td>
                          <td className="py-2 pr-3 text-right text-gray-600">{c.sqftLiving ? c.sqftLiving.toLocaleString() : "—"}</td>
                          <td className="py-2 pr-3 text-right text-gray-600">{c.pricePerSqft ? `$${c.pricePerSqft}` : "—"}</td>
                          <td className="py-2 pr-3">{signalBadge}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Accordion>
            );
          })()}

          {/* Permit Radar */}
          {property.lat && property.lng && (
            <Accordion label="Permit activity nearby">
              <PermitRadar lat={property.lat} lng={property.lng} address={property.address} city={property.city} />
            </Accordion>
          )}

        </div>

        {/* ── Strategy Workbench (legacy engine) ───────────────────────────────
            Collapsed at the bottom: the scenario optimizer above is the single
            source of truth. Kept for per-strategy manual overrides and the
            townhome / multi-family wizards. */}
        <div className="mt-3">
        <Accordion label="Advanced — classic strategy calculator & manual overrides">

        {/* ── Strategy Rail ──────────────────────────────────────────────────── */}
        <div className="flex gap-2 overflow-x-auto scrollbar-hide mb-4 pb-1 -mx-4 px-4">
          {STRATEGY_ORDER.map((s) => (
            <StrategyPill
              key={s}
              strategy={s}
              analysis={allResults[s] ?? null}
              isActive={activeStrategy === s}
              isBest={s === recommended && (allResults[s]?.profit ?? 0) > 0}
              onClick={() => setActiveStrategy(s)}
            />
          ))}
        </div>

        {/* ── Active Strategy Detail ─────────────────────────────────────────── */}
        <div className="mb-5">
          {activeStrategy === "townhome" && townhomeAnalysis ? (
            <TownhomeDetail
              property={effectiveProperty!}
              inputs={townhomeInputs}
              onInputChange={(updates) => setTownhomeInputs((prev) => ({ ...prev, ...updates }))}
              analysis={townhomeAnalysis}
              isBest={isBest}
            />
          ) : activeStrategy === "multifamily" && mfAnalysis ? (
            <MultiFamilyDetail
              property={effectiveProperty!}
              inputs={mfInputs}
              onInputChange={(updates) => setMfInputs((prev) => ({ ...prev, ...updates }))}
              analysis={mfAnalysis}
              isBest={isBest}
              rentCompsLoading={rentCompsLoading}
              onFetchRentComps={fetchRentComps}
              rentCompsSource={rentCompsSource}
            />
          ) : activeAnalysis && activeStrategy !== "pass" ? (
            (() => {
              const sellInfo = getSellInfo(activeStrategy);
              const sourceLabel: Record<string, string> = {
                neighborhood_new: "new-construction comps",
                neighborhood_resale: "existing-home resale comps",
                neighborhood_all: "all nearby comps",
                zip_premium: `ZIP ${sellInfo?.zip ?? "?"} baseline`,
                flat_fallback: "national flat estimate",
              };
              const sellSource: "neighborhood" | "wa_fallback" =
                sellInfo?.source === "flat_fallback" ? "wa_fallback" : "neighborhood";
              const sellHint = sellInfo
                ? sellInfo.source === "flat_fallback"
                  ? sourceLabel.flat_fallback
                  : sellInfo.source === "zip_premium"
                  ? `ZIP ${sellInfo.zip ?? "?"} baseline × ${sellInfo.multiplier.toFixed(2)}×`
                  : `${sellInfo.compCount} ${sourceLabel[sellInfo.source]} @ $${sellInfo.neighborhoodMedianPpsf}/sqft median`
                : "—";
              return (
                <ExistingStrategyDetail
                  key={`${activeStrategy}-${qualityTier}`}
                  analysis={activeAnalysis}
                  isBest={isBest}
                  override={strategyOverrides[activeStrategy]}
                  onCommitOverride={(field, v) => updateOverride(activeStrategy, field, v)}
                  onResetOverride={() =>
                    setStrategyOverrides((prev) => {
                      const next = { ...prev };
                      delete next[activeStrategy];
                      return next;
                    })
                  }
                  defaultSellPpsf={sellInfo?.value ?? 425}
                  defaultSellSource={sellSource}
                  defaultSellHint={sellHint}
                  redfinUrl={getRedfin()}
                />
              );
            })()
          ) : null}
        </div>

        </Accordion>
        </div>


    </>
  );

  const TABS: { id: PageTab; label: string; flag?: boolean }[] = [
    { id: "numbers", label: "Numbers" },
    { id: "site", label: "Site", flag: siteNeedsALook },
    { id: "design", label: "Design" },
    { id: "research", label: "Research" },
  ];

  /** The page body: verdict rail on the left (top on a phone), tabs beside it. */
  const pageShell = (
    parts: { verdict: React.ReactNode; checks: React.ReactNode; numbers: React.ReactNode; assumptions: React.ReactNode; plays: React.ReactNode } | null,
  ) => (
    <div className="lg:grid lg:grid-cols-[minmax(340px,400px)_minmax(0,1fr)] lg:items-start lg:gap-6">
      <aside aria-label="Verdict" className="space-y-3 lg:sticky lg:top-[76px] lg:max-h-[calc(100vh-92px)] lg:overflow-y-auto lg:pb-2 lg:pr-1">
        {parts ? (
          <>
            {parts.verdict}
            {parts.checks}
          </>
        ) : (
          <div className="rounded-3xl bg-white p-5 text-sm text-gray-600 dark:bg-slate-800 dark:text-gray-300">Working out the best plan for this lot…</div>
        )}
        {heroRender && (
          <button
            onClick={() => openTab("design")}
            className="group relative block w-full overflow-hidden rounded-2xl border border-gray-100 text-left dark:border-slate-700"
            aria-label="Open the concept renderings"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/render/image?id=${heroRender.id}`} alt="Concept rendering of a house on this lot" className="aspect-[16/9] w-full object-cover" loading="lazy" />
            <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/75 to-transparent px-3 pb-2.5 pt-8 text-xs font-semibold text-white">
              <span>Concept renderings · {renders.length} view{renders.length === 1 ? "" : "s"}</span>
              <span className="rounded-lg bg-white/95 px-2 py-1 text-gray-900 group-hover:bg-white">Open</span>
            </span>
          </button>
        )}
      </aside>

      <div className="mt-4 min-w-0 lg:mt-0">
        <div
          id={TABS_ID}
          role="tablist"
          aria-label="Property sections"
          className="sticky top-0 z-30 -mx-4 flex scroll-mt-0 gap-1 overflow-x-auto bg-gray-50/95 px-4 py-2 backdrop-blur scrollbar-hide dark:bg-slate-900/95 md:top-[65px] md:scroll-mt-[65px] lg:mx-0 lg:px-0"
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`pane-${t.id}`}
              onClick={() => openTab(t.id)}
              className={`relative min-h-[44px] flex-1 whitespace-nowrap rounded-xl px-4 text-sm font-semibold transition-colors ${
                tab === t.id
                  ? "bg-gray-900 text-white dark:bg-white dark:text-gray-900"
                  : "bg-white text-gray-700 hover:bg-gray-100 dark:bg-slate-800 dark:text-gray-200 dark:hover:bg-slate-700"
              }`}
            >
              {t.label}
              {t.flag && (
                <span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-amber-500 align-middle" aria-label="needs a look" />
              )}
            </button>
          ))}
        </div>

        <div role="tabpanel" id="pane-numbers" aria-labelledby="tab-numbers" hidden={tab !== "numbers"} className="pt-2">
          {parts ? (
            <>
              {parts.numbers}
              {parts.assumptions}
              {parts.plays}
            </>
          ) : null}
        </div>

        <div role="tabpanel" id="pane-site" aria-labelledby="tab-site" hidden={tab !== "site"} className="pt-2">
          {canDesign ? (
            <SitePanel
              design={design}
              lotSqft={property.lotSizeSqft}
              zoningCode={property.zoningCode}
              limits={zoningLimits}
              limitsSource={
                zoning.record
                  ? zoning.record.tier === "verified"
                    ? "Verified by hand against the code"
                    : zoning.record.tier === "researched"
                      ? "Read from the city's code, not hand-verified"
                      : "Estimate from LandMath's built-in table"
                  : null
              }
              codeCapSqft={codeCapSqft}
              verdictSqft={heroIsOneHouse ? optimizerBest!.totalBuildSqft : null}
              onEditDesign={() => openTab("design")}
            />
          ) : (
            <p className="rounded-2xl bg-white p-5 text-sm text-gray-600 dark:bg-slate-800 dark:text-gray-300">The site can&apos;t be drawn without a city or county for this address.</p>
          )}
        </div>

        {/* The studio stays mounted while hidden: it does the site lookup the verdict is sized by. */}
        <div role="tabpanel" id="pane-design" aria-labelledby="tab-design" hidden={tab !== "design"} className="pt-2">
          {canDesign ? (
            <div className="rounded-2xl border border-gray-100 bg-white p-4 dark:border-slate-700 dark:bg-slate-800 md:p-5">
              <div className="mb-4">
                <h2 className="text-base font-semibold text-gray-900 dark:text-white">Design and renderings</h2>
                <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300">Pick a design, check the plan, then generate each view.</p>
              </div>
              <ConceptRenderings
                propertyKey={planKeyFor(property)}
                address={property.address}
                city={property.city}
                state={property.state}
                county={property.county}
                zoningCode={property.zoningCode}
                lotSizeSqft={property.lotSizeSqft}
                lat={property.lat}
                lng={property.lng}
                suggestedSqft={heroIsOneHouse ? optimizerBest!.totalBuildSqft : undefined}
                onRenders={setRenders}
                onDesign={setDesign}
              />
            </div>
          ) : (
            <p className="rounded-2xl bg-white p-5 text-sm text-gray-600 dark:bg-slate-800 dark:text-gray-300">Renderings need a city or county for this address.</p>
          )}
        </div>

        <div role="tabpanel" id="pane-research" aria-labelledby="tab-research" hidden={tab !== "research"} className="pt-2">
          {researchPane}
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-gray-50 dark:bg-slate-900">
      <Navigation />

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 pb-28 md:pb-8 lg:max-w-[1280px] lg:px-8">

        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <button onClick={() => router.push("/")} className="p-2 hover:bg-gray-200 dark:hover:bg-slate-700 rounded-lg">
              <ArrowLeft size={20} className="text-gray-600 dark:text-gray-400" />
            </button>
            <div>
              <h1 className="text-base font-bold text-gray-900 dark:text-white leading-tight">{property.address}</h1>
              <p className="text-xs text-gray-500">{property.city}, {property.state} {property.zip} · {property.county} Co.</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => openTab("design")}
              title="See what could be built here"
              className="flex items-center gap-1.5 px-3 py-2 bg-gray-900 dark:bg-white rounded-xl text-xs font-semibold text-white dark:text-gray-900 hover:bg-gray-700"
            >
              <Sparkles size={14} />
              <span className="hidden sm:inline">Design</span>
            </button>
            <DownloadReportButton address={property.address} />
            <button onClick={handleShare} className="flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl text-xs font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50">
              {shareCopied ? <Check size={14} className="text-emerald-600" /> : <Share2 size={14} />}
              <span className="hidden sm:inline">{shareCopied ? "Link copied" : "Share"}</span>
            </button>
          </div>
        </div>

        {/* Property stats bar */}
        <div className="flex gap-2 overflow-x-auto scrollbar-hide mb-5 pb-1">
          {/* Ask price — editable chip */}
          <AskPriceChip
            listingPrice={property.listingPrice}
            priceSource={property.priceSource}
            override={listPriceOverride}
            onOverride={setListPriceOverride}
          />
          {/* Cross-check signals — surface Zestimate, last-sold, list date, and
              a "verify on Redfin" link right next to the editable price so the
              user can sanity-check before underwriting. Especially important
              when APIllow returns a stale or wrong number (e.g. last-sold price
              instead of current list). */}
          <PriceCrossCheckChip property={property} />
          {[
            { label: "Lot", value: `${property.lotSizeSqft.toLocaleString()} sqft` },
            { label: "Zone", value: property.zoningCode },
            { label: "Home", value: `${property.beds}bd/${property.baths}ba` },
            { label: "Built", value: property.yearBuilt.toString() },
          ].map((s) => (
            <div key={s.label} className="flex-shrink-0 bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 rounded-xl px-3 py-2">
              <p className="text-[10px] text-gray-400">{s.label}</p>
              <p className="text-xs font-bold text-gray-900 dark:text-white">{s.value}</p>
            </div>
          ))}
        </div>

        {/* Non-KC banner */}
        {property.isKingCounty === false && (
          <div className="mb-5 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800/40 rounded-2xl p-4 flex items-start gap-3">
            <Info size={16} className="text-blue-600 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-blue-800 dark:text-blue-300 leading-relaxed">
              <strong>Limited data outside King County.</strong> Parcel GIS, typology chart, and assessor roll are KC-only.
              Pricing uses Nominatim + APIllow. Verify zoning with the local assessor before deciding.
            </p>
          </div>
        )}

        {/* Shared-view banner: whose numbers these are, and any drift since. */}
        {shared && planKey === planKeyFor(shared.loc) && (
          <div className="mb-5 bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800/40 rounded-2xl p-4 flex items-start gap-3">
            <Users size={16} className="text-indigo-600 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-indigo-900 dark:text-indigo-200 leading-relaxed">
              <strong>Shared analysis.</strong> This opens with the sender&apos;s plan, ask price and assumptions. Anything you change stays on your device.
              {shared.ref && optimizerBest && optimizerBest.id === (shared.plan.planId ?? optimizerBest.id) &&
                Math.abs(optimizerBest.financials.profit - shared.ref.profit) > Math.max(1000, Math.abs(shared.ref.profit) * 0.01) && (
                <> When it was shared, this plan showed {formatCurrency(shared.ref.profit)}; today&apos;s parcel and comp data gives {formatCurrency(optimizerBest.financials.profit)}.</>
              )}
            </p>
          </div>
        )}

        {/* ── Verdict rail + tabbed sections ──────────────────────────────────
            The board prices the scenarios and hands its parts to pageShell,
            which pins the verdict on wide screens and stacks it on phones. */}
        {effectiveProperty && planReady ? (
          <ScenarioBoard
            key={planReadyKey}
            initialPlanId={boardSeed.planId}
            initialOverrides={boardSeed.overrides}
            onPlanIdChange={setPlanId}
            planSaved={planKey != null && !!savedPlans[planKey]?.planId}
            property={effectiveProperty}
            zoning={zoning.record}
            zoningResearching={zoning.researching}
            site={siteCap}
            siteChecking={design?.checking ?? canDesign}
            tier={qualityTier}
            costPerSqft={costPerSqft}
            financing={financing}
            onCostPerSqftChange={setCostPerSqft}
            onFinancingChange={setFinancing}
            onBestChange={setOptimizerBest}
            onOverridesChange={setQuickPins}
            moreAssumptions={moreAssumptions}
            onVisualize={canDesign ? () => openTab("design") : undefined}
            renderLayout={pageShell}
            onOpenSite={() => openTab("site")}
          />
        ) : (
          pageShell(null)
        )}

        {/* Hidden LenderReport for PDF */}
        {coreAnalyses.length > 0 && (() => {
          const bestAnalysis = coreAnalyses.find((a) => a.strategy === recommended) ?? coreAnalyses[0];
          return (
            <div style={{ position: "absolute", left: "-9999px", top: 0, pointerEvents: "none", zIndex: -1 }}>
              <LenderReport analysis={bestAnalysis} />
            </div>
          );
        })()}
      </main>
    </div>
  );
}

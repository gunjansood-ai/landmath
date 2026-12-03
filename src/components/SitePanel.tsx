"use client";

/**
 * SitePanel — the land itself: the to-scale plan on the real parcel outline,
 * what the lot can hold and which limit decides it, and the site facts that
 * can change a deal (slope, streets, utility mains).
 *
 * Read-only. Everything here comes from the design studio's plan, so the
 * Site tab, the verdict and the renderings all describe the same lot.
 */

import { AlertTriangle, Loader2, PencilRuler } from "lucide-react";
import type { DesignSummary } from "@/components/ConceptRenderings";

interface Props {
  design: DesignSummary | null;
  lotSqft: number;
  zoningCode: string;
  /** Zoning limits in use, and a phrase for where they came from. */
  limits: { far: number | null; coveragePct: number | null; heightFt: number | null } | null;
  limitsSource: string | null;
  /** Most floor area the code allows for one house on this lot. */
  codeCapSqft: number | null;
  /** Size the verdict is pricing for one new house, when that's the plan. */
  verdictSqft: number | null;
  onEditDesign: () => void;
}

const fmt = (n: number) => Math.round(n).toLocaleString();

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-gray-100 bg-white px-3.5 py-3 dark:border-slate-700 dark:bg-slate-800">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{label}</p>
      <div className="mt-1 text-sm leading-snug text-gray-900 dark:text-gray-100">{children}</div>
    </div>
  );
}

export default function SitePanel({ design, lotSqft, zoningCode, limits, limitsSource, codeCapSqft, verdictSqft, onEditDesign }: Props) {
  const plan = design?.plan ?? null;
  const picks = design?.picks ?? null;
  const fit = design?.fitSqft ?? null;
  const pipes = design?.pipes ?? [];
  const pipeNames = [...new Set(pipes.map((p) => `${p.diameterIn ? `${p.diameterIn}-inch ` : ""}${p.kind === "storm" ? "storm drain" : p.kind === "sewer" ? "sewer main" : "water main"}`))];
  const pipesCost = fit !== null && design?.fitNoPipesSqft != null ? Math.max(0, design.fitNoPipesSqft - fit) : 0;
  const tight = fit !== null && codeCapSqft !== null && fit < codeCapSqft * 0.97;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-gray-100 bg-white p-4 dark:border-slate-700 dark:bg-slate-800 md:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-gray-900 dark:text-white">The site</h2>
            <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300">
              {design?.outlined
                ? `Drawn to scale from the recorded parcel outline${design.parcelSource ? ` (${design.parcelSource})` : ""}.`
                : "Drawn to scale as a rectangle: no recorded outline is available for this address yet."}
            </p>
          </div>
          <button
            onClick={onEditDesign}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-gray-200 dark:hover:bg-slate-700"
          >
            <PencilRuler size={14} /> Change the design
          </button>
        </div>

        {design?.checking && (
          <p className="mt-3 flex items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:bg-blue-900/20 dark:text-blue-200">
            <Loader2 size={13} className="shrink-0 animate-spin" /> Looking up the lot&apos;s outline, slope, streets and utilities. This takes a few seconds.
          </p>
        )}

        {design?.svg ? (
          <div
            className="mx-auto mt-4 max-w-2xl overflow-hidden rounded-xl border border-gray-100 bg-white dark:border-slate-700 [&>svg]:h-auto [&>svg]:w-full"
            role="img"
            aria-label="Site plan showing the lot outline, setbacks, house position and any utility mains"
            // Built by sitePlanSvg() from numbers and XML-escaped street names.
            dangerouslySetInnerHTML={{ __html: design.svg }}
          />
        ) : (
          !design?.checking && (
            <p className="mt-4 rounded-xl bg-gray-50 px-4 py-6 text-center text-sm text-gray-600 dark:bg-slate-700/40 dark:text-gray-300">
              The plan appears once the setbacks for {zoningCode || "this zone"} are known. Enter them in the Design tab to draw it now.
            </p>
          )
        )}
        {plan && (
          <p className="mt-2 text-center text-xs text-gray-500 dark:text-gray-400">
            Dashed line: setback envelope. Coloured dash-dot lines: city utility mains, with the strip kept clear of buildings.
          </p>
        )}
      </div>

      {/* What the lot can hold */}
      <div className="rounded-2xl border border-gray-100 bg-white p-4 dark:border-slate-700 dark:bg-slate-800 md:p-5">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">What this lot can hold</h3>
        <dl className="mt-3 divide-y divide-gray-100 text-sm dark:divide-slate-700">
          <div className="flex items-baseline justify-between gap-4 py-2">
            <dt className="text-gray-600 dark:text-gray-300">
              Zoning allows{limits?.far ? ` (floor-area ratio ${limits.far})` : ""}
            </dt>
            <dd className="shrink-0 font-semibold tabular-nums text-gray-900 dark:text-white">{codeCapSqft ? `${fmt(codeCapSqft)} sqft` : "not known yet"}</dd>
          </div>
          {design && design.fitOptions.length > 0 ? (
            design.fitOptions.map((o) => (
              <div key={o.label} className="flex items-baseline justify-between gap-4 py-2">
                <dt className={o.best ? "font-medium text-gray-900 dark:text-white" : "text-gray-600 dark:text-gray-300"}>
                  Fits: {o.label}
                  {o.best && design.fitOptions.length > 1 ? <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">best fit</span> : null}
                </dt>
                <dd className="shrink-0 font-semibold tabular-nums text-gray-900 dark:text-white">{fmt(o.sqft)} sqft</dd>
              </div>
            ))
          ) : (
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="text-gray-600 dark:text-gray-300">Fits on the real lot</dt>
              <dd className="shrink-0 font-semibold tabular-nums text-gray-900 dark:text-white">
                {design?.outlined === false ? "not tested (no outline)" : "checking"}
              </dd>
            </div>
          )}
          {pipesCost >= 150 && (
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="text-gray-600 dark:text-gray-300">The utility mains cost the best fit</dt>
              <dd className="shrink-0 font-semibold tabular-nums text-gray-900 dark:text-white">{fmt(pipesCost)} sqft</dd>
            </div>
          )}
          {verdictSqft !== null && (
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="font-semibold text-gray-900 dark:text-white">The verdict prices</dt>
              <dd className="shrink-0 font-bold tabular-nums text-gray-900 dark:text-white">{fmt(verdictSqft)} sqft</dd>
            </div>
          )}
        </dl>
        {tight && (
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900 dark:bg-amber-900/20 dark:text-amber-100">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              Even the best design tested holds less than the zoning allows. The plan only tries straight-walled blocks, so an angled house or
              another level could recover more. If your architect can fit more, type a build size in Assumptions.
            </span>
          </p>
        )}
      </div>

      {/* Site facts */}
      <div className="grid gap-3 sm:grid-cols-2">
        <Fact label="Lot">
          {fmt(lotSqft)} sqft on record
          {design?.parcelAreaSqft ? <span className="text-gray-600 dark:text-gray-300"> · {fmt(design.parcelAreaSqft)} sqft as drawn</span> : null}
          {plan ? <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300">About {Math.round(plan.lot.w)} ft across and {Math.round(plan.lot.d)} ft deep at its widest</p> : null}
        </Fact>
        <Fact label="Zoning limits">
          {limits && (limits.far || limits.coveragePct || limits.heightFt) ? (
            <>
              {[limits.far ? `floor-area ratio ${limits.far}` : null, limits.coveragePct ? `${limits.coveragePct}% coverage` : null, limits.heightFt ? `${limits.heightFt} ft tall` : null]
                .filter(Boolean)
                .join(", ")}
              {limitsSource ? <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300">{limitsSource}</p> : null}
            </>
          ) : (
            "Not known for this zone yet"
          )}
        </Fact>
        <Fact label="Slope">
          {design?.slope ? (
            design.slope.pct < 3 ? (
              "Close to level"
            ) : (
              <>
                About a {design.slope.pct}% grade, uphill toward the {design.slope.uphill}
                {picks && (Math.abs(picks.crossRiseFt) >= 1.5 || Math.abs(picks.depthRiseFt) >= 1.5) ? (
                  <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300">
                    {Math.abs(picks.crossRiseFt) >= 1.5 ? `${Math.round(Math.abs(picks.crossRiseFt))} ft higher on the ${picks.crossRiseFt > 0 ? "right" : "left"}` : ""}
                    {Math.abs(picks.crossRiseFt) >= 1.5 && Math.abs(picks.depthRiseFt) >= 1.5 ? ", " : ""}
                    {Math.abs(picks.depthRiseFt) >= 1.5 ? `${Math.round(Math.abs(picks.depthRiseFt))} ft higher at the ${picks.depthRiseFt > 0 ? "back" : "street"}` : ""}
                    , facing the house from the street
                  </p>
                ) : null}
              </>
            )
          ) : design?.checking ? (
            "Measuring"
          ) : (
            "Not measured"
          )}
        </Fact>
        <Fact label="Streets">
          {picks ? (
            <>
              House faces {picks.frontStreetName || "the front street"}
              {picks.cornerLot && picks.sideStreetName ? <span className="text-gray-600 dark:text-gray-300"> · {picks.sideStreetName} on the {picks.sideStreetOn}</span> : null}
              {!design?.streetConfirmed ? <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300">Street side not confirmed from road data</p> : null}
            </>
          ) : (
            "Checking"
          )}
        </Fact>
        <div className="sm:col-span-2">
          <Fact label="City utility mains">
            {pipes.length > 0 ? (
              <>
                {pipes.length} cross the lot: {pipeNames.join(", ")}.
                <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300">
                  The house is kept {design?.clearFt ?? 10} ft clear of each line. That clearance is an assumption: the recorded easement in the title
                  report sets the real no-build width, and the city may want a main moved or protected.
                </p>
              </>
            ) : design?.checking ? (
              "Checking"
            ) : design?.pipesChecked && design.outlined ? (
              "None shown crossing the lot on the city's utility map. Recorded easements can still exist; check the title report."
            ) : (
              "Not checked: this city's utility map isn't connected yet. Check the title report for easements."
            )}
          </Fact>
        </div>
      </div>

      {plan && plan.warnings.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-800/50 dark:bg-amber-900/20">
          <h3 className="text-sm font-semibold text-amber-950 dark:text-amber-100">Things to know about this plan</h3>
          <ul className="mt-2 space-y-2">
            {plan.warnings.map((w) => (
              <li key={w} className="flex items-start gap-2 text-xs leading-relaxed text-amber-900 dark:text-amber-100">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" /> <span>{w}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

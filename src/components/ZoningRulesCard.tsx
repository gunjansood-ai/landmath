"use client";

/**
 * Zoning rules for this property's district — setbacks, height, coverage —
 * read live from the city's code and shared through the research cache.
 *
 * First visit to a new district: the app researches it (a few minutes) and
 * saves it. Every later visit, by anyone, is instant. Each number shows the
 * code section it came from, and a badge says how far to trust it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ExternalLink, Loader2, Pencil, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import type { ZoningAnswer } from "@/lib/research/service";
import {
  DIMENSION_KEYS,
  DIMENSION_LABELS,
  type Cited,
  type DimensionKey,
  type ResearchTier,
  type ZoningRecord,
} from "@/lib/research/types";

interface Props {
  address: string;
  city: string;
  state: string;
  county: string;
  zoningCode: string;
  lotSizeSqft: number;
}

const TOKEN_KEY = "landmath-research-token";
const POLL_MS = 10_000;

const TIER_STYLE: Record<ResearchTier, { label: string; cls: string; help: string }> = {
  verified: {
    label: "Verified",
    cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300",
    help: "A person checked these numbers against the current code.",
  },
  researched: {
    label: "Researched",
    cls: "bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
    help: "Read from the city's code by LandMath. Confirm with the city before relying on them.",
  },
  estimated: {
    label: "Estimated",
    cls: "bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300",
    help: "Partial data carried over from LandMath's built-in table.",
  },
};

function fmt(key: DimensionKey, v: number | null): string {
  if (v === null) return "—";
  const unit = DIMENSION_LABELS[key].unit;
  if (unit === "ft") return `${v} ft`;
  if (unit === "%") return `${v}%`;
  return String(v);
}

function fmtDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function Citation({ c, quiet }: { c?: Pick<Cited<unknown>, "section" | "url">; quiet?: boolean }) {
  if (!c?.section && !c?.url) {
    return quiet ? null : <span className="text-[11px] text-gray-300 dark:text-slate-600">no citation</span>;
  }
  const text = c.section ?? "source";
  return c.url ? (
    <a
      href={c.url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 hover:underline"
    >
      {text}
      <ExternalLink size={10} />
    </a>
  ) : (
    <span className="text-[11px] text-gray-500 dark:text-slate-400">{text}</span>
  );
}

export default function ZoningRulesCard({ address, city, state, county, zoningCode, lotSizeSqft }: Props) {
  const [answer, setAnswer] = useState<ZoningAnswer | null>(null);
  const [busy, setBusy] = useState<"loading" | "researching" | null>("loading");
  const [error, setError] = useState<string | null>(null);
  const [zoneInput, setZoneInput] = useState("");
  const [zone, setZone] = useState(zoningCode ?? "");
  const [editing, setEditing] = useState<DimensionKey | null>(null);
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const autoStarted = useRef<string | null>(null);

  const query = useCallback(
    (z: string) => {
      const p = new URLSearchParams({ state, city: city ?? "", county: county ?? "" });
      if (z) p.set("zone", z);
      if (lotSizeSqft) p.set("lot", String(Math.round(lotSizeSqft)));
      return p;
    },
    [state, city, county, lotSizeSqft],
  );

  const load = useCallback(
    async (z: string): Promise<ZoningAnswer | null> => {
      try {
        const res = await fetch(`/api/research/zoning?${query(z)}`, { cache: "no-store" });
        const data = (await res.json()) as ZoningAnswer & { error?: string };
        if (!res.ok && !data.status) throw new Error(data.error ?? `HTTP ${res.status}`);
        setAnswer(data);
        setError(null);
        return data;
      } catch (e) {
        setError((e as Error).message);
        return null;
      }
    },
    [query],
  );

  const research = useCallback(
    async (z: string, force = false) => {
      setBusy("researching");
      setError(null);
      try {
        const res = await fetch("/api/research/zoning", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            state,
            city,
            county,
            zone: z || undefined,
            address: z ? undefined : address,
            lotSqft: lotSizeSqft || undefined,
            force,
            // An explicit re-research asks for the more thorough model.
            deep: force,
          }),
        });
        const data = (await res.json()) as ZoningAnswer & { error?: string };
        if (!data.status) throw new Error(data.error ?? `HTTP ${res.status}`);
        setAnswer(data);
        // Research can discover the zone from the address.
        if (data.record?.zone && !z) setZone(data.record.zone);
        if (data.status === "error" || data.status === "capped") setError(data.reason ?? "Research failed");
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [state, city, county, address, lotSizeSqft],
  );

  // Initial lookup; start research automatically the first time a district is seen.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setBusy("loading");
      const data = await load(zone);
      if (cancelled) return;
      setBusy(null);
      const sig = `${state}|${city}|${zone}|${Math.round(lotSizeSqft || 0)}`;
      if (data?.status === "needs_research" && autoStarted.current !== sig) {
        autoStarted.current = sig;
        void research(zone);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [zone, state, city, lotSizeSqft, load, research]);

  // Someone else's run is in flight — wait for it.
  useEffect(() => {
    if (answer?.status !== "pending" || busy) return;
    const t = setInterval(() => void load(zone), POLL_MS);
    return () => clearInterval(t);
  }, [answer?.status, busy, zone, load]);

  const saveEdit = async (field: DimensionKey, value: number | undefined) => {
    if (!answer?.key) return;
    setSaving(true);
    try {
      const send = (token: string | null) =>
        fetch("/api/research/zoning", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...(token ? { "x-research-token": token } : {}) },
          body: JSON.stringify({ key: answer.key, field, value, lotSqft: lotSizeSqft || undefined }),
        });
      let token: string | null = null;
      try {
        token = localStorage.getItem(TOKEN_KEY);
      } catch {}
      let res = await send(token);
      if (res.status === 401) {
        const entered = window.prompt("Admin token for editing shared zoning data:")?.trim();
        if (!entered) return;
        res = await send(entered);
        if (res.ok) {
          try {
            localStorage.setItem(TOKEN_KEY, entered);
          } catch {}
        }
      }
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setEditing(null);
      await load(zone);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  if (busy === "loading" && !answer) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-slate-400">
        <Loader2 size={14} className="animate-spin" /> Checking zoning rules…
      </div>
    );
  }

  if (busy === "researching") {
    return (
      <div className="rounded-xl bg-blue-50 dark:bg-blue-900/20 p-4">
        <div className="flex items-center gap-2 text-sm font-medium text-blue-800 dark:text-blue-200">
          <Loader2 size={14} className="animate-spin" />
          Reading {city || county}&apos;s zoning code{zone ? ` for ${zone}` : ""}…
        </div>
        <p className="mt-1 text-xs text-blue-700/80 dark:text-blue-300/80">
          The first lookup for a district takes a few minutes: LandMath opens the city&apos;s code, checks for recent
          ordinances and records each number with its section. After that it&apos;s instant for everyone.
        </p>
      </div>
    );
  }

  if (answer?.status === "pending") {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-slate-300">
        <Loader2 size={14} className="animate-spin" /> Research for this district is already running. This page will
        update when it finishes.
      </div>
    );
  }

  if (!answer || answer.status === "needs_zone" || (!answer.record && answer.status !== "ready")) {
    const noZone = !zone;
    return (
      <div className="space-y-3">
        {error && (
          <p className="flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {error}
          </p>
        )}
        {noZone ? (
          <>
            <p className="text-sm text-gray-600 dark:text-slate-300">
              No zoning district is on file for this property. Enter the zone code from the city&apos;s zoning map, or
              let LandMath try to find it from the address.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={zoneInput}
                onChange={(e) => setZoneInput(e.target.value)}
                placeholder="Zone code, e.g. R-5"
                className="w-40 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm"
              />
              <button
                onClick={() => zoneInput.trim() && setZone(zoneInput.trim())}
                disabled={!zoneInput.trim()}
                className="rounded-lg bg-gray-900 dark:bg-white px-3 py-1.5 text-xs font-semibold text-white dark:text-gray-900 disabled:opacity-40"
              >
                Use this zone
              </button>
              <button
                onClick={() => void research("")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 dark:border-slate-600 px-3 py-1.5 text-xs font-semibold text-gray-700 dark:text-slate-200"
              >
                <Search size={12} /> Find it from the address
              </button>
            </div>
          </>
        ) : (
          <button
            onClick={() => void research(zone, true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gray-900 dark:bg-white px-3 py-1.5 text-xs font-semibold text-white dark:text-gray-900"
          >
            <RefreshCw size={12} /> Research {zone} now
          </button>
        )}
      </div>
    );
  }

  const record: ZoningRecord = answer.record!;
  const resolved = answer.resolved;
  const tier = TIER_STYLE[record.tier];
  const rules = record.rules;
  const incomplete = resolved ? !resolved.complete : true;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${tier.cls}`} title={tier.help}>
          {record.tier === "verified" && <ShieldCheck size={11} />}
          {tier.label}
        </span>
        <span className="text-sm font-semibold text-gray-900 dark:text-white">
          {record.city || `${record.county} County`} · {record.zone}
        </span>
        {rules.zoneName && <span className="text-xs text-gray-500 dark:text-slate-400">{rules.zoneName}</span>}
        <span className="ml-auto text-[11px] text-gray-400">
          {record.tier === "verified" && record.verifiedAt ? `verified ${fmtDate(record.verifiedAt)}` : `read ${fmtDate(record.fetchedAt)}`}
        </span>
        <button
          onClick={() => void research(zone, true)}
          title="Read the city's code again now, with the more thorough model"
          className="inline-flex items-center gap-1 rounded-md border border-gray-200 dark:border-slate-600 px-2 py-1 text-[11px] font-medium text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700"
        >
          <RefreshCw size={11} /> Re-research
        </button>
      </div>

      {error && (
        <p className="flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {answer.stale && (
        <p className="text-[11px] text-amber-700 dark:text-amber-300">
          These numbers are due a refresh ({answer.reason}).{" "}
          {answer.refreshDue
            ? "LandMath is re-reading the code in the background; reload in a few minutes for the update."
            : "The last automatic refresh didn't finish — use Re-research to try again."}
        </p>
      )}

      {incomplete && (
        <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 p-2.5 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>
            {`Some standards for ${lotSizeSqft ? `a ${Math.round(lotSizeSqft).toLocaleString()} sf lot` : "this lot"} aren't known yet. Nothing is guessed: blanks stay blank until research or a correction fills them in.`}
          </span>
        </p>
      )}

      {record.conflicts.length > 0 && (
        <div className="rounded-lg bg-amber-50 dark:bg-amber-900/20 p-2.5 text-xs text-amber-900 dark:text-amber-100">
          <p className="font-semibold">Research found different numbers from the verified ones — review:</p>
          <ul className="mt-1 list-disc pl-4 space-y-0.5">
            {record.conflicts.map((c, i) => (
              <li key={i}>
                {c.field}: verified {String(c.verified)}, research found {String(c.researched)}
                {c.note ? ` (${c.note})` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Standards for this lot */}
      <div className="divide-y divide-gray-100 dark:divide-slate-700 rounded-xl border border-gray-100 dark:border-slate-700">
        {DIMENSION_KEYS.map((k) => {
          const value = resolved ? resolved[k] : rules[k].value;
          const cited = rules[k];
          // Hide rows the code simply doesn't have, unless there's a note explaining it.
          if (value === null && !cited.note && (k === "streetSideSetbackFt" || k === "maxFAR" || k === "maxImperviousPct")) return null;
          const isEditing = editing === k;
          return (
            <div key={k} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-xs text-gray-600 dark:text-slate-300">{DIMENSION_LABELS[k].label}</p>
                {cited.note && <p className="text-[11px] text-gray-400 dark:text-slate-500 leading-snug">{cited.note}</p>}
                {(value !== null || cited.section) && <Citation c={resolved?.cites[k] ?? cited} />}
              </div>
              {isEditing ? (
                <div className="flex items-center gap-1">
                  <input
                    autoFocus
                    type="number"
                    step="any"
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    className="w-20 rounded-md border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1 text-right text-sm"
                  />
                  <button
                    disabled={saving || editValue.trim() === "" || !Number.isFinite(Number(editValue))}
                    onClick={() => void saveEdit(k, Number(editValue))}
                    title="Save and mark verified"
                    className="rounded-md bg-emerald-600 p-1 text-white disabled:opacity-40"
                  >
                    <Check size={13} />
                  </button>
                  <button onClick={() => setEditing(null)} title="Cancel" className="rounded-md border border-gray-200 dark:border-slate-600 p-1 text-gray-500">
                    <X size={13} />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <span className={`text-sm font-semibold tabular-nums ${value === null ? "text-gray-300 dark:text-slate-600" : "text-gray-900 dark:text-white"}`}>
                    {fmt(k, value)}
                  </span>
                  <button
                    onClick={() => {
                      setEditing(k);
                      setEditValue(value === null ? "" : String(value));
                    }}
                    title="Correct this number"
                    className="rounded p-1 text-gray-300 hover:text-gray-600 dark:text-slate-600 dark:hover:text-slate-300"
                  >
                    <Pencil size={11} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {rules.stepbacks.map((s, i) => (
          <div key={`sb-${i}`} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-xs text-gray-600 dark:text-slate-300">
                {s.appliesTo === "streetSide" ? "Street-side" : s.appliesTo[0].toUpperCase() + s.appliesTo.slice(1)} setback above{" "}
                {s.aboveHeightFt} ft
              </p>
              <Citation c={s} />
            </div>
            <span className="text-sm font-semibold tabular-nums text-gray-900 dark:text-white">{s.setbackFt} ft</span>
          </div>
        ))}
      </div>

      {resolved && resolved.basis !== "base" && (
        <p className="text-[11px] text-gray-400">
          {resolved.basis === "verified_example"
            ? `Numbers above are the hand-verified values for a lot of this size.`
            : `Numbers above are for this lot's size band — this district's standards step with lot size.`}
        </p>
      )}

      {/* District facts */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
        {(
          [
            ["Min lot to create", rules.minLotSqft, (v: number) => `${v.toLocaleString()} sf`],
            ["Min lot width", rules.minLotWidthFt, (v: number) => `${v} ft`],
            ["Units per lot", rules.maxUnitsPerLot, (v: number) => String(v)],
            ["ADUs per lot", rules.maxAdusPerLot, (v: number) => String(v)],
          ] as Array<[string, Cited<number>, (v: number) => string]>
        )
          .filter(([, c]) => c.value !== null)
          .map(([label, c, f]) => (
            <div key={label} className="flex items-baseline justify-between gap-2">
              <span className="text-gray-500 dark:text-slate-400">{label}</span>
              <span className="font-medium text-gray-900 dark:text-white">{f(c.value!)}</span>
            </div>
          ))}
      </div>

      {(rules.cornerLotRule?.value || rules.heightMeasurement?.value) && (
        <div className="space-y-1.5 text-xs text-gray-600 dark:text-slate-300">
          {rules.cornerLotRule?.value && (
            <p>
              <span className="font-semibold">Corner lots:</span> {rules.cornerLotRule.value} <Citation c={rules.cornerLotRule} />
            </p>
          )}
          {rules.heightMeasurement?.value && (
            <p>
              <span className="font-semibold">Height:</span> {rules.heightMeasurement.value} <Citation c={rules.heightMeasurement} />
            </p>
          )}
        </div>
      )}

      {rules.flags.length > 0 && (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-1.5">Confirm with the city</p>
          <ul className="space-y-1.5">
            {rules.flags.map((f, i) => (
              <li key={i} className="flex items-start gap-1.5 text-xs text-gray-700 dark:text-slate-200">
                <AlertTriangle size={12} className={`mt-0.5 shrink-0 ${f.kind === "interim_ordinance" ? "text-amber-500" : "text-gray-400"}`} />
                <span>
                  {f.text} <Citation c={f} quiet />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {record.summary && <p className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed">{record.summary}</p>}

      {record.sources.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-gray-500 dark:text-slate-400">
            Sources ({record.sources.length}) · confidence {record.confidence}/100
          </summary>
          <ul className="mt-1.5 space-y-1">
            {record.sources.map((s, i) => (
              <li key={i}>
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline">
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}

      <p className="text-[11px] text-gray-400 leading-snug">
        Planning aid only. Zoning codes change and private covenants can be stricter than the city&apos;s rules. Confirm
        every number with the planning department before you rely on it.
      </p>
    </div>
  );
}

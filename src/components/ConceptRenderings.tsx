"use client";

/**
 * Concept renderings — "show me what could be built here".
 *
 * 1. Setbacks come from the zoning research cache (editable here).
 * 2. A few design picks: style, levels, size, garage, which street is the front.
 * 3. LandMath draws a to-scale site plan with numbered camera positions.
 * 4. One click per view sends the plan + a written brief to the image model
 *    and saves the picture to this property.
 *
 * The plan is arithmetic and can be trusted for dimensions. The pictures are
 * look-and-feel only: the image model does not obey setbacks or square footage.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Camera, ChevronLeft, ChevronRight, Copy, Download, ImageIcon, Loader2, Maximize2, X } from "lucide-react";
import StylePicker from "@/components/StylePicker";
import { buildBrief, viewsFor } from "@/lib/render/brief";
import { computeSitePlan, guessLotDims, sitePlanSvg } from "@/lib/render/site-plan";
import {
  FRONT_IDS,
  FRONT_LABELS,
  ROOF_IDS,
  ROOF_LABELS,
  VIEW_LABELS,
  streetFromAddress,
  type DesignPicks,
  type PlanSetbacks,
  type RenderMeta,
  type StyleId,
  type ViewId,
} from "@/lib/render/types";
import type { ZoningAnswer } from "@/lib/research/service";

interface Props {
  propertyKey: string;
  address: string;
  city: string;
  state: string;
  county: string;
  zoningCode: string;
  lotSizeSqft: number;
  /** Build size from the current plan, when there is one. */
  suggestedSqft?: number;
  /** Told whenever the saved renderings for this property change. */
  onRenders?: (renders: RenderMeta[]) => void;
  /** Style chosen on the entry card; applied once the saved design has loaded. */
  presetStyle?: StyleId | null;
}

type SetbackForm = Record<"frontFt" | "rearFt" | "sideFt" | "streetSideFt" | "upperSideFt" | "maxHeightFt" | "maxLotCoveragePct" | "maxFAR", string>;

const EMPTY_SETBACKS: SetbackForm = { frontFt: "", rearFt: "", sideFt: "", streetSideFt: "", upperSideFt: "", maxHeightFt: "", maxLotCoveragePct: "", maxFAR: "" };

/** Fill the setback form from a zoning answer. Returns null when it has no usable numbers yet. */
function formFromZoning(data: ZoningAnswer): SetbackForm | null {
  const r = data.resolved;
  if (!r || r.frontSetbackFt === null) return null;
  const s = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));
  return {
    frontFt: s(r.frontSetbackFt),
    rearFt: s(r.rearSetbackFt),
    sideFt: s(r.sideSetbackFt),
    streetSideFt: s(r.streetSideSetbackFt),
    upperSideFt: s(r.stepbacks.find((x) => x.appliesTo === "side")?.setbackFt),
    maxHeightFt: s(r.maxHeightFt),
    maxLotCoveragePct: s(r.maxLotCoveragePct),
    maxFAR: s(r.maxFAR),
  };
}

const inputCls =
  "w-full rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm text-gray-900 dark:text-white";
const labelCls = "block text-[11px] font-medium text-gray-500 dark:text-slate-400 mb-1";

function defaultPicks(p: Props): DesignPicks {
  const dims = guessLotDims(p.lotSizeSqft || 8000);
  const sqft = p.suggestedSqft && p.suggestedSqft > 600 ? Math.round(p.suggestedSqft / 50) * 50 : Math.round(((p.lotSizeSqft || 8000) * 0.4) / 100) * 100;
  return {
    style: "nw_midcentury",
    roof: "auto",
    frontCharacter: "auto",
    levels: 2,
    basement: false,
    targetSqft: sqft,
    garageBays: sqft >= 4500 ? 3 : 2,
    garageDoors: "front",
    frontageFt: dims.frontageFt,
    depthFt: dims.depthFt,
    frontSide: "S",
    frontStreetName: streetFromAddress(p.address),
    cornerLot: false,
    sideStreetOn: "right",
    sideStreetName: "",
    terrain: "flat",
    notes: "",
  };
}

function toSetbacks(f: SetbackForm): PlanSetbacks | null {
  const n = (s: string) => (s.trim() === "" || !Number.isFinite(Number(s)) ? null : Number(s));
  const front = n(f.frontFt);
  const rear = n(f.rearFt);
  const side = n(f.sideFt);
  if (front === null || rear === null || side === null) return null;
  return {
    frontFt: front,
    rearFt: rear,
    sideFt: side,
    streetSideFt: n(f.streetSideFt) ?? front,
    upperSideFt: n(f.upperSideFt),
    maxHeightFt: n(f.maxHeightFt),
    maxLotCoveragePct: n(f.maxLotCoveragePct),
    maxFAR: n(f.maxFAR),
  };
}

/** Rasterise the plan SVG in the browser so the image model gets a PNG. */
async function svgToPngDataUrl(svg: string): Promise<string> {
  const img = new Image();
  const loaded = new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not draw the site plan"));
  });
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await loaded;
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || 1000;
  canvas.height = img.naturalHeight || 1000;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not draw the site plan");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  return canvas.toDataURL("image/png");
}

export default function ConceptRenderings(props: Props) {
  const { propertyKey, city, state, county, zoningCode, lotSizeSqft, onRenders, presetStyle } = props;
  const storageKey = `landmath-design-${propertyKey}`;

  // A style tapped on the entry card wins over the default and over a saved design's style.
  const [picks, setPicks] = useState<DesignPicks>(() => ({ ...defaultPicks(props), ...(props.presetStyle ? { style: props.presetStyle } : {}) }));
  const [sb, setSb] = useState<SetbackForm>(EMPTY_SETBACKS);
  const [sbSource, setSbSource] = useState<"none" | "research" | "saved">("none");
  /** Zoning research for the setbacks is running (started here or by someone else). */
  const [researching, setResearching] = useState(false);
  const [researchNote, setResearchNote] = useState<string | null>(null);
  const [renders, setRenders] = useState<RenderMeta[]>([]);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busyView, setBusyView] = useState<ViewId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<ViewId | null>(null);
  /** Index into `renders` of the picture shown full-screen, or null. */
  const [zoom, setZoom] = useState<number | null>(null);
  const hydrated = useRef(false);

  /**
   * Setbacks from the shared zoning cache. When this district has never been
   * researched, start the research here — opening the studio is the ask — and
   * wait for it, so the plan and Generate buttons appear on their own.
   */
  const loadSetbacks = useCallback(
    async (isCancelled: () => boolean) => {
      const q = new URLSearchParams({ state, city: city ?? "", county: county ?? "", zone: zoningCode });
      if (lotSizeSqft) q.set("lot", String(Math.round(lotSizeSqft)));
      const apply = (data: ZoningAnswer): boolean => {
        const form = formFromZoning(data);
        if (!form || isCancelled()) return false;
        setSb(form);
        setSbSource("research");
        return true;
      };
      try {
        let data = (await (await fetch(`/api/research/zoning?${q}`, { cache: "no-store" })).json()) as ZoningAnswer;
        if (apply(data) || isCancelled()) return;

        if (data.status === "needs_research") {
          setResearching(true);
          const res = await fetch("/api/research/zoning", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ state, city, county, zone: zoningCode, lotSqft: lotSizeSqft || undefined }),
          });
          data = (await res.json()) as ZoningAnswer;
          if (apply(data) || isCancelled()) return;
        }
        // Someone else's run is in flight: check back until it lands (max ~4 min).
        for (let i = 0; i < 24 && data.status === "pending" && !isCancelled(); i++) {
          setResearching(true);
          await new Promise((r) => setTimeout(r, 10_000));
          data = (await (await fetch(`/api/research/zoning?${q}`, { cache: "no-store" })).json()) as ZoningAnswer;
          if (apply(data)) return;
        }
        if (!isCancelled()) {
          setResearchNote(
            data.status === "capped" || data.status === "error"
              ? `Couldn't research the setbacks automatically (${data.reason ?? "try again later"}). Enter them below.`
              : "The zoning research didn't return setbacks for this lot. Enter them below.",
          );
        }
      } catch {
        if (!isCancelled()) setResearchNote("Couldn't reach the zoning research. Enter the setbacks below.");
      } finally {
        if (!isCancelled()) setResearching(false);
      }
    },
    [state, city, county, zoningCode, lotSizeSqft],
  );

  // Restore saved picks, then fill any blank setbacks from zoning research.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let savedSb: SetbackForm | null = null;
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const saved = JSON.parse(raw) as { picks?: Partial<DesignPicks>; sb?: Partial<SetbackForm> };
          if (saved.picks) setPicks((p) => ({ ...p, ...saved.picks, ...(presetStyle ? { style: presetStyle } : {}) }));
          if (saved.sb) savedSb = { ...EMPTY_SETBACKS, ...saved.sb };
        }
      } catch {}
      if (savedSb && toSetbacks(savedSb)) {
        setSb(savedSb);
        setSbSource("saved");
      } else if (zoningCode) {
        // Don't block the rest of the studio on this — it can take a minute.
        void loadSetbacks(() => cancelled);
      }
      try {
        const res = await fetch(`/api/render?property=${encodeURIComponent(propertyKey)}`, { cache: "no-store" });
        const data = (await res.json()) as { enabled?: boolean; renders?: RenderMeta[] };
        if (!cancelled) {
          setEnabled(Boolean(data.enabled));
          setRenders(data.renders ?? []);
        }
      } catch {
        if (!cancelled) setEnabled(false);
      }
      hydrated.current = true;
    })();
    return () => {
      cancelled = true;
    };
    // presetStyle is read once, when the studio opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey, propertyKey, zoningCode, loadSetbacks]);

  // Full-screen viewer: Esc closes, arrows step through the saved pictures.
  useEffect(() => {
    if (zoom === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoom(null);
      if (e.key === "ArrowRight") setZoom((z) => (z === null ? z : Math.min(renders.length - 1, z + 1)));
      if (e.key === "ArrowLeft") setZoom((z) => (z === null ? z : Math.max(0, z - 1)));
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [zoom, renders.length]);

  // Keep the entry card's banner in step with what's saved.
  useEffect(() => {
    if (hydrated.current) onRenders?.(renders);
  }, [renders, onRenders]);

  // Remember the design for this address.
  useEffect(() => {
    if (!hydrated.current) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ picks, sb }));
    } catch {}
  }, [picks, sb, storageKey]);

  const setbacks = useMemo(() => toSetbacks(sb), [sb]);
  const setbacksReady = setbacks !== null;
  const plan = useMemo(() => (setbacks ? computeSitePlan(picks, setbacks, { lotSqft: lotSizeSqft || null }) : null), [picks, setbacks, lotSizeSqft]);
  const svg = useMemo(() => (plan ? sitePlanSvg(plan, picks) : ""), [plan, picks]);
  const views = viewsFor(picks);

  const set = <K extends keyof DesignPicks>(k: K, v: DesignPicks[K]) => setPicks((p) => ({ ...p, [k]: v }));
  const setNum = (k: "targetSqft" | "frontageFt" | "depthFt") => (e: React.ChangeEvent<HTMLInputElement>) => {
    const n = Number(e.target.value);
    if (Number.isFinite(n)) set(k, n);
  };
  const setSbField = (k: keyof SetbackForm) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setSb((s) => ({ ...s, [k]: e.target.value }));
    setSbSource("saved");
  };

  const generate = useCallback(
    async (view: ViewId) => {
      if (!setbacks || !plan) return;
      setBusyView(view);
      setError(null);
      try {
        const planPng = await svgToPngDataUrl(svg);
        const res = await fetch("/api/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ propertyKey, view, picks, setbacks, lotSqft: lotSizeSqft || null, city, state, planPng }),
        });
        const data = (await res.json()) as { status?: string; reason?: string; error?: string; render?: RenderMeta };
        if (data.status !== "ready" || !data.render) throw new Error(data.reason ?? data.error ?? `HTTP ${res.status}`);
        setRenders((r) => [data.render!, ...r]);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusyView(null);
      }
    },
    [setbacks, plan, svg, propertyKey, picks, lotSizeSqft, city, state],
  );

  const copyBrief = async (view: ViewId) => {
    if (!plan) return;
    const brief = buildBrief(view, picks, plan, { hasPlanImage: true, hasReferenceRender: false, city, state });
    try {
      await navigator.clipboard.writeText(brief);
      setCopied(view);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      setError("Could not copy — your browser blocked clipboard access.");
    }
  };

  const downloadPlan = async () => {
    if (!svg) return;
    try {
      const a = document.createElement("a");
      a.href = await svgToPngDataUrl(svg);
      a.download = `site-plan-${propertyKey.split("|")[0]}.png`;
      a.click();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const latestFor = (view: ViewId) => renders.find((r) => r.view === view);

  return (
    <div className="space-y-5">
      {/* 1 — Setbacks */}
      <div>
        <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-2">
          Setbacks used{" "}
          <span className="font-normal normal-case tracking-normal text-gray-400">
            {sbSource === "research" ? "· from zoning research, edit if needed" : sbSource === "saved" ? "· your saved values" : researching ? "· researching…" : "· enter them to draw the plan"}
          </span>
        </p>
        {researching && (
          <p className="mb-2 flex items-start gap-2 rounded-lg bg-blue-50 dark:bg-blue-900/20 p-2.5 text-xs text-blue-800 dark:text-blue-200">
            <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin" />
            <span>
              Reading {city || county}&apos;s zoning code for {zoningCode} setbacks. The first time for a district takes a minute or two; the
              plan and Generate buttons appear when it finishes. You can also type the setbacks in now.
            </span>
          </p>
        )}
        {!researching && researchNote && !setbacksReady && (
          <p className="mb-2 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {researchNote}
          </p>
        )}
        <div className="grid grid-cols-4 md:grid-cols-8 gap-2">
          {(
            [
              ["frontFt", "Front ft"],
              ["rearFt", "Rear ft"],
              ["sideFt", "Side ft"],
              ["streetSideFt", "Street side ft"],
              ["upperSideFt", "Upper side ft"],
              ["maxHeightFt", "Max height ft"],
              ["maxLotCoveragePct", "Coverage %"],
              ["maxFAR", "FAR"],
            ] as Array<[keyof SetbackForm, string]>
          ).map(([k, label]) => (
            <label key={k}>
              <span className={labelCls}>{label}</span>
              <input type="number" inputMode="decimal" step="any" min={0} value={sb[k]} onChange={setSbField(k)} className={inputCls} />
            </label>
          ))}
        </div>
      </div>

      {/* 2 — Design picks */}
      <div>
        <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-2">Style</p>
        <StylePicker value={picks.style} onChange={(style) => set("style", style)} />
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label>
            <span className={labelCls}>Roofline</span>
            <select value={picks.roof} onChange={(e) => set("roof", e.target.value as DesignPicks["roof"])} className={inputCls}>
              {ROOF_IDS.map((r) => (
                <option key={r} value={r}>
                  {ROOF_LABELS[r]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className={labelCls}>Street elevation</span>
            <select value={picks.frontCharacter} onChange={(e) => set("frontCharacter", e.target.value as DesignPicks["frontCharacter"])} className={inputCls}>
              {FRONT_IDS.map((f) => (
                <option key={f} value={f}>
                  {FRONT_LABELS[f]}
                </option>
              ))}
            </select>
          </label>
          <label className="col-span-2">
            <span className={labelCls}>Describe the look in your own words (optional, 300 characters)</span>
            <input
              value={picks.notes}
              onChange={(e) => set("notes", e.target.value.slice(0, 300))}
              placeholder="e.g. warm stone at the entry, big black-framed windows, entry court with a Japanese maple"
              className={inputCls}
            />
          </label>
        </div>
      </div>

      <div>
        <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-2">Size and site</p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          <label>
            <span className={labelCls}>Finished sq ft</span>
            <input type="number" step={50} min={600} value={picks.targetSqft} onChange={setNum("targetSqft")} className={inputCls} />
          </label>
          <label>
            <span className={labelCls}>Levels above ground</span>
            <select value={picks.levels} onChange={(e) => set("levels", Number(e.target.value) as DesignPicks["levels"])} className={inputCls}>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </label>
          <label>
            <span className={labelCls}>Lower level</span>
            <select value={picks.basement ? "y" : "n"} onChange={(e) => set("basement", e.target.value === "y")} className={inputCls}>
              <option value="n">None</option>
              <option value="y">Basement / daylight level</option>
            </select>
          </label>
          <label>
            <span className={labelCls}>Garage</span>
            <select value={picks.garageBays} onChange={(e) => set("garageBays", Number(e.target.value) as DesignPicks["garageBays"])} className={inputCls}>
              <option value={0}>None</option>
              <option value={2}>2-car</option>
              <option value={3}>3-car</option>
            </select>
          </label>
          <label className="col-span-2">
            <span className={labelCls}>Garage doors face</span>
            <select value={picks.garageDoors} onChange={(e) => set("garageDoors", e.target.value as DesignPicks["garageDoors"])} className={inputCls}>
              <option value="front">The front street</option>
              <option value="side_court">A side court (not a street)</option>
              {picks.cornerLot && <option value="side_street">The side street</option>}
            </select>
          </label>
          <label>
            <span className={labelCls}>Lot frontage ft</span>
            <input type="number" min={20} value={picks.frontageFt} onChange={setNum("frontageFt")} className={inputCls} />
          </label>
          <label>
            <span className={labelCls}>Lot depth ft</span>
            <input type="number" min={30} value={picks.depthFt} onChange={setNum("depthFt")} className={inputCls} />
          </label>
          <label>
            <span className={labelCls}>Front street is to the</span>
            <select value={picks.frontSide} onChange={(e) => set("frontSide", e.target.value as DesignPicks["frontSide"])} className={inputCls}>
              <option value="N">North</option>
              <option value="E">East</option>
              <option value="S">South</option>
              <option value="W">West</option>
            </select>
          </label>
          <label>
            <span className={labelCls}>Terrain</span>
            <select value={picks.terrain} onChange={(e) => set("terrain", e.target.value as DesignPicks["terrain"])} className={inputCls}>
              <option value="flat">Flat</option>
              <option value="gentle">Gentle slope</option>
              <option value="steep">Noticeable slope</option>
            </select>
          </label>
          <label className="col-span-2">
            <span className={labelCls}>Front street name</span>
            <input value={picks.frontStreetName} onChange={(e) => set("frontStreetName", e.target.value.slice(0, 60))} className={inputCls} />
          </label>
          <label>
            <span className={labelCls}>Corner lot</span>
            <select
              value={picks.cornerLot ? "y" : "n"}
              onChange={(e) => {
                const corner = e.target.value === "y";
                setPicks((p) => ({ ...p, cornerLot: corner, garageDoors: !corner && p.garageDoors === "side_street" ? "side_court" : p.garageDoors }));
              }}
              className={inputCls}
            >
              <option value="n">No</option>
              <option value="y">Yes</option>
            </select>
          </label>
          {picks.cornerLot && (
            <>
              <label>
                <span className={labelCls}>Side street is on the</span>
                <select value={picks.sideStreetOn} onChange={(e) => set("sideStreetOn", e.target.value as DesignPicks["sideStreetOn"])} className={inputCls}>
                  <option value="left">Left (from the front street)</option>
                  <option value="right">Right (from the front street)</option>
                </select>
              </label>
              <label className="col-span-2">
                <span className={labelCls}>Side street name</span>
                <input value={picks.sideStreetName} onChange={(e) => set("sideStreetName", e.target.value.slice(0, 60))} className={inputCls} />
              </label>
            </>
          )}
        </div>
      </div>

      {!plan && !researching && (
        <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 p-2.5 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          {zoningCode
            ? "Enter the front, rear and side setbacks above to draw the site plan and unlock the renderings."
            : "No zoning district is on file for this property, so the setbacks can't be looked up. Enter the front, rear and side setbacks above to draw the site plan and unlock the renderings."}
        </p>
      )}

      {plan && (
        <>
          {/* 3 — Plan */}
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400">Site plan · to scale</p>
              <button
                onClick={() => void downloadPlan()}
                className="ml-auto inline-flex items-center gap-1 rounded-md border border-gray-200 dark:border-slate-600 px-2 py-1 text-[11px] font-medium text-gray-600 dark:text-slate-300"
              >
                <Download size={11} /> Plan PNG
              </button>
            </div>
            <div
              className="mx-auto max-w-md overflow-hidden rounded-xl border border-gray-100 dark:border-slate-700 bg-white [&>svg]:h-auto [&>svg]:w-full"
              // The SVG is built by sitePlanSvg() from numbers and XML-escaped street names.
              dangerouslySetInnerHTML={{ __html: svg }}
            />
            <p className="mt-2 text-xs text-gray-600 dark:text-slate-300">
              House {Math.round(plan.house.w)} × {Math.round(plan.house.h)} ft · about {plan.program.totalSqft.toLocaleString()} sf finished ·
              footprint {plan.program.footprintSqft.toLocaleString()} sf ({plan.program.coveragePct}% of the lot
              {plan.program.coverageCapSqft ? `, limit ${plan.program.coverageCapSqft.toLocaleString()} sf` : ""}) · {plan.program.heightFt} ft tall
            </p>
            {plan.warnings.map((w, i) => (
              <p key={i} className="mt-1.5 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {w}
              </p>
            ))}
            <p className="mt-1.5 text-[11px] text-gray-400">
              Dashed line = setback envelope. Red numbers = camera positions for the views below. The plan assumes a rectangular lot.
            </p>
          </div>

          {/* 4 — Views */}
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-2">Renderings</p>
            {enabled === false && (
              <p className="mb-2 rounded-lg bg-gray-50 dark:bg-slate-700/40 p-2.5 text-xs text-gray-600 dark:text-slate-300">
                Image generation isn&apos;t switched on for this deployment. You can still copy each brief and download the plan, then
                upload both to ChatGPT.
              </p>
            )}
            {error && (
              <p className="mb-2 flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {error}
              </p>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {views.map((v, i) => {
                const latest = latestFor(v);
                const busy = busyView === v;
                return (
                  <div key={v} className="rounded-xl border border-gray-100 dark:border-slate-700 overflow-hidden">
                    <div className="aspect-[3/2] bg-gray-50 dark:bg-slate-900 flex items-center justify-center">
                      {busy ? (
                        <div className="text-center text-xs text-gray-500 dark:text-slate-400 px-4">
                          <Loader2 size={18} className="mx-auto mb-2 animate-spin" />
                          Generating… this can take up to two minutes.
                        </div>
                      ) : latest ? (
                        <button
                          type="button"
                          onClick={() => setZoom(renders.findIndex((r) => r.id === latest.id))}
                          className="group relative h-full w-full cursor-zoom-in"
                          aria-label={`Enlarge the ${VIEW_LABELS[v]} rendering`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={`/api/render/image?id=${latest.id}`} alt={`${VIEW_LABELS[v]} concept rendering`} className="h-full w-full object-cover" loading="lazy" />
                          <span className="absolute right-2 top-2 rounded-md bg-black/55 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                            <Maximize2 size={13} />
                          </span>
                        </button>
                      ) : (
                        <ImageIcon size={22} className="text-gray-300 dark:text-slate-600" />
                      )}
                    </div>
                    <div className="flex items-center gap-2 px-3 py-2">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-orange-700 text-[10px] font-bold text-white">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-gray-800 dark:text-slate-100">{VIEW_LABELS[v]}</span>
                      <button
                        onClick={() => void copyBrief(v)}
                        title="Copy the brief for this view (to paste into ChatGPT with the plan)"
                        className="inline-flex items-center gap-1 rounded-md border border-gray-200 dark:border-slate-600 px-2 py-1 text-[11px] text-gray-600 dark:text-slate-300"
                      >
                        <Copy size={11} /> {copied === v ? "Copied" : "Brief"}
                      </button>
                      <button
                        onClick={() => void generate(v)}
                        disabled={busyView !== null || enabled !== true}
                        className="inline-flex items-center gap-1 rounded-md bg-gray-900 dark:bg-white px-2.5 py-1 text-[11px] font-semibold text-white dark:text-gray-900 disabled:opacity-40"
                      >
                        <Camera size={11} /> {latest ? "Redo" : "Generate"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-gray-400 leading-snug">
              Start with view 1: later views are matched to it so they show the same house. Pictures are concept images for look and
              feel only. The image model does not obey setbacks or square footage, so trust the plan for dimensions.
            </p>
          </div>
        </>
      )}

      {/* Earlier renders */}
      {renders.length > views.filter((v) => latestFor(v)).length && (
        <details className="text-xs">
          <summary className="cursor-pointer text-gray-500 dark:text-slate-400">All saved renderings ({renders.length})</summary>
          <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-2">
            {renders.map((r, idx) => (
              <button key={r.id} type="button" onClick={() => setZoom(idx)} className="block cursor-zoom-in text-left">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/render/image?id=${r.id}`} alt={`${VIEW_LABELS[r.view] ?? r.view} rendering`} className="aspect-[3/2] w-full rounded-lg object-cover" loading="lazy" />
                <span className="mt-1 block text-[10px] text-gray-400">
                  {VIEW_LABELS[r.view] ?? r.view} · {new Date(r.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                </span>
              </button>
            ))}
          </div>
        </details>
      )}

      {/* Full-screen viewer */}
      {zoom !== null && renders[zoom] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Rendering viewer"
          className="fixed inset-0 z-[100] flex flex-col bg-black/90"
          onClick={() => setZoom(null)}
        >
          <div className="flex items-center justify-between gap-3 px-4 py-3 text-white" onClick={(e) => e.stopPropagation()}>
            <p className="min-w-0 truncate text-sm font-medium">
              {VIEW_LABELS[renders[zoom].view] ?? renders[zoom].view}
              <span className="ml-2 text-xs font-normal text-white/60">
                {zoom + 1} of {renders.length} · {new Date(renders[zoom].createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
              </span>
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <a
                href={`/api/render/image?id=${renders[zoom].id}`}
                download={`rendering-${renders[zoom].view}.jpg`}
                className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1.5 text-xs font-medium hover:bg-white/25"
              >
                <Download size={13} /> Save
              </a>
              <button onClick={() => setZoom(null)} aria-label="Close viewer" className="rounded-lg bg-white/15 p-1.5 hover:bg-white/25">
                <X size={16} />
              </button>
            </div>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/render/image?id=${renders[zoom].id}`}
              alt={`${VIEW_LABELS[renders[zoom].view] ?? "Concept"} rendering, enlarged`}
              className="max-h-full max-w-full rounded-lg object-contain"
              onClick={(e) => e.stopPropagation()}
            />
            {zoom > 0 && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setZoom(zoom - 1);
                }}
                aria-label="Previous rendering"
                className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-white/15 p-2 text-white hover:bg-white/30"
              >
                <ChevronLeft size={20} />
              </button>
            )}
            {zoom < renders.length - 1 && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setZoom(zoom + 1);
                }}
                aria-label="Next rendering"
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-white/15 p-2 text-white hover:bg-white/30"
              >
                <ChevronRight size={20} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

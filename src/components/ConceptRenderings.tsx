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
  STREET_SETTINGS,
  STREET_SETTING_LABELS,
  VIEW_LABELS,
  streetFromAddress,
  type DesignPicks,
  type PlanSetbacks,
  type RenderMeta,
  type SitePlan,
  type StyleId,
  type ViewId,
} from "@/lib/render/types";
import { classifyTerrain, normalizeStreet, slopeAcrossLot, type SiteContext } from "@/lib/render/terrain";
import { massingSvg } from "@/lib/render/massing";
import { designLook, lookSeedFor, nextLookSeed } from "@/lib/render/look";
import { bbox, buildLotShape, edgeLengths, frontChoices, pipesCovered, type PipeLine } from "@/lib/render/parcel";
import type { ZoningAnswer } from "@/lib/research/service";

interface Props {
  propertyKey: string;
  address: string;
  city: string;
  state: string;
  county: string;
  zoningCode: string;
  lotSizeSqft: number;
  /** Map position of the house, for measuring the slope and finding the street side. */
  lat?: number;
  lng?: number;
  /** Build size from the current plan, when there is one. */
  suggestedSqft?: number;
  /** Told whenever the saved renderings for this property change. */
  onRenders?: (renders: RenderMeta[]) => void;
  /** Reports the site plan and what the lot can hold, so the rest of the page
   *  (verdict, Site tab) works from the same plan. */
  onDesign?: (d: DesignSummary) => void;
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
    lotShape: null,
    massing: "auto",
    frontBearing: null,
    terrain: "flat",
    crossRiseFt: 0,
    depthRiseFt: 0,
    streetSetting: "midblock",
    facingStreetName: "",
    notes: "",
    lookSeed: "",
  };
}

/** The studio's current plan and site findings, for the rest of the page. */
export interface DesignSummary {
  /** Still looking up the lot's outline, slope and utilities. */
  checking: boolean;
  plan: SitePlan | null;
  /** The to-scale drawing (SVG markup), empty until setbacks are known. */
  svg: string;
  picks: DesignPicks;
  /** True when the lot is drawn from its recorded outline (not a rectangle). */
  outlined: boolean;
  parcelSource: string | null;
  parcelAreaSqft: number | null;
  /** Finished sqft the best tested design holds on the real lot (setbacks,
   *  shape, utility mains; not the floor-area ratio). Null when the lot has
   *  no outline or setbacks aren't known yet. */
  fitSqft: number | null;
  /** Of fitSqft, how much is lower-level (daylight basement) area. */
  fitLowerSqft: number;
  /** The best design in words, e.g. "L-shaped, 2 levels plus a daylight lower level". */
  fitLabel: string | null;
  /** Every design tested, smallest first, so the page can show what each adds. */
  fitOptions: { label: string; sqft: number; best: boolean }[];
  /** The same ignoring utility mains (null when none cross the lot). */
  fitNoPipesSqft: number | null;
  pipes: { kind: string; diameterIn: number | null }[];
  /** Whether utility mains could be checked for this city at all. */
  pipesChecked: boolean;
  clearFt: number;
  slope: { pct: number; uphill: string } | null;
  streetConfirmed: boolean;
}

/** Enough fall across the lot for a lower level that opens to daylight on the low side. */
function slopeSuitsLowerLevel(p: Pick<DesignPicks, "crossRiseFt" | "depthRiseFt">): boolean {
  return Math.max(Math.abs(p.crossRiseFt ?? 0), Math.abs(p.depthRiseFt ?? 0)) >= 5;
}

/** What the site lookup found, kept with the design so it isn't fetched again. */
interface SavedSite {
  gx: number;
  gy: number;
  slopePct: number;
  uphillBearing: number;
  streetSide?: DesignPicks["frontSide"];
  streetName?: string;
  streetMatched?: boolean;
  facingStreet?: string | null;
  /** The property's address line, for telling its own street from a side street. */
  address?: string;
  /** Parcel outline, ft east/north of the house. null = none available here; undefined = not looked up yet. */
  ring?: [number, number][] | null;
  ringStreets?: (string | null)[];
  parcelSource?: string;
  parcelArea?: number;
  /** City utility mains crossing the lot. undefined = not looked up yet. */
  pipes?: PipeLine[];
}

const COMPASS_8 = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
const SIDE_WORD: Record<DesignPicks["frontSide"], string> = { N: "north", E: "east", S: "south", W: "west" };

/**
 * Apply what the site lookup found to the design as currently described: the
 * real lot outline (turned to face the chosen front street) and the measured
 * slope across it.
 */
function applySite(
  p: DesignPicks,
  site: SavedSite | null,
  opts: { keepRise: boolean; rectangle: boolean; face: string | null; clearFt: number },
): DesignPicks {
  if (!site) return p;
  let q = p;
  if (site.ring && site.ring.length >= 3 && !opts.rectangle) {
    const streets = site.ringStreets ?? [];
    // Which street the house faces: the user's pick, else the address's street,
    // unless another street has much more frontage (a corner cut-off lot).
    const choices = frontChoices(site.ring, streets);
    const address = choices.find((c) => normalizeStreet(c.name) === normalizeStreet(streetFromAddress(site.address ?? "")));
    const picked =
      choices.find((c) => opts.face && normalizeStreet(c.name) === normalizeStreet(opts.face)) ??
      (address && choices[0] && choices[0].lengthFt < address.lengthFt * 1.5 ? address : choices[0]) ??
      null;
    const facing: DesignPicks["frontSide"] | number = picked ? picked.bearing : q.frontSide;
    const frontName = picked ? (picked === address ? streetFromAddress(site.address ?? "") || picked.name : picked.name) : q.frontStreetName;
    const shape = buildLotShape(site.ring, streets, frontName, facing, { pipes: site.pipes ?? [], clearFt: opts.clearFt });
    const b = bbox(shape.pts);
    const sides = edgeLengths(shape).filter((e) => e.kind === "street");
    const total = sides.reduce((a, e) => a + e.len, 0);
    const n = shape.pts.length;
    const midX = total > 0 ? sides.reduce((a, e) => a + ((shape.pts[e.i][0] + shape.pts[(e.i + 1) % n][0]) / 2) * e.len, 0) / total : 0;
    const corner = total >= 20;
    const name = sides.slice().sort((x, y) => y.len - x.len)[0]?.street ?? "";
    q = {
      ...q,
      lotShape: shape,
      frontBearing: picked ? picked.bearing : null,
      frontSide: picked ? (["N", "E", "S", "W"] as const)[Math.round(picked.bearing / 90) % 4] : q.frontSide,
      frontStreetName: frontName,
      frontageFt: Math.round(b.x1),
      depthFt: Math.round(b.y1),
      cornerLot: corner,
      sideStreetOn: corner ? (midX > b.x1 / 2 ? "right" : "left") : q.sideStreetOn,
      sideStreetName: corner ? name || q.sideStreetName : q.sideStreetName,
      garageDoors: !corner && q.garageDoors === "side_street" ? "side_court" : q.garageDoors,
    };
  } else if (q.lotShape) {
    q = { ...q, lotShape: null, frontBearing: null };
  }
  if (!opts.keepRise && Number.isFinite(site.gx)) {
    const sl = slopeAcrossLot(site, q.lotShape && q.frontBearing !== null ? q.frontBearing : q.frontSide, q.frontageFt, q.depthFt);
    q = { ...q, ...sl, terrain: classifyTerrain(sl.crossRiseFt, sl.depthRiseFt, q.frontageFt, q.depthFt) };
  }
  return q;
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
  const { propertyKey, city, state, county, zoningCode, lotSizeSqft, onRenders, presetStyle, lat, lng } = props;
  const storageKey = `landmath-design-${propertyKey}`;

  // A style tapped on the entry card wins over the default and over a saved design's style.
  const [rawPicks, setPicks] = useState<DesignPicks>(() => ({ ...defaultPicks(props), ...(props.presetStyle ? { style: props.presetStyle } : {}) }));
  /** The user typed a house size here; otherwise it follows the verdict's size. */
  const [sizeManual, setSizeManual] = useState(false);
  const verdictSqft = props.suggestedSqft && props.suggestedSqft > 600 ? Math.round(props.suggestedSqft) : null;
  // One size everywhere: unless overridden, design the house the verdict is pricing.
  /** The user chose the lower level themselves; otherwise a sloping lot gets a daylight one. */
  const [basementManual, setBasementManual] = useState(false);
  const picks = useMemo(() => {
    let p = rawPicks;
    if (!sizeManual && verdictSqft && p.targetSqft !== verdictSqft) p = { ...p, targetSqft: verdictSqft };
    // A lot that falls a storey's worth wants a daylight lower level.
    if (!basementManual && !p.basement && slopeSuitsLowerLevel(p)) p = { ...p, basement: true };
    return p;
  }, [rawPicks, sizeManual, verdictSqft, basementManual]);
  const [sb, setSb] = useState<SetbackForm>(EMPTY_SETBACKS);
  const [sbSource, setSbSource] = useState<"none" | "research" | "saved">("none");
  /** Zoning research for the setbacks is running (started here or by someone else). */
  const [researching, setResearching] = useState(false);
  const [researchNote, setResearchNote] = useState<string | null>(null);
  /** Measured slope and street side for this address (USGS + Census). */
  const [site, setSite] = useState<SavedSite | null>(null);
  const [siteBusy, setSiteBusy] = useState(false);
  const [siteNote, setSiteNote] = useState<string | null>(null);
  /** The user typed the slope in, so lot edits no longer overwrite it. */
  const [riseManual, setRiseManual] = useState(false);
  /** The user chose a plain rectangle over the real parcel outline. */
  const [rectangle, setRectangle] = useState(false);
  /** Street the house faces, when the user chose one (null = automatic). */
  const [face, setFace] = useState<string | null>(null);
  /** Clearance kept each side of a city utility main, ft (0 = ignore them). */
  const [clearFt, setClearFt] = useState(10);
  const [renders, setRenders] = useState<RenderMeta[]>([]);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busyView, setBusyView] = useState<ViewId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<ViewId | null>(null);
  /** Index into `renders` of the picture shown full-screen, or null. */
  const [zoom, setZoom] = useState<number | null>(null);
  const hydrated = useRef(false);
  /** Flips once the saved design has been read, so the page is told about it
   *  even when nothing else changes afterwards (a repeat visit). */
  const [loaded, setLoaded] = useState(false);

  /**
   * Measure the ground and find the street side. `first` = nothing saved for
   * this address yet, so the answer also sets the street side and T-junction.
   */
  const measureSite = useCallback(
    async (first: boolean, isCancelled: () => boolean = () => false) => {
      if (typeof lat !== "number" || typeof lng !== "number") return;
      setSiteBusy(true);
      setSiteNote(null);
      try {
        const q = new URLSearchParams({ lat: lat.toFixed(6), lng: lng.toFixed(6), street: streetFromAddress(props.address), frontage: String(guessLotDims(lotSizeSqft || 8000).frontageFt), state, city: city ?? "" });
        const res = await fetch(`/api/terrain?${q}`);
        const data = (await res.json()) as SiteContext & { error?: string };
        if (isCancelled()) return;
        if (!res.ok || !data.ground) {
          setSiteNote(data.error ?? data.notes?.[0] ?? "Couldn't measure the slope here. Enter it by hand if the lot isn't flat.");
          return;
        }
        const next: SavedSite = {
          gx: data.ground.gx, gy: data.ground.gy, slopePct: data.ground.slopePct, uphillBearing: data.ground.uphillBearing,
          streetSide: data.street?.frontSide, streetName: data.street?.name, streetMatched: data.street?.matched,
          facingStreet: data.street?.facingStreet ?? null,
          ring: data.parcel?.ring ?? null, ringStreets: data.parcel?.streets, parcelSource: data.parcel?.source, parcelArea: data.parcel?.areaSqft,
          pipes: data.parcel?.pipes ?? [], address: props.address,
        };
        setSite(next);
        setRiseManual(false);
        setRectangle(false);
        setFace(null);
        setClearFt(10);
        setPicks((p) => {
          let q2 = p;
          if (first && data.street?.matched) {
            q2 = { ...q2, frontSide: data.street.frontSide };
            if (data.street.facingStreet) q2 = { ...q2, streetSetting: "tee", facingStreetName: data.street.facingStreet };
          }
          return applySite(q2, next, { keepRise: false, rectangle: false, face: null, clearFt: 10 });
        });
        if (!data.street) setSiteNote(data.notes?.find((n) => n.includes("street") || n.includes("road")) ?? null);
      } catch {
        if (!isCancelled()) setSiteNote("Couldn't reach the elevation service. Enter the slope by hand if the lot isn't flat.");
      } finally {
        if (!isCancelled()) setSiteBusy(false);
      }
    },
    [lat, lng, props.address, lotSizeSqft, state, city],
  );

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
      let savedSite: SavedSite | null = null;
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const saved = JSON.parse(raw) as { picks?: Partial<DesignPicks>; sb?: Partial<SetbackForm>; site?: SavedSite | null; riseManual?: boolean; rectangle?: boolean; face?: string | null; clearFt?: number; sizeManual?: boolean; basementManual?: boolean };
          if (saved.picks) setPicks((p) => ({ ...p, ...saved.picks, ...(presetStyle ? { style: presetStyle } : {}) }));
          if (saved.site && Number.isFinite(saved.site.gx)) { savedSite = saved.site; setSite(saved.site); }
          if (saved.riseManual) setRiseManual(true);
          if (saved.rectangle) setRectangle(true);
          if (saved.sizeManual) setSizeManual(true);
          if (saved.basementManual) setBasementManual(true);
          if (typeof saved.face === "string") setFace(saved.face);
          if (typeof saved.clearFt === "number" && saved.clearFt >= 0) setClearFt(saved.clearFt);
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
      // First visit for this address: measure the slope and street side.
      // (Designs saved before parcel outlines existed are looked up again, keeping their street side.)
      if (!savedSite || savedSite.ring === undefined || (savedSite.ring && savedSite.pipes === undefined)) void measureSite(!savedSite, () => cancelled);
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
      if (!cancelled) setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
    // presetStyle is read once, when the studio opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey, propertyKey, zoningCode, loadSetbacks, measureSite]);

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
      localStorage.setItem(storageKey, JSON.stringify({ picks, sb, site, riseManual, rectangle, face, clearFt, sizeManual, basementManual }));
    } catch {}
  }, [picks, sb, site, riseManual, rectangle, face, clearFt, sizeManual, basementManual, storageKey]);

  const setbacks = useMemo(() => toSetbacks(sb), [sb]);
  const setbacksReady = setbacks !== null;
  const plan = useMemo(() => (setbacks ? computeSitePlan(picks, setbacks, { lotSqft: lotSizeSqft || null }) : null), [picks, setbacks, lotSizeSqft]);
  const svg = useMemo(() => (plan ? sitePlanSvg(plan, picks, { setbacks }) : ""), [plan, picks, setbacks]);
  const views = viewsFor(picks);

  // What the real lot can hold, whatever size was asked for. Three designs are
  // tested: a single rectangle, an L-shape, and an L-shape over a daylight
  // lower level (only where the ground falls enough to open one).
  const fit = useMemo(() => {
    const none = { fitSqft: null as number | null, fitNoPipesSqft: null as number | null, fitLowerSqft: 0, fitLabel: null as string | null, fitOptions: [] as DesignSummary["fitOptions"] };
    if (!setbacks || !picks.lotShape) return none;
    const open = { ...setbacks, maxFAR: null };
    const base = { ...picks, targetSqft: 60000 };
    const lv = `${picks.levels} level${picks.levels > 1 ? "s" : ""}`;
    const run = (p: DesignPicks) => computeSitePlan(p, open, { lotSqft: lotSizeSqft || null });
    const tests: { label: string; p: DesignPicks }[] = [
      { label: `Single rectangle, ${lv}`, p: { ...base, massing: "bar", basement: false } },
      { label: `L-shaped, ${lv}`, p: { ...base, massing: "auto", basement: false } },
    ];
    if (slopeSuitsLowerLevel(picks) || picks.basement) {
      tests.push({ label: `L-shaped, ${lv} plus a daylight lower level`, p: { ...base, massing: "auto", basement: true } });
    }
    const results = tests.map((t) => {
      const pl = run(t.p);
      return { ...t, sqft: pl.program.totalSqft, lower: pl.program.basementSqft, wing: Boolean(pl.wing) };
    });
    // An L that found no wing is just the rectangle again: don't list it twice.
    const shown = results.filter((r, i) => i === 0 || r.sqft > results[i - 1].sqft + 40);
    const best = shown[shown.length - 1];
    const hasPipes = Boolean(picks.lotShape.keepClear?.length);
    const noPipes = hasPipes ? run({ ...best.p, lotShape: { ...picks.lotShape, keepClear: undefined } }).program.totalSqft : null;
    return {
      fitSqft: best.sqft,
      fitNoPipesSqft: noPipes,
      fitLowerSqft: best.lower,
      fitLabel: best.label,
      fitOptions: shown.map((r) => ({ label: r.label, sqft: r.sqft, best: r === best })),
    };
  }, [picks, setbacks, lotSizeSqft]);

  const { onDesign } = props;
  const hasPosition = typeof lat === "number" && typeof lng === "number";
  const summary: DesignSummary = useMemo(
    () => ({
      checking: siteBusy || researching || (hasPosition && site === null && siteNote === null),
      plan,
      svg,
      picks,
      outlined: Boolean(picks.lotShape),
      parcelSource: site?.parcelSource ?? null,
      parcelAreaSqft: site?.parcelArea ?? null,
      fitSqft: fit.fitSqft,
      fitNoPipesSqft: fit.fitNoPipesSqft,
      fitLowerSqft: fit.fitLowerSqft,
      fitLabel: fit.fitLabel,
      fitOptions: fit.fitOptions,
      pipes: picks.lotShape ? (site?.pipes ?? []).map((x) => ({ kind: x.kind, diameterIn: x.diameterIn })) : [],
      pipesChecked: pipesCovered(city ?? "", state),
      clearFt,
      slope: site && Number.isFinite(site.slopePct) ? { pct: Math.round(site.slopePct), uphill: COMPASS_8[Math.round(site.uphillBearing / 45) % 8] } : null,
      streetConfirmed: Boolean(site?.streetMatched),
    }),
    [siteBusy, researching, hasPosition, site, siteNote, plan, svg, picks, fit, city, state, clearFt],
  );
  useEffect(() => {
    if (loaded) onDesign?.(summary);
  }, [summary, onDesign, loaded]);

  // Turning the lot or resizing it changes what "left to right" means, so the
  // measured slope is re-expressed (unless the user typed their own).
  const LOT_KEYS: (keyof DesignPicks)[] = ["frontSide", "frontageFt", "depthFt", "frontStreetName"];
  const look = useMemo(() => designLook(picks.style, lookSeedFor(propertyKey, picks.lookSeed)), [picks.style, picks.lookSeed, propertyKey]);
  const set = <K extends keyof DesignPicks>(k: K, v: DesignPicks[K]) =>
    setPicks((p) => {
      const next = { ...p, [k]: v };
      return LOT_KEYS.includes(k) ? applySite(next, site, { keepRise: riseManual, rectangle, face, clearFt }) : next;
    });
  const setNum = (k: "targetSqft" | "frontageFt" | "depthFt") => (e: React.ChangeEvent<HTMLInputElement>) => {
    const n = Number(e.target.value);
    if (!Number.isFinite(n)) return;
    if (k === "targetSqft") setSizeManual(true);
    set(k, n);
  };
  const setRise = (k: "crossRiseFt" | "depthRiseFt") => (e: React.ChangeEvent<HTMLInputElement>) => {
    const n = e.target.value.trim() === "" ? 0 : Number(e.target.value);
    if (!Number.isFinite(n)) return;
    setRiseManual(true);
    setPicks((p) => {
      const next = { ...p, [k]: Math.max(-150, Math.min(150, n)) };
      return { ...next, terrain: classifyTerrain(next.crossRiseFt, next.depthRiseFt, next.frontageFt, next.depthFt) };
    });
  };
  const useMeasured = () => {
    setRiseManual(false);
    setPicks((p) => applySite(p, site, { keepRise: false, rectangle, face, clearFt }));
  };
  const chooseFace = (name: string) => {
    setFace(name);
    setPicks((p) => applySite(p, site, { keepRise: riseManual, rectangle, face: name, clearFt }));
  };
  const chooseClear = (ft: number) => {
    const v = Math.max(0, Math.min(50, ft));
    setClearFt(v);
    setPicks((p) => applySite(p, site, { keepRise: riseManual, rectangle, face, clearFt: v }));
  };
  const setOutline = (useRectangle: boolean) => {
    setRectangle(useRectangle);
    setPicks((p) => applySite(p, site, { keepRise: riseManual, rectangle: useRectangle, face, clearFt }));
  };
  const hasOutline = Boolean(site?.ring && site.ring.length >= 3);
  const outlined = hasOutline && !rectangle;
  const faceChoices = useMemo(() => (site?.ring ? frontChoices(site.ring, site.ringStreets ?? []) : []), [site]);
  const pipeCount = site?.pipes?.length ?? 0;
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
        // The block model from this view's camera is the geometry the picture must follow.
        const model = massingSvg(view, plan, picks);
        const massingPng = model ? await svgToPngDataUrl(model) : null;
        const planPng = massingPng ? null : await svgToPngDataUrl(svg);
        const res = await fetch("/api/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ propertyKey, view, picks, setbacks, lotSqft: lotSizeSqft || null, city, state, planPng, massingPng }),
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
    const brief = buildBrief(view, picks, plan, { hasPlanImage: false, hasMassingImage: true, hasReferenceRender: false, city, state });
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

  // Block models for every view: what each picture is told to follow, and a
  // preview of the shape before any picture is made.
  const models = useMemo(() => {
    const out: Partial<Record<ViewId, string>> = {};
    if (plan) for (const v of views) out[v] = massingSvg(v, plan, picks);
    return out;
    // `views` is derived from picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, picks]);

  const downloadModel = async (view: ViewId) => {
    const model = models[view];
    if (!model) return;
    try {
      const a = document.createElement("a");
      a.href = await svgToPngDataUrl(model);
      a.download = `block-model-${view}-${propertyKey.split("|")[0]}.png`;
      a.click();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Which saved pictures were made from the design now on screen.
  const [currentHash, setCurrentHash] = useState<string | null>(null);
  useEffect(() => {
    if (!setbacks) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await fetch("/api/render/hash", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ picks, setbacks }) });
        const data = (await res.json()) as { hash?: string };
        if (!cancelled && data.hash) setCurrentHash(data.hash);
      } catch {}
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [picks, setbacks]);
  const isStale = (r: RenderMeta) => currentHash !== null && Boolean(r.designHash) && r.designHash !== currentHash;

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
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 dark:border-slate-700 px-3 py-2">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-gray-500 dark:text-slate-400">Finishes for this property</p>
            <p className="text-sm text-gray-900 dark:text-white truncate">{look.name}</p>
            <p className="text-[11px] text-gray-500 dark:text-slate-400">Every view of this design uses the same finishes. Other properties get their own.</p>
          </div>
          <button
            type="button"
            onClick={() => set("lookSeed", nextLookSeed(picks.style, propertyKey, picks.lookSeed))}
            className="shrink-0 rounded-lg border border-gray-300 dark:border-slate-600 px-3 py-2 text-sm font-medium text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-800"
          >
            Shuffle look
          </button>
        </div>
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
            {sizeManual && verdictSqft && verdictSqft !== picks.targetSqft ? (
              <button type="button" onClick={() => setSizeManual(false)} className="mt-1 text-left text-[11px] font-semibold text-blue-600 hover:underline dark:text-blue-400">
                Use the verdict&apos;s {verdictSqft.toLocaleString()}
              </button>
            ) : null}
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
            <select
              value={picks.basement ? "y" : "n"}
              onChange={(e) => {
                setBasementManual(true);
                set("basement", e.target.value === "y");
              }}
              className={inputCls}
            >
              <option value="n">None</option>
              <option value="y">Basement / daylight level</option>
            </select>
          </label>
          <label>
            <span className={labelCls}>House shape</span>
            <select value={picks.massing} onChange={(e) => set("massing", e.target.value as DesignPicks["massing"])} className={inputCls}>
              <option value="auto">Best fit (L-shape if needed)</option>
              <option value="bar">Single rectangle</option>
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
            <input type="number" min={20} value={picks.frontageFt} onChange={setNum("frontageFt")} disabled={outlined} title={outlined ? "Set by the parcel outline" : undefined} className={`${inputCls} disabled:opacity-60`} />
          </label>
          <label>
            <span className={labelCls}>Lot depth ft</span>
            <input type="number" min={30} value={picks.depthFt} onChange={setNum("depthFt")} disabled={outlined} title={outlined ? "Set by the parcel outline" : undefined} className={`${inputCls} disabled:opacity-60`} />
          </label>
          <label>
            <span className={labelCls}>Front street is to the</span>
            <select value={picks.frontSide} onChange={(e) => set("frontSide", e.target.value as DesignPicks["frontSide"])} disabled={outlined && faceChoices.length > 0} title={outlined ? "Set by the street the house faces" : undefined} className={`${inputCls} disabled:opacity-60`}>
              <option value="N">North</option>
              <option value="E">East</option>
              <option value="S">South</option>
              <option value="W">West</option>
            </select>
          </label>
          {hasOutline && (
            <label>
              <span className={labelCls}>Lot outline</span>
              <select value={rectangle ? "rect" : "real"} onChange={(e) => setOutline(e.target.value === "rect")} className={inputCls}>
                <option value="real">Real parcel shape</option>
                <option value="rect">Simple rectangle</option>
              </select>
            </label>
          )}
          {outlined && faceChoices.length > 1 && (
            <label className="col-span-2">
              <span className={labelCls}>House faces</span>
              <select value={picks.frontStreetName} onChange={(e) => chooseFace(e.target.value)} className={inputCls}>
                {faceChoices.map((c) => {
                  const mine = normalizeStreet(c.name) === normalizeStreet(streetFromAddress(props.address));
                  const label = mine ? streetFromAddress(props.address) || c.name : c.name;
                  return <option key={c.name} value={label}>{label} ({c.lengthFt} ft of frontage)</option>;
                })}
              </select>
            </label>
          )}
          {outlined && pipeCount > 0 && (
            <label>
              <span className={labelCls}>Keep clear of city pipes, ft each side</span>
              <input type="number" min={0} max={50} step={1} value={clearFt} onChange={(e) => chooseClear(Number(e.target.value) || 0)} className={inputCls} />
            </label>
          )}
          <label>
            <span className={labelCls}>Street setting</span>
            <select value={picks.streetSetting} onChange={(e) => set("streetSetting", e.target.value as DesignPicks["streetSetting"])} className={inputCls}>
              {STREET_SETTINGS.map((id) => (
                <option key={id} value={id}>{STREET_SETTING_LABELS[id]}</option>
              ))}
            </select>
          </label>
          <label className="col-span-2">
            <span className={labelCls}>Front street name</span>
            <input value={picks.frontStreetName} onChange={(e) => set("frontStreetName", e.target.value.slice(0, 60))} disabled={outlined && faceChoices.length > 0} className={`${inputCls} disabled:opacity-60`} />
          </label>
          <label>
            <span className={labelCls}>Corner lot</span>
            <select
              value={picks.cornerLot ? "y" : "n"}
              disabled={outlined}
              title={outlined ? "Set by the parcel outline" : undefined}
              onChange={(e) => {
                const corner = e.target.value === "y";
                setPicks((p) => ({ ...p, cornerLot: corner, garageDoors: !corner && p.garageDoors === "side_street" ? "side_court" : p.garageDoors }));
              }}
              className={`${inputCls} disabled:opacity-60`}
            >
              <option value="n">No</option>
              <option value="y">Yes</option>
            </select>
          </label>
          {picks.streetSetting === "tee" && (
            <label className="col-span-2">
              <span className={labelCls}>Street that ends opposite the house</span>
              <input value={picks.facingStreetName} onChange={(e) => set("facingStreetName", e.target.value.slice(0, 60))} className={inputCls} />
            </label>
          )}
          <label>
            <span className={labelCls}>Ground rises left → right, ft</span>
            <input type="number" step={0.5} value={picks.crossRiseFt} onChange={setRise("crossRiseFt")} className={inputCls} />
          </label>
          <label>
            <span className={labelCls}>Ground rises street → back, ft</span>
            <input type="number" step={0.5} value={picks.depthRiseFt} onChange={setRise("depthRiseFt")} className={inputCls} />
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
        <p className="mt-2 text-[11px] leading-relaxed text-gray-500 dark:text-slate-400">
          Left and right are as you stand in the street facing the house. A minus number means the ground falls instead.{" "}
          {siteBusy ? (
            <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400"><Loader2 size={11} className="animate-spin" /> Measuring the slope and street side…</span>
          ) : site ? (
            <>
              {riseManual ? "You set the slope by hand. " : `Measured from USGS elevation data: about a ${Math.round(site.slopePct)}% grade, uphill toward the ${COMPASS_8[Math.round(site.uphillBearing / 45) % 8]}. `}
              {site.streetMatched && site.streetSide ? `Road data puts ${site.streetName} on the ${SIDE_WORD[site.streetSide]} side${site.facingStreet ? `, with ${site.facingStreet} meeting it opposite the lot` : ""}. ` : "The street side couldn't be confirmed from road data, so check it above. "}
              {outlined
                ? `The lot is drawn from its recorded outline (${site.parcelSource}). `
                : hasOutline ? "" : site.ring === null ? "No parcel outline is available for this address yet, so the lot is drawn as a rectangle from the frontage and depth above. " : ""}
              {outlined && site.pipes !== undefined
                ? pipeCount > 0
                  ? `The city's utility map shows ${pipeCount} main${pipeCount > 1 ? "s" : ""} crossing the lot (${[...new Set(site.pipes.map((x) => `${x.diameterIn ? `${x.diameterIn}" ` : ""}${x.kind}`))].join(", ")}); the house is kept clear of them. `
                  : pipesCovered(city ?? "", state) ? "The city's utility map shows no mains crossing the lot. " : "Utility mains and easements aren't checked for this city yet. "
                : ""}
              {riseManual && <button onClick={useMeasured} className="font-semibold text-blue-600 dark:text-blue-400 hover:underline">Use the measured slope</button>}
              {!riseManual && <button onClick={() => void measureSite(false)} className="font-semibold text-blue-600 dark:text-blue-400 hover:underline">Re-measure</button>}
            </>
          ) : typeof lat === "number" && typeof lng === "number" ? (
            <>
              {siteNote ?? "The slope hasn't been measured yet."}{" "}
              <button onClick={() => void measureSite(true)} className="font-semibold text-blue-600 dark:text-blue-400 hover:underline">Measure it</button>
            </>
          ) : (
            "This property has no map position, so the slope can't be measured. Enter it above if the lot isn't flat."
          )}
          {site && siteNote ? ` ${siteNote}` : ""}
        </p>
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
              className="mx-auto max-w-xl overflow-hidden rounded-xl border border-gray-100 dark:border-slate-700 bg-white [&>svg]:h-auto [&>svg]:w-full"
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
              Dashed line = setback envelope. Red numbers = camera positions for the views below.{" "}
              {plan.shape ? "The lot is drawn from its recorded parcel outline; the house is a simple rectangle placed inside the setbacks." : "The plan assumes a rectangular lot."}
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
                const stale = latest ? isStale(latest) : false;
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
                          {stale && (
                            <span className="absolute left-2 top-2 rounded-md bg-amber-500 px-2 py-1 text-[11px] font-semibold text-white shadow">
                              From an earlier design
                            </span>
                          )}
                        </button>
                      ) : models[v] ? (
                        <div className="relative h-full w-full">
                          <div
                            className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
                            role="img"
                            aria-label={`Block model of the house and lot for the ${VIEW_LABELS[v]} view`}
                            // Built by massingSvg() from numbers only.
                            dangerouslySetInnerHTML={{ __html: models[v]! }}
                          />
                          <span className="absolute left-2 top-2 rounded-md bg-white/90 px-2 py-1 text-[11px] font-medium text-gray-700 shadow-sm">
                            Block model the picture will follow
                          </span>
                        </div>
                      ) : (
                        <ImageIcon size={22} className="text-gray-300 dark:text-slate-600" />
                      )}
                    </div>
                    <div className="flex items-center gap-2 px-3 py-2">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-orange-700 text-[10px] font-bold text-white">{i + 1}</span>
                      <span className="min-w-0 flex-1 text-xs font-medium leading-tight text-gray-800 dark:text-slate-100">{VIEW_LABELS[v]}</span>
                      <button
                        onClick={() => void copyBrief(v)}
                        title="Copy the brief for this view (to paste into ChatGPT with the plan)"
                        className="inline-flex items-center gap-1 rounded-md border border-gray-200 dark:border-slate-600 px-2 py-1 text-[11px] text-gray-600 dark:text-slate-300"
                      >
                        <Copy size={11} /> {copied === v ? "Copied" : "Brief"}
                      </button>
                      <button
                        onClick={() => void downloadModel(v)}
                        title="Download the block model for this view (attach it with the brief in ChatGPT)"
                        className="inline-flex items-center gap-1 rounded-md border border-gray-200 dark:border-slate-600 px-2 py-1 text-[11px] text-gray-600 dark:text-slate-300"
                      >
                        <Download size={11} /> Model
                      </button>
                      <button
                        onClick={() => void generate(v)}
                        disabled={busyView !== null || enabled !== true}
                        className="inline-flex items-center gap-1 rounded-md bg-gray-900 dark:bg-white px-2.5 py-1 text-[11px] font-semibold text-white dark:text-gray-900 disabled:opacity-40"
                      >
                        <Camera size={11} /> {latest ? (stale ? "Update" : "Redo") : "Generate"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-gray-400 leading-snug">
              Every picture is made from the block model of this plan, seen from that view&apos;s camera, so the shape of the house and lot
              stays the same from view to view. Start with view 1: later views copy its materials. Change the design and the old pictures
              are marked so you can update them. These are concept images: trust the plan for dimensions.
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

/**
 * Concept rendering orchestration: validate picks → draw plan → write brief →
 * call the image model → save.
 *
 * The server rebuilds the plan and the brief itself from the validated picks;
 * it never accepts prompt text from the browser apart from a short, bounded
 * notes field. A rolling 24-hour cap (RENDER_DAILY_CAP, default 30 images)
 * bounds spend across the whole app.
 */

import { randomUUID } from "node:crypto";
import { designHash } from "./hash";
import { buildBrief, viewsFor } from "./brief";
import { generateImage, RenderError, type FetchLike } from "./openai";
import { computeSitePlan } from "./site-plan";
import { classifyTerrain } from "./terrain";
import { bbox, coerceLotShape } from "./parcel";
import { getRenderStore, type RenderStore } from "./store";
import {
  clamp,
  FRONT_IDS,
  ROOF_IDS,
  STREET_SETTINGS,
  STYLE_IDS,
  VIEW_IDS,
  type DesignPicks,
  type PlanSetbacks,
  type RenderMeta,
  type SitePlan,
  type StyleId,
  type ViewId,
} from "./types";

export const DEFAULT_RENDER_DAILY_CAP = 30;
/** Largest plan image accepted from the browser (base64 characters). */
const MAX_PLAN_CHARS = 3_000_000;

export function renderDailyCap(): number {
  const v = Number(process.env.RENDER_DAILY_CAP);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_RENDER_DAILY_CAP;
}

function text(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function numIn(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, lo, hi) : fallback;
}

function oneOf<T extends string | number>(v: unknown, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly unknown[]).includes(v) ? (v as T) : fallback;
}

/** Make untrusted picks safe: every field bounded, enumerated or defaulted. */
export function coercePicks(raw: unknown): DesignPicks {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const cornerLot = o.cornerLot === true;
  let garageDoors = oneOf(o.garageDoors, ["front", "side_court", "side_street"] as const, "front");
  if (garageDoors === "side_street" && !cornerLot) garageDoors = "side_court";
  const lotShape = coerceLotShape(o.lotShape);
  // A real outline sets the lot's size; the two numbers are its bounding box.
  const box = lotShape ? bbox(lotShape.pts) : null;
  const frontageFt = box ? Math.max(20, Math.round(box.x1 - box.x0)) : numIn(o.frontageFt, 20, 2000, 80);
  const depthFt = box ? Math.max(30, Math.round(box.y1 - box.y0)) : numIn(o.depthFt, 30, 3000, 120);
  const rise = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(-150, Math.min(150, Math.round(n * 2) / 2)) : 0;
  };
  const crossRiseFt = rise(o.crossRiseFt);
  const depthRiseFt = rise(o.depthRiseFt);
  // Measured rises decide the terrain class; older designs only carry the class.
  const terrain = crossRiseFt !== 0 || depthRiseFt !== 0
    ? classifyTerrain(crossRiseFt, depthRiseFt, frontageFt, depthFt)
    : oneOf(o.terrain, ["flat", "gentle", "steep"] as const, "flat");
  return {
    style: oneOf(o.style, STYLE_IDS, "nw_midcentury") as StyleId,
    roof: oneOf(o.roof, ROOF_IDS, "auto"),
    frontCharacter: oneOf(o.frontCharacter, FRONT_IDS, "auto"),
    levels: oneOf(Number(o.levels), [1, 2, 3] as const, 2),
    basement: o.basement === true,
    targetSqft: Math.round(numIn(o.targetSqft, 600, 30_000, 3500)),
    garageBays: oneOf(Number(o.garageBays), [0, 2, 3] as const, 2),
    garageDoors,
    frontageFt,
    depthFt,
    frontSide: oneOf(o.frontSide, ["N", "E", "S", "W"] as const, "S"),
    frontStreetName: text(o.frontStreetName, 60),
    cornerLot,
    sideStreetOn: oneOf(o.sideStreetOn, ["left", "right"] as const, "right"),
    sideStreetName: text(o.sideStreetName, 60),
    terrain,
    crossRiseFt,
    depthRiseFt,
    streetSetting: oneOf(o.streetSetting, STREET_SETTINGS, "midblock"),
    facingStreetName: text(o.facingStreetName, 60),
    lotShape,
    massing: oneOf(o.massing, ["auto", "bar"] as const, "auto"),
    frontBearing: lotShape && Number.isFinite(Number(o.frontBearing)) && o.frontBearing !== null ? ((Number(o.frontBearing) % 360) + 360) % 360 : null,
    notes: text(o.notes, 300),
    lookSeed: text(o.lookSeed, 12).replace(/[^a-z0-9]/gi, ""),
  };
}

export function coerceSetbacks(raw: unknown): PlanSetbacks | null {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const req = (v: unknown) => {
    const n = Number(v);
    return v !== null && v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 && n <= 300 ? n : null;
  };
  const frontFt = req(o.frontFt);
  const rearFt = req(o.rearFt);
  const sideFt = req(o.sideFt);
  if (frontFt === null || rearFt === null || sideFt === null) return null;
  const opt = (v: unknown, lo: number, hi: number) => {
    const n = Number(v);
    return v !== null && v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : null;
  };
  return {
    frontFt,
    rearFt,
    sideFt,
    // Corner lots with no street-side setback on file: treat that edge as a second front.
    streetSideFt: req(o.streetSideFt) ?? frontFt,
    upperSideFt: opt(o.upperSideFt, 0, 300),
    maxHeightFt: opt(o.maxHeightFt, 8, 400),
    maxLotCoveragePct: opt(o.maxLotCoveragePct, 1, 100),
    maxFAR: opt(o.maxFAR, 0.02, 25),
  };
}

export { designHash } from "./hash";

export function isPropertyKey(v: unknown): v is string {
  return typeof v === "string" && /^[a-z0-9]{3,80}\|[a-z0-9]{0,40}$/.test(v);
}

export interface RenderRequest {
  propertyKey: string;
  view: ViewId;
  picks: DesignPicks;
  setbacks: PlanSetbacks;
  lotSqft?: number | null;
  city?: string;
  state?: string;
  /** PNG data URL of the site plan, drawn in the browser from the same inputs. */
  planPng?: string | null;
  /** PNG data URL of the 3D block model from this view's camera. Preferred over the plan. */
  massingPng?: string | null;
  /** An earlier render of this design to keep the house consistent across views. */
  referenceId?: string | null;
}

export type RenderOutcome =
  | { status: "ready"; render: RenderMeta; brief: string; plan: SitePlan }
  | { status: "capped" | "error" | "blocked" | "disabled"; reason: string };

export function isPngDataUrl(v: unknown): v is string {
  return typeof v === "string" && v.startsWith("data:image/png;base64,") && v.length <= MAX_PLAN_CHARS && /^[A-Za-z0-9+/=]+$/.test(v.slice(22, 222));
}

/** Plan + brief for a design without generating anything (preview / copy-paste path). */
export function previewBrief(
  view: ViewId,
  picks: DesignPicks,
  setbacks: PlanSetbacks,
  ctx: { lotSqft?: number | null; city?: string; state?: string; hasPlanImage?: boolean; hasMassingImage?: boolean; hasReferenceRender?: boolean; propertyKey?: string } = {},
): { plan: SitePlan; brief: string } {
  const plan = computeSitePlan(picks, setbacks, { lotSqft: ctx.lotSqft });
  const brief = buildBrief(view, picks, plan, {
    hasPlanImage: ctx.hasPlanImage ?? true,
    hasMassingImage: ctx.hasMassingImage ?? false,
    hasReferenceRender: ctx.hasReferenceRender ?? false,
    propertyKey: ctx.propertyKey,
    city: ctx.city,
    state: ctx.state,
  });
  return { plan, brief };
}

export async function createRender(
  req: RenderRequest,
  opts: { store?: RenderStore; fetchImpl?: FetchLike; apiKey?: string; now?: Date } = {},
): Promise<RenderOutcome> {
  const store = opts.store ?? (await getRenderStore());
  const now = opts.now ?? new Date();

  if (!viewsFor(req.picks).includes(req.view) || !(VIEW_IDS as readonly string[]).includes(req.view)) {
    return { status: "error", reason: "That view isn't available for this design" };
  }
  const used = await store.countSince(new Date(now.getTime() - 86_400_000));
  if (used >= renderDailyCap()) {
    return { status: "capped", reason: `Daily rendering limit reached (${renderDailyCap()} images in 24 hours). Try again later.` };
  }

  // Keep later views consistent with an earlier one — same property only.
  // With no explicit reference, reuse the newest render of this exact design
  // (the arrival view if there is one), the way a single ChatGPT thread kept
  // the house consistent from view to view.
  const hash = designHash(req.picks, req.setbacks);
  let referenceUrl: string | null = null;
  let referenceId = req.referenceId ?? null;
  if (!referenceId) {
    const same = (await store.listByProperty(req.propertyKey)).filter((m) => m.designHash === hash && m.view !== req.view);
    referenceId = (same.find((m) => m.view === "arrival") ?? same[0])?.id ?? null;
  }
  if (referenceId) {
    const ref = await store.get(referenceId);
    if (ref && ref.propertyKey === req.propertyKey) referenceUrl = `data:${ref.mime};base64,${ref.imageB64}`;
  }
  const massingUrl = isPngDataUrl(req.massingPng) ? req.massingPng : null;
  // The block model carries the geometry; the flat plan is only a fallback.
  const planUrl = !massingUrl && isPngDataUrl(req.planPng) ? req.planPng : null;

  const { plan, brief } = previewBrief(req.view, req.picks, req.setbacks, {
    lotSqft: req.lotSqft,
    city: req.city,
    state: req.state,
    hasPlanImage: Boolean(planUrl),
    hasMassingImage: Boolean(massingUrl),
    hasReferenceRender: Boolean(referenceUrl),
    propertyKey: req.propertyKey,
  });

  try {
    const img = await generateImage(
      { prompt: brief, references: [massingUrl ?? planUrl, referenceUrl].filter((u): u is string => Boolean(u)) },
      { fetchImpl: opts.fetchImpl, apiKey: opts.apiKey },
    );
    const meta: RenderMeta = {
      id: randomUUID(),
      propertyKey: req.propertyKey,
      view: req.view,
      model: img.model,
      quality: img.quality,
      size: img.size,
      createdAt: now.toISOString(),
      designHash: hash,
      costUsd: img.costUsd,
      mime: img.mime,
    };
    await store.put({ ...meta, brief, imageB64: img.b64 });
    return { status: "ready", render: meta, brief, plan };
  } catch (e) {
    if (e instanceof RenderError) {
      if (e.code === "no_api_key") {
        console.error("[render]", e.message);
        return { status: "disabled", reason: "Image generation isn't set up on this server yet" };
      }
      if (e.code === "moderation_blocked") return { status: "blocked", reason: e.message };
      return { status: "error", reason: e.message };
    }
    console.error("[render] unexpected failure:", e);
    return { status: "error", reason: "The rendering could not be created" };
  }
}

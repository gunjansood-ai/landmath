/**
 * /api/render — concept renderings for a property.
 *
 *   GET   ?property=<planKey>
 *         Saved renderings for the property (newest first, no image bytes),
 *         plus whether image generation is switched on for this deployment.
 *
 *   POST  { propertyKey, view, picks, setbacks, lotSqft, city, state,
 *           planPng?, referenceId? }
 *         Generates one view. The server validates the picks, redraws the
 *         plan maths and writes the brief itself — the only free text taken
 *         from the browser is a short notes field. Can take up to ~2 minutes.
 */

import { NextRequest, NextResponse } from "next/server";
import { imageModel, imageQuality, renderingEnabled } from "@/lib/render/openai";
import {
  coercePicks,
  coerceSetbacks,
  createRender,
  isPngDataUrl,
  isPropertyKey,
  renderDailyCap,
} from "@/lib/render/service";
import { getRenderStore } from "@/lib/render/store";
import { VIEW_IDS, type ViewId } from "@/lib/render/types";
import { sendAlert } from "@/lib/notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

function short(v: unknown, max: number): string | undefined {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) || undefined : undefined;
}

export async function GET(req: NextRequest) {
  const property = new URL(req.url).searchParams.get("property");
  if (!isPropertyKey(property)) return json({ error: "property key is required" }, 400);
  try {
    const store = await getRenderStore();
    const renders = await store.listByProperty(property);
    return json({
      enabled: renderingEnabled(),
      model: imageModel(),
      quality: imageQuality(),
      dailyCap: renderDailyCap(),
      renders,
    });
  } catch (e) {
    console.error("[render] list failed:", e);
    return json({ error: "Renderings are unavailable right now" }, 503);
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  if (!isPropertyKey(body.propertyKey)) return json({ error: "propertyKey is required" }, 400);
  if (!(VIEW_IDS as readonly string[]).includes(String(body.view))) return json({ error: "unknown view" }, 400);
  const setbacks = coerceSetbacks(body.setbacks);
  if (!setbacks) return json({ error: "front, rear and side setbacks are required" }, 400);
  if (body.planPng !== undefined && body.planPng !== null && !isPngDataUrl(body.planPng)) {
    return json({ error: "planPng must be a PNG data URL under 2 MB" }, 400);
  }
  if (body.massingPng !== undefined && body.massingPng !== null && !isPngDataUrl(body.massingPng)) {
    return json({ error: "massingPng must be a PNG data URL under 2 MB" }, 400);
  }
  const lot = Number(body.lotSqft);

  const out = await createRender({
    propertyKey: body.propertyKey,
    view: body.view as ViewId,
    picks: coercePicks(body.picks),
    setbacks,
    lotSqft: Number.isFinite(lot) && lot >= 200 ? lot : null,
    city: short(body.city, 80),
    state: short(body.state, 2),
    planPng: (body.planPng as string | null | undefined) ?? null,
    massingPng: (body.massingPng as string | null | undefined) ?? null,
    referenceId: short(body.referenceId, 64) ?? null,
  });

  if (out.status === "error") await sendAlert(`⚠️ Rendering failed (${String(body.view)}): ${out.reason}`);
  const status = out.status === "ready" ? 200 : out.status === "capped" ? 429 : out.status === "blocked" ? 422 : out.status === "disabled" ? 503 : 502;
  return json(out, status);
}

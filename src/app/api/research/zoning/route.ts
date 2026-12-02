/**
 * /api/research/zoning — researched zoning rules for one district.
 *
 *   GET    ?state=&city=&county=&zone=&lot=&corner=1
 *          Read-only and instant. Answers from the shared cache; when the
 *          record is past its refresh date (or a change check is due) the
 *          refresh runs AFTER the response, so the page never waits on it.
 *
 *   POST   { state, city, county, zone, lotSqft, address, cornerLot, force, deep }
 *          Runs live research (reads the city's code on the web). Takes up to
 *          a few minutes the first time a district is seen; the result is
 *          saved for everyone after that. `deep: true` uses the more thorough
 *          (and ~30x costlier) model — that's what the Re-research button sends.
 *
 *   PATCH  { key, field, value?, lotSqft?, note? }
 *          A person fixes or confirms a number. In production this needs the
 *          RESEARCH_ADMIN_TOKEN (header x-research-token) because the cache
 *          is shared by every user.
 */

import { after, NextRequest, NextResponse } from "next/server";
import {
  backgroundRefresh,
  changeCheck,
  isCorrectableField,
  lookupZoning,
  researchNow,
  saveCorrection,
  type ZoningAnswer,
} from "@/lib/research/service";
import { deepResearchModel } from "@/lib/research/engine";
import type { ZoningQuery } from "@/lib/research/types";
import { sendAlert } from "@/lib/notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Live research reads several code pages; give it room. */
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" };

/** Single-line, bounded text — these values end up inside a research prompt. */
function clean(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : undefined;
}

function parseQuery(src: Record<string, unknown>): ZoningQuery | { error: string } {
  const state = clean(src.state, 10)?.toUpperCase();
  if (!state || !/^[A-Z]{2}$/.test(state)) return { error: "state must be a 2-letter code" };
  const city = clean(src.city, 80);
  const county = clean(src.county, 80);
  if (!city && !county) return { error: "city or county is required" };
  const zone = clean(src.zone, 40);
  if (zone && !/^[A-Za-z0-9 .\-/()+]+$/.test(zone)) return { error: "zone has unsupported characters" };
  const lotRaw = Number(src.lotSqft ?? src.lot);
  const lotSqft = Number.isFinite(lotRaw) && lotRaw >= 200 && lotRaw <= 50_000_000 ? Math.round(lotRaw) : undefined;
  const corner = src.cornerLot === true || src.corner === "1" || src.corner === "true";
  return { state, city, county, zone, lotSqft, address: clean(src.address, 200), cornerLot: corner };
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function GET(req: NextRequest) {
  const q = parseQuery(Object.fromEntries(new URL(req.url).searchParams));
  if ("error" in q) return json({ error: q.error }, 400);

  let answer: ZoningAnswer;
  try {
    answer = await lookupZoning(q);
  } catch (e) {
    console.error("[research] lookup failed:", e);
    return json({ status: "error", reason: "Zoning cache is unavailable right now" }, 503);
  }

  if (answer.status === "ready" && answer.refreshDue) {
    // Past its refresh date: serve what we have, re-read the code afterwards.
    after(async () => {
      const out = await backgroundRefresh(q);
      if (out.status === "error") console.warn("[research] background refresh failed:", out.reason);
    });
  } else if (answer.status === "ready" && answer.changeCheckDue) {
    after(async () => {
      const out = await changeCheck(q);
      if (out.changed) {
        await sendAlert(`⚠️ Zoning change spotted: ${q.city ?? q.county}, ${q.state} · ${q.zone} — will re-research on next use`);
      }
    });
  }
  return json(answer);
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  const q = parseQuery(body);
  if ("error" in q) return json({ error: q.error }, 400);
  if (!q.zone && !q.address) return json({ error: "zone or address is required" }, 400);

  try {
    if (body.force !== true && q.zone) {
      const cached = await lookupZoning(q);
      // Already usable and current — don't spend on it again.
      if (cached.status === "ready" && !cached.stale) return json(cached);
      if (cached.status === "pending") return json(cached, 202);
    }
    const out = await researchNow(q, { model: body.deep === true ? deepResearchModel() : undefined });
    if (out.status === "error") {
      await sendAlert(`⚠️ Zoning research failed: ${q.city ?? q.county}, ${q.state} · ${q.zone ?? q.address} — ${out.reason ?? "unknown"}`);
    }
    const status = out.status === "pending" ? 202 : out.status === "capped" ? 429 : out.status === "error" ? 502 : 200;
    return json(out, status);
  } catch (e) {
    console.error("[research] research failed:", e);
    return json({ status: "error", reason: "Research could not run right now" }, 500);
  }
}

export async function PATCH(req: NextRequest) {
  const required = process.env.RESEARCH_ADMIN_TOKEN;
  if (required) {
    if (req.headers.get("x-research-token") !== required) return json({ error: "Editing needs the admin token" }, 401);
  } else if (process.env.NODE_ENV === "production") {
    // Shared cache + no token configured: refuse rather than let anyone edit it.
    return json({ error: "Editing is off until RESEARCH_ADMIN_TOKEN is set for this deployment" }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  const key = clean(body.key, 200);
  const field = clean(body.field, 40);
  if (!key || !key.startsWith("zoning|")) return json({ error: "key is required" }, 400);
  if (!field || !isCorrectableField(field)) return json({ error: "field cannot be edited" }, 400);

  let value: number | null | undefined;
  if (body.value === undefined) value = undefined; // confirm the current value
  else if (body.value === null) value = null;
  else {
    const n = Number(body.value);
    if (!Number.isFinite(n) || n < 0 || n > 50_000_000) return json({ error: "value must be a number" }, 400);
    value = n;
  }
  const lotRaw = Number(body.lotSqft);
  const lotSqft = Number.isFinite(lotRaw) && lotRaw >= 200 ? Math.round(lotRaw) : undefined;

  try {
    const record = await saveCorrection(key, { field, value, lotSqft, note: clean(body.note, 200) });
    if (!record) return json({ error: "No record with that key" }, 404);
    return json({ status: "ready", key, record });
  } catch (e) {
    console.error("[research] correction failed:", e);
    return json({ error: "Could not save the correction" }, 500);
  }
}

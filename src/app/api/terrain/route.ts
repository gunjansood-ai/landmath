/**
 * GET /api/terrain?lat=&lng=&street=&frontage=&state=
 *
 * Ground slope (USGS 3DEP), street side / T-junction (Census TIGER) and the real
 * parcel outline (state parcel layer, Washington today) for one
 * address, for the rendering studio. Public data, no key, nothing stored: the
 * answer for a spot never changes, so the CDN keeps it for a month.
 */

import { NextRequest, NextResponse } from "next/server";
import { readSite } from "@/lib/render/terrain";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const lat = Number(p.get("lat"));
  const lng = Number(p.get("lng"));
  // US only (incl. Alaska and Hawaii).
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 17 || lat > 72 || lng < -180 || lng > -64) {
    return NextResponse.json({ error: "Need a US latitude and longitude" }, { status: 400 });
  }
  const street = (p.get("street") ?? "").slice(0, 80);
  const frontage = Number(p.get("frontage"));
  const state = (p.get("state") ?? "").slice(0, 2).toUpperCase();
  const site = await readSite(lat, lng, street, Number.isFinite(frontage) && frontage > 10 ? Math.min(frontage, 600) : undefined, state, (p.get("city") ?? "").slice(0, 60));
  const ok = site.ground !== null || site.street !== null;
  return NextResponse.json(site, {
    headers: {
      // Cache real answers for a month; retry soon after an upstream hiccup.
      "Cache-Control": ok && site.notes.length === 0 ? "public, s-maxage=2592000, max-age=86400" : "no-store",
    },
  });
}

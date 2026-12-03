/**
 * POST /api/render/hash { picks, setbacks } → { hash }
 *
 * The fingerprint the server would store for this design, so the studio can
 * tell which saved renderings match the design on screen and which were made
 * from an earlier one. No side effects.
 */

import { NextRequest, NextResponse } from "next/server";
import { coercePicks, coerceSetbacks, designHash } from "@/lib/render/service";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const setbacks = coerceSetbacks(body.setbacks);
  if (!setbacks) return NextResponse.json({ error: "setbacks are required" }, { status: 400 });
  return NextResponse.json({ hash: designHash(coercePicks(body.picks), setbacks) }, { headers: { "Cache-Control": "no-store" } });
}

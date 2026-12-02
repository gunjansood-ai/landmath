/**
 * GET /api/render/image?id=<render id> — the image bytes for one rendering.
 * Renderings never change once saved, so the response is cached for good.
 */

import { NextRequest, NextResponse } from "next/server";
import { getRenderStore } from "@/lib/render/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function GET(req: NextRequest) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{16,64}$/i.test(id)) return NextResponse.json({ error: "id is required" }, { status: 400 });
  try {
    const store = await getRenderStore();
    const rec = await store.get(id);
    if (!rec) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const mime = ALLOWED_MIME.has(rec.mime) ? rec.mime : "image/jpeg";
    return new NextResponse(new Uint8Array(Buffer.from(rec.imageB64, "base64")), {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    console.error("[render] image fetch failed:", e);
    return NextResponse.json({ error: "Image unavailable" }, { status: 503 });
  }
}

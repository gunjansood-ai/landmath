/**
 * GET /api/research/health — is the research cache wired up?
 *
 * Reports which storage backend is live, how many districts are cached, how
 * many research runs happened in the last 24 hours against the daily cap, and
 * whether the API key is present. No secrets are returned.
 */

import { NextResponse } from "next/server";
import { deepResearchModel, researchModel } from "@/lib/research/engine";
import { changeCheckDays, ttlDays } from "@/lib/research/resolve";
import { dailyCap } from "@/lib/research/service";
import { getStore } from "@/lib/research/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const base = {
    model: researchModel(),
    deepModel: deepResearchModel(),
    hasAnthropicKey: Boolean(process.env.ANTHROPIC_API_KEY),
    editingEnabled: Boolean(process.env.RESEARCH_ADMIN_TOKEN) || process.env.NODE_ENV !== "production",
    dailyCap: dailyCap(),
    refreshAfterDays: ttlDays(),
    changeCheckEveryDays: changeCheckDays(),
  };
  try {
    const store = await getStore();
    const dayAgo = new Date(Date.now() - 86_400_000);
    const [records, runs24h, estSpend24hUsd] = await Promise.all([
      store.list(500),
      store.runsSince(dayAgo),
      store.costSince(dayAgo),
    ]);
    const byTier = { verified: 0, researched: 0, estimated: 0 };
    for (const r of records) byTier[r.tier] = (byTier[r.tier] ?? 0) + 1;
    return NextResponse.json(
      { ok: true, backend: store.backend, districts: records.length, byTier, runs24h, estSpend24hUsd, ...base },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("[research] health check failed:", e);
    return NextResponse.json(
      { ok: false, error: "Cache backend is not reachable", ...base },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

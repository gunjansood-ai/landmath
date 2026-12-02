/**
 * Live end-to-end check of the research engine against a district we verified
 * by hand: Medina, WA · R-16 · 10,756 sf corner lot (7920 NE 26th St).
 *
 * This DOES call the Anthropic API (web search + fetch) and costs real money
 * — roughly a dollar. It gives the engine no hints, so a pass means it found
 * the interim-ordinance numbers on its own.
 *
 *   npx tsx --env-file=.env.local scripts/research-live-check.ts
 *   npx tsx --env-file=.env.local scripts/research-live-check.ts "Bellevue" "SR-3" 9000
 */

import { researchZoning, researchModel } from "../src/lib/research/engine";
import { mergeResearch } from "../src/lib/research/service";
import { resolveForLot } from "../src/lib/research/resolve";
import type { ZoningQuery } from "../src/lib/research/types";

const [, , cityArg, zoneArg, lotArg, stateArg, countyArg] = process.argv;
const custom = Boolean(cityArg);

const q: ZoningQuery = custom
  ? { state: stateArg ?? "WA", city: cityArg, county: countyArg ?? "King", zone: zoneArg, lotSqft: Number(lotArg) || undefined }
  : { state: "WA", city: "Medina", county: "King", zone: "R-16", lotSqft: 10756, cornerLot: true };

/** Hand-verified, Aug 2026, under Ord. 1052/1059. */
const EXPECTED = {
  frontSetbackFt: 26,
  rearSetbackFt: 26,
  sideSetbackFt: 15,
  maxHeightFt: 25,
  maxLotCoveragePct: 29.17,
  maxImperviousPct: 55,
} as const;

async function main() {
  console.log(`Researching ${q.city}, ${q.state} · ${q.zone} · lot ${q.lotSqft ?? "n/a"} sf · model ${researchModel()}`);
  const timeoutMs = Number(process.env.LIVE_TIMEOUT_MS) || undefined;
  const { draft, usage } = await researchZoning(q, {}, { timeoutMs });
  const record = mergeResearch(null, q, draft);
  const r = resolveForLot(record, q.lotSqft, { cornerLot: q.cornerLot });

  console.log(`\nDone in ${Math.round(usage.ms / 1000)}s · ${usage.turns} turns · ${usage.searches} searches · ${usage.fetches} fetches · ${usage.inputTokens.toLocaleString()} in + ${usage.cacheReadTokens.toLocaleString()} cached + ${usage.cacheWriteTokens.toLocaleString()} cache-write / ${usage.outputTokens.toLocaleString()} out tokens · est. $${usage.estCostUsd.toFixed(2)}`);
  console.log(`Confidence ${record.confidence} · basis ${r.basis} · bands ${record.rules.lotSizeBands.length} · stepbacks ${JSON.stringify(record.rules.stepbacks.map((s) => `${s.appliesTo}:${s.setbackFt}ft>${s.aboveHeightFt}ft`))}`);
  console.log(`Summary: ${record.summary ?? "—"}`);
  console.log(`\nResolved for this lot:`);
  for (const k of ["frontSetbackFt", "rearSetbackFt", "sideSetbackFt", "streetSideSetbackFt", "maxHeightFt", "maxLotCoveragePct", "maxImperviousPct", "maxFAR"] as const) {
    const c = record.rules[k];
    console.log(`  ${k.padEnd(20)} ${String(r[k]).padEnd(7)} ${c.section ?? ""}${c.note ? `  (${c.note})` : ""}`);
  }
  console.log(`\nFlags:`);
  for (const f of record.rules.flags) console.log(`  [${f.kind}] ${f.text}`);
  console.log(`\nSources:`);
  for (const s of record.sources) console.log(`  ${s.title} — ${s.url}`);

  if (!custom) {
    console.log(`\nAgainst the hand-verified numbers:`);
    let ok = 0;
    const keys = Object.keys(EXPECTED) as Array<keyof typeof EXPECTED>;
    for (const k of keys) {
      const got = r[k];
      const want = EXPECTED[k];
      const match = got !== null && Math.abs(got - want) <= 0.05;
      if (match) ok++;
      console.log(`  ${match ? "✓" : "✗"} ${k}: got ${got}, verified ${want}`);
    }
    const step = record.rules.stepbacks.find((s) => s.appliesTo === "side");
    const stepOk = step?.setbackFt === 20 && step?.aboveHeightFt === 16;
    if (stepOk) ok++;
    console.log(`  ${stepOk ? "✓" : "✗"} side stepback: got ${step ? `${step.setbackFt} ft above ${step.aboveHeightFt} ft` : "none"}, verified 20 ft above 16 ft`);
    console.log(`\n${ok}/${keys.length + 1} match`);
  }
}

main().catch((e) => {
  console.error(`FAILED: ${(e as Error).message}`);
  process.exit(1);
});

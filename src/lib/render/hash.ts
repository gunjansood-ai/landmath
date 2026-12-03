/**
 * A short, stable fingerprint of a design (picks + setbacks). Works the same
 * in the browser and on the server, so the page can tell which saved
 * renderings were made from the design now on screen.
 */

import type { DesignPicks, PlanSetbacks } from "./types";

/** Keys in a fixed order, so two equal designs always serialise the same. */
function stable(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
}

/** 12 hex characters (two FNV-1a passes with different seeds). */
export function designHash(picks: DesignPicks, sb: PlanSetbacks): string {
  const text = stable([picks, sb]);
  const pass = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  return (pass(2166136261) + pass(40389)).slice(0, 12);
}

"use client";

/**
 * useZoning — the researched zoning record for one property, for the page.
 *
 * Reads the shared cache; when this district has never been read, starts the
 * research (once) and waits for it. The record then feeds the profit
 * calculation, so the verdict is sized by the city's real limits instead of
 * a generic assumption.
 */

import { useEffect, useState } from "react";
import type { ZoningRecord } from "./types";

interface Answer {
  status: "ready" | "needs_research" | "pending" | "needs_zone" | "capped" | "error";
  record?: ZoningRecord | null;
  reason?: string;
}

export interface ZoningState {
  record: ZoningRecord | null;
  /** True while a first-time read of this district's code is running. */
  researching: boolean;
}

export interface ZoningTarget {
  state?: string | null;
  city?: string | null;
  county?: string | null;
  zone?: string | null;
  lotSqft?: number | null;
}

const POLL_MS = 10_000;
const MAX_POLLS = 24;

function usable(a: Answer | null): ZoningRecord | null {
  return a?.record ?? null;
}

export function useZoning(t: ZoningTarget): ZoningState {
  const [state, setState] = useState<ZoningState>({ record: null, researching: false });
  const st = t.state ?? "";
  const city = t.city ?? "";
  const county = t.county ?? "";
  const zone = t.zone ?? "";
  const lot = t.lotSqft ? Math.round(t.lotSqft) : 0;

  useEffect(() => {
    if (!st || !zone || (!city && !county)) return;
    let cancelled = false;
    const q = new URLSearchParams({ state: st, city, county, zone });
    if (lot) q.set("lot", String(lot));
    const get = async (): Promise<Answer> =>
      (await (await fetch(`/api/research/zoning?${q}`, { cache: "no-store" })).json()) as Answer;

    (async () => {
      try {
        let a = await get();
        if (cancelled) return;
        if (a.status === "ready") { setState({ record: usable(a), researching: false }); return; }
        // Show what the cache has (e.g. a built-in estimate) while research runs.
        if (a.status === "needs_research") {
          setState({ record: usable(a), researching: true });
          const res = await fetch("/api/research/zoning", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ state: st, city, county, zone, lotSqft: lot || undefined }),
          });
          a = (await res.json()) as Answer;
          if (cancelled) return;
        }
        for (let i = 0; i < MAX_POLLS && a.status === "pending" && !cancelled; i++) {
          setState((s) => ({ ...s, researching: true }));
          await new Promise((r) => setTimeout(r, POLL_MS));
          a = await get();
        }
        if (!cancelled) setState((s) => ({ record: usable(a) ?? s.record, researching: false }));
      } catch {
        if (!cancelled) setState((s) => ({ ...s, researching: false }));
      }
    })();
    return () => { cancelled = true; };
  }, [st, city, county, zone, lot]);

  return state;
}

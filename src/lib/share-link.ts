/**
 * Share links — a URL that reproduces the sender's view for anyone.
 * ─────────────────────────────────────────────────────────────────
 * The property page reads its data from the browser's local store, so the
 * bare page URL (/property/prop-123…) is blank on any other device. A share
 * link instead carries everything needed to REBUILD the view:
 *
 *   • where the property is (address + coordinates → re-run the lookup)
 *   • the sender's plan and every override (PlanState)
 *
 * Encoded as one base64url JSON param: /property/shared?s=<payload>
 */

import type { PlanState, PropertyData } from "@/store/useStore";

export const SHARE_PARAM = "s";
export const SHARED_ROUTE = "/property/shared";
const PRODUCTION_ORIGIN = "https://landmath.vercel.app";

export interface SharePayload {
  v: 1;
  /** Location — enough to re-run /api/property without re-geocoding. */
  loc: {
    address: string;
    city: string;
    state: string;
    zip: string;
    county: string;
    lat: number;
    lng: number;
  };
  /** The sender's plan + overrides. */
  plan: PlanState;
  /** Headline the sender saw — lets the recipient's page flag data drift. */
  ref?: { label: string; profit: number };
}

function toBase64Url(json: string): string {
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function encodeShare(payload: SharePayload): string {
  return toBase64Url(JSON.stringify(payload));
}

/** Returns null for anything malformed — a bad link must never crash the page. */
export function decodeShare(param: string | null | undefined): SharePayload | null {
  if (!param) return null;
  try {
    const p = JSON.parse(fromBase64Url(param)) as SharePayload;
    if (p?.v !== 1 || !p.loc || typeof p.loc.address !== "string") return null;
    if (!Number.isFinite(p.loc.lat) || !Number.isFinite(p.loc.lng)) return null;
    const ref = p.ref && Number.isFinite(p.ref.profit) ? { label: String(p.ref.label ?? ""), profit: p.ref.profit } : undefined;
    return { v: 1, loc: p.loc, plan: p.plan && typeof p.plan === "object" ? p.plan : {}, ...(ref ? { ref } : {}) };
  } catch {
    return null;
  }
}

export function buildShareUrl(
  property: Pick<PropertyData, "address" | "city" | "state" | "zip" | "county" | "lat" | "lng">,
  plan: PlanState,
  origin?: string,
  ref?: SharePayload["ref"],
): string | null {
  if (property.lat == null || property.lng == null) return null;
  const payload: SharePayload = {
    v: 1,
    loc: {
      address: property.address, city: property.city, state: property.state,
      zip: property.zip, county: property.county,
      lat: property.lat, lng: property.lng,
    },
    plan,
    ...(ref ? { ref: { label: ref.label, profit: Math.round(ref.profit) } } : {}),
  };
  // Inside the iOS shell / other non-http origins, always hand out the public URL.
  const base = origin && /^https?:\/\//.test(origin) ? origin : PRODUCTION_ORIGIN;
  return `${base}${SHARED_ROUTE}?${SHARE_PARAM}=${encodeShare(payload)}`;
}

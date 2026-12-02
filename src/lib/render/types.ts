/**
 * Concept renderings — shared types.
 * ──────────────────────────────────
 * "Show me what could be built here": the app draws a to-scale site plan from
 * the researched setbacks, writes a rendering brief from a few design picks,
 * and asks an image model for photoreal views of that house.
 *
 * The split that keeps this honest:
 *   • Dimensions come from the code and the calculator (site-plan.ts). They
 *     are drawn, not generated.
 *   • The image model supplies look and feel only. It does not respect
 *     setbacks or square footage, and the UI says so.
 */

export const STYLE_IDS = ["nw_midcentury", "contemporary", "modern_farmhouse", "craftsman", "nw_traditional"] as const;
export type StyleId = (typeof STYLE_IDS)[number];

export const STYLE_LABELS: Record<StyleId, string> = {
  nw_midcentury: "Northwest mid-century modern",
  contemporary: "Contemporary",
  modern_farmhouse: "Modern farmhouse",
  craftsman: "Craftsman",
  nw_traditional: "Northwest traditional",
};

export type Compass = "N" | "E" | "S" | "W";
export type GarageDoors = "front" | "side_court" | "side_street";

/** The handful of choices a person makes; everything else is derived. */
export interface DesignPicks {
  style: StyleId;
  /** Storeys above ground: 1–3. */
  levels: 1 | 2 | 3;
  /** A lower level below the main floor (not counted in `levels`). */
  basement: boolean;
  /** Target finished area, sq ft (above-ground levels + basement). */
  targetSqft: number;
  garageBays: 0 | 2 | 3;
  /** Where the garage doors face. "side_court" = into a court, not a street. */
  garageDoors: GarageDoors;
  /** Lot width along the front street, ft. */
  frontageFt: number;
  /** Lot depth back from the front street, ft. */
  depthFt: number;
  /** Which way the front street lies from the lot (for the north arrow and sun). */
  frontSide: Compass;
  frontStreetName: string;
  cornerLot: boolean;
  /** Side street position as seen from the front street, corner lots only. */
  sideStreetOn: "left" | "right";
  sideStreetName: string;
  terrain: "flat" | "gentle" | "steep";
  /** Free-text extras ("reflecting pool in the entry court"). */
  notes: string;
}

/** Setbacks the plan is drawn with — researched, or typed in by the user. */
export interface PlanSetbacks {
  frontFt: number;
  rearFt: number;
  sideFt: number;
  /** Corner lots: setback on the side-street edge. */
  streetSideFt: number;
  /** Side setback for upper floors when the code steps them back. */
  upperSideFt?: number | null;
  maxHeightFt?: number | null;
  maxLotCoveragePct?: number | null;
}

export interface Rect {
  x: number; // ft from the lot's left edge (as seen from the front street)
  y: number; // ft from the front lot line, going back
  w: number;
  h: number;
}

export interface Camera {
  n: number;
  viewId: ViewId;
  x: number;
  y: number;
  /** Point the camera looks at. */
  tx: number;
  ty: number;
}

export const VIEW_IDS = ["arrival", "front", "garden", "aerial", "side_street"] as const;
export type ViewId = (typeof VIEW_IDS)[number];

export const VIEW_LABELS: Record<ViewId, string> = {
  arrival: "Arrival from the street",
  front: "Front elevation",
  garden: "Rear garden",
  aerial: "Aerial",
  side_street: "From the side street",
};

/** Everything derived from picks + setbacks. All lengths in feet. */
export interface SitePlan {
  lot: { w: number; d: number; areaSqft: number };
  envelope: Rect;
  /** Narrower envelope for upper floors, when the code steps them back. */
  upperEnvelope: Rect | null;
  house: Rect;
  garage: Rect | null;
  driveway: { from: "front" | "side_street"; x: number; y: number; w: number; h: number } | null;
  /** Front door position on the house outline. */
  entry: { x: number; y: number };
  cameras: Camera[];
  program: {
    footprintSqft: number;
    /** Finished area the massing actually holds. */
    totalSqft: number;
    upperFloorSqft: number;
    basementSqft: number;
    garageSqft: number;
    heightFt: number;
    coverageCapSqft: number | null;
    coveragePct: number;
  };
  /** Plain-English notes when the target doesn't fit the rules. */
  warnings: string[];
}

export interface RenderMeta {
  id: string;
  propertyKey: string;
  view: ViewId;
  model: string;
  quality: string;
  size: string;
  createdAt: string; // ISO
  /** Hash of picks + setbacks the image was made from. */
  designHash: string;
  costUsd: number | null;
  mime: string;
}

export interface RenderRecord extends RenderMeta {
  brief: string;
  imageB64: string;
}

/** Street name from "7920 NE 26th St, Medina" → "NE 26th St". */
export function streetFromAddress(address: string | undefined | null): string {
  const first = (address ?? "").split(",")[0].trim();
  return first.replace(/^\d+[A-Za-z]?(\s*-\s*\d+)?\s+/, "").slice(0, 60);
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

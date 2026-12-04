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

export const STYLE_IDS = ["nw_midcentury", "contemporary", "transitional", "modern_farmhouse", "craftsman", "nw_traditional"] as const;
export type StyleId = (typeof STYLE_IDS)[number];

export const STYLE_LABELS: Record<StyleId, string> = {
  nw_midcentury: "Northwest mid-century modern",
  contemporary: "Contemporary",
  transitional: "Transitional",
  modern_farmhouse: "Modern farmhouse",
  craftsman: "Craftsman",
  nw_traditional: "Northwest traditional",
};

/** Short names + one-liners for the style tiles. */
export const STYLE_SHORT: Record<StyleId, { name: string; hint: string }> = {
  nw_midcentury: { name: "Mid-century", hint: "Long, low, cedar and glass" },
  contemporary: { name: "Contemporary", hint: "Clean boxes, flat roofs" },
  transitional: { name: "Transitional", hint: "Gables with modern detail" },
  modern_farmhouse: { name: "Farmhouse", hint: "White board-and-batten, steep gables" },
  craftsman: { name: "Craftsman", hint: "Porch, tapered columns, wide eaves" },
  nw_traditional: { name: "Traditional", hint: "Shingles, hipped roofs" },
};

/** Roofline — "auto" follows the style. */
export const ROOF_IDS = ["auto", "flat", "shed", "gable", "hip"] as const;
export type RoofId = (typeof ROOF_IDS)[number];
export type RoofKind = Exclude<RoofId, "auto">;

export const ROOF_LABELS: Record<RoofId, string> = {
  auto: "Match the style",
  flat: "Flat",
  shed: "Low single slope",
  gable: "Gabled",
  hip: "Hipped",
};

const STYLE_ROOF: Record<StyleId, RoofKind> = {
  nw_midcentury: "flat",
  contemporary: "flat",
  transitional: "gable",
  modern_farmhouse: "gable",
  craftsman: "gable",
  nw_traditional: "hip",
};

/** The roof actually drawn/described: the pick, or the style's own. */
export function effectiveRoof(p: Pick<DesignPicks, "style" | "roof">): RoofKind {
  return p.roof && p.roof !== "auto" ? p.roof : STYLE_ROOF[p.style];
}

/** Character of the street elevation — "auto" leaves it to the style. */
export const FRONT_IDS = ["auto", "symmetrical", "asymmetrical", "porch"] as const;
export type FrontId = (typeof FRONT_IDS)[number];

export const FRONT_LABELS: Record<FrontId, string> = {
  auto: "Match the style",
  symmetrical: "Symmetrical, formal",
  asymmetrical: "Asymmetrical, offset volumes",
  porch: "Covered front porch",
};

import type { LotShape } from "./parcel";
export type { LotShape } from "./parcel";

export type Compass = "N" | "E" | "S" | "W";
export const STREET_SETTINGS = ["midblock", "tee", "culdesac"] as const;
export type StreetSetting = (typeof STREET_SETTINGS)[number];
export const STREET_SETTING_LABELS: Record<StreetSetting, string> = {
  midblock: "Along a through street",
  tee: "Facing a T-junction",
  culdesac: "On a cul-de-sac",
};
export type GarageDoors = "front" | "side_court" | "side_street";

/** The handful of choices a person makes; everything else is derived. */
export interface DesignPicks {
  style: StyleId;
  /** Roofline; "auto" follows the style. */
  roof: RoofId;
  /** Character of the street elevation; "auto" follows the style. */
  frontCharacter: FrontId;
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
  /** Exact compass bearing from the house to the street it faces, when the lot
   *  has a real outline and the front edge isn't square to the compass. */
  frontBearing: number | null;
  frontStreetName: string;
  cornerLot: boolean;
  /** Side street position as seen from the front street, corner lots only. */
  sideStreetOn: "left" | "right";
  sideStreetName: string;
  /** Derived from the two rises below; kept for older saved designs. */
  terrain: "flat" | "gentle" | "steep";
  /** Ground rise from the lot's LEFT edge to its RIGHT edge, ft, standing in
   *  the front street facing the house (+ = right is higher, − = left is higher). */
  crossRiseFt: number;
  /** Ground rise from the street to the rear lot line, ft (+ = back is higher). */
  depthRiseFt: number;
  /** Where the lot sits on its street. "tee" = another street ends opposite the house. */
  streetSetting: StreetSetting;
  /** Name of the street that meets the front street opposite the house (tee only). */
  facingStreetName: string;
  /** "auto" lets the plan add a wing (an L-shape) when a plain rectangle
   *  can't hold the size; "bar" keeps it a single rectangle. */
  massing: "auto" | "bar";
  /** Real parcel outline in the plan's frame; null = draw a frontage × depth rectangle. */
  lotShape: LotShape | null;
  /** Free-text extras ("reflecting pool in the entry court"). */
  notes: string;
  /** Changes the finishes picked for this property ("Shuffle look"); "" = the
   *  property's own default look. See look.ts. */
  lookSeed: string;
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
  /** Floor-area ratio limit, where the code has one (above-ground floor area ÷ lot area). */
  maxFAR?: number | null;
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

export const VIEW_IDS = ["arrival", "front", "garden", "aerial", "birdseye", "side_street"] as const;
export type ViewId = (typeof VIEW_IDS)[number];

export const VIEW_LABELS: Record<ViewId, string> = {
  arrival: "Arrival from the street",
  front: "Front elevation",
  garden: "Rear garden",
  aerial: "Aerial from the street",
  birdseye: "Bird's-eye of the whole lot",
  side_street: "From the side street",
};

/** Everything derived from picks + setbacks. All lengths in feet. */
export interface SitePlan {
  /** w × d is the lot's bounding box when it has a real outline. */
  lot: { w: number; d: number; areaSqft: number };
  /** Real outline and its setback envelope, when the lot isn't drawn as a rectangle. */
  shape: LotShape | null;
  envelopePolygon: [number, number][] | null;
  /** Bounding box of the buildable envelope. */
  envelope: Rect;
  /** Narrower envelope for upper floors, when the code steps them back. */
  upperEnvelope: Rect | null;
  /** The main block. With a wing, the house is the two rectangles together. */
  house: Rect;
  /** Second block of an L-shaped house, against the main block's side or back. */
  wing: Rect | null;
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

/**
 * Rendering brief — the text sent to the image model for one view.
 *
 * Deterministic: built from the design picks and the computed site plan, so
 * the same inputs always give the same brief. It carries the lessons from the
 * hand-run ChatGPT rounds on the Medina houses, where the same mistakes kept
 * coming back until the brief ruled them out explicitly:
 *   • the garage drawn as a separate building
 *   • no front door, or two
 *   • scale drift (a 55 ft house rendered like a 90 ft mansion)
 *   • driveway on the wrong street
 *   • a flat lot turned into a hillside (or the reverse)
 *   • tiny upstairs windows, planting that hides the house
 *   • the model redrawing the site plan instead of photographing a house
 */

import {
  effectiveRoof,
  STYLE_LABELS,
  VIEW_LABELS,
  type DesignPicks,
  type FrontId,
  type RoofKind,
  type SitePlan,
  type StyleId,
  type ViewId,
} from "./types";

const STYLE_BRIEF: Record<StyleId, { look: string; roof: string }> = {
  nw_midcentury: {
    look:
      "Pacific Northwest mid-century modern: long, low, horizontal lines; dark charcoal vertical cedar siding on the upper level; warm natural cedar and large panes of glass on the main level; a board-formed concrete base and chimney mass; warm cedar soffits; slim black window frames.",
    roof: "a thin flat or very low-slope roof with deep overhanging eaves",
  },
  contemporary: {
    look:
      "Clean contemporary Northwest: simple rectangular volumes; smooth off-white stucco or fibre-cement panels with warm wood accent cladding; large floor-to-ceiling windows with slim dark frames; minimal trim.",
    roof: "a flat roof with a slim parapet",
  },
  transitional: {
    look:
      "Transitional Northwest: traditional gabled forms with modern detailing; smooth painted siding or light stucco; dark-framed windows; a section of warm wood or stone at the entry; minimal trim; large, simply divided windows.",
    roof: "medium-pitch gabled roofs in dark metal or shingle",
  },
  modern_farmhouse: {
    look:
      "Modern farmhouse: white vertical board-and-batten siding; black-framed windows; warm wood entry door and porch posts; a covered front porch; simple, crisp detailing.",
    roof: "steep gabled roofs in dark standing-seam metal",
  },
  craftsman: {
    look:
      "Northwest Craftsman: painted lap siding with shingle accents in the gables; tapered porch columns on stone bases; wide window casings; exposed rafter tails; a deep covered front porch.",
    roof: "medium-pitch gabled roofs with wide eaves and architectural shingles",
  },
  nw_traditional: {
    look:
      "Northwest traditional: natural cedar shingle siding with white trim; divided-light windows; a stone chimney; a welcoming covered entry.",
    roof: "hipped and gabled roofs in dark shingle",
  },
};

/** Roof wording when the user overrides the style's own roofline. */
const ROOF_BRIEF: Record<RoofKind, string> = {
  flat: "a flat roof with a slim parapet or thin projecting eave",
  shed: "a single low-slope (shed) roof with deep overhanging eaves",
  gable: "pitched gabled roofs with clean eaves",
  hip: "hipped roofs with even eaves on all sides",
};

const FRONT_BRIEF: Record<Exclude<FrontId, "auto">, string> = {
  symmetrical:
    "The street elevation is symmetrical and formal: matching windows either side of a front door centred on the living part of the house.",
  asymmetrical:
    "The street elevation is deliberately asymmetrical: offset volumes of different heights, with the front door set to one side.",
  porch: "A deep covered front porch runs across the living part of the street elevation, sheltering the front door.",
};

/** Shape language for the massing line, so pitched-roof houses aren't described as boxes. */
function shapeLine(roof: RoofKind): string {
  return roof === "flat" || roof === "shed"
    ? "so it reads as a large family house — long and low — NOT a mansion and NOT a tall building."
    : "so it reads as a large family house with a clear pitched roofline — NOT a mansion, NOT a tall building, and NOT a flat-roofed box.";
}

const ft = (n: number) => `${Math.round(n)} feet`;
const sf = (n: number) => `${Math.round(n).toLocaleString("en-US")} square feet`;

function carLengths(feet: number): string {
  const n = Math.max(1, Math.round(feet / 15.5));
  return `about ${n} car length${n === 1 ? "" : "s"}`;
}

function terrainLine(p: DesignPicks): string {
  if (p.terrain === "flat") {
    return "The site and both streets are flat and level. This is NOT a hillside and NOT a view lot — do not add slopes, retaining walls or a raised podium.";
  }
  if (p.terrain === "gentle") {
    return "The site slopes only gently (a few feet across the lot). Do not exaggerate it into a hillside.";
  }
  return "The site slopes noticeably; the house steps with the grade. Keep the slope believable, not dramatic.";
}

function garageLines(p: DesignPicks, plan: SitePlan): string[] {
  if (p.garageBays === 0 || !plan.garage) return ["There is no garage. Do not draw one."];
  const lines = [
    `An ATTACHED ${p.garageBays}-car garage, built into the main house under the same roof — it is part of the house, never a separate or detached building.`,
  ];
  if (p.garageDoors === "front") {
    lines.push(`The garage doors face ${p.frontStreetName || "the front street"}, at the ${plan.garage.x < plan.house.x + plan.house.w / 2 ? "left" : "right"} end of the front elevation. One driveway runs straight from that street to the doors.`);
  } else if (p.garageDoors === "side_street" && p.cornerLot) {
    lines.push(`The garage doors face ${p.sideStreetName || "the side street"} only. The driveway comes off ${p.sideStreetName || "the side street"}. There are NO garage doors and NO driveway on ${p.frontStreetName || "the front street"}.`);
  } else {
    lines.push(`The garage doors face sideways into a paved entry court, NOT toward any street. No garage door is visible straight-on from ${p.frontStreetName || "the front street"}. The driveway enters from ${p.frontStreetName || "the front street"} along the ${plan.garage.x < plan.house.x + plan.house.w / 2 ? "left" : "right"} side of the lot.`);
  }
  return lines;
}

function cameraLine(view: ViewId, p: DesignPicks, plan: SitePlan): string {
  const front = p.frontStreetName || "the front street";
  const side = p.sideStreetName || "the side street";
  switch (view) {
    case "arrival":
      return `VIEW — ${VIEW_LABELS[view]} (camera 1 on the plan). Three-quarter view from ${front}, standing at the kerb at eye level (5.5 feet), about 40 feet from the house, 35mm lens. Shows the front elevation, the front door and the approach. Soft late-afternoon light, lights on inside.`;
    case "front":
      return `VIEW — ${VIEW_LABELS[view]} (camera 2 on the plan). Straight-on from across ${front}, eye level, 50mm lens, verticals kept perfectly straight. The whole ${ft(plan.house.w)} width of the house fits in frame with lawn on both sides. Even daylight.`;
    case "garden":
      return `VIEW — ${VIEW_LABELS[view]} (camera 3 on the plan). From the back of the rear garden looking at the rear elevation, eye level, 28mm lens. Large glazing opening onto a terrace at garden level. No streets, cars or garage doors are visible. Warm late-afternoon sun.`;
    case "aerial":
      return `VIEW — ${VIEW_LABELS[view]} (camera 4 on the plan). Drone view from about 80 feet up, looking down at 45 degrees from over ${front}. Shows the whole lot: house, driveway, front lawn, rear garden and the neighbouring lot lines. Clear midday light.`;
    case "side_street":
      return `VIEW — ${VIEW_LABELS[view]} (camera 5 on the plan). From ${side}, eye level, 35mm lens, looking at the short side of the house. From here the house is only ${ft(plan.house.h)} wide — narrow, not a long facade.`;
  }
}

export interface BriefOptions {
  /** A site plan image is attached as the first reference image. */
  hasPlanImage: boolean;
  /** An earlier render of the same house is attached as the second reference image. */
  hasReferenceRender: boolean;
  city?: string;
  state?: string;
}

/** The full brief for one view. Plain text, well under the API's prompt limit. */
export function buildBrief(view: ViewId, picks: DesignPicks, plan: SitePlan, opts: BriefOptions): string {
  const style = STYLE_BRIEF[picks.style];
  const front = picks.frontStreetName || "the front street";
  const where = [opts.city, opts.state].filter(Boolean).join(", ");
  const levelsWord = picks.levels === 1 ? "one storey" : picks.levels === 2 ? "exactly two storeys" : "exactly three storeys";
  const prog = plan.program;
  const roof = effectiveRoof(picks);
  // A picked roofline replaces the style's own; "auto" keeps the style's wording.
  const roofText = picks.roof && picks.roof !== "auto" ? ROOF_BRIEF[roof] : style.roof;

  const refs: string[] = [];
  if (opts.hasPlanImage) {
    refs.push(
      "REFERENCE IMAGE 1 is a to-scale site plan (front street at the bottom, numbered red camera positions). Use it ONLY for layout: where the house, garage, driveway, front door and streets are, and where the camera stands. Do NOT reproduce the plan, its labels, its colours or its numbers in the output.",
    );
  }
  if (opts.hasReferenceRender) {
    refs.push(
      `REFERENCE IMAGE ${opts.hasPlanImage ? 2 : 1} is an earlier photograph of this same house. Match its materials, colours, window style, roof and landscaping exactly — this must look like another photograph of the same building — but follow the camera position described below, not the one in that image.`,
    );
  }

  const lines = [
    `Photorealistic architectural photograph of a newly built single-family house${where ? ` in ${where}` : ""}. It must look like a real photograph of a real building, not a 3D model or illustration.`,
    ...refs,
    "",
    "SITE",
    `A ${picks.cornerLot ? "corner " : ""}residential lot ${ft(plan.lot.w)} wide by ${ft(plan.lot.d)} deep in a quiet, leafy suburban street. ${front} runs along the front of the lot.${picks.cornerLot ? ` ${picks.sideStreetName || "A side street"} runs along the ${picks.sideStreetOn} side.` : ""}`,
    terrainLine(picks),
    `The house sits ${ft(plan.house.y)} back from ${front} behind an open front lawn, with a ${ft(plan.lot.d - plan.house.y - plan.house.h)} deep rear garden.`,
    "",
    "MASSING — get the scale right",
    `The house is ${ft(plan.house.w)} wide (${carLengths(plan.house.w)}) and ${ft(plan.house.h)} deep, ${levelsWord} above ground${picks.basement ? " over a lower level that is mostly below grade" : ", with no basement showing"}, about ${sf(prog.totalSqft)} in total.`,
    `Total height is only ${ft(prog.heightFt)} to the top of the roof, ${shapeLine(roof)} Floor-to-floor height is about 10 feet.`,
    plan.upperEnvelope
      ? `The upper level is narrower than the main level: it steps in from the side walls, leaving a strip of lower roof along the sides. Nothing cantilevers out beyond the floor below.`
      : `Upper floors sit directly over the floor below. Nothing cantilevers out beyond the floor below.`,
    "",
    "STYLE AND MATERIALS",
    `${STYLE_LABELS[picks.style]}. ${style.look}`,
    `Roof: ${roofText}.${roof === "gable" || roof === "hip" ? " Keep the pitch moderate so the whole house stays within the height above." : ""}`,
    ...(picks.frontCharacter && picks.frontCharacter !== "auto" ? [FRONT_BRIEF[picks.frontCharacter]] : []),
    `Upper-level windows are LARGE — generous, well-proportioned openings, not small punched windows.`,
    "",
    "ENTRY, GARAGE AND DRIVEWAY",
    `Exactly ONE front door, clearly visible on the elevation facing ${front}, reached by a paved walk and a few low, wide steps at most.`,
    ...garageLines(picks, plan),
    "",
    "LANDSCAPE",
    "Mature but low, tidy planting: lawn, ground cover, a few specimen trees set well away from the house. Planting must NOT hide the house. No tall hedges across the front.",
    "For scale, include one adult walking on the path and one mid-size SUV parked on the driveway or at the kerb.",
  ];
  if (picks.notes.trim()) lines.push("", "THE OWNER'S OWN DESCRIPTION — follow it where it does not conflict with the rules above", picks.notes.trim());
  lines.push(
    "",
    cameraLine(view, picks, plan),
    "",
    "OUTPUT",
    "High-end architectural photography: sharp, realistic, natural colour, no lens distortion. No text, captions, watermarks, dimensions, arrows or plan drawings anywhere in the image.",
  );
  return lines.join("\n");
}

/** Views offered for a design. */
export function viewsFor(picks: DesignPicks): ViewId[] {
  const base: ViewId[] = ["arrival", "front", "garden", "aerial"];
  return picks.cornerLot ? [...base, "side_street"] : base;
}

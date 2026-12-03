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
import { LEVEL_FT } from "./terrain";
import { edgeLengths, frontBoundaryY, rearBoundaryY } from "./parcel";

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

const abs = Math.abs;
const feet = (n: number) => `about ${Math.max(1, Math.round(abs(n)))} feet`;

/**
 * How the ground lies, in words the image model can draw. Left and right are
 * as seen by the camera of THIS view: the rear-garden camera looks the other
 * way, so the sides swap.
 */
export function terrainLines(view: ViewId, p: DesignPicks, plan: SitePlan): string[] {
  const cross = p.crossRiseFt ?? 0;
  const depth = p.depthRiseFt ?? 0;
  const front = p.frontStreetName || "the front street";
  const hasCross = abs(cross) >= LEVEL_FT;
  const hasDepth = abs(depth) >= LEVEL_FT;

  if (!hasCross && !hasDepth) {
    if (p.terrain === "gentle") return ["The site slopes only gently (a few feet across the lot). Do not exaggerate it into a hillside."];
    if (p.terrain === "steep") return ["The site slopes noticeably; the house steps with the grade. Keep the slope believable, not dramatic."];
    return ["The site and the street are flat and level. This is NOT a hillside and NOT a view lot — do not add slopes, retaining walls or a raised podium."];
  }

  const lines: string[] = ["THE GROUND IS NOT FLAT — show the real slope, measured from elevation data:"];
  if (hasCross) {
    // As seen from the front street; flipped for the camera in the rear garden.
    const fromStreetHigh = cross > 0 ? "right" : "left";
    const high = view === "garden" ? (fromStreetHigh === "right" ? "left" : "right") : fromStreetHigh;
    const low = high === "right" ? "left" : "right";
    const pct = Math.round((abs(cross) / Math.max(1, plan.lot.w)) * 100);
    if (view === "garden") {
      lines.push(
        `The lot slopes sideways: the ground on the ${high} of this view is ${feet(cross)} higher than on the ${low}. The garden and terrace follow it with a low step or retaining edge; the house floors stay level, so more wall shows at the ${low} end.`,
      );
    } else if (view === "side_street") {
      lines.push(`${front} and the lot slope along the front by ${feet(cross)} from one side of the lot to the other; the house floors stay level, so its base meets the ground at different heights.`);
    } else {
      lines.push(
        `${front} climbs from ${low} to ${high} past the lot: the ground at the ${high}-hand side of the lot is ${feet(cross)} higher than at the ${low}-hand side (roughly a ${pct}% grade along the street).`,
        `Draw it honestly: the road, kerb and sidewalk visibly run uphill toward the ${high}; the front lawn tilts with them; the house keeps level floors, so more foundation wall is exposed at the ${low} (downhill) end and the ${high} (uphill) end sits close to the ground. The neighbouring house on the ${high} sits higher, the one on the ${low} sits lower.`,
      );
      if (plan.garage && p.garageBays > 0 && p.garageDoors === "front") {
        const garageSide = plan.garage.x < plan.house.x + plan.house.w / 2 ? "left" : "right";
        lines.push(
          garageSide === low
            ? `The garage is at the downhill (${low}) end, so its floor is near street level and the driveway is short and close to level.`
            : `The garage is at the uphill (${high}) end, so the driveway rises gently from the street to the doors.`,
        );
      }
    }
  }
  if (hasDepth) {
    if (depth > 0) {
      lines.push(
        view === "garden"
          ? `The lot rises from the street toward the back by ${feet(depth)}: the rear garden climbs away from the house toward the camera, which looks slightly down at the terrace.`
          : `${hasCross ? "The lot also" : "The lot"} rises from ${front} toward the back by ${feet(depth)}: the house sits above the street, and the driveway and front walk climb up to it.`,
      );
    } else {
      lines.push(
        view === "garden"
          ? `The lot falls away from the street toward the back by ${feet(depth)}: the rear elevation is taller than the front, with the lower part of the house exposed and opening onto the garden, which slopes down toward the camera.`
          : `${hasCross ? "The lot also" : "The lot"} falls away from ${front} toward the back by ${feet(depth)}: from the street the house sits at or slightly below road level, so it reads lower than its full height.`,
      );
    }
  }
  lines.push(
    p.terrain === "steep"
      ? "This is a clearly sloping site, but keep it believable for a residential street — no cliffs, no stilts, no dramatic hillside."
      : "Keep the slope modest and believable. Do NOT flatten the site, and do NOT exaggerate it into a hillside or view lot.",
  );
  return lines;
}

function settingLine(view: ViewId, p: DesignPicks): string | null {
  const front = p.frontStreetName || "the front street";
  if (p.streetSetting === "tee") {
    const other = p.facingStreetName || "Another street";
    if (view === "garden" || view === "side_street") return null;
    return view === "aerial"
      ? `The lot faces a T-junction: ${other} meets ${front} directly opposite the house and runs away from it. Show that junction in front of the lot.`
      : `The lot faces a T-junction: ${other} ends at ${front} directly opposite the house, so the house is the view at the end of that street. The junction is behind the camera.`;
  }
  if (p.streetSetting === "culdesac") {
    return view === "garden" ? null : `The lot is on a cul-de-sac: ${front} ends in a rounded turning circle in front of the house, with no through traffic.`;
  }
  return null;
}

function garageLines(p: DesignPicks, plan: SitePlan): string[] {
  if (p.garageBays === 0 || !plan.garage) return ["There is no garage. Do not draw one."];
  const lines = [
    `An ATTACHED ${p.garageBays}-car garage, built into the main house under the same roof — it is part of the house, never a separate or detached building.`,
  ];
  if (p.garageDoors === "front") {
    lines.push(
      `Exactly ${p.garageBays} garage doors, side by side, face ${p.frontStreetName || "the front street"} at the ${plan.garage.x < plan.house.x + plan.house.w / 2 ? "left" : "right"} end of the front elevation. Each is a solid sectional overhead door about 9 feet wide and 8 feet tall, in a finish that suits the house (flush timber or matte panel). One driveway runs straight from that street to the doors.`,
      "The garage doors are a required part of the front elevation whatever the style. Do not replace them with windows, a glazed wall or a blank wall, and do not move them to another face.",
    );
  } else if (p.garageDoors === "side_street" && p.cornerLot) {
    lines.push(`The garage doors face ${p.sideStreetName || "the side street"} only. The driveway comes off ${p.sideStreetName || "the side street"}. There are NO garage doors and NO driveway on ${p.frontStreetName || "the front street"}.`);
  } else {
    lines.push(`The garage doors face sideways into a paved entry court, NOT toward any street. No garage door is visible straight-on from ${p.frontStreetName || "the front street"}. The driveway enters from ${p.frontStreetName || "the front street"} along the ${plan.garage.x < plan.house.x + plan.house.w / 2 ? "left" : "right"} side of the lot.`);
  }
  return lines;
}

/** A lower level: buried on a flat lot, opening to daylight on the low side of a sloping one. */
function lowerLevelWords(p: DesignPicks): string {
  const cross = p.crossRiseFt ?? 0, depth = p.depthRiseFt ?? 0;
  if (Math.abs(cross) < 4 && Math.abs(depth) < 4) return " over a lower level that is mostly below grade";
  // The low side is where the ground falls away.
  const low = Math.abs(depth) >= Math.abs(cross) ? (depth > 0 ? "street" : "rear garden") : cross > 0 ? "left" : "right";
  return ` over a daylight lower level: the slope buries it on the uphill side and it opens at ground level, with full-height windows and doors, on the ${low === "street" || low === "rear garden" ? low : `${low}-hand`} side`;
}

/** Where the wing of an L-shaped house sits, as seen from the front street. */
function wingLine(plan: SitePlan): string {
  const w = plan.wing!, h = plan.house;
  const where = w.y >= h.y + h.h - 0.5 ? "projects from the back of the main block toward the rear garden" : w.x >= h.x + h.w - 0.5 ? "extends from the right-hand end of the main block" : "extends from the left-hand end of the main block";
  const setBack = w.y > h.y + 4 && w.y < h.y + h.h - 0.5 ? `, set back ${ft(w.y - h.y)} from the front wall` : "";
  return `The house is L-shaped in plan: a wing ${ft(w.w)} wide and ${ft(w.h)} deep ${where}${setBack}, the same height and materials as the main block, under a roof that joins it.`;
}

/** The few things each picture is most often wrong about, as a closing checklist. */
function mustShow(view: ViewId, p: DesignPicks, plan: SitePlan): string[] {
  const items: string[] = [];
  const seesFront = view === "arrival" || view === "front" || view === "aerial" || view === "birdseye";
  if (p.garageBays > 0 && plan.garage) {
    if (p.garageDoors === "front" && seesFront) items.push(`${p.garageBays} garage doors are clearly visible on the street face, with the driveway leading to them.`);
    if (view === "garden") items.push("No garage doors are visible from the garden.");
  }
  if (seesFront && view !== "birdseye") items.push("Exactly one front door is visible.");
  if (plan.wing) items.push("The house reads as an L: a main block with a smaller wing joined to it, not one long rectangle.");
  items.push(`The house has ${p.levels === 1 ? "one storey" : p.levels === 2 ? "two storeys" : "three storeys"} above ground${p.basement ? " plus the lower level where the ground falls away" : ""}.`);
  return ["CHECK BEFORE FINISHING — the photograph is wrong unless every one of these is true", ...items.map((t) => `- ${t}`), ""];
}

/** The lot in words: a plain rectangle, or the real outline edge by edge. */
function lotLines(p: DesignPicks, plan: SitePlan, front: string): string[] {
  const shape = plan.shape;
  if (!shape) {
    return [
      `A ${p.cornerLot ? "corner " : ""}residential lot ${ft(plan.lot.w)} wide by ${ft(plan.lot.d)} deep in a quiet, leafy suburban street. ${front} runs along the front of the lot.${p.cornerLot ? ` ${p.sideStreetName || "A side street"} runs along the ${p.sideStreetOn} side.` : ""}`,
    ];
  }
  const edges = edgeLengths(shape);
  const n = shape.pts.length;
  const frontLen = edges.filter((e) => e.kind === "front").reduce((a, e) => a + e.len, 0);
  const lines = [
    `An irregular, ${edges.filter((e) => e.len >= 14).length}-sided ${shape.kinds.includes("street") ? "corner " : ""}residential lot of about ${sf(plan.lot.areaSqft)}, roughly ${ft(plan.lot.w)} across and ${ft(plan.lot.d)} deep at its widest, in a quiet, leafy suburban street. It is NOT a rectangle: follow the outline on the site plan.`,
    `${front} runs along the front of the lot for ${ft(frontLen)}.`,
  ];
  // Each other street, with the side it is on and whether its edge cuts across at an angle.
  const byStreet = new Map<string, { len: number; x: number; diag: number }>();
  for (const e of edges) {
    if (e.kind !== "street") continue;
    const a = shape.pts[e.i], b = shape.pts[(e.i + 1) % n];
    const name = e.street || p.sideStreetName || "A side street";
    const cur = byStreet.get(name) ?? { len: 0, x: 0, diag: 0 };
    const ang = Math.abs((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) % 90;
    cur.len += e.len;
    cur.x += ((a[0] + b[0]) / 2) * e.len;
    if (ang > 20 && ang < 70) cur.diag += e.len;
    byStreet.set(name, cur);
  }
  for (const [name, v] of byStreet) {
    const sideWord = v.x / v.len > plan.lot.w / 2 ? "right" : "left";
    lines.push(
      v.diag > v.len * 0.5
        ? `${name} wraps around the ${sideWord} side: there the lot line runs diagonally for about ${ft(v.len)}, cutting off the front ${sideWord} corner, so the street passes the house at an angle and the lawn on that side is a wedge.`
        : `${name} runs along the ${sideWord} side of the lot for about ${ft(v.len)}.`,
    );
  }
  return lines;
}

function siting(p: DesignPicks, plan: SitePlan, front: string): string {
  const cx = plan.house.x + plan.house.w / 2;
  const frontY = plan.shape ? frontBoundaryY(plan.shape.pts, cx) ?? 0 : 0;
  const rearY = plan.shape ? rearBoundaryY(plan.shape.pts, cx) ?? plan.lot.d : plan.lot.d;
  return `The house sits ${ft(plan.house.y - frontY)} back from ${front} behind an open front lawn, with a ${ft(Math.max(0, rearY - plan.house.y - plan.house.h))} deep rear garden.`;
}

function cameraLine(view: ViewId, p: DesignPicks, plan: SitePlan): string {
  const front = p.frontStreetName || "the front street";
  const side = p.sideStreetName || "the side street";
  switch (view) {
    case "arrival":
      return `VIEW — ${VIEW_LABELS[view]} (camera 1 on the plan). Three-quarter view from ${front} at eye level (5.5 feet), far enough back that the whole house is in frame, 35mm lens. Shows the front elevation, the front door and the approach. Soft late-afternoon light, lights on inside.`;
    case "front":
      return `VIEW — ${VIEW_LABELS[view]} (camera 2 on the plan). Straight-on from across ${front}, eye level, 50mm lens, verticals kept perfectly straight. The whole ${ft(plan.house.w)} width of the house fits in frame with lawn on both sides. Even daylight.`;
    case "garden":
      return `VIEW — ${VIEW_LABELS[view]} (camera 3 on the plan). From beyond the back of the rear garden looking at the whole rear elevation, eye level, 28mm lens. Large glazing opening onto a terrace at garden level. No streets, cars or garage doors are visible. Warm late-afternoon sun.`;
    case "aerial":
      return `VIEW — ${VIEW_LABELS[view]} (camera 4 on the plan). Drone photograph from about 85 feet up at a three-quarter angle, looking down at about 45 degrees from over ${front}. The whole lot is in frame: the house and its roof, driveway, front garden, rear garden and terrace, with the street in the foreground and neighbouring roofs and mature trees around the edges. Golden-hour light, long soft shadows, interior and garden lights just on.`;
    case "birdseye":
      return `VIEW — ${VIEW_LABELS[view]}. Drone photograph from high above, looking almost straight down, with ${front} along the bottom of the frame. The WHOLE lot is in frame with a margin of street and neighbouring gardens around it, so the exact shape of the land and the outline of the roof read clearly together. The lot's boundary is visible on the ground as low clipped hedges or a thin fence line following the property line exactly. Clear midday light with short shadows. No labels, lines or text drawn on the image.`;
    case "side_street":
      return `VIEW — ${VIEW_LABELS[view]} (camera 6 on the plan). From ${side}, eye level, 35mm lens, looking at the short side of the house. From here the house is only ${ft(plan.house.h)} wide — narrow, not a long facade.`;
  }
}

export interface BriefOptions {
  /** A site plan image is attached as the first reference image. */
  hasPlanImage: boolean;
  /** A 3D block model of the house and lot from this view's camera is attached
   *  as the first reference image (takes the place of the plan). */
  hasMassingImage?: boolean;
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
  const guide = Boolean(opts.hasMassingImage) || opts.hasPlanImage;
  if (opts.hasMassingImage) {
    refs.push(
      "REFERENCE IMAGE 1 is a plain 3D block model of THIS house on THIS lot, seen from the exact camera position of the photograph you are making. It is the geometry, and it overrides any habit of drawing a typical house:",
      `- Keep the building's outline exactly as the model shows it${plan.wing ? ": it is L-SHAPED, two blocks joined at a corner, NOT a single rectangle" : ""}. Same number of storeys, same roof form, same proportions, same position in the frame.`,
      picks.garageBays > 0 && picks.garageDoors === "front" && view !== "garden"
        ? `- The BLUE panelled rectangles on the model are GARAGE DOORS: there are exactly ${picks.garageBays} of them. Each must appear in the photograph as a real sectional garage door in that same place, with the driveway running up to it. They are not windows, not glazing and not blank wall. The brown rectangle is the one front door.`
        : "- The brown rectangle on the model is the one front door. Keep it where the model has it and add no others.",
      "- Keep the lot's outline (the darker green shape with a dark edge), the streets (grey bands) and the driveway (pale strip) where the model has them. The lot is the shape shown, not a rectangle, unless the model shows a rectangle.",
      "- Keep the slope of the ground as the model shows it.",
      "Then replace every flat model surface with the real thing described below: real cladding, windows on every floor, a real roof, paving, planting, neighbours, sky and light. Nothing in the result may look like a model, and no part of the model's flat colours, outlines or floor lines may remain.",
    );
  } else if (opts.hasPlanImage) {
    refs.push(
      "REFERENCE IMAGE 1 is a to-scale site plan (front street at the bottom, numbered red camera positions). Use it ONLY for layout: where the house, garage, driveway, front door and streets are, and where the camera stands. Do NOT reproduce the plan, its labels, its colours or its numbers in the output.",
    );
  }
  if (opts.hasReferenceRender) {
    refs.push(
      `REFERENCE IMAGE ${guide ? 2 : 1} is an earlier photograph of this same house. Match its materials, colours, window style, roof finish and planting palette exactly — this must look like another photograph of the same building on the same day. Take ONLY the look from it: the building's shape and the camera position come from ${opts.hasMassingImage ? "reference image 1" : "the description below"}, not from that photograph.`,
    );
  }

  const lines = [
    `Photorealistic architectural photograph of a newly built single-family house${where ? ` in ${where}` : ""}. It must look like a real photograph of a real building, not a 3D model or illustration.`,
    ...refs,
    "",
    "SITE",
    ...lotLines(picks, plan, front),
    ...(settingLine(view, picks) ? [settingLine(view, picks)!] : []),
    ...terrainLines(view, picks, plan),
    siting(picks, plan, front),
    "",
    "MASSING — get the scale right",
    `The ${plan.wing ? "main block of the house" : "house"} is ${ft(plan.house.w)} wide (${carLengths(plan.house.w)}) and ${ft(plan.house.h)} deep, ${levelsWord} above ground${picks.basement ? lowerLevelWords(picks) : ", with no basement showing"}, about ${sf(prog.totalSqft)} in total.`,
    ...(plan.wing ? [wingLine(plan)] : []),
    `Total height is only ${ft(prog.heightFt)} to the top of the roof, ${shapeLine(roof)} Floor-to-floor height is about 10 feet.`,
    plan.upperEnvelope
      ? `The upper level is narrower than the main level: it steps in from the side walls, leaving a strip of lower roof along the sides. Nothing cantilevers out beyond the floor below.`
      : `Upper floors sit directly over the floor below. Nothing cantilevers out beyond the floor below.`,
    "",
    "STYLE AND MATERIALS",
    `${STYLE_LABELS[picks.style]}. ${style.look}`,
    ...(picks.garageBays > 0 && plan.garage && picks.garageDoors === "front"
      ? ["On the street face, the glass, timber and masonry described above belong to the living part of the house. The garage end of that face is taken up by the garage doors."]
      : []),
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
    ...mustShow(view, picks, plan),
    "OUTPUT",
    "High-end architectural photography: sharp, realistic, natural colour, no lens distortion. No text, captions, watermarks, dimensions, arrows or plan drawings anywhere in the image.",
  );
  return lines.join("\n");
}

/** Views offered for a design. */
export function viewsFor(picks: DesignPicks): ViewId[] {
  const base: ViewId[] = ["arrival", "front", "garden", "aerial", "birdseye"];
  return picks.cornerLot ? [...base, "side_street"] : base;
}

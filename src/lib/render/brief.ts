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
import { characterSheet, designLook, lookSeedFor } from "./look";
import { siteGrades, type SiteGrades } from "./massing";

/** The style's shape language. Finishes and colours come from the look (look.ts). */
const STYLE_BRIEF: Record<StyleId, { look: string; roof: string }> = {
  nw_midcentury: {
    look: "Pacific Northwest mid-century modern: long, low, horizontal lines; large panes of glass on the main level; a solid masonry base and chimney mass; deep soffits.",
    roof: "a thin flat or very low-slope roof with deep overhanging eaves",
  },
  contemporary: {
    look: "Clean contemporary Northwest: simple rectangular volumes, one of them picked out in the accent material; large floor-to-ceiling windows; minimal trim.",
    roof: "a flat roof with a slim parapet",
  },
  transitional: {
    look: "Transitional Northwest: traditional gabled forms with modern detailing; minimal trim; large, simply divided windows.",
    roof: "medium-pitch gabled roofs",
  },
  modern_farmhouse: {
    look: "Modern farmhouse: simple gabled volumes with crisp, plain detailing and a covered entry.",
    roof: "steep gabled roofs",
  },
  craftsman: {
    look: "Northwest Craftsman: tapered porch columns on masonry bases; wide window casings; exposed rafter tails; a deep covered front porch.",
    roof: "medium-pitch gabled roofs with wide eaves",
  },
  nw_traditional: {
    look: "Northwest traditional: shingled walls, a masonry chimney and a welcoming covered entry.",
    roof: "hipped and gabled roofs",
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
        `Draw it honestly: the road, kerb and sidewalk visibly run uphill toward the ${high}, and the front lawn tilts with them. The neighbouring house on the ${high} sits higher, the one on the ${low} sits lower.`,
      );
      if (plan.garage && p.garageBays > 0 && p.garageDoors === "front") {
        const garageSide = plan.garage.x < plan.house.x + plan.house.w / 2 ? "left" : "right";
        if (garageSide === high) lines.push(`The garage is at the uphill (${high}) end, so the driveway rises gently from the street to the doors.`);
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
  lines.push(...baseLines(view, p, plan));
  lines.push(
    "The slope must read at a glance: someone looking at the photograph should see, without being told, that the ground is not level. A flat lawn and a level road are WRONG here. Keep it a real residential street all the same: no cliffs, no stilts.",
  );
  return lines;
}

const wholeFt = (n: number) => `about ${Math.max(1, Math.round(n))} feet`;

/**
 * What the slope does to the building, in things that can be seen and counted:
 * how much base wall shows at each end, and where the garage floor sits. These
 * numbers come from the same levels the block model is drawn with.
 */
function baseLines(view: ViewId, p: DesignPicks, plan: SitePlan): string[] {
  const g = siteGrades(plan, p);
  const out: string[] = [];
  if (view === "garden") {
    if (g.daylight !== "rear" && g.exposure.rear >= 2.5) out.push(`On this face ${wholeFt(g.exposure.rear)} of masonry base shows between the terrace and the main floor.`);
    return out;
  }
  if (view === "birdseye") return out;
  const l = g.frontLeftFt, r = g.frontRightFt;
  if (Math.abs(l - r) >= 1.5) {
    const [lowSide, lowFt, highFt] = l > r ? ["left", l, r] : ["right", r, l];
    out.push(
      `Along the street face the floors are level but the ground is not: at the ${lowSide} end ${wholeFt(lowFt)} of masonry base wall shows between the ground and the main-floor line, tapering to ${highFt < 1.5 ? "almost nothing" : wholeFt(highFt)} at the ${lowSide === "left" ? "right" : "left"} end. That tapering wedge of base wall must be visible.`,
    );
  } else if (l >= 3) {
    out.push(`${wholeFt(l)} of masonry base wall shows between the ground and the main-floor line along the street face.`);
  }
  if (g.garageZ !== null && p.garageDoors === "front" && g.floorZ - g.garageZ >= 2) {
    out.push(`The garage floor is at driveway level, ${wholeFt(g.floorZ - g.garageZ)} lower than the main floor: the garage doors stand on the driveway, and their tops sit lower than the top of the front door.`);
  }
  return out;
}

/** The walk up to the front door, from the levels the model uses. */
function entrySteps(g: SiteGrades): string {
  const steps = Math.round((g.entryRiseFt * 12) / 7);
  return steps <= 3 ? "a paved walk and a few low, wide steps at most" : `a paved walk and a flight of about ${steps} wide steps, because the main floor is ${wholeFt(g.entryRiseFt)} above the ground there`;
}

/** How many levels of windows the visible faces show in this view. */
function levelsSeen(view: ViewId, p: DesignPicks, g: SiteGrades): string | null {
  if (!p.basement || !g.daylight) return null;
  const upper = p.levels === 1 ? "the main floor" : p.levels === 2 ? "the main floor, then the upper floor" : "the main floor, then two upper floors";
  const n = p.levels + 1;
  const word = n === 2 ? "TWO" : n === 3 ? "THREE" : "FOUR";
  if (view === "garden" && g.daylight === "rear") {
    return `From the garden the house shows ${word} levels of glazing, one above the other: at garden level the daylight lower level, with full-height sliding glass doors opening straight onto the terrace; then ${upper}. The rear wall is ${wholeFt(g.exposure.rear + p.levels * 10)} tall from terrace to eaves, a full storey taller than the street face. It is NOT a ${p.levels === 2 ? "two" : p.levels === 1 ? "one" : "three"}-storey wall.`;
  }
  if (view === "garden") return null;
  if (g.daylight === "left" || g.daylight === "right") {
    return `At the ${g.daylight}-hand end, where the ground is lowest, the lower level is above ground and has its own windows, so that end wall shows ${word.toLowerCase()} levels of windows.`;
  }
  if (g.daylight === "rear" && (view === "aerial" || view === "side_street")) {
    return `Toward the back the ground drops and the lower level comes out of the ground: the side walls show ${word.toLowerCase()} levels of windows at their rear end.`;
  }
  return null;
}

/**
 * The side-street view, said in lefts and rights: which wall faces the camera
 * and which wall carries the garage doors.
 */
export function sideStreetLines(p: DesignPicks, plan: SitePlan): string[] {
  const cam = plan.cameras.find((c) => c.viewId === "side_street");
  if (!cam) return [];
  const h = plan.house, w = plan.wing;
  const x0 = Math.min(h.x, w ? w.x : h.x), x1 = Math.max(h.x + h.w, w ? w.x + w.w : h.x + h.w);
  const camLeft = cam.x < (x0 + x1) / 2;
  const fx = cam.tx - cam.x, fy = cam.ty - cam.y;
  // Screen-right for a camera looking along (fx, fy) in the plan's frame.
  const sx = (px: number, py: number) => (px - cam.x) * fy - (py - cam.y) * fx;
  const sideWall = sx(camLeft ? x0 : x1, h.y + h.h / 2);
  const frontWall = sx((x0 + x1) / 2, h.y);
  const sideOn = sideWall < frontWall ? "LEFT" : "RIGHT";
  const frontOn = sideOn === "LEFT" ? "RIGHT" : "LEFT";
  const side = p.sideStreetName || "the side street", front = p.frontStreetName || "the front street";
  const lines = [
    `In this picture the wall on the ${sideOn} is the end wall of the house, facing ${side}. It has ordinary windows on each floor and NOTHING else: no garage door, no front door, no driveway in front of it.`,
  ];
  if (p.garageBays > 0 && plan.garage && p.garageDoors === "front") {
    const garageNear = camLeft ? plan.garage.x < h.x + h.w / 2 : plan.garage.x >= h.x + h.w / 2;
    lines.push(
      `The wall on the ${frontOn}, running away from the camera, is the street face on ${front}. All ${p.garageBays} garage doors are on THAT wall${garageNear ? ", at the end nearest the camera, with the front door beyond them" : ", at its far end, beyond the front door"}, seen at an angle. The driveway meets ${front}, on the ${frontOn.toLowerCase()} of the picture.`,
    );
  } else {
    lines.push(`The wall on the ${frontOn}, running away from the camera, is the street face on ${front}, with the front door.`);
  }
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

/**
 * The street face read from left to right, as seen from the front street.
 * Names the garage's place against the WHOLE house (main block plus wing), so
 * it can't drift to the middle of the facade.
 */
export function streetFaceOrder(p: DesignPicks, plan: SitePlan): string | null {
  if (p.garageBays === 0 || !plan.garage || p.garageDoors !== "front") return null;
  const h = plan.house, g = plan.garage, w = plan.wing;
  const garageLeft = g.x < h.x + h.w / 2;
  const wingLeft = w ? w.x + w.w <= h.x + 0.5 : false;
  const wingRight = w ? w.x >= h.x + h.w - 0.5 : false;
  const doors = `the ${p.garageBays} garage doors`;
  const living = "the living part of the house with the one front door";
  const parts = garageLeft ? [doors, living] : [living, doors];
  if (wingLeft) parts.unshift("the wing");
  if (wingRight) parts.push("the wing");
  const outer = (garageLeft && !wingLeft) || (!garageLeft && !wingRight);
  const side = garageLeft ? "left" : "right";
  return `Reading the street face from left to right: ${parts.join(", then ")}. ${
    outer
      ? `The garage is the outermost ${side}-hand ${Math.round(g.w)} feet of the building: nothing is built to the ${side} of the garage doors, and they are NOT in the middle of the facade.`
      : `The garage doors sit beside where the wing joins the main block.`
  }`;
}

function garageLines(p: DesignPicks, plan: SitePlan): string[] {
  if (p.garageBays === 0 || !plan.garage) return ["There is no garage. Do not draw one."];
  const lines = [
    `An ATTACHED ${p.garageBays}-car garage, built into the main house under the same roof — it is part of the house, never a separate or detached building.`,
  ];
  const side = plan.garage.x < plan.house.x + plan.house.w / 2 ? "left" : "right";
  if (p.garageDoors === "front") {
    lines.push(
      `Exactly ${p.garageBays} garage doors, side by side in one row, face ${p.frontStreetName || "the front street"} at the ${side} end of the front elevation. Each is about 9 feet wide and 8 feet tall. One driveway, as wide as the row of doors, runs straight from that street to them.`,
      streetFaceOrder(p, plan)!,
      "The garage doors are a required part of the front elevation whatever the style. Do not replace them with windows, a glazed wall or a blank wall, do not split them into two groups, and do not move them to another face.",
    );
  } else if (p.garageDoors === "side_street" && p.cornerLot) {
    lines.push(`The garage doors face ${p.sideStreetName || "the side street"} only. The driveway comes off ${p.sideStreetName || "the side street"}. There are NO garage doors and NO driveway on ${p.frontStreetName || "the front street"}.`);
  } else {
    lines.push(`The garage doors face sideways into a paved entry court, NOT toward any street. No garage door is visible straight-on from ${p.frontStreetName || "the front street"}. The driveway enters from ${p.frontStreetName || "the front street"} along the ${side} side of the lot.`);
  }
  return lines;
}

/** A lower level: buried on a flat lot, opening to daylight on the low side of a sloping one. */
function lowerLevelWords(p: DesignPicks, plan: SitePlan): string {
  const g = siteGrades(plan, p);
  if (!g.daylight) return " over a lower level that is mostly below grade";
  const low = g.daylight === "rear" ? "rear garden" : g.daylight === "front" ? "street" : `${g.daylight}-hand`;
  return ` over a daylight lower level: the slope buries it on the uphill side and it opens at ground level, with full-height windows and doors, on the ${low} side`;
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
    if (p.garageDoors === "front" && seesFront) {
      const side = plan.garage.x < plan.house.x + plan.house.w / 2 ? "left" : "right";
      items.push(`${p.garageBays} garage doors, in one row at the ${side} end of the street face, with the driveway leading to them. None in the middle of the house.`);
    }
    if (view === "garden") items.push("No garage doors are visible from the garden.");
  }
  const g = siteGrades(plan, p);
  if (view === "garden" && p.basement && g.daylight === "rear") {
    items.push(`${p.levels + 1} levels of glazing are stacked on the rear wall, and the lowest one has sliding doors opening onto the terrace at garden level.`);
  }
  if (view === "side_street") items.push("No garage door is on the wall facing the side street; the garage doors are on the other visible wall.");
  if (view !== "birdseye" && (Math.abs(p.crossRiseFt ?? 0) >= LEVEL_FT || Math.abs(p.depthRiseFt ?? 0) >= LEVEL_FT)) {
    items.push("The ground visibly slopes. The lawn and road are not level, and more base wall shows at the downhill end of the house.");
  }
  if (view === "garden") {
    items.push("This is the back of the house: lawn and terrace in the foreground, and no street, driveway, car or front door anywhere in the picture.");
    items.push("The picture is NOT a copy of the front photograph: it is the opposite face of the building.");
  }
  if (seesFront && view !== "birdseye") items.push("Exactly one front door is visible.");
  if (plan.wing) items.push("The house reads as an L: a main block with a smaller wing joined to it, not one long rectangle.");
  items.push("Walls, window frames, roof, garage doors and front door match the character sheet exactly; nothing has been redesigned.");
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
      return `VIEW — ${VIEW_LABELS[view]} (camera 1 on the plan). Three-quarter view from ${front} at eye level (5.5 feet), far enough back that the whole house is in frame, 35mm lens. Shows the front elevation, the front door and the approach.`;
    case "front":
      return `VIEW — ${VIEW_LABELS[view]} (camera 2 on the plan). Straight-on from across ${front}, eye level, 50mm lens, verticals kept perfectly straight. The whole width of the house fits in frame with lawn on both sides.`;
    case "garden":
      return `VIEW — ${VIEW_LABELS[view]} (camera 3 on the plan). This is the BACK of the house, seen from the far end of the rear garden, eye level, 28mm lens. The foreground is lawn and planting, then a paved terrace with outdoor furniture, then the rear wall with large sliding glass doors opening onto the terrace${siteGrades(plan, p).daylight === "rear" && p.basement ? " from the daylight lower level" : ""}. The picture contains no street, sidewalk, driveway, car, garage door or front door: those are all on the other side of the house.`;
    case "aerial":
      return `VIEW — ${VIEW_LABELS[view]} (camera 4 on the plan). Drone photograph from about 85 feet up at a three-quarter angle, looking down at about 45 degrees from over ${front}. The whole lot is in frame: the house and its roof, driveway, front garden, rear garden and terrace, with the street in the foreground and neighbouring roofs and mature trees around the edges.`;
    case "birdseye":
      return `VIEW — ${VIEW_LABELS[view]}. Drone photograph from high above, looking almost straight down, with ${front} along the bottom of the frame. The WHOLE lot is in frame with a margin of street and neighbouring gardens around it, so the exact shape of the land and the outline of the roof read clearly together. The lot's boundary is visible on the ground as low clipped hedges or a thin fence line following the property line exactly. No labels, lines or text drawn on the image.`;
    case "side_street":
      return `VIEW — ${VIEW_LABELS[view]} (camera 6 on the plan). From ${side}, eye level, 35mm lens, looking at the corner of the house so that two walls show. ${sideStreetLines(p, plan).join(" ")} The end wall is only ${ft(plan.house.h)} wide: narrow, not a long facade.`;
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
  /** Seeds the property's look, so two properties don't get the same finishes. */
  propertyKey?: string;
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

  const grades = siteGrades(plan, picks);
  const walkOut = picks.basement && grades.daylight === "rear";

  const refs: string[] = [];
  const guide = Boolean(opts.hasMassingImage) || opts.hasPlanImage;
  if (opts.hasMassingImage) {
    refs.push(
      "IMAGE 1 — GEOMETRY. A plain 3D block model of THIS house on THIS lot, seen from the exact camera position of the photograph you are making. Turn it into the photograph: preserve its exact layout, proportions and perspective. It overrides any habit of drawing a typical house.",
      "KEEP from image 1, unchanged:",
      `- The building's outline${plan.wing ? ": it is L-SHAPED, two blocks joined at a corner, NOT a single rectangle" : ""}. Same number of storeys, same roof form, same proportions, same position in the frame.`,
      picks.garageBays > 0 && picks.garageDoors === "front" && view !== "garden"
        ? `- The BLUE panelled rectangles are GARAGE DOORS: exactly ${picks.garageBays} of them. Each becomes a real sectional garage door in that same place, with the driveway running up to it. They are not windows, not glazing and not blank wall, and none may move toward the middle of the house. The brown rectangle is the one front door.`
        : "- The brown rectangle is the one front door. Keep it where the model has it and add no others.",
      "- The lot's outline (the darker green shape with a dark edge), the streets (grey bands) and the driveway (pale strip). The lot is the shape shown, not a rectangle, unless the model shows a rectangle.",
      "- The slope of the ground: the tilt of the lawn and of the road edge against the level floor lines, and the darker band at the foot of the walls. That band is the masonry base or lower level, and it is taller where the ground is lower. Keep its taper.",
      "- The dark grey-blue rectangles are windows. Keep a window at each one, on the same floor; add more windows where the walls are blank, but never a door.",
      ...(view === "garden"
        ? [`- The pale blue panels: large sliding glass doors on the BACK wall${walkOut ? ", in the LOWEST of the levels shown, at garden level," : ""} opening onto the pale terrace slab.`]
        : []),
      "CHANGE: replace every flat model surface with the real materials of the character sheet below, and add windows on every floor, a real roof, paving, planting, neighbouring houses, sky and light. Nothing in the result may look like a model: no flat colours, outlines, floor lines or blue rectangles may remain.",
    );
  } else if (opts.hasPlanImage) {
    refs.push(
      "IMAGE 1 — LAYOUT ONLY. A to-scale site plan (front street at the bottom, numbered red camera positions). Use it ONLY for where the house, garage, driveway, front door and streets are, and where the camera stands. Do NOT reproduce the plan, its labels, its colours or its numbers in the output.",
    );
  }
  if (opts.hasReferenceRender) {
    const n = guide ? 2 : 1;
    const shapeFrom = opts.hasMassingImage ? "image 1" : "the description below";
    refs.push(
      view === "garden" || view === "side_street"
        ? `IMAGE ${n} — MATERIAL SAMPLE ONLY. An earlier photograph of the FRONT of this same house. You are photographing ${view === "garden" ? "the BACK" : "the SIDE"} of it, which that photograph does not show. Take from it the cladding, colours, window frames, roof finish and planting, and nothing else. Do NOT copy its composition or anything on its street face: ${view === "garden" ? "no garage doors, no driveway, no parked car, no front door, no street and no sidewalk appear in this picture" : "the garage doors and front door stay on the street face, seen at most at a sharp angle"}. The shape and viewpoint come from ${shapeFrom}.`
        : `IMAGE ${n} — THE LOOK. An earlier photograph of this same house. Match its materials, colours, window style, roof finish, garage doors, front door, planting and light exactly: this must be another photograph of the same building on the same day. Take ONLY the look from it. The building's shape, the position of every door and the camera position come from ${shapeFrom}, not from that photograph.`,
    );
  }

  const seen = levelsSeen(view, picks, grades);
  const look = designLook(picks.style, lookSeedFor(opts.propertyKey, picks.lookSeed));
  const porch = picks.frontCharacter === "porch";
  const refImage = opts.hasReferenceRender ? (guide ? 2 : 1) : 0;

  // Order follows the image model's own guidance: what the inputs are for,
  // then scene, subject, details, this view, and the constraints last.
  const lines = [
    `Photorealistic architectural photograph of a newly built single-family house${where ? ` in ${where}` : ""}. It is one of a set of photographs of the SAME house taken on the same day from different positions. It must look like a real photograph of a real building, not a 3D model or illustration.`,
    ...(refs.length ? ["", "INPUT IMAGES", ...refs] : []),
    "",
    "SCENE",
    ...lotLines(picks, plan, front),
    ...(settingLine(view, picks) ? [settingLine(view, picks)!] : []),
    ...terrainLines(view, picks, plan),
    siting(picks, plan, front),
    "",
    "THE BUILDING — shape and size",
    `${STYLE_LABELS[picks.style]}. ${style.look}`,
    `The ${plan.wing ? "main block of the house" : "house"} is ${ft(plan.house.w)} wide (${carLengths(plan.house.w)}) and ${ft(plan.house.h)} deep, ${levelsWord} above ground${picks.basement ? lowerLevelWords(picks, plan) : ", with no basement showing"}, about ${sf(prog.totalSqft)} in total.`,
    ...(plan.wing ? [wingLine(plan)] : []),
    ...(seen ? [seen] : []),
    `Total height is only ${ft(prog.heightFt)} above the main floor to the top of the roof, ${shapeLine(roof)} Floor-to-floor height is about 10 feet.`,
    plan.upperEnvelope
      ? `The upper level is narrower than the main level: it steps in from the side walls, leaving a strip of lower roof along the sides. Nothing cantilevers out beyond the floor below.`
      : `Upper floors sit directly over the floor below. Nothing cantilevers out beyond the floor below.`,
    `Roof: ${roofText}.${roof === "gable" || roof === "hip" ? " Keep the pitch moderate so the whole house stays within the height above." : ""}`,
    ...(picks.frontCharacter && picks.frontCharacter !== "auto" ? [FRONT_BRIEF[picks.frontCharacter]] : []),
    "",
    ...(view === "garden"
      ? ["ENTRY, GARAGE AND DRIVEWAY", `The one front door, the ${picks.garageBays > 0 && plan.garage ? "attached garage, its doors" : "front walk"} and the driveway are all on the STREET side of the house. None of them appears in this picture.`]
      : ["ENTRY, GARAGE AND DRIVEWAY", `Exactly ONE front door, clearly visible on the elevation facing ${front}, reached by ${entrySteps(grades)}.`, ...garageLines(picks, plan)]),
    "",
    "CHARACTER SHEET — this house looks exactly like this in every photograph of the set. Do not redesign it, recolour it or swap any material.",
    ...characterSheet(look, { roof, garageBays: plan.garage ? picks.garageBays : 0, porch }),
    ...(refImage ? [`Where image ${refImage} and this sheet agree, match image ${refImage} exactly. If they differ, this sheet wins.`] : []),
    view === "garden"
      ? "For scale, include one adult on the terrace. No vehicles."
      : "For scale, include one adult walking on the path and one mid-size SUV parked on the driveway or at the kerb.",
  ];
  if (picks.notes.trim()) lines.push("", "THE OWNER'S OWN DESCRIPTION — follow it where it does not conflict with the rules above", picks.notes.trim());
  lines.push(
    "",
    cameraLine(view, picks, plan),
    "",
    ...mustShow(view, picks, plan),
    "OUTPUT",
    "High-end architectural photography: sharp, realistic, natural colour, no lens distortion, no dramatic colour grading. No text, captions, watermarks, dimensions, arrows or plan drawings anywhere in the image.",
  );
  return lines.join("\n");
}

/** Views offered for a design. */
export function viewsFor(picks: DesignPicks): ViewId[] {
  const base: ViewId[] = ["arrival", "front", "garden", "aerial", "birdseye"];
  return picks.cornerLot ? [...base, "side_street"] : base;
}

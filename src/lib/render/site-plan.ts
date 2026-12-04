/**
 * To-scale site plan from setbacks + a few design picks.
 *
 * Everything here is arithmetic — no AI. The plan is the source of truth for
 * dimensions: it is shown to the user, and sent to the image model as a layout
 * reference with numbered camera positions (the trick that finally made the
 * ChatGPT renders match the design in the Medina sessions).
 *
 * Coordinates are feet. x runs left→right as seen standing in the front
 * street facing the lot; y runs from the front lot line toward the back.
 */

import {
  clamp,
  effectiveRoof,
  type Camera,
  type Compass,
  type DesignPicks,
  type PlanSetbacks,
  type Rect,
  type SitePlan,
} from "./types";
import { LEVEL_FT } from "./terrain";
import { bbox, edgeLengths, fitHouse, fitWing, frontBoundaryY, insetShape, polygonArea, rearBoundaryY, type EdgeKind, type Pt } from "./parcel";

const BAY_W = 12; // ft of garage width per car
const GARAGE_D = 23; // ft garage depth
const FLOOR_TO_FLOOR = 10.5;
/** Height a roof adds above the top floor's ceiling line, ft. */
const ROOF_ALLOWANCE = { flat: 2, shed: 3.5, gable: 7, hip: 6 } as const;
/** Share of the envelope a real footprint can use once it has corners and offsets. */
const ENVELOPE_USE = 0.92;
/** Which end of the main block a side wing is joined to, as seen from the front street. */
export function wingSide(house: Rect, wing: Rect | null): "left" | "right" | null {
  if (!wing) return null;
  if (wing.x >= house.x + house.w - 0.5) return "right";
  if (wing.x + wing.w <= house.x + 0.5) return "left";
  return null; // behind the main block
}

/** Stay a little under the coverage cap — eaves and porches usually count. */
const COVERAGE_USE = 0.95;
const BASEMENT_SHARE = 0.8;

const r1 = (n: number) => Math.round(n * 10) / 10;
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

export function computeSitePlan(
  picks: DesignPicks,
  sb: PlanSetbacks,
  opts: { lotSqft?: number | null } = {},
): SitePlan {
  const warnings: string[] = [];
  const shape = picks.lotShape ?? null;
  const box = shape ? bbox(shape.pts) : null;
  const W = box ? box.x1 : clamp(picks.frontageFt, 20, 2000);
  const D = box ? box.y1 : clamp(picks.depthFt, 30, 3000);
  const shapeArea = shape ? polygonArea(shape.pts) : null;
  const lotArea = opts.lotSqft && opts.lotSqft > 0 ? opts.lotSqft : shapeArea ?? W * D;
  if (!shape && opts.lotSqft && Math.abs(W * D - opts.lotSqft) / opts.lotSqft > 0.15) {
    warnings.push(
      `Frontage × depth is ${fmt(W * D)} sf but the lot is recorded as ${fmt(opts.lotSqft)} sf — check the lot dimensions (the plan assumes a rectangle).`,
    );
  }

  // Which edge faces the side street (corner lots).
  const streetLeft = picks.cornerLot && picks.sideStreetOn === "left";
  const streetRight = picks.cornerLot && picks.sideStreetOn === "right";
  const left = streetLeft ? sb.streetSideFt : sb.sideFt;
  const right = streetRight ? sb.streetSideFt : sb.sideFt;

  const offsetFor = (side: number) => (k: EdgeKind) =>
    k === "front" ? sb.frontFt : k === "street" ? sb.streetSideFt : k === "rear" ? sb.rearFt : side;
  const envelopePolygon: Pt[] | null = shape ? insetShape(shape, offsetFor(sb.sideFt)) : null;
  const envBox = envelopePolygon && envelopePolygon.length >= 3 ? bbox(envelopePolygon) : null;
  const envelope: Rect = envelopePolygon
    ? envBox
      ? { x: r1(envBox.x0), y: r1(envBox.y0), w: r1(envBox.x1 - envBox.x0), h: r1(envBox.y1 - envBox.y0) }
      : { x: 0, y: 0, w: 0, h: 0 }
    : {
        x: left,
        y: sb.frontFt,
        w: Math.max(0, W - left - right),
        h: Math.max(0, D - sb.frontFt - sb.rearFt),
      };
  if (shape && (!envelopePolygon || envelopePolygon.length < 3)) {
    warnings.push("These setbacks leave no buildable area inside this lot's outline — check the setbacks.");
  } else if (envelope.w < 16 || envelope.h < 16) {
    warnings.push("These setbacks leave almost no buildable area — check the lot dimensions and setbacks.");
  }

  // Upper floors may have to step in from the interior side lines.
  let upperEnvelope: Rect | null = null;
  if (sb.upperSideFt && sb.upperSideFt > sb.sideFt && picks.levels > 1) {
    if (shape) {
      const up = insetShape(shape, offsetFor(sb.upperSideFt));
      if (up.length >= 3) {
        const ub = bbox(up);
        upperEnvelope = { x: r1(ub.x0), y: r1(ub.y0), w: r1(ub.x1 - ub.x0), h: r1(ub.y1 - ub.y0) };
      }
    } else {
      const uLeft = streetLeft ? left : sb.upperSideFt;
      const uRight = streetRight ? right : sb.upperSideFt;
      upperEnvelope = { x: uLeft, y: envelope.y, w: Math.max(0, W - uLeft - uRight), h: envelope.h };
    }
  }

  // ── Size the footprint ─────────────────────────────────────────────────────
  // total finished = (F − garage)·(1 + basement share) + (levels − 1)·u·F,
  // where F is the footprint and u the share of it the upper floors can cover
  // (less than 1 when the code steps upper floors in). Solve for F.
  const garageSqftWanted = picks.garageBays * BAY_W * GARAGE_D;
  const groundFactor = 1 + (picks.basement ? BASEMENT_SHARE : 0);
  const envelopeMax = (envelopePolygon ? Math.max(0, polygonArea(envelopePolygon)) : envelope.w * envelope.h) * ENVELOPE_USE;
  const coverageCapSqft = sb.maxLotCoveragePct ? (sb.maxLotCoveragePct / 100) * lotArea : null;
  const footprintMax = Math.max(0, Math.min(envelopeMax, coverageCapSqft ? coverageCapSqft * COVERAGE_USE : Infinity));

  const barFor = (area: number): { w: number; h: number } => {
    // A bar somewhat wider than deep, squeezed to fit the envelope.
    let w = Math.min(envelope.w, Math.max(28, Math.sqrt(area * 1.5)));
    let h = w > 0 ? area / w : 0;
    if (h > envelope.h) {
      h = envelope.h;
      w = Math.min(envelope.w, h > 0 ? area / h : 0);
    }
    return { w, h };
  };
  const upperShare = (w: number): number => {
    if (!upperEnvelope || w <= 0) return 1;
    const x0 = envelope.x + (envelope.w - w) / 2;
    const overlap = Math.min(x0 + w, upperEnvelope.x + upperEnvelope.w) - Math.max(x0, upperEnvelope.x);
    return clamp(overlap / w, 0, 1);
  };
  // A floor-area ratio caps the above-ground floor area. With no lower level
  // the whole target is above ground, so cap it up front.
  const farCapSqft = sb.maxFAR ? sb.maxFAR * lotArea : null;
  const target = farCapSqft && !picks.basement ? Math.min(picks.targetSqft, farCapSqft) : picks.targetSqft;
  const solve = (u: number) =>
    Math.max(400 + garageSqftWanted, (target + garageSqftWanted * groundFactor) / (groundFactor + (picks.levels - 1) * u));

  let footprint = Math.min(solve(1), footprintMax);
  // One refinement: upper floors narrower than the footprint need a bigger footprint.
  footprint = Math.min(solve(upperShare(barFor(footprint).w)), footprintMax);
  // On a real outline the house has to be found a place inside the envelope;
  // an odd shape may hold less than its area suggests.
  const strips = shape?.keepClear ?? [];
  let fitted = envelopePolygon ? fitHouse(envelopePolygon, footprint, { avoid: strips }) : null;
  // When one rectangle can't hold the footprint, try an L: a main block plus a
  // wing against its side or back. A slightly smaller main block sometimes
  // leaves room for a much bigger wing, so a few splits are tried.
  let wing: Rect | null = null;
  if (envelopePolygon && fitted && picks.massing !== "bar" && fitted.w * fitted.h < footprint * 0.97) {
    let bestTotal = fitted.w * fitted.h;
    const mainFull = fitted;
    for (const share of [1, 0.85, 0.7, 0.55]) {
      const main = share === 1 ? mainFull : fitHouse(envelopePolygon, mainFull.w * mainFull.h * share, { avoid: strips });
      if (!main) continue;
      const mainArea = main.w * main.h;
      const w = fitWing(envelopePolygon, main, footprint - mainArea, { avoid: strips });
      const total = mainArea + (w ? w.w * w.h : 0);
      if (w && total > bestTotal + 40) { bestTotal = total; fitted = main; wing = w; }
    }
  }
  // What the lot would hold with no pipes in the way, to say what they cost.
  const fittedFree = envelopePolygon && strips.length ? fitHouse(envelopePolygon, footprint) : null;
  const dims = fitted ?? (envelopePolygon ? { w: 0, h: 0 } : barFor(footprint));
  const hw = r1(dims.w);
  const hh = r1(dims.h);
  const footprintWanted = footprint;
  const wingSqft = wing ? (wing as Rect).w * (wing as Rect).h : 0;
  footprint = hw * hh + wingSqft;

  const slackX = envelope.w - hw;
  const slackY = envelope.h - hh;
  const house: Rect = fitted ?? {
    x: r1(envelope.x + slackX / 2),
    y: r1(envelope.y + Math.min(8, slackY * 0.25)),
    w: hw,
    h: hh,
  };
  // Garage sits at the end away from the side street unless its doors face that street.
  let garageOnLeft = picks.garageDoors === "side_street" ? streetLeft : !streetLeft;
  // A wing joined to one end of the main block makes that end the middle of
  // the whole house. The garage belongs at an outer end, so it goes to the
  // other one (unless its doors must face the side street).
  const wingEnd = wingSide(house, wing);
  if (wingEnd && picks.garageDoors !== "side_street") garageOnLeft = wingEnd === "right";
  /** The front lot line below a point (y = 0 on a rectangle). */
  const frontLine = (x: number) => (shape ? frontBoundaryY(shape.pts, x) ?? 0 : 0);

  let garage: Rect | null = null;
  if (picks.garageBays > 0 && hw > 0 && hh > 0) {
    const doorsFront = picks.garageDoors === "front";
    const gw = Math.min(hw * 0.66, doorsFront ? picks.garageBays * BAY_W : GARAGE_D);
    const gh = Math.min(hh, doorsFront ? GARAGE_D : picks.garageBays * BAY_W);
    garage = { x: r1(garageOnLeft ? house.x : house.x + house.w - gw), y: house.y, w: r1(gw), h: r1(gh) };
  }
  const garageSqft = garage ? garage.w * garage.h : 0;

  let driveway: SitePlan["driveway"] = null;
  if (garage) {
    if (picks.garageDoors === "front") {
      const dw = Math.min(garage.w, picks.garageBays * 10);
      const dx = r1(garage.x + (garage.w - dw) / 2);
      const y0 = r1(Math.max(frontLine(dx), frontLine(dx + dw)));
      driveway = { from: "front", x: dx, y: y0, w: r1(dw), h: r1(Math.max(0, garage.y - y0)) };
    } else if (picks.garageDoors === "side_street" && picks.cornerLot) {
      const x0 = streetLeft ? 0 : garage.x + garage.w;
      const x1 = streetLeft ? garage.x : W;
      driveway = { from: "side_street", x: r1(x0), y: r1(garage.y + garage.h / 2 - 9), w: r1(x1 - x0), h: 18 };
    } else {
      // Doors face a court on the garage end: drive runs up that side of the lot.
      const dw = 12;
      const x = garageOnLeft ? Math.max(1, garage.x - dw - 2) : Math.min(W - dw - 1, garage.x + garage.w + 2);
      const y0 = r1(Math.max(frontLine(x), frontLine(x + dw)));
      driveway = { from: "front", x: r1(x), y: y0, w: dw, h: r1(Math.max(0, garage.y + garage.h - y0)) };
    }
  }

  // Front door on the street face, in the living part of the house.
  const livingX0 = garage && garageOnLeft ? garage.x + garage.w : house.x;
  const livingX1 = garage && !garageOnLeft ? garage.x : house.x + house.w;
  const entry = { x: r1(livingX0 + (livingX1 - livingX0) * (garageOnLeft ? 0.3 : 0.7)), y: house.y };

  // ── Program ────────────────────────────────────────────────────────────────
  const mainFinished = Math.max(0, footprint - garageSqft);
  const upperW = upperEnvelope ? Math.max(0, Math.min(house.x + house.w, upperEnvelope.x + upperEnvelope.w) - Math.max(house.x, upperEnvelope.x)) : house.w;
  const upperFloorSqft = picks.levels > 1 ? upperW * house.h + wingSqft : 0;
  const basementSqft = picks.basement ? mainFinished * BASEMENT_SHARE : 0;
  const totalSqft = Math.round(mainFinished + upperFloorSqft * (picks.levels - 1) + basementSqft);
  const roof = effectiveRoof(picks);
  const naturalHeight = picks.levels * FLOOR_TO_FLOOR + ROOF_ALLOWANCE[roof];
  const heightFt = r1(Math.min(naturalHeight, sb.maxHeightFt ?? naturalHeight));

  const aboveGroundSqft = mainFinished + upperFloorSqft * (picks.levels - 1);
  if (strips.length) {
    const names = [...new Set(strips.map((k) => k.label))].join(", ");
    const lost = fittedFree && fitted ? Math.max(0, Math.round(fittedFree.w * fittedFree.h - footprint)) : 0;
    warnings.push(
      `City utility mains cross this lot (${names}). The house is kept ${strips[0].halfFt} ft clear of each line${lost > 50 ? `, which costs about ${fmt(lost)} sf of footprint` : ""}. The line positions come from the city's map and the clearance is an assumption: the recorded easement in the title report sets the real no-build width, and the city may need a pipe moved or protected before it approves a new house.`,
    );
    if (!fitted) warnings.push("With that clearance no sensible house fits. Try facing the other street, a smaller clearance, or plan on relocating a main.");
  }
  const shapeLimited = Boolean(shape) && footprint < footprintWanted * 0.97 && totalSqft < target * 0.95;
  if (shapeLimited) {
    warnings.push(
      wing
        ? `${fmt(target)} sf doesn't fit even as an L-shape: the lot leaves room for a ${Math.round(hw)} × ${Math.round(hh)} ft main block and a ${Math.round((wing as Rect).w)} × ${Math.round((wing as Rect).h)} ft wing, about ${fmt(totalSqft)} sf on ${picks.levels} level${picks.levels > 1 ? "s" : ""}${picks.basement ? " plus a lower level" : ""}.${picks.basement ? "" : " A lower level would add more."}`
        : `${fmt(target)} sf doesn't fit as a single rectangle: this lot's shape leaves room for a ${Math.round(hw)} × ${Math.round(hh)} ft footprint, about ${fmt(totalSqft)} sf on ${picks.levels} level${picks.levels > 1 ? "s" : ""}${picks.basement ? " plus a lower level" : ""}. ${picks.massing === "bar" ? "Letting the plan use an L-shape" : "Another level"}${picks.basement ? "" : " or a lower level"} would hold more.`,
    );
  }
  if (farCapSqft && target < picks.targetSqft) {
    warnings.push(
      `${fmt(picks.targetSqft)} sf is over this zone's floor-area limit: FAR ${sb.maxFAR} on this lot allows about ${fmt(farCapSqft)} sf above ground. The plan and renders use ${fmt(totalSqft)} sf.`,
    );
  } else if (farCapSqft && aboveGroundSqft > farCapSqft * 1.02) {
    warnings.push(
      `Above-ground floor area (${fmt(aboveGroundSqft)} sf) is over the FAR ${sb.maxFAR} limit of about ${fmt(farCapSqft)} sf. Put more of the area in the lower level or reduce the size.`,
    );
  } else if (totalSqft < picks.targetSqft * 0.95 && !shapeLimited) {
    const why =
      shape && footprint < footprintWanted * 0.97
        ? "the buildable area inside this lot's shape"
        : coverageCapSqft && footprintMax === coverageCapSqft * COVERAGE_USE
          ? `the ${sb.maxLotCoveragePct}% coverage limit (${fmt(coverageCapSqft)} sf)`
          : "the setback envelope";
    warnings.push(
      `${fmt(picks.targetSqft)} sf doesn't fit: ${why} holds about ${fmt(totalSqft)} sf on ${picks.levels} level${picks.levels > 1 ? "s" : ""}${picks.basement ? " plus a lower level" : ""}. The plan and renders use ${fmt(totalSqft)} sf.`,
    );
  }
  if (sb.maxHeightFt && naturalHeight > sb.maxHeightFt + 0.5) {
    warnings.push(
      roof === "gable" || roof === "hip"
        ? `${picks.levels} level${picks.levels > 1 ? "s" : ""} with a ${roof === "gable" ? "gabled" : "hipped"} roof normally need about ${Math.round(naturalHeight)} ft; the height limit is ${sb.maxHeightFt} ft, so the pitch must be shallow — or choose a flat or low-slope roof.`
        : `${picks.levels} levels normally need about ${Math.round(naturalHeight)} ft; the height limit is ${sb.maxHeightFt} ft, so the roof must be flat or very low and ceilings tight.`,
    );
  }
  if (picks.garageBays > 0 && picks.garageDoors === "front" && garage && garage.w < picks.garageBays * BAY_W - 1) {
    warnings.push(`A ${picks.garageBays}-car garage side by side needs ${picks.garageBays * BAY_W} ft of door face, too much for a house only ${Math.round(house.w)} ft wide. Consider a tandem layout or a side-facing garage.`);
  }

  // ── Slope ──────────────────────────────────────────────────────────────────
  const cross = picks.crossRiseFt ?? 0;
  const depthRise = picks.depthRiseFt ?? 0;
  if (Math.abs(cross) >= 4 || Math.abs(depthRise) >= 4) {
    const bits: string[] = [];
    if (Math.abs(cross) >= LEVEL_FT) bits.push(`${Math.round(Math.abs(cross))} ft from ${cross > 0 ? "left to right" : "right to left"}`);
    if (Math.abs(depthRise) >= LEVEL_FT) bits.push(`${Math.round(Math.abs(depthRise))} ft from ${depthRise > 0 ? "the street up to the back" : "the back up to the street"}`);
    warnings.push(
      `The ground rises ${bits.join(" and ")}. The plan is drawn flat: on a slope the downhill side shows more wall, and most cities measure height from existing grade, which can cost usable height.${
        !picks.basement && (depthRise <= -6 || Math.abs(cross) >= 8) ? " A partly buried lower level that opens on the downhill side suits this lot." : ""
      }`,
    );
  }

  // ── Cameras ────────────────────────────────────────────────────────────────
  const cx = house.x + house.w / 2;
  const cy = house.y + house.h / 2;
  let cameras: Camera[];
  if (shape) {
    // Stand outside the real lot line, wherever it runs.
    const camX = garageOnLeft ? house.x + house.w + 6 : house.x - 6;
    const arrivalX = clamp(camX, 2, W - 2);
    const rearAt = (x: number) => rearBoundaryY(shape.pts, x) ?? D;
    // Rear-garden camera: on whichever side keeps it off the rear-setback label.
    const rearEdge = edgeLengths(shape).filter((e) => e.kind === "rear").sort((a, b) => b.len - a.len)[0];
    const rearMidX = rearEdge ? (shape.pts[rearEdge.i][0] + shape.pts[(rearEdge.i + 1) % shape.pts.length][0]) / 2 : W / 2;
    const gx = clamp(rearMidX > cx ? cx - house.w * 0.3 : cx + house.w * 0.3, 4, W - 4);
    cameras = [
      { n: 1, viewId: "arrival", x: r1(arrivalX), y: r1(frontLine(arrivalX) - 26), tx: r1(entry.x), ty: r1(house.y + house.h * 0.3) },
      { n: 2, viewId: "front", x: r1(cx), y: r1(frontLine(cx) - 49), tx: r1(cx), ty: house.y },
      { n: 3, viewId: "garden", x: r1(gx), y: r1(Math.max(house.y + house.h + 6, rearAt(gx) - 6)), tx: r1(cx), ty: r1(house.y + house.h) },
      { n: 4, viewId: "aerial", x: r1(garageOnLeft ? -26 : W + 26), y: r1(Math.min(-20, frontLine(cx) - 40)), tx: r1(cx), ty: r1(cy) },
    ];
    if (picks.cornerLot) {
      // From the longest side-street edge, looking back at the house.
      const side = edgeLengths(shape).filter((e) => e.kind === "street").sort((a, b) => b.len - a.len)[0];
      if (side) {
        const a = shape.pts[side.i], b = shape.pts[(side.i + 1) % shape.pts.length];
        const nx = (b[1] - a[1]) / side.len, ny = -(b[0] - a[0]) / side.len; // outward
        cameras.push({ n: 6, viewId: "side_street", x: r1((a[0] + b[0]) / 2 + nx * 34), y: r1((a[1] + b[1]) / 2 + ny * 34), tx: r1(cx), ty: r1(cy) });
      }
    }
  } else {
    cameras = [
      { n: 1, viewId: "arrival", x: r1(garageOnLeft ? W * 0.9 : W * 0.1), y: -24, tx: r1(entry.x), ty: r1(house.y + house.h * 0.3) },
      { n: 2, viewId: "front", x: r1(cx), y: -44, tx: r1(cx), ty: house.y },
      { n: 3, viewId: "garden", x: r1(W * 0.78), y: r1(D - Math.min(7, sb.rearFt / 2)), tx: r1(cx), ty: r1(house.y + house.h) },
      { n: 4, viewId: "aerial", x: r1(streetLeft ? W + 26 : -26), y: -40, tx: r1(cx), ty: r1(cy) },
    ];
    if (picks.cornerLot) {
      cameras.push({ n: 6, viewId: "side_street", x: r1(streetLeft ? -42 : W + 42), y: r1(cy), tx: r1(streetLeft ? house.x : house.x + house.w), ty: r1(cy) });
    }
  }

  return {
    lot: { w: W, d: D, areaSqft: Math.round(lotArea) },
    wing,
    shape,
    envelopePolygon: envelopePolygon && envelopePolygon.length >= 3 ? envelopePolygon.map(([x, y]) => [r1(x), r1(y)] as [number, number]) : null,
    envelope,
    upperEnvelope,
    house,
    garage,
    driveway,
    entry,
    cameras,
    program: {
      footprintSqft: Math.round(footprint),
      totalSqft,
      upperFloorSqft: Math.round(upperFloorSqft),
      basementSqft: Math.round(basementSqft),
      garageSqft: Math.round(garageSqft),
      heightFt,
      coverageCapSqft: coverageCapSqft ? Math.round(coverageCapSqft) : null,
      coveragePct: lotArea > 0 ? Math.round((footprint / lotArea) * 1000) / 10 : 0,
    },
    warnings,
  };
}

// ─── Drawing ─────────────────────────────────────────────────────────────────

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Degrees to rotate an "up" arrow so it points north, with the front street drawn at the bottom. */
export function northRotation(frontSide: Compass): number {
  return { S: 0, E: 90, N: 180, W: 270 }[frontSide];
}

/**
 * The plan as a standalone SVG string (front street at the bottom).
 * `forRender` adds the numbered camera markers the image model is told about.
 */
export function sitePlanSvg(
  plan: SitePlan,
  picks: DesignPicks,
  opts: { cameras?: boolean; widthPx?: number; setbacks?: PlanSetbacks | null } = {},
): string {
  const showCameras = opts.cameras !== false;
  const sbIn = {
    front: opts.setbacks?.frontFt ?? null,
    street: opts.setbacks?.streetSideFt ?? null,
    rear: opts.setbacks?.rearFt ?? null,
    side: opts.setbacks?.sideFt ?? null,
  };
  const M = 56; // margin in ft for streets, cameras and labels
  const { w: W, d: D } = plan.lot;
  const vbW = W + M * 2;
  const vbH = D + M * 2;
  const widthPx = opts.widthPx ?? 1000;
  const heightPx = Math.round((widthPx * vbH) / vbW);
  // ft → drawing units (1 unit = 1 ft); flip y so the front street is at the bottom.
  const X = (x: number) => r1(M + x);
  const Y = (y: number) => r1(M + (D - y));
  const rect = (r: Rect, attrs: string) =>
    `<rect x="${X(r.x)}" y="${Y(r.y + r.h)}" width="${r1(r.w)}" height="${r1(r.h)}" ${attrs}/>`;
  const fs = Math.max(3.2, Math.min(vbW, vbH) / 46); // base font size in ft
  const text = (x: number, y: number, s: string, extra = "") =>
    `<text x="${X(x)}" y="${Y(y)}" font-size="${r1(fs)}" text-anchor="middle" dominant-baseline="central" ${extra}>${esc(s)}</text>`;

  const parts: string[] = [];
  parts.push(`<rect x="0" y="0" width="${vbW}" height="${vbH}" fill="#ffffff"/>`);

  // Streets
  const streetLeft = picks.cornerLot && picks.sideStreetOn === "left";
  const shape = plan.shape;
  const N = shape ? shape.pts.length : 0;
  /** Edge i of the real outline: ends, length, outward normal and a readable text angle. */
  const edge = (i: number) => {
    const a = shape!.pts[i], b = shape!.pts[(i + 1) % N];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let deg = (-Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI; // y is flipped on the sheet
    if (deg > 90) deg -= 180;
    if (deg < -90) deg += 180;
    return { a, b, len, nx: (b[1] - a[1]) / len, ny: -(b[0] - a[0]) / len, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2, deg };
  };
  /** Text along edge i, `out` ft outside the lot line (negative = inside). */
  const edgeText = (i: number, out: number, str: string, attrs: string, size = fs) => {
    const e = edge(i);
    const x = X(e.mx + e.nx * out), y = Y(e.my + e.ny * out);
    return `<text x="${x}" y="${y}" font-size="${r1(size)}" text-anchor="middle" dominant-baseline="central" transform="rotate(${r1(e.deg)} ${x} ${y})" ${attrs}>${esc(str)}</text>`;
  };
  const isStreet = (i: number) => shape!.kinds[i] === "front" || shape!.kinds[i] === "street";
  const STRIP = 12; // verge and sidewalk between the lot line and the road
  const ROAD = 30;
  const hasStreetEdges = shape ? shape.kinds.some((_, i) => isStreet(i)) : false;
  if (shape && hasStreetEdges) {
    // A road band that follows every street-facing edge, whatever its angle.
    const off = STRIP + ROAD / 2;
    let start = 0;
    while (start < N && isStreet((start - 1 + N) % N) && isStreet(start)) start++; // begin at the start of a run
    if (start >= N) start = 0;
    for (let k = 0; k < N; ) {
      const i0 = (start + k) % N;
      if (!isStreet(i0)) { k++; continue; }
      let run = 1;
      while (run < N - k && isStreet((i0 + run) % N)) run++;
      const line: string[] = [];
      for (let j = 0; j <= run; j++) {
        const prev = j > 0 ? edge((i0 + j - 1) % N) : null;
        const next = j < run ? edge((i0 + j) % N) : null;
        const v = next ? next.a : prev!.b;
        // Mitre the offset at inside vertices; run the ends on past the lot.
        let nx = ((prev?.nx ?? 0) + (next?.nx ?? 0)), ny = ((prev?.ny ?? 0) + (next?.ny ?? 0));
        const nl = Math.hypot(nx, ny) || 1;
        nx /= nl; ny /= nl;
        const cos = prev && next ? Math.max(0.5, nx * next.nx + ny * next.ny) : 1;
        let px = v[0] + (nx * off) / cos, py = v[1] + (ny * off) / cos;
        if (!prev && next) { px -= ((next.b[0] - next.a[0]) / next.len) * 70; py -= ((next.b[1] - next.a[1]) / next.len) * 70; }
        if (prev && !next) { px += ((prev.b[0] - prev.a[0]) / prev.len) * 70; py += ((prev.b[1] - prev.a[1]) / prev.len) * 70; }
        line.push(`${X(px)},${Y(py)}`);
      }
      parts.push(`<polyline points="${line.join(" ")}" fill="none" stroke="#dcdad3" stroke-width="${ROAD}" stroke-linejoin="round"/>`);
      k += run;
    }
    // Name each street once, along its longest edge.
    const longest = new Map<string, number>();
    for (let i = 0; i < N; i++) {
      if (!isStreet(i)) continue;
      const name = shape.kinds[i] === "front" ? picks.frontStreetName || shape.streets[i] || "Front street" : shape.streets[i] || picks.sideStreetName || "Side street";
      const cur = longest.get(name);
      if (cur === undefined || edge(i).len > edge(cur).len) longest.set(name, i);
    }
    for (const [name, i] of longest) parts.push(edgeText(i, STRIP + ROAD / 2, name, `fill="#2b2b2b" font-weight="600"`));
  } else {
    parts.push(`<rect x="0" y="${Y(0)}" width="${vbW}" height="30" fill="#dcdad3"/>`);
    parts.push(text(W / 2, -15, `${picks.frontStreetName || "Front street"}`, `fill="#2b2b2b" font-weight="600"`));
    if (picks.cornerLot && !shape) {
      const sx = streetLeft ? X(0) - 30 : X(W);
      parts.push(`<rect x="${sx}" y="0" width="30" height="${Y(0) + 30}" fill="#dcdad3"/>`);
      const lx = streetLeft ? -15 : W + 15;
      parts.push(
        `<text x="${X(lx)}" y="${Y(D / 2)}" font-size="${r1(fs)}" text-anchor="middle" dominant-baseline="central" fill="#2b2b2b" font-weight="600" transform="rotate(-90 ${X(lx)} ${Y(D / 2)})">${esc(picks.sideStreetName || "Side street")}</text>`,
      );
    }
  }

  // Lot, envelope, driveway, house, garage
  const path = (pts: [number, number][], attrs: string) =>
    `<path d="${pts.map(([x, y], i) => `${i ? "L" : "M"}${X(x)} ${Y(y)}`).join(" ")} Z" ${attrs}/>`;
  if (shape) {
    // The driveway's apron across the verge, drawn under the lot.
    if (plan.driveway && plan.driveway.from === "front" && hasStreetEdges) {
      const d = plan.driveway;
      parts.push(rect({ x: d.x, y: d.y - STRIP - 2, w: d.w, h: STRIP + 4 }, `fill="#c9c6bd" stroke="none"`));
    }
    parts.push(path(shape.pts, `fill="#eef3e6" stroke="#2b2b2b" stroke-width="0.9" stroke-linejoin="round"`));
    if (plan.envelopePolygon) parts.push(path(plan.envelopePolygon, `fill="none" stroke="#7a7870" stroke-width="0.6" stroke-dasharray="3 2"`));
    // Utility mains: the keep-clear band (clipped to the lot) and the pipe itself.
    const PIPE = { storm: "#0e7490", sewer: "#9333ea", water: "#2563eb" } as const;
    if (shape.keepClear?.length) {
      parts.push(`<clipPath id="lotclip">${path(shape.pts, "")}</clipPath>`);
      for (const k of shape.keepClear) {
        const line = k.pts.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ");
        parts.push(`<polyline points="${line}" fill="none" stroke="${PIPE[k.kind]}" stroke-opacity="0.16" stroke-width="${r1(k.halfFt * 2)}" stroke-linejoin="round" clip-path="url(#lotclip)"/>`);
        parts.push(`<polyline points="${line}" fill="none" stroke="${PIPE[k.kind]}" stroke-width="0.8" stroke-dasharray="4 1.5 1 1.5"/>`);
      }
    }
  } else {
    parts.push(rect({ x: 0, y: 0, w: W, h: D }, `fill="#eef3e6" stroke="#2b2b2b" stroke-width="0.9"`));
    parts.push(rect(plan.envelope, `fill="none" stroke="#7a7870" stroke-width="0.6" stroke-dasharray="3 2"`));
  }
  if (plan.upperEnvelope && !shape) {
    parts.push(rect(plan.upperEnvelope, `fill="none" stroke="#2b5c3c" stroke-width="0.5" stroke-dasharray="1.5 1.5"`));
  }
  if (plan.wing) parts.push(rect(plan.wing, `fill="#cfe0d4" stroke="#2b5c3c" stroke-width="1"`));
  if (plan.driveway) {
    const d = plan.driveway;
    parts.push(rect({ x: d.x, y: d.y, w: d.w, h: d.h }, `fill="#c9c6bd" stroke="none"`));
  }
  parts.push(rect(plan.house, `fill="#cfe0d4" stroke="#2b5c3c" stroke-width="1"`));
  if (plan.garage) {
    parts.push(rect(plan.garage, `fill="#e3dfd2" stroke="#2b5c3c" stroke-width="0.8"`));
    parts.push(text(plan.garage.x + plan.garage.w / 2, plan.garage.y + plan.garage.h / 2, `Garage ${picks.garageBays}`, `fill="#2b2b2b"`));
  }
  // Label the living part of the house, clear of the garage block.
  const g = plan.garage;
  const gLeft = g ? g.x <= plan.house.x + 0.5 : false;
  // A garage that fills the house's depth pushes the label sideways; a
  // shallower one leaves room behind it, across the full width.
  const fullDepth = g ? g.h >= plan.house.h * 0.75 : false;
  const lx0 = g && fullDepth && gLeft ? g.x + g.w : plan.house.x;
  const lx1 = g && fullDepth && !gLeft ? g.x : plan.house.x + plan.house.w;
  const hx = (lx0 + lx1) / 2;
  const hy = g && !fullDepth ? (g.y + g.h + plan.house.y + plan.house.h) / 2 : plan.house.y + plan.house.h * 0.58;
  parts.push(text(hx, hy + fs * 0.7, "HOUSE", `fill="#1d3b28" font-weight="700"`));
  parts.push(text(hx, hy - fs * 0.7, `${Math.round(plan.house.w)} × ${Math.round(plan.house.h)} ft`, `fill="#1d3b28"`));

  // Name each main once, on its longest stretch inside the sheet.
  if (shape?.keepClear?.length) {
    const PIPE = { storm: "#0e7490", sewer: "#9333ea", water: "#2563eb" } as const;
    for (const k of shape.keepClear) {
      let bi = 0, bl = 0;
      for (let i = 0; i + 1 < k.pts.length; i++) {
        const l = Math.hypot(k.pts[i + 1][0] - k.pts[i][0], k.pts[i + 1][1] - k.pts[i][1]);
        if (l > bl) { bl = l; bi = i; }
      }
      const a = k.pts[bi], b = k.pts[bi + 1];
      // Label near the end that lies inside the lot's box.
      const inBox = (p: [number, number]) => p[0] > 0 && p[0] < W && p[1] > 0 && p[1] < D;
      const t = inBox(a) && !inBox(b) ? 0.3 : !inBox(a) && inBox(b) ? 0.7 : 0.5;
      const mx = a[0] + (b[0] - a[0]) * t, my = a[1] + (b[1] - a[1]) * t;
      let deg = (-Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      if (deg > 90) deg -= 180;
      if (deg < -90) deg += 180;
      parts.push(`<text x="${X(mx)}" y="${Y(my)}" dy="${r1(-fs * 0.45)}" font-size="${r1(fs * 0.8)}" text-anchor="middle" fill="${PIPE[k.kind]}" font-weight="600" transform="rotate(${r1(deg)} ${X(mx)} ${Y(my)})">${esc(k.label)}</text>`);
    }
  }

  // Front door
  parts.push(`<circle cx="${X(plan.entry.x)}" cy="${Y(plan.entry.y)}" r="${r1(fs * 0.45)}" fill="#b4541a"/>`);
  parts.push(text(plan.entry.x, plan.entry.y + fs * 1.5, "front door", `fill="#b4541a"`));

  // Setback labels and lot dimensions
  if (shape) {
    const sbFt = (i: number) => {
      // Distance from this edge to the envelope, read back from the two polygons.
      const k = shape.kinds[i];
      return k === "front" ? sbIn.front : k === "street" ? sbIn.street : k === "rear" ? sbIn.rear : sbIn.side;
    };
    const WORD = { front: " front setback", street: " street setback", rear: " rear setback", side: "" } as const;
    for (let i = 0; i < N; i++) {
      const e = edge(i);
      if (e.len >= 14) parts.push(edgeText(i, fs * 1.15, `${Math.round(e.len)} ft`, `fill="#2b2b2b"`, fs * 0.9));
      const ft = sbFt(i);
      if (ft !== null && ft >= 6 && e.len >= 24) {
        const word = e.len >= 70 ? WORD[shape.kinds[i]] : "";
        parts.push(edgeText(i, -ft / 2, `${Math.round(ft)} ft${word}`, `fill="#6b6a64"`, fs * 0.9));
      }
    }
  } else {
    const e = plan.envelope;
    parts.push(text(W / 2, e.y / 2, `${Math.round(e.y)} ft front setback`, `fill="#6b6a64"`));
    parts.push(text(W * 0.36, D - (D - e.y - e.h) / 2, `${Math.round(D - e.y - e.h)} ft rear setback`, `fill="#6b6a64"`));
    const sideLabel = (xMid: number, ft: number) =>
      `<text x="${X(xMid)}" y="${Y(D * 0.5)}" font-size="${r1(fs * 0.9)}" text-anchor="middle" dominant-baseline="central" fill="#6b6a64" transform="rotate(-90 ${X(xMid)} ${Y(D * 0.5)})">${Math.round(ft)} ft</text>`;
    if (e.x >= 6) parts.push(sideLabel(e.x / 2, e.x));
    if (W - e.x - e.w >= 6) parts.push(sideLabel(W - (W - e.x - e.w) / 2, W - e.x - e.w));

    // Lot dimensions
    parts.push(text(W / 2, D + fs * 1.4, `${Math.round(W)} ft`, `fill="#2b2b2b"`));
    parts.push(
      `<text x="${X(streetLeft ? W + fs * 1.4 : -fs * 1.4)}" y="${Y(D / 2)}" font-size="${r1(fs)}" text-anchor="middle" dominant-baseline="central" fill="#2b2b2b" transform="rotate(-90 ${X(streetLeft ? W + fs * 1.4 : -fs * 1.4)} ${Y(D / 2)})">${Math.round(D)} ft</text>`,
    );
  }

  // Slope arrows (point uphill)
  const cross = picks.crossRiseFt ?? 0;
  const depthRise = picks.depthRiseFt ?? 0;
  const SLOPE = "#1d4ed8";
  if (Math.abs(cross) >= LEVEL_FT) {
    const ya = D + fs * 3.4;
    const [x1, x2] = cross > 0 ? [W * 0.28, W * 0.72] : [W * 0.72, W * 0.28];
    parts.push(`<line x1="${X(x1)}" y1="${Y(ya)}" x2="${X(x2)}" y2="${Y(ya)}" stroke="${SLOPE}" stroke-width="0.9" marker-end="url(#up)"/>`);
    parts.push(text(W / 2, ya + fs * 1.2, `uphill: ${Math.round(Math.abs(cross))} ft higher on the ${cross > 0 ? "right" : "left"}`, `fill="${SLOPE}"`));
  }
  if (Math.abs(depthRise) >= LEVEL_FT) {
    // In the side margin, on the side with no street and no depth label.
    let onLeft = picks.cornerLot && !streetLeft;
    if (shape && hasStreetEdges) {
      // Keep clear of whichever side the streets wrap around.
      let sx = 0, sl = 0;
      for (let i = 0; i < N; i++) if (isStreet(i)) { const e = edge(i); sx += e.mx * e.len; sl += e.len; }
      onLeft = sl > 0 && sx / sl > W / 2;
    }
    const xa = onLeft ? -fs * 3.6 : W + fs * 2.2;
    const half = Math.min(22, D * 0.18);
    const [y1, y2] = depthRise > 0 ? [D / 2 - half, D / 2 + half] : [D / 2 + half, D / 2 - half];
    parts.push(`<line x1="${X(xa)}" y1="${Y(y1)}" x2="${X(xa)}" y2="${Y(y2)}" stroke="${SLOPE}" stroke-width="0.9" marker-end="url(#up)"/>`);
    const tx = xa + (onLeft ? -fs * 1.2 : fs * 1.2);
    parts.push(
      `<text x="${X(tx)}" y="${Y(D / 2)}" font-size="${r1(fs)}" text-anchor="middle" dominant-baseline="central" fill="${SLOPE}" transform="rotate(-90 ${X(tx)} ${Y(D / 2)})">uphill: ${Math.round(Math.abs(depthRise))} ft higher at the ${depthRise > 0 ? "back" : "street"}</text>`,
    );
  }

  // Cameras
  if (showCameras) {
    for (const c of plan.cameras) {
      const dx = c.tx - c.x;
      const dy = c.ty - c.y;
      const len = Math.hypot(dx, dy) || 1;
      const L = fs * 3.2;
      const ex = c.x + (dx / len) * L;
      const ey = c.y + (dy / len) * L;
      parts.push(
        `<line x1="${X(c.x)}" y1="${Y(c.y)}" x2="${X(ex)}" y2="${Y(ey)}" stroke="#c2410c" stroke-width="0.9" marker-end="url(#cam)"/>`,
      );
      parts.push(`<circle cx="${X(c.x)}" cy="${Y(c.y)}" r="${r1(fs * 0.95)}" fill="#c2410c"/>`);
      parts.push(
        `<text x="${X(c.x)}" y="${Y(c.y)}" font-size="${r1(fs * 1.05)}" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-weight="700">${c.n}</text>`,
      );
    }
  }

  // North arrow (top-left corner of the sheet)
  const rot = picks.lotShape && picks.frontBearing !== null && picks.frontBearing !== undefined ? 180 - picks.frontBearing : northRotation(picks.frontSide);
  const nx = 24;
  const ny = 26;
  parts.push(
    `<g transform="rotate(${rot} ${nx} ${ny})"><line x1="${nx}" y1="${ny + 11}" x2="${nx}" y2="${ny - 9}" stroke="#2b2b2b" stroke-width="1"/><path d="M${nx - 4} ${ny - 4} L${nx} ${ny - 12} L${nx + 4} ${ny - 4} Z" fill="#2b2b2b"/></g>`,
  );
  parts.push(`<text x="${nx}" y="${ny + 20}" font-size="${r1(fs)}" text-anchor="middle" fill="#2b2b2b" font-weight="700">N</text>`);

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${vbW} ${vbH}" font-family="Helvetica, Arial, sans-serif">` +
    `<defs><marker id="cam" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M1 1 L9 5 L1 9 Z" fill="#c2410c"/></marker><marker id="up" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M1 1 L9 5 L1 9 Z" fill="#1d4ed8"/></marker></defs>` +
    parts.join("") +
    `</svg>`
  );
}

/** Reasonable starting lot dimensions when only the area is known. */
export function guessLotDims(lotSqft: number): { frontageFt: number; depthFt: number } {
  // Typical suburban lots run about 1 : 1.5 (frontage : depth).
  const frontage = Math.round(Math.sqrt(Math.max(1500, lotSqft) / 1.5));
  return { frontageFt: frontage, depthFt: Math.round(Math.max(1500, lotSqft) / frontage) };
}

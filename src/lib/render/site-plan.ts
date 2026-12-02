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

const BAY_W = 12; // ft of garage width per car
const GARAGE_D = 23; // ft garage depth
const FLOOR_TO_FLOOR = 10.5;
/** Height a roof adds above the top floor's ceiling line, ft. */
const ROOF_ALLOWANCE = { flat: 2, shed: 3.5, gable: 7, hip: 6 } as const;
/** Share of the envelope a real footprint can use once it has corners and offsets. */
const ENVELOPE_USE = 0.92;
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
  const W = clamp(picks.frontageFt, 20, 2000);
  const D = clamp(picks.depthFt, 30, 3000);
  const lotArea = opts.lotSqft && opts.lotSqft > 0 ? opts.lotSqft : W * D;
  if (opts.lotSqft && Math.abs(W * D - opts.lotSqft) / opts.lotSqft > 0.15) {
    warnings.push(
      `Frontage × depth is ${fmt(W * D)} sf but the lot is recorded as ${fmt(opts.lotSqft)} sf — check the lot dimensions (the plan assumes a rectangle).`,
    );
  }

  // Which edge faces the side street (corner lots).
  const streetLeft = picks.cornerLot && picks.sideStreetOn === "left";
  const streetRight = picks.cornerLot && picks.sideStreetOn === "right";
  const left = streetLeft ? sb.streetSideFt : sb.sideFt;
  const right = streetRight ? sb.streetSideFt : sb.sideFt;

  const envelope: Rect = {
    x: left,
    y: sb.frontFt,
    w: Math.max(0, W - left - right),
    h: Math.max(0, D - sb.frontFt - sb.rearFt),
  };
  if (envelope.w < 16 || envelope.h < 16) {
    warnings.push("These setbacks leave almost no buildable area — check the lot dimensions and setbacks.");
  }

  // Upper floors may have to step in from the interior side lines.
  let upperEnvelope: Rect | null = null;
  if (sb.upperSideFt && sb.upperSideFt > sb.sideFt && picks.levels > 1) {
    const uLeft = streetLeft ? left : sb.upperSideFt;
    const uRight = streetRight ? right : sb.upperSideFt;
    upperEnvelope = { x: uLeft, y: envelope.y, w: Math.max(0, W - uLeft - uRight), h: envelope.h };
  }

  // ── Size the footprint ─────────────────────────────────────────────────────
  // total finished = (F − garage)·(1 + basement share) + (levels − 1)·u·F,
  // where F is the footprint and u the share of it the upper floors can cover
  // (less than 1 when the code steps upper floors in). Solve for F.
  const garageSqftWanted = picks.garageBays * BAY_W * GARAGE_D;
  const groundFactor = 1 + (picks.basement ? BASEMENT_SHARE : 0);
  const envelopeMax = envelope.w * envelope.h * ENVELOPE_USE;
  const coverageCapSqft = sb.maxLotCoveragePct ? (sb.maxLotCoveragePct / 100) * lotArea : null;
  const footprintMax = Math.max(0, Math.min(envelopeMax, coverageCapSqft ? coverageCapSqft * COVERAGE_USE : Infinity));

  const shape = (area: number): { w: number; h: number } => {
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
  footprint = Math.min(solve(upperShare(shape(footprint).w)), footprintMax);
  const dims = shape(footprint);
  const hw = r1(dims.w);
  const hh = r1(dims.h);
  footprint = hw * hh;

  // Garage sits at the end away from the side street unless its doors face that street.
  const garageOnLeft = picks.garageDoors === "side_street" ? streetLeft : !streetLeft;
  const slackX = envelope.w - hw;
  const slackY = envelope.h - hh;
  const house: Rect = {
    x: r1(envelope.x + slackX / 2),
    y: r1(envelope.y + Math.min(8, slackY * 0.25)),
    w: hw,
    h: hh,
  };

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
      driveway = { from: "front", x: r1(garage.x + (garage.w - dw) / 2), y: 0, w: r1(dw), h: garage.y };
    } else if (picks.garageDoors === "side_street" && picks.cornerLot) {
      const x0 = streetLeft ? 0 : garage.x + garage.w;
      const x1 = streetLeft ? garage.x : W;
      driveway = { from: "side_street", x: r1(x0), y: r1(garage.y + garage.h / 2 - 9), w: r1(x1 - x0), h: 18 };
    } else {
      // Doors face a court on the garage end: drive runs up that side of the lot.
      const dw = 12;
      const x = garageOnLeft ? Math.max(1, garage.x - dw - 2) : Math.min(W - dw - 1, garage.x + garage.w + 2);
      driveway = { from: "front", x: r1(x), y: 0, w: dw, h: r1(garage.y + garage.h) };
    }
  }

  // Front door on the street face, in the living part of the house.
  const livingX0 = garage && garageOnLeft ? garage.x + garage.w : house.x;
  const livingX1 = garage && !garageOnLeft ? garage.x : house.x + house.w;
  const entry = { x: r1(livingX0 + (livingX1 - livingX0) * (garageOnLeft ? 0.3 : 0.7)), y: house.y };

  // ── Program ────────────────────────────────────────────────────────────────
  const mainFinished = Math.max(0, footprint - garageSqft);
  const upperW = upperEnvelope ? Math.max(0, Math.min(house.x + house.w, upperEnvelope.x + upperEnvelope.w) - Math.max(house.x, upperEnvelope.x)) : house.w;
  const upperFloorSqft = picks.levels > 1 ? upperW * house.h : 0;
  const basementSqft = picks.basement ? mainFinished * BASEMENT_SHARE : 0;
  const totalSqft = Math.round(mainFinished + upperFloorSqft * (picks.levels - 1) + basementSqft);
  const roof = effectiveRoof(picks);
  const naturalHeight = picks.levels * FLOOR_TO_FLOOR + ROOF_ALLOWANCE[roof];
  const heightFt = r1(Math.min(naturalHeight, sb.maxHeightFt ?? naturalHeight));

  const aboveGroundSqft = mainFinished + upperFloorSqft * (picks.levels - 1);
  if (farCapSqft && target < picks.targetSqft) {
    warnings.push(
      `${fmt(picks.targetSqft)} sf is over this zone's floor-area limit: FAR ${sb.maxFAR} on this lot allows about ${fmt(farCapSqft)} sf above ground. The plan and renders use ${fmt(totalSqft)} sf.`,
    );
  } else if (farCapSqft && aboveGroundSqft > farCapSqft * 1.02) {
    warnings.push(
      `Above-ground floor area (${fmt(aboveGroundSqft)} sf) is over the FAR ${sb.maxFAR} limit of about ${fmt(farCapSqft)} sf. Put more of the area in the lower level or reduce the size.`,
    );
  } else if (totalSqft < picks.targetSqft * 0.95) {
    const why =
      coverageCapSqft && footprintMax === coverageCapSqft * COVERAGE_USE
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
        depthRise <= -6 || Math.abs(cross) >= 8 ? " A partly buried lower level that opens on the downhill side suits this lot." : ""
      }`,
    );
  }

  // ── Cameras ────────────────────────────────────────────────────────────────
  const cx = house.x + house.w / 2;
  const cy = house.y + house.h / 2;
  const cameras: Camera[] = [
    { n: 1, viewId: "arrival", x: r1(garageOnLeft ? W * 0.9 : W * 0.1), y: -24, tx: r1(entry.x), ty: r1(house.y + house.h * 0.3) },
    { n: 2, viewId: "front", x: r1(cx), y: -44, tx: r1(cx), ty: house.y },
    { n: 3, viewId: "garden", x: r1(W * 0.78), y: r1(D - Math.min(7, sb.rearFt / 2)), tx: r1(cx), ty: r1(house.y + house.h) },
    { n: 4, viewId: "aerial", x: r1(streetLeft ? W + 26 : -26), y: -40, tx: r1(cx), ty: r1(cy) },
  ];
  if (picks.cornerLot) {
    cameras.push({ n: 5, viewId: "side_street", x: r1(streetLeft ? -42 : W + 42), y: r1(cy), tx: r1(streetLeft ? house.x : house.x + house.w), ty: r1(cy) });
  }

  return {
    lot: { w: W, d: D, areaSqft: Math.round(lotArea) },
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
export function sitePlanSvg(plan: SitePlan, picks: DesignPicks, opts: { cameras?: boolean; widthPx?: number } = {}): string {
  const showCameras = opts.cameras !== false;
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
  parts.push(`<rect x="0" y="${Y(0)}" width="${vbW}" height="30" fill="#dcdad3"/>`);
  parts.push(text(W / 2, -15, `${picks.frontStreetName || "Front street"}`, `fill="#2b2b2b" font-weight="600"`));
  if (picks.cornerLot) {
    const sx = streetLeft ? X(0) - 30 : X(W);
    parts.push(`<rect x="${sx}" y="0" width="30" height="${Y(0) + 30}" fill="#dcdad3"/>`);
    const lx = streetLeft ? -15 : W + 15;
    parts.push(
      `<text x="${X(lx)}" y="${Y(D / 2)}" font-size="${r1(fs)}" text-anchor="middle" dominant-baseline="central" fill="#2b2b2b" font-weight="600" transform="rotate(-90 ${X(lx)} ${Y(D / 2)})">${esc(picks.sideStreetName || "Side street")}</text>`,
    );
  }

  // Lot, envelope, driveway, house, garage
  parts.push(rect({ x: 0, y: 0, w: W, h: D }, `fill="#eef3e6" stroke="#2b2b2b" stroke-width="0.9"`));
  parts.push(rect(plan.envelope, `fill="none" stroke="#7a7870" stroke-width="0.6" stroke-dasharray="3 2"`));
  if (plan.upperEnvelope) {
    parts.push(rect(plan.upperEnvelope, `fill="none" stroke="#2b5c3c" stroke-width="0.5" stroke-dasharray="1.5 1.5"`));
  }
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

  // Front door
  parts.push(`<circle cx="${X(plan.entry.x)}" cy="${Y(plan.entry.y)}" r="${r1(fs * 0.45)}" fill="#b4541a"/>`);
  parts.push(text(plan.entry.x, plan.entry.y + fs * 1.5, "front door", `fill="#b4541a"`));

  // Setback labels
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
    const onLeft = picks.cornerLot && !streetLeft;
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
  const rot = northRotation(picks.frontSide);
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

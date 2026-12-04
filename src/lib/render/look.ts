/**
 * The house's "character sheet": the fixed look that every photograph of one
 * design must share, and that differs from one property to the next.
 *
 * Why it exists (see docs/RENDER_PROMPTING.md):
 *   • An image model keeps a subject consistent when the same description is
 *     repeated word for word in every request. So the look is chosen once,
 *     here, and the brief pastes the same lines into every view.
 *   • With one fixed description per style, every Contemporary house on every
 *     lot came out the same. The look is therefore picked from several options
 *     per style by a seed: the property, plus a number the person can change
 *     with "Shuffle look".
 *
 * Only finishes and details vary. The shape, size, storeys, roof form, garage
 * and door positions come from the plan and the block model, never from here.
 */

import type { RoofKind, StyleId } from "./types";

export interface Palette {
  /** Two or three words, shown in the studio. */
  name: string;
  walls: string;
  accent: string;
  frames: string;
  /** Roof covering when the roof is pitched. */
  roof: string;
  garageDoor: string;
  frontDoor: string;
}

export interface DesignLook {
  /** Short label for the studio, e.g. "Charcoal cedar · maples and ferns". */
  name: string;
  palette: Palette;
  entry: string;
  windows: string;
  driveway: string;
  planting: string;
  plantingName: string;
  light: string;
}

const PALETTES: Record<StyleId, Palette[]> = {
  nw_midcentury: [
    {
      name: "Charcoal cedar",
      walls: "dark charcoal vertical cedar siding on the upper level and warm natural cedar on the main level",
      accent: "a board-formed concrete base and chimney, with warm cedar soffits",
      frames: "slim black",
      roof: "dark standing-seam metal",
      garageDoor: "flush horizontal cedar planks, stained to match the main-level cedar",
      frontDoor: "a solid walnut door with a narrow glass sidelight",
    },
    {
      name: "Silvered cedar and basalt",
      walls: "weathered silver-grey horizontal cedar siding",
      accent: "a dark basalt stone base and chimney, with pale hemlock soffits",
      frames: "dark bronze",
      roof: "weathered zinc-grey standing-seam metal",
      garageDoor: "flush matte dark-bronze panels",
      frontDoor: "a clear-finished fir door with a full-height glass sidelight",
    },
    {
      name: "Black timber and fir",
      walls: "black-stained vertical timber siding",
      accent: "clear honey-coloured fir at the entry and under the eaves, on a smooth grey concrete base",
      frames: "slim black",
      roof: "matte black standing-seam metal",
      garageDoor: "flush vertical black-stained timber, matching the walls",
      frontDoor: "a honey-coloured fir door",
    },
    {
      name: "Sage and buff brick",
      walls: "muted sage-green vertical siding",
      accent: "long, thin buff-coloured brick on the base and chimney, with warm cedar soffits",
      frames: "dark bronze",
      roof: "charcoal standing-seam metal",
      garageDoor: "flush panels painted the same sage green as the walls",
      frontDoor: "a burnt-orange painted door",
    },
  ],
  contemporary: [
    {
      name: "White stucco and cedar",
      walls: "smooth off-white stucco",
      accent: "warm cedar cladding on the entry volume and the upper-level recesses",
      frames: "slim black",
      roof: "dark standing-seam metal",
      garageDoor: "flush horizontal cedar planks matching the cedar accent",
      frontDoor: "a tall black-framed glass door",
    },
    {
      name: "Charcoal panel and oak",
      walls: "large charcoal fibre-cement panels with fine open joints",
      accent: "pale oak-coloured timber slats at the entry and soffits",
      frames: "slim black",
      roof: "matte black standing-seam metal",
      garageDoor: "flush matte charcoal panels matching the walls",
      frontDoor: "a pale oak door with a slim vertical glass strip",
    },
    {
      name: "Warm grey and Corten",
      walls: "warm light-grey smooth stucco",
      accent: "rust-brown weathering-steel panels on one volume and the planter walls",
      frames: "dark bronze",
      roof: "bronze-brown standing-seam metal",
      garageDoor: "flush frosted-glass panels in dark bronze frames",
      frontDoor: "a dark bronze metal door with a glass sidelight",
    },
    {
      name: "Sand brick and black",
      walls: "pale sand-coloured brick laid in long, thin courses",
      accent: "black metal panels between the windows and a black steel entry canopy",
      frames: "slim black",
      roof: "matte black standing-seam metal",
      garageDoor: "flush matte black panels",
      frontDoor: "a natural walnut door",
    },
  ],
  transitional: [
    {
      name: "White and black",
      walls: "smooth white painted siding",
      accent: "a section of warm cedar at the entry",
      frames: "black",
      roof: "charcoal architectural shingles with black metal on the porch and bay roofs",
      garageDoor: "white carriage-style panels with a row of small square windows across the top",
      frontDoor: "a natural oak door",
    },
    {
      name: "Greige and limestone",
      walls: "warm greige smooth stucco",
      accent: "pale limestone veneer on the entry gable and the base",
      frames: "dark bronze",
      roof: "weathered-grey architectural shingles",
      garageDoor: "dark-stained timber carriage-style panels",
      frontDoor: "a dark-stained timber door with glass panels",
    },
    {
      name: "Deep navy and cedar",
      walls: "deep navy-blue painted lap siding with crisp white trim",
      accent: "natural cedar shingles in the gables and cedar porch posts",
      frames: "white",
      roof: "charcoal architectural shingles",
      garageDoor: "white recessed-panel doors with a row of small windows across the top",
      frontDoor: "a clear-finished cedar door",
    },
    {
      name: "Soft grey and stone",
      walls: "soft dove-grey painted siding with white trim",
      accent: "grey ledgestone on the base and the entry piers",
      frames: "black",
      roof: "dark standing-seam metal",
      garageDoor: "charcoal recessed-panel doors",
      frontDoor: "a deep red painted door",
    },
  ],
  modern_farmhouse: [
    {
      name: "Classic white",
      walls: "white vertical board-and-batten siding",
      accent: "warm natural-timber porch posts and beams",
      frames: "black",
      roof: "dark charcoal standing-seam metal",
      garageDoor: "white carriage-style doors with black strap hardware and a row of small windows across the top",
      frontDoor: "a natural timber door",
    },
    {
      name: "Black barn",
      walls: "matte black vertical board-and-batten siding",
      accent: "clear cedar at the porch ceiling, posts and gable peaks",
      frames: "black",
      roof: "weathered galvanised-grey standing-seam metal",
      garageDoor: "clear-finished cedar plank doors",
      frontDoor: "a clear-finished cedar door",
    },
    {
      name: "Cream and brick",
      walls: "warm cream vertical board-and-batten siding",
      accent: "reclaimed red-brown brick on the base and chimney, with dark timber porch posts",
      frames: "dark bronze",
      roof: "bronze-brown standing-seam metal",
      garageDoor: "dark-stained timber carriage-style doors",
      frontDoor: "a muted sage-green painted door",
    },
    {
      name: "Slate blue",
      walls: "slate-blue vertical board-and-batten siding with white trim",
      accent: "white porch posts and a fieldstone base",
      frames: "white",
      roof: "light-grey standing-seam metal",
      garageDoor: "white carriage-style doors with a row of small windows across the top",
      frontDoor: "a natural oak door",
    },
  ],
  craftsman: [
    {
      name: "Forest green",
      walls: "deep forest-green painted lap siding with cream trim",
      accent: "stained cedar shingles in the gables and river-rock bases under the porch columns",
      frames: "cream",
      roof: "brown-toned architectural shingles",
      garageDoor: "stained-timber carriage-style doors with small divided windows across the top",
      frontDoor: "a stained oak door with three small glass panes at the top",
    },
    {
      name: "Warm taupe",
      walls: "warm taupe lap siding with white trim",
      accent: "taupe shingles in the gables and squared grey stone bases under the porch columns",
      frames: "white",
      roof: "charcoal architectural shingles",
      garageDoor: "white recessed-panel doors with small divided windows across the top",
      frontDoor: "a deep red door with glass panes at the top",
    },
    {
      name: "Slate and cedar",
      walls: "dark slate-grey lap siding with charcoal trim",
      accent: "natural cedar shingles in the gables, cedar columns and exposed cedar rafter tails, on a basalt base",
      frames: "black",
      roof: "charcoal architectural shingles",
      garageDoor: "natural cedar carriage-style doors",
      frontDoor: "a natural cedar door with glass panes at the top",
    },
    {
      name: "Ochre and brick",
      walls: "golden-ochre painted lap siding with deep brown trim",
      accent: "brown shingles in the gables and red clinker-brick bases under the porch columns",
      frames: "deep brown",
      roof: "dark brown architectural shingles",
      garageDoor: "deep brown recessed-panel doors with small divided windows across the top",
      frontDoor: "a dark-stained oak door with glass panes at the top",
    },
  ],
  nw_traditional: [
    {
      name: "Natural shingle",
      walls: "natural honey-brown cedar shingle siding with white trim",
      accent: "a grey fieldstone chimney and entry base",
      frames: "white",
      roof: "dark charcoal shingles",
      garageDoor: "white recessed-panel doors with a row of small windows across the top",
      frontDoor: "a dark green painted door",
    },
    {
      name: "Weathered grey",
      walls: "weathered silver-grey cedar shingle siding with white trim",
      accent: "a pale stacked-stone chimney and entry base",
      frames: "white",
      roof: "weathered-grey shingles",
      garageDoor: "soft grey recessed-panel doors",
      frontDoor: "a navy-blue painted door",
    },
    {
      name: "Brown shingle and stone",
      walls: "dark brown stained shingle siding with cream trim",
      accent: "a warm sandstone chimney and base",
      frames: "cream",
      roof: "dark brown shingles",
      garageDoor: "stained-timber carriage-style doors",
      frontDoor: "a stained oak door",
    },
    {
      name: "White and slate",
      walls: "white painted shingle siding with white trim",
      accent: "a red-brick chimney and entry steps",
      frames: "black",
      roof: "slate-grey shingles",
      garageDoor: "charcoal recessed-panel doors with a row of small windows across the top",
      frontDoor: "a glossy black door",
    },
  ],
};

const MODERN: StyleId[] = ["nw_midcentury", "contemporary"];

const ENTRY = {
  modern: [
    "recessed under a thin flat canopy that projects about 4 feet",
    "in a full-height glazed entry bay under a slim steel canopy",
    "behind a low masonry garden wall and a timber-slat screen that shelter a small entry court",
  ],
  pitched: [
    "under a small gabled entry portico on two square posts",
    "recessed in a deep entry alcove under a timber-bracketed canopy",
    "under a low shed-roofed porch just wide enough for the door and one bench",
  ],
};

const WINDOWS = {
  modern: [
    "tall floor-to-ceiling panes grouped in threes, with one glazed corner on the upper level",
    "wide horizontal window bands, each made of three equal panes",
    "large square picture windows, each flanked by one narrow opening pane",
  ],
  pitched: [
    "tall windows in pairs, each with a simple two-over-two division",
    "large picture windows flanked by narrow casements, undivided",
    "evenly spaced tall windows with divided upper sashes and clear lower sashes",
  ],
};

const DRIVEWAY = [
  "pale broom-finished concrete with saw-cut joints",
  "charcoal concrete pavers",
  "exposed-aggregate concrete with a smooth concrete border",
];

const PLANTING: { name: string; text: string }[] = [
  { name: "maples and ferns", text: "two Japanese maples, sword ferns and a few mossy boulders in bark-mulched beds" },
  { name: "grasses and birch", text: "drifts of ornamental grasses and lavender with a group of three white-barked birches" },
  { name: "boxwood and hydrangea", text: "low clipped boxwood, white hydrangeas and one flowering dogwood" },
  { name: "native woodland", text: "native salal, Oregon grape and one vine maple, with tall Douglas-firs only at the edges of the lot" },
  { name: "gravel garden", text: "a gravel entry garden with heather, dwarf pines and square concrete stepping pads" },
];

const LIGHT = [
  "Early summer, late afternoon: warm low sun, long soft shadows, a few interior lights on",
  "Late spring under bright overcast: soft even light, no hard shadows, fresh green foliage",
  "Early autumn on a clear morning: crisp light, a few leaves turning amber",
  "Summer, just after rain: clearing sky, soft light, the paving slightly darkened and damp",
];

/** FNV-1a, so the same seed picks the same look in the browser and on the server. */
function pickIndex(seed: string, slot: string, n: number): number {
  const text = `${seed}|${slot}`;
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  // Mix the high bits down: plain FNV's low bits change little between short, similar seeds.
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519) >>> 0;
  h ^= h >>> 13;
  return (h >>> 0) % n;
}

/** The seed for a property's look: the property, plus the person's shuffle count. */
export function lookSeedFor(propertyKey: string | null | undefined, lookSeed: string | null | undefined): string {
  return `${propertyKey ?? ""}#${lookSeed ?? ""}`;
}

/** How many distinct finishes a style offers (for the studio's "Shuffle look"). */
export function paletteCount(style: StyleId): number {
  return PALETTES[style].length;
}

export function designLook(style: StyleId, seed: string): DesignLook {
  const family = MODERN.includes(style) ? "modern" : "pitched";
  const palette = PALETTES[style][pickIndex(seed, "palette", PALETTES[style].length)];
  const planting = PLANTING[pickIndex(seed, "planting", PLANTING.length)];
  return {
    name: `${palette.name} · ${planting.name}`,
    palette,
    entry: ENTRY[family][pickIndex(seed, "entry", ENTRY[family].length)],
    windows: WINDOWS[family][pickIndex(seed, "windows", WINDOWS[family].length)],
    driveway: DRIVEWAY[pickIndex(seed, "driveway", DRIVEWAY.length)],
    planting: planting.text,
    plantingName: planting.name,
    light: LIGHT[pickIndex(seed, "light", LIGHT.length)],
  };
}

/**
 * The character sheet: identical text in every view of one design. Anything
 * that depends on the camera stays out of it.
 */
export function characterSheet(look: DesignLook, o: { roof: RoofKind; garageBays: number; porch: boolean }): string[] {
  const p = look.palette;
  const pitched = o.roof === "gable" || o.roof === "hip";
  return [
    `- Walls: ${p.walls}.`,
    `- Accent: ${p.accent}.`,
    `- Windows: ${look.windows}; ${p.frames} frames throughout. Upper-level windows are as large as the main-level ones, never small punched openings.`,
    pitched ? `- Roof covering: ${p.roof}.` : `- Roof edge: a thin, crisp fascia in the same colour as the window frames.`,
    ...(o.garageBays > 0 ? [`- Garage doors: ${o.garageBays} identical sectional overhead doors, ${p.garageDoor}.`] : []),
    `- Front door: ${p.frontDoor}${o.porch ? "" : `, ${look.entry}`}.`,
    `- Driveway and front walk: ${look.driveway}.`,
    `- Planting: ${look.planting}. Low and tidy, set away from the walls; it never hides the house, and there is no tall hedge across the front.`,
    `- Season and light: ${look.light}.`,
  ];
}

/** The next shuffle value that gives visibly different wall finishes. */
export function nextLookSeed(style: StyleId, propertyKey: string, current: string): string {
  const now = designLook(style, lookSeedFor(propertyKey, current)).palette.name;
  let n = Number(current) || 0;
  for (let i = 0; i < 12; i++) {
    n += 1;
    if (designLook(style, lookSeedFor(propertyKey, String(n))).palette.name !== now) break;
  }
  return String(n);
}

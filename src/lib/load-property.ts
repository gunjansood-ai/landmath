/**
 * Property loader — turns a geocoded address into a full PropertyData.
 *
 * Shared by the search page (user typed an address) and shared-link opens
 * (recipient has no local copy of the property, so the page rebuilds it from
 * the address + coordinates carried in the link).
 */

import type { GeocodedAddress } from "@/lib/api/google-places";
import type { PropertyData } from "@/store/useStore";

export type LoadPropertyResult =
  | { ok: true; property: PropertyData }
  | { ok: false; message: string };

/** The subset of a geocode result the loader needs (a share link carries exactly this). */
export type PropertyGeo = Pick<
  GeocodedAddress,
  "streetNumber" | "street" | "unit" | "city" | "county" | "state" | "zip" | "lat" | "lng"
>;

/** Split "10728 NE 26th St" into the street-number / street hints KC's address fallback wants. */
export function geoFromAddress(loc: {
  address: string; city: string; state: string; zip: string; county: string; lat: number; lng: number;
}): PropertyGeo {
  const m = loc.address.trim().match(/^(\d+[A-Za-z]?)\s+(.+)$/);
  return {
    streetNumber: m ? m[1] : "",
    street: m ? m[2] : loc.address,
    unit: "",
    city: loc.city, county: loc.county, state: loc.state, zip: loc.zip,
    lat: loc.lat, lng: loc.lng,
  };
}

export async function loadProperty(
  geo: PropertyGeo,
  displayAddress: string,
): Promise<LoadPropertyResult> {
  // Pre-flight condo detection — STRICT signals only. We previously also
  // bailed on `geo.placeTypes.includes("subpremise")`, but Google sometimes
  // tags large single-family homes as subpremise (real example:
  // 304 Upland Rd, Medina). KC GIS is authoritative; let the property
  // lookup run and we'll re-check below with KC's classification.
  const strictlyAUnit =
    !!geo.unit || // Google parsed an explicit unit number from the address
    /\b(apt|unit|suite|ste|#\s*\d)\b/i.test(displayAddress); // explicit text in address

  if (strictlyAUnit) {
    return {
      ok: false,
      message: "This looks like a condo or apartment unit. LandMath is designed for houses and land — condo analysis isn't supported yet.",
    };
  }

  // Step 2: Fetch property data from County GIS (PropertyInfo service).
  // Address hints let the server fall back to an ADDR_FULL attribute match
  // when KC GIS spatial queries are down (July 2026 502 regression).
  const hintParams = new URLSearchParams({
    lat: String(geo.lat),
    lng: String(geo.lng),
    streetNumber: geo.streetNumber || "",
    street: geo.street || "",
    city: geo.city || "",
    zip: geo.zip || "",
  });
  const propertyRes = await fetch(`/api/property?${hintParams}`);
  const propertyData = await propertyRes.json();

  // Step 3: Build property object merging all sources
  const parcel = propertyData.parcel;
  const assessor = propertyData.assessor;
  const marketEstimate = propertyData.marketEstimate;
  // subjectListPrice: APIllow active listing price or Zestimate for THIS property.
  // Much more accurate than the neighborhood median for properties on the market.
  const subjectListPrice: number | null = propertyData.subjectListPrice ?? null;
  const priceSource: "apillow_listing" | "apillow_zestimate" | "neighborhood_median" | "appraised" | "estimate" =
    (["apillow_listing", "apillow_zestimate", "neighborhood_median", "appraised", "estimate"] as const).includes(propertyData.priceSource)
      ? propertyData.priceSource
      : "estimate";

  // Server-side present use check — skip non-residential.
  //
  // IMPORTANT: only trust this classification when it came from King
  // County GIS (the authoritative source, with field PREUSE_DESC). When
  // it came from APIllow's `property_type` (the non-KC fallback path),
  // we ignore it — APIllow frequently mislabels luxury single-family
  // homes as "Condo" (real example: 304 Upland Rd, Medina). Blocking on
  // a wrong third-party label would lock the user out of analyzing a
  // legitimate SFR.
  const isAuthoritative = propertyData.isKingCounty === true;
  if (isAuthoritative && parcel?.presentUse) {
    const use = parcel.presentUse.toLowerCase();
    const nonResidential =
      use.includes("condo") ||
      use.includes("apartment") ||
      use.includes("office") ||
      use.includes("commercial") ||
      use.includes("industrial") ||
      use.includes("retail") ||
      use.includes("parking");
    if (nonResidential) {
      return {
        ok: false,
        message: `This property is classified as "${parcel.presentUse}" per King County. LandMath is designed for single-family residential and land — this use type isn't supported.`,
      };
    }
  }

  // Price priority:
  //  1. subjectListPrice — APIllow's price (active listing) or Zestimate for this specific property
  //  2. marketEstimate   — median of nearby sold comps (neighbourhood, not this house)
  //  3. appraisedTotal × 1.1 — KC assessed value grossed up to approximate market
  //  4. estimateValue()  — flat ZIP-table fallback
  const appraisedTotal = parcel?.appraisedTotal || 0;
  // Price fallback chain — picks the most property-specific signal first.
  //
  // 1. subjectListPrice — APIllow's live MLS list price (if it returned data)
  // 2. appraisedTotal × 1.1 — KC assessor's value for THIS lot, grossed up
  //    ~10% to bridge the chronic under-assessment vs market.
  //    This is per-property data, much more accurate than a neighborhood
  //    median for a specific home.
  // 3. marketEstimate — neighborhood comp median. Least specific; reflects
  //    average nearby home, not this one. Only use when KC has no
  //    appraisal data (raw land, just-split lots, etc.).
  // 4. estimateValue — ZIP-table flat fallback.
  //
  // The 16610 SE 24th case (asked $1.25M, comp median was $1.59M but
  // appraised × 1.1 = $1.25M = exactly right) is the canonical reason
  // appraised now beats comp-median in the chain.
  const appraisedGrossed = appraisedTotal > 0 ? Math.round(appraisedTotal * 1.1) : null;
  const bestListPrice =
    subjectListPrice ||
    appraisedGrossed ||
    marketEstimate ||
    estimateValue(geo.city, assessor?.sqftLiving || 1500);
  // Correct the price source label so the UI reflects what we actually used.
  const correctedPriceSource: typeof priceSource =
    subjectListPrice ? priceSource :
    appraisedGrossed ? "appraised" :
    marketEstimate ? "neighborhood_median" :
    "estimate";

  const property: PropertyData = {
    id: `prop-${Date.now()}`,
    address: geo.streetNumber
      ? `${geo.streetNumber} ${geo.street}`
      : parcel?.address || displayAddress.split(",")[0],
    city: parcel?.city || geo.city || "Unknown",
    state: geo.state || "WA",
    zip: geo.zip || "00000",
    county: geo.county || "King",
    lotSizeSqft:
      parcel?.lotSizeSqft ||
      estimateLotSize(parcel?.zoningCode),
    zoningCode: parcel?.zoningCode || "Unknown",
    beds: assessor?.bedrooms || 3,
    baths: assessor?.bathrooms || 2,
    currentSqft: assessor?.sqftLiving || 1500,
    yearBuilt: assessor?.yearBuilt || 1970,
    listingPrice: bestListPrice,
    priceSource: correctedPriceSource,
    subjectListDate: propertyData.subjectListDate ?? null,
    subjectZestimate: propertyData.subjectZestimate ?? null,
    subjectLastSoldPrice: propertyData.subjectLastSoldPrice ?? null,
    taxAssessedValue: appraisedTotal,
    // Prefer the actual latest tax bill; fall back to levy-rate estimate.
    annualPropertyTax:
      propertyData.subjectAnnualTax?.tax ??
      estimateTax(appraisedTotal || bestListPrice, geo.county),
    stories: assessor?.stories || 1,
    garage: true,
    hoaMonthly: propertyData.subjectHoaMonthly ?? 0,
    hoaKnown: propertyData.subjectHoaMonthly != null,
    floodZone: false,
    neighborhood: propertyData.neighborhood ?? undefined,
    subjectAssessorUrl: parcel?.assessorUrl ?? null,
    subjectParcelViewerUrl: parcel?.parcelViewerUrl ?? null,
    isKingCounty: propertyData.isKingCounty ?? false,
    lat: geo.lat,
    lng: geo.lng,
  };

  return { ok: true, property };
}

// --- Helper estimation functions (fallbacks when assessor data is unavailable) ---

function estimateLotSize(zoningCode?: string): number {
  if (!zoningCode) return 7500;
  // Parse common King County zoning codes
  const match = zoningCode.match(/(\d+)/);
  if (match) {
    const num = parseInt(match[1]);
    // SF-5000, R-4, etc.
    if (num < 100) return num * 1000; // R-4 → 4000 sqft (acres assumption)
    return num; // SF-5000 → 5000 sqft
  }
  return 7500;
}

function estimateValue(city: string, sqft: number): number {
  // Rough $/sqft by city (2024 WA market)
  const pricePerSqft: Record<string, number> = {
    Seattle: 550,
    Bellevue: 650,
    Kirkland: 580,
    Redmond: 560,
    Renton: 450,
    Kent: 380,
    Auburn: 350,
    Federal_Way: 340,
    Tacoma: 320,
    Everett: 380,
    Bothell: 500,
    Sammamish: 580,
    Issaquah: 550,
    Mercer_Island: 850,
  };

  const cityKey = city.replace(/\s+/g, "_");
  const ppsf = pricePerSqft[cityKey] || 450;
  return Math.round(ppsf * sqft);
}

function estimateTax(assessedValue: number, _county: string): number {
  // WA property tax — 1% of assessed value, flat. Earlier per-county
  // heuristic was overstating; user-verified ~1% as the right average.
  return Math.round(assessedValue * 0.01);
}

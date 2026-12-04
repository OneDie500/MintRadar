
import "server-only";

import { isDeepStrictEqual } from "node:util";
import { buildProviderCacheKey, snapshotProviderPayload } from "./providers/cache-key";
import { ProviderServiceError } from "./providers/errors";
import { UniversalProviderService } from "./providers/service";
import { executeTcgapiTransport, TCGAPI_PROVIDER, TCGAPI_RESOURCES } from "./providers/tcgapi-transport";
import type { ProviderServiceFailure } from "./providers/types";

const REQUEST_TIMEOUT_MS = 15000;
const MAX_RECENT_SALES = 5;

type JsonObject = Record<string, unknown>;

export type CompSelection =
  | {
      listingType: "raw";
    }
  | {
      listingType: "graded";
      grade: string;
    };

export type SoldCompRequest = {
  providerId: string;
  printing: string;
  selection: CompSelection;
};

export type SoldComp = {
  id: string;
  source: "ebay";
  title: string;
  price: number;
  soldDate: string;
  url: string;
  listingType: "raw" | "graded";
  grade: string | null;
  condition: string | null;
  bestOffer: boolean | null;
  listPrice: number | null;
};

export type SoldCompResult = {
  provider: "tcgapi";
  providerId: string;
  printing: string;
  selection: CompSelection;

  currency: string | null;

  market: {
    source: "tcgplayer";
    price: number | null;
    asOf: string | null;
    updatedAt: string | null;
  };

  ebay: {
    available: boolean;
    median30d: number | null;
    sales30d: number | null;
    coverageDays: number | null;
    asOf: string | null;
    latestSalePrice: number | null;
    latestSaleDate: string | null;
    conditionScope: "all-raw-conditions" | "exact-grade";
  };

  recentSales: SoldComp[];
  recentSalesAverage: number | null;
  recentSalesCount: number;
  withheldSalesCount: number;

  fetchedAt: string;
  fromCache: boolean;
  providerReported: true;
};

export type CompErrorCode =
  | "DISABLED"
  | "COMMERCIAL_ACCESS_REQUIRED"
  | "MISSING_API_KEY"
  | "INVALID_REQUEST"
  | "TIER_REQUIRED"
  | "RATE_LIMITED"
  | "PAYMENT_REQUIRED"
  | "NOT_FOUND"
  | "UPSTREAM_ERROR"
  | "INVALID_RESPONSE"
  | "AMBIGUOUS_PRINTING"
  | "CONNECTION_FAILED";

export class SoldCompError extends Error {
  readonly code: CompErrorCode;
  readonly status: number;
  readonly retryAt: number | null;

  constructor(
    code: CompErrorCode,
    message: string,
    status = 500,
    retryAt: number | null = null
  ) {
    super(message);
    this.name = "SoldCompError";
    this.code = code;
    this.status = status;
    this.retryAt = retryAt;
  }
}

function isObject(value: unknown): value is JsonObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : null;
}

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function validId(value: unknown): string | null {
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  ) {
    return String(value);
  }

  if (
    typeof value === "string" &&
    /^[1-9]\d{0,15}$/.test(value)
  ) {
    return value;
  }

  return null;
}

function price(value: unknown): number | null {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0
  )
    ? value
    : null;
}

function count(value: unknown): number | null {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  )
    ? value
    : null;
}

function coverageDays(value: unknown): number | null {
  const days = count(value);

  return days !== null && days <= 30
    ? days
    : null;
}

function date(value: unknown): string | null {
  const raw = text(value);

  if (!raw) return null;

  const timestamp = Date.parse(raw);

  return Number.isFinite(timestamp)
    ? raw
    : null;
}

function currencyCode(value: unknown): string | null {
  const raw = text(value);

  if (!raw || !/^[A-Z]{3}$/.test(raw)) {
    return null;
  }

  return raw;
}

function booleanValue(value: unknown): boolean | null {
  return typeof value === "boolean"
    ? value
    : null;
}

function ebayListing(
  value: unknown
): { id: string; url: string } | null {
  const raw = text(value);

  if (!raw) return null;

  try {
    const url = new URL(raw);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port
    ) {
      return null;
    }

    const allowedHosts = new Set([
      "ebay.com",
      "www.ebay.com",
      "m.ebay.com",
    ]);

    if (!allowedHosts.has(url.hostname)) {
      return null;
    }

    const match = url.pathname.match(
      /^\/itm\/(?:[^/]+\/)?(\d{9,16})\/?$/
    );

    if (!match) return null;

    const id = match[1];

    return {
      id: `ebay:${id}`,
      url: `https://www.ebay.com/itm/${id}`,
    };
  } catch {
    return null;
  }
}

function validateRequest(
  request: SoldCompRequest
): SoldCompRequest {
  const providerId = validId(request.providerId);
  const printing = text(request.printing);

  if (
    !providerId ||
    !printing ||
    printing.length > 100
  ) {
    throw new SoldCompError(
      "INVALID_REQUEST",
      "An exact provider card ID and printing are required.",
      400
    );
  }

  if (request.selection?.listingType === "raw") {
    return {
      providerId,
      printing,
      selection: {
        listingType: "raw",
      },
    };
  }

  if (request.selection?.listingType === "graded") {
    const grade = text(request.selection.grade);

    if (!grade || grade.length > 80) {
      throw new SoldCompError(
        "INVALID_REQUEST",
        "An exact grading company and grade are required.",
        400
      );
    }

    return {
      providerId,
      printing,
      selection: {
        listingType: "graded",
        grade,
      },
    };
  }

  throw new SoldCompError(
    "INVALID_REQUEST",
    "Select raw or an exact graded classification.",
    400
  );
}

export function getSoldCompProviderStatus() {
  const providerEnabled =
    process.env.TCGAPI_PROVIDER_ENABLED === "true";

  const soldCompsEnabled =
    process.env.TCGAPI_SOLD_COMPS_ENABLED === "true";

  const commercialEnabled =
    process.env.TCGAPI_COMMERCIAL_ENABLED === "true";

  const hasApiKey = Boolean(
    process.env.TCG_API_KEY?.trim()
  );

  return {
    providerEnabled,
    soldCompsEnabled,
    commercialEnabled,
    hasApiKey,
    available:
      providerEnabled &&
      soldCompsEnabled &&
      commercialEnabled &&
      hasApiKey,
  };
}

function requireApiKey(): string {
  const status = getSoldCompProviderStatus();

  if (
    !status.providerEnabled ||
    !status.soldCompsEnabled
  ) {
    throw new SoldCompError(
      "DISABLED",
      "Sold-comp retrieval is currently disabled.",
      403
    );
  }

  if (!status.commercialEnabled) {
    throw new SoldCompError(
      "COMMERCIAL_ACCESS_REQUIRED",
      "Commercial TCG API access has not been enabled.",
      403
    );
  }

  const key = process.env.TCG_API_KEY?.trim();

  if (!key) {
    throw new SoldCompError(
      "MISSING_API_KEY",
      "TCG API credentials are not configured.",
      503
    );
  }

  return key;
}

export function calculateSoldAverage(
  sales: SoldComp[],
  excludedIds: readonly string[] = []
): number | null {
  const excluded = new Set(excludedIds);
  const seen = new Set<string>();

  let total = 0;
  let included = 0;

  for (const sale of sales) {
    if (
      excluded.has(sale.id) ||
      seen.has(sale.id) ||
      !Number.isFinite(sale.price) ||
      sale.price < 0
    ) {
      continue;
    }

    seen.add(sale.id);
    total += sale.price;
    included += 1;
  }

  if (!included) return null;

  return Math.round(
    (total / included + Number.EPSILON) * 100
  ) / 100;
}

export function calculateRoundedOffer(
  baseValue: number,
  percentage: number
): number | null {
  if (
    !Number.isFinite(baseValue) ||
    baseValue < 0 ||
    !Number.isFinite(percentage) ||
    percentage < 0 ||
    percentage > 100
  ) {
    return null;
  }

  return Math.round(
    baseValue * (percentage / 100)
  );
}

function parseSale(
  raw: unknown,
  selection: CompSelection
): {
  sale: SoldComp | null;
  withheld: boolean;
} {
  if (!isObject(raw)) {
    return { sale: null, withheld: true };
  }

  // Missing grade is not equivalent to a confirmed
  // ungraded sale. The documented raw value is null.
  if (
    raw.grade !== null &&
    typeof raw.grade !== "string"
  ) {
    return { sale: null, withheld: true };
  }

  const grade = text(raw.grade);

  if (raw.grade !== null && !grade) {
    return { sale: null, withheld: true };
  }

  if (selection.listingType === "raw") {
    if (raw.grade !== null) {
      return { sale: null, withheld: false };
    }
  } else {
    if (
      !grade ||
      normalize(grade) !== normalize(selection.grade)
    ) {
      return { sale: null, withheld: false };
    }
  }

  const soldPrice = price(raw.price);
  const soldDate = date(raw.sold_date);
  const title = text(raw.title);
  const listing = ebayListing(raw.url);

  if (
    soldPrice === null ||
    soldPrice <= 0 ||
    !soldDate ||
    !title ||
    !listing
  ) {
    return { sale: null, withheld: true };
  }

  return {
    withheld: false,
    sale: {
      id: listing.id,
      source: "ebay",
      title,
      price: soldPrice,
      soldDate,
      url: listing.url,
      listingType: selection.listingType,
      grade,
      condition: text(raw.condition),
      bestOffer: booleanValue(raw.best_offer),
      listPrice: price(raw.list_price),
    },
  };
}

function gradeSummary(
  ebay: JsonObject,
  selection: CompSelection
): JsonObject | null {
  if (selection.listingType === "raw") {
    return ebay;
  }

  if (!isObject(ebay.graded)) {
    return null;
  }

  const matches = Object.entries(ebay.graded)
    .filter(
      ([label]) =>
        normalize(label) === normalize(selection.grade)
    );

  if (
    matches.length !== 1 ||
    !isObject(matches[0][1])
  ) {
    return null;
  }

  return matches[0][1];
}

export function normalizeSoldCompResponse(
  payload: unknown,
  input: SoldCompRequest
): SoldCompResult {
  const request = validateRequest(input);

  if (!isObject(payload)) {
    throw new SoldCompError(
      "INVALID_RESPONSE",
      "Provider response is not a valid object.",
      502
    );
  }

  const rows = Array.isArray(payload.data)
    ? payload.data
    : isObject(payload.data)
      ? [payload.data]
      : null;

  if (!rows) {
    throw new SoldCompError(
      "INVALID_RESPONSE",
      "Provider pricing data is missing.",
      502
    );
  }

  if (
    rows.some(
      (row) =>
        !isObject(row) ||
        validId(row.card_id) !== request.providerId
    )
  ) {
    throw new SoldCompError(
      "INVALID_RESPONSE",
      "Provider card identity does not match the request.",
      502
    );
  }

  const matches = rows.filter(
    (row): row is JsonObject =>
      isObject(row) &&
      typeof row.printing === "string" &&
      normalize(row.printing) ===
        normalize(request.printing)
  );

  if (matches.length !== 1) {
    throw new SoldCompError(
      "AMBIGUOUS_PRINTING",
      "The exact requested printing could not be established.",
      409
    );
  }

  const row = matches[0];

  if (
    row.ebay !== null &&
    !isObject(row.ebay)
  ) {
    throw new SoldCompError(
      "INVALID_RESPONSE",
      "Expected eBay pricing data is missing.",
      502
    );
  }

  const ebay = isObject(row.ebay)
    ? row.ebay
    : null;

  const summary = ebay
    ? gradeSummary(ebay, request.selection)
    : null;

  const asOf = ebay
    ? date(ebay.as_of)
    : null;

  const recentSales: SoldComp[] = [];

  let withheldSalesCount = 0;

  if (ebay) {
    if (!Array.isArray(ebay.sales)) {
      throw new SoldCompError(
        "INVALID_RESPONSE",
        "Individual eBay sold listings are missing.",
        502
      );
    }

    const parsedSales: SoldComp[] = [];

    for (const raw of ebay.sales) {
      const parsed = parseSale(
        raw,
        request.selection
      );

      if (parsed.withheld) {
        withheldSalesCount += 1;
      }

      if (parsed.sale) {
        parsedSales.push(parsed.sale);
      }
    }

    const asOfDay = asOf
      ? Date.parse(asOf.slice(0, 10))
      : null;

    const groups = new Map<string, SoldComp[]>();

    for (const sale of parsedSales) {
      const saleDay = Date.parse(
        sale.soldDate.slice(0, 10)
      );

      // The provider's sold window ends on its
      // as-of date, not necessarily today's date.
      if (
        asOfDay === null ||
        !Number.isFinite(asOfDay) ||
        !Number.isFinite(saleDay) ||
        saleDay > asOfDay ||
        saleDay < asOfDay - 30 * 86400000
      ) {
        withheldSalesCount += 1;
        continue;
      }

      const group = groups.get(sale.id) || [];

      group.push(sale);
      groups.set(sale.id, group);
    }

    const uniqueSales: SoldComp[] = [];

    for (const group of groups.values()) {
      const first = group[0];

      const conflicting = group.some(
        (sale) =>
          sale.price !== first.price ||
          sale.soldDate !== first.soldDate ||
          sale.grade !== first.grade
      );

      if (conflicting) {
        withheldSalesCount += group.length;
        continue;
      }

      uniqueSales.push(first);
    }

    // Stable sorting preserves provider order
    // when several sales share the same date.
    uniqueSales.sort(
      (a, b) =>
        Date.parse(b.soldDate) -
        Date.parse(a.soldDate)
    );

    recentSales.push(
      ...uniqueSales.slice(0, MAX_RECENT_SALES)
    );
  }

  const isRaw =
    request.selection.listingType === "raw";

  return {
    provider: "tcgapi",
    providerId: request.providerId,
    printing: text(row.printing) || request.printing,
    selection: request.selection,

    // Do not silently assign a currency that
    // the provider has not established.
    currency: currencyCode(row.currency),

    market: {
      source: "tcgplayer",

      // TCGplayer raw market is not slab market.
      price: isRaw
        ? price(row.market_price)
        : null,

      asOf: isRaw
        ? date(row.market_price_as_of)
        : null,

      updatedAt: isRaw
        ? date(row.last_updated_at)
        : null,
    },

    ebay: {
      available: summary !== null,

      median30d: summary
        ? price(summary.median_30d)
        : null,

      sales30d: summary
        ? count(summary.sales_30d)
        : null,

      coverageDays: ebay
        ? coverageDays(
            isRaw
              ? ebay.days
              : ebay.graded_days
          )
        : null,

      asOf,

      latestSalePrice: summary
        ? price(summary.last_price)
        : null,

      latestSaleDate: summary
        ? date(summary.last_sold)
        : null,

      conditionScope: isRaw
        ? "all-raw-conditions"
        : "exact-grade",
    },

    recentSales,
    recentSalesAverage:
      calculateSoldAverage(recentSales),

    recentSalesCount: recentSales.length,
    withheldSalesCount,

    fetchedAt: new Date().toISOString(),
    fromCache: false,
    providerReported: true,
  };
}

type SoldEvidence = Omit<SoldCompResult, "fetchedAt" | "fromCache">;

function readSoldEvidence(value: unknown, request: SoldCompRequest): SoldEvidence {
  const invalid = () => new SoldCompError("INVALID_RESPONSE", "Invalid protected sold-comp evidence.", 502);
  if (!isObject(value) || value.provider !== "tcgapi" ||
      value.providerId !== request.providerId || typeof value.printing !== "string" ||
      normalize(value.printing) !== normalize(request.printing) ||
      !isDeepStrictEqual(value.selection, request.selection) || value.providerReported !== true ||
      !isObject(value.market) || !isObject(value.ebay) || !Array.isArray(value.recentSales) ||
      value.recentSales.length > MAX_RECENT_SALES || count(value.withheldSalesCount) === null) throw invalid();
  const market = value.market;
  const ebay = value.ebay;
  if (typeof ebay.available !== "boolean") throw invalid();
  const summary = { median_30d: ebay.median30d, sales_30d: ebay.sales30d,
    last_price: ebay.latestSalePrice, last_sold: ebay.latestSaleDate };
  const sales = value.recentSales.map(sale => {
    if (!isObject(sale)) throw invalid();
    return { title: sale.title, price: sale.price, sold_date: sale.soldDate,
      url: sale.url, grade: sale.grade, condition: sale.condition,
      best_offer: sale.bestOffer, list_price: sale.listPrice };
  });
  const raw = request.selection.listingType === "raw";
  // A raw summary is available whenever the original eBay object exists.
  const hasEbay = ebay.available || ebay.asOf !== null || ebay.coverageDays !== null || sales.length > 0 || value.withheldSalesCount !== 0;
  const reconstructed = { data: [{ card_id: request.providerId, printing: value.printing,
    currency: value.currency, market_price: market.price, market_price_as_of: market.asOf,
    last_updated_at: market.updatedAt,
    ebay: hasEbay ? { ...(raw ? summary : {}), as_of: ebay.asOf,
      days: raw ? ebay.coverageDays : null, graded_days: raw ? null : ebay.coverageDays,
      graded: !raw && ebay.available && request.selection.listingType === "graded"
        ? { [request.selection.grade]: summary } : {}, sales } : null }] };
  let normalized: SoldCompResult;
  try { normalized = normalizeSoldCompResponse(reconstructed, request); }
  catch { throw invalid(); }
  const { fetchedAt: _fetchedAt, fromCache: _fromCache, ...evidence } = normalized;
  // Withheld source rows are deliberately not retained; only their count survives.
  const checked = { ...evidence, withheldSalesCount: value.withheldSalesCount };
  if (!isDeepStrictEqual(checked, value)) throw invalid();
  return checked as SoldEvidence;
}

function mapServiceFailure(failure: ProviderServiceFailure): SoldCompError {
  const retryAt = failure.retryAt ? Date.parse(failure.retryAt) : NaN;
  switch (failure.code) {
    case "INVALID_REQUEST": return new SoldCompError("INVALID_REQUEST", failure.message, 400);
    case "INVALID_PROVIDER_RESPONSE": return new SoldCompError("INVALID_RESPONSE", failure.message, 502);
    case "POLICY_MISSING": case "PROVIDER_DISABLED": case "LICENSING_NOT_VERIFIED":
    case "REQUEST_NOT_AUTHORIZED": case "POLICY_CHANGED":
      return new SoldCompError("DISABLED", failure.message, 403);
    case "RATE_LIMITED": case "QUOTA_DENIED":
      return new SoldCompError("RATE_LIMITED", failure.message, 429, Number.isFinite(retryAt) ? retryAt : null);
    case "PROVIDER_TIMEOUT": return new SoldCompError("CONNECTION_FAILED", failure.message, 503);
    case "PROVIDER_REQUEST_FAILED":
      switch (failure.upstreamStatus) {
        case 402: return new SoldCompError("PAYMENT_REQUIRED", "Provider subscription access is required.", 402);
        case 403: return new SoldCompError("TIER_REQUIRED", "Provider access denied. Verify the API key and subscription tier.", 403);
        case 404: return new SoldCompError("NOT_FOUND", "The requested provider card was not found.", 404);
        case undefined: return new SoldCompError("CONNECTION_FAILED", failure.message, 503);
        default: return new SoldCompError("UPSTREAM_ERROR", `Sold-comp provider returned HTTP ${failure.upstreamStatus}.`, 502);
      }
    default: return new SoldCompError("UPSTREAM_ERROR", failure.message, 503);
  }
}

const soldCompService = new UniversalProviderService({ timeoutMs: REQUEST_TIMEOUT_MS });

export async function getTcgapiSoldComps(input: SoldCompRequest): Promise<SoldCompResult> {
  const apiKey = requireApiKey();
  if (!/^[\x21-\x7e]+$/.test(apiKey) || /[\u0000-\u001f\u007f]/.test(process.env.TCG_API_KEY ?? "")) {
    throw new SoldCompError("MISSING_API_KEY", "TCG API credentials are not configured correctly.", 503);
  }
  const request = validateRequest(input);
  if (/[\u0000-\u001f\u007f]/.test(request.printing) ||
      (request.selection.listingType === "graded" && /[\u0000-\u001f\u007f]/.test(request.selection.grade))) {
    throw new SoldCompError("INVALID_REQUEST", "Invalid printing or grade.", 400);
  }
  const parameters = { providerId: request.providerId, printing: request.printing,
    listingType: request.selection.listingType,
    grade: request.selection.listingType === "graded" ? request.selection.grade : null };
  const identity = buildProviderCacheKey({ provider: TCGAPI_PROVIDER,
    resourceType: TCGAPI_RESOURCES.soldComps, parameters });
  let ambiguousPrinting = false;
  const result = await soldCompService.execute({ ...identity, requestParameters: parameters,
    providerProductId: request.providerId, allowStale: false }, async context => {
      const response = await executeTcgapiTransport(context);
      let normalized: SoldCompResult;
      try { normalized = normalizeSoldCompResponse(response.payload, request); }
      catch (error) {
        ambiguousPrinting = error instanceof SoldCompError && error.code === "AMBIGUOUS_PRINTING";
        throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
      }
      const { fetchedAt: _fetchedAt, fromCache: _fromCache, ...evidence } = normalized;
      const payload = snapshotProviderPayload(evidence);
      readSoldEvidence(payload, request);
      return { payload, responseStatus: response.responseStatus, providerProductId: request.providerId,
        ...(response.cooldown ? { cooldown: response.cooldown } : {}) };
    });
  if (!result.ok) {
    if (ambiguousPrinting && result.code === "INVALID_PROVIDER_RESPONSE") {
      throw new SoldCompError("AMBIGUOUS_PRINTING", "The exact requested printing could not be established.", 409);
    }
    throw mapServiceFailure(result);
  }
  return { ...readSoldEvidence(result.payload, request), fetchedAt: result.fetchedAt,
    fromCache: result.source !== "provider-live" };
}

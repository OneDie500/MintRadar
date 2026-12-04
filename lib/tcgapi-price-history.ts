
import "server-only";
import { isDeepStrictEqual } from "node:util";
import { buildProviderCacheKey, snapshotProviderPayload } from "./providers/cache-key";
import { ProviderServiceError } from "./providers/errors";
import { UniversalProviderService } from "./providers/service";
import { executeTcgapiTransport, TCGAPI_PROVIDER, TCGAPI_RESOURCES } from "./providers/tcgapi-transport";
import type { ProviderServiceFailure } from "./providers/types";

import {
  SoldCompError,
  type CompSelection,
} from "./tcgapi-sold-comps";

const REQUEST_TIMEOUT_MS = 15000;

const DAY_MS = 86400000;

const HISTORY_DAYS = 30;

export type PriceHistoryRequest = {
  providerId: string;
  printing: string;
  selection: CompSelection;
};

export type PriceHistoryPoint = {
  date: string;
  marketPrice: number | null;
  ebayMedian30d: number | null;
  ebaySales30d: number | null;
  ebayCoverageDays: number | null;
  ebayAsOf: string | null;
  partialCoverage: boolean;
};

export type PriceHistoryStatistics = {
  firstPrice: number | null;
  latestPrice: number | null;
  firstDate: string | null;
  latestDate: string | null;
  low: number | null;
  high: number | null;
  change: number | null;
  changePercent: number | null;
  observedDays: number;
  completeWindow: boolean;
};

export type PriceHistoryResult = {
  provider: "tcgapi";
  providerId: string;
  printing: string;
  selection: CompSelection;
  currency: string | null;
  range: "month";
  windowDays: number;
  windowStart: string;
  windowEnd: string;
  points: PriceHistoryPoint[];
  statistics: {
    market: PriceHistoryStatistics;
    ebay: PriceHistoryStatistics;
  };
  fetchedAt: string;
  fromCache: boolean;
  providerReported: true;
};

type JsonObject = Record<
  string,
  unknown
>;

function isObject(
  value: unknown
): value is JsonObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function text(
  value: unknown
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const cleaned = value.trim();

  return cleaned || null;
}

function normalize(
  value: string
): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function price(
  value: unknown
): number | null {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0
  )
    ? value
    : null;
}

function count(
  value: unknown
): number | null {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  )
    ? value
    : null;
}

function coverage(
  value: unknown
): number | null {
  const parsed = count(value);

  return parsed !== null &&
    parsed <= 30
    ? parsed
    : null;
}

function currencyCode(
  value: unknown
): string | null {
  const parsed = text(value);

  if (
    !parsed ||
    !/^[A-Z]{3}$/.test(
      parsed.toUpperCase()
    )
  ) {
    return null;
  }

  return parsed.toUpperCase();
}

function dateOnly(
  value: unknown
): string | null {
  const parsed = text(value);

  if (!parsed) return null;

  if (
    !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(
      parsed
    )
  ) {
    return null;
  }

  const timestamp = Date.parse(
    parsed.length === 10
      ? `${parsed}T00:00:00Z`
      : parsed
  );

  if (!Number.isFinite(timestamp)) {
    return null;
  }

  const canonical = new Date(
    timestamp
  )
    .toISOString()
    .slice(0, 10);

  if (
    parsed.length === 10 &&
    canonical !== parsed
  ) {
    return null;
  }

  return canonical;
}

function shiftDate(
  value: string,
  days: number
): string {
  return new Date(
    Date.parse(
      `${value}T00:00:00Z`
    ) +
      days * DAY_MS
  )
    .toISOString()
    .slice(0, 10);
}

function round(
  value: number
): number {
  return (
    Math.round(value * 100) / 100
  );
}

function validateRequest(
  input: PriceHistoryRequest
): void {
  if (
    typeof input.providerId !==
      "string" ||
    !/^[1-9]\d{0,15}$/.test(
      input.providerId
    )
  ) {
    throw new SoldCompError(
      "INVALID_REQUEST",
      "An exact provider card ID is required.",
      400
    );
  }

  if (
    typeof input.printing !==
      "string" ||
    !input.printing.trim() ||
    input.printing.length > 100 ||
    /[\u0000-\u001f\u007f]/.test(
      input.printing
    )
  ) {
    throw new SoldCompError(
      "INVALID_REQUEST",
      "An exact card printing is required.",
      400
    );
  }

  if (
    !input.selection ||
    (
      input.selection.listingType !==
        "raw" &&
      input.selection.listingType !==
        "graded"
    )
  ) {
    throw new SoldCompError(
      "INVALID_REQUEST",
      "Invalid history listing type.",
      400
    );
  }

  if (
    input.selection.listingType ===
      "graded" &&
    (
      typeof input.selection.grade !==
        "string" ||
      !input.selection.grade.trim() ||
      input.selection.grade.length >
        80 ||
      /[\u0000-\u001f\u007f]/.test(
        input.selection.grade
      )
    )
  ) {
    throw new SoldCompError(
      "INVALID_REQUEST",
      "An exact grading company and grade are required.",
      400
    );
  }
}

export function getPriceHistoryProviderStatus() {
  const providerEnabled =
    process.env
      .TCGAPI_PROVIDER_ENABLED ===
    "true";

  const historyEnabled =
    process.env
      .TCGAPI_PRICE_HISTORY_ENABLED ===
    "true";

  const commercialEnabled =
    process.env
      .TCGAPI_COMMERCIAL_ENABLED ===
    "true";

  const hasApiKey = Boolean(
    process.env.TCG_API_KEY?.trim()
  );

  return {
    providerEnabled,
    historyEnabled,
    commercialEnabled,
    hasApiKey,
    available:
      providerEnabled &&
      historyEnabled &&
      commercialEnabled &&
      hasApiKey,
  };
}

function requireApiKey(): string {
  const status =
    getPriceHistoryProviderStatus();

  if (
    !status.providerEnabled ||
    !status.historyEnabled
  ) {
    throw new SoldCompError(
      "DISABLED",
      "Historical pricing has not been activated.",
      403
    );
  }

  if (!status.commercialEnabled) {
    throw new SoldCompError(
      "COMMERCIAL_ACCESS_REQUIRED",
      "Commercial historical pricing access is required.",
      403
    );
  }

  const key =
    process.env.TCG_API_KEY?.trim();

  if (!key) {
    throw new SoldCompError(
      "MISSING_API_KEY",
      "Pricing provider credentials are not configured.",
      503
    );
  }

  return key;
}

function emptyPoint(
  date: string
): PriceHistoryPoint {
  return {
    date,
    marketPrice: null,
    ebayMedian30d: null,
    ebaySales30d: null,
    ebayCoverageDays: null,
    ebayAsOf: null,
    partialCoverage: false,
  };
}

function selectGrade(
  graded: unknown,
  requestedGrade: string
): JsonObject | null {
  if (!isObject(graded)) {
    return null;
  }

  const matches = Object.entries(
    graded
  ).filter(
    ([label]) =>
      normalize(label) ===
      normalize(requestedGrade)
  );

  if (matches.length > 1) {
    throw new SoldCompError(
      "INVALID_RESPONSE",
      "Historical grade data is ambiguous.",
      502
    );
  }

  if (
    matches.length !== 1 ||
    !isObject(matches[0][1])
  ) {
    return null;
  }

  return matches[0][1];
}

export function calculateHistoryStatistics(
  points: PriceHistoryPoint[],
  field:
    | "marketPrice"
    | "ebayMedian30d",
  windowStart: string,
  windowEnd: string
): PriceHistoryStatistics {
  const valid = points
    .filter((point) => {
      if (
        point.date < windowStart ||
        point.date > windowEnd
      ) {
        return false;
      }

      if (
        field === "ebayMedian30d" &&
        point.ebayCoverageDays !==
          30
      ) {
        return false;
      }

      return price(point[field]) !==
        null;
    })
    .sort((a, b) =>
      a.date.localeCompare(b.date)
    );

  if (!valid.length) {
    return {
      firstPrice: null,
      latestPrice: null,
      firstDate: null,
      latestDate: null,
      low: null,
      high: null,
      change: null,
      changePercent: null,
      observedDays: 0,
      completeWindow: false,
    };
  }

  const first = valid[0];

  const latest =
    valid[valid.length - 1];

  const firstPrice = first[field]!;

  const latestPrice =
    latest[field]!;

  const values = valid.map(
    (point) => point[field]!
  );

  const observedDays = new Set(
    valid.map((point) => point.date)
  ).size;

  const expectedDays =
    Math.round(
      (
        Date.parse(windowEnd) -
        Date.parse(windowStart)
      ) / DAY_MS
    ) + 1;

  const completeWindow =
    first.date === windowStart &&
    latest.date === windowEnd &&
    observedDays === expectedDays;

  const comparable =
    valid.length >= 2 &&
    first.date !== latest.date;

  return {
    firstPrice,
    latestPrice,
    firstDate: first.date,
    latestDate: latest.date,
    low: Math.min(...values),
    high: Math.max(...values),

    change: comparable
      ? round(
          latestPrice - firstPrice
        )
      : null,

    changePercent: comparable
      ? round(
          (
            (latestPrice -
              firstPrice) /
            firstPrice
          ) * 100
        )
      : null,

    observedDays,
    completeWindow,
  };
}

export function normalizePriceHistoryResponse(
  payload: unknown,
  input: PriceHistoryRequest,
  now = new Date()
): PriceHistoryResult {
  validateRequest(input);

  if (
    !isObject(payload) ||
    !Array.isArray(payload.data)
  ) {
    throw new SoldCompError(
      "INVALID_RESPONSE",
      "Unexpected historical pricing response.",
      502
    );
  }

  if (
    payload.data.length > 500
  ) {
    throw new SoldCompError(
      "INVALID_RESPONSE",
      "Unexpected historical response size.",
      502
    );
  }

  const windowEnd = now
    .toISOString()
    .slice(0, 10);

  const windowStart = shiftDate(
    windowEnd,
    -(HISTORY_DAYS - 1)
  );

  const pointsByDate = new Map<
    string,
    PriceHistoryPoint
  >();

  const currencies = new Set<
    string
  >();

  let missingCurrency = false;

  const isRaw =
    input.selection.listingType ===
    "raw";

  for (const raw of payload.data) {
    if (!isObject(raw)) {
      throw new SoldCompError(
        "INVALID_RESPONSE",
        "Invalid historical pricing record.",
        502
      );
    }

    const rowPrinting = text(
      raw.printing
    );

    if (
      !rowPrinting ||
      normalize(rowPrinting) !==
        normalize(input.printing)
    ) {
      throw new SoldCompError(
        "AMBIGUOUS_PRINTING",
        "Historical pricing does not match the selected printing.",
        502
      );
    }

    if (
      raw.card_id !== undefined &&
      String(raw.card_id) !==
        input.providerId
    ) {
      throw new SoldCompError(
        "INVALID_RESPONSE",
        "Historical pricing belongs to a different card.",
        502
      );
    }

    const date = dateOnly(
      raw.date
    );

    if (!date) {
      throw new SoldCompError(
        "INVALID_RESPONSE",
        "Historical pricing contains an invalid date.",
        502
      );
    }

    if (
      date < windowStart ||
      date > windowEnd
    ) {
      continue;
    }

    if (
      !Object.prototype.hasOwnProperty.call(
        raw,
        "ebay"
      )
    ) {
      throw new SoldCompError(
        "INVALID_RESPONSE",
        "Historical eBay pricing was not included in the response.",
        502
      );
    }

    const point =
      emptyPoint(date);

    point.marketPrice = isRaw
      ? price(raw.market_price)
      : null;

    if (raw.ebay !== null) {
      if (!isObject(raw.ebay)) {
        throw new SoldCompError(
          "INVALID_RESPONSE",
          "Invalid historical eBay data.",
          502
        );
      }

      const ebay = raw.ebay;

      const summary = isRaw
        ? ebay
        : input.selection
              .listingType ===
            "graded"
          ? selectGrade(
              ebay.graded,
              input.selection.grade
            )
          : null;

      point.ebayCoverageDays =
        coverage(
          isRaw
            ? ebay.days
            : ebay.graded_days
        );

      point.ebayAsOf = dateOnly(
        ebay.as_of
      );

      if (summary) {
        point.ebayMedian30d =
          price(
            summary.median_30d
          );

        point.ebaySales30d =
          count(
            summary.sales_30d
          );
      }

      point.partialCoverage =
        point.ebayMedian30d !==
          null &&
        point.ebayCoverageDays !==
          30;
    }

    const hasPrice =
      point.marketPrice !== null ||
      point.ebayMedian30d !== null;

    if (hasPrice) {
      const rowCurrency =
        currencyCode(
          raw.currency
        );

      if (rowCurrency) {
        currencies.add(
          rowCurrency
        );
      } else {
        missingCurrency = true;
      }
    }

    const existing =
      pointsByDate.get(date);

    if (existing) {
      if (
        JSON.stringify(existing) !==
        JSON.stringify(point)
      ) {
        throw new SoldCompError(
          "INVALID_RESPONSE",
          "Conflicting historical prices were returned for the same date.",
          502
        );
      }

      continue;
    }

    pointsByDate.set(date, point);
  }

  if (currencies.size > 1) {
    throw new SoldCompError(
      "INVALID_RESPONSE",
      "Historical pricing contains mixed currencies.",
      502
    );
  }

  const currency =
    !missingCurrency &&
    currencies.size === 1
      ? Array.from(currencies)[0]
      : null;

  // Missing days remain null.
  // Never interpolate or fabricate
  // historical prices.

  const points: PriceHistoryPoint[] =
    [];

  for (
    let offset = 0;
    offset < HISTORY_DAYS;
    offset++
  ) {
    const date = shiftDate(
      windowStart,
      offset
    );

    points.push(
      pointsByDate.get(date) ??
        emptyPoint(date)
    );
  }

  return {
    provider: "tcgapi",
    providerId: input.providerId,
    printing: input.printing,
    selection: {
      ...input.selection,
    },
    currency,
    range: "month",
    windowDays: HISTORY_DAYS,
    windowStart,
    windowEnd,
    points,

    statistics: {
      market:
        calculateHistoryStatistics(
          points,
          "marketPrice",
          windowStart,
          windowEnd
        ),

      ebay:
        calculateHistoryStatistics(
          points,
          "ebayMedian30d",
          windowStart,
          windowEnd
        ),
    },

    fetchedAt: now.toISOString(),
    fromCache: false,
    providerReported: true,
  };
}

type HistoryEvidence = Omit<PriceHistoryResult, "fetchedAt" | "fromCache">;

function readHistoryEvidence(value: unknown, input: PriceHistoryRequest, windowEnd: string): HistoryEvidence {
  const invalid = () => new SoldCompError("INVALID_RESPONSE", "Invalid protected historical pricing evidence.", 502);
  if (!isObject(value) || value.provider !== "tcgapi" || value.providerId !== input.providerId ||
      value.printing !== input.printing || !isDeepStrictEqual(value.selection, input.selection) ||
      value.providerReported !== true || value.range !== "month" || value.windowDays !== HISTORY_DAYS ||
      value.windowEnd !== windowEnd || value.windowStart !== shiftDate(windowEnd, -(HISTORY_DAYS - 1)) ||
      !Array.isArray(value.points) || value.points.length !== HISTORY_DAYS ||
      (value.currency !== null && currencyCode(value.currency) !== value.currency)) throw invalid();
  const raw = input.selection.listingType === "raw";
  const rows = value.points.map((point, i) => {
    if (!isObject(point) || point.date !== shiftDate(windowEnd, i - HISTORY_DAYS + 1)) throw invalid();
    const summary = { median_30d: point.ebayMedian30d, sales_30d: point.ebaySales30d };
    return { card_id: input.providerId, printing: input.printing, date: point.date,
      currency: value.currency, market_price: point.marketPrice,
      ebay: { ...(raw ? summary : {}), days: raw ? point.ebayCoverageDays : null,
        graded_days: raw ? null : point.ebayCoverageDays, as_of: point.ebayAsOf,
        graded: input.selection.listingType === "graded" ? { [input.selection.grade]: summary } : {} } };
  });
  let normalized: PriceHistoryResult;
  try { normalized = normalizePriceHistoryResponse({ data: rows }, input, new Date(`${windowEnd}T00:00:00Z`)); }
  catch { throw invalid(); }
  const { fetchedAt: _fetchedAt, fromCache: _fromCache, ...evidence } = normalized;
  if (!isDeepStrictEqual(evidence, value)) throw invalid();
  return evidence;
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
        case 402: return new SoldCompError("PAYMENT_REQUIRED", "Historical pricing requires an eligible provider subscription.", 402);
        case 403: return new SoldCompError("TIER_REQUIRED", "The provider has denied historical pricing access.", 403);
        case 404: return new SoldCompError("NOT_FOUND", "Historical pricing is unavailable for this card.", 404);
        case undefined: return new SoldCompError("CONNECTION_FAILED", failure.message, 503);
        default: return new SoldCompError("UPSTREAM_ERROR", "The historical pricing provider returned an error.", 502);
      }
    default: return new SoldCompError("UPSTREAM_ERROR", failure.message, 503);
  }
}

const historyService = new UniversalProviderService({ timeoutMs: REQUEST_TIMEOUT_MS });

export async function getTcgapiPriceHistory(input: PriceHistoryRequest): Promise<PriceHistoryResult> {
  validateRequest(input);
  const apiKey = requireApiKey();
  if (!/^[\x21-\x7e]+$/.test(apiKey) || /[\u0000-\u001f\u007f]/.test(process.env.TCG_API_KEY ?? "")) {
    throw new SoldCompError("MISSING_API_KEY", "Pricing provider credentials are not configured correctly.", 503);
  }
  const request: PriceHistoryRequest = { providerId: input.providerId, printing: input.printing.trim(),
    selection: input.selection.listingType === "graded" ? { listingType: "graded", grade: input.selection.grade.trim() } : { listingType: "raw" } };
  // Partition by UTC request day; never shift cached points into a new window.
  const now = new Date();
  const windowEnd = now.toISOString().slice(0, 10);
  const parameters = { providerId: request.providerId, printing: request.printing,
    listingType: request.selection.listingType, grade: request.selection.listingType === "graded" ? request.selection.grade : null,
    windowEnd };
  const identity = buildProviderCacheKey({ provider: TCGAPI_PROVIDER, resourceType: TCGAPI_RESOURCES.priceHistory, parameters });
  let ambiguousPrinting = false;
  const result = await historyService.execute({ ...identity, requestParameters: parameters,
    providerProductId: request.providerId, allowStale: false }, async context => {
      const response = await executeTcgapiTransport(context);
      let normalized: PriceHistoryResult;
      try { normalized = normalizePriceHistoryResponse(response.payload, request, now); }
      catch (error) {
        ambiguousPrinting = error instanceof SoldCompError && error.code === "AMBIGUOUS_PRINTING";
        throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
      }
      const { fetchedAt: _fetchedAt, fromCache: _fromCache, ...evidence } = normalized;
      const payload = snapshotProviderPayload(evidence);
      readHistoryEvidence(payload, request, windowEnd);
      return { payload, responseStatus: response.responseStatus, providerProductId: request.providerId,
        ...(response.cooldown ? { cooldown: response.cooldown } : {}) };
    });
  if (!result.ok) {
    if (ambiguousPrinting && result.code === "INVALID_PROVIDER_RESPONSE") {
      throw new SoldCompError("AMBIGUOUS_PRINTING", "Historical pricing does not match the selected printing.", 502);
    }
    throw mapServiceFailure(result);
  }
  return { ...readHistoryEvidence(result.payload, request, windowEnd), fetchedAt: result.fetchedAt,
    fromCache: result.source !== "provider-live" };
}

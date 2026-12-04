
import "server-only";

import { isDeepStrictEqual } from "node:util";
import { buildProviderCacheKey, snapshotProviderPayload } from "./providers/cache-key";
import { ProviderServiceError } from "./providers/errors";
import { UniversalProviderService } from "./providers/service";
import { executeTcgapiTransport, TCGAPI_PROVIDER, TCGAPI_RESOURCES } from "./providers/tcgapi-transport";
import type { ProviderServiceFailure } from "./providers/types";

/**
 * MintRadar — Shared TCG API Provider
 *
 * Server-side catalog search and market evidence.
 *
 * No catalog or inventory writes. Protected provider cache/control RPCs only.
 * No automatic identity or artwork approvals.
 * No image recognition or scan-credit consumption.
 *
 * Development access is permitted locally.
 * Hosted access requires explicit commercial enablement.
 */

const REQUEST_TIMEOUT_MS = 12000;
const MAX_PAGE_SIZE = 50;

export const TCGAPI_GAMES = {
  pokemon: "pokemon",
  pokemonJapan: "pokemon-japan",
  onePiece: "one-piece-card-game",
  magic: "magic",
  yugioh: "yugioh",
  digimon: "digimon-card-game",
  fleshAndBlood: "flesh-and-blood-tcg",
  weissSchwarz: "weiss-schwarz",
  starWarsUnlimited: "star-wars-unlimited",
  riftbound: "riftbound-league-of-legends-trading-card-game",
  gundam: "gundam-card-game",
} as const;

export type TcgapiErrorCode =
  | "DISABLED"
  | "MISSING_API_KEY"
  | "INVALID_REQUEST"
  | "RATE_LIMITED"
  | "PAYMENT_REQUIRED"
  | "UPSTREAM_ERROR"
  | "INVALID_RESPONSE"
  | "CONNECTION_FAILED";

export class TcgapiProviderError extends Error {
  readonly code: TcgapiErrorCode;
  readonly status: number;
  readonly retryAt: number | null;

  constructor(
    code: TcgapiErrorCode,
    message: string,
    status = 502,
    retryAt: number | null = null
  ) {
    super(message);
    this.name = "TcgapiProviderError";
    this.code = code;
    this.status = status;
    this.retryAt = retryAt;
  }
}

export type TcgapiMarketEvidence = {
  provider: "tcgapi";
  marketPrice: number | null;
  lowPrice: number | null;
  medianPrice: number | null;
  lowestWithShipping: number | null;
  totalListings: number | null;
  marketPriceAsOf: string | null;
  priceUpdatedAt: string | null;
  noMarketPriceSince: string | null;
  currency: null;
  priceVerified: false;
};

export type TcgapiCardCandidate = {
  provider: "tcgapi";
  providerId: string;
  tcgplayerId: string | null;
  providerSetId: string | null;
  name: string;
  game: string;
  setName: string | null;
  collectorNumber: string | null;
  numberStatus: "numbered" | "recognized-unnumbered";
  rarity: string | null;
  printing: string | null;
  variant: string | null;
  productType: "Cards";
  language: null;
  providerLanguage: string | null;
  imageCandidate: string | null;
  productUrl: string | null;
  market: TcgapiMarketEvidence;
  identityApproved: false;
  artworkApproved: false;
  rightsCleared: false;
};

export type TcgapiSearchOptions = {
  query: string;
  game: string;
  page?: number;
  pageSize?: number;
};

export type TcgapiRateLimit = {
  dailyLimit: number | null;
  dailyRemaining: number | null;
  dailyReset: string | null;
};

export type TcgapiSearchResult = {
  provider: "tcgapi";
  query: string;
  game: string;
  page: number;
  pageSize: number;
  providerTotal: number;
  providerRecordCount: number;
  hasMore: boolean;
  candidates: TcgapiCardCandidate[];
  excludedProducts: number;
  reviewItems: number;
  reviewReasons: string[];
  fetchedAt: string;
  fromCache: boolean;
  rateLimit: TcgapiRateLimit | null;
};

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : null;
}

function providerId(value: unknown): string | null {
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  ) {
    return String(value);
  }

  if (
    typeof value === "string" &&
    /^[1-9]\d{0,15}$/.test(value.trim())
  ) {
    return value.trim();
  }

  return null;
}

function price(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0
    ? value
    : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : null;
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function safeImage(value: unknown): string | null {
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

    if (
      ![
        "product-images.tcgplayer.com",
        "tcgplayer-cdn.tcgplayer.com",
      ].includes(url.hostname)
    ) {
      return null;
    }

    return url.href;
  } catch {
    return null;
  }
}

function detectVariant(name: string): string | null {
  const value = normalize(name);

  if (value.includes("manga")) return "Manga";
  if (value.includes("pirate foil")) return "Pirate Foil";
  if (value.includes("alternate art")) return "Alternate Art";
  if (value.includes("parallel")) return "Parallel";
  if (value.includes("reprint")) return "Reprint";

  if (
    /\bsp\b/.test(value) ||
    value.includes("special version")
  ) {
    return "SP";
  }

  return null;
}

/**
 * Commercial enablement is deliberately explicit.
 * Setting the flag does not itself establish licensing.
 */
export function getTcgapiProviderStatus() {
  const enabled =
    process.env.TCGAPI_PROVIDER_ENABLED === "true";

  const development =
    process.env.NODE_ENV === "development";

  const commercialEnabled =
    process.env.TCGAPI_COMMERCIAL_ENABLED === "true";

  const hasApiKey = Boolean(
    process.env.TCG_API_KEY?.trim()
  );

  return {
    enabled,
    development,
    commercialEnabled,
    hasApiKey,
    available:
      enabled &&
      hasApiKey &&
      (development || commercialEnabled),
  };
}

function requireApiKey(): string {
  const status = getTcgapiProviderStatus();

  if (
    !status.enabled ||
    (!status.development && !status.commercialEnabled)
  ) {
    throw new TcgapiProviderError(
      "DISABLED",
      "TCG API provider is not enabled for this environment.",
      403
    );
  }

  const key = process.env.TCG_API_KEY?.trim();

  if (!key) {
    throw new TcgapiProviderError(
      "MISSING_API_KEY",
      "TCG API key is not configured.",
      503
    );
  }

  return key;
}

function parseRateLimit(
  value: unknown
): TcgapiRateLimit | null {
  if (!isObject(value)) return null;

  return {
    dailyLimit: count(value.daily_limit),
    dailyRemaining: count(value.daily_remaining),
    dailyReset: text(value.daily_reset),
  };
}

function parseMarket(
  raw: Record<string, unknown>
): TcgapiMarketEvidence {
  return {
    provider: "tcgapi",
    marketPrice: price(raw.market_price),
    lowPrice: price(raw.low_price),
    medianPrice: price(raw.median_price),
    lowestWithShipping: price(raw.lowest_with_shipping),
    totalListings: count(raw.total_listings),
    marketPriceAsOf: text(raw.market_price_as_of),
    priceUpdatedAt: text(raw.price_updated_at),
    noMarketPriceSince: text(raw.no_market_price_since),
    currency: null,
    priceVerified: false,
  };
}

type ParseResult =
  | { candidate: TcgapiCardCandidate }
  | { excluded: true }
  | { reason: string };

function parseCandidate(
  raw: unknown,
  requestedGame: string
): ParseResult {
  if (!isObject(raw)) {
    return { reason: "Malformed provider record" };
  }

  const productType = normalize(
    text(raw.product_type) ?? ""
  );

  if (productType === "sealed products") {
    return { excluded: true };
  }

  if (productType !== "cards") {
    return { reason: "Unsupported product type" };
  }

  const id = providerId(raw.id);
  const tcgplayerId = providerId(raw.tcgplayer_id);
  const name = text(raw.name);
  const game = normalize(text(raw.game_slug) ?? "");
  const collectorNumber = text(raw.number);
  const rarity = text(raw.rarity);
  const setName = text(raw.set_name);

  if (!id || !name) {
    return { reason: "Missing provider identity" };
  }

  if (game !== requestedGame) {
    return { reason: "Provider game mismatch" };
  }

  if (!setName) {
    return { reason: "Missing set association" };
  }

  const recognizedUnnumbered =
    !collectorNumber &&
    game === "one-piece-card-game" &&
    /^DON!!\s+Card(?:\s|$)/i.test(name) &&
    normalize(rarity ?? "") === "don!!" &&
    tcgplayerId !== null;

  if (!collectorNumber && !recognizedUnnumbered) {
    return {
      reason: "Unrecognized card without collector number",
    };
  }

  return {
    candidate: {
      provider: "tcgapi",
      providerId: id,
      tcgplayerId,
      providerSetId: providerId(raw.set_id),
      name,
      game,
      setName,
      collectorNumber,
      numberStatus: collectorNumber
        ? "numbered"
        : "recognized-unnumbered",
      rarity,
      printing: text(raw.printing),
      variant: detectVariant(name),
      productType: "Cards",
      language: null,
      providerLanguage: text(raw.language),
      imageCandidate: safeImage(raw.image_url),
      productUrl: tcgplayerId
        ? `https://www.tcgplayer.com/product/${tcgplayerId}`
        : null,
      market: parseMarket(raw),
      identityApproved: false,
      artworkApproved: false,
      rightsCleared: false,
    },
  };
}

function validateOptions(options: TcgapiSearchOptions) {
  const query = options.query?.trim() ?? "";
  const game = normalize(options.game ?? "");
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 20;

  if (query.length < 2 || query.length > 150) {
    throw new TcgapiProviderError(
      "INVALID_REQUEST",
      "Search query must contain 2–150 characters.",
      400
    );
  }

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(game)) {
    throw new TcgapiProviderError(
      "INVALID_REQUEST",
      "A valid game slug is required.",
      400
    );
  }

  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 100
  ) {
    throw new TcgapiProviderError(
      "INVALID_REQUEST",
      "Invalid search page.",
      400
    );
  }

  if (
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_PAGE_SIZE
  ) {
    throw new TcgapiProviderError(
      "INVALID_REQUEST",
      "Invalid search page size.",
      400
    );
  }

  return { query, game, page, pageSize };
}

type SearchParameters = ReturnType<typeof validateOptions>;
type SearchEvidence = Omit<TcgapiSearchResult, "fetchedAt" | "fromCache">;

function normalizeSearchResponse(payload: unknown, parameters: SearchParameters): SearchEvidence {
  const { query, game, page, pageSize } = parameters;
  if (!isObject(payload)) throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
    if (
      !Array.isArray(payload.data) ||
      !isObject(payload.meta)
    ) {
      throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
    }

    const meta = payload.meta;
    const total = count(meta.total);
    const returnedPage = count(
      meta.page ?? meta.current_page
    );

    if (
      total === null ||
      returnedPage !== page ||
      typeof meta.has_more !== "boolean" ||
      payload.data.length > pageSize ||
      payload.data.length > total ||
      (payload.data.length === 0 && meta.has_more)
    ) {
      throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
    }

    const candidates: TcgapiCardCandidate[] = [];
    const reviewReasons: string[] = [];
    const seen = new Set<string>();

    let excludedProducts = 0;

    for (const raw of payload.data) {
      const parsed = parseCandidate(raw, game);

      if ("excluded" in parsed) {
        excludedProducts++;
        continue;
      }

      if ("reason" in parsed) {
        reviewReasons.push(parsed.reason);
        continue;
      }

      const candidate = parsed.candidate;

      if (seen.has(candidate.providerId)) {
        reviewReasons.push(
          `Duplicate provider ID: ${candidate.providerId}`
        );
        continue;
      }

      seen.add(candidate.providerId);
      candidates.push(candidate);
    }

    return {
      provider: "tcgapi",
      query,
      game,
      page,
      pageSize,
      providerTotal: total,
      providerRecordCount: payload.data.length,
      hasMore: meta.has_more,
      candidates,
      excludedProducts,
      reviewItems: reviewReasons.length,
      reviewReasons,
      rateLimit: parseRateLimit(payload.rate_limit),
    };

 }

// Revalidate normalized evidence on every read, including cached responses.
function readSearchEvidence(value: unknown, parameters: SearchParameters): SearchEvidence {
  const invalid = () => new TcgapiProviderError("INVALID_RESPONSE", "Invalid protected catalog evidence.");
  if (!isObject(value) || value.provider !== "tcgapi" ||
      value.query !== parameters.query || value.game !== parameters.game ||
      value.page !== parameters.page || value.pageSize !== parameters.pageSize ||
      !Array.isArray(value.candidates) || !Array.isArray(value.reviewReasons) ||
      typeof value.hasMore !== "boolean") throw invalid();
  const total = count(value.providerTotal);
  const records = count(value.providerRecordCount);
  const excluded = count(value.excludedProducts);
  const reviews = count(value.reviewItems);
  if (total === null || records === null || excluded === null || reviews === null ||
      records > total || records > parameters.pageSize ||
      (records === 0 && value.hasMore) || reviews !== value.reviewReasons.length ||
      records !== value.candidates.length + excluded + reviews ||
      !value.reviewReasons.every(reason => typeof reason === "string")) throw invalid();
  const candidates: TcgapiCardCandidate[] = [];
  const seen = new Set<string>();
  for (const item of value.candidates) {
    if (!isObject(item) || !isObject(item.market)) throw invalid();
    const market = item.market;
    const parsed = parseCandidate({
      id: item.providerId, tcgplayer_id: item.tcgplayerId, set_id: item.providerSetId,
      name: item.name, game_slug: item.game, set_name: item.setName,
      number: item.collectorNumber, rarity: item.rarity, printing: item.printing,
      language: item.providerLanguage, image_url: item.imageCandidate,
      product_type: item.productType, market_price: market.marketPrice,
      low_price: market.lowPrice, median_price: market.medianPrice,
      lowest_with_shipping: market.lowestWithShipping, total_listings: market.totalListings,
      market_price_as_of: market.marketPriceAsOf, price_updated_at: market.priceUpdatedAt,
      no_market_price_since: market.noMarketPriceSince,
    }, parameters.game);
    if (!("candidate" in parsed) || !isDeepStrictEqual(parsed.candidate, item) ||
        seen.has(parsed.candidate.providerId)) throw invalid();
    seen.add(parsed.candidate.providerId);
    candidates.push(parsed.candidate);
  }
  const rateLimit = value.rateLimit === null ? null : isObject(value.rateLimit)
    ? parseRateLimit({daily_limit: value.rateLimit.dailyLimit, daily_remaining: value.rateLimit.dailyRemaining, daily_reset: value.rateLimit.dailyReset}) : null;
  if (!isDeepStrictEqual(rateLimit, value.rateLimit)) throw invalid();
  return { provider: "tcgapi", ...parameters, providerTotal: total,
    providerRecordCount: records, hasMore: value.hasMore, candidates,
    excludedProducts: excluded, reviewItems: reviews,
    reviewReasons: value.reviewReasons as string[], rateLimit };
}

function mapServiceFailure(failure: ProviderServiceFailure): TcgapiProviderError {
  const retryAt = failure.retryAt ? Date.parse(failure.retryAt) : NaN;
  switch (failure.code) {
    case "INVALID_REQUEST": return new TcgapiProviderError("INVALID_REQUEST", failure.message, 400);
    case "INVALID_PROVIDER_RESPONSE": return new TcgapiProviderError("INVALID_RESPONSE", failure.message);
    case "POLICY_MISSING":
    case "PROVIDER_DISABLED":
    case "LICENSING_NOT_VERIFIED":
    case "REQUEST_NOT_AUTHORIZED":
    case "POLICY_CHANGED": return new TcgapiProviderError("DISABLED", failure.message, 403);
    case "RATE_LIMITED":
    case "QUOTA_DENIED": return new TcgapiProviderError("RATE_LIMITED", failure.message, 429, Number.isFinite(retryAt) ? retryAt : null);
    case "PROVIDER_TIMEOUT": return new TcgapiProviderError("CONNECTION_FAILED", failure.message);
    case "PROVIDER_REQUEST_FAILED":
      if (failure.upstreamStatus === 402) return new TcgapiProviderError("PAYMENT_REQUIRED", "The current TCG API plan does not include this request.", 402);
      return new TcgapiProviderError(failure.upstreamStatus === undefined ? "CONNECTION_FAILED" : "UPSTREAM_ERROR", failure.upstreamStatus === undefined ? failure.message : `TCG API returned HTTP ${failure.upstreamStatus}.`);
    default: return new TcgapiProviderError("UPSTREAM_ERROR", failure.message, 503);
  }
}

const catalogProviderService = new UniversalProviderService({ timeoutMs: REQUEST_TIMEOUT_MS });

export async function searchTcgapi(options: TcgapiSearchOptions): Promise<TcgapiSearchResult> {
  const key = requireApiKey();
  if (!/^[\x21-\x7e]+$/.test(key) || /[\u0000-\u001f\u007f]/.test(process.env.TCG_API_KEY ?? "")) {
    throw new TcgapiProviderError("MISSING_API_KEY", "TCG API key is not configured correctly.", 503);
  }
  const parameters = validateOptions(options);
  if (/[\u0000-\u001f\u007f]/.test(parameters.query) || parameters.game.length > 80) {
    throw new TcgapiProviderError("INVALID_REQUEST", "Invalid search parameters.", 400);
  }
  const identity = buildProviderCacheKey({provider: TCGAPI_PROVIDER,
    resourceType: TCGAPI_RESOURCES.catalogSearch, parameters});
  const result = await catalogProviderService.execute({ ...identity,
    requestParameters: parameters, allowStale: false }, async context => {
      const response = await executeTcgapiTransport(context);
      const evidence = normalizeSearchResponse(response.payload, parameters);
      return { payload: snapshotProviderPayload(evidence), responseStatus: response.responseStatus,
        ...(response.cooldown ? { cooldown: response.cooldown } : {}) };
    });
  if (!result.ok) throw mapServiceFailure(result);
  return { ...readSearchEvidence(result.payload, parameters), fetchedAt: result.fetchedAt,
    fromCache: result.source !== "provider-live" };
}

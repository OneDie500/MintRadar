import "server-only";

import {
  PROVIDER_JSON_LIMITS,
  snapshotProviderPayload,
} from "./cache-key";

import { ProviderServiceError } from "./errors";

import type {
  JsonValue,
  ProviderAdapterContext,
  ProviderCooldownSignal,
} from "./types";

/**
 * MintRadar — Shared TCG API Transport
 *
 * One upstream HTTP request per invocation.
 *
 * Authorization, leases, quotas, persistent caching,
 * and shared cooldowns belong to UniversalProviderService.
 *
 * No independent caching.
 * No automatic retries.
 * No automatic pagination.
 * No redirects.
 */

const API_BASE = "https://api.tcgapi.dev/v1";
const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000;
const MAX_COOLDOWN_SECONDS = 2147483647;

export const TCGAPI_PROVIDER = "tcgapi";

export const TCGAPI_RESOURCES = Object.freeze({
  catalogSearch: "catalog_search",
  soldComps: "sold_comps",
  priceHistory: "price_history",
  marketPrices: "market_prices",
  tcgplayerResolution: "tcgplayer_resolution",
  cardIdentification: "card_identification",
} as const);

export type TcgapiResourceType =
  (typeof TCGAPI_RESOURCES)[keyof typeof TCGAPI_RESOURCES];

export type TcgapiTransportResponse = {
  payload: JsonValue;
  responseStatus: number;
  cooldown?: ProviderCooldownSignal;
};

type JsonRecord = Record<string, unknown>;

function isObject(value: unknown): value is JsonRecord {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function invalidRequest(): never {
  throw new ProviderServiceError("INVALID_REQUEST");
}

function invalidResponse(): never {
  throw new ProviderServiceError(
    "INVALID_PROVIDER_RESPONSE"
  );
}

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ProviderServiceError("PROVIDER_TIMEOUT");
  }
}

function requiredText(
  value: unknown,
  maxLength: number
): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    invalidRequest();
  }

  return value.trim();
}

function requiredInteger(
  value: unknown,
  minimum: number,
  maximum: number
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    invalidRequest();
  }

  return value;
}

function requireProductId(
  context: ProviderAdapterContext
): string {
  const id = context.request.providerProductId;

  if (
    typeof id !== "string" ||
    !/^[1-9]\d{0,15}$/.test(id) ||
    context.request.requestParameters?.providerId !== id
  ) {
    invalidRequest();
  }

  return id;
}

function requireApiKey(
  resource: TcgapiResourceType
): string {
  if (process.env.TCGAPI_PROVIDER_ENABLED !== "true") {
    throw new ProviderServiceError("PROVIDER_DISABLED");
  }

  const commercialEnabled =
    process.env.TCGAPI_COMMERCIAL_ENABLED === "true";

  if (resource === TCGAPI_RESOURCES.catalogSearch ||
      resource === TCGAPI_RESOURCES.tcgplayerResolution) {
    if (
      process.env.NODE_ENV !== "development" &&
      !commercialEnabled
    ) {
      throw new ProviderServiceError(
        "REQUEST_NOT_AUTHORIZED"
      );
    }
  } else {
    if (!commercialEnabled) {
      throw new ProviderServiceError(
        "REQUEST_NOT_AUTHORIZED"
      );
    }

    if (
      resource === TCGAPI_RESOURCES.soldComps &&
      process.env.TCGAPI_SOLD_COMPS_ENABLED !== "true"
    ) {
      throw new ProviderServiceError(
        "PROVIDER_DISABLED"
      );
    }

    if (
      resource === TCGAPI_RESOURCES.priceHistory &&
      process.env.TCGAPI_PRICE_HISTORY_ENABLED !== "true"
    ) {
      throw new ProviderServiceError(
        "PROVIDER_DISABLED"
      );
    }
  }

  if (
    (resource === TCGAPI_RESOURCES.marketPrices ||
      resource === TCGAPI_RESOURCES.tcgplayerResolution) &&
    process.env.TCGAPI_MARKET_PRICES_ENABLED !== "true"
  ) {
    throw new ProviderServiceError("PROVIDER_DISABLED");
  }

  if (resource === TCGAPI_RESOURCES.cardIdentification &&
      process.env.TCGAPI_RECOGNITION_ENABLED !== "true") {
    throw new ProviderServiceError("PROVIDER_DISABLED");
  }

  const configuredKey = process.env.TCG_API_KEY;

  if (
    typeof configuredKey !== "string" ||
    /[\u0000-\u001f\u007f]/.test(configuredKey)
  ) {
    throw new ProviderServiceError(
      "INFRASTRUCTURE_ERROR"
    );
  }

  const key = configuredKey.trim();

  // API credentials must be nonempty printable
  // ASCII without embedded whitespace.
  if (
    !key ||
    !/^[\x21-\x7e]+$/.test(key)
  ) {
    throw new ProviderServiceError(
      "INFRASTRUCTURE_ERROR"
    );
  }

  return key;
}

/**
 * Construct endpoints exclusively from the immutable
 * request parameters supplied by the central service.
 *
 * Arbitrary URLs and arbitrary endpoint paths
 * are deliberately unsupported.
 */
export function buildTcgapiRequestUrl(
  context: ProviderAdapterContext
): URL {
  const request = context.request;
  const parameters = request.requestParameters;

  if (
    request.provider !== TCGAPI_PROVIDER ||
    !parameters
  ) {
    invalidRequest();
  }

  switch (request.resourceType) {
    case TCGAPI_RESOURCES.catalogSearch: {
      if (request.providerProductId !== undefined) {
        invalidRequest();
      }

      const query = requiredText(parameters.query, 150);
      const game = requiredText(parameters.game, 80);

      const page = requiredInteger(
        parameters.page,
        1,
        100
      );

      const pageSize = requiredInteger(
        parameters.pageSize,
        1,
        50
      );

      if (query.length < 2) {
        invalidRequest();
      }

      const url = new URL(`${API_BASE}/search`);

      url.searchParams.set("q", query);
      url.searchParams.set("game", game);
      url.searchParams.set("type", "Cards");
      url.searchParams.set("page", String(page));
      url.searchParams.set(
        "per_page",
        String(pageSize)
      );

      return url;
    }

    case TCGAPI_RESOURCES.soldComps: {
      const providerId = requireProductId(context);

      requiredText(parameters.printing, 100);
      validateSelection(parameters);

      const url = new URL(
        `${API_BASE}/cards/${providerId}/prices`
      );

      url.searchParams.set(
        "include",
        "ebay_sales"
      );

      return url;
    }

    case TCGAPI_RESOURCES.priceHistory: {
      const providerId = requireProductId(context);

      const printing = requiredText(
        parameters.printing,
        100
      );

      validateSelection(parameters);

      const url = new URL(
        `${API_BASE}/cards/${providerId}/history`
      );

      url.searchParams.set("range", "month");
      url.searchParams.set("printing", printing);
      url.searchParams.set("include", "ebay");

      return url;
    }

    case TCGAPI_RESOURCES.marketPrices: {
      const providerId = requireProductId(context);
      if (Object.keys(parameters).length !== 1) invalidRequest();
      return new URL(`${API_BASE}/cards/${providerId}/prices`);
    }

    case TCGAPI_RESOURCES.tcgplayerResolution: {
      // A TCGplayer ID is not a TCG API product ID.
      if (request.providerProductId !== undefined ||
          Object.keys(parameters).length !== 1) invalidRequest();
      const id = requiredText(parameters.tcgplayerId, 12);
      if (!/^[1-9]\d{0,11}$/.test(id) || parameters.tcgplayerId !== id) {
        invalidRequest();
      }
      return new URL(`${API_BASE}/cards/tcgplayer/${id}`);
    }

    default:
      return invalidRequest();
  }
}

function validateSelection(
  parameters: Readonly<Record<string, unknown>>
): void {
  if (parameters.listingType === "raw") {
    if (
      parameters.grade !== undefined &&
      parameters.grade !== null
    ) {
      invalidRequest();
    }

    return;
  }

  if (parameters.listingType === "graded") {
    requiredText(parameters.grade, 80);
    return;
  }

  invalidRequest();
}

function safeRetryTimestamp(
  timestamp: number
): string {
  const now = Date.now();

  const maximum =
    now + (MAX_COOLDOWN_SECONDS - 60) * 1000;

  if (
    !Number.isFinite(timestamp) ||
    timestamp <= now ||
    timestamp > maximum
  ) {
    return new Date(
      now + DEFAULT_COOLDOWN_MS
    ).toISOString();
  }

  return new Date(timestamp).toISOString();
}

export function parseTcgapiRetryAfter(
  header: string | null
): string {
  if (header && header.trim()) {
    const value = header.trim();

    if (/^\d+$/.test(value)) {
      const seconds = Number(value);

      if (
        Number.isSafeInteger(seconds) &&
        seconds <= MAX_COOLDOWN_SECONDS - 60
      ) {
        return safeRetryTimestamp(
          Date.now() + Math.max(1, seconds) * 1000
        );
      }
    } else {
      const timestamp = Date.parse(value);

      if (Number.isFinite(timestamp)) {
        return safeRetryTimestamp(timestamp);
      }
    }
  }

  return safeRetryTimestamp(
    Date.now() + DEFAULT_COOLDOWN_MS
  );
}

export function detectTcgapiCooldown(
  payload: unknown
): ProviderCooldownSignal | undefined {
  if (!isObject(payload)) {
    return undefined;
  }

  const limit = payload.rate_limit;

  if (
    !isObject(limit) ||
    limit.daily_remaining !== 0
  ) {
    return undefined;
  }

  const reset =
    typeof limit.daily_reset === "string"
      ? Date.parse(limit.daily_reset)
      : NaN;

  return {
    exhausted: true,
    retryAt: safeRetryTimestamp(reset),
  };
}

/**
 * Best-effort cancellation.
 *
 * Never wait indefinitely for an upstream
 * stream cancellation promise to settle.
 */
function discardBody(
  response: Response
): void {
  try {
    const cancellation = response.body?.cancel();

    if (cancellation) {
      void cancellation.catch(() => {
        // Never expose upstream cancellation details.
      });
    }
  } catch {
    // Cancellation is best-effort.
  }
}

function cancelReader(
  reader: ReadableStreamDefaultReader<Uint8Array>
): void {
  try {
    void reader.cancel().catch(() => {
      // Never expose upstream cancellation details.
    });
  } catch {
    // Cancellation is best-effort.
  }
}

/**
 * Read one stream chunk while honoring cancellation.
 *
 * The explicit abort listener also protects against
 * a stream implementation that does not immediately
 * react to the original fetch AbortSignal.
 */
async function readStreamChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  assertNotAborted(signal);

  let onAbort: (() => void) | undefined;

  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      reject(
        new ProviderServiceError("PROVIDER_TIMEOUT")
      );

      cancelReader(reader);
    };

    signal.addEventListener(
      "abort",
      onAbort,
      { once: true }
    );

    if (signal.aborted) {
      onAbort();
    }
  });

  try {
    const result = await Promise.race([
      reader.read(),
      aborted,
    ]);

    assertNotAborted(signal);

    return result;
  } finally {
    if (onAbort) {
      signal.removeEventListener(
        "abort",
        onAbort
      );
    }
  }
}

/**
 * Read a bounded response stream instead of calling
 * response.json() on an unrestricted response body.
 */
async function readBoundedJson(
  response: Response,
  signal: AbortSignal
): Promise<JsonValue> {
  if (signal.aborted) {
    discardBody(response);
    assertNotAborted(signal);
  }

  const maxBytes =
    PROVIDER_JSON_LIMITS.maxPayloadBytes;

  const contentLength =
    response.headers.get("content-length");

  if (
    contentLength !== null &&
    (
      !/^\d+$/.test(contentLength) ||
      Number(contentLength) > maxBytes
    )
  ) {
    discardBody(response);
    return invalidResponse();
  }

  if (!response.body) {
    return invalidResponse();
  }

  const reader = response.body.getReader();

  const decoder = new TextDecoder("utf-8", {
    fatal: true,
  });

  const chunks: string[] = [];

  let bytes = 0;
  let completed = false;

  try {
    while (true) {
      assertNotAborted(signal);

      const result = await readStreamChunk(
        reader,
        signal
      );

      assertNotAborted(signal);

      if (result.done) {
        completed = true;
        break;
      }

      bytes += result.value.byteLength;

      if (bytes > maxBytes) {
        invalidResponse();
      }

      chunks.push(
        decoder.decode(result.value, {
          stream: true,
        })
      );
    }

    chunks.push(decoder.decode());

    assertNotAborted(signal);

    const parsed: unknown = JSON.parse(
      chunks.join("")
    );

    const payload =
      snapshotProviderPayload(parsed);

    assertNotAborted(signal);

    return payload;
  } catch (error) {
    if (signal.aborted) {
      throw new ProviderServiceError(
        "PROVIDER_TIMEOUT"
      );
    }

    if (error instanceof ProviderServiceError) {
      throw error;
    }

    return invalidResponse();
  } finally {
    if (!completed) {
      cancelReader(reader);
    }

    try {
      reader.releaseLock();
    } catch {
      // Cleanup must not replace the original error.
    }
  }
}

/**
 * Preserve safe HTTP classifications for the
 * provider-specific adapter integration.
 *
 * The universal service preserves validated failure statuses
 * without exposing upstream response bodies.
 */
export class TcgapiTransportHttpError
  extends ProviderServiceError {
  declare readonly upstreamStatus: number;

  constructor(status: number) {
    super("PROVIDER_REQUEST_FAILED", {
      upstreamStatus:
        Number.isInteger(status) && status >= 300 && status <= 599
          ? status
          : 502,
    });

    this.name = "TcgapiTransportHttpError";


  }
}

/**
 * Execute exactly one TCG API GET request.
 *
 * Call only inside an authorized ProviderAdapter.
 * This function does not independently authorize
 * a database lease or consume provider quota.
 */
export async function executeTcgapiTransport(
  context: ProviderAdapterContext
): Promise<TcgapiTransportResponse> {
  assertNotAborted(context.signal);

  const url = buildTcgapiRequestUrl(context);

  const key = requireApiKey(
    context.request.resourceType as TcgapiResourceType
  );

  return executeRequest(context, url, key);
}

/** Recognition is POST-only; the image never enters request parameters. */
export async function executeTcgapiRecognitionTransport(
  context: ProviderAdapterContext,
  image: Blob
): Promise<TcgapiTransportResponse> {
  assertNotAborted(context.signal);
  const request = context.request;
  const parameters = request.requestParameters;
  if (request.provider !== TCGAPI_PROVIDER ||
      request.resourceType !== TCGAPI_RESOURCES.cardIdentification ||
      request.providerProductId !== undefined || request.allowStale === true ||
      !parameters || Object.keys(parameters).length !== 1 ||
      typeof parameters.scanId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parameters.scanId)) {
    invalidRequest();
  }
  const key = requireApiKey(TCGAPI_RESOURCES.cardIdentification);
  if (!(image instanceof Blob) || image.size < 1 || image.size > 8 * 1024 * 1024 ||
      !["image/jpeg", "image/png", "image/webp"].includes(image.type)) {
    invalidRequest();
  }
  const bytes = new Uint8Array(await image.slice(0, 12).arrayBuffer());
  assertNotAborted(context.signal);
  const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const png = bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((b,i) => bytes[i] === b);
  const webp = bytes.length >= 12 && [82,73,70,70].every((b,i) => bytes[i] === b) &&
    [87,69,66,80].every((b,i) => bytes[i+8] === b);
  if (!(image.type === "image/jpeg" ? jpeg : image.type === "image/png" ? png : webp)) invalidRequest();
  const form = new FormData();
  form.append("image", image, image.type === "image/jpeg" ? "card.jpg" : image.type === "image/png" ? "card.png" : "card.webp");
  return executeRequest(context, new URL(`${API_BASE}/identify`), key, form);
}

async function executeRequest(
  context: ProviderAdapterContext,
  url: URL,
  key: string,
  form?: FormData
): Promise<TcgapiTransportResponse> {
  let response: Response;

  try {
    assertNotAborted(context.signal);

    response = await fetch(url, {
      method: form ? "POST" : "GET",
      ...(form ? { body: form } : {}),

      headers: {
        Accept: "application/json",
        "X-API-Key": key,
      },

      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: context.signal,
    });
  } catch {
    if (context.signal.aborted) {
      throw new ProviderServiceError(
        "PROVIDER_TIMEOUT"
      );
    }

    throw new ProviderServiceError(
      "PROVIDER_REQUEST_FAILED"
    );
  }

  if (context.signal.aborted) {
    discardBody(response);

    throw new ProviderServiceError(
      "PROVIDER_TIMEOUT"
    );
  }

  // Defense in depth: reject redirected responses
  // even if a fetch implementation ignores our
  // explicit redirect policy.
  if (
    response.redirected ||
    (response.status >= 300 &&
      response.status <= 399)
  ) {
    discardBody(response);

    throw new TcgapiTransportHttpError(
      response.status
    );
  }

  if (response.status === 429) {
    const retryAt = parseTcgapiRetryAfter(
      response.headers.get("retry-after")
    );

    discardBody(response);

    throw new ProviderServiceError(
      "RATE_LIMITED",
      { retryAt }
    );
  }

  if (!response.ok) {
    const status = response.status;

    discardBody(response);

    throw new TcgapiTransportHttpError(status);
  }

  const payload = await readBoundedJson(
    response,
    context.signal
  );

  assertNotAborted(context.signal);

  if (!isObject(payload)) {
    return invalidResponse();
  }

  const cooldown = detectTcgapiCooldown(payload);

  return {
    payload,
    responseStatus: response.status,
    ...(cooldown ? { cooldown } : {}),
  };
}

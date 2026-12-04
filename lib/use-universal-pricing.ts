
"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import type {
  CompSelection,
  SoldCompResult,
} from "./tcgapi-sold-comps";

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const MAX_CONCURRENT_REQUESTS = 3;
const REQUEST_TIMEOUT_MS = 20000;

export type UniversalPricingRequest = {
  providerId: string;
  printing: string;
  selection: CompSelection;
};

type PricingResponse = {
  ok: boolean;
  code?: string;
  error?: string;
  pricing?: SoldCompResult | null;
  evaluationOnly?: boolean;
};

type CacheEntry = {
  pricing: SoldCompResult;
  expiresAt: number;
};

export type UniversalPricingState = {
  status:
    | "idle"
    | "loading"
    | "ready"
    | "unavailable"
    | "error";
  pricing: SoldCompResult | null;
  error: string | null;
  code: string | null;
};

class PricingClientError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PricingClientError";
    this.code = code;
  }
}

const cache = new Map<string, CacheEntry>();

const inFlight = new Map<
  string,
  Promise<SoldCompResult>
>();

const requestQueue: Array<() => void> = [];

let activeRequests = 0;
let blockedUntil = 0;

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function validText(
  value: unknown,
  maxLength: number
): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function validateRequest(
  request: UniversalPricingRequest
): void {
  if (
    !/^[1-9]\d{0,15}$/.test(request.providerId) ||
    !validText(request.printing, 100)
  ) {
    throw new PricingClientError(
      "INVALID_REQUEST",
      "An exact card ID and printing are required."
    );
  }

  if (request.selection.listingType === "graded") {
    if (!validText(request.selection.grade, 80)) {
      throw new PricingClientError(
        "INVALID_REQUEST",
        "An exact grade is required."
      );
    }
  } else if (
    request.selection.listingType !== "raw"
  ) {
    throw new PricingClientError(
      "INVALID_REQUEST",
      "Invalid listing type."
    );
  }
}

export function universalPricingKey(
  request: UniversalPricingRequest
): string {
  return JSON.stringify([
    request.providerId,
    normalize(request.printing),
    request.selection.listingType,
    request.selection.listingType === "graded"
      ? normalize(request.selection.grade)
      : null,
  ]);
}

function idleState(): UniversalPricingState {
  return {
    status: "idle",
    pricing: null,
    error: null,
    code: null,
  };
}

function clonePricing(
  pricing: SoldCompResult
): SoldCompResult {
  return {
    ...pricing,
    selection: { ...pricing.selection },
    market: { ...pricing.market },
    ebay: { ...pricing.ebay },
    recentSales: pricing.recentSales.map(
      (sale) => ({ ...sale })
    ),
  };
}

export function getCachedUniversalPricing(
  request: UniversalPricingRequest
): SoldCompResult | null {
  const key = universalPricingKey(request);
  const entry = cache.get(key);

  if (!entry) return null;

  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }

  return clonePricing(entry.pricing);
}

function storePricing(
  key: string,
  pricing: SoldCompResult
): void {
  const now = Date.now();

  for (const [entryKey, entry] of cache) {
    if (entry.expiresAt <= now) {
      cache.delete(entryKey);
    }
  }

  cache.delete(key);

  while (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;

    if (oldest === undefined) break;

    cache.delete(oldest);
  }

  cache.set(key, {
    pricing: clonePricing(pricing),
    expiresAt: now + CACHE_TTL_MS,
  });
}

function drainQueue(): void {
  while (
    activeRequests < MAX_CONCURRENT_REQUESTS &&
    requestQueue.length > 0
  ) {
    const next = requestQueue.shift();

    if (!next) break;

    activeRequests++;
    next();
  }
}

function scheduleRequest<T>(
  task: () => Promise<T>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    requestQueue.push(() => {
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          activeRequests--;
          drainQueue();
        });
    });

    drainQueue();
  });
}

function applyRetryAfter(
  response: Response
): void {
  const header = response.headers.get("Retry-After");

  let retryAt = Date.now() + 60000;

  if (header) {
    const seconds = Number(header);

    if (
      Number.isFinite(seconds) &&
      seconds >= 0
    ) {
      retryAt =
        Date.now() + seconds * 1000;
    } else {
      const parsed = Date.parse(header);

      if (Number.isFinite(parsed)) {
        retryAt = parsed;
      }
    }
  }

  blockedUntil = Math.max(
    blockedUntil,
    Date.now() + 1000,
    retryAt
  );
}

function matchesRequest(
  pricing: SoldCompResult,
  request: UniversalPricingRequest
): boolean {
  if (
    !pricing ||
    pricing.provider !== "tcgapi" ||
    pricing.providerId !== request.providerId ||
    typeof pricing.printing !== "string" ||
    normalize(pricing.printing) !==
      normalize(request.printing) ||
    pricing.selection?.listingType !==
      request.selection.listingType ||
    !pricing.market ||
    !pricing.ebay ||
    !Array.isArray(pricing.recentSales) ||
    pricing.recentSales.length > 5 ||
    pricing.providerReported !== true
  ) {
    return false;
  }

  if (
    request.selection.listingType === "graded"
  ) {
    return (
      pricing.selection.listingType === "graded" &&
      typeof pricing.selection.grade === "string" &&
      normalize(pricing.selection.grade) ===
        normalize(request.selection.grade)
    );
  }

  return true;
}

async function fetchPricing(
  request: UniversalPricingRequest
): Promise<SoldCompResult> {
  if (Date.now() < blockedUntil) {
    throw new PricingClientError(
      "RATE_LIMITED",
      "Pricing is temporarily rate limited. Try again later."
    );
  }

  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  try {
    const params = new URLSearchParams({
      providerId: request.providerId,
      printing: request.printing,
      listingType: request.selection.listingType,
    });

    if (
      request.selection.listingType === "graded"
    ) {
      params.set(
        "grade",
        request.selection.grade
      );
    }

    const response = await fetch(
      `/api/pricing/sold-comps?${params.toString()}`,
      {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      }
    );

    if (response.status === 429) {
      applyRetryAfter(response);
    }

    let payload: PricingResponse;

    try {
      payload =
        (await response.json()) as PricingResponse;
    } catch {
      throw new PricingClientError(
        "INVALID_RESPONSE",
        "Pricing returned an invalid response."
      );
    }

    if (!response.ok || !payload?.ok) {
      throw new PricingClientError(
        payload?.code ||
          `HTTP_${response.status}`,
        payload?.error ||
          "Unable to retrieve pricing."
      );
    }

    if (
      !payload.pricing ||
      payload.evaluationOnly !== true ||
      !matchesRequest(payload.pricing, request)
    ) {
      throw new PricingClientError(
        "INVALID_RESPONSE",
        "Pricing identity could not be verified."
      );
    }

    return payload.pricing;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new PricingClientError(
        "TIMEOUT",
        "Pricing request timed out."
      );
    }

    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function loadUniversalPricing(
  request: UniversalPricingRequest,
  options: { force?: boolean } = {}
): Promise<SoldCompResult> {
  validateRequest(request);

  const snapshot: UniversalPricingRequest = {
    providerId: request.providerId,
    printing: request.printing.trim(),
    selection: { ...request.selection },
  };

  const key = universalPricingKey(snapshot);

  const existing = inFlight.get(key);

  if (existing) {
    return clonePricing(await existing);
  }

  if (!options.force) {
    const cached =
      getCachedUniversalPricing(snapshot);

    if (cached) return cached;
  }

  const pending = scheduleRequest(async () => {
    if (!options.force) {
      const cached =
        getCachedUniversalPricing(snapshot);

      if (cached) return cached;
    }

    const pricing = await fetchPricing(snapshot);

    storePricing(key, pricing);

    return pricing;
  });

  inFlight.set(key, pending);

  try {
    return clonePricing(await pending);
  } finally {
    if (inFlight.get(key) === pending) {
      inFlight.delete(key);
    }
  }
}

function isUnavailableCode(
  code: string
): boolean {
  return (
    code === "DISABLED" ||
    code === "SOLD_COMPS_DISABLED" ||
    code === "COMMERCIAL_ACCESS_REQUIRED" ||
    code === "TIER_REQUIRED" ||
    code === "PAYMENT_REQUIRED" ||
    code === "NOT_FOUND" ||
    code === "MISSING_API_KEY"
  );
}

export function useUniversalPricing(
  request: UniversalPricingRequest,
  options: {
    enabled?: boolean;
    autoLoad?: boolean;
  } = {}
) {
  const enabled = options.enabled ?? true;
  const autoLoad = options.autoLoad ?? false;

  const providerId = request.providerId;
  const printing = request.printing;
  const listingType =
    request.selection.listingType;

  const grade =
    request.selection.listingType === "graded"
      ? request.selection.grade
      : null;

  const stableRequest =
    useMemo<UniversalPricingRequest>(
      () => ({
        providerId,
        printing,
        selection:
          listingType === "graded"
            ? {
                listingType: "graded",
                grade: grade ?? "",
              }
            : { listingType: "raw" },
      }),
      [
        providerId,
        printing,
        listingType,
        grade,
      ]
    );

  const key = universalPricingKey(stableRequest);

  const [revision, setRevision] = useState(0);

  const [manualRequest, setManualRequest] =
    useState<{
      key: string;
      revision: number;
      force: boolean;
    } | null>(null);

  const [snapshot, setSnapshot] = useState<{
    key: string;
    revision: number;
    state: UniversalPricingState;
  } | null>(null);

  const manuallyRequested =
    manualRequest?.key === key &&
    manualRequest.revision === revision;

  const force =
    manuallyRequested &&
    manualRequest?.force === true;

  const shouldLoad =
    enabled &&
    (autoLoad || manuallyRequested);

  useEffect(() => {
    let cancelled = false;

    function publish(
      state: UniversalPricingState
    ) {
      if (!cancelled) {
        setSnapshot({
          key,
          revision,
          state,
        });
      }
    }

    if (!enabled) {
      publish(idleState());
      return;
    }

    try {
      validateRequest(stableRequest);
    } catch (error) {
      publish({
        status: "error",
        pricing: null,
        error:
          error instanceof Error
            ? error.message
            : "Invalid pricing request.",
        code: "INVALID_REQUEST",
      });

      return;
    }

    const cached =
      getCachedUniversalPricing(stableRequest);

    if (cached && !force) {
      publish({
        status: "ready",
        pricing: cached,
        error: null,
        code: null,
      });

      return;
    }

    if (!shouldLoad) {
      publish(idleState());
      return;
    }

    publish({
      status: "loading",
      pricing: cached,
      error: null,
      code: null,
    });

    loadUniversalPricing(stableRequest, {
      force,
    })
      .then((pricing) => {
        publish({
          status: "ready",
          pricing,
          error: null,
          code: null,
        });
      })
      .catch((error: unknown) => {
        const code =
          error instanceof PricingClientError
            ? error.code
            : "CONNECTION_FAILED";

        publish({
          status: isUnavailableCode(code)
            ? "unavailable"
            : "error",
          pricing: cached,
          error:
            error instanceof Error
              ? error.message
              : "Unable to retrieve pricing.",
          code,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    key,
    stableRequest,
    enabled,
    shouldLoad,
    force,
    revision,
  ]);

  const load = useCallback(
    (forceRefresh = false) => {
      if (!enabled) return;

      const nextRevision = revision + 1;

      setManualRequest({
        key,
        revision: nextRevision,
        force: forceRefresh,
      });

      setRevision(nextRevision);
    },
    [enabled, key, revision]
  );

  const state =
    enabled &&
    snapshot?.key === key &&
    snapshot.revision === revision
      ? snapshot.state
      : idleState();

  return {
    ...state,
    loading: state.status === "loading",
    load,
    refresh: () => load(true),
  };
}


import "server-only";
import assert from "node:assert/strict";

import {
  getTcgapiPriceHistory,
  type PriceHistoryRequest,
} from "../../lib/tcgapi-price-history";

import {
  SoldCompError,
} from "../../lib/tcgapi-sold-comps";

import {
  UniversalProviderService,
} from "../../lib/providers/service";

import {
  ProviderServiceError,
  providerFailure,
} from "../../lib/providers/errors";

import type {
  JsonValue,
  ProviderServiceResult,
} from "../../lib/providers/types";

const originalExecute =
  UniversalProviderService.prototype.execute;

const originalFetch = globalThis.fetch;
const OriginalDate = globalThis.Date;

const envKeys = [
  "TCGAPI_PROVIDER_ENABLED",
  "TCGAPI_PRICE_HISTORY_ENABLED",
  "TCGAPI_COMMERCIAL_ENABLED",
  "TCG_API_KEY",
] as const;

const originalEnv = envKeys.map(
  key => [key, process.env[key]] as const
);

const BASE_TIME = "2026-12-03T23:59:00Z";
let clock = OriginalDate.parse(BASE_TIME);

class TestDate extends OriginalDate {
  constructor(value?: string | number) {
    super(value === undefined ? clock : value);
  }

  static now(): number {
    return clock;
  }
}

const RAW: PriceHistoryRequest = {
  providerId: "12345",
  printing: "Holofoil",
  selection: { listingType: "raw" },
};

const GRADED: PriceHistoryRequest = {
  ...RAW,
  selection: {
    listingType: "graded",
    grade: "PSA 10",
  },
};

function fixture() {
  return {
    data: [
      {
        card_id: 12345,
        printing: "Holofoil",
        currency: "USD",
        date: "2026-12-01",
        market_price: 200,
        ebay: {
          median_30d: 210,
          sales_30d: 12,
          days: 30,
          graded_days: 30,
          as_of: "2026-12-01",
          graded: {
            "PSA 10": {
              median_30d: 500,
              sales_30d: 4,
            },
            "PSA 9": {
              median_30d: 300,
              sales_30d: 6,
            },
          },
        },
      },
      {
        card_id: 12345,
        printing: "Holofoil",
        currency: "USD",
        date: "2026-12-03",
        market_price: 220,
        ebay: {
          median_30d: 240,
          sales_30d: 15,
          days: 30,
          graded_days: 30,
          as_of: "2026-12-03",
          graded: {
            "PSA 10": {
              median_30d: 550,
              sales_30d: 5,
            },
            "PSA 9": {
              median_30d: 320,
              sales_30d: 7,
            },
          },
        },
      },
    ],
  };
}

let passed = 0;
let failed = 0;
let fetchCalls = 0;
let serviceCalls = 0;
let status = 200;
let body: unknown = fixture();

let cachedPayload: JsonValue | undefined;
let lastPayload: JsonValue | undefined;
let forcedError: ProviderServiceError | undefined;

let lastKey = "";
let lastWindowEnd = "";
let cooldownSeen = false;

function reset() {
  clock = OriginalDate.parse(BASE_TIME);

  process.env.TCGAPI_PROVIDER_ENABLED = "true";
  process.env.TCGAPI_PRICE_HISTORY_ENABLED = "true";
  process.env.TCGAPI_COMMERCIAL_ENABLED = "true";
  process.env.TCG_API_KEY = "fictional-test-key";

  fetchCalls = 0;
  serviceCalls = 0;
  status = 200;
  body = fixture();
  cachedPayload = undefined;
  lastPayload = undefined;
  forcedError = undefined;
  lastKey = "";
  lastWindowEnd = "";
  cooldownSeen = false;
}

globalThis.Date = TestDate as DateConstructor;

globalThis.fetch = async (input, init) => {
  fetchCalls++;

  const url = new URL(
    input instanceof Request
      ? input.url
      : String(input)
  );

  assert.equal(
    url.origin,
    "https://api.tcgapi.dev"
  );

  assert.equal(
    url.pathname,
    "/v1/cards/12345/history"
  );

  assert.equal(
    url.searchParams.get("range"),
    "month"
  );

  assert.equal(
    url.searchParams.get("printing"),
    "Holofoil"
  );

  assert.equal(
    url.searchParams.get("include"),
    "ebay"
  );

  assert.equal(init?.method, "GET");

  assert.equal(
    new Headers(init?.headers).get("X-API-Key"),
    "fictional-test-key"
  );

  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Retry-After": "120",
    },
  });
};

UniversalProviderService.prototype.execute =
  async function (
    request,
    adapter
  ): Promise<ProviderServiceResult> {
    serviceCalls++;

    assert.equal(request.provider, "tcgapi");
    assert.equal(request.resourceType, "price_history");
    assert.equal(request.providerProductId, "12345");
    assert.equal(request.allowStale, false);

    lastKey = request.cacheKey;

    lastWindowEnd = String(
      request.requestParameters?.windowEnd
    );

    assert.equal(
      lastWindowEnd,
      new Date().toISOString().slice(0, 10)
    );

    if (forcedError) {
      return providerFailure(request, forcedError);
    }

    try {
      const fromCache = cachedPayload !== undefined;

      const result = fromCache
        ? {
            payload: cachedPayload!,
            responseStatus: 200,
          }
        : await adapter({
            request,
            signal: new AbortController().signal,
          });

      if ("cooldown" in result) {
        cooldownSeen = Boolean(result.cooldown);
      }

      lastPayload = result.payload;

      return {
        ok: true,
        provider: request.provider,
        resourceType: request.resourceType,
        source: fromCache
          ? "cache-fresh"
          : "provider-live",
        payload: result.payload,
        responseStatus: result.responseStatus,
        providerProductId: "12345",
        providerDataAsOf: null,
        fetchedAt: new Date().toISOString(),
        cacheStored: fromCache,
        refreshRequired: false,
      };
    } catch (error) {
      return providerFailure(request, error);
    }
  };

async function expectError(
  code: string,
  input: PriceHistoryRequest = RAW
) {
  await assert.rejects(
    () => getTcgapiPriceHistory(input),
    (error: unknown) =>
      error instanceof SoldCompError &&
      error.code === code
  );
}

async function test(
  name: string,
  run: () => Promise<void>
) {
  reset();

  try {
    await run();
    passed++;
    console.log(`PASS - ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL - ${name}`, error);
  }
}

function copyEvidence() {
  assert.ok(lastPayload);

  return JSON.parse(
    JSON.stringify(lastPayload)
  );
}

async function main() {
  await test("Raw history through shared transport", async () => {
    const result = await getTcgapiPriceHistory(RAW);

    assert.equal(result.points.length, 30);
    assert.equal(result.windowEnd, "2026-12-03");
    assert.equal(result.windowStart, "2026-11-04");
    assert.equal(result.statistics.market.latestPrice, 220);
    assert.equal(result.statistics.market.changePercent, 10);
    assert.equal(result.statistics.ebay.latestPrice, 240);
    assert.equal(result.fromCache, false);
    assert.equal(fetchCalls, 1);
  });

  await test("Graded history excludes raw market", async () => {
    const result = await getTcgapiPriceHistory(GRADED);

    assert.ok(
      result.points.every(
        point => point.marketPrice === null
      )
    );

    assert.equal(result.statistics.ebay.latestPrice, 550);
    assert.equal(result.statistics.ebay.changePercent, 10);
  });

  await test("Raw and graded cache keys differ", async () => {
    await getTcgapiPriceHistory(RAW);
    const rawKey = lastKey;

    await getTcgapiPriceHistory(GRADED);

    assert.notEqual(rawKey, lastKey);
  });

  await test("Exact grades use separate cache keys", async () => {
    await getTcgapiPriceHistory(GRADED);
    const psa10Key = lastKey;

    const result = await getTcgapiPriceHistory({
      ...RAW,
      selection: {
        listingType: "graded",
        grade: "PSA 9",
      },
    });

    assert.notEqual(psa10Key, lastKey);
    assert.equal(result.statistics.ebay.latestPrice, 320);
  });

  await test("Same-day cache hit avoids transport", async () => {
    const live = await getTcgapiPriceHistory(RAW);

    assert.ok(lastPayload);
    cachedPayload = lastPayload;

    const cached = await getTcgapiPriceHistory(RAW);

    assert.equal(cached.fromCache, true);
    assert.equal(fetchCalls, 1);

    assert.deepEqual(cached, {
      ...live,
      fromCache: true,
    });
  });

  await test("UTC midnight changes cache identity", async () => {
    const first = await getTcgapiPriceHistory(RAW);
    const firstKey = lastKey;

    clock += 120000;

    const second = await getTcgapiPriceHistory(RAW);

    assert.notEqual(firstKey, lastKey);
    assert.equal(first.windowEnd, "2026-12-03");
    assert.equal(second.windowEnd, "2026-12-04");
    assert.equal(second.windowStart, "2026-11-05");
    assert.equal(lastWindowEnd, "2026-12-04");
    assert.equal(fetchCalls, 2);
  });

  await test("Previous-day cached window is rejected", async () => {
    await getTcgapiPriceHistory(RAW);

    cachedPayload = lastPayload;
    clock += 120000;

    await expectError("INVALID_RESPONSE");
    assert.equal(fetchCalls, 1);
  });

  await test("Only normalized evidence reaches cache", async () => {
    await getTcgapiPriceHistory(RAW);

    const stored = copyEvidence();

    assert.equal("data" in stored, false);
    assert.equal("fetchedAt" in stored, false);
    assert.equal("fromCache" in stored, false);
    assert.equal(stored.points.length, 30);
  });

  await test("Tampered historical statistics rejected", async () => {
    await getTcgapiPriceHistory(RAW);

    const altered = copyEvidence();
    altered.statistics.market.latestPrice = 99999;
    cachedPayload = altered;

    await expectError("INVALID_RESPONSE");
  });

  await test("Tampered date ordering rejected", async () => {
    await getTcgapiPriceHistory(RAW);

    const altered = copyEvidence();
    altered.points.reverse();
    cachedPayload = altered;

    await expectError("INVALID_RESPONSE");
  });

  await test("Tampered card identity rejected", async () => {
    await getTcgapiPriceHistory(RAW);

    const altered = copyEvidence();
    altered.providerId = "99999";
    cachedPayload = altered;

    await expectError("INVALID_RESPONSE");
  });

  await test("Tampered printing rejected", async () => {
    await getTcgapiPriceHistory(RAW);

    const altered = copyEvidence();
    altered.printing = "Normal";
    cachedPayload = altered;

    await expectError("INVALID_RESPONSE");
  });

  await test("Tampered grade rejected", async () => {
    await getTcgapiPriceHistory(GRADED);

    const altered = copyEvidence();
    altered.selection.grade = "PSA 9";
    cachedPayload = altered;

    await expectError("INVALID_RESPONSE", GRADED);
  });

  await test("Missing historical dates remain gaps", async () => {
    const result = await getTcgapiPriceHistory(RAW);

    const gap = result.points.find(
      point => point.date === "2026-12-02"
    );

    assert.ok(gap);
    assert.equal(gap.marketPrice, null);
    assert.equal(gap.ebayMedian30d, null);
    assert.equal(result.statistics.market.observedDays, 2);
  });

  await test("Wrong printing preserves ambiguity error", async () => {
    const data = fixture();
    data.data[0].printing = "Normal";
    body = data;

    await expectError("AMBIGUOUS_PRINTING");
    assert.equal(lastPayload, undefined);
  });

  await test("Wrong provider identity fails closed", async () => {
    const data = fixture();
    data.data[0].card_id = 99999;
    body = data;

    await expectError("INVALID_RESPONSE");
    assert.equal(lastPayload, undefined);
  });

  await test("Missing policy blocks transport", async () => {
    forcedError = new ProviderServiceError(
      "POLICY_MISSING"
    );

    await expectError("DISABLED");
    assert.equal(fetchCalls, 0);
  });

  await test("Unverified licensing blocks transport", async () => {
    forcedError = new ProviderServiceError(
      "LICENSING_NOT_VERIFIED"
    );

    await expectError("DISABLED");
    assert.equal(fetchCalls, 0);
  });

  await test("Commercial access checked before cache", async () => {
    await getTcgapiPriceHistory(RAW);
    cachedPayload = lastPayload;

    process.env.TCGAPI_COMMERCIAL_ENABLED = "false";

    await expectError("COMMERCIAL_ACCESS_REQUIRED");

    assert.equal(serviceCalls, 1);
    assert.equal(fetchCalls, 1);
  });

  await test("HTTP 402 subscription error", async () => {
    status = 402;
    await expectError("PAYMENT_REQUIRED");
  });

  await test("HTTP 403 tier error", async () => {
    status = 403;
    await expectError("TIER_REQUIRED");
  });

  await test("HTTP 404 unavailable history", async () => {
    status = 404;
    await expectError("NOT_FOUND");
  });

  await test("HTTP 503 upstream error", async () => {
    status = 503;
    await expectError("UPSTREAM_ERROR");
  });

  await test("HTTP 429 retry timestamp preserved", async () => {
    status = 429;

    await assert.rejects(
      () => getTcgapiPriceHistory(RAW),
      (error: unknown) => {
        assert.ok(error instanceof SoldCompError);
        assert.equal(error.code, "RATE_LIMITED");
        assert.equal(error.status, 429);
        assert.ok(error.retryAt !== null);
        assert.ok(error.retryAt > Date.now());
        return true;
      }
    );
  });

  await test("Successful quota exhaustion signals cooldown", async () => {
    body = {
      ...fixture(),
      rate_limit: {
        daily_remaining: 0,
        daily_reset: new Date(
          Date.now() + 3600000
        ).toISOString(),
      },
    };

    await getTcgapiPriceHistory(RAW);

    assert.equal(cooldownSeen, true);
  });

  await test("Timeout classification preserved", async () => {
    forcedError = new ProviderServiceError(
      "PROVIDER_TIMEOUT"
    );

    await expectError("CONNECTION_FAILED");
    assert.equal(fetchCalls, 0);
  });

  console.log("\n================================");
  console.log("PRICE HISTORY CONNECTION RESULTS");
  console.log("================================");
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log(`TOTAL: ${passed + failed}`);
  console.log("REAL EXTERNAL REQUESTS: 0");
  console.log("REAL SUPABASE REQUESTS: 0");
  console.log("REAL DATABASE WRITES: 0");

  assert.equal(passed + failed, 26);
  assert.equal(failed, 0);
}

void main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
    globalThis.Date = OriginalDate;

    UniversalProviderService.prototype.execute =
      originalExecute;

    for (const [key, value] of originalEnv) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

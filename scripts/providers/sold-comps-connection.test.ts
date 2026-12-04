
import "server-only";
import assert from "node:assert/strict";

import {
  getTcgapiSoldComps,
  SoldCompError,
  type SoldCompRequest,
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

const envKeys = [
  "TCGAPI_PROVIDER_ENABLED",
  "TCGAPI_SOLD_COMPS_ENABLED",
  "TCGAPI_COMMERCIAL_ENABLED",
  "TCG_API_KEY",
] as const;

const originalEnv = envKeys.map(
  key => [key, process.env[key]] as const
);

const FETCHED_AT = new Date().toISOString();

const RAW: SoldCompRequest = {
  providerId: "12345",
  printing: "Holofoil",
  selection: { listingType: "raw" },
};

const GRADED: SoldCompRequest = {
  ...RAW,
  selection: {
    listingType: "graded",
    grade: "PSA 10",
  },
};

function fixture() {
  return {
    data: [{
      card_id: 12345,
      printing: "Holofoil",
      currency: "USD",
      market_price: 200,
      market_price_as_of: "2026-12-01",
      last_updated_at: "2026-12-01",
      ebay: {
        as_of: "2026-12-01",
        days: 30,
        graded_days: 30,
        median_30d: 210,
        sales_30d: 12,
        last_price: 220,
        last_sold: "2026-11-30",
        graded: {
          "PSA 10": {
            median_30d: 500,
            sales_30d: 4,
            last_price: 510,
            last_sold: "2026-11-30",
          },
        },
        sales: [
          {
            title: "Synthetic raw card",
            price: 220,
            sold_date: "2026-11-30",
            url: "https://www.ebay.com/itm/123456789001",
            grade: null,
            condition: "Near Mint",
            best_offer: false,
            list_price: 220,
          },
          {
            title: "Synthetic graded card",
            price: 510,
            sold_date: "2026-11-30",
            url: "https://www.ebay.com/itm/123456789002",
            grade: "PSA 10",
            condition: null,
            best_offer: false,
            list_price: 510,
          },
        ],
      },
    }],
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
let cooldownSeen = false;

function reset() {
  process.env.TCGAPI_PROVIDER_ENABLED = "true";
  process.env.TCGAPI_SOLD_COMPS_ENABLED = "true";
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
  cooldownSeen = false;
}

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
    "/v1/cards/12345/prices"
  );

  assert.equal(
    url.searchParams.get("include"),
    "ebay_sales"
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
    assert.equal(request.resourceType, "sold_comps");
    assert.equal(request.providerProductId, "12345");
    assert.equal(request.allowStale, false);

    lastKey = request.cacheKey;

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
        fetchedAt: FETCHED_AT,
        cacheStored: fromCache,
        refreshRequired: false,
      };
    } catch (error) {
      return providerFailure(request, error);
    }
  };

async function expectError(
  code: string,
  input: SoldCompRequest = RAW
) {
  await assert.rejects(
    () => getTcgapiSoldComps(input),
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

async function main() {
  await test("Raw pricing through shared transport", async () => {
    const result = await getTcgapiSoldComps(RAW);

    assert.equal(result.market.price, 200);
    assert.equal(result.ebay.median30d, 210);
    assert.equal(result.recentSalesAverage, 220);
    assert.equal(result.recentSalesCount, 1);
    assert.equal(result.fromCache, false);
    assert.equal(result.fetchedAt, FETCHED_AT);
    assert.equal(fetchCalls, 1);
  });

  await test("Graded pricing remains isolated", async () => {
    const result = await getTcgapiSoldComps(GRADED);

    assert.equal(result.market.price, null);
    assert.equal(result.ebay.median30d, 500);
    assert.equal(result.recentSalesAverage, 510);
    assert.equal(result.recentSalesCount, 1);
    assert.equal(result.recentSales[0].grade, "PSA 10");
  });

  await test("Raw and graded cache keys differ", async () => {
    await getTcgapiSoldComps(RAW);
    const rawKey = lastKey;

    await getTcgapiSoldComps(GRADED);

    assert.notEqual(rawKey, lastKey);
  });

  await test("Different grades have different cache keys", async () => {
    await getTcgapiSoldComps(GRADED);
    const psa10Key = lastKey;

    await getTcgapiSoldComps({
      ...RAW,
      selection: {
        listingType: "graded",
        grade: "PSA 9",
      },
    });

    assert.notEqual(psa10Key, lastKey);
  });

  await test("Normalized cache hit avoids transport", async () => {
    const live = await getTcgapiSoldComps(RAW);

    assert.ok(lastPayload);
    cachedPayload = lastPayload;

    const cached = await getTcgapiSoldComps(RAW);

    assert.equal(cached.fromCache, true);
    assert.equal(fetchCalls, 1);
    assert.equal(serviceCalls, 2);

    assert.deepEqual(cached, {
      ...live,
      fromCache: true,
    });
  });

  await test("Raw provider payload is not retained", async () => {
    await getTcgapiSoldComps(RAW);

    assert.ok(lastPayload);
    const stored = JSON.parse(
      JSON.stringify(lastPayload)
    );

    assert.equal("data" in stored, false);
    assert.equal("fetchedAt" in stored, false);
    assert.equal("fromCache" in stored, false);
    assert.equal(stored.recentSales.length, 1);
  });

  await test("Tampered cached average rejected", async () => {
    await getTcgapiSoldComps(RAW);

    const altered = JSON.parse(
      JSON.stringify(lastPayload)
    );

    altered.recentSalesAverage = 99999;
    cachedPayload = altered;

    await expectError("INVALID_RESPONSE");
    assert.equal(fetchCalls, 1);
  });

  await test("Tampered cached identity rejected", async () => {
    await getTcgapiSoldComps(RAW);

    const altered = JSON.parse(
      JSON.stringify(lastPayload)
    );

    altered.providerId = "99999";
    cachedPayload = altered;

    await expectError("INVALID_RESPONSE");
  });

  await test("Tampered cached grade rejected", async () => {
    await getTcgapiSoldComps(GRADED);

    const altered = JSON.parse(
      JSON.stringify(lastPayload)
    );

    altered.recentSales[0].grade = "PSA 9";
    cachedPayload = altered;

    await expectError("INVALID_RESPONSE", GRADED);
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
    await getTcgapiSoldComps(RAW);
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

  await test("HTTP 404 card not found", async () => {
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
      () => getTcgapiSoldComps(RAW),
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

    await getTcgapiSoldComps(RAW);

    assert.equal(cooldownSeen, true);
  });

  await test("Timeout classification preserved", async () => {
    forcedError = new ProviderServiceError(
      "PROVIDER_TIMEOUT"
    );

    await expectError("CONNECTION_FAILED");
    assert.equal(fetchCalls, 0);
  });

  console.log("\n==============================");
  console.log("SOLD-COMP CONNECTION RESULTS");
  console.log("==============================");
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log(`TOTAL: ${passed + failed}`);
  console.log("REAL EXTERNAL REQUESTS: 0");
  console.log("REAL SUPABASE REQUESTS: 0");
  console.log("REAL DATABASE WRITES: 0");

  assert.equal(passed + failed, 21);
  assert.equal(failed, 0);
}

void main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;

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

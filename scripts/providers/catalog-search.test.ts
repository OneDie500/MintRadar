
import "server-only";

import assert from "node:assert/strict";

import {
  searchTcgapi,
  TcgapiProviderError,
} from "../../lib/tcgapi-provider";

import {
  UniversalProviderService,
} from "../../lib/providers/service";

import {
  ProviderServiceError,
  providerFailure,
} from "../../lib/providers/errors";

import type {
  ProviderServiceResult,
  JsonValue,
} from "../../lib/providers/types";

const originalExecute =
  UniversalProviderService.prototype.execute;

const originalFetch = globalThis.fetch;

const envKeys = [
  "TCGAPI_PROVIDER_ENABLED",
  "TCGAPI_COMMERCIAL_ENABLED",
  "TCG_API_KEY",
] as const;

const originalEnv = envKeys.map(
  key => [key, process.env[key]] as const
);

const FETCHED_AT = new Date().toISOString();

const OPTIONS = {
  query: "Pikachu",
  game: "pokemon",
  page: 1,
  pageSize: 20,
};

const CARD = {
  id: 12345,
  tcgplayer_id: 54321,
  set_id: 100,
  name: "Pikachu",
  game_slug: "pokemon",
  set_name: "Fictional Test Set",
  number: "025",
  rarity: "Common",
  printing: "Normal",
  product_type: "Cards",
  market_price: 25.5,
  image_url:
    "https://product-images.tcgplayer.com/54321.jpg",
};

function response(
  data: unknown[] = [CARD],
  meta: Record<string, unknown> = {}
) {
  return {
    data,
    meta: {
      total: data.length,
      page: 1,
      has_more: false,
      ...meta,
    },
  };
}

let passed = 0;
let failed = 0;
let fetchCalls = 0;
let serviceCalls = 0;
let upstreamStatus = 200;
let retryAfter: string | null = null;
let upstreamBody: unknown = response();

let cachedPayload: JsonValue | undefined;
let lastPayload: JsonValue | undefined;

let forcedError: ProviderServiceError | undefined;

function reset() {
  process.env.TCGAPI_PROVIDER_ENABLED = "true";
  process.env.TCGAPI_COMMERCIAL_ENABLED = "true";
  process.env.TCG_API_KEY = "fictional-test-key";

  fetchCalls = 0;
  serviceCalls = 0;
  upstreamStatus = 200;
  retryAfter = null;
  upstreamBody = response();

  cachedPayload = undefined;
  lastPayload = undefined;
  forcedError = undefined;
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

  assert.equal(url.pathname, "/v1/search");
  assert.equal(init?.method, "GET");

  const headers = new Headers(init?.headers);

  assert.equal(
    headers.get("X-API-Key"),
    "fictional-test-key"
  );

  const responseHeaders = new Headers({
    "Content-Type": "application/json",
  });

  if (retryAfter !== null) {
    responseHeaders.set(
      "Retry-After",
      retryAfter
    );
  }

  return new Response(
    JSON.stringify(upstreamBody),
    {
      status: upstreamStatus,
      headers: responseHeaders,
    }
  );
};

UniversalProviderService.prototype.execute =
  async function (
    request,
    adapter
  ): Promise<ProviderServiceResult> {
    serviceCalls++;

    assert.equal(request.provider, "tcgapi");
    assert.equal(
      request.resourceType,
      "catalog_search"
    );
    assert.equal(request.allowStale, false);

    if (forcedError) {
      return providerFailure(
        request,
        forcedError
      );
    }

    try {
      const fromCache =
        cachedPayload !== undefined;

      const result = fromCache
        ? {
            payload: cachedPayload!,
            responseStatus: 200,
          }
        : await adapter({
            request,
            signal:
              new AbortController().signal,
          });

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
        providerProductId: null,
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
  run = () => searchTcgapi(OPTIONS)
) {
  await assert.rejects(
    run,
    (error: unknown) =>
      error instanceof TcgapiProviderError &&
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
  await test("Valid catalog candidate", async () => {
    const result = await searchTcgapi(OPTIONS);

    assert.equal(result.candidates.length, 1);
    assert.equal(
      result.candidates[0].providerId,
      "12345"
    );
    assert.equal(
      result.candidates[0].collectorNumber,
      "025"
    );
    assert.equal(result.fromCache, false);
    assert.equal(result.fetchedAt, FETCHED_AT);
    assert.equal(fetchCalls, 1);
    assert.equal(serviceCalls, 1);
  });

  await test("Approval safeguards preserved", async () => {
    const result = await searchTcgapi(OPTIONS);
    const card = result.candidates[0];

    assert.equal(card.identityApproved, false);
    assert.equal(card.artworkApproved, false);
    assert.equal(card.rightsCleared, false);
    assert.equal(card.language, null);
    assert.equal(card.market.priceVerified, false);
    assert.equal(card.market.currency, null);
    assert.equal(card.market.marketPrice, 25.5);
  });

  await test("Pagination preserved", async () => {
    upstreamBody = response([CARD], {
      total: 100,
      page: 2,
      has_more: true,
    });

    const result = await searchTcgapi({
      ...OPTIONS,
      page: 2,
    });

    assert.equal(result.page, 2);
    assert.equal(result.providerTotal, 100);
    assert.equal(result.hasMore, true);
  });

  await test("Duplicate provider IDs excluded", async () => {
    upstreamBody = response([CARD, CARD]);

    const result = await searchTcgapi(OPTIONS);

    assert.equal(result.candidates.length, 1);
    assert.equal(result.reviewItems, 1);
    assert.equal(result.providerRecordCount, 2);
  });

  await test("Sealed products excluded", async () => {
    upstreamBody = response([
      CARD,
      {
        ...CARD,
        id: 12346,
        product_type: "Sealed Products",
      },
    ]);

    const result = await searchTcgapi(OPTIONS);

    assert.equal(result.candidates.length, 1);
    assert.equal(result.excludedProducts, 1);
  });

  await test("Mismatched game rejected", async () => {
    upstreamBody = response([
      {
        ...CARD,
        game_slug: "magic",
      },
    ]);

    const result = await searchTcgapi(OPTIONS);

    assert.equal(result.candidates.length, 0);
    assert.equal(result.reviewItems, 1);
  });

  await test("Missing collector number requires review", async () => {
    upstreamBody = response([
      { ...CARD, number: null },
    ]);

    const result = await searchTcgapi(OPTIONS);

    assert.equal(result.candidates.length, 0);
    assert.equal(result.reviewItems, 1);
  });

  await test("Recognized unnumbered DON card", async () => {
    upstreamBody = response([
      {
        ...CARD,
        name: "DON!! Card",
        game_slug: "one-piece-card-game",
        number: null,
        rarity: "DON!!",
      },
    ]);

    const result = await searchTcgapi({
      ...OPTIONS,
      query: "DON!!",
      game: "one-piece-card-game",
    });

    assert.equal(result.candidates.length, 1);
    assert.equal(
      result.candidates[0].numberStatus,
      "recognized-unnumbered"
    );
  });

  await test("Unsafe image URL removed", async () => {
    upstreamBody = response([
      {
        ...CARD,
        image_url:
          "https://untrusted.example/card.jpg",
      },
    ]);

    const result = await searchTcgapi(OPTIONS);

    assert.equal(
      result.candidates[0].imageCandidate,
      null
    );
  });

  await test("Variant detection preserved", async () => {
    upstreamBody = response([
      {
        ...CARD,
        name: "Pikachu Alternate Art",
      },
    ]);

    const result = await searchTcgapi(OPTIONS);

    assert.equal(
      result.candidates[0].variant,
      "Alternate Art"
    );
  });

  await test("Malformed pagination rejected", async () => {
    upstreamBody = response([CARD], {
      page: 99,
    });

    await expectError("INVALID_RESPONSE");
  });

  await test("Empty result accepted", async () => {
    upstreamBody = response([]);

    const result = await searchTcgapi(OPTIONS);

    assert.equal(result.candidates.length, 0);
    assert.equal(result.providerTotal, 0);
    assert.equal(result.hasMore, false);
  });

  await test("Normalized cache hit avoids transport", async () => {
    const live = await searchTcgapi(OPTIONS);

    assert.ok(lastPayload);
    cachedPayload = lastPayload;

    const cached = await searchTcgapi(OPTIONS);

    assert.equal(cached.fromCache, true);
    assert.equal(fetchCalls, 1);
    assert.equal(serviceCalls, 2);

    assert.deepEqual(
      cached.candidates,
      live.candidates
    );

    assert.equal(
      cached.fetchedAt,
      live.fetchedAt
    );
  });

  await test("Tampered cached approval rejected", async () => {
    await searchTcgapi(OPTIONS);

    assert.ok(lastPayload);

    const tampered = JSON.parse(
      JSON.stringify(lastPayload)
    );

    tampered.candidates[0].identityApproved =
      true;

    cachedPayload = tampered;

    await expectError("INVALID_RESPONSE");

    assert.equal(fetchCalls, 1);
  });

  await test("Mismatched cached query rejected", async () => {
    await searchTcgapi(OPTIONS);

    assert.ok(lastPayload);

    const tampered = JSON.parse(
      JSON.stringify(lastPayload)
    );

    tampered.query = "Charizard";

    cachedPayload = tampered;

    await expectError("INVALID_RESPONSE");
    assert.equal(fetchCalls, 1);
  });

  await test("Disabled provider blocks service", async () => {
    process.env.TCGAPI_PROVIDER_ENABLED =
      "false";

    await expectError("DISABLED");

    assert.equal(serviceCalls, 0);
    assert.equal(fetchCalls, 0);
  });

  await test("Missing API key blocks service", async () => {
    delete process.env.TCG_API_KEY;

    await expectError("MISSING_API_KEY");

    assert.equal(serviceCalls, 0);
    assert.equal(fetchCalls, 0);
  });

  await test("Invalid query blocks service", async () => {
    await expectError(
      "INVALID_REQUEST",
      () =>
        searchTcgapi({
          ...OPTIONS,
          query: "P",
        })
    );

    assert.equal(serviceCalls, 0);
    assert.equal(fetchCalls, 0);
  });

  await test("Missing policy fails closed", async () => {
    forcedError = new ProviderServiceError(
      "POLICY_MISSING"
    );

    await expectError("DISABLED");

    assert.equal(fetchCalls, 0);
  });

  await test("Unverified licensing fails closed", async () => {
    forcedError = new ProviderServiceError(
      "LICENSING_NOT_VERIFIED"
    );

    await expectError("DISABLED");

    assert.equal(fetchCalls, 0);
  });

  await test("HTTP 402 mapping preserved", async () => {
    upstreamStatus = 402;

    await expectError("PAYMENT_REQUIRED");

    assert.equal(fetchCalls, 1);
  });

  await test("HTTP 503 mapping preserved", async () => {
    upstreamStatus = 503;

    await expectError("UPSTREAM_ERROR");

    assert.equal(fetchCalls, 1);
  });

  await test("HTTP 429 retry timestamp preserved", async () => {
    upstreamStatus = 429;
    retryAfter = "120";

    await assert.rejects(
      () => searchTcgapi(OPTIONS),
      (error: unknown) => {
        assert.ok(
          error instanceof TcgapiProviderError
        );

        assert.equal(error.code, "RATE_LIMITED");
        assert.equal(error.status, 429);
        assert.ok(error.retryAt !== null);
        assert.ok(error.retryAt > Date.now());

        return true;
      }
    );

    assert.equal(fetchCalls, 1);
  });

  await test("Timeout classification preserved", async () => {
    forcedError = new ProviderServiceError(
      "PROVIDER_TIMEOUT"
    );

    await expectError("CONNECTION_FAILED");
    assert.equal(fetchCalls, 0);
  });

  console.log("\n==============================");
  console.log("CATALOG SEARCH TEST RESULTS");
  console.log("==============================");
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log(`TOTAL: ${passed + failed}`);
  console.log("REAL EXTERNAL REQUESTS: 0");
  console.log("REAL SUPABASE REQUESTS: 0");
  console.log("REAL DATABASE WRITES: 0");

  assert.equal(passed + failed, 24);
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

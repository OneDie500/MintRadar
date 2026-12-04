
import "server-only";
import assert from "node:assert/strict";

import {
  getMarketRows,
  resolveTcgplayer,
  marketErrorStatus,
} from "../../lib/tcgapi-market";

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
  "TCGAPI_MARKET_PRICES_ENABLED",
  "TCGAPI_COMMERCIAL_ENABLED",
  "TCG_API_KEY",
] as const;

const originalEnv = envKeys.map(
  key => [key, process.env[key]] as const
);

function marketFixture() {
  return {
    data: [
      {
        card_id: 12345,
        printing: "Holofoil",
        market_price: 200,
        low_price: 185,
        market_price_as_of: "2026-12-03",
        last_updated_at: "2026-12-03",
      },
      {
        card_id: 12345,
        printing: "Normal",
        market_price: 100,
        low_price: 90,
        market_price_as_of: "2026-12-03",
        last_updated_at: "2026-12-03",
      },
    ],
  };
}

function resolutionFixture() {
  return {
    data: {
      id: 12345,
      tcgplayer_id: 67890,
      image_url: "https://example.com/card.jpg",
    },
  };
}

let passed = 0;
let failed = 0;
let fetchCalls = 0;
let serviceCalls = 0;
let status = 200;
let body: unknown;
let lastKey = "";
let lastResource = "";
let lastPayload: JsonValue | undefined;
let cachedPayload: JsonValue | undefined;
let forcedError: ProviderServiceError | undefined;
let cooldownSeen = false;
let adapterError: unknown;

function reset() {
  process.env.TCGAPI_PROVIDER_ENABLED = "true";
  process.env.TCGAPI_MARKET_PRICES_ENABLED = "true";
  process.env.TCGAPI_COMMERCIAL_ENABLED = "true";
  process.env.TCG_API_KEY = "fictional-test-key";

  fetchCalls = 0;
  serviceCalls = 0;
  status = 200;
  body = undefined;
  lastKey = "";
  lastResource = "";
  lastPayload = undefined;
  cachedPayload = undefined;
  forcedError = undefined;
  cooldownSeen = false;
  adapterError = undefined;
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

  assert.equal(init?.method, "GET");
  assert.equal(init?.redirect, "error");
  assert.equal(init?.cache, "no-store");

  assert.equal(
    new Headers(init?.headers).get("X-API-Key"),
    "fictional-test-key"
  );

  const isMarket =
    lastResource === "market_prices";

  assert.equal(
    url.pathname,
    isMarket
      ? "/v1/cards/12345/prices"
      : "/v1/cards/tcgplayer/67890"
  );

  assert.equal(url.search, "");

  return new Response(
    JSON.stringify(
      body ??
        (isMarket
          ? marketFixture()
          : resolutionFixture())
    ),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": "120",
      },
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
    assert.equal(request.allowStale, false);

    lastResource = request.resourceType;
    lastKey = request.cacheKey;

    if (lastResource === "market_prices") {
      assert.equal(
        request.providerProductId,
        "12345"
      );

      assert.deepEqual(
        request.requestParameters,
        { providerId: "12345" }
      );
    } else {
      assert.equal(
        lastResource,
        "tcgplayer_resolution"
      );

      assert.equal(
        request.providerProductId,
        undefined
      );

      assert.deepEqual(
        request.requestParameters,
        { tcgplayerId: "67890" }
      );
    }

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

      if ("cooldown" in result) {
        cooldownSeen = Boolean(
          result.cooldown
        );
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
        responseStatus:
          result.responseStatus,
        providerProductId:
          request.providerProductId ?? null,
        providerDataAsOf: null,
        fetchedAt: new Date().toISOString(),
        cacheStored: fromCache,
        refreshRequired: false,
      };
    } catch (error) {
      adapterError = error;

      return providerFailure(
        request,
        error
      );
    }
  };

async function expectError(
  code: string,
  run: () => Promise<unknown> =
    () => getMarketRows("12345")
) {
  await assert.rejects(
    run,
    (error: unknown) =>
      error instanceof ProviderServiceError &&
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
  await test("Market pricing through shared transport", async () => {
    const rows = await getMarketRows("12345");

    assert.equal(rows.length, 2);
    assert.equal(rows[0].card_id, "12345");
    assert.equal(rows[0].printing, "Holofoil");
    assert.equal(rows[0].market_price, 200);
    assert.equal(rows[0].low_price, 185);
    assert.equal(rows[1].market_price, 100);
    assert.equal(fetchCalls, 1);
  });

  await test("Single-object market response accepted", async () => {
    body = {
      data: marketFixture().data[0],
    };

    const rows = await getMarketRows("12345");

    assert.equal(rows.length, 1);
    assert.equal(rows[0].market_price, 200);
  });

  await test("Exact TCGplayer ID resolution", async () => {
    const result = await resolveTcgplayer("67890");

    assert.equal(result.id, "12345");
    assert.equal(result.tcgplayer_id, "67890");
    assert.equal(
      result.image_url,
      "https://example.com/card.jpg"
    );
  });

  await test("Resolution and pricing cache keys differ", async () => {
    await resolveTcgplayer("67890");
    const resolutionKey = lastKey;

    await getMarketRows("12345");

    assert.notEqual(lastKey, resolutionKey);
    assert.equal(fetchCalls, 2);
  });

  await test("Market cache hit avoids transport", async () => {
    const first = await getMarketRows("12345");

    cachedPayload = lastPayload;

    const second = await getMarketRows("12345");

    assert.deepEqual(first, second);
    assert.equal(fetchCalls, 1);
    assert.equal(serviceCalls, 2);
  });

  await test("Resolution cache hit avoids transport", async () => {
    const first = await resolveTcgplayer("67890");

    cachedPayload = lastPayload;

    const second = await resolveTcgplayer("67890");

    assert.deepEqual(first, second);
    assert.equal(fetchCalls, 1);
  });

  await test("Only normalized market evidence retained", async () => {
    const fixture = marketFixture();

    body = {
      data: fixture.data.map(row => ({
        ...row,
        unnecessary_provider_field: "discard",
      })),
    };

    await getMarketRows("12345");

    const stored = copyEvidence();

    assert.ok(Array.isArray(stored));

    assert.equal(
      "unnecessary_provider_field" in stored[0],
      false
    );

    assert.equal("data" in stored, false);
  });

  await test("Wrong market identity rejected", async () => {
    const fixture = marketFixture();

    fixture.data[0].card_id = 99999;
    body = fixture;

    await expectError("INVALID_PROVIDER_RESPONSE");
    assert.equal(lastPayload, undefined);
  });

  await test("Missing market identity rejected", async () => {
    const { card_id, ...row } =
      marketFixture().data[0];

    body = { data: [row] };

    await expectError("INVALID_PROVIDER_RESPONSE");
  });

  await test("Wrong TCGplayer identity rejected", async () => {
    const fixture = resolutionFixture();

    fixture.data.tcgplayer_id = 99999;
    body = fixture;

    await expectError(
      "INVALID_PROVIDER_RESPONSE",
      () => resolveTcgplayer("67890")
    );
  });

  await test("Invalid resolved provider ID rejected", async () => {
    const fixture = resolutionFixture();

    fixture.data.id = 0;
    body = fixture;

    await expectError(
      "INVALID_PROVIDER_RESPONSE",
      () => resolveTcgplayer("67890")
    );
  });

  await test("Negative prices withheld", async () => {
    const fixture = marketFixture();

    fixture.data[0].market_price = -100;
    fixture.data[0].low_price = -50;
    body = fixture;

    const rows = await getMarketRows("12345");

    assert.equal(rows[0].market_price, null);
    assert.equal(rows[0].low_price, null);
  });

  await test("Invalid pricing dates withheld", async () => {
    const fixture = marketFixture();

    fixture.data[0].market_price_as_of = "invalid";
    fixture.data[0].last_updated_at = "invalid";
    body = fixture;

    const rows = await getMarketRows("12345");

    assert.equal(rows[0].market_price_as_of, null);
    assert.equal(rows[0].last_updated_at, null);
  });

  await test("Missing printing rejected", async () => {
    const fixture = marketFixture();

    fixture.data[0].printing = "";
    body = fixture;

    await expectError("INVALID_PROVIDER_RESPONSE");
  });

  await test("Unsafe resolution image omitted", async () => {
    const fixture = resolutionFixture();

    fixture.data.image_url =
      "http://example.com/card.jpg";

    body = fixture;

    const result = await resolveTcgplayer("67890");

    assert.equal(result.image_url, null);
  });

  await test("Tampered cached identity rejected", async () => {
    await getMarketRows("12345");

    const altered = copyEvidence();

    altered[0].card_id = "99999";
    cachedPayload = altered;

    await expectError("INVALID_PROVIDER_RESPONSE");
    assert.equal(fetchCalls, 1);
  });

  await test("Tampered cached price rejected", async () => {
    await getMarketRows("12345");

    const altered = copyEvidence();

    altered[0].market_price = -100;
    cachedPayload = altered;

    await expectError("INVALID_PROVIDER_RESPONSE");
  });

  await test("Unexpected cached fields rejected", async () => {
    await getMarketRows("12345");

    const altered = copyEvidence();

    altered[0].unexpected = true;
    cachedPayload = altered;

    await expectError("INVALID_PROVIDER_RESPONSE");
  });

  await test("Tampered resolution identity rejected", async () => {
    await resolveTcgplayer("67890");

    const altered = copyEvidence();

    altered.tcgplayer_id = "99999";
    cachedPayload = altered;

    await expectError(
      "INVALID_PROVIDER_RESPONSE",
      () => resolveTcgplayer("67890")
    );
  });

  await test("Invalid product ID blocked before service", async () => {
    await expectError(
      "INVALID_REQUEST",
      () => getMarketRows("../12345")
    );

    assert.equal(serviceCalls, 0);
    assert.equal(fetchCalls, 0);
  });

  await test("Invalid TCGplayer ID blocked before service", async () => {
    await expectError(
      "INVALID_REQUEST",
      () => resolveTcgplayer("00067890")
    );

    assert.equal(serviceCalls, 0);
  });

  await test("Disabled provider blocks access", async () => {
    process.env.TCGAPI_PROVIDER_ENABLED = "false";

    await expectError("PROVIDER_DISABLED");

    assert.equal(serviceCalls, 0);
    assert.equal(fetchCalls, 0);
  });

  await test("Market feature flag checked before cache", async () => {
    await getMarketRows("12345");

    cachedPayload = lastPayload;

    process.env.TCGAPI_MARKET_PRICES_ENABLED =
      "false";

    await expectError("PROVIDER_DISABLED");

    assert.equal(serviceCalls, 1);
    assert.equal(fetchCalls, 1);
  });

  await test("Commercial access checked before cache", async () => {
    await getMarketRows("12345");

    cachedPayload = lastPayload;

    process.env.TCGAPI_COMMERCIAL_ENABLED =
      "false";

    await expectError("REQUEST_NOT_AUTHORIZED");

    assert.equal(serviceCalls, 1);
    assert.equal(fetchCalls, 1);
  });

  await test("Missing API key blocks access", async () => {
    delete process.env.TCG_API_KEY;

    await expectError("INFRASTRUCTURE_ERROR");

    assert.equal(serviceCalls, 0);
  });

  await test("Missing policy blocks transport", async () => {
    forcedError = new ProviderServiceError(
      "POLICY_MISSING"
    );

    await expectError("POLICY_MISSING");

    assert.equal(fetchCalls, 0);
  });

  await test("Unverified licensing blocks transport", async () => {
    forcedError = new ProviderServiceError(
      "LICENSING_NOT_VERIFIED"
    );

    await expectError("LICENSING_NOT_VERIFIED");

    assert.equal(fetchCalls, 0);
  });

  await test("Successful quota exhaustion signals cooldown", async () => {
    body = {
      ...marketFixture(),
      rate_limit: {
        daily_remaining: 0,
        daily_reset: new Date(
          Date.now() + 3600000
        ).toISOString(),
      },
    };

    await getMarketRows("12345");

    assert.equal(cooldownSeen, true);
  });

  await test("Invalid market response preserves quota exhaustion", async () => {
    body = {
      data: null,
      rate_limit: {
        daily_remaining: 0,
        daily_reset: new Date(
          Date.now() + 3600000
        ).toISOString(),
      },
    };

    await expectError("RATE_LIMITED");

    assert.ok(
      adapterError instanceof ProviderServiceError
    );

    assert.equal(adapterError.code, "RATE_LIMITED");
    assert.ok(adapterError.retryAt);
    assert.equal(lastPayload, undefined);
  });

  await test("Invalid resolution preserves quota exhaustion", async () => {
    body = {
      data: null,
      rate_limit: {
        daily_remaining: 0,
        daily_reset: new Date(
          Date.now() + 3600000
        ).toISOString(),
      },
    };

    await expectError(
      "RATE_LIMITED",
      () => resolveTcgplayer("67890")
    );

    assert.ok(
      adapterError instanceof ProviderServiceError
    );

    assert.equal(adapterError.code, "RATE_LIMITED");
    assert.ok(adapterError.retryAt);
  });

  for (const httpStatus of [402, 403, 404, 503]) {
    await test(
      `HTTP ${httpStatus} classification preserved`,
      async () => {
        status = httpStatus;

        await assert.rejects(
          () => getMarketRows("12345"),
          (error: unknown) => {
            assert.ok(
              error instanceof ProviderServiceError
            );

            assert.equal(
              error.upstreamStatus,
              httpStatus
            );

            assert.equal(
              marketErrorStatus(error),
              httpStatus === 503
                ? 502
                : httpStatus
            );

            return true;
          }
        );

        assert.equal(fetchCalls, 1);
      }
    );
  }

  await test("HTTP 429 retry timestamp preserved", async () => {
    status = 429;

    await assert.rejects(
      () => getMarketRows("12345"),
      (error: unknown) => {
        assert.ok(
          error instanceof ProviderServiceError
        );

        assert.equal(error.code, "RATE_LIMITED");
        assert.equal(marketErrorStatus(error), 429);
        assert.ok(error.retryAt);

        assert.ok(
          Date.parse(error.retryAt) > Date.now()
        );

        return true;
      }
    );
  });

  await test("Timeout classification preserved", async () => {
    forcedError = new ProviderServiceError(
      "PROVIDER_TIMEOUT"
    );

    await expectError("PROVIDER_TIMEOUT");

    assert.equal(fetchCalls, 0);
  });

  await test("Quota denial maps to HTTP 429", async () => {
    forcedError = new ProviderServiceError(
      "QUOTA_DENIED"
    );

    await assert.rejects(
      () => getMarketRows("12345"),
      (error: unknown) =>
        marketErrorStatus(error) === 429
    );

    assert.equal(fetchCalls, 0);
  });

  await test("Policy denial maps to HTTP 403", async () => {
    forcedError = new ProviderServiceError(
      "REQUEST_NOT_AUTHORIZED"
    );

    await assert.rejects(
      () => getMarketRows("12345"),
      (error: unknown) =>
        marketErrorStatus(error) === 403
    );

    assert.equal(fetchCalls, 0);
  });

  console.log("\n================================");
  console.log("MARKET CONNECTION RESULTS");
  console.log("================================");
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log(`TOTAL: ${passed + failed}`);
  console.log("REAL EXTERNAL REQUESTS: 0");
  console.log("REAL SUPABASE REQUESTS: 0");
  console.log("REAL DATABASE WRITES: 0");

  assert.equal(passed + failed, 38);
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

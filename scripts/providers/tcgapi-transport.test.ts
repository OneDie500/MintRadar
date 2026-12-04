
import assert from "node:assert/strict";

import {
  buildTcgapiRequestUrl,
  detectTcgapiCooldown,
  executeTcgapiTransport,
  parseTcgapiRetryAfter,
  TCGAPI_PROVIDER,
  TCGAPI_RESOURCES,
  TcgapiTransportHttpError,
} from "../../lib/providers/tcgapi-transport";

import {
  buildProviderCacheKey,
  PROVIDER_JSON_LIMITS,
} from "../../lib/providers/cache-key";

import {
  ProviderServiceError,
} from "../../lib/providers/errors";

import type {
  JsonObject,
  ProviderAdapterContext,
  ProviderFailureCode,
} from "../../lib/providers/types";

/**
 * MintRadar — Offline TCG API Transport Tests
 *
 * Fictional credentials only.
 * All fetch requests intercepted.
 * No Supabase operations.
 * No external provider requests.
 */

const TEST_KEY = "fictional-tcgapi-test-key";

const ENV_KEYS = [
  "TCG_API_KEY",
  "TCGAPI_PROVIDER_ENABLED",
  "TCGAPI_COMMERCIAL_ENABLED",
  "TCGAPI_SOLD_COMPS_ENABLED",
  "TCGAPI_PRICE_HISTORY_ENABLED",
] as const;

const originalEnvironment = new Map(
  ENV_KEYS.map((key) => [key, process.env[key]])
);

const originalFetch = globalThis.fetch;

let passed = 0;
let failed = 0;
let fetchCalls = 0;
let unexpectedDestinations = 0;

type FetchHandler = (
  url: URL,
  init?: RequestInit
) => Promise<Response>;

let fetchHandler: FetchHandler;

function resetEnvironment(): void {
  process.env.TCG_API_KEY = TEST_KEY;
  process.env.TCGAPI_PROVIDER_ENABLED = "true";
  process.env.TCGAPI_COMMERCIAL_ENABLED = "true";
  process.env.TCGAPI_SOLD_COMPS_ENABLED = "true";
  process.env.TCGAPI_PRICE_HISTORY_ENABLED = "true";
}

function jsonResponse(
  payload: unknown = { data: [] },
  status = 200
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function context(
  resourceType: string,
  parameters: JsonObject,
  providerProductId?: string,
  signal = new AbortController().signal,
  provider = TCGAPI_PROVIDER
): ProviderAdapterContext {
  const identity = buildProviderCacheKey({
    provider,
    resourceType,
    parameters,
  });

  return {
    request: {
      ...identity,
      requestParameters: parameters,
      providerProductId,
      allowStale: false,
    },
    signal,
  };
}

function searchContext(
  overrides: JsonObject = {},
  signal?: AbortSignal
): ProviderAdapterContext {
  return context(
    TCGAPI_RESOURCES.catalogSearch,
    {
      query: "Pikachu",
      game: "Pokemon",
      page: 1,
      pageSize: 20,
      ...overrides,
    },
    undefined,
    signal
  );
}

function soldContext(
  overrides: JsonObject = {},
  providerProductId = "12345"
): ProviderAdapterContext {
  return context(
    TCGAPI_RESOURCES.soldComps,
    {
      providerId: "12345",
      printing: "Normal",
      listingType: "raw",
      ...overrides,
    },
    providerProductId
  );
}

function historyContext(
  overrides: JsonObject = {}
): ProviderAdapterContext {
  return context(
    TCGAPI_RESOURCES.priceHistory,
    {
      providerId: "12345",
      printing: "Normal",
      listingType: "raw",
      ...overrides,
    },
    "12345"
  );
}

function hasCode(
  code: ProviderFailureCode
): (error: unknown) => boolean {
  return (error) =>
    error instanceof ProviderServiceError &&
    error.code === code;
}

async function expectFailure(
  request: ProviderAdapterContext,
  code: ProviderFailureCode,
  expectedFetchCalls: number
): Promise<void> {
  await assert.rejects(
    () => executeTcgapiTransport(request),
    hasCode(code)
  );

  assert.equal(fetchCalls, expectedFetchCalls);
}

async function test(
  name: string,
  run: () => void | Promise<void>
): Promise<void> {
  resetEnvironment();

  fetchCalls = 0;

  fetchHandler = async () => jsonResponse();

  try {
    await run();

    passed++;

    console.log(`PASS - ${name}`);
  } catch (error) {
    failed++;

    console.error(`FAIL - ${name}`);
    console.error(error);
  }
}

async function main(): Promise<void> {
  console.log(
    "\nMintRadar — Offline TCG API Transport Tests\n"
  );

  globalThis.fetch = async (input, init) => {
    fetchCalls++;

    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    );

    if (
      url.origin !== "https://api.tcgapi.dev" ||
      !url.pathname.startsWith("/v1/") ||
      url.username ||
      url.password
    ) {
      unexpectedDestinations++;

      throw new Error(
        "Unexpected destination blocked."
      );
    }

    // Deliberately never call originalFetch.
    return fetchHandler(url, init);
  };

  // ------------------------------------------------
  // Endpoint construction and identity validation
  // ------------------------------------------------

  await test("01 - Catalog search endpoint", () => {
    const url = buildTcgapiRequestUrl(
      searchContext()
    );

    assert.equal(
      url.origin,
      "https://api.tcgapi.dev"
    );

    assert.equal(url.pathname, "/v1/search");
    assert.equal(url.searchParams.get("q"), "Pikachu");
    assert.equal(url.searchParams.get("game"), "Pokemon");
    assert.equal(url.searchParams.get("type"), "Cards");
    assert.equal(url.searchParams.get("page"), "1");
    assert.equal(url.searchParams.get("per_page"), "20");
    assert.equal(fetchCalls, 0);
  });

  await test("02 - Search query safely encoded", () => {
    const query = "Pikachu & Charizard? #1";

    const url = buildTcgapiRequestUrl(
      searchContext({ query })
    );

    assert.equal(url.searchParams.get("q"), query);
    assert.equal(url.searchParams.get("type"), "Cards");
    assert.equal(url.hash, "");
  });

  await test("03 - Sold comps endpoint", () => {
    const url = buildTcgapiRequestUrl(
      soldContext()
    );

    assert.equal(
      url.pathname,
      "/v1/cards/12345/prices"
    );

    assert.equal(
      url.searchParams.get("include"),
      "ebay_sales"
    );
  });

  await test("04 - Price history endpoint", () => {
    const url = buildTcgapiRequestUrl(
      historyContext()
    );

    assert.equal(
      url.pathname,
      "/v1/cards/12345/history"
    );

    assert.equal(url.searchParams.get("range"), "month");
    assert.equal(url.searchParams.get("printing"), "Normal");
    assert.equal(url.searchParams.get("include"), "ebay");
  });

  await test("05 - Graded selection accepted", () => {
    const url = buildTcgapiRequestUrl(
      soldContext({
        listingType: "graded",
        grade: "PSA 10",
      })
    );

    assert.equal(
      url.pathname,
      "/v1/cards/12345/prices"
    );
  });

  await test("06 - Raw selection rejects grade", async () => {
    await expectFailure(
      soldContext({ grade: "PSA 10" }),
      "INVALID_REQUEST",
      0
    );
  });

  await test("07 - Graded selection requires grade", async () => {
    await expectFailure(
      soldContext({ listingType: "graded" }),
      "INVALID_REQUEST",
      0
    );
  });

  await test("08 - Product identity mismatch rejected", async () => {
    await expectFailure(
      soldContext({}, "99999"),
      "INVALID_REQUEST",
      0
    );
  });

  await test("09 - Product path injection rejected", async () => {
    const maliciousId = "../search";

    await expectFailure(
      soldContext(
        { providerId: maliciousId },
        maliciousId
      ),
      "INVALID_REQUEST",
      0
    );
  });

  await test("10 - Unknown resource rejected", async () => {
    await expectFailure(
      context("unknown_resource", {}),
      "INVALID_REQUEST",
      0
    );
  });

  await test("11 - Wrong provider rejected", async () => {
    await expectFailure(
      context(
        TCGAPI_RESOURCES.catalogSearch,
        {
          query: "Pikachu",
          game: "Pokemon",
          page: 1,
          pageSize: 20,
        },
        undefined,
        undefined,
        "fictional_provider"
      ),
      "INVALID_REQUEST",
      0
    );
  });

  await test("12 - Invalid pagination rejected", async () => {
    await expectFailure(
      searchContext({ page: 0 }),
      "INVALID_REQUEST",
      0
    );
  });

  await test("13 - Oversized page rejected", async () => {
    await expectFailure(
      searchContext({ pageSize: 51 }),
      "INVALID_REQUEST",
      0
    );
  });

  await test("14 - Short search query rejected", async () => {
    await expectFailure(
      searchContext({ query: "P" }),
      "INVALID_REQUEST",
      0
    );
  });

  await test("15 - Control characters rejected", async () => {
    await expectFailure(
      searchContext({ query: "Pikachu\nTest" }),
      "INVALID_REQUEST",
      0
    );
  });

  // ------------------------------------------------
  // Feature flags and credentials
  // ------------------------------------------------

  await test("16 - Disabled provider blocks fetch", async () => {
    process.env.TCGAPI_PROVIDER_ENABLED = "false";

    await expectFailure(
      searchContext(),
      "PROVIDER_DISABLED",
      0
    );
  });

  await test("17 - Sold comps feature flag enforced", async () => {
    process.env.TCGAPI_SOLD_COMPS_ENABLED = "false";

    await expectFailure(
      soldContext(),
      "PROVIDER_DISABLED",
      0
    );
  });

  await test("18 - History feature flag enforced", async () => {
    process.env.TCGAPI_PRICE_HISTORY_ENABLED = "false";

    await expectFailure(
      historyContext(),
      "PROVIDER_DISABLED",
      0
    );
  });

  await test("19 - Commercial permission required for sold comps", async () => {
    process.env.TCGAPI_COMMERCIAL_ENABLED = "false";

    await expectFailure(
      soldContext(),
      "REQUEST_NOT_AUTHORIZED",
      0
    );
  });

  await test("20 - Commercial permission required for history", async () => {
    process.env.TCGAPI_COMMERCIAL_ENABLED = "false";

    await expectFailure(
      historyContext(),
      "REQUEST_NOT_AUTHORIZED",
      0
    );
  });

  await test("21 - Missing API key rejected", async () => {
    delete process.env.TCG_API_KEY;

    await expectFailure(
      searchContext(),
      "INFRASTRUCTURE_ERROR",
      0
    );
  });

  await test("22 - Header injection rejected", async () => {
    process.env.TCG_API_KEY = "fake\r\nInjected: value";

    await expectFailure(
      searchContext(),
      "INFRASTRUCTURE_ERROR",
      0
    );
  });

  await test("23 - Embedded credential whitespace rejected", async () => {
    process.env.TCG_API_KEY = "fake key";

    await expectFailure(
      searchContext(),
      "INFRASTRUCTURE_ERROR",
      0
    );
  });

  await test("24 - Non-ASCII credential rejected", async () => {
    process.env.TCG_API_KEY = "fake-é-key";

    await expectFailure(
      searchContext(),
      "INFRASTRUCTURE_ERROR",
      0
    );
  });

  // ------------------------------------------------
  // HTTP transport behavior
  // ------------------------------------------------

  await test("25 - Correct X-API-Key authentication", async () => {
    fetchHandler = async (_, init) => {
      const headers = new Headers(init?.headers);

      assert.equal(
        headers.get("x-api-key"),
        TEST_KEY
      );

      assert.equal(
        headers.get("authorization"),
        null
      );

      assert.equal(
        headers.get("accept"),
        "application/json"
      );

      return jsonResponse();
    };

    await executeTcgapiTransport(searchContext());

    assert.equal(fetchCalls, 1);
  });

  await test("26 - Secure fetch options", async () => {
    const request = searchContext();

    fetchHandler = async (_, init) => {
      assert.equal(init?.method, "GET");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.signal, request.signal);

      return jsonResponse();
    };

    await executeTcgapiTransport(request);

    assert.equal(fetchCalls, 1);
  });

  await test("27 - Successful JSON response", async () => {
    const payload = {
      data: [
        {
          id: 12345,
          name: "Fictional Pikachu",
        },
      ],
    };

    fetchHandler = async () => jsonResponse(payload);

    const result = await executeTcgapiTransport(
      searchContext()
    );

    assert.deepEqual(result.payload, payload);
    assert.equal(result.responseStatus, 200);
    assert.equal(result.cooldown, undefined);
    assert.equal(fetchCalls, 1);
  });

  await test("28 - Redirect response rejected", async () => {
    fetchHandler = async () =>
      new Response(null, {
        status: 302,
        headers: {
          location: "https://example.invalid/",
        },
      });

    await expectFailure(
      searchContext(),
      "PROVIDER_REQUEST_FAILED",
      1
    );
  });

  await test("29 - Redirected success response rejected", async () => {
    fetchHandler = async () => {
      const response = jsonResponse();

      Object.defineProperty(
        response,
        "redirected",
        { value: true }
      );

      return response;
    };

    await expectFailure(
      searchContext(),
      "PROVIDER_REQUEST_FAILED",
      1
    );
  });

  await test("30 - Transport failure does not retry", async () => {
    fetchHandler = async () => {
      throw new Error("Fictional transport failure");
    };

    await expectFailure(
      searchContext(),
      "PROVIDER_REQUEST_FAILED",
      1
    );
  });

  // ------------------------------------------------
  // Response validation and bounded parsing
  // ------------------------------------------------

  await test("31 - Malformed JSON rejected", async () => {
    fetchHandler = async () =>
      new Response("{invalid-json", {
        status: 200,
      });

    await expectFailure(
      searchContext(),
      "INVALID_PROVIDER_RESPONSE",
      1
    );
  });

  await test("32 - Non-object JSON rejected", async () => {
    fetchHandler = async () => jsonResponse([]);

    await expectFailure(
      searchContext(),
      "INVALID_PROVIDER_RESPONSE",
      1
    );
  });

  await test("33 - Unsafe JSON property rejected", async () => {
    fetchHandler = async () =>
      new Response(
        '{"__proto__":{"polluted":true}}'
      );

    await expectFailure(
      searchContext(),
      "INVALID_PROVIDER_RESPONSE",
      1
    );
  });

  await test("34 - Oversized content length rejected", async () => {
    fetchHandler = async () =>
      new Response("{}", {
        headers: {
          "content-length": String(
            PROVIDER_JSON_LIMITS.maxPayloadBytes + 1
          ),
        },
      });

    await expectFailure(
      searchContext(),
      "INVALID_PROVIDER_RESPONSE",
      1
    );
  });

  await test("35 - Oversized actual body rejected", async () => {
    const oversized = new Uint8Array(
      PROVIDER_JSON_LIMITS.maxPayloadBytes + 1
    );

    oversized.fill(65);

    fetchHandler = async () =>
      new Response(oversized);

    await expectFailure(
      searchContext(),
      "INVALID_PROVIDER_RESPONSE",
      1
    );
  });

  await test("36 - Invalid UTF-8 rejected", async () => {
    fetchHandler = async () =>
      new Response(
        new Uint8Array([0xc3, 0x28])
      );

    await expectFailure(
      searchContext(),
      "INVALID_PROVIDER_RESPONSE",
      1
    );
  });

  await test("37 - Excessive JSON depth rejected", async () => {
    let payload: unknown = "fictional";

    for (let index = 0; index < 40; index++) {
      payload = { nested: payload };
    }

    fetchHandler = async () =>
      jsonResponse(payload);

    await expectFailure(
      searchContext(),
      "INVALID_PROVIDER_RESPONSE",
      1
    );
  });

  await test("38 - Empty response rejected", async () => {
    fetchHandler = async () =>
      new Response(null, { status: 204 });

    await expectFailure(
      searchContext(),
      "INVALID_PROVIDER_RESPONSE",
      1
    );
  });

  // ------------------------------------------------
  // Cancellation
  // ------------------------------------------------

  await test("39 - Pre-aborted request never fetches", async () => {
    const controller = new AbortController();

    controller.abort();

    await expectFailure(
      searchContext({}, controller.signal),
      "PROVIDER_TIMEOUT",
      0
    );
  });

  await test("40 - Abort during fetch classified correctly", async () => {
    const controller = new AbortController();

    fetchHandler = async () => {
      controller.abort();

      throw new Error("Fictional abort");
    };

    await expectFailure(
      searchContext({}, controller.signal),
      "PROVIDER_TIMEOUT",
      1
    );
  });

  await test("41 - Abort during stalled response stream", async () => {
    const controller = new AbortController();

    let cancelled = false;

    fetchHandler = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(
              new TextEncoder().encode('{"data":')
            );
          },

          cancel() {
            cancelled = true;
          },
        })
      );

    const timer = setTimeout(
      () => controller.abort(),
      20
    );

    try {
      await expectFailure(
        searchContext({}, controller.signal),
        "PROVIDER_TIMEOUT",
        1
      );

      assert.equal(cancelled, true);
    } finally {
      clearTimeout(timer);
    }
  });

  await test("42 - Nonsettling cancellation does not block failure", async () => {
    let cancelled = false;

    fetchHandler = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelled = true;

            return new Promise<void>(() => {});
          },
        }),
        {
          status: 429,
          headers: {
            "retry-after": "120",
          },
        }
      );

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        expectFailure(
          searchContext(),
          "RATE_LIMITED",
          1
        ),

        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                "Cancellation blocked request termination."
              )
            );
          }, 1000);
        }),
      ]);

      assert.equal(cancelled, true);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  });

  // ------------------------------------------------
  // Rate limits and cooldown signals
  // ------------------------------------------------

  await test("43 - Numeric Retry-After parsed", () => {
    const before = Date.now();

    const retryAt = Date.parse(
      parseTcgapiRetryAfter("120")
    );

    assert.ok(retryAt >= before + 120000);
    assert.ok(retryAt <= Date.now() + 120000);
  });

  await test("44 - HTTP date Retry-After parsed", () => {
    const future = new Date(
      Date.now() + 300000
    ).toUTCString();

    assert.equal(
      Date.parse(parseTcgapiRetryAfter(future)),
      Date.parse(future)
    );
  });

  await test("45 - Missing Retry-After uses fallback", () => {
    const before = Date.now();

    const retryAt = Date.parse(
      parseTcgapiRetryAfter(null)
    );

    assert.ok(retryAt >= before + 3600000);
    assert.ok(retryAt <= Date.now() + 3600000);
  });

  await test("46 - HTTP 429 signals rate limit", async () => {
    fetchHandler = async () =>
      new Response(null, {
        status: 429,
        headers: {
          "retry-after": "180",
        },
      });

    const before = Date.now();

    await assert.rejects(
      () => executeTcgapiTransport(searchContext()),
      (error: unknown) => {
        assert.ok(
          error instanceof ProviderServiceError
        );

        assert.equal(error.code, "RATE_LIMITED");
        assert.equal(error.retryable, true);
        assert.ok(error.retryAt);

        assert.ok(
          Date.parse(error.retryAt) >= before + 180000
        );

        return true;
      }
    );

    assert.equal(fetchCalls, 1);
  });

  await test("47 - Successful exhaustion signals cooldown", async () => {
    const reset = new Date(
      Date.now() + 600000
    ).toISOString();

    fetchHandler = async () =>
      jsonResponse({
        data: [],
        rate_limit: {
          daily_remaining: 0,
          daily_reset: reset,
        },
      });

    const result = await executeTcgapiTransport(
      searchContext()
    );

    assert.deepEqual(result.cooldown, {
      exhausted: true,
      retryAt: reset,
    });

    assert.equal(result.responseStatus, 200);
    assert.equal(fetchCalls, 1);
  });

  await test("48 - Remaining quota does not signal cooldown", () => {
    assert.equal(
      detectTcgapiCooldown({
        rate_limit: {
          daily_remaining: 10,
        },
      }),
      undefined
    );
  });

  await test("49 - Exhaustion without reset uses fallback", () => {
    const before = Date.now();

    const cooldown = detectTcgapiCooldown({
      rate_limit: {
        daily_remaining: 0,
      },
    });

    assert.equal(cooldown?.exhausted, true);
    assert.ok(cooldown?.retryAt);

    assert.ok(
      Date.parse(cooldown.retryAt) >=
        before + 3600000
    );
  });

  // ------------------------------------------------
  // HTTP error preservation and sanitization
  // ------------------------------------------------

  for (const status of [402, 403, 404, 500, 503]) {
    await test(
      `HTTP ${status} - Status preserved without retry`,
      async () => {
        fetchHandler = async () =>
          new Response(
            "FICTIONAL_SENSITIVE_UPSTREAM_BODY",
            { status }
          );

        await assert.rejects(
          () => executeTcgapiTransport(searchContext()),
          (error: unknown) => {
            assert.ok(
              error instanceof TcgapiTransportHttpError
            );

            assert.equal(
              error.upstreamStatus,
              status
            );

            assert.equal(
              error.code,
              "PROVIDER_REQUEST_FAILED"
            );

            assert.ok(
              !error.message.includes(
                "FICTIONAL_SENSITIVE_UPSTREAM_BODY"
              )
            );

            assert.ok(
              !error.message.includes(TEST_KEY)
            );

            return true;
          }
        );

        assert.equal(fetchCalls, 1);
      }
    );
  }

  await test("55 - No unexpected destinations", () => {
    assert.equal(unexpectedDestinations, 0);
  });

  console.log("\n----------------------------------------");
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log(`TOTAL: ${passed + failed}`);
  console.log(
    `UNEXPECTED DESTINATIONS: ${unexpectedDestinations}`
  );
  console.log("REAL EXTERNAL FETCHES: 0");
  console.log("----------------------------------------\n");

  assert.equal(passed + failed, 55);
  assert.equal(failed, 0);
  assert.equal(unexpectedDestinations, 0);

  console.log(
    "PASS - TCG API TRANSPORT SECURITY VALIDATION"
  );
}

main()
  .catch((error) => {
    console.error(
      "FAIL - TCG API TRANSPORT SECURITY VALIDATION"
    );

    console.error(error);

    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;

    for (const key of ENV_KEYS) {
      const originalValue =
        originalEnvironment.get(key);

      if (originalValue === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalValue;
      }
    }
  });

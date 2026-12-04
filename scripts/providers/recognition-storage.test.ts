
import assert from "node:assert/strict";

import {
  buildProviderCacheKey,
} from "../../lib/providers/cache-key";

import {
  ProviderServiceError,
} from "../../lib/providers/errors";

import {
  UniversalProviderService,
  type ProviderRpcExecutor,
} from "../../lib/providers/service";

import type {
  ProviderAdapter,
  ProviderCacheHit,
  ProviderCacheResult,
  ProviderFailureCode,
  ProviderPolicy,
  ProviderRequest,
  ProviderServiceResult,
} from "../../lib/providers/types";

/**
 * MintRadar — Offline Provider Service Tests
 *
 * All RPC operations are simulated.
 * All provider responses are fictional.
 *
 * No real provider requests.
 * No Supabase connections.
 * No database writes.
 */

const PROVIDER = "tcgapi";
const RESOURCE = "card_identification";

const LEASE_TOKEN =
  "11111111-2222-4333-8444-555555555555";

const PARAMETERS = { scanId: "11111111-2222-4333-8444-555555555555" };

const IDENTITY = buildProviderCacheKey({
  provider: PROVIDER,
  resourceType: RESOURCE,
  parameters: PARAMETERS,
});

const LEASE_KEY = JSON.stringify([
  RESOURCE,
  IDENTITY.keyVersion,
  IDENTITY.cacheKey,
]);

const REQUEST: ProviderRequest = {
  ...IDENTITY,
  requestParameters: PARAMETERS,
  allowStale: false,
};

const PAYLOAD = {
  cardId: "12345",
  printing: "Normal",
  marketPrice: 25.5,
  currency: "USD",
};

const FIXED_TIMESTAMP =
  "2026-01-01T00:00:00.000Z";

let passed = 0;
let failed = 0;

type RpcName =
  Parameters<ProviderRpcExecutor>[0];

type RpcCall = {
  name: RpcName;
  parameters: Record<string, unknown>;
};

type MockOptions = {
  policy?: Partial<ProviderPolicy>;
  policySequence?: ProviderPolicy[];

  cacheSequence?: ProviderCacheResult[];

  leaseAvailable?: boolean;
  quotaAllowed?: boolean;
  cacheWriteAllowed?: boolean;
  releaseAllowed?: boolean;

  failRpc?: RpcName;
  malformedRpc?: RpcName;

  timeoutMs?: number;
  adapter?: ProviderAdapter;
};

function makePolicy(
  overrides: Partial<ProviderPolicy> = {}
): ProviderPolicy {
  return {
    status: "configured",

    provider: PROVIDER,
    resource_type: RESOURCE,

    enabled: true,
    request_allowed: true,

    persistent_cache_allowed: false,
    stale_serving_allowed: false,

    resource_quota_configured: true,
    aggregate_quota_configured: true,
    aggregate_quota_enabled: true,

    request_block_reason: null,

    freshness_seconds: 0,
    retention_seconds: 0,

    requests_per_window: 10,
    rate_limit_window_seconds: 60,

    request_lease_seconds: 60,

    aggregate_requests_per_window: 100,
    aggregate_rate_limit_window_seconds: 60,

    licensing_status: "approved",
    licensing_verified: true,

    licensing_verified_at:
      FIXED_TIMESTAMP,

    updated_at:
      FIXED_TIMESTAMP,

    ...overrides,
  };
}

function missingPolicy(): ProviderPolicy {
  return {
    status: "missing",

    provider: PROVIDER,
    resource_type: RESOURCE,

    enabled: false,
    request_allowed: false,

    persistent_cache_allowed: false,
    stale_serving_allowed: false,

    resource_quota_configured: false,
    aggregate_quota_configured: false,
    aggregate_quota_enabled: false,

    reason: "policy_missing",
    request_block_reason: "policy_missing",
  };
}

function makeCacheHit(
  status: "fresh" | "stale" = "fresh",
  overrides: Partial<ProviderCacheHit> = {}
): ProviderCacheHit {
  const now = Date.now();

  const fetchedAt =
    status === "fresh"
      ? now - 10000
      : now - 600000;

  return {
    status,

    provider: PROVIDER,
    resource_type: RESOURCE,

    cache_key: IDENTITY.cacheKey,
    key_version: IDENTITY.keyVersion,

    provider_product_id: "12345",

    payload: PAYLOAD,
    response_status: 200,

    fetched_at:
      new Date(fetchedAt).toISOString(),

    provider_data_as_of: null,

    fresh_until:
      new Date(
        fetchedAt + 300000
      ).toISOString(),

    expires_at:
      new Date(
        fetchedAt + 3600000
      ).toISOString(),

    age_seconds:
      Math.floor(
        (now - fetchedAt) / 1000
      ),

    refresh_required:
      status === "stale",

    ...overrides,
  };
}

function cacheMiss(): ProviderCacheResult {
  return {
    status: "miss",
    reason: "cache_not_found",
  };
}

function createHarness(
  options: MockOptions = {}
) {
  const calls: RpcCall[] = [];
  const events: string[] = [];

  let adapterCalls = 0;
  let policyReads = 0;
  let cacheReads = 0;

  const defaultPolicy =
    makePolicy(options.policy);

  const rpc: ProviderRpcExecutor =
    async (name, parameters) => {
      calls.push({
        name,
        parameters,
      });

      events.push(name);

      if (options.failRpc === name) {
        throw new Error(
          "fictional-private-database-error"
        );
      }

      if (options.malformedRpc === name) {
        return {
          unexpected: true,
        };
      }

      switch (name) {
        case "read_provider_cache_policy": {
          const sequence =
            options.policySequence;

          const index = policyReads++;

          if (sequence?.length) {
            return sequence[
              Math.min(
                index,
                sequence.length - 1
              )
            ];
          }

          return defaultPolicy;
        }

        case "read_provider_cache": {
          const index = cacheReads++;

          return (
            options.cacheSequence?.[index] ??
            cacheMiss()
          );
        }

        case "build_provider_cache_lease_key":
          return LEASE_KEY;

        case "acquire_provider_request_lease":
          return options.leaseAvailable === false
            ? null
            : LEASE_TOKEN;

        case "consume_provider_request_quota":
          return options.quotaAllowed !== false;

        case "write_provider_cache":
          return options.cacheWriteAllowed !== false;

        case "release_provider_request_lease":
          return options.releaseAllowed !== false;

        case "set_provider_request_cooldown":
          return new Date(
            Date.now() +
            Number(
              parameters.p_cooldown_seconds
            ) * 1000
          ).toISOString();

        default:
          throw new Error(
            `Unexpected mocked RPC: ${name}`
          );
      }
    };

  const adapter: ProviderAdapter =
    async (context) => {
      adapterCalls++;

      events.push("provider_adapter");

      if (options.adapter) {
        return options.adapter(context);
      }

      return {
        payload: PAYLOAD,
        responseStatus: 200,
              providerDataAsOf: null,
      };
    };

  const service =
    new UniversalProviderService({
      rpc,
      timeoutMs:
        options.timeoutMs ?? 1000,
    });

  return {
    calls,
    events,

    count(name: RpcName): number {
      return calls.filter(
        (call) => call.name === name
      ).length;
    },

    get adapterCalls(): number {
      return adapterCalls;
    },

    execute(
      overrides: Partial<ProviderRequest> = {}
    ) {
      return service.execute(
        {
          ...REQUEST,
          ...overrides,
        },
        adapter
      );
    },
  };
}

function expectFailure(
  result: ProviderServiceResult,
  code: ProviderFailureCode
): void {
  if (result.ok) {
    assert.fail(
      `Expected failure ${code}, received success`
    );
  }

  assert.equal(result.code, code);
}

function expectSuccess(
  result: ProviderServiceResult,
  source:
    | "cache-fresh"
    | "cache-stale"
    | "provider-live"
): void {
  if (!result.ok) {
    assert.fail(
      `Expected ${source}, received ${result.code}`
    );
  }

  assert.equal(result.source, source);
}

async function test(
  name: string,
  execute: () => Promise<void>
): Promise<void> {
  try {
    await execute();

    passed++;

    console.log(`PASS - ${name}`);
  } catch (error) {
    failed++;

    console.error(`FAIL - ${name}`);
    console.error(error);
  }
}

async function main() {
  function noCache(h: ReturnType<typeof createHarness>) {
    assert.equal(h.count("read_provider_cache"), 0);
    assert.equal(h.count("write_provider_cache"), 0);
  }
  await test("Authorized recognition is live only", async () => {
    const h = createHarness();
    const result = await h.execute();
    expectSuccess(result, "provider-live");
    assert.ok(result.ok && !result.cacheStored);
    assert.equal(h.adapterCalls, 1);
    assert.equal(h.count("consume_provider_request_quota"), 1);
    assert.equal(h.count("release_provider_request_lease"), 1);
    noCache(h);
  });
  for (const [name, parameters] of Object.entries({
    "Missing scan ID": {},
    "Invalid scan ID": {scanId: "invalid"},
    "Extra image parameter": {...PARAMETERS, image: "fictional-image"},
    "Extra product parameter": {...PARAMETERS, providerId: "12345"},
  })) {
    await test(name, async () => {
      const h = createHarness();
      expectFailure(await h.execute({...buildProviderCacheKey({provider: PROVIDER, resourceType: RESOURCE, parameters: parameters as Record<string, string>}), requestParameters: parameters as Record<string, string>}), "INVALID_REQUEST");
      assert.equal(h.calls.length, 0);
      assert.equal(h.adapterCalls, 0);
    });
  }
  for (const [name, patch] of Object.entries({"Stale preference rejected": {allowStale: true}, "Product metadata rejected": {providerProductId: "12345"}})) {
    await test(name, async () => {
      const h = createHarness();
      expectFailure(await h.execute(patch), "INVALID_REQUEST");
      assert.equal(h.calls.length, 0);
      assert.equal(h.adapterCalls, 0);
    });
  }
  for (const [name, policy] of Object.entries({
    "Persistent policy rejected": {persistent_cache_allowed: true, retention_seconds: 3600},
    "Stale policy rejected": {persistent_cache_allowed: true, stale_serving_allowed: true, freshness_seconds: 300, retention_seconds: 3600},
    "Nonzero retention rejected": {retention_seconds: 3600},
    "Nonzero freshness rejected": {freshness_seconds: 300, retention_seconds: 3600},
  })) {
    await test(name, async () => {
      const h = createHarness({policy});
      expectFailure(await h.execute(), "REQUEST_NOT_AUTHORIZED");
      noCache(h);
      assert.equal(h.adapterCalls, 0);
      assert.equal(h.count("consume_provider_request_quota"), 0);
    });
  }
  await test("Quota denial never falls back to cache", async () => {
    const h = createHarness({quotaAllowed: false});
    expectFailure(await h.execute(), "QUOTA_DENIED");
    noCache(h);
    assert.equal(h.adapterCalls, 0);
    assert.equal(h.count("release_provider_request_lease"), 1);
  });
  await test("Policy changes before upstream block recognition", async () => {
    const h = createHarness({policySequence: [makePolicy(), makePolicy({persistent_cache_allowed: true, retention_seconds: 3600})]});
    const result = await h.execute();
    assert.equal(result.ok, false);
    noCache(h);
    assert.equal(h.adapterCalls, 0);
    assert.equal(h.count("release_provider_request_lease"), 1);
  });
  await test("Rate limit establishes cooldown without cache", async () => {
    const h = createHarness({adapter: async () => {throw new ProviderServiceError("RATE_LIMITED");}});
    expectFailure(await h.execute(), "RATE_LIMITED");
    noCache(h);
    assert.equal(h.count("set_provider_request_cooldown"), 1);
    assert.equal(h.count("release_provider_request_lease"), 1);
  });
  console.log(`PASSED: ${passed}\nFAILED: ${failed}\nTOTAL: ${passed+failed}`);
  if (failed || passed !== 14) process.exitCode = 1;
}
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {throw new Error("Real network prohibited");};
void main().catch(error => {console.error(error); process.exitCode = 1;}).finally(() => {globalThis.fetch = originalFetch;});

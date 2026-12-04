import { TcgapiTransportHttpError } from "../../lib/providers/tcgapi-transport";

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

const PROVIDER = "simulated_provider";
const RESOURCE = "market_price";

const LEASE_TOKEN =
  "11111111-2222-4333-8444-555555555555";

const PARAMETERS = {
  providerId: "12345",
  printing: "Normal",
  listingType: "raw",
};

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
  providerProductId: "12345",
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

    persistent_cache_allowed: true,
    stale_serving_allowed: true,

    resource_quota_configured: true,
    aggregate_quota_configured: true,
    aggregate_quota_enabled: true,

    request_block_reason: null,

    freshness_seconds: 300,
    retention_seconds: 3600,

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
        providerProductId: "12345",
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

async function main(): Promise<void> {
  console.log(
    "\n===== MINT RADAR PROVIDER SERVICE TESTS =====\n"
  );

  await test(
    "Invalid cache identity is rejected before RPC access",
    async () => {
      const h = createHarness();

      const result = await h.execute({
        cacheKey: "invalid-key",
      });

      expectFailure(
        result,
        "INVALID_REQUEST"
      );

      assert.equal(h.calls.length, 0);
      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Modified request parameters invalidate cache identity",
    async () => {
      const h = createHarness();

      const result = await h.execute({
        requestParameters: {
          ...PARAMETERS,
          printing: "Reverse Holo",
        },
      });

      expectFailure(
        result,
        "INVALID_REQUEST"
      );

      assert.equal(h.calls.length, 0);
    }
  );

  await test(
    "Missing policy prevents provider access",
    async () => {
      const h = createHarness({
        policySequence: [
          missingPolicy(),
        ],
      });

      expectFailure(
        await h.execute(),
        "POLICY_MISSING"
      );

      assert.equal(h.adapterCalls, 0);

      assert.equal(
        h.count(
          "consume_provider_request_quota"
        ),
        0
      );
    }
  );

  await test(
    "Disabled provider prevents provider access",
    async () => {
      const h = createHarness({
        policy: {
          enabled: false,
          request_allowed: false,
          persistent_cache_allowed: false,
          stale_serving_allowed: false,
          request_block_reason:
            "provider_disabled",
        },
      });

      expectFailure(
        await h.execute(),
        "PROVIDER_DISABLED"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Unverified licensing prevents provider access",
    async () => {
      const h = createHarness({
        policy: {
          licensing_status: "unverified",
          licensing_verified: false,
          licensing_verified_at: null,

          request_allowed: false,
          persistent_cache_allowed: false,
          stale_serving_allowed: false,

          request_block_reason:
            "licensing_not_verified",
        },
      });

      expectFailure(
        await h.execute(),
        "LICENSING_NOT_VERIFIED"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Prohibited licensing prevents provider access",
    async () => {
      const h = createHarness({
        policy: {
          licensing_status: "prohibited",
          licensing_verified: false,

          request_allowed: false,
          persistent_cache_allowed: false,
          stale_serving_allowed: false,
        },
      });

      expectFailure(
        await h.execute(),
        "LICENSING_NOT_VERIFIED"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Fresh cache hit consumes no quota",
    async () => {
      const h = createHarness({
        cacheSequence: [
          makeCacheHit(),
        ],
      });

      expectSuccess(
        await h.execute(),
        "cache-fresh"
      );

      assert.equal(h.adapterCalls, 0);

      assert.equal(
        h.count(
          "consume_provider_request_quota"
        ),
        0
      );

      assert.equal(
        h.count(
          "acquire_provider_request_lease"
        ),
        0
      );
    }
  );

  await test(
    "Authorized fresh cache survives aggregate quota disablement",
    async () => {
      const h = createHarness({
        policy: {
          request_allowed: false,
          aggregate_quota_enabled: false,

          request_block_reason:
            "aggregate_quota_disabled",
        },

        cacheSequence: [
          makeCacheHit(),
        ],
      });

      expectSuccess(
        await h.execute(),
        "cache-fresh"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Missing resource quota blocks live requests",
    async () => {
      const h = createHarness({
        policy: {
          request_allowed: false,
          resource_quota_configured: false,
          requests_per_window: null,

          request_block_reason:
            "resource_quota_not_configured",
        },
      });

      expectFailure(
        await h.execute(),
        "REQUEST_NOT_AUTHORIZED"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Disabled aggregate quota blocks cache misses",
    async () => {
      const h = createHarness({
        policy: {
          request_allowed: false,
          aggregate_quota_enabled: false,

          request_block_reason:
            "aggregate_quota_disabled",
        },
      });

      expectFailure(
        await h.execute(),
        "REQUEST_NOT_AUTHORIZED"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Unavailable lease prevents duplicate provider requests",
    async () => {
      const h = createHarness({
        leaseAvailable: false,
      });

      expectFailure(
        await h.execute(),
        "LEASE_UNAVAILABLE"
      );

      assert.equal(h.adapterCalls, 0);

      assert.equal(
        h.count(
          "consume_provider_request_quota"
        ),
        0
      );

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        0
      );
    }
  );

  await test(
    "Secondary cache check avoids unnecessary provider access",
    async () => {
      const h = createHarness({
        cacheSequence: [
          cacheMiss(),
          makeCacheHit(),
        ],
      });

      expectSuccess(
        await h.execute(),
        "cache-fresh"
      );

      assert.equal(h.adapterCalls, 0);

      assert.equal(
        h.count(
          "consume_provider_request_quota"
        ),
        0
      );

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        1
      );
    }
  );

  await test(
    "Quota denial prevents upstream access and releases lease",
    async () => {
      const h = createHarness({
        quotaAllowed: false,
      });

      expectFailure(
        await h.execute(),
        "QUOTA_DENIED"
      );

      assert.equal(h.adapterCalls, 0);

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        1
      );
    }
  );

  await test(
    "Authorized live request executes exactly once",
    async () => {
      const h = createHarness();

      const result = await h.execute();

      expectSuccess(
        result,
        "provider-live"
      );

      assert.equal(h.adapterCalls, 1);

      assert.equal(
        h.count(
          "consume_provider_request_quota"
        ),
        1
      );

      assert.equal(
        h.count("write_provider_cache"),
        1
      );

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        1
      );

      if (result.ok) {
        assert.equal(
          result.cacheStored,
          true
        );

        assert.deepEqual(
          result.payload,
          PAYLOAD
        );
      }
    }
  );

  await test(
    "Live request follows exact authorization sequence",
    async () => {
      const h = createHarness();

      expectSuccess(
        await h.execute(),
        "provider-live"
      );

      assert.deepEqual(
        h.events,
        [
          "read_provider_cache_policy",
          "read_provider_cache",
          "build_provider_cache_lease_key",
          "acquire_provider_request_lease",
          "read_provider_cache_policy",
          "read_provider_cache",
          "consume_provider_request_quota",
          "read_provider_cache_policy",
          "provider_adapter",
          "read_provider_cache_policy",
          "write_provider_cache",
          "release_provider_request_lease",
        ]
      );
    }
  );

  await test(
    "Cache write preserves exact request identity and lease token",
    async () => {
      const h = createHarness();

      expectSuccess(
        await h.execute(),
        "provider-live"
      );

      const write = h.calls.find(
        (call) =>
          call.name === "write_provider_cache"
      );

      assert.ok(write);

      assert.equal(
        write.parameters.p_provider,
        PROVIDER
      );

      assert.equal(
        write.parameters.p_resource_type,
        RESOURCE
      );

      assert.equal(
        write.parameters.p_cache_key,
        IDENTITY.cacheKey
      );

      assert.equal(
        write.parameters.p_key_version,
        IDENTITY.keyVersion
      );

      assert.equal(
        write.parameters.p_lease_token,
        LEASE_TOKEN
      );

      assert.deepEqual(
        write.parameters.p_response_payload,
        PAYLOAD
      );

      assert.deepEqual(
        write.parameters.p_request_parameters,
        PARAMETERS
      );
    }
  );

  await test(
    "Database-generated lease key is reused for release",
    async () => {
      const h = createHarness();

      await h.execute();

      const acquire = h.calls.find(
        (call) =>
          call.name ===
          "acquire_provider_request_lease"
      );

      const release = h.calls.find(
        (call) =>
          call.name ===
          "release_provider_request_lease"
      );

      assert.ok(acquire);
      assert.ok(release);

      assert.equal(
        acquire.parameters.p_control_key,
        LEASE_KEY
      );

      assert.equal(
        release.parameters.p_control_key,
        LEASE_KEY
      );

      assert.equal(
        release.parameters.p_lease_token,
        LEASE_TOKEN
      );
    }
  );

  await test(
    "Live-only policy never reads or writes persistent cache",
    async () => {
      const h = createHarness({
        policy: {
          persistent_cache_allowed: false,
          stale_serving_allowed: false,
        },
      });

      const result = await h.execute();

      expectSuccess(
        result,
        "provider-live"
      );

      assert.equal(
        h.count("read_provider_cache"),
        0
      );

      assert.equal(
        h.count("write_provider_cache"),
        0
      );

      if (result.ok) {
        assert.equal(
          result.cacheStored,
          false
        );
      }
    }
  );

  await test(
    "Rejected cache write prevents successful live response",
    async () => {
      const h = createHarness({
        cacheWriteAllowed: false,
      });

      expectFailure(
        await h.execute(),
        "CACHE_WRITE_REJECTED"
      );

      assert.equal(h.adapterCalls, 1);

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        1
      );
    }
  );

  await test(
    "Invalidated lease prevents successful live response",
    async () => {
      const h = createHarness({
        releaseAllowed: false,
      });

      expectFailure(
        await h.execute(),
        "LEASE_INVALIDATED"
      );
    }
  );

  await test(
    "Policy change after lease acquisition blocks provider access",
    async () => {
      const h = createHarness({
        policySequence: [
          makePolicy(),

          makePolicy({
            freshness_seconds: 120,
          }),
        ],
      });

      expectFailure(
        await h.execute(),
        "POLICY_CHANGED"
      );

      assert.equal(h.adapterCalls, 0);

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        1
      );
    }
  );

  await test(
    "Policy change after quota authorization blocks provider access",
    async () => {
      const h = createHarness({
        policySequence: [
          makePolicy(),
          makePolicy(),

          makePolicy({
            requests_per_window: 5,
          }),
        ],
      });

      expectFailure(
        await h.execute(),
        "POLICY_CHANGED"
      );

      assert.equal(h.adapterCalls, 0);

      assert.equal(
        h.count(
          "consume_provider_request_quota"
        ),
        1
      );
    }
  );

  await test(
    "Policy change during upstream request prevents cache storage",
    async () => {
      const h = createHarness({
        policySequence: [
          makePolicy(),
          makePolicy(),
          makePolicy(),

          makePolicy({
            retention_seconds: 1800,
          }),
        ],
      });

      expectFailure(
        await h.execute(),
        "POLICY_CHANGED"
      );

      assert.equal(h.adapterCalls, 1);

      assert.equal(
        h.count("write_provider_cache"),
        0
      );
    }
  );

  await test(
    "Provider rate limit establishes shared cooldown",
    async () => {
      const h = createHarness({
        adapter: async () => {
          throw new ProviderServiceError(
            "RATE_LIMITED",
            {
              retryAt: new Date(
                Date.now() + 120000
              ).toISOString(),
            }
          );
        },
      });

      const result = await h.execute();

      expectFailure(
        result,
        "RATE_LIMITED"
      );

      assert.equal(
        h.count(
          "set_provider_request_cooldown"
        ),
        1
      );

      assert.equal(
        h.count("write_provider_cache"),
        0
      );

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        1
      );

      if (!result.ok) {
        assert.ok(result.retryAt);
      }
    }
  );

  await test(
    "Rate limit without retry timestamp uses minimum cooldown",
    async () => {
      const h = createHarness({
        adapter: async () => {
          throw new ProviderServiceError(
            "RATE_LIMITED"
          );
        },
      });

      expectFailure(
        await h.execute(),
        "RATE_LIMITED"
      );

      const cooldown = h.calls.find(
        (call) =>
          call.name ===
          "set_provider_request_cooldown"
      );

      assert.ok(cooldown);

      assert.ok(
        Number(
          cooldown.parameters.p_cooldown_seconds
        ) >= 60
      );
    }
  );

  await test(
    "Provider timeout aborts adapter signal and releases lease",
    async () => {
      let aborted = false;

      const h = createHarness({
        timeoutMs: 20,

        adapter: async ({ signal }) => {
          return new Promise(
            (_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  aborted = true;

                  reject(
                    new Error("Aborted")
                  );
                },
                { once: true }
              );
            }
          );
        },
      });

      expectFailure(
        await h.execute(),
        "PROVIDER_TIMEOUT"
      );

      assert.equal(aborted, true);
      assert.equal(h.adapterCalls, 1);

      assert.equal(
        h.count("write_provider_cache"),
        0
      );

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        1
      );
    }
  );

  await test(
    "Provider failures are sanitized without automatic retry",
    async () => {
      const h = createHarness({
        adapter: async () => {
          throw new Error(
            "fictional-secret-provider-key"
          );
        },
      });

      const result = await h.execute();

      expectFailure(
        result,
        "PROVIDER_REQUEST_FAILED"
      );

      assert.equal(h.adapterCalls, 1);

      assert.ok(
        !JSON.stringify(result).includes(
          "fictional-secret-provider-key"
        )
      );
    }
  );

  await test(
    "Non-successful upstream status cannot enter cache",
    async () => {
      const h = createHarness({
        adapter: async () => ({
          payload: PAYLOAD,
          responseStatus: 500,
        }),
      });

      expectFailure(
        await h.execute(),
        "INVALID_PROVIDER_RESPONSE"
      );

      assert.equal(
        h.count("write_provider_cache"),
        0
      );
    }
  );

  await test(
    "Mismatched provider product ID is rejected",
    async () => {
      const h = createHarness({
        adapter: async () => ({
          payload: PAYLOAD,
          responseStatus: 200,
          providerProductId: "99999",
        }),
      });

      expectFailure(
        await h.execute(),
        "INVALID_PROVIDER_RESPONSE"
      );

      assert.equal(
        h.count("write_provider_cache"),
        0
      );
    }
  );

  await test(
    "Nonfinite provider payload is rejected",
    async () => {
      const h = createHarness({
        adapter: async () => ({
          payload: {
            marketPrice: Infinity,
          },

          responseStatus: 200,
        }),
      });

      expectFailure(
        await h.execute(),
        "INVALID_PROVIDER_RESPONSE"
      );

      assert.equal(
        h.count("write_provider_cache"),
        0
      );
    }
  );

  await test(
    "Stale fallback requires explicit caller permission",
    async () => {
      const h = createHarness({
        quotaAllowed: false,

        cacheSequence: [
          cacheMiss(),
          cacheMiss(),
          makeCacheHit("stale"),
        ],
      });

      expectFailure(
        await h.execute({
          allowStale: false,
        }),
        "QUOTA_DENIED"
      );

      assert.equal(
        h.count("read_provider_cache"),
        2
      );
    }
  );

  await test(
    "Authorized stale fallback works after quota denial",
    async () => {
      const h = createHarness({
        quotaAllowed: false,

        cacheSequence: [
          cacheMiss(),
          cacheMiss(),
          makeCacheHit("stale"),
        ],
      });

      const result = await h.execute({
        allowStale: true,
      });

      expectSuccess(
        result,
        "cache-stale"
      );

      assert.equal(h.adapterCalls, 0);

      if (result.ok) {
        assert.equal(
          result.refreshRequired,
          true
        );
      }
    }
  );

  await test(
    "Policy-disabled stale fallback is never served",
    async () => {
      const h = createHarness({
        policy: {
          stale_serving_allowed: false,
        },

        quotaAllowed: false,

        cacheSequence: [
          cacheMiss(),
          cacheMiss(),
          makeCacheHit("stale"),
        ],
      });

      expectFailure(
        await h.execute({
          allowStale: true,
        }),
        "QUOTA_DENIED"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Stale fallback works after provider rate limit",
    async () => {
      const h = createHarness({
        cacheSequence: [
          cacheMiss(),
          cacheMiss(),
          makeCacheHit("stale"),
        ],

        adapter: async () => {
          throw new ProviderServiceError(
            "RATE_LIMITED"
          );
        },
      });

      expectSuccess(
        await h.execute({
          allowStale: true,
        }),
        "cache-stale"
      );

      assert.equal(
        h.count(
          "set_provider_request_cooldown"
        ),
        1
      );
    }
  );

  await test(
    "Stale fallback works when another worker owns the lease",
    async () => {
      const h = createHarness({
        leaseAvailable: false,

        cacheSequence: [
          cacheMiss(),
          makeCacheHit("stale"),
        ],
      });

      expectSuccess(
        await h.execute({
          allowStale: true,
        }),
        "cache-stale"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Policy RPC failure fails closed",
    async () => {
      const h = createHarness({
        failRpc:
          "read_provider_cache_policy",
      });

      const result = await h.execute();

      expectFailure(
        result,
        "INFRASTRUCTURE_ERROR"
      );

      assert.equal(h.adapterCalls, 0);

      assert.ok(
        !JSON.stringify(result).includes(
          "fictional-private-database-error"
        )
      );
    }
  );

  await test(
    "Malformed policy RPC response fails closed",
    async () => {
      const h = createHarness({
        malformedRpc:
          "read_provider_cache_policy",
      });

      expectFailure(
        await h.execute(),
        "INFRASTRUCTURE_ERROR"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Malformed quota authorization fails closed",
    async () => {
      const h = createHarness({
        malformedRpc:
          "consume_provider_request_quota",
      });

      expectFailure(
        await h.execute(),
        "INFRASTRUCTURE_ERROR"
      );

      assert.equal(h.adapterCalls, 0);

      assert.equal(
        h.count(
          "release_provider_request_lease"
        ),
        1
      );
    }
  );

  await test(
    "Malformed cached identity fails closed",
    async () => {
      const h = createHarness({
        cacheSequence: [
          makeCacheHit("fresh", {
            provider_product_id: "99999",
          }),
        ],
      });

      expectFailure(
        await h.execute(),
        "INFRASTRUCTURE_ERROR"
      );

      assert.equal(h.adapterCalls, 0);
    }
  );

  await test(
    "Lease release RPC failure prevents successful response",
    async () => {
      const h = createHarness({
        failRpc:
          "release_provider_request_lease",
      });

      expectFailure(
        await h.execute(),
        "INFRASTRUCTURE_ERROR"
      );

      assert.equal(h.adapterCalls, 1);
    }
  );

  for (const status of [402, 403, 404, 500, 503]) {
    await test(`HTTP ${status} survives service execution`, async () => {
      const h = createHarness({
        adapter: async () => { throw new TcgapiTransportHttpError(status); },
      });
      const result = await h.execute();
      if (result.ok) assert.fail("Expected failure");
      assert.equal(result.code, "PROVIDER_REQUEST_FAILED");
      assert.equal(result.upstreamStatus, status);
      assert.equal(h.adapterCalls, 1);
      assert.equal(h.count("consume_provider_request_quota"), 1);
      assert.equal(h.count("write_provider_cache"), 0);
      assert.equal(h.count("release_provider_request_lease"), 1);
      assert.equal(h.count("set_provider_request_cooldown"), 0);
    });
  }

  await test("HTTP failure can use explicitly authorized stale cache", async () => {
    const h = createHarness({
      cacheSequence: [cacheMiss(), cacheMiss(), makeCacheHit("stale")],
      adapter: async () => { throw new TcgapiTransportHttpError(503); },
    });
    const result = await h.execute({ allowStale: true });
    expectSuccess(result, "cache-stale");
    assert.equal(h.count("write_provider_cache"), 0);
    assert.equal(h.count("release_provider_request_lease"), 1);
  });

  await test("Rate limit preserves classification and shared cooldown", async () => {
    const h = createHarness({
      adapter: async () => {
        throw new ProviderServiceError("RATE_LIMITED", {
          retryAt: new Date(Date.now() + 120000).toISOString(),
        });
      },
    });
    const result = await h.execute();
    if (result.ok) assert.fail("Expected failure");
    assert.equal(result.code, "RATE_LIMITED");
    assert.equal(result.retryable, true);
    assert.ok(result.retryAt && Date.parse(result.retryAt) > Date.now());
    assert.equal(h.count("set_provider_request_cooldown"), 1);
    assert.equal(h.count("write_provider_cache"), 0);
    assert.equal(h.count("release_provider_request_lease"), 1);
    assert.equal(h.adapterCalls, 1);
  });

  await test("Cooldown RPC failure does not masquerade as upstream HTTP failure", async () => {
    const h = createHarness({
      failRpc: "set_provider_request_cooldown",
      adapter: async () => { throw new ProviderServiceError("RATE_LIMITED"); },
    });
    const result = await h.execute();
    if (result.ok) assert.fail("Expected failure");
    assert.equal(result.code, "INFRASTRUCTURE_ERROR");
    assert.equal(result.upstreamStatus, undefined);
    assert.equal(h.count("write_provider_cache"), 0);
    assert.equal(h.count("release_provider_request_lease"), 1);
  });

  assert.equal(passed + failed, 48);

  console.log(
    "\n===== PROVIDER SERVICE TEST SUMMARY ====="
  );

  console.log(
    `Total tests: ${passed + failed}`
  );

  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);

  console.log(
    "External provider requests: 0"
  );

  console.log(
    "Real Supabase requests: 0"
  );

  console.log(
    "Real database writes: 0"
  );

  if (failed > 0) {
    console.error(
      "\nFAIL - PROVIDER SERVICE REGRESSION TESTS"
    );

    process.exitCode = 1;
  } else {
    console.log(
      "\nPASS - ALL PROVIDER SERVICE REGRESSION TESTS"
    );
  }
}

/**
 * Prevent accidental real HTTP requests during
 * the offline regression suite.
 */
const originalFetch = globalThis.fetch;

globalThis.fetch = async () => {
  throw new Error(
    "Real network access is prohibited in this test suite."
  );
};

void main()
  .catch((error) => {
    console.error(
      "Unexpected test runner failure:",
      error
    );

    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
  });

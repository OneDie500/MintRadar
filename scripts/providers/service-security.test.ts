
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
  ProviderAdapterResponse,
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

const LEASE_KEY = `[${JSON.stringify(RESOURCE)}, ${IDENTITY.keyVersion}, ${JSON.stringify(IDENTITY.cacheKey)}]`;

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
  rpcOverride?: (name: RpcName, parameters: Record<string, unknown>) => Promise<unknown> | undefined;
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
      const override = options.rpcOverride?.(name, parameters);
      if (override !== undefined) return await override;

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

const response = (): ProviderAdapterResponse => ({
  payload: { ...PAYLOAD }, responseStatus: 200, providerProductId: "12345",
});
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function main() {
  for (const [label, overrides] of [
    ["Mismatched product metadata", { providerProductId: "99999" }],
    ["Missing product metadata", { providerProductId: undefined }],
  ] as const) {
    await test(`${label} rejected before RPC`, async () => {
      const h = createHarness();
      expectFailure(await h.execute(overrides), "INVALID_REQUEST");
      assert.equal(h.calls.length, 0);
      assert.equal(h.adapterCalls, 0);
    });
  }
  await test("Adapter cannot mutate authorized request", async () => {
    const h = createHarness({ adapter: async ({request}) => {
      assert.equal(Object.isFrozen(request), true);
      assert.equal(Object.isFrozen(request.requestParameters), true);
      assert.equal(Reflect.set(request, "cacheKey", "wrong"), false);
      assert.equal(Reflect.set(request.requestParameters!, "providerId", "99999"), false);
      return response();
    }});
    expectSuccess(await h.execute(), "provider-live");
    assert.deepEqual(h.calls.find(c => c.name === "write_provider_cache")?.parameters.p_request_parameters, PARAMETERS);
  });
  await test("Caller mutation after execution starts cannot change request", async () => {
    const params = {...PARAMETERS};
    const h = createHarness({adapter: async ({request}) => {
      assert.equal(request.requestParameters?.providerId, "12345");
      return response();
    }});
    const pending = h.execute({requestParameters: params});
    params.providerId = "99999";
    expectSuccess(await pending, "provider-live");
  });
  await test("Oversized upstream payload rejected", async () => {
    const h = createHarness({adapter: async () => ({...response(), payload: "x".repeat(2097152)})});
    expectFailure(await h.execute(), "INVALID_PROVIDER_RESPONSE");
    assert.equal(h.count("write_provider_cache"), 0);
    assert.equal(h.count("release_provider_request_lease"), 1);
  });
  await test("Oversized cached payload rejected", async () => {
    const h = createHarness({cacheSequence: [makeCacheHit("fresh", {payload: "x".repeat(2097152)})]});
    expectFailure(await h.execute(), "INFRASTRUCTURE_ERROR");
    assert.equal(h.adapterCalls, 0);
    assert.equal(h.count("consume_provider_request_quota"), 0);
  });
  await test("Upstream payload getter rejected without invocation", async () => {
    let invoked = false;
    const h = createHarness({adapter: async () => ({...response(), payload: {get price() {invoked = true; return 1;}}})});
    expectFailure(await h.execute(), "INVALID_PROVIDER_RESPONSE");
    assert.equal(invoked, false);
    assert.equal(h.count("write_provider_cache"), 0);
  });
  await test("Cached payload detached from RPC object", async () => {
    const payload = {...PAYLOAD};
    const h = createHarness({cacheSequence: [makeCacheHit("fresh", {payload})]});
    const result = await h.execute();
    assert.ok(result.ok);
    payload.marketPrice = 999;
    assert.deepEqual(result.payload, PAYLOAD);
  });
  await test("Live payload detached before cache write", async () => {
    const payload = {...PAYLOAD};
    const h = createHarness({adapter: async () => ({...response(), payload}), rpcOverride: name => {
      if (name === "write_provider_cache") {payload.marketPrice = 999; return Promise.resolve(true);}
    }});
    const result = await h.execute();
    assert.ok(result.ok);
    assert.deepEqual(result.payload, PAYLOAD);
    assert.deepEqual(h.calls.find(c => c.name === "write_provider_cache")?.parameters.p_response_payload, PAYLOAD);
  });
  for (const key of ["not-json", JSON.stringify([RESOURCE, 2, IDENTITY.cacheKey]), JSON.stringify(["wrong_resource", IDENTITY.keyVersion, IDENTITY.cacheKey]), JSON.stringify([RESOURCE, IDENTITY.keyVersion, "wrong-key"]), JSON.stringify([RESOURCE, IDENTITY.keyVersion, IDENTITY.cacheKey, "extra"])]) {
    await test(`Invalid lease key rejected: ${key}`, async () => {
      const h = createHarness({rpcOverride: name => name === "build_provider_cache_lease_key" ? Promise.resolve(key) : undefined});
      expectFailure(await h.execute(), "INFRASTRUCTURE_ERROR");
      assert.equal(h.count("acquire_provider_request_lease"), 0);
      assert.equal(h.adapterCalls, 0);
    });
  }
  await test("Database formatted lease key reused verbatim", async () => {
    const h = createHarness();
    expectSuccess(await h.execute(), "provider-live");
    for (const name of ["acquire_provider_request_lease", "release_provider_request_lease"]) assert.equal(h.calls.find(c => c.name === name)?.parameters.p_control_key, LEASE_KEY);
  });
  await test("Successful exhaustion establishes cooldown before cache write", async () => {
    const h = createHarness({adapter: async () => ({...response(), cooldown: {exhausted: true, retryAt: new Date(Date.now()+120000).toISOString()}})});
    const result = await h.execute();
    assert.ok(result.ok);
    assert.ok(result.providerCooldownUntil);
    assert.equal(h.count("set_provider_request_cooldown"), 1);
    assert.ok(h.events.indexOf("set_provider_request_cooldown") < h.events.indexOf("write_provider_cache"));
    assert.ok(Number(h.calls.find(c => c.name === "set_provider_request_cooldown")?.parameters.p_cooldown_seconds) >= 119);
    assert.deepEqual(h.calls.find(c => c.name === "write_provider_cache")?.parameters.p_response_payload, PAYLOAD);
  });
  await test("Successful exhaustion without reset uses minimum cooldown", async () => {
    const h = createHarness({adapter: async () => ({...response(), cooldown: {exhausted: true}})});
    expectSuccess(await h.execute(), "provider-live");
    assert.equal(h.calls.find(c => c.name === "set_provider_request_cooldown")?.parameters.p_cooldown_seconds, 60);
  });
  await test("Malformed cooldown rejected", async () => {
    const h = createHarness({adapter: async () => ({...response(), cooldown: {exhausted: true, retryAt: "invalid"}})});
    expectFailure(await h.execute(), "INVALID_PROVIDER_RESPONSE");
    assert.equal(h.count("set_provider_request_cooldown"), 0);
    assert.equal(h.count("write_provider_cache"), 0);
  });
  for (const malformed of [false, true]) {
    await test(`Cooldown ${malformed ? "malformed result" : "RPC failure"} fails closed`, async () => {
      const h = createHarness({adapter: async () => ({...response(), cooldown: {exhausted: true}}), ...(malformed ? {malformedRpc: "set_provider_request_cooldown" as const} : {failRpc: "set_provider_request_cooldown" as const})});
      expectFailure(await h.execute(), "INFRASTRUCTURE_ERROR");
      assert.equal(h.count("write_provider_cache"), 0);
      assert.equal(h.count("release_provider_request_lease"), 1);
    });
  }
  await test("Late noncooperative adapter response cannot write cache", async () => {
    let finish!: () => void;
    const finished = new Promise<void>(resolve => {finish = resolve;});
    let signal: AbortSignal | undefined;
    const h = createHarness({timeoutMs: 20, adapter: async context => {signal = context.signal; await sleep(80); finish(); return response();}});
    expectFailure(await h.execute(), "PROVIDER_TIMEOUT");
    assert.equal(signal?.aborted, true);
    await finished;
    await sleep(0);
    assert.equal(h.count("write_provider_cache"), 0);
    assert.equal(h.adapterCalls, 1);
  });
  await test("Lease safety margin blocks quota and upstream", async () => {
    const h = createHarness({policy: {request_lease_seconds: 5}});
    expectFailure(await h.execute(), "LEASE_INVALIDATED");
    assert.equal(h.count("consume_provider_request_quota"), 0);
    assert.equal(h.adapterCalls, 0);
    assert.equal(h.count("release_provider_request_lease"), 1);
  });
  for (const phase of ["consume_provider_request_quota", "write_provider_cache", "release_provider_request_lease"] as const) {
    await test(`Lease deadline exceeded during ${phase}`, async () => {
      const h = createHarness({policy: {request_lease_seconds: 6}, rpcOverride: name => name === phase ? sleep(1100).then(() => true) : undefined});
      expectFailure(await h.execute(), "LEASE_INVALIDATED");
      assert.equal(h.count("release_provider_request_lease"), 1);
      if (phase === "consume_provider_request_quota") {assert.equal(h.adapterCalls, 0); assert.equal(h.count("write_provider_cache"), 0);}
    });
  }
  await test("No network access attempted", async () => assert.equal(networkAttempts, 0));
  console.log(`\n===== SERVICE SECURITY TEST SUMMARY =====\nTotal tests: ${passed+failed}\nPassed: ${passed}\nFailed: ${failed}\nNetwork attempts: ${networkAttempts}`);
  if (failed || networkAttempts) process.exitCode = 1;
  else console.log("PASS - ALL SERVICE SECURITY TESTS");
}
let networkAttempts = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {networkAttempts++; throw new Error("Network forbidden");};
void main().catch(error => {console.error(error); process.exitCode = 1;}).finally(() => {globalThis.fetch = originalFetch;});

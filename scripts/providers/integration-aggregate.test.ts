
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { buildProviderCacheKey } from "../../lib/providers/cache-key";
import { UniversalProviderService } from "../../lib/providers/service";
import type {
  ProviderRequest,
  ProviderAdapter,
} from "../../lib/providers/types";

loadEnvConfig(process.cwd(), true);

const PROVIDER =
  "mintradar_aggregate_integration_test_only";

const ATTEMPTS = [
  { resourceType: "market_price", allowed: true },
  { resourceType: "market_price", allowed: true },
  { resourceType: "card_identity", allowed: true },
  { resourceType: "card_identity", allowed: false },
  { resourceType: "market_price", allowed: false },
] as const;

async function main() {
  const projectUrl = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
  );

  assert.equal(
    projectUrl.origin,
    "https://frkkzhjafpfjexcvppnz.supabase.co",
    "Unexpected Supabase project"
  );

  const service = new UniversalProviderService();

  let adapterCalls = 0;
  let allowedRequests = 0;
  let deniedRequests = 0;

  const resourceCalls: Record<string, number> = {
    market_price: 0,
    card_identity: 0,
  };

  const adapter: ProviderAdapter = async ({ request }) => {
    adapterCalls++;

    resourceCalls[request.resourceType] =
      (resourceCalls[request.resourceType] ?? 0) + 1;

    return {
      payload: {
        cardId: request.providerProductId ?? "",
        resourceType: request.resourceType,
        name: "Fictional Aggregate Test Card",
        simulated: true,
      },
      responseStatus: 200,
      providerProductId: request.providerProductId ?? null,
      providerDataAsOf: null,
    };
  };

  console.log("\n===== REAL AGGREGATE QUOTA INTEGRATION =====\n");
  console.log("Provider:", PROVIDER);
  console.log("Market price quota: 5/hour");
  console.log("Card identity quota: 5/hour");
  console.log("Shared aggregate quota: 3/hour");
  console.log("Persistent caching: disabled");

  for (const [index, attempt] of ATTEMPTS.entries()) {
    const productId = `fictional-${randomUUID()}`;

    const parameters = {
      providerId: productId,
      printing: "Normal",
      listingType: "raw",
    };

    const identity = buildProviderCacheKey({
      provider: PROVIDER,
      resourceType: attempt.resourceType,
      parameters,
    });

    const request: ProviderRequest = {
      ...identity,
      requestParameters: parameters,
      providerProductId: productId,
      allowStale: false,
    };

    const callsBefore = adapterCalls;

    const result = await service.execute(
      request,
      adapter
    );

    console.log(
      `\nREQUEST #${index + 1} - ${attempt.resourceType}:`
    );

    console.log(JSON.stringify(result, null, 2));

    if (attempt.allowed) {
      assert.equal(
        result.ok,
        true,
        "Request should be authorized"
      );

      if (!result.ok) {
        throw new Error("Authorized request failed");
      }

      assert.equal(result.source, "provider-live");
      assert.equal(result.cacheStored, false);
      assert.equal(result.refreshRequired, false);
      assert.equal(result.providerProductId, productId);

      assert.equal(
        adapterCalls,
        callsBefore + 1
      );

      assert.deepEqual(result.payload, {
        cardId: productId,
        resourceType: attempt.resourceType,
        name: "Fictional Aggregate Test Card",
        simulated: true,
      });

      allowedRequests++;

      console.log(
        `PASS - ${attempt.resourceType} authorized`
      );
    } else {
      assert.equal(
        result.ok,
        false,
        "Shared aggregate quota should block request"
      );

      if (result.ok) {
        throw new Error(
          "Aggregate quota enforcement failed"
        );
      }

      assert.equal(result.code, "QUOTA_DENIED");
      assert.equal(result.retryable, true);

      assert.equal(
        adapterCalls,
        callsBefore,
        "Denied request executed adapter"
      );

      deniedRequests++;

      console.log(
        `PASS - ${attempt.resourceType} blocked by quota`
      );
    }
  }

  assert.equal(allowedRequests, 3);
  assert.equal(deniedRequests, 2);
  assert.equal(adapterCalls, 3);

  assert.equal(resourceCalls.market_price, 2);
  assert.equal(resourceCalls.card_identity, 1);

  assert.ok(resourceCalls.market_price < 5);
  assert.ok(resourceCalls.card_identity < 5);

  console.log("\nPASS - Cross-resource authorization");
  console.log("PASS - Shared aggregate quota enforced");
  console.log("PASS - Market price blocked below individual limit");
  console.log("PASS - Card identity blocked below individual limit");
  console.log("PASS - Excess adapter executions prevented");
  console.log("PASS - Persistent storage disabled");

  console.log("\n===== INTEGRATION SUMMARY =====");
  console.log("Total request attempts:", ATTEMPTS.length);
  console.log("Authorized requests:", allowedRequests);
  console.log("Denied requests:", deniedRequests);
  console.log("Simulated adapter calls:", adapterCalls);
  console.log("Market price calls:", resourceCalls.market_price);
  console.log("Card identity calls:", resourceCalls.card_identity);
  console.log("External provider calls: 0");
  console.log("TCG API credits consumed: 0");
  console.log("PASS - AGGREGATE QUOTA INTEGRATION");
}

main().catch((error) => {
  console.error(
    "FAIL - AGGREGATE QUOTA INTEGRATION",
    error
  );

  process.exitCode = 1;
});

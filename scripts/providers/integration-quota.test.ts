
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

const PROVIDER = "mintradar_quota_integration_test_only";
const RESOURCE = "market_price";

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
  let cacheWrites = 0;

  const adapter: ProviderAdapter = async ({ request }) => {
    adapterCalls++;

    return {
      payload: {
        cardId: request.providerProductId ?? "",
        name: "Fictional Quota Test Card",
        marketPrice: 25.5,
        currency: "USD",
        simulated: true,
      },
      responseStatus: 200,
      providerProductId: request.providerProductId ?? null,
      providerDataAsOf: null,
    };
  };

  console.log("\n===== REAL QUOTA INTEGRATION =====\n");
  console.log("Provider:", PROVIDER);
  console.log("Resource:", RESOURCE);
  console.log("Expected resource quota: 2/hour");
  console.log("Expected aggregate quota: 10/hour");
  console.log("Persistent caching: disabled");

  for (let attempt = 1; attempt <= 4; attempt++) {
    const productId = `fictional-${randomUUID()}`;

    const parameters = {
      providerId: productId,
      printing: "Normal",
      listingType: "raw",
    };

    const identity = buildProviderCacheKey({
      provider: PROVIDER,
      resourceType: RESOURCE,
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

    console.log(`\nREQUEST #${attempt}:`);
    console.log(JSON.stringify(result, null, 2));

    if (attempt <= 2) {
      assert.equal(
        result.ok,
        true,
        `Request ${attempt} should be authorized`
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
        name: "Fictional Quota Test Card",
        marketPrice: 25.5,
        currency: "USD",
        simulated: true,
      });

      allowedRequests++;

      if (result.cacheStored) {
        cacheWrites++;
      }

      console.log(
        `PASS - Request ${attempt} authorized without storage`
      );
    } else {
      assert.equal(
        result.ok,
        false,
        `Request ${attempt} should be denied`
      );

      if (result.ok) {
        throw new Error("Quota enforcement failed");
      }

      assert.equal(result.code, "QUOTA_DENIED");
      assert.equal(result.retryable, true);

      assert.equal(
        adapterCalls,
        callsBefore,
        "Denied request executed the adapter"
      );

      deniedRequests++;

      console.log(
        `PASS - Request ${attempt} blocked by quota`
      );
    }
  }

  assert.equal(allowedRequests, 2);
  assert.equal(deniedRequests, 2);
  assert.equal(adapterCalls, 2);
  assert.equal(cacheWrites, 0);

  console.log("\nPASS - Authorized live-only execution");
  console.log("PASS - Persistent storage disabled");
  console.log("PASS - Resource quota enforced");
  console.log("PASS - Excess adapter executions prevented");

  console.log("\n===== INTEGRATION SUMMARY =====");
  console.log("Total request attempts: 4");
  console.log("Authorized requests:", allowedRequests);
  console.log("Denied requests:", deniedRequests);
  console.log("Simulated adapter calls:", adapterCalls);
  console.log("Cache writes:", cacheWrites);
  console.log("External provider calls: 0");
  console.log("TCG API credits consumed: 0");
  console.log("PASS - QUOTA ENFORCEMENT INTEGRATION");
}

main().catch((error) => {
  console.error("FAIL - QUOTA INTEGRATION", error);
  process.exitCode = 1;
});

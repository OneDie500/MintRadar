
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { buildProviderCacheKey } from "../../lib/providers/cache-key";
import { UniversalProviderService } from "../../lib/providers/service";
import { ProviderServiceError } from "../../lib/providers/errors";
import type {
  ProviderRequest,
  ProviderAdapter,
} from "../../lib/providers/types";

loadEnvConfig(process.cwd(), true);

const PROVIDER =
  "mintradar_stale_integration_test_only";

function createRequest(
  resourceType: string,
  productId: string,
  allowStale: boolean
): ProviderRequest {
  const parameters = {
    providerId: productId,
    printing: "Normal",
    listingType: "raw",
  };

  return {
    ...buildProviderCacheKey({
      provider: PROVIDER,
      resourceType,
      parameters,
    }),
    requestParameters: parameters,
    providerProductId: productId,
    allowStale,
  };
}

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

  const productId = `fictional-${randomUUID()}`;
  const uncachedId = `fictional-${randomUUID()}`;

  let adapterCalls = 0;
  let successfulAdapterCalls = 0;
  let rateLimitedAdapterCalls = 0;
  let unexpectedAdapterCalls = 0;

  const payload = {
    cardId: productId,
    name: "Fictional Stale Cache Test Card",
    marketPrice: 25.5,
    currency: "USD",
    simulated: true,
  };

  const successfulAdapter: ProviderAdapter = async () => {
    adapterCalls++;
    successfulAdapterCalls++;

    return {
      payload,
      responseStatus: 200,
      providerProductId: productId,
      providerDataAsOf: null,
    };
  };

  const rateLimitedAdapter: ProviderAdapter = async () => {
    adapterCalls++;
    rateLimitedAdapterCalls++;

    throw new ProviderServiceError(
      "RATE_LIMITED",
      {
        retryAt: new Date(
          Date.now() + 300_000
        ).toISOString(),
      }
    );
  };

  const blockedAdapter: ProviderAdapter = async () => {
    adapterCalls++;
    unexpectedAdapterCalls++;

    throw new Error(
      "Cooldown failed to prevent adapter execution"
    );
  };

  console.log(
    "\n===== STALE CACHE AND COOLDOWN INTEGRATION =====\n"
  );

  console.log("Provider:", PROVIDER);
  console.log("Test product:", productId);
  console.log("Freshness: 0 seconds");
  console.log("Retention: 1800 seconds");

  // STEP 1: Populate persistent cache.

  const first = await service.execute(
    createRequest("market_price", productId, false),
    successfulAdapter
  );

  console.log("\nSTEP 1 - POPULATE CACHE:");
  console.log(JSON.stringify(first, null, 2));

  assert.equal(first.ok, true);

  if (!first.ok) {
    throw new Error("Initial cache population failed");
  }

  assert.equal(first.source, "provider-live");
  assert.equal(first.cacheStored, true);
  assert.deepEqual(first.payload, payload);
  assert.equal(adapterCalls, 1);

  console.log("PASS - Persistent cache populated");

  // STEP 2: Refresh stale data and simulate rate limit.

  const second = await service.execute(
    createRequest("market_price", productId, true),
    rateLimitedAdapter
  );

  console.log("\nSTEP 2 - RATE LIMIT AND STALE FALLBACK:");
  console.log(JSON.stringify(second, null, 2));

  assert.equal(second.ok, true);

  if (!second.ok) {
    throw new Error("Stale fallback failed");
  }

  assert.equal(second.source, "cache-stale");
  assert.equal(second.cacheStored, true);
  assert.equal(second.refreshRequired, true);
  assert.deepEqual(second.payload, payload);

  assert.equal(
    Date.parse(second.fetchedAt),
    Date.parse(first.fetchedAt)
  );

  assert.equal(adapterCalls, 2);
  assert.equal(rateLimitedAdapterCalls, 1);

  console.log("PASS - Simulated rate limit handled");
  console.log("PASS - Stale cache fallback");
  console.log("PASS - Original payload preserved");
  console.log("PASS - Original fetch timestamp preserved");
  console.log("PASS - Stale response explicitly identified");

  // STEP 3: Same resource during shared cooldown.

  const third = await service.execute(
    createRequest("market_price", productId, true),
    blockedAdapter
  );

  console.log("\nSTEP 3 - STALE CACHE DURING COOLDOWN:");
  console.log(JSON.stringify(third, null, 2));

  assert.equal(third.ok, true);

  if (!third.ok) {
    throw new Error("Cooldown stale fallback failed");
  }

  assert.equal(third.source, "cache-stale");
  assert.equal(third.refreshRequired, true);
  assert.equal(third.cacheStored, true);
  assert.deepEqual(third.payload, payload);
  assert.equal(adapterCalls, 2);

  console.log("PASS - Stale response available during cooldown");
  console.log("PASS - Additional adapter execution prevented");

  // STEP 4: Caller explicitly prohibits stale data.

  const fourth = await service.execute(
    createRequest("market_price", productId, false),
    blockedAdapter
  );

  console.log("\nSTEP 4 - STALE DATA PROHIBITED:");
  console.log(JSON.stringify(fourth, null, 2));

  assert.equal(fourth.ok, false);

  if (fourth.ok) {
    throw new Error("Prohibited stale response returned");
  }

  assert.equal(fourth.code, "QUOTA_DENIED");
  assert.equal(adapterCalls, 2);

  console.log("PASS - Caller stale preference respected");

  // STEP 5: Another resource shares provider cooldown.

  const fifth = await service.execute(
    createRequest("card_identity", productId, true),
    blockedAdapter
  );

  console.log("\nSTEP 5 - CROSS-RESOURCE COOLDOWN:");
  console.log(JSON.stringify(fifth, null, 2));

  assert.equal(fifth.ok, false);

  if (fifth.ok) {
    throw new Error("Cross-resource cooldown failed");
  }

  assert.equal(fifth.code, "QUOTA_DENIED");
  assert.equal(adapterCalls, 2);

  console.log("PASS - Shared provider cooldown enforced");
  console.log("PASS - Cross-resource adapter blocked");

  // STEP 6: Uncached product during cooldown.

  const sixth = await service.execute(
    createRequest("market_price", uncachedId, true),
    blockedAdapter
  );

  console.log("\nSTEP 6 - UNCACHED PRODUCT DURING COOLDOWN:");
  console.log(JSON.stringify(sixth, null, 2));

  assert.equal(sixth.ok, false);

  if (sixth.ok) {
    throw new Error("Uncached product unexpectedly succeeded");
  }

  assert.equal(sixth.code, "QUOTA_DENIED");
  assert.equal(adapterCalls, 2);

  console.log("PASS - Uncached request correctly blocked");
  console.log("PASS - No unrelated cached payload returned");

  assert.equal(successfulAdapterCalls, 1);
  assert.equal(rateLimitedAdapterCalls, 1);
  assert.equal(unexpectedAdapterCalls, 0);
  assert.equal(adapterCalls, 2);

  console.log("\n===== INTEGRATION SUMMARY =====");
  console.log("Total request attempts: 6");
  console.log("Successful simulated adapter calls:", successfulAdapterCalls);
  console.log("Rate-limited simulated adapter calls:", rateLimitedAdapterCalls);
  console.log("Total simulated adapter calls:", adapterCalls);
  console.log("Unexpected adapter calls:", unexpectedAdapterCalls);
  console.log("Stale cache responses: 2");
  console.log("Correctly denied requests: 3");
  console.log("External provider calls: 0");
  console.log("TCG API credits consumed: 0");
  console.log("PASS - STALE CACHE AND COOLDOWN INTEGRATION");
}

main().catch((error) => {
  console.error(
    "FAIL - STALE CACHE AND COOLDOWN INTEGRATION",
    error
  );

  process.exitCode = 1;
});

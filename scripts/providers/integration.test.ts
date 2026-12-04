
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

const PROVIDER = "mintradar_integration_test_only";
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

  const payload = {
    cardId: productId,
    name: "Fictional Integration Test Card",
    printing: "Normal",
    marketPrice: 25.5,
    currency: "USD",
    simulated: true,
  };

  let adapterCalls = 0;

  const adapter: ProviderAdapter = async () => {
    adapterCalls++;

    return {
      payload,
      responseStatus: 200,
      providerProductId: productId,
      providerDataAsOf: null,
    };
  };

  const service = new UniversalProviderService();

  console.log("\n===== REAL SUPABASE INTEGRATION =====\n");
  console.log("Test product:", productId);
  console.log("Cache key:", identity.cacheKey);

  const first = await service.execute(request, adapter);

  console.log("\nFIRST RESPONSE:");
  console.log(JSON.stringify(first, null, 2));

  assert.equal(first.ok, true);

  if (!first.ok) {
    throw new Error("First request failed");
  }

  assert.equal(first.source, "provider-live");
  assert.equal(first.cacheStored, true);
  assert.deepEqual(first.payload, payload);
  assert.equal(adapterCalls, 1);

  console.log("PASS - Live simulated request");
  console.log("PASS - Persistent cache write");

  const second = await service.execute(request, adapter);

  console.log("\nSECOND RESPONSE:");
  console.log(JSON.stringify(second, null, 2));

  assert.equal(second.ok, true);

  if (!second.ok) {
    throw new Error("Second request failed");
  }

  assert.equal(second.source, "cache-fresh");
  assert.equal(second.cacheStored, true);
  assert.equal(second.refreshRequired, false);
  assert.deepEqual(second.payload, payload);

  const firstTimestamp = Date.parse(first.fetchedAt);
  const secondTimestamp = Date.parse(second.fetchedAt);

  assert.ok(
    Number.isFinite(firstTimestamp),
    "Invalid live response timestamp"
  );

  assert.ok(
    Number.isFinite(secondTimestamp),
    "Invalid cached response timestamp"
  );

  assert.equal(
    secondTimestamp,
    firstTimestamp,
    "Cached fetch timestamp differs from original"
  );

  assert.equal(adapterCalls, 1);

  console.log("PASS - Persistent cache read");
  console.log("PASS - Exact payload preserved");
  console.log("PASS - Valid timestamp formats");
  console.log("PASS - Original fetch timestamp preserved");
  console.log("PASS - Duplicate upstream request avoided");

  console.log("\n===== INTEGRATION SUMMARY =====");
  console.log("Simulated adapter calls:", adapterCalls);
  console.log("External provider calls: 0");
  console.log("TCG API credits consumed: 0");
  console.log("PASS - CACHE LIFECYCLE INTEGRATION");
}

main().catch((error) => {
  console.error("FAIL - INTEGRATION TEST", error);
  process.exitCode = 1;
});

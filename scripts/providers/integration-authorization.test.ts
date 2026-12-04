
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

async function main() {
  const projectUrl = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
  );

  assert.equal(
    projectUrl.origin,
    "https://frkkzhjafpfjexcvppnz.supabase.co",
    "Unexpected Supabase project"
  );

  const provider = `mintradar-denied-test-${randomUUID()}`;
  const resourceType = "market_price";
  const productId = `fictional-${randomUUID()}`;

  const parameters = {
    providerId: productId,
    printing: "Normal",
    listingType: "raw",
  };

  const identity = buildProviderCacheKey({
    provider,
    resourceType,
    parameters,
  });

  const request: ProviderRequest = {
    ...identity,
    requestParameters: parameters,
    providerProductId: productId,
    allowStale: false,
  };

  let adapterCalls = 0;

  const adapter: ProviderAdapter = async () => {
    adapterCalls++;

    throw new Error(
      "Unauthorized adapter execution"
    );
  };

  const service = new UniversalProviderService();

  console.log("\n===== AUTHORIZATION INTEGRATION =====\n");
  console.log("Unconfigured provider:", provider);

  const result = await service.execute(
    request,
    adapter
  );

  console.log(JSON.stringify(result, null, 2));

  assert.equal(result.ok, false);

  if (result.ok) {
    throw new Error(
      "Unauthorized request unexpectedly succeeded"
    );
  }

  assert.equal(result.code, "POLICY_MISSING");
  assert.equal(result.retryable, false);
  assert.equal(adapterCalls, 0);

  console.log("PASS - Missing policy detected");
  console.log("PASS - Unauthorized request rejected");
  console.log("PASS - Automatic retry prohibited");
  console.log("PASS - Adapter execution prevented");

  console.log("\n===== INTEGRATION SUMMARY =====");
  console.log("Simulated adapter calls:", adapterCalls);
  console.log("External provider calls: 0");
  console.log("TCG API credits consumed: 0");
  console.log("PASS - DEFAULT DENY INTEGRATION");
}

main().catch((error) => {
  console.error("FAIL - AUTHORIZATION INTEGRATION", error);
  process.exitCode = 1;
});

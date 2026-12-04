
import "server-only";

import assert from "node:assert/strict";

import {
  ProviderServiceError,
  providerFailure,
} from "../../lib/providers/errors";

import {
  TcgapiTransportHttpError,
} from "../../lib/providers/tcgapi-transport";

const identity = {
  provider: "tcgapi",
  resourceType: "sold_comps",
};

let passed = 0;
let failed = 0;

function test(name: string, run: () => void) {
  try {
    run();
    passed++;
    console.log(`PASS - ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL - ${name}`, error);
  }
}

for (const status of [402, 403, 404, 500, 503]) {
  test(`HTTP ${status} survives failure conversion`, () => {
    const result = providerFailure(
      identity,
      new TcgapiTransportHttpError(status)
    );

    assert.equal(result.ok, false);
    assert.equal(result.code, "PROVIDER_REQUEST_FAILED");
    assert.equal(result.upstreamStatus, status);
    assert.equal(result.retryable, false);
  });
}

for (const status of [NaN, Infinity, -1, 200, 299, 600, 403.5]) {
  test(`Invalid HTTP status rejected: ${status}`, () => {
    const result = providerFailure(
      identity,
      new ProviderServiceError("PROVIDER_REQUEST_FAILED", {
        upstreamStatus: status,
      })
    );

    assert.equal(result.upstreamStatus, undefined);
  });
}

test("Network failure has no invented HTTP status", () => {
  const result = providerFailure(
    identity,
    new ProviderServiceError("PROVIDER_REQUEST_FAILED")
  );

  assert.equal(result.upstreamStatus, undefined);
});

test("Timeout preserves standardized classification", () => {
  const result = providerFailure(
    identity,
    new ProviderServiceError("PROVIDER_TIMEOUT")
  );

  assert.equal(result.code, "PROVIDER_TIMEOUT");
  assert.equal(result.retryable, true);
  assert.equal(result.upstreamStatus, undefined);
});

test("Rate limit preserves retry timestamp", () => {
  const retryAt = new Date(Date.now() + 60000).toISOString();

  const result = providerFailure(
    identity,
    new ProviderServiceError("RATE_LIMITED", {
      retryAt,
    })
  );

  assert.equal(result.code, "RATE_LIMITED");
  assert.equal(result.retryable, true);
  assert.equal(result.retryAt, retryAt);
});

test("Policy failures cannot inherit upstream status", () => {
  const result = providerFailure(
    identity,
    new ProviderServiceError("POLICY_CHANGED", {
      upstreamStatus: 403,
    })
  );

  assert.equal(result.code, "POLICY_CHANGED");
  assert.equal(result.upstreamStatus, undefined);
});

test("Unknown errors cannot leak sensitive details", () => {
  const result = providerFailure(
    identity,
    new Error("FICTIONAL_SECRET_API_KEY")
  );

  assert.equal(result.code, "INFRASTRUCTURE_ERROR");
  assert.equal(result.upstreamStatus, undefined);
  assert.equal(
    JSON.stringify(result).includes("FICTIONAL_SECRET_API_KEY"),
    false
  );
});

test("Transport rejects invalid status safely", () => {
  const result = providerFailure(
    identity,
    new TcgapiTransportHttpError(999)
  );

  assert.equal(result.upstreamStatus, 502);
});

console.log("\n================================");
console.log("ERROR PROPAGATION TEST RESULTS");
console.log("================================");
console.log(`PASSED: ${passed}`);
console.log(`FAILED: ${failed}`);
console.log(`TOTAL: ${passed + failed}`);
console.log("REAL EXTERNAL REQUESTS: 0");
console.log("DATABASE OPERATIONS: 0");

assert.equal(passed + failed, 18);
assert.equal(failed, 0);

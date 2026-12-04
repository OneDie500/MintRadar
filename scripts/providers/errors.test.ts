
import assert from "node:assert/strict";

import {
  ProviderServiceError,
  normalizeProviderError,
  providerFailure,
  policyBlockError,
} from "../../lib/providers/errors";

import type {
  ProviderFailureCode,
} from "../../lib/providers/types";

/**
 * MintRadar — Offline Provider Error Tests
 *
 * Zero external provider requests.
 * Zero Supabase requests.
 * Zero database writes.
 */

let passed = 0;
let failed = 0;

function test(
  name: string,
  execute: () => void
): void {
  try {
    execute();

    passed++;

    console.log(`PASS - ${name}`);
  } catch (error) {
    failed++;

    console.error(`FAIL - ${name}`);
    console.error(error);
  }
}

const identity = {
  provider: "simulated_provider",
  resourceType: "market_price",
};

const failureCodes: ProviderFailureCode[] = [
  "INVALID_REQUEST",
  "INVALID_PROVIDER_RESPONSE",
  "POLICY_MISSING",
  "PROVIDER_DISABLED",
  "LICENSING_NOT_VERIFIED",
  "REQUEST_NOT_AUTHORIZED",
  "LEASE_UNAVAILABLE",
  "LEASE_INVALIDATED",
  "QUOTA_DENIED",
  "RATE_LIMITED",
  "PROVIDER_TIMEOUT",
  "PROVIDER_REQUEST_FAILED",
  "POLICY_CHANGED",
  "CACHE_WRITE_REJECTED",
  "INFRASTRUCTURE_ERROR",
];

const retryableCodes =
  new Set<ProviderFailureCode>([
    "LEASE_UNAVAILABLE",
    "QUOTA_DENIED",
    "RATE_LIMITED",
    "PROVIDER_TIMEOUT",
    "INFRASTRUCTURE_ERROR",
  ]);

console.log(
  "\n===== MINT RADAR PROVIDER ERROR TESTS =====\n"
);

for (const code of failureCodes) {
  test(`Valid error definition: ${code}`, () => {
    const error =
      new ProviderServiceError(code);

    assert.equal(error.code, code);

    assert.equal(
      error.name,
      "ProviderServiceError"
    );

    assert.ok(
      error.message.length > 0
    );

    assert.equal(
      error.retryable,
      retryableCodes.has(code)
    );

    assert.equal(
      error.retryAt,
      null
    );

    assert.ok(
      error instanceof Error
    );
  });
}

test("Explicit retryable override is supported", () => {
  const error =
    new ProviderServiceError(
      "RATE_LIMITED",
      {
        retryable: false,
      }
    );

  assert.equal(
    error.retryable,
    false
  );
});

test("Valid retry timestamp is preserved", () => {
  const retryAt =
    "2030-01-01T12:00:00.000Z";

  const error =
    new ProviderServiceError(
      "RATE_LIMITED",
      { retryAt }
    );

  assert.equal(
    error.retryAt,
    retryAt
  );
});

test("Retry timestamp is normalized to UTC", () => {
  const error =
    new ProviderServiceError(
      "RATE_LIMITED",
      {
        retryAt:
          "2030-01-01T05:00:00-07:00",
      }
    );

  assert.equal(
    error.retryAt,
    "2030-01-01T12:00:00.000Z"
  );
});

test("Invalid retry timestamp is rejected", () => {
  const error =
    new ProviderServiceError(
      "RATE_LIMITED",
      {
        retryAt: "invalid-date",
      }
    );

  assert.equal(
    error.retryAt,
    null
  );
});

test("Empty retry timestamp is rejected", () => {
  const error =
    new ProviderServiceError(
      "RATE_LIMITED",
      {
        retryAt: "   ",
      }
    );

  assert.equal(
    error.retryAt,
    null
  );
});

test("Null retry timestamp is supported", () => {
  const error =
    new ProviderServiceError(
      "RATE_LIMITED",
      {
        retryAt: null,
      }
    );

  assert.equal(
    error.retryAt,
    null
  );
});

test("Known provider errors are preserved", () => {
  const original =
    new ProviderServiceError(
      "QUOTA_DENIED"
    );

  assert.equal(
    normalizeProviderError(original),
    original
  );
});

test("Unknown errors are sanitized", () => {
  const error =
    normalizeProviderError(
      new Error(
        "fictional-secret-credential"
      )
    );

  assert.equal(
    error.code,
    "INFRASTRUCTURE_ERROR"
  );

  assert.ok(
    !error.message.includes(
      "fictional-secret-credential"
    )
  );
});

test("Thrown strings are sanitized", () => {
  const error =
    normalizeProviderError(
      "fictional-sensitive-response"
    );

  assert.equal(
    error.code,
    "INFRASTRUCTURE_ERROR"
  );

  assert.ok(
    !error.message.includes(
      "fictional-sensitive-response"
    )
  );
});

test("Unknown objects are sanitized", () => {
  const error =
    normalizeProviderError({
      message: "fictional-secret",
      code: "UNEXPECTED_CODE",
    });

  assert.equal(
    error.code,
    "INFRASTRUCTURE_ERROR"
  );

  assert.ok(
    !error.message.includes(
      "fictional-secret"
    )
  );
});

test("Null errors fail closed", () => {
  assert.equal(
    normalizeProviderError(null).code,
    "INFRASTRUCTURE_ERROR"
  );
});

test("Undefined errors fail closed", () => {
  assert.equal(
    normalizeProviderError(undefined).code,
    "INFRASTRUCTURE_ERROR"
  );
});

test("Failure result preserves request identity", () => {
  const result =
    providerFailure(
      identity,
      new ProviderServiceError(
        "QUOTA_DENIED"
      )
    );

  assert.equal(result.ok, false);

  assert.equal(
    result.provider,
    identity.provider
  );

  assert.equal(
    result.resourceType,
    identity.resourceType
  );

  assert.equal(
    result.code,
    "QUOTA_DENIED"
  );

  assert.equal(
    result.retryable,
    true
  );
});

test("Failure result preserves retry timestamp", () => {
  const retryAt =
    "2030-01-01T12:00:00.000Z";

  const result =
    providerFailure(
      identity,
      new ProviderServiceError(
        "RATE_LIMITED",
        { retryAt }
      )
    );

  assert.equal(
    result.retryAt,
    retryAt
  );
});

test("Failure result does not expose arbitrary errors", () => {
  const result =
    providerFailure(
      identity,
      new Error(
        "fictional-database-credential"
      )
    );

  assert.equal(
    result.code,
    "INFRASTRUCTURE_ERROR"
  );

  assert.ok(
    !JSON.stringify(result).includes(
      "fictional-database-credential"
    )
  );
});

const policyCases: Array<
  [unknown, ProviderFailureCode]
> = [
  [
    "policy_missing",
    "POLICY_MISSING",
  ],
  [
    "provider_disabled",
    "PROVIDER_DISABLED",
  ],
  [
    "licensing_not_verified",
    "LICENSING_NOT_VERIFIED",
  ],
  [
    "resource_quota_not_configured",
    "REQUEST_NOT_AUTHORIZED",
  ],
  [
    "aggregate_quota_policy_missing",
    "REQUEST_NOT_AUTHORIZED",
  ],
  [
    "aggregate_quota_not_configured",
    "REQUEST_NOT_AUTHORIZED",
  ],
  [
    "aggregate_quota_disabled",
    "REQUEST_NOT_AUTHORIZED",
  ],
  [
    "unknown_policy_reason",
    "REQUEST_NOT_AUTHORIZED",
  ],
  [
    null,
    "REQUEST_NOT_AUTHORIZED",
  ],
  [
    undefined,
    "REQUEST_NOT_AUTHORIZED",
  ],
];

for (const [reason, expected] of policyCases) {
  test(
    `Policy denial mapping: ${String(reason)}`,
    () => {
      const error =
        policyBlockError(reason);

      assert.equal(
        error.code,
        expected
      );

      assert.equal(
        error.retryable,
        false
      );
    }
  );
}

console.log(
  "\n===== PROVIDER ERROR TEST SUMMARY ====="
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
  "Supabase requests: 0"
);

console.log(
  "Database writes: 0"
);

if (failed > 0) {
  console.error(
    "\nFAIL - PROVIDER ERROR REGRESSION TESTS"
  );

  process.exitCode = 1;
} else {
  console.log(
    "\nPASS - ALL PROVIDER ERROR REGRESSION TESTS"
  );
}


import assert from "node:assert/strict";

import {
  buildProviderCacheKey,
  canonicalizeProviderParameters,
  PROVIDER_CACHE_KEY_VERSION,
} from "../../lib/providers/cache-key";

import type {
  JsonObject,
} from "../../lib/providers/types";

/**
 * MintRadar — Offline Cache Key Regression Tests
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

function key(
  parameters: JsonObject,
  provider = "simulated_provider",
  resourceType = "market_price",
  keyVersion = PROVIDER_CACHE_KEY_VERSION
): string {
  return buildProviderCacheKey({
    provider,
    resourceType,
    parameters,
    keyVersion,
  }).cacheKey;
}

console.log(
  "\n===== MINT RADAR CACHE KEY TESTS =====\n"
);

test("Default key version is valid", () => {
  assert.equal(
    PROVIDER_CACHE_KEY_VERSION,
    1
  );
});

test("Identical requests produce identical keys", () => {
  assert.equal(
    key({ cardId: "12345" }),
    key({ cardId: "12345" })
  );
});

test("Object parameter order does not affect identity", () => {
  assert.equal(
    key({
      cardId: "12345",
      printing: "Normal",
      listingType: "raw",
    }),
    key({
      listingType: "raw",
      printing: "Normal",
      cardId: "12345",
    })
  );
});

test("Nested object order does not affect identity", () => {
  assert.equal(
    key({
      selection: {
        company: "PSA",
        grade: "10",
      },
    }),
    key({
      selection: {
        grade: "10",
        company: "PSA",
      },
    })
  );
});

test("Different providers produce different keys", () => {
  assert.notEqual(
    key({ cardId: "12345" }, "provider_a"),
    key({ cardId: "12345" }, "provider_b")
  );
});

test("Different resource types produce different keys", () => {
  assert.notEqual(
    key(
      { cardId: "12345" },
      "simulated_provider",
      "market_price"
    ),
    key(
      { cardId: "12345" },
      "simulated_provider",
      "price_history"
    )
  );
});

test("Different card IDs produce different keys", () => {
  assert.notEqual(
    key({ cardId: "12345" }),
    key({ cardId: "12346" })
  );
});

test("Different languages produce different keys", () => {
  assert.notEqual(
    key({ cardId: "12345", language: "EN" }),
    key({ cardId: "12345", language: "JP" })
  );
});

test("Different printings produce different keys", () => {
  assert.notEqual(
    key({ printing: "Normal" }),
    key({ printing: "Reverse Holo" })
  );
});

test("Raw and graded listings remain separate", () => {
  assert.notEqual(
    key({ listingType: "raw" }),
    key({ listingType: "graded" })
  );
});

test("Different grading companies remain separate", () => {
  assert.notEqual(
    key({ company: "PSA", grade: "10" }),
    key({ company: "BGS", grade: "10" })
  );
});

test("Different grades remain separate", () => {
  assert.notEqual(
    key({ company: "PSA", grade: "9" }),
    key({ company: "PSA", grade: "10" })
  );
});

test("Different search pages remain separate", () => {
  assert.notEqual(
    key({ query: "Pikachu", page: 1 }),
    key({ query: "Pikachu", page: 2 })
  );
});

test("Different page sizes remain separate", () => {
  assert.notEqual(
    key({ query: "Pikachu", pageSize: 20 }),
    key({ query: "Pikachu", pageSize: 50 })
  );
});

test("Different key versions remain separate", () => {
  assert.notEqual(
    key(
      { cardId: "12345" },
      "simulated_provider",
      "market_price",
      1
    ),
    key(
      { cardId: "12345" },
      "simulated_provider",
      "market_price",
      2
    )
  );
});

test("Array ordering remains significant", () => {
  assert.notEqual(
    key({ values: ["A", "B"] }),
    key({ values: ["B", "A"] })
  );
});

test("Exact string casing is preserved", () => {
  assert.notEqual(
    key({ printing: "Normal" }),
    key({ printing: "normal" })
  );
});

test("Numeric and string values remain distinct", () => {
  assert.notEqual(
    key({ cardId: 12345 }),
    key({ cardId: "12345" })
  );
});

test("Null and omitted parameters remain distinct", () => {
  assert.notEqual(
    key({ grade: null }),
    key({})
  );
});

test("Invalid provider identifiers are rejected", () => {
  assert.throws(() => {
    key({}, "Invalid Provider");
  });
});

test("Invalid resource identifiers are rejected", () => {
  assert.throws(() => {
    key(
      {},
      "simulated_provider",
      "invalid resource"
    );
  });
});

test("Invalid key versions are rejected", () => {
  for (const version of [
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    2147483648,
  ]) {
    assert.throws(() => {
      key(
        {},
        "simulated_provider",
        "market_price",
        version
      );
    });
  }
});

test("Nonfinite numbers are rejected", () => {
  for (const value of [
    NaN,
    Infinity,
    -Infinity,
  ]) {
    assert.throws(() => {
      key({ value });
    });
  }
});

test("Undefined parameters are rejected", () => {
  assert.throws(() => {
    key({
      value: undefined,
    } as unknown as JsonObject);
  });
});

test("Circular parameters are rejected", () => {
  const circular: Record<string, unknown> = {};

  circular.self = circular;

  assert.throws(() => {
    key(circular as JsonObject);
  });
});

test("Sparse arrays are rejected", () => {
  const sparse = new Array(3);

  sparse[0] = "A";
  sparse[2] = "C";

  assert.throws(() => {
    key({ values: sparse });
  });
});

test("Non-JSON objects are rejected", () => {
  assert.throws(() => {
    key({
      value: new Date(),
    } as unknown as JsonObject);
  });
});

test("Canonical JSON sorts nested object keys", () => {
  assert.equal(
    canonicalizeProviderParameters({
      z: 1,
      a: {
        y: true,
        b: null,
      },
    }),
    '{"a":{"b":null,"y":true},"z":1}'
  );
});

test("Shared noncircular references are supported", () => {
  const shared = {
    cardId: "12345",
  };

  assert.equal(
    key({
      first: shared,
      second: shared,
    }),
    key({
      first: { cardId: "12345" },
      second: { cardId: "12345" },
    })
  );
});

test("Cache keys use the expected SHA-256 format", () => {
  assert.match(
    key({ cardId: "12345" }),
    /^sha256:[a-f0-9]{64}$/
  );
});

console.log(
  "\n===== CACHE KEY TEST SUMMARY ====="
);

console.log(`Total tests: ${passed + failed}`);
console.log(`Passed: ${passed}`);
console.log(`Failed: ${failed}`);

console.log("External provider requests: 0");
console.log("Supabase requests: 0");
console.log("Database writes: 0");

if (failed > 0) {
  console.error(
    "\nFAIL - CACHE KEY REGRESSION TESTS"
  );

  process.exitCode = 1;
} else {
  console.log(
    "\nPASS - ALL CACHE KEY REGRESSION TESTS"
  );
}


import assert from "node:assert/strict";

import {
  normalizePriceHistoryResponse,
  calculateHistoryStatistics,
  getTcgapiPriceHistory,
  getPriceHistoryProviderStatus,
  type PriceHistoryRequest,
} from "../../lib/tcgapi-price-history";

import {
  SoldCompError,
} from "../../lib/tcgapi-sold-comps";

const NOW = new Date(
  "2026-12-02T18:00:00.000Z"
);

const PROVIDER_ID = "705214";

const RAW_REQUEST: PriceHistoryRequest = {
  providerId: PROVIDER_ID,
  printing: "Foil",
  selection: {
    listingType: "raw",
  },
};

const GRADED_REQUEST: PriceHistoryRequest = {
  providerId: PROVIDER_ID,
  printing: "Foil",
  selection: {
    listingType: "graded",
    grade: "PSA 10",
  },
};

let passed = 0;
let failed = 0;
let networkCalls = 0;

const originalFetch = globalThis.fetch;

// Prevent all network access during testing.

globalThis.fetch = (async () => {
  networkCalls += 1;

  throw new Error(
    "Network access is prohibited during historical pricing self-tests."
  );
}) as typeof fetch;

function row(
  date: string,
  marketPrice: number,
  ebayMedian: number,
  overrides: Record<string, unknown> = {}
) {
  return {
    card_id: Number(PROVIDER_ID),
    date,
    printing: "Foil",
    currency: "USD",
    market_price: marketPrice,

    ebay: {
      days: 30,
      graded_days: 30,
      as_of: date,
      median_30d: ebayMedian,
      sales_30d: 25,

      graded: {
        "PSA 10": {
          median_30d: 350,
          sales_30d: 8,
        },

        "PSA 9": {
          median_30d: 250,
          sales_30d: 6,
        },

        "BGS 10": {
          median_30d: 500,
          sales_30d: 2,
        },
      },
    },

    ...overrides,
  };
}

function fixture() {
  return {
    data: [
      row("2026-11-03", 180, 175),
      row("2026-11-10", 190, 185),
      row("2026-11-17", 205, 195),
      row("2026-11-24", 200, 198),
      row("2026-12-02", 211.2, 208),
    ],
  };
}

function normalize(
  payload: unknown = fixture(),
  request: PriceHistoryRequest = RAW_REQUEST
) {
  return normalizePriceHistoryResponse(
    payload,
    request,
    NOW
  );
}

function expectError(
  callback: () => unknown,
  code: string
) {
  assert.throws(
    callback,
    (error: unknown) =>
      error instanceof SoldCompError &&
      error.code === code
  );
}

async function test(
  name: string,
  callback: () => void | Promise<void>
) {
  try {
    await callback();

    passed += 1;

    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;

    console.error(`FAIL ${name}`);

    console.error(error);
  }
}

async function main() {
  console.log(
    "\nMintRadar Historical Pricing Self-Test\n"
  );

  await test(
    "Preserves exact provider identity and printing",
    () => {
      const result = normalize();

      assert.equal(
        result.provider,
        "tcgapi"
      );

      assert.equal(
        result.providerId,
        PROVIDER_ID
      );

      assert.equal(
        result.printing,
        "Foil"
      );

      assert.equal(
        result.selection.listingType,
        "raw"
      );
    }
  );

  await test(
    "Creates exactly 30 calendar days",
    () => {
      const result = normalize();

      assert.equal(
        result.windowDays,
        30
      );

      assert.equal(
        result.points.length,
        30
      );

      assert.equal(
        result.windowStart,
        "2026-11-03"
      );

      assert.equal(
        result.windowEnd,
        "2026-12-02"
      );
    }
  );

  await test(
    "Preserves chronological ordering",
    () => {
      const payload = fixture();

      payload.data.reverse();

      const result = normalize(
        payload
      );

      const dates = result.points.map(
        (point) => point.date
      );

      assert.deepEqual(
        dates,
        [...dates].sort()
      );
    }
  );

  await test(
    "Keeps market prices separate from eBay medians",
    () => {
      const result = normalize();

      const latest =
        result.points[29];

      assert.equal(
        latest.marketPrice,
        211.2
      );

      assert.equal(
        latest.ebayMedian30d,
        208
      );
    }
  );

  await test(
    "Preserves missing dates as null gaps",
    () => {
      const result = normalize();

      const missing =
        result.points.find(
          (point) =>
            point.date ===
            "2026-11-04"
        );

      assert.ok(missing);

      assert.equal(
        missing.marketPrice,
        null
      );

      assert.equal(
        missing.ebayMedian30d,
        null
      );
    }
  );

  await test(
    "Calculates market high and low",
    () => {
      const result = normalize();

      assert.equal(
        result.statistics.market.low,
        180
      );

      assert.equal(
        result.statistics.market.high,
        211.2
      );
    }
  );

  await test(
    "Calculates market price change",
    () => {
      const result = normalize();

      assert.equal(
        result.statistics.market.change,
        31.2
      );

      assert.equal(
        result.statistics.market
          .changePercent,
        17.33
      );
    }
  );

  await test(
    "Calculates eBay median change independently",
    () => {
      const result = normalize();

      assert.equal(
        result.statistics.ebay.low,
        175
      );

      assert.equal(
        result.statistics.ebay.high,
        208
      );

      assert.equal(
        result.statistics.ebay.change,
        33
      );

      assert.equal(
        result.statistics.ebay
          .changePercent,
        18.86
      );
    }
  );

  await test(
    "Reports incomplete historical coverage",
    () => {
      const result = normalize();

      assert.equal(
        result.statistics.market
          .observedDays,
        5
      );

      assert.equal(
        result.statistics.market
          .completeWindow,
        false
      );
    }
  );

  await test(
    "Recognizes complete 30-day history",
    () => {
      const data = Array.from(
        { length: 30 },
        (_, index) => {
          const date = new Date(
            Date.UTC(
              2026,
              10,
              3 + index
            )
          )
            .toISOString()
            .slice(0, 10);

          return row(
            date,
            180 + index,
            175 + index
          );
        }
      );

      const result = normalize({
        data,
      });

      assert.equal(
        result.statistics.market
          .observedDays,
        30
      );

      assert.equal(
        result.statistics.market
          .completeWindow,
        true
      );

      assert.equal(
        result.statistics.ebay
          .completeWindow,
        true
      );
    }
  );

  await test(
    "Separates graded pricing from raw pricing",
    () => {
      const result = normalize(
        fixture(),
        GRADED_REQUEST
      );

      const latest =
        result.points[29];

      assert.equal(
        latest.marketPrice,
        null
      );

      assert.equal(
        latest.ebayMedian30d,
        350
      );

      assert.equal(
        latest.ebaySales30d,
        8
      );
    }
  );

  await test(
    "Separates PSA 9 from PSA 10",
    () => {
      const result = normalize(
        fixture(),
        {
          ...RAW_REQUEST,

          selection: {
            listingType: "graded",
            grade: "PSA 9",
          },
        }
      );

      assert.equal(
        result.points[29]
          .ebayMedian30d,
        250
      );
    }
  );

  await test(
    "Separates grading companies",
    () => {
      const result = normalize(
        fixture(),
        {
          ...RAW_REQUEST,

          selection: {
            listingType: "graded",
            grade: "BGS 10",
          },
        }
      );

      assert.equal(
        result.points[29]
          .ebayMedian30d,
        500
      );
    }
  );

  await test(
    "Missing grade never falls back to raw pricing",
    () => {
      const result = normalize(
        fixture(),
        {
          ...RAW_REQUEST,

          selection: {
            listingType: "graded",
            grade: "CGC 10",
          },
        }
      );

      assert.equal(
        result.points[29]
          .ebayMedian30d,
        null
      );

      assert.equal(
        result.statistics.ebay
          .observedDays,
        0
      );
    }
  );

  await test(
    "Rejects mismatched card identity",
    () => {
      expectError(
        () =>
          normalize({
            data: [
              row(
                "2026-12-02",
                211.2,
                208,
                {
                  card_id: 999999,
                }
              ),
            ],
          }),

        "INVALID_RESPONSE"
      );
    }
  );

  await test(
    "Rejects mismatched printing",
    () => {
      expectError(
        () =>
          normalize({
            data: [
              row(
                "2026-12-02",
                211.2,
                208,
                {
                  printing: "Normal",
                }
              ),
            ],
          }),

        "AMBIGUOUS_PRINTING"
      );
    }
  );

  await test(
    "Deduplicates identical historical records",
    () => {
      const payload = fixture();

      payload.data.push(
        payload.data[0]
      );

      const result = normalize(
        payload
      );

      assert.equal(
        result.statistics.market
          .observedDays,
        5
      );
    }
  );

  await test(
    "Rejects conflicting prices on the same date",
    () => {
      const payload = fixture();

      payload.data.push(
        row(
          "2026-12-02",
          999,
          208
        )
      );

      expectError(
        () => normalize(payload),
        "INVALID_RESPONSE"
      );
    }
  );

  await test(
    "Excludes dates outside the 30-day window",
    () => {
      const payload = fixture();

      payload.data.push(
        row(
          "2026-11-02",
          999,
          999
        )
      );

      payload.data.push(
        row(
          "2026-12-03",
          999,
          999
        )
      );

      const result = normalize(
        payload
      );

      assert.equal(
        result.statistics.market
          .observedDays,
        5
      );

      assert.equal(
        result.statistics.market.high,
        211.2
      );
    }
  );

  await test(
    "Preserves confirmed currency",
    () => {
      const result = normalize();

      assert.equal(
        result.currency,
        "USD"
      );
    }
  );

  await test(
    "Does not assume missing currency is USD",
    () => {
      const result = normalize({
        data: [
          row(
            "2026-12-02",
            211.2,
            208,
            {
              currency: null,
            }
          ),
        ],
      });

      assert.equal(
        result.currency,
        null
      );
    }
  );

  await test(
    "Rejects mixed currencies",
    () => {
      const payload = fixture();

      payload.data.push(
        row(
          "2026-11-05",
          200,
          195,
          {
            currency: "EUR",
          }
        )
      );

      expectError(
        () => normalize(payload),
        "INVALID_RESPONSE"
      );
    }
  );

  await test(
    "Flags partial eBay coverage",
    () => {
      const result = normalize({
        data: [
          row(
            "2026-12-02",
            211.2,
            208,
            {
              ebay: {
                days: 12,
                as_of: "2026-12-02",
                median_30d: 208,
                sales_30d: 5,
              },
            }
          ),
        ],
      });

      const latest =
        result.points[29];

      assert.equal(
        latest.partialCoverage,
        true
      );

      assert.equal(
        latest.ebayCoverageDays,
        12
      );

      assert.equal(
        latest.ebayMedian30d,
        208
      );

      assert.equal(
        result.statistics.ebay
          .observedDays,
        0
      );
    }
  );

  await test(
    "Unknown eBay coverage is not treated as complete",
    () => {
      const result = normalize({
        data: [
          row(
            "2026-12-02",
            211.2,
            208,
            {
              ebay: {
                median_30d: 208,
                sales_30d: 5,
              },
            }
          ),
        ],
      });

      assert.equal(
        result.points[29]
          .partialCoverage,
        true
      );

      assert.equal(
        result.statistics.ebay
          .completeWindow,
        false
      );
    }
  );

  await test(
    "Null eBay history preserves market history",
    () => {
      const result = normalize({
        data: [
          row(
            "2026-12-02",
            211.2,
            208,
            {
              ebay: null,
            }
          ),
        ],
      });

      assert.equal(
        result.points[29].marketPrice,
        211.2
      );

      assert.equal(
        result.points[29]
          .ebayMedian30d,
        null
      );
    }
  );

  await test(
    "Rejects missing eBay response field",
    () => {
      const record: Record<
        string,
        unknown
      > = row(
        "2026-12-02",
        211.2,
        208
      );

      delete record.ebay;

      expectError(
        () =>
          normalize({
            data: [record],
          }),

        "INVALID_RESPONSE"
      );
    }
  );

  await test(
    "Empty history remains unavailable",
    () => {
      const result = normalize({
        data: [],
      });

      assert.equal(
        result.points.length,
        30
      );

      assert.equal(
        result.statistics.market.low,
        null
      );

      assert.equal(
        result.statistics.market
          .changePercent,
        null
      );

      assert.equal(
        result.statistics.ebay
          .observedDays,
        0
      );

      assert.ok(
        result.points.every(
          (point) =>
            point.marketPrice ===
              null &&
            point.ebayMedian30d ===
              null
        )
      );
    }
  );

  await test(
    "Single observation does not invent a trend",
    () => {
      const result = normalize({
        data: [
          row(
            "2026-12-02",
            211.2,
            208
          ),
        ],
      });

      assert.equal(
        result.statistics.market
          .observedDays,
        1
      );

      assert.equal(
        result.statistics.market.change,
        null
      );

      assert.equal(
        result.statistics.market
          .changePercent,
        null
      );
    }
  );

  await test(
    "Calculates declining prices correctly",
    () => {
      const result = normalize({
        data: [
          row(
            "2026-11-03",
            200,
            200
          ),

          row(
            "2026-12-02",
            180,
            180
          ),
        ],
      });

      assert.equal(
        result.statistics.market.change,
        -20
      );

      assert.equal(
        result.statistics.market
          .changePercent,
        -10
      );
    }
  );

  await test(
    "Invalid prices remain unavailable",
    () => {
      const result = normalize({
        data: [
          row(
            "2026-12-02",
            -100,
            208,
            {
              ebay: {
                days: 30,
                median_30d: "208",
              },
            }
          ),
        ],
      });

      assert.equal(
        result.points[29].marketPrice,
        null
      );

      assert.equal(
        result.points[29]
          .ebayMedian30d,
        null
      );
    }
  );

  await test(
    "Rejects invalid calendar dates",
    () => {
      expectError(
        () =>
          normalize({
            data: [
              row(
                "2026-11-31",
                200,
                200
              ),
            ],
          }),

        "INVALID_RESPONSE"
      );
    }
  );

  await test(
    "Rejects invalid provider IDs",
    () => {
      expectError(
        () =>
          normalize(
            fixture(),
            {
              ...RAW_REQUEST,
              providerId: "../invalid",
            }
          ),

        "INVALID_REQUEST"
      );
    }
  );

  await test(
    "Rejects missing printing",
    () => {
      expectError(
        () =>
          normalize(
            fixture(),
            {
              ...RAW_REQUEST,
              printing: "",
            }
          ),

        "INVALID_REQUEST"
      );
    }
  );

  await test(
    "Rejects missing graded selection",
    () => {
      expectError(
        () =>
          normalize(
            fixture(),
            {
              ...RAW_REQUEST,

              selection: {
                listingType: "graded",
                grade: "",
              },
            }
          ),

        "INVALID_REQUEST"
      );
    }
  );

  await test(
    "Statistics respect requested date boundaries",
    () => {
      const result = normalize();

      const stats =
        calculateHistoryStatistics(
          result.points,
          "marketPrice",
          "2026-11-10",
          "2026-11-24"
        );

      assert.equal(
        stats.observedDays,
        3
      );

      assert.equal(
        stats.firstPrice,
        190
      );

      assert.equal(
        stats.latestPrice,
        200
      );

      assert.equal(
        stats.high,
        205
      );

      assert.equal(
        stats.changePercent,
        5.26
      );
    }
  );

  await test(
    "Disabled access blocks requests before network calls",
    async () => {
      const previous =
        process.env
          .TCGAPI_PRICE_HISTORY_ENABLED;

      try {
        process.env
          .TCGAPI_PRICE_HISTORY_ENABLED =
          "false";

        assert.equal(
          getPriceHistoryProviderStatus()
            .available,
          false
        );

        await assert.rejects(
          () =>
            getTcgapiPriceHistory(
              RAW_REQUEST
            ),

          (error: unknown) =>
            error instanceof
              SoldCompError &&
            error.code === "DISABLED"
        );
      } finally {
        if (previous === undefined) {
          delete process.env
            .TCGAPI_PRICE_HISTORY_ENABLED;
        } else {
          process.env
            .TCGAPI_PRICE_HISTORY_ENABLED =
            previous;
        }
      }
    }
  );

  await test(
    "Commercial access is required before network calls",
    async () => {
      const keys = [
        "TCGAPI_PROVIDER_ENABLED",
        "TCGAPI_PRICE_HISTORY_ENABLED",
        "TCGAPI_COMMERCIAL_ENABLED",
      ] as const;

      const previous = keys.map(
        (key) => [
          key,
          process.env[key],
        ] as const
      );

      try {
        process.env
          .TCGAPI_PROVIDER_ENABLED =
          "true";

        process.env
          .TCGAPI_PRICE_HISTORY_ENABLED =
          "true";

        process.env
          .TCGAPI_COMMERCIAL_ENABLED =
          "false";

        await assert.rejects(
          () =>
            getTcgapiPriceHistory(
              RAW_REQUEST
            ),

          (error: unknown) =>
            error instanceof
              SoldCompError &&
            error.code ===
              "COMMERCIAL_ACCESS_REQUIRED"
        );
      } finally {
        for (const [
          key,
          value,
        ] of previous) {
          if (value === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = value;
          }
        }
      }
    }
  );

  await test(
    "Zero network requests",
    () => {
      assert.equal(
        networkCalls,
        0
      );
    }
  );

  console.log(
    "\n========================================"
  );

  console.log(
    "MintRadar Historical Pricing Test Results"
  );

  console.log(
    "========================================"
  );

  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(
    `Network calls: ${networkCalls}`
  );

  console.log(
    "Database operations: none in test script"
  );

  console.log(
    "Fixture type: synthetic offline data"
  );

  console.log(
    "Live provider contract: not yet validated"
  );

  console.log(
    "========================================\n"
  );

  if (failed > 0) {
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);

    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
  });

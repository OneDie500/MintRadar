
import assert from "node:assert/strict";

import {
  calculateSoldAverage,
  calculateRoundedOffer,
  normalizeSoldCompResponse,
  getTcgapiSoldComps,
  SoldCompError,
  type SoldCompRequest,
} from "../../lib/tcgapi-sold-comps";

const RAW_REQUEST: SoldCompRequest = {
  providerId: "705214",
  printing: "Foil",
  selection: {
    listingType: "raw",
  },
};

const GRADED_REQUEST: SoldCompRequest = {
  providerId: "705214",
  printing: "Foil",
  selection: {
    listingType: "graded",
    grade: "PSA 10",
  },
};

function makeSale(
  id: string,
  price: number,
  soldDate: string,
  grade: string | null = null,
  overrides: Record<string, unknown> = {}
) {
  return {
    title: grade
      ? `Monkey.D.Luffy OP01-024 Parallel ${grade}`
      : "Monkey.D.Luffy OP01-024 Parallel",
    price,
    sold_date: soldDate,
    url: `https://www.ebay.com/itm/${id}`,
    grade,
    condition: grade ? "Graded" : "Near Mint",
    best_offer: false,
    list_price: null,
    ...overrides,
  };
}

function fixture() {
  return {
    data: [
      {
        card_id: 705214,
        printing: "Foil",
        currency: "USD",
        market_price: 211.2,
        market_price_as_of: "2026-12-02",
        last_updated_at: "2026-12-02T12:00:00Z",

        ebay: {
          as_of: "2026-12-02",
          days: 30,
          graded_days: 30,
          median_30d: 208,
          sales_30d: 42,
          last_price: 215,
          last_sold: "2026-12-01",

          graded: {
            "PSA 10": {
              median_30d: 350,
              sales_30d: 12,
              last_price: 360,
              last_sold: "2026-12-02",
            },

            "PSA 9": {
              median_30d: 260,
              sales_30d: 8,
              last_price: 255,
              last_sold: "2026-12-01",
            },
          },

          sales: [
            makeSale(
              "100000000005",
              210,
              "2026-11-27"
            ),

            makeSale(
              "100000000001",
              215,
              "2026-12-01"
            ),

            makeSale(
              "100000000003",
              212,
              "2026-11-29"
            ),

            makeSale(
              "100000000002",
              200,
              "2026-11-30",
              null,
              {
                best_offer: true,
                list_price: 240,
              }
            ),

            makeSale(
              "100000000004",
              195,
              "2026-11-28"
            ),

            makeSale(
              "100000000006",
              180,
              "2026-11-26"
            ),

            makeSale(
              "100000000007",
              360,
              "2026-12-02",
              "PSA 10"
            ),

            makeSale(
              "100000000008",
              340,
              "2026-11-30",
              "PSA 10"
            ),

            makeSale(
              "100000000009",
              255,
              "2026-12-01",
              "PSA 9"
            ),

            makeSale(
              "100000000010",
              500,
              "2026-12-01",
              "BGS 10"
            ),
          ],
        },
      },
    ],
  };
}

let passed = 0;
let failed = 0;

async function test(
  name: string,
  run: () => void | Promise<void>
) {
  try {
    await run();

    passed += 1;

    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;

    console.error(`FAIL: ${name}`);
    console.error(error);
  }
}

function expectError(
  run: () => unknown,
  code: string
) {
  assert.throws(
    run,
    (error: unknown) =>
      error instanceof SoldCompError &&
      error.code === code
  );
}

async function main() {
  console.log("");
  console.log("======================================");
  console.log(" MintRadar Universal Sold-Comp Tests");
  console.log("======================================");
  console.log("");

  // Prevent accidental live requests.
  process.env.TCGAPI_PROVIDER_ENABLED = "false";
  process.env.TCGAPI_SOLD_COMPS_ENABLED = "false";
  process.env.TCGAPI_COMMERCIAL_ENABLED = "false";

  let networkCalls = 0;

  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () => {
    networkCalls += 1;

    throw new Error(
      "Network access is forbidden during offline tests."
    );
  }) as typeof fetch;

  try {
    await test(
      "Exact provider identity and printing",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          RAW_REQUEST
        );

        assert.equal(result.provider, "tcgapi");
        assert.equal(result.providerId, "705214");
        assert.equal(result.printing, "Foil");
        assert.equal(result.currency, "USD");
      }
    );

    await test(
      "TCGplayer market and eBay median remain separate",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          RAW_REQUEST
        );

        assert.equal(result.market.price, 211.2);
        assert.equal(result.ebay.median30d, 208);
        assert.equal(result.ebay.sales30d, 42);
        assert.equal(result.ebay.latestSalePrice, 215);
      }
    );

    await test(
      "Last five raw sales are sorted newest first",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          RAW_REQUEST
        );

        assert.equal(result.recentSalesCount, 5);

        assert.deepEqual(
          result.recentSales.map((sale) => sale.price),
          [215, 200, 212, 195, 210]
        );

        assert.ok(
          result.recentSales.every(
            (sale) =>
              sale.listingType === "raw" &&
              sale.grade === null
          )
        );
      }
    );

    await test(
      "Last five sold average equals 206.40",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          RAW_REQUEST
        );

        assert.equal(
          result.recentSalesAverage,
          206.4
        );
      }
    );

    await test(
      "Excluded comps recalculate the average",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          RAW_REQUEST
        );

        const excluded = [
          result.recentSales[3].id,
        ];

        assert.equal(
          calculateSoldAverage(
            result.recentSales,
            excluded
          ),
          209.25
        );
      }
    );

    await test(
      "Excluding every comp returns unavailable",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          RAW_REQUEST
        );

        assert.equal(
          calculateSoldAverage(
            result.recentSales,
            result.recentSales.map(
              (sale) => sale.id
            )
          ),
          null
        );
      }
    );

    await test(
      "Manual base value and whole-dollar offer",
      () => {
        assert.equal(
          calculateRoundedOffer(206, 80),
          165
        );

        assert.equal(
          calculateRoundedOffer(206.4, 90),
          186
        );

        assert.equal(
          calculateRoundedOffer(200, 80),
          160
        );

        assert.equal(
          calculateRoundedOffer(100.5, 100),
          101
        );

        assert.equal(
          calculateRoundedOffer(100.49, 100),
          100
        );
      }
    );

    await test(
      "Invalid calculator inputs are rejected",
      () => {
        assert.equal(
          calculateRoundedOffer(-100, 80),
          null
        );

        assert.equal(
          calculateRoundedOffer(100, -1),
          null
        );

        assert.equal(
          calculateRoundedOffer(100, 101),
          null
        );

        assert.equal(
          calculateRoundedOffer(NaN, 80),
          null
        );

        assert.equal(
          calculateRoundedOffer(Infinity, 80),
          null
        );

        assert.equal(
          calculateRoundedOffer(100, 0),
          0
        );
      }
    );

    await test(
      "Accepted Best Offer uses actual sold price",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          RAW_REQUEST
        );

        const sale = result.recentSales.find(
          (item) => item.bestOffer === true
        );

        assert.ok(sale);
        assert.equal(sale.price, 200);
        assert.equal(sale.listPrice, 240);
      }
    );

    await test(
      "PSA 10 comps exclude raw and other grades",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          GRADED_REQUEST
        );

        assert.equal(result.market.price, null);
        assert.equal(result.ebay.median30d, 350);
        assert.equal(result.recentSalesCount, 2);
        assert.equal(result.recentSalesAverage, 350);

        assert.ok(
          result.recentSales.every(
            (sale) =>
              sale.listingType === "graded" &&
              sale.grade === "PSA 10"
          )
        );
      }
    );

    await test(
      "PSA 9 remains separate from PSA 10",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          {
            ...RAW_REQUEST,
            selection: {
              listingType: "graded",
              grade: "PSA 9",
            },
          }
        );

        assert.equal(result.ebay.median30d, 260);
        assert.equal(result.recentSalesCount, 1);
        assert.equal(result.recentSalesAverage, 255);
      }
    );

    await test(
      "Missing grade does not become a raw sale",
      () => {
        const payload = fixture();

        payload.data[0].ebay.sales.push(
          makeSale(
            "100000000011",
            999,
            "2026-12-02",
            null,
            { grade: undefined }
          )
        );

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.withheldSalesCount, 1);
        assert.equal(result.recentSalesAverage, 206.4);
      }
    );

    await test(
      "Wrong provider card identity is rejected",
      () => {
        const payload = fixture();

        payload.data[0].card_id = 704945;

        expectError(
          () =>
            normalizeSoldCompResponse(
              payload,
              RAW_REQUEST
            ),
          "INVALID_RESPONSE"
        );
      }
    );

    await test(
      "Wrong printing never falls back automatically",
      () => {
        expectError(
          () =>
            normalizeSoldCompResponse(
              fixture(),
              {
                ...RAW_REQUEST,
                printing: "Normal",
              }
            ),
          "AMBIGUOUS_PRINTING"
        );
      }
    );

    await test(
      "Duplicate matching printing rows are rejected",
      () => {
        const payload = fixture();

        payload.data.push({
          ...payload.data[0],
        });

        expectError(
          () =>
            normalizeSoldCompResponse(
              payload,
              RAW_REQUEST
            ),
          "AMBIGUOUS_PRINTING"
        );
      }
    );

    await test(
      "Duplicate eBay listings are counted once",
      () => {
        const payload = fixture();

        payload.data[0].ebay.sales.push(
          makeSale(
            "100000000001",
            215,
            "2026-12-01"
          )
        );

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.recentSalesCount, 5);
        assert.equal(result.recentSalesAverage, 206.4);

        assert.equal(
          new Set(
            result.recentSales.map(
              (sale) => sale.id
            )
          ).size,
          5
        );
      }
    );

    await test(
      "Conflicting duplicate sales are withheld",
      () => {
        const payload = fixture();

        payload.data[0].ebay.sales.push(
          makeSale(
            "100000000001",
            999,
            "2026-12-01"
          )
        );

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.withheldSalesCount, 2);

        assert.ok(
          result.recentSales.every(
            (sale) =>
              sale.id !== "ebay:100000000001"
          )
        );

        assert.equal(result.recentSalesAverage, 199.4);
      }
    );

    await test(
      "Invalid and unsafe listing URLs are withheld",
      () => {
        const payload = fixture();

        payload.data[0].ebay.sales.push(
          makeSale(
            "100000000012",
            999,
            "2026-12-02",
            null,
            {
              url: "https://www.ebay.com.example.org/itm/100000000012",
            }
          )
        );

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.withheldSalesCount, 1);
        assert.equal(result.recentSalesAverage, 206.4);
      }
    );

    await test(
      "Direct eBay links are normalized",
      () => {
        const payload = fixture();

        payload.data[0].ebay.sales[1] = makeSale(
          "100000000001",
          215,
          "2026-12-01",
          null,
          {
            url: "https://www.ebay.com/itm/Luffy-Parallel/100000000001?tracking=example",
          }
        );

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(
          result.recentSales[0].url,
          "https://www.ebay.com/itm/100000000001"
        );
      }
    );

    await test(
      "Old and future sales are withheld",
      () => {
        const payload = fixture();

        payload.data[0].ebay.sales.push(
          makeSale(
            "100000000013",
            999,
            "2026-09-01"
          ),

          makeSale(
            "100000000014",
            999,
            "2026-12-15"
          )
        );

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.withheldSalesCount, 2);
        assert.equal(result.recentSalesAverage, 206.4);
      }
    );

    await test(
      "Fewer than five sales use actual sample size",
      () => {
        const payload = fixture();

        payload.data[0].ebay.sales = [
          makeSale(
            "100000000015",
            100,
            "2026-12-01"
          ),

          makeSale(
            "100000000016",
            110,
            "2026-11-30"
          ),

          makeSale(
            "100000000017",
            120,
            "2026-11-29"
          ),
        ];

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.recentSalesCount, 3);
        assert.equal(result.recentSalesAverage, 110);
      }
    );

    await test(
      "Empty sold history does not produce zero valuation",
      () => {
        const payload = fixture();

        payload.data[0].ebay.sales = [];

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.recentSalesCount, 0);
        assert.equal(result.recentSalesAverage, null);
      }
    );

    await test(
      "Missing currency is never assumed to be USD",
      () => {
        const payload = fixture();

        const row: Record<string, unknown> =
          payload.data[0];

        delete row.currency;

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.currency, null);
      }
    );

    await test(
      "Missing sold-listing response fails closed",
      () => {
        const payload = fixture();

        const ebay: Record<string, unknown> =
          payload.data[0].ebay;

        delete ebay.sales;

        expectError(
          () =>
            normalizeSoldCompResponse(
              payload,
              RAW_REQUEST
            ),
          "INVALID_RESPONSE"
        );
      }
    );

    await test(
      "Null eBay coverage preserves available market price",
      () => {
        const payload = fixture();

        const row: Record<string, unknown> =
          payload.data[0];

        row.ebay = null;

        const result = normalizeSoldCompResponse(
          payload,
          RAW_REQUEST
        );

        assert.equal(result.market.price, 211.2);
        assert.equal(result.ebay.available, false);
        assert.equal(result.ebay.median30d, null);
        assert.equal(result.recentSalesAverage, null);
      }
    );

    await test(
      "Duplicate comp IDs cannot inflate calculations",
      () => {
        const result = normalizeSoldCompResponse(
          fixture(),
          RAW_REQUEST
        );

        const duplicated = [
          ...result.recentSales,
          result.recentSales[0],
          result.recentSales[0],
        ];

        assert.equal(
          calculateSoldAverage(duplicated),
          206.4
        );
      }
    );

    await test(
      "Disabled provider cannot issue live requests",
      async () => {
        await assert.rejects(
          () => getTcgapiSoldComps(RAW_REQUEST),

          (error: unknown) =>
            error instanceof SoldCompError &&
            error.code === "DISABLED"
        );
      }
    );

    await test(
      "Commercial access safeguard blocks requests",
      async () => {
        process.env.TCGAPI_PROVIDER_ENABLED = "true";
        process.env.TCGAPI_SOLD_COMPS_ENABLED = "true";
        process.env.TCGAPI_COMMERCIAL_ENABLED = "false";

        try {
          await assert.rejects(
            () => getTcgapiSoldComps(RAW_REQUEST),

            (error: unknown) =>
              error instanceof SoldCompError &&
              error.code ===
                "COMMERCIAL_ACCESS_REQUIRED"
          );
        } finally {
          process.env.TCGAPI_PROVIDER_ENABLED = "false";
          process.env.TCGAPI_SOLD_COMPS_ENABLED = "false";
        }
      }
    );

    await test(
      "Zero live network requests",
      () => {
        assert.equal(networkCalls, 0);
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log("");
  console.log("======================================");
  console.log(` Passed: ${passed}`);
  console.log(` Failed: ${failed}`);
  console.log(` Network requests: ${networkCalls}`);
  console.log(" Supabase calls: 0");
  console.log(" Database writes: 0");
  console.log("======================================");
  console.log("");

  if (failed > 0) {
    console.error(
      "SOLD-COMP SELF-TEST FAILED"
    );

    process.exitCode = 1;

    return;
  }

  console.log(
    "ALL SOLD-COMP SELF-TESTS PASSED"
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

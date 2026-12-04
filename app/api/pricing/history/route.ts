
import { NextRequest, NextResponse } from "next/server";

import {
  getTcgapiPriceHistory,
  getPriceHistoryProviderStatus,
  type PriceHistoryRequest,
} from "../../../../lib/tcgapi-price-history";

import {
  SoldCompError,
  type CompSelection,
} from "../../../../lib/tcgapi-sold-comps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUPPORTED_PARAMS = new Set([
  "providerId",
  "printing",
  "listingType",
  "grade",
]);

function respond(
  data: Record<string, unknown>,
  status = 200,
  extraHeaders: Record<string, string> = {}
) {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function failure(
  code: string,
  message: string,
  status: number,
  extraHeaders: Record<string, string> = {}
) {
  return respond(
    {
      ok: false,
      code,
      error: message,
      history: null,
    },
    status,
    extraHeaders
  );
}

function validProviderId(
  value: string
): boolean {
  return /^[1-9]\d{0,15}$/.test(
    value
  );
}

function validText(
  value: string,
  maximumLength: number
): boolean {
  return (
    value.length > 0 &&
    value.length <= maximumLength &&
    !/[\u0000-\u001f\u007f]/.test(
      value
    )
  );
}

function isLoopbackHost(
  hostname: string
): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}

export async function GET(
  request: NextRequest
) {
  // Development evaluation only.
  //
  // Authenticated partner access and
  // production authorization must be
  // implemented before deployment. Shared provider controls apply.

  if (
    process.env.NODE_ENV !==
    "development"
  ) {
    return failure(
      "DEVELOPMENT_ONLY",
      "Historical pricing is currently restricted to local development.",
      403
    );
  }

  if (
    !isLoopbackHost(
      request.nextUrl.hostname
    )
  ) {
    return failure(
      "LOCAL_ACCESS_ONLY",
      "Historical pricing evaluation requires a local development address.",
      403
    );
  }

  const fetchSite =
    request.headers.get(
      "sec-fetch-site"
    );

  if (
    fetchSite &&
    fetchSite !== "same-origin" &&
    fetchSite !== "none"
  ) {
    return failure(
      "CROSS_ORIGIN_REQUEST",
      "Cross-origin historical pricing requests are not permitted.",
      403
    );
  }

  const origin =
    request.headers.get("origin");

  if (
    origin &&
    origin !== request.nextUrl.origin
  ) {
    return failure(
      "CROSS_ORIGIN_REQUEST",
      "Cross-origin historical pricing requests are not permitted.",
      403
    );
  }

  const params =
    request.nextUrl.searchParams;

  // Reject unknown and duplicate
  // parameters before provider access.

  for (const key of params.keys()) {
    if (
      !SUPPORTED_PARAMS.has(key)
    ) {
      return failure(
        "INVALID_PARAMETER",
        "An unsupported historical pricing parameter was supplied.",
        400
      );
    }

    if (
      params.getAll(key).length !== 1
    ) {
      return failure(
        "DUPLICATE_PARAMETER",
        "Historical pricing parameters cannot be repeated.",
        400
      );
    }
  }

  const providerId = (
    params.get("providerId") ?? ""
  ).trim();

  const printing = (
    params.get("printing") ?? ""
  ).trim();

  const listingType = (
    params.get("listingType") ??
    "raw"
  )
    .trim()
    .toLowerCase();

  const grade = (
    params.get("grade") ?? ""
  ).trim();

  if (
    !validProviderId(providerId)
  ) {
    return failure(
      "INVALID_PROVIDER_ID",
      "An exact TCG API provider card ID is required.",
      400
    );
  }

  if (!validText(printing, 100)) {
    return failure(
      "INVALID_PRINTING",
      "An exact card printing is required.",
      400
    );
  }

  if (
    listingType !== "raw" &&
    listingType !== "graded"
  ) {
    return failure(
      "INVALID_LISTING_TYPE",
      "Listing type must be raw or graded.",
      400
    );
  }

  let selection: CompSelection;

  if (listingType === "graded") {
    if (!validText(grade, 80)) {
      return failure(
        "INVALID_GRADE",
        "A grading company and exact grade are required.",
        400
      );
    }

    selection = {
      listingType: "graded",
      grade,
    };
  } else {
    if (params.has("grade")) {
      return failure(
        "UNEXPECTED_GRADE",
        "Raw historical pricing requests cannot include a grade.",
        400
      );
    }

    selection = {
      listingType: "raw",
    };
  }

  // All provider permissions must
  // be established before requesting
  // or returning historical data.

  const status =
    getPriceHistoryProviderStatus();

  if (
    !status.providerEnabled ||
    !status.historyEnabled
  ) {
    return failure(
      "PRICE_HISTORY_DISABLED",
      "Historical pricing has not been activated.",
      403
    );
  }

  if (
    !status.commercialEnabled
  ) {
    return failure(
      "COMMERCIAL_ACCESS_REQUIRED",
      "Commercial historical pricing access has not been enabled.",
      403
    );
  }

  if (!status.hasApiKey) {
    return failure(
      "MISSING_API_KEY",
      "Pricing provider credentials are not configured.",
      503
    );
  }

  const input: PriceHistoryRequest = {
    providerId,
    printing,
    selection,
  };

  try {
    const history =
      await getTcgapiPriceHistory(
        input
      );

    const hasMarketHistory =
      history.points.some(
        (point) =>
          point.marketPrice !== null
      );

    const hasEbayHistory =
      history.points.some(
        (point) =>
          point.ebayMedian30d !==
          null
      );

    const hasPartialEbayCoverage =
      history.points.some(
        (point) =>
          point.partialCoverage
      );

    return respond({
      ok: true,

      history,

      evaluationOnly: true,

      catalogWrites: false,
      inventoryWrites: false,
      // Protected cache/control RPCs may write to the database.
      databaseWrites: true,

      availability: {
        marketHistory:
          hasMarketHistory,

        ebayHistory:
          hasEbayHistory,

        partialEbayCoverage:
          hasPartialEbayCoverage,

        completeMarketWindow:
          history.statistics.market
            .completeWindow,

        completeEbayWindow:
          history.statistics.ebay
            .completeWindow,
      },

      verification: {
        providerReported: true,

        providerPrintingMatched:
          true,

        currencyReported:
          history.currency !== null,

        independentIdentityVerified:
          false,

        independentPricesVerified:
          false,
      },

      series: {
        market: {
          source: "tcgplayer",
          field: "marketPrice",
          description:
            "Historical provider-reported market prices.",
        },

        ebay: {
          source: "ebay",
          field: "ebayMedian30d",
          description:
            "Historical rolling sold medians, not individual transaction prices.",
        },
      },

      missingDataPolicy:
        "preserve-gaps",
    });
  } catch (error) {
    if (
      error instanceof SoldCompError
    ) {
      const headers: Record<
        string,
        string
      > = {};

      if (
        error.code ===
          "RATE_LIMITED" &&
        error.retryAt !== null
      ) {
        headers["Retry-After"] =
          String(
            Math.max(
              1,
              Math.ceil(
                (
                  error.retryAt -
                  Date.now()
                ) / 1000
              )
            )
          );
      }

      console.error(
        "[MintRadar Price History]",
        error.code,
        error.status
      );

      return failure(
        error.code,
        error.message,
        error.status,
        headers
      );
    }

    console.error(
      "[MintRadar Price History]",
      error instanceof Error
        ? error.name
        : "Unknown error"
    );

    return failure(
      "INTERNAL_ERROR",
      "Unable to retrieve historical pricing.",
      500
    );
  }
}

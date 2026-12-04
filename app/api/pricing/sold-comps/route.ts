
import { NextRequest, NextResponse } from "next/server";

import {
  getTcgapiSoldComps,
  getSoldCompProviderStatus,
  SoldCompError,
  type SoldCompRequest,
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
      pricing: null,
    },
    status,
    extraHeaders
  );
}

function validProviderId(value: string): boolean {
  return /^[1-9]\d{0,15}$/.test(value);
}

function validText(
  value: string,
  maximumLength: number
): boolean {
  return (
    value.length > 0 &&
    value.length <= maximumLength &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}

export async function GET(request: NextRequest) {
  // This endpoint is intentionally unavailable
  // in preview and production deployments.
  //
  // Authenticated partner access will be added
  // before enabling production pricing.

  if (process.env.NODE_ENV !== "development") {
    return failure(
      "DEVELOPMENT_ONLY",
      "Universal sold-comp pricing is currently restricted to local development.",
      403
    );
  }

  if (!isLoopbackHost(request.nextUrl.hostname)) {
    return failure(
      "LOCAL_ACCESS_ONLY",
      "Sold-comp evaluation requires a local development address.",
      403
    );
  }

  const fetchSite = request.headers.get(
    "sec-fetch-site"
  );

  if (
    fetchSite &&
    fetchSite !== "same-origin" &&
    fetchSite !== "none"
  ) {
    return failure(
      "CROSS_ORIGIN_REQUEST",
      "Cross-origin pricing requests are not permitted.",
      403
    );
  }

  const origin = request.headers.get("origin");

  if (
    origin &&
    origin !== request.nextUrl.origin
  ) {
    return failure(
      "CROSS_ORIGIN_REQUEST",
      "Cross-origin pricing requests are not permitted.",
      403
    );
  }

  const params = request.nextUrl.searchParams;

  for (const key of params.keys()) {
    if (!SUPPORTED_PARAMS.has(key)) {
      return failure(
        "INVALID_PARAMETER",
        "An unsupported pricing parameter was supplied.",
        400
      );
    }

    if (params.getAll(key).length !== 1) {
      return failure(
        "DUPLICATE_PARAMETER",
        "Pricing parameters cannot be repeated.",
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
    params.get("listingType") ?? "raw"
  )
    .trim()
    .toLowerCase();

  const grade = (
    params.get("grade") ?? ""
  ).trim();

  if (!validProviderId(providerId)) {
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
    if (grade) {
      return failure(
        "UNEXPECTED_GRADE",
        "Raw pricing requests cannot include a grade.",
        400
      );
    }

    selection = {
      listingType: "raw",
    };
  }

  const status = getSoldCompProviderStatus();

  if (
    !status.providerEnabled ||
    !status.soldCompsEnabled
  ) {
    return failure(
      "SOLD_COMPS_DISABLED",
      "Universal sold-comp pricing has not been activated.",
      403
    );
  }

  if (!status.commercialEnabled) {
    return failure(
      "COMMERCIAL_ACCESS_REQUIRED",
      "Commercial pricing access has not been enabled.",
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

  const input: SoldCompRequest = {
    providerId,
    printing,
    selection,
  };

  try {
    const pricing = await getTcgapiSoldComps(
      input
    );

    return respond({
      ok: true,
      pricing,

      evaluationOnly: true,
      // Protected provider cache/control RPCs may write; catalog and inventory do not.
      catalogWrites: false,
      inventoryWrites: false,

      verification: {
        providerReported: true,
        providerCardMatched: true,
        providerPrintingMatched: true,
        currencyReported:
          pricing.currency !== null,

        independentIdentityVerified: false,
        independentSalesVerified: false,
      },
    });
  } catch (error) {
    if (error instanceof SoldCompError) {
      const headers: Record<string, string> = {};

      if (
        error.code === "RATE_LIMITED" &&
        error.retryAt !== null
      ) {
        headers["Retry-After"] = String(
          Math.max(
            1,
            Math.ceil(
              (error.retryAt - Date.now()) / 1000
            )
          )
        );
      }

      console.error(
        "[MintRadar Universal Pricing]",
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
      "[MintRadar Universal Pricing]",
      error instanceof Error
        ? error.name
        : "Unknown error"
    );

    return failure(
      "INTERNAL_ERROR",
      "Unable to retrieve universal sold-comp pricing.",
      500
    );
  }
}

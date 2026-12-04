
import { NextRequest, NextResponse } from "next/server";

import {
  TCGAPI_GAMES,
  TcgapiProviderError,
  getTcgapiProviderStatus,
  searchTcgapi,
} from "../../../../lib/tcgapi-provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * MintRadar — Universal TCG Catalog Search
 *
 * Development-only provider candidate search.
 *
 * No catalog or inventory writes. Protected provider cache/control RPCs only.
 * No automatic catalog imports.
 * No automatic provider matching.
 * No artwork or pricing approvals.
 * No scan-credit consumption.
 */

const SUPPORTED_GAMES = new Set<string>(
  Object.values(TCGAPI_GAMES)
);

function respond(
  data: Record<string, unknown>,
  status = 200,
  extraHeaders: Record<string, string> = {}
) {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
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
      candidates: [],
    },
    status,
    extraHeaders
  );
}

function positiveInteger(
  value: string | null,
  fallback: number,
  maximum: number
): number | null {
  if (value === null) return fallback;

  if (!/^[1-9]\d*$/.test(value)) {
    return null;
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 1 ||
    number > maximum
  ) {
    return null;
  }

  return number;
}

export async function GET(request: NextRequest) {
  // This initial integration is strictly for local evaluation.
  // Hosted partner access requires separate authorization,
  // licensing verification, and commercial enablement.

  if (process.env.NODE_ENV !== "development") {
    return failure(
      "DEVELOPMENT_ONLY",
      "Universal TCG catalog evaluation is restricted to local development.",
      403
    );
  }

  const providerStatus = getTcgapiProviderStatus();

  if (!providerStatus.enabled) {
    return failure(
      "PROVIDER_DISABLED",
      "Universal TCG catalog search is disabled.",
      403
    );
  }

  if (!providerStatus.hasApiKey) {
    return failure(
      "MISSING_API_KEY",
      "TCG API key is not configured.",
      503
    );
  }

  const params = request.nextUrl.searchParams;

  const query = (params.get("q") ?? "").trim();

  const game = (params.get("game") ?? "")
    .trim()
    .toLowerCase();

  const page = positiveInteger(
    params.get("page"),
    1,
    100
  );

  const pageSize = positiveInteger(
    params.get("pageSize"),
    20,
    50
  );

  if (query.length < 2 || query.length > 150) {
    return failure(
      "INVALID_QUERY",
      "Search query must contain 2–150 characters.",
      400
    );
  }

  if (!SUPPORTED_GAMES.has(game)) {
    return respond(
      {
        ok: false,
        code: "UNSUPPORTED_GAME",
        error: "A supported TCG game slug is required.",
        supportedGames: Array.from(SUPPORTED_GAMES),
        candidates: [],
      },
      400
    );
  }

  if (page === null || pageSize === null) {
    return failure(
      "INVALID_PAGINATION",
      "Invalid page or page size.",
      400
    );
  }

  try {
    const result = await searchTcgapi({
      query,
      game,
      page,
      pageSize,
    });

    return respond({
      ok: true,
      ...result,

      count: result.candidates.length,

      evaluationOnly: true,
      reviewRequired: true,
      catalogWrites: false,
      commercialAccess: false,

      eligibility: {
        identityApproved: false,
        artworkApproved: false,
        rightsCleared: false,
        pricingVerified: false,
        languageVerified: false,
        importEligible: false,
      },

      note:
        "Provider candidates are evaluation evidence only. " +
        "Exact card identity, language, artwork eligibility, " +
        "and pricing must be established before catalog import.",
    });
  } catch (error) {
    if (error instanceof TcgapiProviderError) {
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
        "[MintRadar Universal TCG Search]",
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
      "[MintRadar Universal TCG Search]",
      error instanceof Error
        ? error.name
        : "Unknown error"
    );

    return failure(
      "INTERNAL_ERROR",
      "Unable to complete universal TCG catalog search.",
      500
    );
  }
}

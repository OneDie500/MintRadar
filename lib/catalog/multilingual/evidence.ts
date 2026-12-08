
/**
 * MintRadar — Multilingual Catalog Evidence
 *
 * Normalize and compare independently acquired
 * catalog set identity claims.
 *
 * Factual agreement is not independent verification.
 *
 * No network requests.
 * No database operations.
 * No automatic approvals.
 */

import { createHash } from "node:crypto";

import {
  isCatalogSourceUrlAllowed,
} from "./source-policy";

import type {
  CatalogLanguage,
  CatalogSetIdentity,
  CatalogIdentityClaims,
  CatalogIdentityComparison,
  CatalogEvidenceSignal,
  CatalogEvidenceRecord,
  CatalogSourceAuthorization,
} from "./types";

const SUPPORTED_LANGUAGES: readonly CatalogLanguage[] = [
  "EN",
  "JP",
  "CN",
  "CN-TW",
];

const MAX_NAME_LENGTH = 500;
const MAX_CODE_LENGTH = 100;
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function invalidEvidence(
  reason: string
): never {
  throw new Error(
    `INVALID_CATALOG_EVIDENCE:${reason}`
  );
}

/**
 * Preserve meaningful characters, including
 * Japanese and Chinese scripts.
 *
 * Normalize Unicode and whitespace only.
 * Do not translate, transliterate or remove
 * punctuation to manufacture a match.
 */

export function normalizeCatalogSetName(
  value: string
): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

function normalizePrintedCode(
  value: string
): string {
  return value
    .normalize("NFKC")
    .trim()
    .toUpperCase();
}

function normalizeOptionalString(
  value: unknown,
  maxLength: number,
  field: string
): string | null {
  if (
    value === null ||
    value === undefined
  ) {
    return null;
  }

  if (typeof value !== "string") {
    return invalidEvidence(field);
  }

  const normalized = value
    .normalize("NFKC")
    .trim();

  if (
    !normalized ||
    normalized.length > maxLength
  ) {
    return invalidEvidence(field);
  }

  return normalized;
}

/**
 * Require a complete, valid calendar date.
 *
 * Never convert a partial release date into
 * an invented month or day.
 */

export function isExactCatalogDate(
  value: unknown
): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith("0000-")
  ) {
    return false;
  }

  const timestamp = Date.parse(
    `${value}T00:00:00.000Z`
  );

  if (!Number.isFinite(timestamp)) {
    return false;
  }

  return (
    new Date(timestamp)
      .toISOString()
      .slice(0, 10) === value
  );
}

function normalizeOptionalDate(
  value: unknown
): string | null {
  if (
    value === null ||
    value === undefined
  ) {
    return null;
  }

  if (!isExactCatalogDate(value)) {
    return invalidEvidence("RELEASE_DATE");
  }

  return value;
}

function normalizeOptionalCardCount(
  value: unknown
): number | null {
  if (
    value === null ||
    value === undefined
  ) {
    return null;
  }

  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    return invalidEvidence("CARD_COUNT");
  }

  return value;
}

function normalizeOptionalLanguage(
  value: unknown
): CatalogLanguage | null {
  if (
    value === null ||
    value === undefined
  ) {
    return null;
  }

  if (
    typeof value !== "string" ||
    !SUPPORTED_LANGUAGES.includes(
      value as CatalogLanguage
    )
  ) {
    return invalidEvidence("LANGUAGE");
  }

  return value as CatalogLanguage;
}

/**
 * Normalize structured identity claims.
 *
 * Adapters must explicitly map source-specific
 * language and checklist semantics before
 * calling this function.
 */

export function normalizeCatalogIdentityClaims(
  input: unknown
): CatalogIdentityClaims {
  if (!isObject(input)) {
    return invalidEvidence("CLAIMS");
  }

  return {
    originalName: normalizeOptionalString(
      input.originalName,
      MAX_NAME_LENGTH,
      "ORIGINAL_NAME"
    ),

    language: normalizeOptionalLanguage(
      input.language
    ),

    releasedAt: normalizeOptionalDate(
      input.releasedAt
    ),

    cardCount: normalizeOptionalCardCount(
      input.cardCount
    ),

    printedCode: normalizeOptionalString(
      input.printedCode,
      MAX_CODE_LENGTH,
      "PRINTED_CODE"
    ),
  };
}

function compareValues<T>(
  expected: T | null,
  observed: T | null
): CatalogEvidenceSignal {
  if (
    expected === null ||
    observed === null
  ) {
    return "unavailable";
  }

  return expected === observed
    ? "match"
    : "conflict";
}

/**
 * Printed codes are compared only when their
 * namespaces and semantics are established.
 *
 * A provider's external ID is not automatically
 * an officially printed expansion code.
 */

export type CatalogComparisonOptions = {
  comparablePrintedCode?: string | null;

  cardCountSemanticsConfirmed?: boolean;
};

export function compareCatalogIdentity(
  expected: CatalogSetIdentity,
  observed: CatalogIdentityClaims,
  options: CatalogComparisonOptions = {}
): CatalogIdentityComparison {
  const claims =
    normalizeCatalogIdentityClaims(observed);

  const originalName = compareValues(
    normalizeCatalogSetName(
      expected.originalName
    ),

    claims.originalName === null
      ? null
      : normalizeCatalogSetName(
          claims.originalName
        )
  );

  const language = compareValues(
    expected.language,
    claims.language
  );

  const releaseDate = compareValues(
    isExactCatalogDate(expected.releasedAt)
      ? expected.releasedAt
      : null,

    claims.releasedAt
  );

  const cardCount =
    options.cardCountSemanticsConfirmed === true
      ? compareValues(
          normalizeOptionalCardCount(
            expected.cardCount
          ),
          claims.cardCount
        )
      : "unavailable";

  const expectedPrintedCode =
    normalizeOptionalString(
      options.comparablePrintedCode,
      MAX_CODE_LENGTH,
      "EXPECTED_PRINTED_CODE"
    );

  const printedCode = compareValues(
    expectedPrintedCode === null
      ? null
      : normalizePrintedCode(
          expectedPrintedCode
        ),

    claims.printedCode === null
      ? null
      : normalizePrintedCode(
          claims.printedCode
        )
  );

  const signals = {
    originalName,
    language,
    releaseDate,
    cardCount,
    printedCode,
  } satisfies Record<
    string,
    CatalogEvidenceSignal
  >;

  const blockers: string[] = [];
  const cautions: string[] = [];

  for (const [field, signal] of Object.entries(
    signals
  )) {
    if (signal === "conflict") {
      blockers.push(
        `${field}_conflict`
      );
    }

    if (signal === "unavailable") {
      cautions.push(
        `${field}_unavailable`
      );
    }
  }

  if (
    options.cardCountSemanticsConfirmed !== true
  ) {
    cautions.push(
      "card_count_semantics_unconfirmed"
    );
  }

  if (expectedPrintedCode === null) {
    cautions.push(
      "no_comparable_printed_code"
    );
  }

  const factualAgreement =
    blockers.length === 0 &&
    originalName === "match" &&
    language === "match" &&
    releaseDate === "match" &&
    cardCount === "match";

  return {
    ...signals,

    blockers,
    cautions,

    factualAgreement,

    independentlyVerified: false,
    rightsCleared: false,
    publicationEligible: false,
  };
}

/**
 * Hash the actual retrieved response bytes.
 *
 * Never hash the expected catalog record
 * and represent it as independent evidence.
 */

export function hashCatalogSourceContent(
  content: Uint8Array
): string {
  if (
    !(content instanceof Uint8Array) ||
    content.byteLength === 0 ||
    content.byteLength > MAX_CONTENT_BYTES
  ) {
    return invalidEvidence("CONTENT_SIZE");
  }

  return createHash("sha256")
    .update(content)
    .digest("hex");
}

export type BuildCatalogIdentityEvidenceInput = {
  authorization: CatalogSourceAuthorization;

  expected: CatalogSetIdentity;

  observed: unknown;

  sourceUrl: string;

  retrievedAt: string;

  contentSha256: string;

  comparisonOptions?: CatalogComparisonOptions;
};

/**
 * Build a normalized evidence record.
 *
 * The source adapter must supply claims
 * extracted from the actual source response.
 *
 * Raw response bodies are never included
 * in the resulting evidence record.
 */

export function buildCatalogIdentityEvidence(
  input: BuildCatalogIdentityEvidenceInput
): CatalogEvidenceRecord {
  const policy = input.authorization;

  if (
    policy.enabled !== true ||
    (
      policy.licensingStatus !== "approved" &&
      policy.licensingStatus !== "restricted"
    ) ||
    policy.automatedAccessAllowed !== true ||
    policy.commercialResearchAllowed !== true ||
    policy.provenanceReviewed !== true ||
    policy.normalizedEvidenceRetention.mode !==
      "permanent"
  ) {
    return invalidEvidence(
      "SOURCE_NOT_AUTHORIZED"
    );
  }

  if (
    !isCatalogSourceUrlAllowed(
      policy,
      input.sourceUrl
    )
  ) {
    return invalidEvidence("SOURCE_URL");
  }

  if (
    typeof input.retrievedAt !== "string"
  ) {
    return invalidEvidence(
      "RETRIEVAL_TIMESTAMP"
    );
  }

  const retrievedTimestamp =
    Date.parse(input.retrievedAt);

  if (
    !Number.isFinite(retrievedTimestamp) ||
    retrievedTimestamp > Date.now()
  ) {
    return invalidEvidence(
      "RETRIEVAL_TIMESTAMP"
    );
  }

  if (
    typeof input.contentSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(
      input.contentSha256
    )
  ) {
    return invalidEvidence("CONTENT_HASH");
  }

  if (
    typeof policy.sourceId !== "string" ||
    !policy.sourceId.trim() ||
    policy.sourceId.length > 200
  ) {
    return invalidEvidence("SOURCE_ID");
  }

  const claims =
    normalizeCatalogIdentityClaims(
      input.observed
    );

  if (
    Object.values(claims).every(
      (value) => value === null
    )
  ) {
    return invalidEvidence("EMPTY_CLAIMS");
  }

  const comparison =
    compareCatalogIdentity(
      input.expected,
      claims,
      input.comparisonOptions
    );

  return {
    source: policy.sourceId,

    sourceUrl: input.sourceUrl,

    retrievedAt:
      new Date(
        retrievedTimestamp
      ).toISOString(),

    contentSha256: input.contentSha256,

    claims: {
      evidenceType: "catalog_set_identity",

      catalogSetId: input.expected.id,

      metadataRevision:
        input.expected.metadataRevision,

      observed: {
        ...claims,
      },

      comparison: {
        ...comparison,
      },

      provenance: {
        provider: policy.provider,

        authorizationReference:
          policy.authorizationReference,

        licensingReviewedAt:
          policy.licensingReviewedAt,

        upstreamSources: [
          ...policy.upstreamSources,
        ],

        normalizedEvidenceRetention:
          "permanent",

        rawResponseStored: false,

        contentHashAlgorithm: "sha256",
      },
    },

    rightsCleared: false,

    independentlyVerified: false,
  };
}

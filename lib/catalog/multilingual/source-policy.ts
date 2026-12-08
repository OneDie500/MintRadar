
/**
 * MintRadar — Multilingual Source Authorization
 *
 * Fail-closed authorization for independent
 * catalog evidence acquisition.
 *
 * No network requests.
 * No database operations.
 * No automatic source activation.
 */

import type {
  CatalogSourceAuthorization,
  CatalogSourceRequest,
} from "./types";

export type SourceAuthorizationError =
  | "SOURCE_NOT_CONFIGURED"
  | "SOURCE_DISABLED"
  | "LICENSING_NOT_VERIFIED"
  | "AUTHORIZATION_REFERENCE_MISSING"
  | "AUTOMATED_ACCESS_NOT_ALLOWED"
  | "COMMERCIAL_RESEARCH_NOT_ALLOWED"
  | "EVIDENCE_RETENTION_NOT_ALLOWED"
  | "PROVENANCE_NOT_REVIEWED"
  | "SOURCE_NOT_INDEPENDENT"
  | "LANGUAGE_NOT_SUPPORTED"
  | "CANDIDATE_KIND_NOT_SUPPORTED"
  | "INVALID_SOURCE_ORIGIN"
  | "INVALID_SOURCE_CONFIGURATION";

export type SourceAuthorizationResult =
  | {
      ok: true;
      authorization: CatalogSourceAuthorization;
    }
  | {
      ok: false;
      code: SourceAuthorizationError;
    };

/**
 * Sources remain disabled until their access,
 * licensing, retention and provenance have
 * been explicitly reviewed.
 */

const SOURCE_POLICIES: readonly CatalogSourceAuthorization[] = [
  {
    sourceId: "pokemon-japan-official",
    provider: "pokemon-japan-official",

    enabled: false,

    licensingStatus: "unverified",
    licensingReviewedAt: null,
    authorizationReference: null,

    automatedAccessAllowed: false,
    commercialResearchAllowed: false,

    normalizedEvidenceRetention: {
      mode: "prohibited",
    },

    rawResponseStorageAllowed: false,

    supportedLanguages: ["JP"],

    supportedCandidateKinds: [
      "identity",
      "translation",
      "relationship",
    ],

    allowedOrigins: [
      "https://www.pokemon-card.com",
    ],

    upstreamSources: [],

    provenanceReviewed: false,
  },

  {
    sourceId: "pokemon-english-official",
    provider: "pokemon-english-official",

    enabled: false,

    licensingStatus: "unverified",
    licensingReviewedAt: null,
    authorizationReference: null,

    automatedAccessAllowed: false,
    commercialResearchAllowed: false,

    normalizedEvidenceRetention: {
      mode: "prohibited",
    },

    rawResponseStorageAllowed: false,

    supportedLanguages: ["EN"],

    supportedCandidateKinds: [
      "identity",
      "translation",
      "relationship",
    ],

    allowedOrigins: [
      "https://www.pokemon.com",
    ],

    upstreamSources: [],

    provenanceReviewed: false,
  },

  {
    sourceId: "bulbapedia",
    provider: "bulbapedia",

    enabled: false,

    licensingStatus: "unverified",
    licensingReviewedAt: null,
    authorizationReference: null,

    automatedAccessAllowed: false,
    commercialResearchAllowed: false,

    normalizedEvidenceRetention: {
      mode: "prohibited",
    },

    rawResponseStorageAllowed: false,

    supportedLanguages: [
      "EN",
      "JP",
      "CN",
      "CN-TW",
    ],

    supportedCandidateKinds: [
      "identity",
      "translation",
      "relationship",
    ],

    allowedOrigins: [
      "https://bulbapedia.bulbagarden.net",
    ],

    upstreamSources: [],

    provenanceReviewed: false,
  },
];

function normalizeSourceId(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function isNonemptyString(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0
  );
}

function isValidReviewTimestamp(
  value: string | null
): boolean {
  if (!value) return false;

  const timestamp = Date.parse(value);

  return (
    Number.isFinite(timestamp) &&
    timestamp <= Date.now()
  );
}

function isValidOrigin(value: string): boolean {
  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.origin === value
    );
  } catch {
    return false;
  }
}

function reject(
  code: SourceAuthorizationError
): SourceAuthorizationResult {
  return {
    ok: false,
    code,
  };
}

export function getCatalogSourceAuthorization(
  sourceId: string
): CatalogSourceAuthorization | null {
  const policy = SOURCE_POLICIES.find(
    (source) => source.sourceId === sourceId
  );

  return policy
    ? structuredClone(policy)
    : null;
}

export function listCatalogSourceAuthorizations():
  CatalogSourceAuthorization[] {
  return SOURCE_POLICIES.map(
    (source) => structuredClone(source)
  );
}

/**
 * Reject known circular provenance.
 *
 * This check detects declared source overlap.
 * It does not independently establish the
 * authenticity of a source's provenance.
 */

function hasSourceOverlap(
  policy: CatalogSourceAuthorization,
  request: CatalogSourceRequest
): boolean {
  const excludedSources = new Set(
    [
      "cardcorpus",
      request.sourceSet.dataSource,
      request.targetSet?.dataSource,
    ]
      .filter(isNonemptyString)
      .map(normalizeSourceId)
  );

  const declaredSources = [
    policy.sourceId,
    policy.provider,
    ...policy.upstreamSources,
  ].map(normalizeSourceId);

  return declaredSources.some(
    (source) => excludedSources.has(source)
  );
}

/**
 * Validate a source against a specific
 * research candidate.
 *
 * Permanent normalized evidence retention
 * is required because the current evidence
 * registry has no expiration mechanism.
 */

export function evaluateCatalogSourceAuthorization(
  policy: CatalogSourceAuthorization | null,
  request: CatalogSourceRequest
): SourceAuthorizationResult {
  if (!policy) {
    return reject("SOURCE_NOT_CONFIGURED");
  }

  if (policy.enabled !== true) {
    return reject("SOURCE_DISABLED");
  }

  if (
    !isNonemptyString(policy.sourceId) ||
    !isNonemptyString(policy.provider) ||
    !Array.isArray(policy.upstreamSources) ||
    !policy.upstreamSources.every(isNonemptyString) ||
    !Array.isArray(policy.supportedLanguages) ||
    !Array.isArray(policy.supportedCandidateKinds) ||
    !Array.isArray(policy.allowedOrigins) ||
    typeof policy.rawResponseStorageAllowed !== "boolean" ||
    !policy.normalizedEvidenceRetention
  ) {
    return reject("INVALID_SOURCE_CONFIGURATION");
  }

  if (
    policy.licensingStatus !== "approved" &&
    policy.licensingStatus !== "restricted"
  ) {
    return reject("LICENSING_NOT_VERIFIED");
  }

  if (
    !isValidReviewTimestamp(
      policy.licensingReviewedAt
    )
  ) {
    return reject("LICENSING_NOT_VERIFIED");
  }

  if (
    !isNonemptyString(
      policy.authorizationReference
    )
  ) {
    return reject(
      "AUTHORIZATION_REFERENCE_MISSING"
    );
  }

  if (policy.automatedAccessAllowed !== true) {
    return reject(
      "AUTOMATED_ACCESS_NOT_ALLOWED"
    );
  }

  if (policy.commercialResearchAllowed !== true) {
    return reject(
      "COMMERCIAL_RESEARCH_NOT_ALLOWED"
    );
  }

  if (
    policy.normalizedEvidenceRetention.mode !==
    "permanent"
  ) {
    return reject(
      "EVIDENCE_RETENTION_NOT_ALLOWED"
    );
  }

  if (policy.provenanceReviewed !== true) {
    return reject(
      "PROVENANCE_NOT_REVIEWED"
    );
  }

  if (hasSourceOverlap(policy, request)) {
    return reject(
      "SOURCE_NOT_INDEPENDENT"
    );
  }

  if (
    !policy.supportedLanguages.includes(
      request.sourceSet.language
    )
  ) {
    return reject(
      "LANGUAGE_NOT_SUPPORTED"
    );
  }

  if (
    request.targetSet &&
    !policy.supportedLanguages.includes(
      request.targetSet.language
    )
  ) {
    return reject(
      "LANGUAGE_NOT_SUPPORTED"
    );
  }

  if (
    !policy.supportedCandidateKinds.includes(
      request.candidateKind
    )
  ) {
    return reject(
      "CANDIDATE_KIND_NOT_SUPPORTED"
    );
  }

  if (
    policy.allowedOrigins.length === 0 ||
    !policy.allowedOrigins.every(isValidOrigin)
  ) {
    return reject(
      "INVALID_SOURCE_ORIGIN"
    );
  }

  return {
    ok: true,
    authorization: structuredClone(policy),
  };
}

/**
 * Production-facing authorization entry point.
 *
 * Resolve policies from the internal registry,
 * never from client-supplied authorization data.
 */

export function authorizeCatalogSource(
  sourceId: string,
  request: CatalogSourceRequest
): SourceAuthorizationResult {
  return evaluateCatalogSourceAuthorization(
    getCatalogSourceAuthorization(sourceId),
    request
  );
}

/**
 * Validate evidence and request URLs against
 * the source's explicitly approved origins.
 *
 * Adapters must also prevent unauthorized
 * redirects during actual HTTP execution.
 */

export function isCatalogSourceUrlAllowed(
  policy: CatalogSourceAuthorization,
  sourceUrl: string
): boolean {
  if (
    typeof sourceUrl !== "string" ||
    sourceUrl.length > 2048
  ) {
    return false;
  }

  try {
    const url = new URL(sourceUrl);

    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      policy.allowedOrigins.includes(url.origin)
    );
  } catch {
    return false;
  }
}

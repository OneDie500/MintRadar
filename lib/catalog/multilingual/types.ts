
/**
 * MintRadar — Multilingual Catalog Evidence Contracts
 *
 * Provider-independent research contracts.
 *
 * Evidence collection does not establish verification,
 * commercial rights, or publication eligibility.
 *
 * No network requests.
 * No database operations.
 */

import type {
  JsonObject,
  ProviderAdapter,
  ProviderRequest,
  ProviderServiceResult,
} from "../../providers/types";

export const CATALOG_EVIDENCE_RESOURCE =
  "catalog_set_evidence" as const;

export type CatalogLanguage =
  | "EN"
  | "JP"
  | "CN"
  | "CN-TW";

export type CatalogCandidateKind =
  | "identity"
  | "translation"
  | "relationship";

export type CatalogJobStatus =
  | "pending"
  | "processing"
  | "retry"
  | "evidence_collected"
  | "needs_review"
  | "blocked"
  | "failed"
  | "superseded";

export type CatalogJobOutcome =
  | "evidence_collected"
  | "retry"
  | "needs_review"
  | "blocked"
  | "failed";

export type CatalogSetIdentity = {
  id: string;
  externalId: string;
  dataSource: string;
  category: string;
  language: CatalogLanguage;
  originalName: string;
  metadataRevision: number;
  cardCount: number | null;
  releasedAt: string | null;
  code: string | null;
};

export type CatalogResearchJob = {
  candidate_id: string;
  queue_sha256: string;
  candidate_kind: CatalogCandidateKind;
  priority: number;

  source_set_id: string;
  source_set_revision: number;

  target_set_id: string | null;
  target_set_revision: number | null;

  candidate_payload: JsonObject;

  status: CatalogJobStatus;

  attempts: number;
  max_attempts: number;

  next_attempt_at: string | null;

  lease_token: string | null;
  lease_expires_at: string | null;

  last_error_code: string | null;

  created_at: string;
  updated_at: string;
};

export type ClaimedCatalogResearchJob =
  CatalogResearchJob & {
    status: "processing";
    lease_token: string;
    lease_expires_at: string;
    next_attempt_at: null;
  };

export type CatalogEvidenceRetention =
  | {
      mode: "prohibited";
    }
  | {
      mode: "temporary";
      retentionSeconds: number;
    }
  | {
      mode: "permanent";
    };

export type CatalogSourceAuthorization = {
  sourceId: string;
  provider: string;

  enabled: boolean;

  licensingStatus:
    | "unverified"
    | "approved"
    | "restricted"
    | "prohibited";

  licensingReviewedAt: string | null;
  authorizationReference: string | null;

  automatedAccessAllowed: boolean;
  commercialResearchAllowed: boolean;

  normalizedEvidenceRetention:
    CatalogEvidenceRetention;

  rawResponseStorageAllowed: boolean;

  supportedLanguages:
    readonly CatalogLanguage[];

  supportedCandidateKinds:
    readonly CatalogCandidateKind[];

  allowedOrigins: readonly string[];

  upstreamSources: readonly string[];

  provenanceReviewed: boolean;
};

export type CatalogEvidenceClaims = JsonObject;

export type CatalogEvidenceRecord = {
  source: string;
  sourceUrl: string;
  retrievedAt: string;
  contentSha256: string;

  claims: CatalogEvidenceClaims;

  rightsCleared: false;
  independentlyVerified: false;
};

export type CatalogIdentityClaims = {
  originalName: string | null;
  language: CatalogLanguage | null;
  releasedAt: string | null;
  cardCount: number | null;
  printedCode: string | null;
};

export type CatalogEvidenceSignal =
  | "match"
  | "conflict"
  | "unavailable";

export type CatalogIdentityComparison = {
  originalName: CatalogEvidenceSignal;
  language: CatalogEvidenceSignal;
  releaseDate: CatalogEvidenceSignal;
  cardCount: CatalogEvidenceSignal;
  printedCode: CatalogEvidenceSignal;

  blockers: string[];
  cautions: string[];

  factualAgreement: boolean;

  independentlyVerified: false;
  rightsCleared: false;
  publicationEligible: false;
};

export type CatalogSourceRequest = {
  candidateId: string;
  candidateKind: CatalogCandidateKind;

  sourceSet: CatalogSetIdentity;
  targetSet: CatalogSetIdentity | null;
};

export type CatalogSourceAdapter = {
  sourceId: string;

  buildRequest(
    input: CatalogSourceRequest
  ): ProviderRequest;

  execute: ProviderAdapter;

  normalize(
    result: Extract<
      ProviderServiceResult,
      { ok: true }
    >,
    input: CatalogSourceRequest
  ): CatalogEvidenceRecord[];
};

export type CatalogJobCompletionInput = {
  candidateId: string;
  leaseToken: string;
} & (
  | {
      outcome: "evidence_collected";
      evidence: CatalogEvidenceRecord[];
      errorCode: null;
    }
  | {
      outcome:
        | "retry"
        | "needs_review"
        | "blocked"
        | "failed";

      evidence: null;
      errorCode: string;
    }
);

export type CatalogJobCompletionResult =
  | {
      ok: true;
      candidateId: string;
      status: CatalogJobStatus;
      attempts: number;
      errorCode: string | null;
      evidenceStored: boolean;

      identityVerified: false;
      rightsCleared: false;
      publicationEligible: false;
    }
  | {
      ok: false;
      code:
        | "JOB_NOT_FOUND"
        | "LEASE_NOT_OWNED";
    };

export type CatalogWorkerResult = {
  ok: boolean;

  candidateId: string;

  status:
    | "not_authorized"
    | "not_claimed"
    | "completed"
    | "completion_rejected"
    | "database_outcome_uncertain"
    | "dry_run";

  providerCalls: number;
  evidenceRecords: number;

  identityVerified: false;
  rightsCleared: false;
  publicationEligible: false;

  errorCode?: string;

  completion?: CatalogJobCompletionResult;
};

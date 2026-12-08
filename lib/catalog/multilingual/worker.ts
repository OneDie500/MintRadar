
/**
 * MintRadar — Controlled Catalog Evidence Worker
 *
 * Initial scope: Japanese Neo1 identity candidate.
 *
 * Production live execution remains disabled.
 * Synthetic execution uses injected dependencies.
 *
 * No automatic verification or publication.
 */

import "server-only";

import {
  universalProviderService,
} from "../../providers/service";

import {
  callProviderRpc,
} from "../../providers/supabase-rpc";

import {
  authorizeCatalogSource,
  isCatalogSourceUrlAllowed,
  evaluateCatalogSourceAuthorization,
} from "./source-policy";

import {
  buildCatalogIdentityEvidence,
} from "./evidence";

import {
  claimControlledIdentityJob,
  completeControlledIdentityJob,
  CONTROLLED_IDENTITY_CANDIDATE,
  CONTROLLED_SOURCE_SET_ID,
  INITIAL_QUEUE_SHA256,
} from "./queue-rpc";

import {
  CATALOG_EVIDENCE_RESOURCE,
} from "./types";

import type {
  CatalogSourceAdapter,
  CatalogSourceRequest,
  CatalogSetIdentity,
  CatalogWorkerResult,
  CatalogJobCompletionInput,
  CatalogJobCompletionResult,
  CatalogEvidenceRecord,
  ClaimedCatalogResearchJob,
  CatalogSourceAuthorization,
} from "./types";

import type {
  ProviderRequest,
  ProviderServiceResult,
} from "../../providers/types";

import type {
  CatalogWorkerDependencies,
} from "./worker-dependencies";

/**
 * Production hard gate.
 *
 * No environment variable can enable
 * live research.
 */

function isLiveExecutionEnabled(): boolean {
  return false;
}

const CONTROLLED_SET: Readonly<CatalogSetIdentity> =
  Object.freeze({
    id: CONTROLLED_SOURCE_SET_ID,
    externalId: "neo1",
    dataSource: "tcgdex",
    category: "Pokemon",
    language: "JP",
    originalName: "金、銀、新世界へ...",
    metadataRevision: 1,
    cardCount: 96,
    releasedAt: "2000-02-04",
    code: "neo1",
  });

const SYNTHETIC_SOURCE_ID =
  "synthetic-test-source";

const SYNTHETIC_ORIGIN =
  "https://example.invalid";

const SYNTHETIC_LEASE_TOKEN =
  "00000000-0000-4000-8000-000000000001";

export type ControlledWorkerOptions = {
  sourceId: string;
  adapter?: CatalogSourceAdapter;
  dryRun?: boolean;
};

type WorkerStatus =
  CatalogWorkerResult["status"];

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

export function getControlledSourceRequest():
  CatalogSourceRequest {
  return {
    candidateId:
      CONTROLLED_IDENTITY_CANDIDATE,

    candidateKind: "identity",

    sourceSet: {
      ...CONTROLLED_SET,
    },

    targetSet: null,
  };
}

function result(
  status: WorkerStatus,
  options: {
    ok?: boolean;
    providerCalls?: number;
    evidenceRecords?: number;
    errorCode?: string;
    completion?: CatalogJobCompletionResult;
  } = {}
): CatalogWorkerResult {
  return {
    ok: options.ok ?? false,

    candidateId:
      CONTROLLED_IDENTITY_CANDIDATE,

    status,

    providerCalls:
      options.providerCalls ?? 0,

    evidenceRecords:
      options.evidenceRecords ?? 0,

    identityVerified: false,
    rightsCleared: false,
    publicationEligible: false,

    ...(options.errorCode
      ? { errorCode: options.errorCode }
      : {}),

    ...(options.completion
      ? { completion: options.completion }
      : {}),
  };
}

/**
 * Validate the exact controlled job identity.
 */

export function validateControlledJobIdentity(
  job: ClaimedCatalogResearchJob,
  now = Date.now()
): boolean {
  const leaseExpiresAt =
    Date.parse(job.lease_expires_at);

  if (
    !Number.isFinite(now) ||

    !Number.isFinite(leaseExpiresAt) ||

    job.candidate_id !==
      CONTROLLED_IDENTITY_CANDIDATE ||

    job.queue_sha256 !==
      INITIAL_QUEUE_SHA256 ||

    job.candidate_kind !== "identity" ||

    job.source_set_id !==
      CONTROLLED_SOURCE_SET_ID ||

    job.source_set_revision !== 1 ||

    job.status !== "processing" ||

    job.target_set_id !== null ||

    job.target_set_revision !== null ||

    job.next_attempt_at !== null ||

    job.last_error_code !== null ||

    typeof job.lease_token !== "string" ||

    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(job.lease_token) ||

    !Number.isSafeInteger(job.attempts) ||

    !Number.isSafeInteger(job.max_attempts) ||

    job.attempts < 1 ||

    job.max_attempts > 20 ||

    job.attempts > job.max_attempts ||

    leaseExpiresAt <= now
  ) {
    return false;
  }

  const payload = job.candidate_payload;

  if (
    !isObject(payload) ||

    payload.candidateId !==
      CONTROLLED_IDENTITY_CANDIDATE ||

    payload.kind !== "identity" ||

    payload.verificationStatus !== "pending" ||

    payload.rightsCleared !== false ||

    payload.eligibleForPublication !== false ||

    !Array.isArray(payload.dependencies) ||

    payload.dependencies.length !== 0 ||

    !Array.isArray(payload.independentEvidence) ||

    payload.independentEvidence.length !== 0
  ) {
    return false;
  }

  const evidence = payload.evidence;

  if (!isObject(evidence)) {
    return false;
  }

  const mint = evidence.mint;

  if (!isObject(mint)) {
    return false;
  }

  return (
    mint.id === CONTROLLED_SET.id &&

    mint.external_id ===
      CONTROLLED_SET.externalId &&

    mint.data_source ===
      CONTROLLED_SET.dataSource &&

    mint.category ===
      CONTROLLED_SET.category &&

    mint.language ===
      CONTROLLED_SET.language &&

    mint.name ===
      CONTROLLED_SET.originalName &&

    mint.metadata_revision ===
      CONTROLLED_SET.metadataRevision &&

    mint.card_count ===
      CONTROLLED_SET.cardCount &&

    mint.released_at ===
      CONTROLLED_SET.releasedAt &&

    mint.code === CONTROLLED_SET.code
  );
}

/**
 * Production provider policy preflight.
 */

async function providerPolicyAllowsResearch(
  authorization: CatalogSourceAuthorization
): Promise<boolean> {
  const policy = await callProviderRpc(
    "read_provider_cache_policy",
    {
      p_provider:
        authorization.provider,

      p_resource_type:
        CATALOG_EVIDENCE_RESOURCE,
    }
  );

  if (!isObject(policy)) {
    return false;
  }

  return (
    policy.status === "configured" &&

    policy.provider ===
      authorization.provider &&

    policy.resource_type ===
      CATALOG_EVIDENCE_RESOURCE &&

    policy.enabled === true &&

    policy.request_allowed === true &&

    policy.licensing_verified === true &&

    (
      policy.licensing_status === "approved" ||
      policy.licensing_status === "restricted"
    ) &&

    policy.resource_quota_configured === true &&

    policy.aggregate_quota_configured === true &&

    policy.aggregate_quota_enabled === true &&

    policy.persistent_cache_allowed === false &&

    policy.stale_serving_allowed === false &&

    policy.freshness_seconds === 0 &&

    policy.retention_seconds === 0
  );
}

function validateProviderRequest(
  request: ProviderRequest,
  authorization: CatalogSourceAuthorization
): boolean {
  return (
    request.provider ===
      authorization.provider &&

    request.resourceType ===
      CATALOG_EVIDENCE_RESOURCE &&

    request.allowStale !== true &&

    typeof request.cacheKey === "string" &&

    request.cacheKey.length > 0 &&

    Number.isSafeInteger(
      request.keyVersion
    ) &&

    request.keyVersion > 0 &&

    request.requestParameters?.candidateId ===
      CONTROLLED_IDENTITY_CANDIDATE &&

    request.requestParameters?.metadataRevision ===
      CONTROLLED_SET.metadataRevision
  );
}

/**
 * Rebuild evidence centrally.
 *
 * Adapter approval flags and arbitrary
 * extra claims are never trusted.
 */

export function validateAndRebuildEvidence(
  records: CatalogEvidenceRecord[],
  authorization: CatalogSourceAuthorization,
  fetchedAt: string
): CatalogEvidenceRecord[] {
  if (
    !Array.isArray(records) ||
    records.length !== 1
  ) {
    throw new Error(
      "INVALID_EVIDENCE_RECORD_COUNT"
    );
  }

  const record = records[0];

  if (
    !isObject(record) ||

    record.source !==
      authorization.sourceId ||

    !isCatalogSourceUrlAllowed(
      authorization,
      record.sourceUrl
    ) ||

    record.rightsCleared !== false ||

    record.independentlyVerified !== false ||

    !isObject(record.claims) ||

    record.claims.evidenceType !==
      "catalog_set_identity" ||

    record.claims.catalogSetId !==
      CONTROLLED_SET.id ||

    record.claims.metadataRevision !==
      CONTROLLED_SET.metadataRevision ||

    !isObject(record.claims.observed)
  ) {
    throw new Error(
      "INVALID_EVIDENCE_RECORD"
    );
  }

  const retrievedAt =
    Date.parse(record.retrievedAt);

  const fetchedTimestamp =
    Date.parse(fetchedAt);

  if (
    !Number.isFinite(retrievedAt) ||

    !Number.isFinite(fetchedTimestamp) ||

    Math.abs(
      retrievedAt - fetchedTimestamp
    ) > 120000
  ) {
    throw new Error(
      "INVALID_EVIDENCE_TIMESTAMP"
    );
  }

  return [
    buildCatalogIdentityEvidence({
      authorization,

      expected: {
        ...CONTROLLED_SET,
      },

      observed:
        record.claims.observed,

      sourceUrl:
        record.sourceUrl,

      retrievedAt:
        record.retrievedAt,

      contentSha256:
        record.contentSha256,

      comparisonOptions: {
        cardCountSemanticsConfirmed: false,
        comparablePrintedCode: null,
      },
    }),
  ];
}

function failureCompletion(
  job: ClaimedCatalogResearchJob,
  outcome:
    | "retry"
    | "needs_review"
    | "blocked"
    | "failed",
  errorCode: string
): CatalogJobCompletionInput {
  return {
    candidateId:
      job.candidate_id,

    leaseToken:
      job.lease_token,

    outcome,

    evidence: null,

    errorCode,
  };
}

/**
 * Complete exactly once.
 *
 * Never automatically retry an uncertain
 * completion operation.
 */

async function finishJob(
  dependencies: CatalogWorkerDependencies,
  input: CatalogJobCompletionInput,
  providerCalls: number
): Promise<CatalogWorkerResult> {
  try {
    const completion =
      await dependencies.completeJob(
        input
      );

    if (!completion.ok) {
      return result(
        "completion_rejected",
        {
          providerCalls,

          errorCode:
            completion.code,

          completion,
        }
      );
    }

    const allowedStatuses =
      new Set<string>([
        input.outcome,
        "superseded",
      ]);

    if (input.outcome === "retry") {
      allowedStatuses.add("failed");
    }

    if (
      input.outcome === "evidence_collected"
    ) {
      allowedStatuses.add("needs_review");
    }

    if (
      completion.candidateId !==
        input.candidateId ||

      !allowedStatuses.has(
        completion.status
      ) ||

      !Number.isSafeInteger(
        completion.attempts
      ) ||

      completion.attempts < 1 ||

      completion.attempts > 20 ||

      completion.identityVerified !== false ||

      completion.rightsCleared !== false ||

      completion.publicationEligible !== false ||

      completion.evidenceStored !==
        (
          completion.status ===
          "evidence_collected"
        ) ||

      (
        completion.status ===
          "evidence_collected"
          ? completion.errorCode !== null
          : (
              typeof completion.errorCode !==
                "string" ||

              !/^[A-Z0-9_]{1,64}$/.test(
                completion.errorCode
              )
            )
      )
    ) {
      throw new Error(
        "INVALID_COMPLETION_RESPONSE"
      );
    }

    return result("completed", {
      ok:
        completion.status ===
        "evidence_collected",

      providerCalls,

      evidenceRecords:
        completion.evidenceStored &&
        input.outcome ===
          "evidence_collected"
          ? input.evidence.length
          : 0,

      ...(completion.errorCode
        ? {
            errorCode:
              completion.errorCode,
          }
        : {}),

      completion,
    });
  } catch {
    return result(
      "database_outcome_uncertain",
      {
        providerCalls,

        errorCode:
          "COMPLETION_OUTCOME_UNCERTAIN",
      }
    );
  }
}

function providerFailureCompletion(
  job: ClaimedCatalogResearchJob,
  failure: Extract<
    ProviderServiceResult,
    { ok: false }
  >
): CatalogJobCompletionInput {
  const authorizationFailures = [
    "POLICY_MISSING",
    "PROVIDER_DISABLED",
    "LICENSING_NOT_VERIFIED",
    "REQUEST_NOT_AUTHORIZED",
    "POLICY_CHANGED",
  ];

  if (
    authorizationFailures.includes(
      failure.code
    )
  ) {
    return failureCompletion(
      job,
      "blocked",
      failure.code
    );
  }

  return failureCompletion(
    job,

    failure.retryable
      ? "retry"
      : "needs_review",

    failure.code
  );
}

/**
 * Ensure authorization has not changed
 * during the research operation.
 */

function authorizationFingerprint(
  authorization: CatalogSourceAuthorization
): string {
  return JSON.stringify({
    sourceId:
      authorization.sourceId,

    provider:
      authorization.provider,

    enabled:
      authorization.enabled,

    licensingStatus:
      authorization.licensingStatus,

    licensingReviewedAt:
      authorization.licensingReviewedAt,

    authorizationReference:
      authorization.authorizationReference,

    automatedAccessAllowed:
      authorization.automatedAccessAllowed,

    commercialResearchAllowed:
      authorization.commercialResearchAllowed,

    normalizedEvidenceRetention:
      authorization.normalizedEvidenceRetention,

    rawResponseStorageAllowed:
      authorization.rawResponseStorageAllowed,

    supportedLanguages:
      [...authorization.supportedLanguages].sort(),

    supportedCandidateKinds:
      [...authorization.supportedCandidateKinds].sort(),

    allowedOrigins:
      [...authorization.allowedOrigins].sort(),

    upstreamSources:
      [...authorization.upstreamSources].sort(),

    provenanceReviewed:
      authorization.provenanceReviewed,
  });
}

/**
 * Shared execution core.
 *
 * Private: callers cannot inject dependencies
 * into the production entry point.
 */

async function executeControlledCore(
  options: ControlledWorkerOptions,
  dependencies: CatalogWorkerDependencies
): Promise<CatalogWorkerResult> {
  const request =
    getControlledSourceRequest();

  const authorizationResult =
    dependencies.authorizeSource(
      options.sourceId,
      request
    );

  if (!authorizationResult.ok) {
    return result(
      "not_authorized",
      {
        errorCode:
          authorizationResult.code,
      }
    );
  }

  const authorization =
    structuredClone(
      authorizationResult.authorization
    );

  const originalFingerprint =
    authorizationFingerprint(
      authorization
    );

  function currentAuthorization():
    CatalogSourceAuthorization | null {
    const current =
      dependencies.authorizeSource(
        options.sourceId,
        getControlledSourceRequest()
      );

    if (
      !current.ok ||

      authorizationFingerprint(
        current.authorization
      ) !== originalFingerprint
    ) {
      return null;
    }

    return current.authorization;
  }

  if (options.dryRun !== false) {
    return result("dry_run", {
      ok: true,
    });
  }

  const adapter = options.adapter;

  if (
    !adapter ||

    adapter.sourceId !==
      authorization.sourceId
  ) {
    return result(
      "not_authorized",
      {
        errorCode:
          "SOURCE_ADAPTER_NOT_CONFIGURED",
      }
    );
  }

  let providerRequest: ProviderRequest;

  try {
    providerRequest =
      structuredClone(
        adapter.buildRequest(request)
      );

    if (
      !validateProviderRequest(
        providerRequest,
        authorization
      )
    ) {
      return result(
        "not_authorized",
        {
          errorCode:
            "INVALID_PROVIDER_REQUEST",
        }
      );
    }

    const policyAllowed =
      await dependencies.readProviderPolicy(
        authorization
      );

    if (
      !policyAllowed ||
      !currentAuthorization()
    ) {
      return result(
        "not_authorized",
        {
          errorCode:
            "PROVIDER_POLICY_NOT_AUTHORIZED",
        }
      );
    }
  } catch {
    return result(
      "not_authorized",
      {
        errorCode:
          "SOURCE_PREFLIGHT_FAILED",
      }
    );
  }

  let job:
    | ClaimedCatalogResearchJob
    | null;

  try {
    job =
      await dependencies.claimJob(
        300
      );
  } catch {
    return result(
      "database_outcome_uncertain",
      {
        errorCode:
          "CLAIM_OUTCOME_UNCERTAIN",
      }
    );
  }

  if (!job) {
    return result("not_claimed");
  }

  let providerCalls = 0;

  if (
    !validateControlledJobIdentity(
      job,
      dependencies.now()
    )
  ) {
    // Do not attempt completion using an
    // unexpected candidate or invalid lease.
    return result(
      "database_outcome_uncertain",
      {
        errorCode:
          "CLAIMED_IDENTITY_MISMATCH",
      }
    );
  }

  const claimedJob = job;

  function finish(
    input: CatalogJobCompletionInput
  ): Promise<CatalogWorkerResult> {
    return finishJob(
      dependencies,
      input,
      providerCalls
    );
  }

  let providerResult:
    ProviderServiceResult;

  let executionBlock:
    string | null = null;

  try {
    providerResult =
      await dependencies.executeProvider(
        providerRequest,

        async (context) => {
          if (providerCalls !== 0) {
            executionBlock =
              "MULTIPLE_ADAPTER_INVOCATIONS";

            throw new Error(
              executionBlock
            );
          }

          if (!currentAuthorization()) {
            executionBlock =
              "SOURCE_AUTHORIZATION_CHANGED";

            throw new Error(
              executionBlock
            );
          }

          const leaseRemaining =
            Date.parse(
              claimedJob.lease_expires_at
            ) - dependencies.now();

          if (
            !Number.isFinite(leaseRemaining) ||
            leaseRemaining < 30000
          ) {
            executionBlock =
              "JOB_LEASE_TOO_SHORT";

            throw new Error(
              executionBlock
            );
          }

          // Count actual adapter invocations,
          // not confirmed HTTP requests.
          providerCalls += 1;

          return adapter.execute(context);
        }
      );
  } catch {
    return finish(
      failureCompletion(
        claimedJob,

        executionBlock ===
          "SOURCE_AUTHORIZATION_CHANGED"
          ? "blocked"
          : executionBlock ===
              "MULTIPLE_ADAPTER_INVOCATIONS"
            ? "needs_review"
            : "retry",

        executionBlock ??
          "PROVIDER_EXECUTION_FAILED"
      )
    );
  }

  if (executionBlock !== null) {
    return finish(
      failureCompletion(
        claimedJob,

        executionBlock ===
          "SOURCE_AUTHORIZATION_CHANGED"
          ? "blocked"
          : executionBlock ===
              "MULTIPLE_ADAPTER_INVOCATIONS"
            ? "needs_review"
            : "retry",

        executionBlock
      )
    );
  }

  if (!providerResult.ok) {
    return finish(
      providerFailureCompletion(
        claimedJob,
        providerResult
      )
    );
  }

  if (
    providerResult.source !==
      "provider-live" ||

    providerResult.provider !==
      authorization.provider ||

    providerResult.resourceType !==
      CATALOG_EVIDENCE_RESOURCE ||

    providerResult.cacheStored !== false ||

    providerCalls !== 1
  ) {
    return finish(
      failureCompletion(
        claimedJob,
        "needs_review",
        "UNEXPECTED_PROVIDER_RESULT"
      )
    );
  }

  let evidence: CatalogEvidenceRecord[];

  try {
    const current =
      currentAuthorization();

    if (
      !current ||

      !await dependencies.readProviderPolicy(
        current
      ) ||

      !currentAuthorization()
    ) {
      return finish(
        failureCompletion(
          claimedJob,
          "blocked",
          "SOURCE_AUTHORIZATION_CHANGED"
        )
      );
    }

    const normalized =
      adapter.normalize(
        providerResult,
        getControlledSourceRequest()
      );

    evidence =
      validateAndRebuildEvidence(
        normalized,
        current,
        providerResult.fetchedAt
      );
  } catch {
    return finish(
      failureCompletion(
        claimedJob,
        "needs_review",
        "EVIDENCE_NORMALIZATION_FAILED"
      )
    );
  }

  if (!currentAuthorization()) {
    return finish(
      failureCompletion(
        claimedJob,
        "blocked",
        "SOURCE_AUTHORIZATION_CHANGED"
      )
    );
  }

  if (
    !validateControlledJobIdentity(
      claimedJob,
      dependencies.now()
    )
  ) {
    return result(
      "database_outcome_uncertain",
      {
        providerCalls,

        errorCode:
          "JOB_LEASE_NO_LONGER_VALID",
      }
    );
  }

  return finish({
    candidateId:
      claimedJob.candidate_id,

    leaseToken:
      claimedJob.lease_token,

    outcome:
      "evidence_collected",

    evidence,

    errorCode: null,
  });
}

/**
 * Production dependencies.
 *
 * These are never exposed to the synthetic
 * execution entry point.
 */

const productionDependencies:
  CatalogWorkerDependencies = {
    authorizeSource:
      authorizeCatalogSource,

    readProviderPolicy:
      providerPolicyAllowsResearch,

    claimJob:
      claimControlledIdentityJob,

    executeProvider:
      (request, adapter) =>
        universalProviderService.execute(
          request,
          adapter
        ),

    completeJob:
      completeControlledIdentityJob,

    now:
      () => Date.now(),
  };

/**
 * Production worker.
 *
 * Existing public entry point preserved.
 */

export async function runControlledEvidenceWorker(
  options: ControlledWorkerOptions
): Promise<CatalogWorkerResult> {
  const authorizationResult =
    authorizeCatalogSource(
      options.sourceId,
      getControlledSourceRequest()
    );

  if (!authorizationResult.ok) {
    return result(
      "not_authorized",
      {
        errorCode:
          authorizationResult.code,
      }
    );
  }

  if (options.dryRun !== false) {
    return result("dry_run", {
      ok: true,
    });
  }

  if (!isLiveExecutionEnabled()) {
    return result(
      "not_authorized",
      {
        errorCode:
          "LIVE_EXECUTION_DISABLED",
      }
    );
  }

  return executeControlledCore(
    options,
    productionDependencies
  );
}

/**
 * Synthetic execution scenarios.
 *
 * No caller-supplied database functions,
 * provider adapters or network callbacks.
 */

export type SyntheticWorkerScenario =
  | "success"
  | "source_disabled"
  | "policy_denied"
  | "no_job"
  | "claim_uncertain"
  | "wrong_identity"
  | "expired_lease"
  | "invalid_lease_timestamp"
  | "short_lease"
  | "authorization_changed"
  | "authorization_changed_after_provider"
  | "policy_changed"
  | "provider_retryable_failure"
  | "provider_permanent_failure"
  | "provider_authorization_failure"
  | "provider_exception"
  | "cached_response"
  | "cache_stored"
  | "duplicate_adapter_invocation"
  | "invalid_evidence"
  | "forged_approval"
  | "lease_expired_after_provider"
  | "completion_rejected"
  | "completion_uncertain"
  | "invalid_completion";

export type SyntheticWorkerReport = {
  syntheticOnly: true;

  scenario:
    SyntheticWorkerScenario;

  result:
    CatalogWorkerResult;

  counters: {
    authorizationChecks: number;
    policyReads: number;
    claims: number;
    providerExecutions: number;
    adapterInvocations: number;
    normalizations: number;
    completions: number;
  };

  completionInputs:
    CatalogJobCompletionInput[];

  realProviderCalls: 0;
  databaseWrites: 0;
};

/**
 * Dedicated synthetic test runner.
 *
 * All dependencies are constructed internally.
 * No production RPC or provider service is used.
 */

export async function runSyntheticEvidenceWorker(
  scenario: SyntheticWorkerScenario
): Promise<SyntheticWorkerReport> {
  const counters = {
    authorizationChecks: 0,
    policyReads: 0,
    claims: 0,
    providerExecutions: 0,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 0,
  };

  const completionInputs:
    CatalogJobCompletionInput[] = [];

  let syntheticNow =
    Date.now();

  const fetchedAt =
    new Date(syntheticNow).toISOString();

  const authorization:
    CatalogSourceAuthorization = {
      sourceId:
        SYNTHETIC_SOURCE_ID,

      provider:
        SYNTHETIC_SOURCE_ID,

      enabled: true,

      licensingStatus: "approved",

      licensingReviewedAt:
        "2020-01-01T00:00:00.000Z",

      authorizationReference:
        "SYNTHETIC_OFFLINE_TEST_ONLY",

      automatedAccessAllowed: true,

      commercialResearchAllowed: true,

      normalizedEvidenceRetention: {
        mode: "permanent",
      },

      rawResponseStorageAllowed: false,

      supportedLanguages: ["JP"],

      supportedCandidateKinds: [
        "identity",
      ],

      allowedOrigins: [
        SYNTHETIC_ORIGIN,
      ],

      upstreamSources: [],

      provenanceReviewed: true,
    };

  const job:
    ClaimedCatalogResearchJob = {
      candidate_id:
        CONTROLLED_IDENTITY_CANDIDATE,

      queue_sha256:
        INITIAL_QUEUE_SHA256,

      candidate_kind: "identity",

      priority: 2,

      source_set_id:
        CONTROLLED_SOURCE_SET_ID,

      source_set_revision: 1,

      target_set_id: null,

      target_set_revision: null,

      candidate_payload: {
        candidateId:
          CONTROLLED_IDENTITY_CANDIDATE,

        kind: "identity",

        verificationStatus: "pending",

        rightsCleared: false,

        eligibleForPublication: false,

        dependencies: [],

        independentEvidence: [],

        evidence: {
          mint: {
            id:
              CONTROLLED_SET.id,

            external_id:
              CONTROLLED_SET.externalId,

            data_source:
              CONTROLLED_SET.dataSource,

            category:
              CONTROLLED_SET.category,

            language:
              CONTROLLED_SET.language,

            name:
              CONTROLLED_SET.originalName,

            metadata_revision:
              CONTROLLED_SET.metadataRevision,

            card_count:
              CONTROLLED_SET.cardCount,

            released_at:
              CONTROLLED_SET.releasedAt,

            code:
              CONTROLLED_SET.code,
          },
        },
      },

      status: "processing",

      attempts: 1,

      max_attempts: 5,

      next_attempt_at: null,

      lease_token:
        SYNTHETIC_LEASE_TOKEN,

      lease_expires_at:
        new Date(
          syntheticNow + 300000
        ).toISOString(),

      last_error_code: null,

      created_at: fetchedAt,

      updated_at: fetchedAt,
    };

  const adapter: CatalogSourceAdapter = {
    sourceId:
      SYNTHETIC_SOURCE_ID,

    buildRequest(input) {
      return {
        provider:
          SYNTHETIC_SOURCE_ID,

        resourceType:
          CATALOG_EVIDENCE_RESOURCE,

        cacheKey:
          "synthetic-fixture-only",

        keyVersion: 1,

        allowStale: false,

        requestParameters: {
          candidateId:
            input.candidateId,

          metadataRevision:
            input.sourceSet.metadataRevision,
        },
      };
    },

    async execute() {
      counters.adapterInvocations += 1;

      return {
        payload: {
          syntheticOnly: true,

          originalName:
            CONTROLLED_SET.originalName,

          language: "JP",

          releasedAt:
            CONTROLLED_SET.releasedAt,

          cardCount: 96,
        },

        responseStatus: 200,
      };
    },

    normalize(providerResult) {
      counters.normalizations += 1;

      const record =
        buildCatalogIdentityEvidence({
          authorization,

          expected: {
            ...CONTROLLED_SET,
          },

          observed: {
            originalName:
              CONTROLLED_SET.originalName,

            language: "JP",

            releasedAt:
              CONTROLLED_SET.releasedAt,

            cardCount: 96,

            printedCode: null,
          },

          sourceUrl:
            `${SYNTHETIC_ORIGIN}/neo1`,

          retrievedAt:
            providerResult.fetchedAt,

          // Deliberately synthetic placeholder.
          // Never represents actual source bytes.
          contentSha256:
            "a".repeat(64),

          comparisonOptions: {
            cardCountSemanticsConfirmed:
              false,

            comparablePrintedCode:
              null,
          },
        });

      if (
        scenario === "invalid_evidence"
      ) {
        record.claims.catalogSetId =
          "wrong-synthetic-catalog-set";
      }

      if (
        scenario === "forged_approval"
      ) {
        return [
          {
            ...record,

            independentlyVerified: true,
          } as unknown as CatalogEvidenceRecord,
        ];
      }

      return [record];
    },
  };

  const dependencies:
    CatalogWorkerDependencies = {
      authorizeSource(sourceId, request) {
        counters.authorizationChecks += 1;

        if (
          sourceId !==
          SYNTHETIC_SOURCE_ID
        ) {
          return {
            ok: false,
            code: "SOURCE_NOT_CONFIGURED",
          };
        }

        const disabled =
          scenario === "source_disabled" ||

          (
            scenario ===
              "authorization_changed" &&

            counters.providerExecutions > 0
          ) ||

          (
            scenario ===
              "authorization_changed_after_provider" &&

            counters.adapterInvocations > 0
          );

        return evaluateCatalogSourceAuthorization(
          {
            ...authorization,

            enabled: !disabled,
          },
          request
        );
      },

      async readProviderPolicy() {
        counters.policyReads += 1;

        if (
          scenario === "policy_denied"
        ) {
          return false;
        }

        if (
          scenario === "policy_changed" &&

          counters.policyReads > 1
        ) {
          return false;
        }

        return true;
      },

      async claimJob() {
        counters.claims += 1;

        if (
          scenario === "no_job"
        ) {
          return null;
        }

        if (
          scenario === "claim_uncertain"
        ) {
          throw new Error(
            "SYNTHETIC_CLAIM_TIMEOUT"
          );
        }

        const claimed =
          structuredClone(job);

        if (
          scenario === "wrong_identity"
        ) {
          claimed.source_set_id =
            "wrong-synthetic-set";
        }

        if (
          scenario === "expired_lease"
        ) {
          claimed.lease_expires_at =
            new Date(
              syntheticNow - 1000
            ).toISOString();
        }

        if (
          scenario ===
          "invalid_lease_timestamp"
        ) {
          claimed.lease_expires_at =
            "not-a-timestamp";
        }

        if (
          scenario === "short_lease"
        ) {
          claimed.lease_expires_at =
            new Date(
              syntheticNow + 10000
            ).toISOString();
        }

        return claimed;
      },

      async executeProvider(
        request,
        executeAdapter
      ) {
        counters.providerExecutions += 1;

        if (
          scenario === "provider_exception"
        ) {
          throw new Error(
            "SYNTHETIC_PROVIDER_EXCEPTION"
          );
        }

        if (
          scenario ===
          "provider_retryable_failure"
        ) {
          return {
            ok: false,

            provider:
              request.provider,

            resourceType:
              request.resourceType,

            code:
              "PROVIDER_TIMEOUT",

            message:
              "Synthetic timeout",

            retryable: true,
          };
        }

        if (
          scenario ===
          "provider_permanent_failure"
        ) {
          return {
            ok: false,

            provider:
              request.provider,

            resourceType:
              request.resourceType,

            code:
              "INVALID_PROVIDER_RESPONSE",

            message:
              "Synthetic invalid response",

            retryable: false,
          };
        }

        if (
          scenario ===
          "provider_authorization_failure"
        ) {
          return {
            ok: false,

            provider:
              request.provider,

            resourceType:
              request.resourceType,

            code:
              "REQUEST_NOT_AUTHORIZED",

            message:
              "Synthetic authorization failure",

            retryable: false,
          };
        }

        const context = {
          request,

          signal:
            new AbortController().signal,
        };

        const response =
          await executeAdapter(context);

        if (
          scenario ===
          "duplicate_adapter_invocation"
        ) {
          await executeAdapter(context);
        }

        if (
          scenario ===
          "lease_expired_after_provider"
        ) {
          syntheticNow += 301000;
        }

        return {
          ok: true,

          provider:
            request.provider,

          resourceType:
            request.resourceType,

          source:
            scenario === "cached_response"
              ? "cache-fresh"
              : "provider-live",

          payload:
            response.payload,

          responseStatus:
            response.responseStatus,

          providerProductId: null,

          providerDataAsOf: null,

          fetchedAt,

          cacheStored:
            scenario === "cache_stored",

          refreshRequired: false,
        };
      },

      async completeJob(input) {
        counters.completions += 1;

        completionInputs.push(
          structuredClone(input)
        );

        if (
          input.candidateId !==
            CONTROLLED_IDENTITY_CANDIDATE ||

          input.leaseToken !==
            SYNTHETIC_LEASE_TOKEN
        ) {
          throw new Error(
            "INVALID_SYNTHETIC_COMPLETION"
          );
        }

        if (
          scenario ===
          "completion_uncertain"
        ) {
          throw new Error(
            "SYNTHETIC_COMPLETION_TIMEOUT"
          );
        }

        if (
          scenario ===
          "completion_rejected"
        ) {
          return {
            ok: false,

            code:
              "LEASE_NOT_OWNED",
          };
        }

        const completion:
          CatalogJobCompletionResult = {
            ok: true,

            candidateId:
              input.candidateId,

            status:
              input.outcome,

            attempts: 1,

            errorCode:
              input.errorCode,

            evidenceStored:
              input.outcome ===
              "evidence_collected",

            identityVerified: false,

            rightsCleared: false,

            publicationEligible: false,
          };

        if (
          scenario ===
          "invalid_completion"
        ) {
          return {
            ...completion,

            identityVerified: true,
          } as unknown as CatalogJobCompletionResult;
        }

        return completion;
      },

      now() {
        return syntheticNow;
      },
    };

  const workerResult =
    await executeControlledCore(
      {
        sourceId:
          SYNTHETIC_SOURCE_ID,

        adapter,

        dryRun: false,
      },
      dependencies
    );

  return {
    syntheticOnly: true,

    scenario,

    result:
      workerResult,

    counters,

    completionInputs,

    realProviderCalls: 0,

    databaseWrites: 0,
  };
}

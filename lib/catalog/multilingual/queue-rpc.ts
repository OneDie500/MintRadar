
/**
 * MintRadar — Protected Multilingual Queue RPC Client
 *
 * Server-side access to controlled catalog research
 * queue operations.
 *
 * No direct database table access.
 * No external provider requests.
 * No automatic retries.
 * No automatic verification or publication.
 */

import "server-only";

import {
  getProviderRpcClient,
} from "../../providers/supabase-rpc";

import type {
  ClaimedCatalogResearchJob,
  CatalogJobCompletionInput,
  CatalogJobCompletionResult,
  CatalogJobStatus,
} from "./types";

export const INITIAL_QUEUE_SHA256 =
  "7c9fce33f62059854690221d2bc281e10f5d87d694e3c24770e394d50bdbcbe5";

export const CONTROLLED_IDENTITY_CANDIDATE =
  "identity:53763659744d3ce6e7529c2a7b449f2f2e9490e0dd68b5147639e98905979cc7";

export const CONTROLLED_SOURCE_SET_ID =
  "eab2bef3-4c64-4ebd-94ff-85bbfe976e05";

const EXPECTED_SUPABASE_ORIGIN =
  "https://frkkzhjafpfjexcvppnz.supabase.co";

const RPC_TIMEOUT_MS = 10000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SHA256_PATTERN =
  /^[0-9a-f]{64}$/;

const CANDIDATE_PATTERN =
  /^(identity|translation|relationship):[0-9a-f]{64}$/;

const ERROR_CODE_PATTERN =
  /^[A-Z0-9_]{1,64}$/;

const ALLOWED_RPCS = [
  "claim_catalog_multilingual_identity_test",
  "complete_catalog_multilingual_job",
] as const;

type QueueRpcName =
  (typeof ALLOWED_RPCS)[number];

const JOB_STATUSES: readonly CatalogJobStatus[] = [
  "pending",
  "processing",
  "retry",
  "evidence_collected",
  "needs_review",
  "blocked",
  "failed",
  "superseded",
];

export class CatalogQueueRpcError extends Error {
  readonly code: string;
  readonly outcomeUncertain: boolean;

  constructor(
    code: string,
    outcomeUncertain = false
  ) {
    super(`Catalog queue operation failed: ${code}`);

    this.name = "CatalogQueueRpcError";
    this.code = code;
    this.outcomeUncertain = outcomeUncertain;
  }
}

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function isTimestamp(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function isPositiveInteger(
  value: unknown
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function invalidInput(): never {
  throw new CatalogQueueRpcError(
    "INVALID_QUEUE_INPUT"
  );
}

function invalidResponse(): never {
  throw new CatalogQueueRpcError(
    "INVALID_QUEUE_RESPONSE",
    true
  );
}

function assertProjectConfiguration(): void {
  const configuredUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  if (!configuredUrl) {
    throw new CatalogQueueRpcError(
      "MISSING_PROJECT_CONFIGURATION"
    );
  }

  let url: URL;

  try {
    url = new URL(configuredUrl);
  } catch {
    throw new CatalogQueueRpcError(
      "INVALID_PROJECT_CONFIGURATION"
    );
  }

  if (
    url.origin !== EXPECTED_SUPABASE_ORIGIN ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new CatalogQueueRpcError(
      "UNAUTHORIZED_SUPABASE_PROJECT"
    );
  }
}

/**
 * Execute one explicitly allowed queue RPC.
 *
 * Timeouts and unexpected responses are treated
 * as uncertain outcomes. A database transaction
 * may have committed before the response failed.
 */

async function executeQueueRpc(
  rpcName: QueueRpcName,
  parameters: Record<string, unknown>
): Promise<unknown> {
  if (!ALLOWED_RPCS.includes(rpcName)) {
    throw new CatalogQueueRpcError(
      "RPC_NOT_ALLOWED"
    );
  }

  assertProjectConfiguration();

  const supabase = getProviderRpcClient();

  const controller = new AbortController();

  const startedAt = performance.now();

  let timer:
    | ReturnType<typeof setTimeout>
    | undefined;

  const timeoutError = () =>
    new CatalogQueueRpcError(
      "QUEUE_RPC_TIMEOUT",
      true
    );

  const timeout = new Promise<never>(
    (_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(timeoutError());
      }, RPC_TIMEOUT_MS);
    }
  );

  try {
    const operation = Promise.resolve().then(
      async () =>
        await supabase
          .rpc(rpcName, parameters)
          .abortSignal(controller.signal)
    );

    const { data, error } = await Promise.race([
      operation,
      timeout,
    ]);

    if (
      controller.signal.aborted ||
      performance.now() - startedAt >=
        RPC_TIMEOUT_MS
    ) {
      controller.abort();
      throw timeoutError();
    }

    if (error) {
      const safeCode =
        typeof error.code === "string" &&
        /^[A-Z0-9_]{1,32}$/.test(error.code)
          ? error.code
          : "QUEUE_RPC_FAILED";

      throw new CatalogQueueRpcError(
        safeCode,
        true
      );
    }

    return data;
  } catch (error) {
    if (controller.signal.aborted) {
      throw timeoutError();
    }

    if (error instanceof CatalogQueueRpcError) {
      throw error;
    }

    throw new CatalogQueueRpcError(
      "QUEUE_CONNECTION_FAILED",
      true
    );
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Validate the exact controlled identity claim.
 *
 * Never accept another candidate or a stale
 * catalog metadata revision.
 */

function validateControlledClaim(
  value: unknown
): ClaimedCatalogResearchJob | null {
  if (!Array.isArray(value)) {
    return invalidResponse();
  }

  if (value.length === 0) {
    return null;
  }

  if (value.length !== 1) {
    return invalidResponse();
  }

  const row: unknown = value[0];

  if (!isObject(row)) {
    return invalidResponse();
  }

  if (
    row.candidate_id !==
      CONTROLLED_IDENTITY_CANDIDATE ||

    row.queue_sha256 !==
      INITIAL_QUEUE_SHA256 ||

    row.candidate_kind !== "identity" ||

    row.source_set_id !==
      CONTROLLED_SOURCE_SET_ID ||

    row.source_set_revision !== 1 ||

    row.target_set_id !== null ||

    row.target_set_revision !== null ||

    row.status !== "processing" ||

    row.next_attempt_at !== null ||

    row.last_error_code !== null ||

    typeof row.lease_token !== "string" ||

    !UUID_PATTERN.test(row.lease_token) ||

    !isTimestamp(row.lease_expires_at) ||

    !isTimestamp(row.created_at) ||

    !isTimestamp(row.updated_at) ||

    !isPositiveInteger(row.attempts) ||

    !isPositiveInteger(row.max_attempts) ||

    row.max_attempts > 20 ||

    row.attempts > row.max_attempts ||

    !isPositiveInteger(row.priority) ||

    row.priority > 4 ||

    !isObject(row.candidate_payload)
  ) {
    return invalidResponse();
  }

  const payload = row.candidate_payload;

  if (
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
    return invalidResponse();
  }

  return row as ClaimedCatalogResearchJob;
}

/**
 * Claim only the explicitly authorized Neo1
 * identity candidate.
 *
 * Source authorization must be completed by
 * the worker before invoking this operation.
 */

export async function claimControlledIdentityJob(
  leaseSeconds = 300
): Promise<ClaimedCatalogResearchJob | null> {
  if (
    !Number.isSafeInteger(leaseSeconds) ||
    leaseSeconds < 60 ||
    leaseSeconds > 900
  ) {
    return invalidInput();
  }

  const result = await executeQueueRpc(
    "claim_catalog_multilingual_identity_test",
    {
      p_queue_sha256: INITIAL_QUEUE_SHA256,

      p_candidate_id:
        CONTROLLED_IDENTITY_CANDIDATE,

      p_lease_seconds: leaseSeconds,
    }
  );

  return validateControlledClaim(result);
}

/**
 * Validate evidence before submitting it to
 * the existing protected completion function.
 *
 * This validates structure, not authenticity
 * or licensing authorization.
 */

function validateCompletionInput(
  input: CatalogJobCompletionInput
): void {
  if (
    typeof input.candidateId !== "string" ||

    !CANDIDATE_PATTERN.test(input.candidateId) ||

    input.candidateId !==
      CONTROLLED_IDENTITY_CANDIDATE ||

    typeof input.leaseToken !== "string" ||

    !UUID_PATTERN.test(input.leaseToken)
  ) {
    return invalidInput();
  }

  if (input.outcome === "evidence_collected") {
    if (
      input.errorCode !== null ||

      !Array.isArray(input.evidence) ||

      input.evidence.length < 1 ||

      input.evidence.length > 100
    ) {
      return invalidInput();
    }

    for (const record of input.evidence) {
      if (
        !isObject(record) ||

        typeof record.source !== "string" ||

        !record.source.trim() ||

        record.source.length > 200 ||

        typeof record.sourceUrl !== "string" ||

        record.sourceUrl.length > 2048 ||

        !isTimestamp(record.retrievedAt) ||

        typeof record.contentSha256 !== "string" ||

        !SHA256_PATTERN.test(
          record.contentSha256
        ) ||

        !isObject(record.claims) ||

        Object.keys(record.claims).length === 0 ||

        record.rightsCleared !== false ||

        record.independentlyVerified !== false
      ) {
        return invalidInput();
      }

      let url: URL;

      try {
        url = new URL(record.sourceUrl);
      } catch {
        return invalidInput();
      }

      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password
      ) {
        return invalidInput();
      }
    }

    try {
      const serialized =
        JSON.stringify(input.evidence);

      // Leave room for PostgreSQL JSONB formatting.
      if (
        Buffer.byteLength(serialized, "utf8") >
        1024 * 1024
      ) {
        return invalidInput();
      }
    } catch {
      return invalidInput();
    }

    return;
  }

  if (
    ![
      "retry",
      "needs_review",
      "blocked",
      "failed",
    ].includes(input.outcome) ||

    input.evidence !== null ||

    typeof input.errorCode !== "string" ||

    !ERROR_CODE_PATTERN.test(input.errorCode)
  ) {
    return invalidInput();
  }
}

function validateCompletionResult(
  value: unknown,
  input: CatalogJobCompletionInput
): CatalogJobCompletionResult {
  if (!isObject(value)) {
    return invalidResponse();
  }

  if (value.ok === false) {
    if (
      value.code !== "JOB_NOT_FOUND" &&
      value.code !== "LEASE_NOT_OWNED"
    ) {
      return invalidResponse();
    }

    return {
      ok: false,
      code: value.code,
    };
  }

  if (
    value.ok !== true ||

    value.candidateId !== input.candidateId ||

    typeof value.status !== "string" ||

    !JOB_STATUSES.includes(
      value.status as CatalogJobStatus
    ) ||

    !isPositiveInteger(value.attempts) ||

    value.attempts > 20 ||

    typeof value.evidenceStored !== "boolean" ||

    value.identityVerified !== false ||

    value.rightsCleared !== false ||

    value.publicationEligible !== false ||

    (
      value.errorCode !== null &&
      (
        typeof value.errorCode !== "string" ||
        !ERROR_CODE_PATTERN.test(value.errorCode)
      )
    )
  ) {
    return invalidResponse();
  }

  const allowedStatuses = new Set<string>([
    input.outcome,
    "superseded",
  ]);

  if (input.outcome === "retry") {
    allowedStatuses.add("failed");
  }

  if (input.outcome === "evidence_collected") {
    allowedStatuses.add("needs_review");
  }

  if (
    !allowedStatuses.has(value.status) ||

    value.evidenceStored !==
      (value.status === "evidence_collected") ||

    (
      value.status === "evidence_collected"
        ? value.errorCode !== null
        : value.errorCode === null
    )
  ) {
    return invalidResponse();
  }

  return {
    ok: true,

    candidateId: input.candidateId,

    status: value.status as CatalogJobStatus,

    attempts: value.attempts,

    errorCode: value.errorCode as string | null,

    evidenceStored: value.evidenceStored,

    identityVerified: false,

    rightsCleared: false,

    publicationEligible: false,
  };
}

/**
 * Complete the controlled identity job using
 * its exact lease token.
 *
 * Never automatically retry an uncertain
 * completion operation.
 */

export async function completeControlledIdentityJob(
  input: CatalogJobCompletionInput
): Promise<CatalogJobCompletionResult> {
  validateCompletionInput(input);

  const result = await executeQueueRpc(
    "complete_catalog_multilingual_job",
    {
      p_candidate_id: input.candidateId,

      p_lease_token: input.leaseToken,

      p_outcome: input.outcome,

      p_evidence: input.evidence,

      p_error_code: input.errorCode,
    }
  );

  return validateCompletionResult(
    result,
    input
  );
}

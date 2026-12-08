import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const QUEUE_SHA256 =
  "7c9fce33f62059854690221d2bc281e10f5d87d694e3c24770e394d50bdbcbe5";

const SOURCE_COMMIT =
  "28ee9506f4c291c3f219600c0231a0724744f6b3";

const REPORT_PATH = resolve(
  process.cwd(),
  "research",
  "multilingual",
  "verification",
  `verification-queue-v1-${QUEUE_SHA256}.json`
);

const RPC_NAME =
  "import_catalog_multilingual_initial_batch";

const EXPECTED = {
  total: 1057,
  primary: 193,
  prerequisites: 46,
  initial: 239,
  identities: 133,
  translations: 77,
  relationships: 29,
  dependencies: 135,
} as const;

type JsonObject = Record<string, unknown>;

type CandidateKind =
  | "identity"
  | "translation"
  | "relationship";

type NormalizedCandidate = {
  candidateId: string;
  kind: CandidateKind;
  priority: number;
  sourceSetId: string;
  sourceSetRevision: number;
  targetSetId: string | null;
  targetSetRevision: number | null;
  dependencies: string[];
  payload: JsonObject;
};

function object(
  value: unknown,
  label: string
): JsonObject {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value),
    `${label}: expected object`
  );

  return value as JsonObject;
}

function array(
  value: unknown,
  label: string
): unknown[] {
  assert(
    Array.isArray(value),
    `${label}: expected array`
  );

  return value;
}

function string(
  value: unknown,
  label: string
): string {
  assert(
    typeof value === "string" &&
      value.trim().length > 0,
    `${label}: expected nonempty string`
  );

  return value;
}

function stringArray(
  value: unknown,
  label: string
): string[] {
  return array(value, label).map((item, index) =>
    string(item, `${label}[${index}]`)
  );
}

function uuid(
  value: unknown,
  label: string
): string {
  const result = string(value, label);

  assert(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      result
    ),
    `${label}: invalid UUID`
  );

  return result;
}

function revision(
  value: unknown,
  label: string
): number {
  assert(
    typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 1,
    `${label}: invalid metadata revision`
  );

  return value;
}

function sha256(
  value: Buffer | string
): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

function candidateHash(
  kind: CandidateKind,
  parts: unknown[]
): string {
  return `${kind}:${sha256(
    JSON.stringify(parts)
  )}`;
}

function unique(
  values: string[],
  label: string
): void {
  assert.equal(
    new Set(values).size,
    values.length,
    `${label}: duplicate values`
  );
}

function sameMembers(
  actual: string[],
  expected: string[],
  label: string
): void {
  assert.deepEqual(
    [...actual].sort(),
    [...expected].sort(),
    `${label}: membership mismatch`
  );
}

function validatePending(
  item: JsonObject,
  label: string
): void {
  assert.equal(
    item.verificationStatus,
    "pending",
    `${label}: unexpected verification status`
  );

  assert.equal(
    item.rightsCleared,
    false,
    `${label}: unexpected rights clearance`
  );

  assert.equal(
    item.eligibleForPublication,
    false,
    `${label}: unexpected publication eligibility`
  );

  assert.deepEqual(
    item.independentEvidence,
    [],
    `${label}: unexpected independent evidence`
  );
}

function normalize(
  item: JsonObject
): NormalizedCandidate {
  const candidateId = string(
    item.candidateId,
    "candidateId"
  );

  const kind = string(
    item.kind,
    `${candidateId}.kind`
  );

  assert(
    kind === "identity" ||
      kind === "translation" ||
      kind === "relationship",
    `${candidateId}: unsupported candidate kind`
  );

  assert(
    new RegExp(
      `^${kind}:[0-9a-f]{64}$`
    ).test(candidateId),
    `${candidateId}: invalid candidate ID`
  );

  const priorityLabel = string(
    item.priority,
    `${candidateId}.priority`
  );

  assert(
    /^P[1-4]$/.test(priorityLabel),
    `${candidateId}: invalid priority`
  );

  const priority = Number(
    priorityLabel.slice(1)
  );

  validatePending(item, candidateId);

  const dependencies = stringArray(
    item.dependencies,
    `${candidateId}.dependencies`
  );

  unique(
    dependencies,
    `${candidateId}.dependencies`
  );

  const requiredChecks = stringArray(
    item.requiredChecks,
    `${candidateId}.requiredChecks`
  );

  assert(
    requiredChecks.includes(
      "commercial_usage_clearance"
    ),
    `${candidateId}: missing clearance requirement`
  );

  stringArray(
    item.cautions,
    `${candidateId}.cautions`
  );

  const evidence = object(
    item.evidence,
    `${candidateId}.evidence`
  );

  let sourceSetId: string;
  let sourceSetRevision: number;

  let targetSetId: string | null = null;
  let targetSetRevision: number | null = null;

  let expectedId: string;

  switch (kind) {
    case "identity": {
      assert.equal(
        dependencies.length,
        0,
        `${candidateId}: identity dependencies`
      );

      const mint = object(
        evidence.mint,
        `${candidateId}.mint`
      );

      const selected = object(
        evidence.selected,
        `${candidateId}.selected`
      );

      const source = object(
        selected.source,
        `${candidateId}.selected.source`
      );

      sourceSetId = uuid(
        mint.id,
        `${candidateId}.mint.id`
      );

      sourceSetRevision = revision(
        mint.metadata_revision,
        `${candidateId}.mint.metadata_revision`
      );

      const sourceId = string(
        source.id,
        `${candidateId}.source.id`
      );

      expectedId = candidateHash(
        kind,
        [
          sourceSetId,
          sourceSetRevision,
          sourceId,
        ]
      );

      break;
    }

    case "translation": {
      assert.equal(
        dependencies.length,
        1,
        `${candidateId}: translation dependencies`
      );

      sourceSetId = uuid(
        evidence.catalogSetId,
        `${candidateId}.catalogSetId`
      );

      sourceSetRevision = revision(
        evidence.evidenceSetRevision,
        `${candidateId}.evidenceSetRevision`
      );

      assert.equal(
        evidence.sourceCommit,
        SOURCE_COMMIT,
        `${candidateId}: source commit mismatch`
      );

      assert.equal(
        evidence.verificationStatus,
        "pending"
      );

      assert.equal(
        evidence.rightsCleared,
        false
      );

      expectedId = candidateHash(
        kind,
        [
          sourceSetId,
          sourceSetRevision,
          string(
            evidence.sourceSetId,
            `${candidateId}.sourceSetId`
          ),
          "EN",
          string(
            evidence.proposedEnglishName,
            `${candidateId}.proposedEnglishName`
          ),
        ]
      );

      break;
    }

    case "relationship": {
      assert.equal(
        dependencies.length,
        2,
        `${candidateId}: relationship dependencies`
      );

      const source = object(
        evidence.source,
        `${candidateId}.source`
      );

      const target = object(
        evidence.target,
        `${candidateId}.target`
      );

      sourceSetId = uuid(
        source.catalogSetId,
        `${candidateId}.source.catalogSetId`
      );

      sourceSetRevision = revision(
        source.evidenceSetRevision,
        `${candidateId}.source.evidenceSetRevision`
      );

      targetSetId = uuid(
        target.catalogSetId,
        `${candidateId}.target.catalogSetId`
      );

      targetSetRevision = revision(
        target.evidenceSetRevision,
        `${candidateId}.target.evidenceSetRevision`
      );

      assert.notEqual(
        sourceSetId,
        targetSetId,
        `${candidateId}: self relationship`
      );

      assert.equal(
        source.category,
        target.category,
        `${candidateId}: category mismatch`
      );

      assert.equal(
        evidence.verificationStatus,
        "pending"
      );

      assert.equal(
        evidence.rightsCleared,
        false
      );

      expectedId = candidateHash(
        kind,
        [
          sourceSetId,
          sourceSetRevision,
          targetSetId,
          targetSetRevision,
          string(
            evidence.rawRelation,
            `${candidateId}.rawRelation`
          ),
          string(
            evidence.proposedRelation,
            `${candidateId}.proposedRelation`
          ),
        ]
      );

      break;
    }
  }

  assert.equal(
    candidateId,
    expectedId,
    `${candidateId}: deterministic ID mismatch`
  );

  assert(
    Buffer.byteLength(
      JSON.stringify(item),
      "utf8"
    ) <= 1048576,
    `${candidateId}: payload exceeds size limit`
  );

  return {
    candidateId,
    kind,
    priority,
    sourceSetId,
    sourceSetRevision,
    targetSetId,
    targetSetRevision,
    dependencies,
    payload: item,
  };
}

async function prepareBatch(): Promise<
  NormalizedCandidate[]
> {
  const bytes = await readFile(REPORT_PATH);

  assert.equal(
    sha256(bytes),
    QUEUE_SHA256,
    "Verification report SHA256 mismatch"
  );

  const report = object(
    JSON.parse(bytes.toString("utf8")),
    "report"
  );

  assert.equal(report.version, 1);

  assert.equal(
    report.stage,
    "verification_preparation"
  );

  assert.equal(
    report.provider,
    "cardcorpus"
  );

  assert.equal(
    report.sourceCommit,
    SOURCE_COMMIT
  );

  const summary = object(
    report.summary,
    "summary"
  );

  assert.equal(
    summary.totalCandidates,
    EXPECTED.total
  );

  assert.equal(
    summary.firstBatchCandidates,
    EXPECTED.primary
  );

  assert.equal(
    summary.firstBatchAdditionalPrerequisites,
    EXPECTED.prerequisites
  );

  for (const key of [
    "verifiedIdentities",
    "verifiedTranslations",
    "verifiedRelationships",
    "publicationEligible",
    "databaseWrites",
    "paidProviderCalls",
  ]) {
    assert.equal(
      summary[key],
      0,
      `Unexpected report summary: ${key}`
    );
  }

  const queue = array(
    report.queue,
    "queue"
  ).map((item, index) =>
    normalize(
      object(item, `queue[${index}]`)
    )
  );

  assert.equal(
    queue.length,
    EXPECTED.total
  );

  unique(
    queue.map((item) => item.candidateId),
    "Full queue"
  );

  const byId = new Map(
    queue.map((item) => [
      item.candidateId,
      item,
    ])
  );

  const firstBatch = object(
    report.firstBatch,
    "firstBatch"
  );

  const primaryIds = stringArray(
    firstBatch.candidateIds,
    "firstBatch.candidateIds"
  );

  const prerequisiteIds = stringArray(
    firstBatch.prerequisiteIdentityIds,
    "firstBatch.prerequisiteIdentityIds"
  );

  assert.equal(
    primaryIds.length,
    EXPECTED.primary
  );

  assert.equal(
    prerequisiteIds.length,
    EXPECTED.prerequisites
  );

  unique(primaryIds, "Primary IDs");

  unique(
    prerequisiteIds,
    "Prerequisite IDs"
  );

  sameMembers(
    primaryIds,
    queue
      .filter((item) => item.priority === 1)
      .map((item) => item.candidateId),
    "Priority-one candidates"
  );

  const primarySet = new Set(primaryIds);

  const requiredPrerequisites = new Set<string>();

  for (const id of primaryIds) {
    const item = byId.get(id);

    assert(
      item,
      `Missing primary candidate: ${id}`
    );

    for (const dependency of item.dependencies) {
      const prerequisite = byId.get(dependency);

      assert(
        prerequisite &&
          prerequisite.kind === "identity",
        `Invalid prerequisite: ${dependency}`
      );

      if (!primarySet.has(dependency)) {
        requiredPrerequisites.add(dependency);
      }
    }
  }

  sameMembers(
    prerequisiteIds,
    [...requiredPrerequisites],
    "Additional prerequisites"
  );

  const selectedIds = [
    ...primaryIds,
    ...prerequisiteIds,
  ];

  unique(selectedIds, "Initial batch");

  assert.equal(
    selectedIds.length,
    EXPECTED.initial
  );

  const selectedSet = new Set(selectedIds);

  const batch = queue.filter((item) =>
    selectedSet.has(item.candidateId)
  );

  assert.equal(
    batch.length,
    EXPECTED.initial
  );

  let dependencyCount = 0;

  for (const item of batch) {
    const expectedEndpoints = new Set([
      `${item.sourceSetId}:${item.sourceSetRevision}`,
    ]);

    if (
      item.targetSetId !== null &&
      item.targetSetRevision !== null
    ) {
      expectedEndpoints.add(
        `${item.targetSetId}:${item.targetSetRevision}`
      );
    }

    const actualEndpoints = new Set<string>();

    for (const dependency of item.dependencies) {
      assert(
        selectedSet.has(dependency),
        `${item.candidateId}: dependency outside batch`
      );

      const prerequisite = byId.get(dependency);

      assert(
        prerequisite &&
          prerequisite.kind === "identity",
        `${item.candidateId}: invalid prerequisite`
      );

      const endpoint =
        `${prerequisite.sourceSetId}:` +
        `${prerequisite.sourceSetRevision}`;

      assert(
        expectedEndpoints.has(endpoint),
        `${item.candidateId}: prerequisite endpoint mismatch`
      );

      actualEndpoints.add(endpoint);

      dependencyCount += 1;
    }

    if (item.kind !== "identity") {
      assert.equal(
        actualEndpoints.size,
        expectedEndpoints.size,
        `${item.candidateId}: incomplete endpoints`
      );
    }
  }

  assert.equal(
    batch.filter(
      (item) => item.kind === "identity"
    ).length,
    EXPECTED.identities
  );

  assert.equal(
    batch.filter(
      (item) => item.kind === "translation"
    ).length,
    EXPECTED.translations
  );

  assert.equal(
    batch.filter(
      (item) => item.kind === "relationship"
    ).length,
    EXPECTED.relationships
  );

  assert.equal(
    dependencyCount,
    EXPECTED.dependencies
  );

  console.log(
    JSON.stringify(
      {
        reportIntegrity: "PASS",
        queueSha256: QUEUE_SHA256,
        fullQueueCandidates: queue.length,
        initialCandidates: batch.length,
        primaryCandidates: primaryIds.length,
        additionalPrerequisites:
          prerequisiteIds.length,
        identityCandidates: EXPECTED.identities,
        translationCandidates:
          EXPECTED.translations,
        relationshipCandidates:
          EXPECTED.relationships,
        dependencies: dependencyCount,
        deterministicCandidateIds: "PASS",
        dependencyValidation: "PASS",
        originalPayloadsPreserved: true,
        automaticApprovals: 0,
        publicationWrites: 0,
        providerCalls: 0,
      },
      null,
      2
    )
  );

  return batch;
}

async function submitBatch(
  candidates: NormalizedCandidate[],
  dryRun: boolean
): Promise<void> {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL;

  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY;

  assert(
    supabaseUrl,
    "NEXT_PUBLIC_SUPABASE_URL is missing"
  );

  assert(
    serviceRoleKey,
    "SUPABASE_SERVICE_ROLE_KEY is missing"
  );

  const base = new URL(supabaseUrl);

  assert.equal(
    base.protocol,
    "https:",
    "Supabase must use HTTPS"
  );

  assert(
    !base.username &&
      !base.password &&
      !base.search &&
      !base.hash,
    "Invalid Supabase URL"
  );

  assert(
    base.pathname === "/" ||
      base.pathname === "",
    "Unexpected Supabase URL path"
  );

  assert(
    base.hostname.endsWith(".supabase.co"),
    "Unexpected Supabase host"
  );

  const body = JSON.stringify({
    p_queue_sha256: QUEUE_SHA256,
    p_candidates: candidates,
    p_dry_run: dryRun,
  });

  assert(
    Buffer.byteLength(body, "utf8") <= 8388608,
    "Import request exceeds size limit"
  );

  const endpoint = new URL(
    `/rest/v1/rpc/${RPC_NAME}`,
    base
  );

  console.log(
    `Supabase project: ${base.hostname}`
  );

  console.log(
    `Database mode: ${
      dryRun ? "DRY RUN" : "IMPORT"
    }`
  );

  let response: Response;

  try {
    response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        apikey: serviceRoleKey,
        Authorization:
          `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body,
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new Error(
      dryRun
        ? "Database dry-run request failed. No automatic retry."
        : "Import response unavailable. Commit status may be uncertain. Inspect the queue before retrying."
    );
  }

  const responseText = await response.text();

  if (!response.ok) {
    let message = `HTTP ${response.status}`;

    try {
      const error = object(
        JSON.parse(responseText),
        "RPC error"
      );

      if (typeof error.message === "string") {
        message += `: ${error.message}`;
      }
    } catch {
      // Do not print arbitrary response bodies.
    }

    throw new Error(
      `Importer RPC failed: ${message}`
    );
  }

  const result = object(
    JSON.parse(responseText),
    "RPC result"
  );

  assert.equal(result.ok, true);

  assert.equal(result.dryRun, dryRun);

  assert.equal(
    result.queueSha256,
    QUEUE_SHA256
  );

  assert.equal(
    result.totalCandidates,
    EXPECTED.initial
  );

  assert.equal(
    result.identityCandidates,
    EXPECTED.identities
  );

  assert.equal(
    result.translationCandidates,
    EXPECTED.translations
  );

  assert.equal(
    result.relationshipCandidates,
    EXPECTED.relationships
  );

  assert.equal(
    result.dependencies,
    EXPECTED.dependencies
  );

  assert.equal(
    result.automaticApprovals,
    0
  );

  assert.equal(
    result.publicationWrites,
    0
  );

  assert.equal(
    result.providerCalls,
    0
  );

  const newCandidates = result.newCandidates;
  const unchangedCandidates =
    result.unchangedCandidates;

  assert(
    typeof newCandidates === "number" &&
      Number.isSafeInteger(newCandidates) &&
      newCandidates >= 0
  );

  assert(
    typeof unchangedCandidates === "number" &&
      Number.isSafeInteger(unchangedCandidates) &&
      unchangedCandidates >= 0
  );

  assert.equal(
    newCandidates + unchangedCandidates,
    EXPECTED.initial
  );

  if (dryRun) {
    assert.equal(
      result.insertedCandidates,
      0
    );

    assert.equal(
      result.insertedDependencies,
      0
    );
  } else {
    assert.equal(
      result.insertedCandidates,
      newCandidates
    );

    assert(
      typeof result.insertedDependencies ===
        "number" &&
        Number.isSafeInteger(
          result.insertedDependencies
        ) &&
        result.insertedDependencies >= 0 &&
        result.insertedDependencies <=
          EXPECTED.dependencies
    );
  }

  console.log(
    JSON.stringify(result, null, 2)
  );

  console.log(
    dryRun
      ? "DATABASE DRY RUN: PASS"
      : "DATABASE IMPORT: PASS"
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  const offline =
    args.length === 0 ||
    (
      args.length === 1 &&
      args[0] === "--offline"
    );

  const dryRun =
    args.length === 1 &&
    args[0] === "--dry-run";

  const apply =
    args.length === 2 &&
    args[0] === "--apply" &&
    args[1] === "--confirm-initial-239";

  assert(
    offline || dryRun || apply,
    "Usage: import-queue.ts [--offline | --dry-run | --apply --confirm-initial-239]"
  );

  console.log(
    "MintRadar multilingual queue importer"
  );

  const batch = await prepareBatch();

  if (offline) {
    console.log(
      "OFFLINE VALIDATION: PASS"
    );

    console.log(
      "Database requests: 0"
    );

    console.log(
      "Database writes: 0"
    );

    return;
  }

  await submitBatch(
    batch,
    !apply
  );
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error
      ? error.message
      : "Unknown importer failure";

  console.error(
    `IMPORTER FAILED: ${message}`
  );

  process.exitCode = 1;
});
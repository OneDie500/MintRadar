
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import path from "node:path";

const VERSION = 1;
const ROOT = path.resolve("research/multilingual");

const SOURCE_COMMIT =
  "28ee9506f4c291c3f219600c0231a0724744f6b3";

const EVIDENCE_HASH =
  "45e5031d445b7813d0ccf416ce973b969793505afd3c7c6be5118348491faef3";

const RELATIONSHIP_HASH =
  "5fec35bcc42925d92bc225e2737e8751ce4bd46af97a034ad6cb152f36097eed";

const SNAPSHOT_HASH =
  "310c26b35247a90d21126602f920004bc700970b1ad842c07de8e847fedbfb71";

const EVIDENCE_PATH = path.join(
  ROOT,
  "cardcorpus-evidence",
  `cardcorpus-evidence-v1-${EVIDENCE_HASH}.json`
);

const RELATIONSHIP_PATH = path.join(
  ROOT,
  "cardcorpus-relationships",
  `cardcorpus-relationships-v1-${RELATIONSHIP_HASH}.json`
);

const OUTPUT = path.join(
  ROOT,
  "verification"
);

type MintSet = {
  id: string;
  category: string;
  data_source: string;
  external_id: string;
  language: string;
  name: string;
  code: string | null;
  card_count: number | null;
  released_at: string | null;
  metadata_revision: number;
};

type SourceSet = {
  id: string;
  catalog: string;
  language: string;
  name: string;
  englishName: string;
  code?: string | null;
  printedCode?: string | null;
  printedTotal?: number | null;
  actualTotal?: number | null;
  cardCount: number;
  released?: {
    date?: string;
  };
};

type SelectedEvidence = {
  source: SourceSet;
  signals: string[];
  interpretations: string[];
  blockers: string[];
  cautions: string[];
  eligible: boolean;
  verificationStatus: string;
};

type Resolution = {
  mint: MintSet;
  status: string;
  selected: SelectedEvidence | null;
  verificationStatus: string;
};

type Translation = {
  catalogSetId: string;
  evidenceSetRevision: number;
  sourceSetId: string;
  originalName: string;
  proposedEnglishName: string;
  sourceCommit: string;
  cautions: string[];
  verificationStatus: string;
  rightsCleared: boolean;
};

type Endpoint = {
  catalogSetId: string;
  evidenceSetRevision: number;
  category: string;
  dataSource: string;
  externalId: string;
  language: string;
  originalName: string;
  sourceSetId: string;
  sourceCatalog: string;
  sourceLanguage: string;
  identityCautions: string[];
};

type Relationship = {
  fromSourceId: string;
  toSourceId: string;
  rawRelation: string;
  proposedRelation: string;
  source: Endpoint;
  target: Endpoint;
  sameCardCount: number | null;
  observationCount: number;
  reciprocalObservation: boolean;
  observations: unknown[];
  blockers: string[];
  cautions: string[];
  verificationStatus: string;
  rightsCleared: boolean;
};

type EvidenceReport = {
  version: number;
  provider: string;
  sourceCommit: string;
  snapshotSha256: string;
  summary: Record<string, unknown>;
  resolutions: Resolution[];
  translationCandidates: Translation[];
};

type RelationshipReport = {
  version: number;
  provider: string;
  sourceCommit: string;
  snapshotSha256: string;
  inputEvidenceSha256: string;
  summary: Record<string, unknown>;
  mappedRelationships: Relationship[];
};

type EvidenceKind =
  | "identity"
  | "translation"
  | "relationship";

type Priority =
  | "P1"
  | "P2"
  | "P3"
  | "P4";

type QueueItem = {
  candidateId: string;
  kind: EvidenceKind;
  priority: Priority;
  dependencies: string[];
  requiredChecks: string[];
  cautions: string[];
  evidence: unknown;
  verificationStatus: "pending";
  independentEvidence: unknown[];
  rightsCleared: false;
  eligibleForPublication: false;
};

function digest(value: Buffer | string): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort(compare);
}

function nonblank(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0
  );
}

function validRevision(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1
  );
}

function validUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value
    )
  );
}

function isChinese(language: string): boolean {
  return language === "CN" || language === "CN-TW";
}

function candidateId(
  kind: EvidenceKind,
  parts: unknown[]
): string {
  return `${kind}:${digest(JSON.stringify(parts))}`;
}

function identityId(row: Resolution): string {
  assert(row.selected);

  return candidateId("identity", [
    row.mint.id,
    row.mint.metadata_revision,
    row.selected.source.id,
  ]);
}

function translationId(row: Translation): string {
  return candidateId("translation", [
    row.catalogSetId,
    row.evidenceSetRevision,
    row.sourceSetId,
    "EN",
    row.proposedEnglishName,
  ]);
}

function relationshipId(row: Relationship): string {
  return candidateId("relationship", [
    row.source.catalogSetId,
    row.source.evidenceSetRevision,
    row.target.catalogSetId,
    row.target.evidenceSetRevision,
    row.rawRelation,
    row.proposedRelation,
  ]);
}

async function readPinnedJson<T>(
  filename: string,
  expectedHash: string
): Promise<T> {
  const bytes = await readFile(filename);

  assert.equal(
    digest(bytes),
    expectedHash,
    `Fingerprint mismatch: ${filename}`
  );

  return JSON.parse(bytes.toString("utf8")) as T;
}

function validateHeader(
  report: EvidenceReport | RelationshipReport
) {
  assert.equal(report.version, 1);
  assert.equal(report.provider, "cardcorpus");
  assert.equal(report.sourceCommit, SOURCE_COMMIT);
  assert.equal(report.snapshotSha256, SNAPSHOT_HASH);

  assert.equal(report.summary.verifiedIdentities, 0);
  assert.equal(report.summary.verifiedTranslations, 0);
  assert.equal(report.summary.verifiedRelationships, 0);
  assert.equal(report.summary.databaseWrites, 0);
}

function validateSelected(row: Resolution) {
  assert(validUuid(row.mint.id));
  assert(validRevision(row.mint.metadata_revision));
  assert(nonblank(row.mint.name));
  assert(nonblank(row.mint.external_id));
  assert(nonblank(row.mint.data_source));

  assert.equal(row.verificationStatus, "pending");

  assert(row.selected);

  assert(
    row.status === "baseline_strong" ||
      row.status === "additional_candidate"
  );

  assert.equal(row.selected.eligible, true);
  assert.equal(row.selected.verificationStatus, "pending");
  assert.deepEqual(row.selected.blockers, []);

  assert(Array.isArray(row.selected.cautions));
  assert(Array.isArray(row.selected.signals));
  assert(Array.isArray(row.selected.interpretations));

  const expectedCatalog: Record<string, string> = {
    EN: "english",
    JP: "japanese",
    CN: "zh-hans",
    "CN-TW": "zh-hant",
  };

  const expectedLanguage: Record<string, string> = {
    EN: "en",
    JP: "ja",
    CN: "zh-Hans",
    "CN-TW": "zh-Hant",
  };

  assert.equal(
    row.selected.source.catalog,
    expectedCatalog[row.mint.language]
  );

  assert.equal(
    row.selected.source.language,
    expectedLanguage[row.mint.language]
  );

  assert(
    /^[a-z0-9-]+\/[a-z0-9-]+$/.test(
      row.selected.source.id
    )
  );

  assert.equal(
    row.selected.source.id.split("/")[0],
    row.selected.source.catalog
  );

  assert(nonblank(row.selected.source.name));
}

function validateTranslation(
  translation: Translation,
  identity: Resolution
) {
  validateSelected(identity);

  const selected = identity.selected!;

  assert.equal(translation.catalogSetId, identity.mint.id);

  assert.equal(
    translation.evidenceSetRevision,
    identity.mint.metadata_revision
  );

  assert.equal(
    translation.sourceSetId,
    selected.source.id
  );

  assert.equal(
    translation.originalName,
    selected.source.name
  );

  assert.equal(
    translation.proposedEnglishName,
    selected.source.englishName
  );

  assert.notEqual(identity.mint.language, "EN");

  assert(nonblank(translation.proposedEnglishName));

  assert(
    translation.proposedEnglishName.trim().length <= 500
  );

  assert.equal(translation.sourceCommit, SOURCE_COMMIT);
  assert.equal(translation.verificationStatus, "pending");
  assert.equal(translation.rightsCleared, false);

  assert.deepEqual(
    unique(translation.cautions),
    unique(selected.cautions)
  );
}

function validateEndpoint(
  endpoint: Endpoint,
  identity: Resolution
) {
  validateSelected(identity);

  const mint = identity.mint;
  const source = identity.selected!.source;

  assert.equal(endpoint.catalogSetId, mint.id);

  assert.equal(
    endpoint.evidenceSetRevision,
    mint.metadata_revision
  );

  assert.equal(endpoint.category, mint.category);
  assert.equal(endpoint.dataSource, mint.data_source);
  assert.equal(endpoint.externalId, mint.external_id);
  assert.equal(endpoint.language, mint.language);
  assert.equal(endpoint.originalName, mint.name);

  assert.equal(endpoint.sourceSetId, source.id);
  assert.equal(endpoint.sourceCatalog, source.catalog);
  assert.equal(endpoint.sourceLanguage, source.language);

  assert.deepEqual(
    unique(endpoint.identityCautions),
    unique(identity.selected!.cautions)
  );
}

function validateRelationship(
  relationship: Relationship,
  source: Resolution,
  target: Resolution
) {
  validateEndpoint(relationship.source, source);
  validateEndpoint(relationship.target, target);

  assert.notEqual(source.mint.id, target.mint.id);

  assert.equal(
    source.mint.category,
    target.mint.category
  );

  assert.equal(
    relationship.fromSourceId,
    source.selected!.source.id
  );

  assert.equal(
    relationship.toSourceId,
    target.selected!.source.id
  );

  const expectedRelations: Record<string, string> = {
    equivalent: "regional_counterpart",
    subset_of: "partial_counterpart",
    merged_into: "partial_counterpart",
    companion: "related_release",
  };

  assert(
    Object.prototype.hasOwnProperty.call(
      expectedRelations,
      relationship.rawRelation
    )
  );

  assert.equal(
    relationship.proposedRelation,
    expectedRelations[relationship.rawRelation]
  );

  assert.deepEqual(relationship.blockers, []);
  assert.equal(relationship.verificationStatus, "pending");
  assert.equal(relationship.rightsCleared, false);

  assert(Array.isArray(relationship.observations));

  assert.equal(
    relationship.observationCount,
    relationship.observations.length
  );

  assert(relationship.observationCount > 0);

  assert(
    relationship.sameCardCount === null ||
      (
        Number.isSafeInteger(relationship.sameCardCount) &&
        relationship.sameCardCount >= 0
      )
  );
}

function identityChecks(row: Resolution): string[] {
  const checks = [
    "independent_source_provenance",
    "original_set_identity",
    "printed_language",
    "release_date",
    "checklist_identity",
    "commercial_usage_clearance",
  ];

  if (isChinese(row.mint.language)) {
    checks.push("regional_release_identity");
  }

  for (const caution of row.selected!.cautions) {
    checks.push(`resolve:${caution}`);
  }

  return unique(checks);
}

function identityPriority(row: Resolution): Priority {
  if (isChinese(row.mint.language)) {
    return "P4";
  }

  return row.selected!.cautions.length === 0
    ? "P1"
    : "P2";
}

function translationPriority(
  row: Translation,
  identity: Resolution
): Priority {
  if (isChinese(identity.mint.language)) {
    return "P4";
  }

  return row.cautions.length === 0
    ? "P1"
    : "P2";
}

function relationshipPriority(
  row: Relationship
): Priority {
  if (
    isChinese(row.source.language) ||
    isChinese(row.target.language)
  ) {
    return "P4";
  }

  if (
    row.source.language === "JP" &&
    row.target.language === "EN" &&
    row.proposedRelation === "regional_counterpart"
  ) {
    return "P1";
  }

  return "P3";
}

function makeItem(
  id: string,
  kind: EvidenceKind,
  priority: Priority,
  dependencies: string[],
  requiredChecks: string[],
  cautions: string[],
  evidence: unknown
): QueueItem {
  return {
    candidateId: id,
    kind,
    priority,
    dependencies: unique(dependencies),
    requiredChecks: unique(requiredChecks),
    cautions: unique(cautions),
    evidence,
    verificationStatus: "pending",
    independentEvidence: [],
    rightsCleared: false,
    eligibleForPublication: false,
  };
}

function makeIdentity(row: Resolution): QueueItem {
  validateSelected(row);

  return makeItem(
    identityId(row),
    "identity",
    identityPriority(row),
    [],
    identityChecks(row),
    row.selected!.cautions,
    {
      mint: row.mint,
      selected: row.selected,
      originalStatus: row.status,
    }
  );
}

function makeTranslation(
  row: Translation,
  identity: Resolution
): QueueItem {
  validateTranslation(row, identity);

  return makeItem(
    translationId(row),
    "translation",
    translationPriority(row, identity),
    [identityId(identity)],
    [
      "independent_translation_evidence",
      "translation_matches_original_set",
      "translation_not_counterpart_name",
      "commercial_usage_clearance",
    ],
    row.cautions,
    row
  );
}

function makeRelationship(
  row: Relationship,
  source: Resolution,
  target: Resolution
): QueueItem {
  validateRelationship(row, source, target);

  const checks = [
    "independent_relationship_evidence",
    "relationship_type_confirmed",
    "relationship_direction_confirmed",
    "both_endpoint_identities_confirmed",
    "shared_card_scope_confirmed",
    "commercial_usage_clearance",
  ];

  if (
    row.source.language === row.target.language &&
    row.proposedRelation === "regional_counterpart"
  ) {
    checks.push("regional_counterpart_semantics_review");
  }

  if (
    isChinese(row.source.language) ||
    isChinese(row.target.language)
  ) {
    checks.push("regional_release_identity");
  }

  return makeItem(
    relationshipId(row),
    "relationship",
    relationshipPriority(row),
    [identityId(source), identityId(target)],
    checks,
    row.cautions,
    row
  );
}

function validateQueue(queue: QueueItem[]) {
  const items = new Map<string, QueueItem>();

  for (const item of queue) {
    assert(!items.has(item.candidateId));

    items.set(item.candidateId, item);

    assert.equal(item.verificationStatus, "pending");
    assert.equal(item.rightsCleared, false);
    assert.equal(item.eligibleForPublication, false);
    assert.deepEqual(item.independentEvidence, []);

    assert(
      item.requiredChecks.includes(
        "commercial_usage_clearance"
      )
    );
  }

  for (const item of queue) {
    const expectedDependencies =
      item.kind === "identity"
        ? 0
        : item.kind === "translation"
          ? 1
          : 2;

    assert.equal(
      item.dependencies.length,
      expectedDependencies
    );

    for (const dependency of item.dependencies) {
      assert.notEqual(dependency, item.candidateId);

      const parent = items.get(dependency);

      assert(parent, `Missing dependency: ${dependency}`);
      assert.equal(parent.kind, "identity");
    }
  }
}

function countBy(values: string[]): Record<string, number> {
  const counts = new Map<string, number>();

  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }

  return Object.fromEntries(
    [...counts.entries()].sort(
      ([a], [b]) => compare(a, b)
    )
  );
}

function buildQueue(
  evidence: EvidenceReport,
  relationships: RelationshipReport
) {
  validateHeader(evidence);
  validateHeader(relationships);

  assert.equal(
    relationships.inputEvidenceSha256,
    EVIDENCE_HASH
  );

  assert.equal(evidence.resolutions.length, 603);

  assert.equal(
    evidence.translationCandidates.length,
    208
  );

  assert.equal(
    relationships.mappedRelationships.length,
    542
  );

  const identities = new Map<string, Resolution>();
  const allMintIds = new Set<string>();
  const sourceIds = new Set<string>();

  const queue: QueueItem[] = [];

  for (const row of evidence.resolutions) {
    assert(validUuid(row.mint.id));
    assert(!allMintIds.has(row.mint.id));

    allMintIds.add(row.mint.id);

    assert.equal(row.verificationStatus, "pending");

    if (!row.selected) continue;

    validateSelected(row);

    assert(!sourceIds.has(row.selected.source.id));

    sourceIds.add(row.selected.source.id);
    identities.set(row.mint.id, row);

    queue.push(makeIdentity(row));
  }

  assert.equal(identities.size, 307);

  const translationKeys = new Set<string>();

  for (const row of evidence.translationCandidates) {
    const identity = identities.get(row.catalogSetId);

    assert(identity);

    const key = `${row.catalogSetId}:EN`;

    assert(!translationKeys.has(key));
    translationKeys.add(key);

    queue.push(makeTranslation(row, identity));
  }

  const relationshipKeys = new Set<string>();

  for (const row of relationships.mappedRelationships) {
    const source = identities.get(row.source.catalogSetId);
    const target = identities.get(row.target.catalogSetId);

    assert(source);
    assert(target);

    const key = JSON.stringify([
      row.source.catalogSetId,
      row.target.catalogSetId,
    ]);

    assert(
      !relationshipKeys.has(key),
      `Competing directed relationship: ${key}`
    );

    relationshipKeys.add(key);

    queue.push(makeRelationship(row, source, target));
  }

  assert.equal(queue.length, 1057);

  validateQueue(queue);

  const kindOrder: Record<EvidenceKind, number> = {
    identity: 0,
    translation: 1,
    relationship: 2,
  };

  queue.sort(
    (a, b) =>
      compare(a.priority, b.priority) ||
      kindOrder[a.kind] - kindOrder[b.kind] ||
      compare(a.candidateId, b.candidateId)
  );

  const firstBatch = queue.filter(
    (item) => item.priority === "P1"
  );

  const firstBatchDependencies = unique(
    firstBatch.flatMap((item) => item.dependencies)
  );

  const firstBatchIds = new Set(
    firstBatch.map((item) => item.candidateId)
  );

  const prerequisiteIds = firstBatchDependencies.filter(
    (id) => !firstBatchIds.has(id)
  );

  const prerequisiteSet = new Set(prerequisiteIds);

  const firstBatchPrerequisites = queue.filter(
    (item) => prerequisiteSet.has(item.candidateId)
  );

  const summary = {
    totalCandidates: queue.length,
    identityCandidates: identities.size,
    translationCandidates:
      evidence.translationCandidates.length,
    relationshipCandidates:
      relationships.mappedRelationships.length,
    firstBatchCandidates: firstBatch.length,
    firstBatchAdditionalPrerequisites:
      firstBatchPrerequisites.length,
    verifiedIdentities: 0,
    verifiedTranslations: 0,
    verifiedRelationships: 0,
    publicationEligible: 0,
    databaseWrites: 0,
    paidProviderCalls: 0,
  };

  return {
    version: VERSION,
    stage: "verification_preparation",
    provider: "cardcorpus",
    sourceCommit: SOURCE_COMMIT,
    snapshotSha256: SNAPSHOT_HASH,
    evidenceSha256: EVIDENCE_HASH,
    relationshipSha256: RELATIONSHIP_HASH,

    summary,

    priorityCounts: countBy(
      queue.map((item) => item.priority)
    ),

    priorityKindCounts: countBy(
      queue.map(
        (item) => `${item.priority}:${item.kind}`
      )
    ),

    requiredCheckCounts: countBy(
      queue.flatMap((item) => item.requiredChecks)
    ),

    firstBatch: {
      candidateIds: firstBatch.map(
        (item) => item.candidateId
      ),
      prerequisiteIdentityIds: prerequisiteIds,
    },

    queue,

    safeguards: {
      originalEvidencePreserved: true,
      metadataRevisionsPreserved: true,
      relationshipDirectionsPreserved: true,
      dependenciesRequired: true,
      independentEvidenceRequired: true,
      commercialUsageClearanceRequired: true,
      reciprocalSourceObservationsAreNotIndependent: true,
      noAutomaticApprovals: true,
      noDatabaseCalls: true,
      noProviderCalls: true,
      noPrintingEquivalenceInferred: true,
      noPriceEquivalenceInferred: true,
      independentVerificationComplete: false,
      commercialUsageReviewed: false,
    },
  };
}

function selfTest() {
  let passed = 0;

  function test(name: string, run: () => void) {
    run();
    passed++;
    console.log(`PASS ${name}`);
  }

  function fixture(
    language = "JP",
    cautions: string[] = []
  ): Resolution {
    const catalogs: Record<string, string> = {
      JP: "japanese",
      EN: "english",
      CN: "zh-hans",
      "CN-TW": "zh-hant",
    };

    const languages: Record<string, string> = {
      JP: "ja",
      EN: "en",
      CN: "zh-Hans",
      "CN-TW": "zh-Hant",
    };

    return {
      mint: {
        id: language === "EN"
          ? "22222222-2222-4222-8222-222222222222"
          : "11111111-1111-4111-8111-111111111111",
        category: "Pokemon",
        data_source: "tcgdex",
        external_id: "test",
        language,
        name: "Test Original",
        code: "test",
        card_count: 100,
        released_at: "2000-01-01",
        metadata_revision: 1,
      },
      status: "baseline_strong",
      selected: {
        source: {
          id: `${catalogs[language]}/test`,
          catalog: catalogs[language],
          language: languages[language],
          name: "Test Original",
          englishName: "Test Translation",
          cardCount: 100,
        },
        signals: [],
        interpretations: [],
        blockers: [],
        cautions,
        eligible: true,
        verificationStatus: "pending",
      },
      verificationStatus: "pending",
    };
  }

  function translation(
    row: Resolution
  ): Translation {
    return {
      catalogSetId: row.mint.id,
      evidenceSetRevision: row.mint.metadata_revision,
      sourceSetId: row.selected!.source.id,
      originalName: row.selected!.source.name,
      proposedEnglishName:
        row.selected!.source.englishName,
      sourceCommit: SOURCE_COMMIT,
      cautions: [...row.selected!.cautions],
      verificationStatus: "pending",
      rightsCleared: false,
    };
  }

  function endpoint(row: Resolution): Endpoint {
    return {
      catalogSetId: row.mint.id,
      evidenceSetRevision: row.mint.metadata_revision,
      category: row.mint.category,
      dataSource: row.mint.data_source,
      externalId: row.mint.external_id,
      language: row.mint.language,
      originalName: row.mint.name,
      sourceSetId: row.selected!.source.id,
      sourceCatalog: row.selected!.source.catalog,
      sourceLanguage: row.selected!.source.language,
      identityCautions: [...row.selected!.cautions],
    };
  }

  function relationship(
    source: Resolution,
    target: Resolution
  ): Relationship {
    return {
      fromSourceId: source.selected!.source.id,
      toSourceId: target.selected!.source.id,
      rawRelation: "equivalent",
      proposedRelation: "regional_counterpart",
      source: endpoint(source),
      target: endpoint(target),
      sameCardCount: 90,
      observationCount: 2,
      reciprocalObservation: true,
      observations: [{ test: 1 }, { test: 2 }],
      blockers: [],
      cautions: [],
      verificationStatus: "pending",
      rightsCleared: false,
    };
  }

  test("Valid selected identity accepted", () => {
    validateSelected(fixture());
  });

  test("Ineligible identity rejected", () => {
    const row = fixture();
    row.selected!.eligible = false;

    assert.throws(() => validateSelected(row));
  });

  test("Identity blockers rejected", () => {
    const row = fixture();
    row.selected!.blockers.push("conflict");

    assert.throws(() => validateSelected(row));
  });

  test("Invalid metadata revision rejected", () => {
    const row = fixture();
    row.mint.metadata_revision = 0;

    assert.throws(() => validateSelected(row));
  });

  test("Catalog mismatch rejected", () => {
    const row = fixture();
    row.selected!.source.catalog = "english";

    assert.throws(() => validateSelected(row));
  });

  test("Printed language mismatch rejected", () => {
    const row = fixture();
    row.selected!.source.language = "en";

    assert.throws(() => validateSelected(row));
  });

  test("Clean Japanese identity prioritized", () => {
    assert.equal(makeIdentity(fixture()).priority, "P1");
  });

  test("Cautioned identity retained", () => {
    const row = fixture("JP", ["code_review"]);

    assert.equal(makeIdentity(row).priority, "P2");
  });

  test("Chinese regional evidence required", () => {
    const item = makeIdentity(fixture("CN"));

    assert.equal(item.priority, "P4");

    assert(
      item.requiredChecks.includes(
        "regional_release_identity"
      )
    );
  });

  test("Traditional Chinese evidence required", () => {
    const item = makeIdentity(fixture("CN-TW"));

    assert.equal(item.priority, "P4");

    assert(
      item.requiredChecks.includes(
        "regional_release_identity"
      )
    );
  });

  test("Translation dependency preserved", () => {
    const row = fixture();
    const item = makeTranslation(translation(row), row);

    assert.deepEqual(
      item.dependencies,
      [identityId(row)]
    );
  });

  test("Translation revision mismatch rejected", () => {
    const row = fixture();
    const candidate = translation(row);

    candidate.evidenceSetRevision = 2;

    assert.throws(
      () => makeTranslation(candidate, row)
    );
  });

  test("Translation source mismatch rejected", () => {
    const row = fixture();
    const candidate = translation(row);

    candidate.sourceSetId = "japanese/other";

    assert.throws(
      () => makeTranslation(candidate, row)
    );
  });

  test("Modified translation rejected", () => {
    const row = fixture();
    const candidate = translation(row);

    candidate.proposedEnglishName = "Different Name";

    assert.throws(
      () => makeTranslation(candidate, row)
    );
  });

  test("Translation rights not inferred", () => {
    const row = fixture();
    const candidate = translation(row);

    candidate.rightsCleared = true;

    assert.throws(
      () => makeTranslation(candidate, row)
    );
  });

  test("Japanese English relationship prioritized", () => {
    const source = fixture("JP");
    const target = fixture("EN");

    const item = makeRelationship(
      relationship(source, target),
      source,
      target
    );

    assert.equal(item.priority, "P1");
    assert.equal(item.dependencies.length, 2);
  });

  test("Relationship endpoint revision enforced", () => {
    const source = fixture("JP");
    const target = fixture("EN");

    const candidate = relationship(source, target);

    candidate.target.evidenceSetRevision = 2;

    assert.throws(
      () => makeRelationship(candidate, source, target)
    );
  });

  test("Relationship direction enforced", () => {
    const source = fixture("JP");
    const target = fixture("EN");

    const candidate = relationship(source, target);

    candidate.fromSourceId =
      target.selected!.source.id;

    assert.throws(
      () => makeRelationship(candidate, source, target)
    );
  });

  test("Relationship type enforced", () => {
    const source = fixture("JP");
    const target = fixture("EN");

    const candidate = relationship(source, target);

    candidate.proposedRelation = "same_expansion";

    assert.throws(
      () => makeRelationship(candidate, source, target)
    );
  });

  test("Reciprocal evidence not treated as independent", () => {
    const source = fixture("JP");
    const target = fixture("EN");

    const item = makeRelationship(
      relationship(source, target),
      source,
      target
    );

    assert.deepEqual(item.independentEvidence, []);
    assert.equal(item.verificationStatus, "pending");
  });

  test("Missing identity dependency rejected", () => {
    const row = fixture();

    const item = makeTranslation(
      translation(row),
      row
    );

    assert.throws(() => validateQueue([item]));
  });

  test("Complete dependency chain accepted", () => {
    const row = fixture();

    validateQueue([
      makeIdentity(row),
      makeTranslation(translation(row), row),
    ]);
  });

  test("Duplicate candidate rejected", () => {
    const item = makeIdentity(fixture());

    assert.throws(
      () => validateQueue([item, item])
    );
  });

  test("Candidate IDs deterministic", () => {
    const row = fixture();

    assert.equal(identityId(row), identityId(row));
  });

  test("Candidate IDs revision sensitive", () => {
    const row = fixture();
    const first = identityId(row);

    row.mint.metadata_revision++;

    assert.notEqual(first, identityId(row));
  });

  test("Publication disabled by default", () => {
    const item = makeIdentity(fixture());

    assert.equal(item.eligibleForPublication, false);
    assert.equal(item.rightsCleared, false);
  });

  test("Unauthorized publication rejected", () => {
    const item = makeIdentity(fixture());

    const modified = {
      ...item,
      eligibleForPublication: true,
    } as unknown as QueueItem;

    assert.throws(() => validateQueue([modified]));
  });

  test("Commercial clearance required", () => {
    const item = makeIdentity(fixture());

    assert(
      item.requiredChecks.includes(
        "commercial_usage_clearance"
      )
    );
  });

  console.log(`SELF-TEST PASSED: ${passed}/28`);
}

async function main() {
  const args = process.argv.slice(2);

  if (
    args.length === 1 &&
    args[0] === "--self-test"
  ) {
    selfTest();
    return;
  }

  assert.equal(args.length, 0, "Unexpected arguments");

  const snapshot = await readFile(
    path.join(ROOT, "catalog-set-snapshot.csv")
  );

  assert.equal(digest(snapshot), SNAPSHOT_HASH);

  console.log("PASS Catalog snapshot fingerprint");

  const evidence =
    await readPinnedJson<EvidenceReport>(
      EVIDENCE_PATH,
      EVIDENCE_HASH
    );

  console.log("PASS Evidence report fingerprint");

  const relationships =
    await readPinnedJson<RelationshipReport>(
      RELATIONSHIP_PATH,
      RELATIONSHIP_HASH
    );

  console.log("PASS Relationship report fingerprint");

  const report = buildQueue(evidence, relationships);

  console.log("PASS Candidate identity alignment");
  console.log("PASS Metadata revision alignment");
  console.log("PASS Relationship direction alignment");
  console.log("PASS Verification dependencies");
  console.log("PASS Publication safeguards");

  const contents =
    JSON.stringify(report, null, 2) + "\n";

  const reportHash = digest(contents);

  await mkdir(OUTPUT, { recursive: true });

  const destination = path.join(
    OUTPUT,
    `verification-queue-v${VERSION}-${reportHash}.json`
  );

  try {
    await writeFile(destination, contents, {
      flag: "wx",
    });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "EEXIST"
    ) {
      throw error;
    }

    assert.equal(
      digest(await readFile(destination)),
      reportHash
    );
  }

  console.log(
    JSON.stringify(
      {
        ...report.summary,
        priorityCounts: report.priorityCounts,
        priorityKindCounts: report.priorityKindCounts,
        reportSha256: reportHash,
        output: destination,
      },
      null,
      2
    )
  );

  console.log("VERIFICATION QUEUE PREPARATION PASSED");
}

main().catch((error) => {
  console.error(
    "VERIFICATION QUEUE PREPARATION FAILED:",
    error
  );

  process.exitCode = 1;
});

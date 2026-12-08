
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";

const VERSION = 1;

const ROOT = path.resolve("research/multilingual");
const REPO = path.join(ROOT, "cardcorpus");

const SOURCE_COMMIT =
  "28ee9506f4c291c3f219600c0231a0724744f6b3";

const INPUT_HASH =
  "45e5031d445b7813d0ccf416ce973b969793505afd3c7c6be5118348491faef3";

const SNAPSHOT_HASH =
  "310c26b35247a90d21126602f920004bc700970b1ad842c07de8e847fedbfb71";

const INPUT = path.join(
  ROOT,
  "cardcorpus-evidence",
  `cardcorpus-evidence-v1-${INPUT_HASH}.json`
);

const OUTPUT = path.join(
  ROOT,
  "cardcorpus-relationships"
);

const SUPPORTED_CATALOGS = new Set([
  "english",
  "japanese",
  "zh-hans",
  "zh-hant",
]);

type RawRelation =
  | "equivalent"
  | "subset_of"
  | "merged_into"
  | "companion";

type ProposedRelation =
  | "regional_counterpart"
  | "partial_counterpart"
  | "related_release";

type MintSet = {
  id: string;
  category: string;
  data_source: string;
  external_id: string;
  language: string;
  name: string;
  metadata_revision: number;
};

type SelectedSource = {
  id: string;
  catalog: string;
  language: string;
  name: string;
  englishName: string;
  cardCount: number;
  linkCount: number;
};

type Resolution = {
  mint: MintSet;
  status: string;
  selected: {
    source: SelectedSource;
    cautions: string[];
    verificationStatus: string;
  } | null;
  verificationStatus: string;
};

type ResearchTarget = {
  catalogSetId: string;
  evidenceSetRevision: number;
  sourceSetId: string;
  relativePath: string;
  declaredLinkCount: number;
  sourceCommit: string;
  verificationStatus: string;
};

type InputReport = {
  version: number;
  provider: string;
  sourceCommit: string;
  inputReportSha256: string;
  snapshotSha256: string;
  summary: {
    totalSets: number;
    totalSelectedCandidates: number;
    relationshipResearchTargets: number;
    uniqueDetailFilesRequired: number;
    verifiedIdentities: number;
    verifiedTranslations: number;
    verifiedRelationships: number;
    databaseWrites: number;
    providerCalls: number;
  };
  resolutions: Resolution[];
  relationshipResearchTargets: ResearchTarget[];
  detailPaths: string[];
};

type RawLink = {
  $kind: string;
  id: string;
  catalog: string;
  relation: string;
  direction: string;
  sameCardCount?: number | null;
};

type Detail = {
  id: string;
  catalog: string;
  language: string;
  name: string;
  englishName: string;
  cardCount: number;
  links?: RawLink[];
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

type Observation = {
  observedIn: string;
  relativePath: string;
  fileSha256: string;
  sourceCommit: string;
  originalLink: RawLink;
  fromSourceId: string;
  toSourceId: string;
  relation: RawRelation;
  sameCardCount: number | null;
};

type Relationship = {
  fromSourceId: string;
  toSourceId: string;
  rawRelation: RawRelation;
  proposedRelation: ProposedRelation;
  source: Endpoint | null;
  target: Endpoint | null;
  sameCardCount: number | null;
  observedSharedCardCounts: number[];
  observationCount: number;
  reciprocalObservation: boolean;
  observations: Observation[];
  blockers: string[];
  cautions: string[];
  verificationStatus: "pending";
  rightsCleared: false;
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

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z0-9-]+\/[a-z0-9-]+$/.test(value)
  );
}

function validCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function validRevision(value: unknown): value is number {
  return validCount(value) && value > 0;
}

function nonblank(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0
  );
}

function catalogOf(id: string): string {
  return id.split("/")[0];
}

function proposedRelation(
  relation: RawRelation
): ProposedRelation {
  switch (relation) {
    case "equivalent":
      return "regional_counterpart";

    case "subset_of":
    case "merged_into":
      return "partial_counterpart";

    case "companion":
      return "related_release";
  }
}

function supportedRelation(
  value: unknown
): value is RawRelation {
  return (
    value === "equivalent" ||
    value === "subset_of" ||
    value === "merged_into" ||
    value === "companion"
  );
}

function readGitFile(relativePath: string): Buffer {
  assert(
    /^v1\/sets\/[a-z0-9-]+\/[a-z0-9-]+\.json$/.test(
      relativePath
    ),
    `Invalid committed path: ${relativePath}`
  );

  return execFileSync(
    "git",
    [
      "-C",
      REPO,
      "show",
      `${SOURCE_COMMIT}:${relativePath}`,
    ],
    {
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    }
  );
}

function verifyPinnedBytes(
  local: Buffer,
  committed: Buffer
): string {
  const localHash = digest(local);
  const committedHash = digest(committed);

  assert.equal(
    localHash,
    committedHash,
    "Local detail differs from pinned Git object"
  );

  return localHash;
}

function normalizeObservation(
  detailId: string,
  relativePath: string,
  fileSha256: string,
  link: RawLink
): Observation {
  assert(validId(detailId));
  assert(link && typeof link === "object");

  assert.equal(link.$kind, "set");
  assert(validId(link.id));
  assert.equal(link.catalog, catalogOf(link.id));

  assert(
    supportedRelation(link.relation),
    `Unsupported relation: ${link.relation}`
  );

  assert(
    link.direction === "incoming" ||
      link.direction === "outgoing",
    `Unsupported direction: ${link.direction}`
  );

  assert.notEqual(
    detailId,
    link.id,
    `Self relationship: ${detailId}`
  );

  const shared = link.sameCardCount ?? null;

  assert(
    shared === null || validCount(shared),
    "Invalid shared-card count"
  );

  const fromSourceId =
    link.direction === "outgoing"
      ? detailId
      : link.id;

  const toSourceId =
    link.direction === "outgoing"
      ? link.id
      : detailId;

  return {
    observedIn: detailId,
    relativePath,
    fileSha256,
    sourceCommit: SOURCE_COMMIT,
    originalLink: { ...link },
    fromSourceId,
    toSourceId,
    relation: link.relation,
    sameCardCount: shared,
  };
}

function edgeKey(observation: Observation): string {
  return JSON.stringify([
    observation.fromSourceId,
    observation.toSourceId,
    observation.relation,
  ]);
}

function pairKey(a: string, b: string): string {
  return JSON.stringify([a, b].sort(compare));
}

function buildEndpointMap(
  resolutions: Resolution[]
): Map<string, Endpoint> {
  const endpoints = new Map<string, Endpoint>();
  const mintIds = new Set<string>();

  for (const row of resolutions) {
    assert(nonblank(row.mint.id));

    assert(
      !mintIds.has(row.mint.id),
      `Duplicate MintRadar set: ${row.mint.id}`
    );

    mintIds.add(row.mint.id);

    assert.equal(row.verificationStatus, "pending");

    if (!row.selected) continue;

    assert(
      row.status === "baseline_strong" ||
        row.status === "additional_candidate"
    );

    assert.equal(
      row.selected.verificationStatus,
      "pending"
    );

    const mint = row.mint;
    const source = row.selected.source;

    assert(validId(source.id));
    assert.equal(source.catalog, catalogOf(source.id));
    assert(validRevision(mint.metadata_revision));
    assert(Array.isArray(row.selected.cautions));

    assert(
      !endpoints.has(source.id),
      `Competing selected identity: ${source.id}`
    );

    endpoints.set(source.id, {
      catalogSetId: mint.id,
      evidenceSetRevision: mint.metadata_revision,
      category: mint.category,
      dataSource: mint.data_source,
      externalId: mint.external_id,
      language: mint.language,
      originalName: mint.name,
      sourceSetId: source.id,
      sourceCatalog: source.catalog,
      sourceLanguage: source.language,
      identityCautions: [...row.selected.cautions],
    });
  }

  return endpoints;
}

function aggregate(
  observations: Observation[],
  endpoints: Map<string, Endpoint>
): Relationship[] {
  const groups = new Map<string, Observation[]>();

  for (const observation of observations) {
    const key = edgeKey(observation);
    const group = groups.get(key) ?? [];

    group.push(observation);
    groups.set(key, group);
  }

  const relationships: Relationship[] = [];

  for (const group of groups.values()) {
    const first = group[0];

    const source =
      endpoints.get(first.fromSourceId) ?? null;

    const target =
      endpoints.get(first.toSourceId) ?? null;

    const counts = [
      ...new Set(
        group
          .map((item) => item.sameCardCount)
          .filter(
            (value): value is number => value !== null
          )
      ),
    ].sort((a, b) => a - b);

    const blockers: string[] = [];

    const cautions: string[] = [
      "source_declaration_not_independent_verification",
      "endpoint_identities_pending",
      "not_printing_or_price_equivalence",
    ];

    if (counts.length > 1) {
      blockers.push("conflicting_shared_card_counts");
    }

    if (!source) {
      blockers.push("source_endpoint_unresolved");
    }

    if (!target) {
      blockers.push("target_endpoint_unresolved");
    }

    if (
      !SUPPORTED_CATALOGS.has(
        catalogOf(first.fromSourceId)
      ) ||
      !SUPPORTED_CATALOGS.has(
        catalogOf(first.toSourceId)
      )
    ) {
      blockers.push("external_catalog");
    }

    if (source && target) {
      if (source.catalogSetId === target.catalogSetId) {
        blockers.push("same_mintradar_identity");
      }

      if (source.category !== target.category) {
        blockers.push("category_conflict");
      }

      if (source.language === target.language) {
        cautions.push("same_language_relationship");
      }

      cautions.push(
        ...source.identityCautions.map(
          (value) => `source:${value}`
        ),
        ...target.identityCautions.map(
          (value) => `target:${value}`
        )
      );
    }

    const observedIn = new Set(
      group.map((item) => item.observedIn)
    );

    const reciprocalObservation =
      observedIn.has(first.fromSourceId) &&
      observedIn.has(first.toSourceId);

    if (!reciprocalObservation) {
      cautions.push("single_endpoint_observation");
    }

    if (counts.length === 0) {
      cautions.push("shared_card_count_not_declared");
    }

    if (group.length > observedIn.size) {
      cautions.push("repeated_source_observation");
    }

    relationships.push({
      fromSourceId: first.fromSourceId,
      toSourceId: first.toSourceId,
      rawRelation: first.relation,
      proposedRelation: proposedRelation(first.relation),
      source,
      target,
      sameCardCount:
        counts.length === 1 ? counts[0] : null,
      observedSharedCardCounts: counts,
      observationCount: group.length,
      reciprocalObservation,
      observations: [...group].sort(
        (a, b) =>
          compare(a.observedIn, b.observedIn) ||
          compare(
            JSON.stringify(a.originalLink),
            JSON.stringify(b.originalLink)
          )
      ),
      blockers: unique(blockers),
      cautions: unique(cautions),
      verificationStatus: "pending",
      rightsCleared: false,
    });
  }

  // Preserve differing declarations for the same pair.
  // Do not silently choose one or infer transitivity.
  const pairs = new Map<string, Relationship[]>();

  for (const relationship of relationships) {
    const key = pairKey(
      relationship.fromSourceId,
      relationship.toSourceId
    );

    const group = pairs.get(key) ?? [];

    group.push(relationship);
    pairs.set(key, group);
  }

  for (const group of pairs.values()) {
    const types = new Set(
      group.map((item) => item.rawRelation)
    );

    if (types.size > 1) {
      for (const item of group) {
        item.blockers = unique([
          ...item.blockers,
          "multiple_relation_types_for_pair",
        ]);
      }
    }

    for (const item of group) {
      const reverse = group.some(
        (other) =>
          other !== item &&
          other.rawRelation === item.rawRelation &&
          other.fromSourceId === item.toSourceId &&
          other.toSourceId === item.fromSourceId
      );

      if (reverse) {
        item.blockers = unique([
          ...item.blockers,
          "reverse_direction_declaration_requires_review",
        ]);
      }
    }
  }

  return relationships.sort(
    (a, b) =>
      compare(a.fromSourceId, b.fromSourceId) ||
      compare(a.toSourceId, b.toSourceId) ||
      compare(a.rawRelation, b.rawRelation)
  );
}

function classify(relationship: Relationship):
  | "mapped"
  | "unresolved"
  | "conflicting"
  | "external" {
  const conflicts = new Set([
    "conflicting_shared_card_counts",
    "same_mintradar_identity",
    "category_conflict",
    "multiple_relation_types_for_pair",
    "reverse_direction_declaration_requires_review",
  ]);

  if (
    relationship.blockers.some(
      (value) => conflicts.has(value)
    )
  ) {
    return "conflicting";
  }

  if (relationship.blockers.includes("external_catalog")) {
    return "external";
  }

  if (!relationship.source || !relationship.target) {
    return "unresolved";
  }

  assert.equal(relationship.blockers.length, 0);

  return "mapped";
}

function countBy(
  values: string[]
): Record<string, number> {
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

function validateInput(input: InputReport) {
  assert.equal(input.version, 1);
  assert.equal(input.provider, "cardcorpus");
  assert.equal(input.sourceCommit, SOURCE_COMMIT);
  assert.equal(input.snapshotSha256, SNAPSHOT_HASH);

  assert.equal(input.summary.totalSets, 603);
  assert.equal(input.summary.totalSelectedCandidates, 307);
  assert.equal(input.summary.relationshipResearchTargets, 301);
  assert.equal(input.summary.uniqueDetailFilesRequired, 301);

  assert.equal(input.summary.verifiedIdentities, 0);
  assert.equal(input.summary.verifiedTranslations, 0);
  assert.equal(input.summary.verifiedRelationships, 0);
  assert.equal(input.summary.databaseWrites, 0);
  assert.equal(input.summary.providerCalls, 0);

  assert(Array.isArray(input.resolutions));
  assert.equal(input.resolutions.length, 603);

  assert(Array.isArray(input.detailPaths));
  assert.equal(input.detailPaths.length, 301);
  assert.equal(new Set(input.detailPaths).size, 301);

  assert(Array.isArray(input.relationshipResearchTargets));
  assert.equal(input.relationshipResearchTargets.length, 301);
}

async function extract(input: InputReport) {
  const endpoints = buildEndpointMap(input.resolutions);

  assert.equal(endpoints.size, 307);

  const selectedSources = new Map(
    input.resolutions.flatMap((row) =>
      row.selected
        ? [[row.selected.source.id, row.selected.source] as const]
        : []
    )
  );

  const observations: Observation[] = [];

  const fileEvidence: {
    sourceSetId: string;
    relativePath: string;
    sha256: string;
    bytes: number;
    declaredLinkCount: number;
    actualLinkCount: number;
  }[] = [];

  const seen = new Set<string>();

  const expectedPaths = new Set(input.detailPaths);

  const targets = [
    ...input.relationshipResearchTargets,
  ].sort(
    (a, b) => compare(a.relativePath, b.relativePath)
  );

  for (const target of targets) {
    assert.equal(target.sourceCommit, SOURCE_COMMIT);
    assert.equal(target.verificationStatus, "pending");
    assert(validId(target.sourceSetId));
    assert(validCount(target.declaredLinkCount));

    assert(
      SUPPORTED_CATALOGS.has(
        catalogOf(target.sourceSetId)
      )
    );

    assert.equal(
      target.relativePath,
      `v1/sets/${target.sourceSetId}.json`
    );

    assert(expectedPaths.has(target.relativePath));
    assert(!seen.has(target.relativePath));

    seen.add(target.relativePath);

    const endpoint = endpoints.get(target.sourceSetId);
    const selected = selectedSources.get(target.sourceSetId);

    assert(endpoint);
    assert(selected);

    assert.equal(
      endpoint.catalogSetId,
      target.catalogSetId
    );

    assert.equal(
      endpoint.evidenceSetRevision,
      target.evidenceSetRevision
    );

    assert.equal(
      selected.linkCount,
      target.declaredLinkCount
    );

    const bytes = await readFile(
      path.join(REPO, target.relativePath)
    );

    const committed = readGitFile(target.relativePath);

    const fileSha256 = verifyPinnedBytes(
      bytes,
      committed
    );

    const detail = JSON.parse(
      bytes.toString("utf8")
    ) as Detail;

    assert.equal(detail.id, target.sourceSetId);
    assert.equal(detail.catalog, selected.catalog);
    assert.equal(detail.language, selected.language);
    assert.equal(detail.name, selected.name);
    assert.equal(detail.englishName, selected.englishName);
    assert.equal(detail.cardCount, selected.cardCount);

    const links = detail.links ?? [];

    assert(Array.isArray(links));

    assert.equal(
      links.length,
      target.declaredLinkCount,
      `Link count mismatch: ${detail.id}`
    );

    for (const link of links) {
      observations.push(
        normalizeObservation(
          detail.id,
          target.relativePath,
          fileSha256,
          link
        )
      );
    }

    fileEvidence.push({
      sourceSetId: detail.id,
      relativePath: target.relativePath,
      sha256: fileSha256,
      bytes: bytes.length,
      declaredLinkCount: target.declaredLinkCount,
      actualLinkCount: links.length,
    });

    if (seen.size % 50 === 0 || seen.size === 301) {
      console.log(
        `Verified ${seen.size}/301 detail files`
      );
    }
  }

  assert.equal(seen.size, expectedPaths.size);

  const relationships = aggregate(
    observations,
    endpoints
  );

  const mappedRelationships = relationships.filter(
    (item) => classify(item) === "mapped"
  );

  const unresolvedRelationships = relationships.filter(
    (item) => classify(item) === "unresolved"
  );

  const conflictingRelationships = relationships.filter(
    (item) => classify(item) === "conflicting"
  );

  const externalRelationships = relationships.filter(
    (item) => classify(item) === "external"
  );

  assert.equal(
    mappedRelationships.length +
      unresolvedRelationships.length +
      conflictingRelationships.length +
      externalRelationships.length,
    relationships.length
  );

  assert.equal(
    relationships.reduce(
      (sum, item) => sum + item.observationCount,
      0
    ),
    observations.length,
    "Relationship observations lost during aggregation"
  );

  const unresolvedEndpointIds = unique(
    relationships.flatMap((item) => [
      ...(!item.source &&
      SUPPORTED_CATALOGS.has(catalogOf(item.fromSourceId))
        ? [item.fromSourceId]
        : []),
      ...(!item.target &&
      SUPPORTED_CATALOGS.has(catalogOf(item.toSourceId))
        ? [item.toSourceId]
        : []),
    ])
  );

  const summary = {
    verifiedDetailFiles: fileEvidence.length,
    selectedIdentityCandidates: endpoints.size,
    rawRelationshipObservations: observations.length,
    uniqueDirectedRelationships: relationships.length,
    duplicateObservationsCollapsed:
      observations.length - relationships.length,
    reciprocalRelationships: relationships.filter(
      (item) => item.reciprocalObservation
    ).length,
    mappedRelationships: mappedRelationships.length,
    unresolvedRelationships: unresolvedRelationships.length,
    conflictingRelationships: conflictingRelationships.length,
    externalRelationships: externalRelationships.length,
    unresolvedSupportedEndpointIds:
      unresolvedEndpointIds.length,
    verifiedIdentities: 0,
    verifiedTranslations: 0,
    verifiedRelationships: 0,
    databaseWrites: 0,
    paidProviderCalls: 0,
  };

  return {
    version: VERSION,
    provider: "cardcorpus",
    sourceCommit: SOURCE_COMMIT,
    inputEvidenceSha256: INPUT_HASH,
    snapshotSha256: SNAPSHOT_HASH,

    summary,

    rawRelationCounts: countBy(
      relationships.map((item) => item.rawRelation)
    ),

    mappedRelationCounts: countBy(
      mappedRelationships.map(
        (item) => item.proposedRelation
      )
    ),

    mappedLanguagePairCounts: countBy(
      mappedRelationships.map(
        (item) =>
          `${item.source!.language}->${item.target!.language}`
      )
    ),

    conflictCounts: countBy(
      conflictingRelationships.flatMap(
        (item) => item.blockers
      )
    ),

    unresolvedEndpointIds,

    fileEvidence,
    mappedRelationships,
    unresolvedRelationships,
    conflictingRelationships,
    externalRelationships,

    safeguards: {
      pinnedSourceBytesVerified: true,
      originalDirectionsPreserved: true,
      originalDeclarationsPreserved: true,
      endpointRevisionsPreserved: true,
      noTransitiveRelationshipsInferred: true,
      noPrintingEquivalenceInferred: true,
      noPriceEquivalenceInferred: true,
      noAutomaticApprovals: true,
      noDatabaseCalls: true,
      independentVerificationComplete: false,
      commercialUsageReviewed: false,
      thirdPartyRightsCleared: false,
    },
  };
}

function selfTest() {
  const a = "japanese/test";
  const b = "english/test";

  const hash = "a".repeat(64);

  function observation(
    observedIn = a,
    changes: Partial<RawLink> = {}
  ): Observation {
    return normalizeObservation(
      observedIn,
      `v1/sets/${observedIn}.json`,
      hash,
      {
        $kind: "set",
        id: b,
        catalog: "english",
        relation: "equivalent",
        direction: "outgoing",
        sameCardCount: 48,
        ...changes,
      }
    );
  }

  function endpoint(
    id: string,
    mintId: string,
    language: string
  ): Endpoint {
    return {
      catalogSetId: mintId,
      evidenceSetRevision: 7,
      category: "Pokemon",
      dataSource: "tcgdex",
      externalId: mintId,
      language,
      originalName: "Test",
      sourceSetId: id,
      sourceCatalog: catalogOf(id),
      sourceLanguage:
        language === "JP" ? "ja" : "en",
      identityCautions: [],
    };
  }

  const endpoints = new Map([
    [a, endpoint(a, "mint-a", "JP")],
    [b, endpoint(b, "mint-b", "EN")],
  ]);

  function incoming(
    changes: Partial<RawLink> = {}
  ): Observation {
    return observation(b, {
      id: a,
      catalog: "japanese",
      direction: "incoming",
      ...changes,
    });
  }

  let passed = 0;

  function test(name: string, run: () => void) {
    run();
    passed++;
    console.log(`PASS ${name}`);
  }

  test("Outgoing direction preserved", () => {
    const item = observation();

    assert.equal(item.fromSourceId, a);
    assert.equal(item.toSourceId, b);
  });

  test("Incoming direction normalized", () => {
    const item = incoming();

    assert.equal(item.fromSourceId, a);
    assert.equal(item.toSourceId, b);
  });

  test("Reciprocal observations deduplicated", () => {
    const rows = aggregate(
      [observation(), incoming()],
      endpoints
    );

    assert.equal(rows.length, 1);
    assert.equal(rows[0].observationCount, 2);
    assert(rows[0].reciprocalObservation);
  });

  test("Repeated local observation not reciprocal", () => {
    const rows = aggregate(
      [observation(), observation()],
      endpoints
    );

    assert.equal(rows.length, 1);
    assert(!rows[0].reciprocalObservation);
  });

  test("Original observations preserved", () => {
    const rows = aggregate(
      [observation(), incoming()],
      endpoints
    );

    assert.equal(rows[0].observations.length, 2);
  });

  test("Equivalent mapped conservatively", () => {
    assert.equal(
      proposedRelation("equivalent"),
      "regional_counterpart"
    );
  });

  test("Subset relationship mapped", () => {
    assert.equal(
      proposedRelation("subset_of"),
      "partial_counterpart"
    );
  });

  test("Merged relationship mapped", () => {
    assert.equal(
      proposedRelation("merged_into"),
      "partial_counterpart"
    );
  });

  test("Companion relationship mapped", () => {
    assert.equal(
      proposedRelation("companion"),
      "related_release"
    );
  });

  test("Shared-card count preserved", () => {
    const row = aggregate(
      [observation(), incoming()],
      endpoints
    )[0];

    assert.equal(row.sameCardCount, 48);
  });

  test("Conflicting counts withheld", () => {
    const row = aggregate(
      [
        observation(),
        incoming({ sameCardCount: 49 }),
      ],
      endpoints
    )[0];

    assert.equal(row.sameCardCount, null);
    assert.equal(classify(row), "conflicting");
  });

  test("Missing shared count retained as unknown", () => {
    const row = aggregate(
      [observation(a, { sameCardCount: undefined })],
      endpoints
    )[0];

    assert.equal(row.sameCardCount, null);
  });

  test("Zero shared count preserved", () => {
    const row = aggregate(
      [observation(a, { sameCardCount: 0 })],
      endpoints
    )[0];

    assert.equal(row.sameCardCount, 0);
  });

  test("Negative shared count rejected", () => {
    assert.throws(() =>
      observation(a, { sameCardCount: -1 })
    );
  });

  test("Fractional shared count rejected", () => {
    assert.throws(() =>
      observation(a, { sameCardCount: 1.5 })
    );
  });

  test("Unknown relationship rejected", () => {
    assert.throws(() =>
      observation(a, { relation: "unknown" })
    );
  });

  test("Unknown direction rejected", () => {
    assert.throws(() =>
      observation(a, { direction: "unknown" })
    );
  });

  test("Catalog mismatch rejected", () => {
    assert.throws(() =>
      observation(a, { catalog: "japanese" })
    );
  });

  test("Self relationship rejected", () => {
    assert.throws(() =>
      observation(a, {
        id: a,
        catalog: "japanese",
      })
    );
  });

  test("Invalid target path rejected", () => {
    assert.throws(() =>
      observation(a, { id: "../invalid" })
    );
  });

  test("Both endpoints mapped", () => {
    const row = aggregate(
      [observation()],
      endpoints
    )[0];

    assert.equal(classify(row), "mapped");
  });

  test("Unresolved endpoint retained", () => {
    const row = aggregate(
      [observation()],
      new Map([[a, endpoints.get(a)!]])
    )[0];

    assert.equal(classify(row), "unresolved");
  });

  test("External catalog retained", () => {
    const row = aggregate(
      [
        observation(a, {
          id: "french/test",
          catalog: "french",
        }),
      ],
      endpoints
    )[0];

    assert.equal(classify(row), "external");
  });

  test("Different relationship types withheld", () => {
    const rows = aggregate(
      [
        observation(),
        observation(a, { relation: "subset_of" }),
      ],
      endpoints
    );

    assert.equal(rows.length, 2);

    assert(
      rows.every(
        (row) => classify(row) === "conflicting"
      )
    );
  });

  test("Reverse declaration retained for review", () => {
    const rows = aggregate(
      [
        observation(),
        incoming({ direction: "outgoing" }),
      ],
      endpoints
    );

    assert.equal(rows.length, 2);

    assert(
      rows.every(
        (row) => classify(row) === "conflicting"
      )
    );
  });

  test("Endpoint metadata revisions preserved", () => {
    const row = aggregate(
      [observation()],
      endpoints
    )[0];

    assert.equal(row.source?.evidenceSetRevision, 7);
    assert.equal(row.target?.evidenceSetRevision, 7);
  });

  test("All relationships remain pending", () => {
    const row = aggregate(
      [observation()],
      endpoints
    )[0];

    assert.equal(row.verificationStatus, "pending");
    assert.equal(row.rightsCleared, false);
  });

  test("Matching pinned bytes accepted", () => {
    const bytes = Buffer.from("test");

    assert.equal(
      verifyPinnedBytes(bytes, bytes),
      digest(bytes)
    );
  });

  test("Modified pinned bytes rejected", () => {
    assert.throws(() =>
      verifyPinnedBytes(
        Buffer.from("modified"),
        Buffer.from("original")
      )
    );
  });

  test("No transitive relationship inferred", () => {
    const rows = aggregate(
      [
        observation(),
        observation(b, {
          id: "french/test",
          catalog: "french",
        }),
      ],
      endpoints
    );

    assert.equal(rows.length, 2);

    assert(
      !rows.some(
        (row) =>
          row.fromSourceId === a &&
          row.toSourceId === "french/test"
      )
    );
  });

  console.log(`SELF-TEST PASSED: ${passed}/30`);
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

  const bytes = await readFile(INPUT);

  assert.equal(
    digest(bytes),
    INPUT_HASH,
    "Evidence report fingerprint mismatch"
  );

  const snapshot = await readFile(
    path.join(ROOT, "catalog-set-snapshot.csv")
  );

  assert.equal(
    digest(snapshot),
    SNAPSHOT_HASH,
    "Catalog snapshot fingerprint mismatch"
  );

  const commit = execFileSync(
    "git",
    ["-C", REPO, "rev-parse", "HEAD"],
    { encoding: "utf8" }
  ).trim();

  assert.equal(commit, SOURCE_COMMIT);

  const input = JSON.parse(
    bytes.toString("utf8")
  ) as InputReport;

  validateInput(input);

  console.log("PASS Evidence report fingerprint");
  console.log("PASS Catalog snapshot fingerprint");
  console.log("PASS Pinned source commit");

  const report = await extract(input);

  const contents =
    JSON.stringify(report, null, 2) + "\n";

  const reportHash = digest(contents);

  await mkdir(OUTPUT, { recursive: true });

  const destination = path.join(
    OUTPUT,
    `cardcorpus-relationships-v${VERSION}-${reportHash}.json`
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
      reportHash,
      "Existing relationship report fingerprint mismatch"
    );
  }

  console.log(
    JSON.stringify(
      {
        ...report.summary,
        rawRelationCounts: report.rawRelationCounts,
        mappedRelationCounts: report.mappedRelationCounts,
        mappedLanguagePairCounts:
          report.mappedLanguagePairCounts,
        conflictCounts: report.conflictCounts,
        reportSha256: reportHash,
        output: destination,
      },
      null,
      2
    )
  );

  console.log("RELATIONSHIP EXTRACTION PASSED");
}

main().catch((error) => {
  console.error(
    "CARDCORPUS RELATIONSHIP EXTRACTION FAILED:",
    error
  );

  process.exitCode = 1;
});

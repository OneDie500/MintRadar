
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import assert from "node:assert/strict";

const VERSION = 1;

const ROOT = path.resolve("research/multilingual");

const INPUT_HASH =
  "877f3f969fe0af8c49a6c10b0dbf539d82d15ab202d80fa0caa126849a3ce1f5";

const SNAPSHOT_HASH =
  "310c26b35247a90d21126602f920004bc700970b1ad842c07de8e847fedbfb71";

const SOURCE_COMMIT =
  "28ee9506f4c291c3f219600c0231a0724744f6b3";

const INPUT = path.join(
  ROOT,
  "cardcorpus-matching",
  `cardcorpus-matching-v1-${INPUT_HASH}.json`
);

const OUTPUT = path.join(ROOT, "cardcorpus-evidence");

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
  type: string;
  code?: string | null;
  printedCode?: string | null;
  printedTotal?: number;
  actualTotal?: number;
  cardCount: number;
  released?: {
    date?: string | null;
  };
  linkCount: number;
};

type OriginalCandidate = {
  source: SourceSet;
  signals: string[];
  warnings: string[];
  strong: boolean;
  verificationStatus: "pending";
};

type OriginalMatch = {
  mint: MintSet;
  status: "strong_candidate" | "needs_review" | "unmatched";
  selected: OriginalCandidate | null;
  candidates: OriginalCandidate[];
  warnings: string[];
  verificationStatus: "pending";
};

type InputReport = {
  version: number;
  provider: string;
  sourceCommit: string;
  snapshotSha256: string;
  summary: {
    mintRadarSets: number;
    cardCorpusSets: number;
    strongCandidates: number;
    needsReview: number;
    unmatched: number;
    verifiedIdentities: number;
    verifiedTranslations: number;
    verifiedRelationships: number;
    databaseWrites: number;
    paidProviderCalls: number;
  };
  matches: OriginalMatch[];
};

type ResolutionStatus =
  | "baseline_strong"
  | "additional_candidate"
  | "needs_review"
  | "unmatched";

type Evidence = {
  source: SourceSet;
  originalSignals: string[];
  originalWarnings: string[];
  signals: string[];
  interpretations: string[];
  blockers: string[];
  cautions: string[];
  eligible: boolean;
  verificationStatus: "pending";
};

type Resolution = {
  mint: MintSet;
  originalStatus: OriginalMatch["status"];
  status: ResolutionStatus;
  selected: Evidence | null;
  candidates: Evidence[];
  blockers: string[];
  verificationStatus: "pending";
};

const LANGUAGE_MAP: Record<string, string> = {
  EN: "en",
  JP: "ja",
  CN: "zh-Hans",
  "CN-TW": "zh-Hant",
};

function digest(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalize(value: unknown): string {
  return typeof value === "string"
    ? value
        .normalize("NFKC")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ")
    : "";
}

function equal(a: unknown, b: unknown): boolean {
  const left = normalize(a);
  const right = normalize(b);

  return left !== "" && right !== "" && left === right;
}

function compactName(value: unknown): string {
  return normalize(value).replace(/\s+/gu, "");
}

function sameFormattedName(a: unknown, b: unknown): boolean {
  const left = compactName(a);
  const right = compactName(b);

  return left !== "" && right !== "" && left === right;
}

function positiveInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function fullDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);

  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort(compare);
}

function splitPrintedCode(value: unknown): {
  base: string;
  suffix: string | null;
} {
  const code = normalize(value);

  // Recognize only explicitly separated suffixes.
  // Do not remove trailing letters from expansion IDs.
  const match = code.match(/^(.+?)\s+(en|jp|ja|f)$/u);

  if (!match) {
    return {
      base: code,
      suffix: null,
    };
  }

  return {
    base: match[1],
    suffix: match[2],
  };
}

function suffixCompatible(
  suffix: string | null,
  language: string
): boolean {
  if (suffix === null) return true;

  if (suffix === "en") return language === "EN";

  if (suffix === "jp" || suffix === "ja") {
    return language === "JP";
  }

  // F is retained as an observed printed-code suffix.
  // Its presence alone does not establish Taiwan identity.
  if (suffix === "f") return language === "CN-TW";

  return false;
}

function evaluate(
  mint: MintSet,
  original: OriginalCandidate
): Evidence {
  const source = original.source;

  const signals: string[] = [];
  const interpretations: string[] = [];
  const blockers: string[] = [];
  const cautions: string[] = [];

  const exactName = equal(mint.name, source.name);

  const formattingMatch =
    !exactName &&
    sameFormattedName(mint.name, source.name);

  const nameMatch = exactName || formattingMatch;

  if (exactName) {
    signals.push("original_name_exact");
  } else if (formattingMatch) {
    signals.push("original_name_formatting_match");
    interpretations.push("whitespace_only_name_difference");
  } else {
    blockers.push("original_name_conflict");
  }

  if (normalize(mint.category) !== "pokemon") {
    blockers.push("unsupported_category");
  }

  if (LANGUAGE_MAP[mint.language] !== source.language) {
    blockers.push("printed_language_conflict");
  } else {
    signals.push("printed_language_compatible");
  }

  const exactDate =
    fullDate(mint.released_at) &&
    fullDate(source.released?.date) &&
    mint.released_at === source.released?.date;

  if (exactDate) {
    signals.push("release_date_exact");
  } else if (
    fullDate(mint.released_at) &&
    fullDate(source.released?.date)
  ) {
    blockers.push("release_date_conflict");
  } else {
    blockers.push("release_date_incomplete");
  }

  const actualCountMatch =
    positiveInteger(mint.card_count) &&
    (
      mint.card_count === source.cardCount ||
      mint.card_count === source.actualTotal
    );

  const printedCountMatch =
    positiveInteger(mint.card_count) &&
    positiveInteger(source.printedTotal) &&
    mint.card_count === source.printedTotal;

  if (actualCountMatch) {
    signals.push("actual_card_count_match");
  }

  if (printedCountMatch) {
    signals.push("printed_total_match");
  }

  if (printedCountMatch && !actualCountMatch) {
    interpretations.push(
      "count_matches_printed_total_not_actual_total"
    );

    cautions.push(
      "provider_card_count_semantics_not_independently_verified"
    );
  }

  if (!actualCountMatch && !printedCountMatch) {
    blockers.push("card_count_unresolved");
  }

  if (
    positiveInteger(source.actualTotal) &&
    positiveInteger(source.printedTotal) &&
    source.actualTotal < source.printedTotal
  ) {
    blockers.push("source_total_inconsistency");
  }

  const printed = splitPrintedCode(source.printedCode);

  const exactPrintedCode = equal(
    mint.code,
    source.printedCode
  );

  const exactSourceCode = equal(
    mint.code,
    source.code
  );

  const printedBaseMatch =
    printed.base !== "" &&
    equal(mint.code, printed.base);

  const compatibleSuffix = suffixCompatible(
    printed.suffix,
    mint.language
  );

  const providerIdentifier =
    mint.data_source === "tcgdex" &&
    equal(mint.code, mint.external_id);

  if (exactPrintedCode) {
    signals.push("printed_code_exact");
  }

  if (exactSourceCode) {
    signals.push("source_code_exact");
  }

  if (
    printedBaseMatch &&
    printed.suffix !== null &&
    compatibleSuffix
  ) {
    signals.push("printed_code_base_match");

    interpretations.push(
      "separated_printed_code_suffix_observed"
    );

    cautions.push(
      "printed_suffix_meaning_requires_source_evidence"
    );
  }

  if (providerIdentifier) {
    interpretations.push(
      "catalog_code_repeats_provider_identifier"
    );
  }

  if (!compatibleSuffix) {
    blockers.push("printed_code_suffix_conflict");
  }

  const codeAgreement =
    exactPrintedCode ||
    exactSourceCode ||
    (printedBaseMatch && compatibleSuffix);

  const sourceCodeConflict =
    normalize(mint.code) !== "" &&
    normalize(source.printedCode) !== "" &&
    !codeAgreement;

  if (sourceCodeConflict) {
    // A repeated provider identifier is not proof that
    // the field is a printed expansion code.
    //
    // Only retain the candidate when name, full date,
    // and actual count independently agree.
    if (
      providerIdentifier &&
      exactName &&
      exactDate &&
      actualCountMatch
    ) {
      interpretations.push(
        "possible_provider_code_namespace_difference"
      );

      cautions.push(
        "provider_code_mapping_not_independently_verified"
      );
    } else {
      blockers.push("printed_code_unresolved");
    }
  }

  if (
    normalize(source.printedCode) === "" &&
    !exactSourceCode
  ) {
    cautions.push("no_comparable_printed_code");
  }

  // Chinese script compatibility is not geographical
  // or regional-release verification.
  if (mint.language === "CN" || mint.language === "CN-TW") {
    cautions.push("regional_release_evidence_required");
  }

  // A printed-total-only candidate must also have
  // code agreement. Count interpretation alone is
  // insufficient to relax multiple identity signals.
  if (
    printedCountMatch &&
    !actualCountMatch &&
    !codeAgreement
  ) {
    blockers.push(
      "printed_total_match_requires_code_corroboration"
    );
  }

  // Formatting-only name agreement requires a code.
  if (formattingMatch && !codeAgreement) {
    blockers.push(
      "formatted_name_requires_code_corroboration"
    );
  }

  const eligible =
    nameMatch &&
    exactDate &&
    (actualCountMatch || printedCountMatch) &&
    blockers.length === 0;

  return {
    source,
    originalSignals: [...original.signals],
    originalWarnings: [...original.warnings],
    signals: unique(signals),
    interpretations: unique(interpretations),
    blockers: unique(blockers),
    cautions: unique(cautions),
    eligible,
    verificationStatus: "pending",
  };
}

function resolveMatches(
  matches: OriginalMatch[]
): Resolution[] {
  const claims = new Map<string, Set<string>>();

  // Preserve all competing claims, including weak
  // candidates. Do not silently discard alternatives.
  for (const match of matches) {
    for (const candidate of match.candidates) {
      const id = candidate.source.id;

      const existing = claims.get(id) ?? new Set<string>();

      existing.add(match.mint.id);

      claims.set(id, existing);
    }
  }

  return matches.map((match): Resolution => {
    const candidates = match.candidates
      .map((candidate) => evaluate(match.mint, candidate))
      .sort((a, b) => compare(a.source.id, b.source.id));

    const blockers: string[] = [];

    if (candidates.length === 0) {
      return {
        mint: match.mint,
        originalStatus: match.status,
        status: "unmatched",
        selected: null,
        candidates,
        blockers: ["no_source_candidate"],
        verificationStatus: "pending",
      };
    }

    if (candidates.length !== 1) {
      blockers.push("multiple_source_candidates");
    }

    const eligible = candidates.filter(
      (candidate) => candidate.eligible
    );

    if (eligible.length !== 1) {
      blockers.push("no_unique_eligible_candidate");
    }

    const candidate =
      eligible.length === 1 ? eligible[0] : null;

    if (
      candidate &&
      (claims.get(candidate.source.id)?.size ?? 0) > 1
    ) {
      blockers.push("source_claimed_by_multiple_catalog_sets");
    }

    if (match.warnings.length > 0) {
      blockers.push(
        ...match.warnings.map(
          (warning) => `baseline:${warning}`
        )
      );
    }

    const selected =
      candidate && blockers.length === 0
        ? candidate
        : null;

    let status: ResolutionStatus = "needs_review";

    if (selected) {
      status =
        match.status === "strong_candidate"
          ? "baseline_strong"
          : "additional_candidate";
    }

    if (!selected && candidates.length === 1) {
      blockers.push(...candidates[0].blockers);
    }

    return {
      mint: match.mint,
      originalStatus: match.status,
      status,
      selected,
      candidates,
      blockers: unique(blockers),
      verificationStatus: "pending",
    };
  }).sort((a, b) => compare(a.mint.id, b.mint.id));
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

function buildReport(input: InputReport) {
  const resolutions = resolveMatches(input.matches);

  const selected = resolutions.filter(
    (row) => row.selected !== null
  );

  const baseline = resolutions.filter(
    (row) => row.status === "baseline_strong"
  );

  const additional = resolutions.filter(
    (row) => row.status === "additional_candidate"
  );

  const review = resolutions.filter(
    (row) => row.status === "needs_review"
  );

  const unmatched = resolutions.filter(
    (row) => row.status === "unmatched"
  );

  const baselineWithheld = resolutions.filter(
    (row) =>
      row.originalStatus === "strong_candidate" &&
      row.status !== "baseline_strong"
  );

  const translationCandidates = selected.flatMap((row) => {
    if (
      !row.selected ||
      row.mint.language === "EN" ||
      normalize(row.selected.source.englishName) === "" ||
      equal(
        row.selected.source.englishName,
        row.selected.source.name
      )
    ) {
      return [];
    }

    return [{
      catalogSetId: row.mint.id,
      evidenceSetRevision: row.mint.metadata_revision,
      sourceSetId: row.selected.source.id,
      originalName: row.selected.source.name,
      proposedEnglishName: row.selected.source.englishName,
      sourceCommit: SOURCE_COMMIT,
      cautions: row.selected.cautions,
      verificationStatus: "pending",
      rightsCleared: false,
    }];
  });

  const relationshipResearchTargets = selected.flatMap(
    (row) => {
      if (
        !row.selected ||
        row.selected.source.linkCount === 0
      ) {
        return [];
      }

      const sourceId = row.selected.source.id;

      assert(
        /^[a-z0-9-]+\/[a-z0-9-]+$/i.test(sourceId),
        `Invalid source path: ${sourceId}`
      );

      return [{
        catalogSetId: row.mint.id,
        evidenceSetRevision: row.mint.metadata_revision,
        sourceSetId: sourceId,
        relativePath: `v1/sets/${sourceId}.json`,
        declaredLinkCount: row.selected.source.linkCount,
        sourceCommit: SOURCE_COMMIT,
        verificationStatus: "pending",
      }];
    }
  );

  const detailPaths = unique(
    relationshipResearchTargets.map(
      (target) => target.relativePath
    )
  );

  const languages = ["EN", "JP", "CN", "CN-TW"].map(
    (language) => {
      const rows = resolutions.filter(
        (row) => row.mint.language === language
      );

      return {
        language,
        total: rows.length,
        baselineStrong: rows.filter(
          (row) => row.status === "baseline_strong"
        ).length,
        additionalCandidates: rows.filter(
          (row) => row.status === "additional_candidate"
        ).length,
        needsReview: rows.filter(
          (row) => row.status === "needs_review"
        ).length,
        unmatched: rows.filter(
          (row) => row.status === "unmatched"
        ).length,
      };
    }
  );

  const summary = {
    totalSets: resolutions.length,
    baselineStrong: baseline.length,
    baselineWithheld: baselineWithheld.length,
    additionalCandidates: additional.length,
    totalSelectedCandidates: selected.length,
    needsReview: review.length,
    unmatched: unmatched.length,
    translationCandidates: translationCandidates.length,
    relationshipResearchTargets:
      relationshipResearchTargets.length,
    uniqueDetailFilesRequired: detailPaths.length,
    verifiedIdentities: 0,
    verifiedTranslations: 0,
    verifiedRelationships: 0,
    databaseWrites: 0,
    providerCalls: 0,
    languages,
  };

  assert.equal(
    baseline.length +
      additional.length +
      review.length +
      unmatched.length,
    resolutions.length
  );

  assert.equal(
    new Set(
      selected.map((row) => row.selected!.source.id)
    ).size,
    selected.length,
    "Duplicate selected source identity"
  );

  return {
    version: VERSION,
    provider: "cardcorpus",
    sourceCommit: SOURCE_COMMIT,
    inputReportSha256: INPUT_HASH,
    snapshotSha256: SNAPSHOT_HASH,
    summary,

    interpretationCounts: countBy(
      selected.flatMap(
        (row) => row.selected!.interpretations
      )
    ),

    remainingBlockerCounts: countBy(
      review.flatMap((row) => row.blockers)
    ),

    cautionCounts: countBy(
      selected.flatMap(
        (row) => row.selected!.cautions
      )
    ),

    baselineWithheld: baselineWithheld.map((row) => ({
      catalogSetId: row.mint.id,
      externalId: row.mint.external_id,
      language: row.mint.language,
      blockers: row.blockers,
    })),

    translationCandidates,
    relationshipResearchTargets,
    detailPaths,
    resolutions,

    safeguards: {
      originalMetadataPreserved: true,
      sourceRelationshipsNotYetExtracted: true,
      independentEvidenceNotYetVerified: true,
      commercialUsageReviewed: false,
      thirdPartyRightsCleared: false,
      noAutomaticApprovals: true,
      noDatabaseCalls: true,
      noProviderCalls: true,
    },
  };
}

function validateInput(input: InputReport) {
  assert.equal(input.version, 1);
  assert.equal(input.provider, "cardcorpus");
  assert.equal(input.sourceCommit, SOURCE_COMMIT);
  assert.equal(input.snapshotSha256, SNAPSHOT_HASH);

  assert.equal(input.summary.mintRadarSets, 603);
  assert.equal(input.summary.cardCorpusSets, 1050);
  assert.equal(input.summary.strongCandidates, 165);
  assert.equal(input.summary.needsReview, 329);
  assert.equal(input.summary.unmatched, 109);

  assert.equal(input.summary.verifiedIdentities, 0);
  assert.equal(input.summary.verifiedTranslations, 0);
  assert.equal(input.summary.verifiedRelationships, 0);
  assert.equal(input.summary.databaseWrites, 0);
  assert.equal(input.summary.paidProviderCalls, 0);

  assert(Array.isArray(input.matches));
  assert.equal(input.matches.length, 603);

  const ids = new Set<string>();

  for (const match of input.matches) {
    assert(match.mint);
    assert(typeof match.mint.id === "string");

    assert(
      !ids.has(match.mint.id),
      `Duplicate catalog set: ${match.mint.id}`
    );

    ids.add(match.mint.id);

    assert(
      positiveInteger(match.mint.metadata_revision)
    );

    assert.equal(match.verificationStatus, "pending");

    assert(Array.isArray(match.candidates));
    assert(Array.isArray(match.warnings));

    assert(
      [
        "strong_candidate",
        "needs_review",
        "unmatched",
      ].includes(match.status)
    );

    const sourceIds = new Set<string>();

    for (const candidate of match.candidates) {
      assert.equal(
        candidate.verificationStatus,
        "pending"
      );

      assert(
        /^[a-z0-9-]+\/[a-z0-9-]+$/i.test(
          candidate.source.id
        )
      );

      assert(
        !sourceIds.has(candidate.source.id),
        "Duplicate source candidate"
      );

      sourceIds.add(candidate.source.id);

      assert(Array.isArray(candidate.signals));
      assert(Array.isArray(candidate.warnings));
    }

    if (match.status === "strong_candidate") {
      assert(match.selected);
      assert.equal(match.candidates.length, 1);

      assert.deepEqual(
        match.selected,
        match.candidates[0]
      );

      assert.equal(match.selected.strong, true);
    } else {
      assert.equal(match.selected, null);
    }

    if (match.status === "unmatched") {
      assert.equal(match.candidates.length, 0);
    }
  }

  for (const [status, count] of [
    ["strong_candidate", 165],
    ["needs_review", 329],
    ["unmatched", 109],
  ] as const) {
    assert.equal(
      input.matches.filter(
        (row) => row.status === status
      ).length,
      count
    );
  }
}

function selfTest() {
  const mint: MintSet = {
    id: "00000000-0000-4000-8000-000000000001",
    category: "Pokemon",
    data_source: "tcgdex",
    external_id: "T1",
    language: "JP",
    name: "テスト",
    code: "T1",
    card_count: 100,
    released_at: "2020-01-01",
    metadata_revision: 1,
  };

  const source: SourceSet = {
    id: "japanese/test",
    catalog: "japanese",
    language: "ja",
    name: "テスト",
    englishName: "Test",
    type: "expansion",
    code: "T1",
    printedCode: "T1",
    printedTotal: 90,
    actualTotal: 100,
    cardCount: 100,
    released: { date: "2020-01-01" },
    linkCount: 2,
  };

  function candidate(
    changes: Partial<SourceSet> = {}
  ): OriginalCandidate {
    return {
      source: { ...source, ...changes },
      signals: [],
      warnings: [],
      strong: false,
      verificationStatus: "pending",
    };
  }

  function match(
    row: MintSet = mint,
    candidates: OriginalCandidate[] = [candidate()]
  ): OriginalMatch {
    return {
      mint: row,
      status: "needs_review",
      selected: null,
      candidates,
      warnings: [],
      verificationStatus: "pending",
    };
  }

  let passed = 0;

  function test(name: string, run: () => void) {
    run();
    passed++;
    console.log(`PASS ${name}`);
  }

  test("Exact metadata retained", () => {
    assert(evaluate(mint, candidate()).eligible);
  });

  test("Actual count recognized", () => {
    assert(
      evaluate(mint, candidate()).signals.includes(
        "actual_card_count_match"
      )
    );
  });

  test("Printed total recognized separately", () => {
    const result = evaluate(
      { ...mint, card_count: 90 },
      candidate()
    );

    assert(result.eligible);
    assert(result.signals.includes("printed_total_match"));

    assert(
      !result.signals.includes("actual_card_count_match")
    );
  });

  test("Printed total requires code corroboration", () => {
    assert(
      !evaluate(
        { ...mint, card_count: 90 },
        candidate({
          code: undefined,
          printedCode: null,
        })
      ).eligible
    );
  });

  test("Unknown count remains blocked", () => {
    assert(
      !evaluate(
        { ...mint, card_count: null },
        candidate()
      ).eligible
    );
  });

  test("Unexplained count mismatch blocked", () => {
    assert(
      !evaluate(
        { ...mint, card_count: 75 },
        candidate()
      ).eligible
    );
  });

  test("Source total inconsistency blocked", () => {
    assert(
      !evaluate(
        mint,
        candidate({ printedTotal: 120 })
      ).eligible
    );
  });

  test("Whitespace-only name difference recognized", () => {
    assert(
      evaluate(
        { ...mint, name: "テ ス ト" },
        candidate()
      ).eligible
    );
  });

  test("Different name remains blocked", () => {
    assert(
      !evaluate(
        mint,
        candidate({ name: "Other" })
      ).eligible
    );
  });

  test("Different release date blocked", () => {
    assert(
      !evaluate(
        mint,
        candidate({
          released: { date: "2020-02-01" },
        })
      ).eligible
    );
  });

  test("Partial release date blocked", () => {
    assert(
      !evaluate(
        mint,
        candidate({
          released: { date: "2020-01" },
        })
      ).eligible
    );
  });

  test("Invalid calendar date blocked", () => {
    assert.equal(fullDate("2020-02-30"), false);
  });

  test("Printed language conflict blocked", () => {
    assert(
      !evaluate(
        mint,
        candidate({ language: "en" })
      ).eligible
    );
  });

  test("Different game blocked", () => {
    assert(
      !evaluate(
        { ...mint, category: "Magic" },
        candidate()
      ).eligible
    );
  });

  test("Separated English suffix retained", () => {
    assert.deepEqual(
      splitPrintedCode("PRE EN"),
      { base: "pre", suffix: "en" }
    );
  });

  test("Expansion code trailing letter preserved", () => {
    assert.deepEqual(
      splitPrintedCode("SV4a"),
      { base: "sv4a", suffix: null }
    );
  });

  test("Compatible printed suffix recognized", () => {
    const result = evaluate(
      { ...mint, language: "CN-TW" },
      candidate({
        language: "zh-Hant",
        printedCode: "T1 F",
      })
    );

    assert(result.eligible);

    assert(
      result.signals.includes("printed_code_base_match")
    );

    assert(
      result.cautions.includes(
        "regional_release_evidence_required"
      )
    );
  });

  test("Incompatible suffix blocked", () => {
    assert(
      !evaluate(
        mint,
        candidate({ printedCode: "T1 EN" })
      ).eligible
    );
  });

  test("Possible provider namespace difference retained", () => {
    const result = evaluate(
      mint,
      candidate({
        code: "OTHER",
        printedCode: "OTHER",
      })
    );

    assert(result.eligible);

    assert(
      result.cautions.includes(
        "provider_code_mapping_not_independently_verified"
      )
    );
  });

  test("Unknown provider cannot relax code conflict", () => {
    assert(
      !evaluate(
        { ...mint, data_source: "unknown" },
        candidate({
          code: "OTHER",
          printedCode: "OTHER",
        })
      ).eligible
    );
  });

  test("Multiple candidates withheld", () => {
    const rows = resolveMatches([
      match(mint, [
        candidate(),
        candidate({ id: "japanese/other" }),
      ]),
    ]);

    assert.equal(rows[0].selected, null);
  });

  test("Competing catalog claims withheld", () => {
    const rows = resolveMatches([
      match(),
      match({
        ...mint,
        id: "00000000-0000-4000-8000-000000000002",
      }),
    ]);

    assert(rows.every((row) => row.selected === null));
  });

  test("Baseline warnings preserved", () => {
    const row = match();

    row.warnings.push("existing_identity_conflict");

    assert.equal(
      resolveMatches([row])[0].selected,
      null
    );
  });

  test("Unmatched identity remains unmatched", () => {
    assert.equal(
      resolveMatches([match(mint, [])])[0].status,
      "unmatched"
    );
  });

  test("Original metadata remains unchanged", () => {
    const row = match();
    const before = JSON.stringify(row);

    resolveMatches([row]);

    assert.equal(JSON.stringify(row), before);
  });

  test("Metadata revision preserved", () => {
    const rows = resolveMatches([
      match({ ...mint, metadata_revision: 7 }),
    ]);

    assert.equal(rows[0].mint.metadata_revision, 7);
  });

  test("New candidate remains pending", () => {
    const row = resolveMatches([match()])[0];

    assert.equal(row.status, "additional_candidate");
    assert.equal(row.verificationStatus, "pending");

    assert.equal(
      row.selected?.verificationStatus,
      "pending"
    );
  });

  test("Baseline strong status retained", () => {
    const original = {
      ...candidate(),
      strong: true,
    };

    const row: OriginalMatch = {
      ...match(),
      status: "strong_candidate",
      selected: original,
      candidates: [original],
    };

    assert.equal(
      resolveMatches([row])[0].status,
      "baseline_strong"
    );
  });

  console.log(`SELF-TEST PASSED: ${passed}/28`);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 1 && args[0] === "--self-test") {
    selfTest();
    return;
  }

  assert.equal(args.length, 0, "Unexpected arguments");

  const bytes = await readFile(INPUT);

  assert.equal(
    digest(bytes),
    INPUT_HASH,
    "Input matching report fingerprint changed"
  );

  const snapshot = await readFile(
    path.join(ROOT, "catalog-set-snapshot.csv")
  );

  assert.equal(
    digest(snapshot),
    SNAPSHOT_HASH,
    "Original catalog snapshot changed"
  );

  const input = JSON.parse(
    bytes.toString("utf8")
  ) as InputReport;

  validateInput(input);

  const report = buildReport(input);

  const contents = JSON.stringify(report, null, 2) + "\n";

  const reportHash = digest(contents);

  await mkdir(OUTPUT, { recursive: true });

  const destination = path.join(
    OUTPUT,
    `cardcorpus-evidence-v${VERSION}-${reportHash}.json`
  );

  try {
    await writeFile(destination, contents, {
      flag: "wx",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    assert.equal(
      digest(await readFile(destination)),
      reportHash,
      "Existing evidence report fingerprint mismatch"
    );
  }

  console.log(
    JSON.stringify(
      {
        ...report.summary,
        interpretationCounts:
          report.interpretationCounts,
        remainingBlockerCounts:
          report.remainingBlockerCounts,
        cautionCounts: report.cautionCounts,
        baselineWithheldDetails:
          report.baselineWithheld,
        reportSha256: reportHash,
        output: destination,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(
    "CARDCORPUS EVIDENCE RESOLVER FAILED:",
    error
  );

  process.exitCode = 1;
});

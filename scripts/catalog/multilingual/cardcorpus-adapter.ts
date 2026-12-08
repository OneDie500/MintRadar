
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = path.resolve("research/multilingual");
const SOURCE = path.join(ROOT, "cardcorpus");
const OUTPUT = path.join(ROOT, "cardcorpus-matching");

const VERSION = 1;

const EXPECTED_COMMIT =
  "28ee9506f4c291c3f219600c0231a0724744f6b3";

const EXPECTED_SNAPSHOT =
  "310c26b35247a90d21126602f920004bc700970b1ad842c07de8e847fedbfb71";

const EXPECTED_DISCOVERY =
  "1dcbdc9655b2a1ffc9db7b6be3a8fb07d154a867015ec745df92506e8138d943";

const CATALOGS = [
  { catalog: "english", printed: "en", language: "EN", count: 324 },
  { catalog: "japanese", printed: "ja", language: "JP", count: 449 },
  { catalog: "zh-hans", printed: "zh-Hans", language: "CN", count: 141 },
  { catalog: "zh-hant", printed: "zh-Hant", language: "CN-TW", count: 136 },
] as const;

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
  cardCount: number;
  printedTotal?: number;
  actualTotal?: number;
  released?: { date?: string | null };
  linkCount: number;
};

type SourceIndex = {
  catalog: string;
  setCount: number;
  sets: SourceSet[];
};

type Candidate = {
  source: SourceSet;
  signals: string[];
  warnings: string[];
  strong: boolean;
  verificationStatus: "pending";
};

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalize(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")
    : "";
}

function equal(a: unknown, b: unknown): boolean {
  const left = normalize(a);
  const right = normalize(b);

  return left !== "" && right !== "" && left === right;
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function integer(value: unknown, minimum = 0): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function fullDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

function validateMintSet(value: unknown): asserts value is MintSet {
  assert(value && typeof value === "object");

  const row = value as MintSet;

  assert(
    typeof row.id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        row.id
      ),
    "Invalid MintRadar UUID"
  );

  for (const field of [
    "category",
    "data_source",
    "external_id",
    "language",
    "name",
  ] as const) {
    assert(nonblank(row[field]), `Invalid MintRadar field: ${field}`);
  }

  assert(
    CATALOGS.some((item) => item.language === row.language),
    `Unsupported MintRadar language: ${row.language}`
  );

  assert(integer(row.metadata_revision, 1));

  assert(row.card_count === null || integer(row.card_count));
  assert(row.code === null || typeof row.code === "string");

  assert(
    row.released_at === null || fullDate(row.released_at),
    `Invalid MintRadar release date: ${row.id}`
  );
}

function validateSourceIndex(
  input: unknown,
  config: (typeof CATALOGS)[number]
): SourceSet[] {
  assert(input && typeof input === "object");

  const index = input as SourceIndex;

  assert.equal(index.catalog, config.catalog);
  assert.equal(index.setCount, config.count);
  assert(Array.isArray(index.sets));
  assert.equal(index.sets.length, config.count);

  const ids = new Set<string>();

  for (const row of index.sets) {
    assert(row && typeof row === "object");

    assert(
      typeof row.id === "string" &&
        row.id.startsWith(`${config.catalog}/`) &&
        /^[a-z0-9-]+\/[a-z0-9-]+$/i.test(row.id),
      `Invalid CardCorpus ID: ${row.id}`
    );

    assert(!ids.has(row.id), `Duplicate CardCorpus ID: ${row.id}`);
    ids.add(row.id);

    assert.equal(row.catalog, config.catalog);
    assert.equal(row.language, config.printed);

    assert(nonblank(row.name));
    assert(nonblank(row.englishName));
    assert(nonblank(row.type));

    assert(integer(row.cardCount));
    assert(integer(row.linkCount));

    for (const value of [row.printedTotal, row.actualTotal]) {
      assert(value === undefined || integer(value));
    }

    for (const value of [row.code, row.printedCode]) {
      assert(
        value === undefined ||
          value === null ||
          typeof value === "string"
      );
    }

    const date = row.released?.date;

    assert(
      date === undefined ||
        date === null ||
        date === "" ||
        fullDate(date) ||
        /^\d{4}$/.test(date),
      `Unsupported release date: ${row.id}`
    );
  }

  return [...index.sets].sort((a, b) => compare(a.id, b.id));
}

function recoverMintSets(report: unknown): MintSet[] {
  assert(report && typeof report === "object");

  const data = report as {
    snapshotSha256: string;
    candidates: Array<{ source: unknown; target: unknown }>;
    unmatchedSets: unknown[];
  };

  assert.equal(data.snapshotSha256, EXPECTED_SNAPSHOT);
  assert(Array.isArray(data.candidates));
  assert(Array.isArray(data.unmatchedSets));

  const rows = new Map<string, MintSet>();

  function add(value: unknown) {
    validateMintSet(value);

    const key = value.id.toLowerCase();
    const previous = rows.get(key);

    if (previous) {
      assert.deepEqual(
        previous,
        value,
        `Conflicting snapshot records: ${value.id}`
      );
    } else {
      rows.set(key, value);
    }
  }

  for (const candidate of data.candidates) {
    add(candidate.source);
    add(candidate.target);
  }

  for (const row of data.unmatchedSets) {
    add(row);
  }

  assert.equal(rows.size, 603);

  return [...rows.values()].sort((a, b) => compare(a.id, b.id));
}

function evaluate(
  mint: MintSet,
  source: SourceSet
): Candidate | null {
  const config = CATALOGS.find(
    (item) => item.language === mint.language
  );

  if (
    !config ||
    source.catalog !== config.catalog ||
    source.language !== config.printed ||
    normalize(mint.category) !== "pokemon"
  ) {
    return null;
  }

  const signals: string[] = [];
  const warnings: string[] = [];

  const nameMatch = equal(mint.name, source.name);

  const printedCodeMatch = equal(
    mint.code,
    source.printedCode
  );

  const codeMatch = equal(mint.code, source.code);

  const dateMatch =
    fullDate(mint.released_at) &&
    fullDate(source.released?.date) &&
    mint.released_at === source.released?.date;

  const countMatch =
    integer(mint.card_count, 1) &&
    mint.card_count === source.cardCount;

  if (nameMatch) signals.push("original_name_exact");
  if (printedCodeMatch) signals.push("printed_code_exact");
  if (codeMatch) signals.push("source_code_exact");
  if (dateMatch) signals.push("release_date_exact");
  if (countMatch) signals.push("card_count_exact");

  // Date and count alone cannot establish identity.
  if (!nameMatch && !printedCodeMatch && !codeMatch) {
    return null;
  }

  if (!nameMatch) {
    warnings.push("original_name_differs");
  }

  if (
    nonblank(mint.code) &&
    nonblank(source.printedCode) &&
    !printedCodeMatch
  ) {
    warnings.push("printed_code_differs");
  }

  if (
    fullDate(mint.released_at) &&
    fullDate(source.released?.date) &&
    !dateMatch
  ) {
    warnings.push("release_date_differs");
  }

  if (
    integer(mint.card_count) &&
    !countMatch
  ) {
    warnings.push("card_count_differs");
  }

  if (!fullDate(mint.released_at) || !fullDate(source.released?.date)) {
    warnings.push("release_date_incomplete");
  }

  if (!integer(mint.card_count, 1) || source.cardCount === 0) {
    warnings.push("card_count_incomplete");
  }

  const strong =
    nameMatch &&
    dateMatch &&
    countMatch &&
    warnings.length === 0;

  return {
    source,
    signals,
    warnings,
    strong,
    verificationStatus: "pending",
  };
}

function matchSets(mintSets: MintSet[], sourceSets: SourceSet[]) {
  const matches = mintSets.map((mint) => {
    const candidates = sourceSets
      .map((source) => evaluate(mint, source))
      .filter((value): value is Candidate => value !== null)
      .sort((a, b) => compare(a.source.id, b.source.id));

    const strongCandidates = candidates.filter(
      (candidate) => candidate.strong
    );

    const selected =
      candidates.length === 1 && strongCandidates.length === 1
        ? strongCandidates[0]
        : null;

    return {
      mint,
      status: selected
        ? "strong_candidate"
        : candidates.length > 0
          ? "needs_review"
          : "unmatched",
      selected,
      candidates,
      warnings: [] as string[],
      verificationStatus: "pending" as const,
    };
  });

  // Prevent one source release from being selected for
  // multiple MintRadar identities without further review.
  const claims = new Map<string, number>();

  for (const match of matches) {
    for (const candidate of match.candidates) {
      const id = candidate.source.id;
      claims.set(id, (claims.get(id) ?? 0) + 1);
    }
  }

  for (const match of matches) {
    if (
      match.selected &&
      (claims.get(match.selected.source.id) ?? 0) > 1
    ) {
      match.selected = null;
      match.status = "needs_review";
      match.warnings.push("source_identity_claimed_by_multiple_sets");
    }
  }

  return matches;
}

function selfTest() {
  const mint: MintSet = {
    id: "00000000-0000-4000-8000-000000000001",
    category: "Pokemon",
    data_source: "tcgdex",
    external_id: "test",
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
    cardCount: 100,
    released: { date: "2020-01-01" },
    linkCount: 2,
  };

  let passed = 0;

  function test(name: string, run: () => void) {
    run();
    passed++;
    console.log(`PASS ${name}`);
  }

  test("Exact metadata produces strong candidate", () => {
    assert.equal(evaluate(mint, source)?.strong, true);
  });

  test("Strong candidate remains pending", () => {
    assert.equal(
      evaluate(mint, source)?.verificationStatus,
      "pending"
    );
  });

  test("Different printed language rejected", () => {
    assert.equal(evaluate(mint, { ...source, language: "en" }), null);
  });

  test("Different catalog rejected", () => {
    assert.equal(evaluate(mint, { ...source, catalog: "english" }), null);
  });

  test("Different game rejected", () => {
    assert.equal(evaluate({ ...mint, category: "Magic" }, source), null);
  });

  test("Name mismatch withheld", () => {
    assert.equal(evaluate(mint, { ...source, name: "Other" })?.strong, false);
  });

  test("Count mismatch withheld", () => {
    assert.equal(evaluate(mint, { ...source, cardCount: 101 })?.strong, false);
  });

  test("Date mismatch withheld", () => {
    assert.equal(
      evaluate(mint, { ...source, released: { date: "2021-01-01" } })?.strong,
      false
    );
  });

  test("Partial date withheld", () => {
    assert.equal(
      evaluate(mint, { ...source, released: { date: "2020" } })?.strong,
      false
    );
  });

  test("Missing date withheld", () => {
    assert.equal(evaluate(mint, { ...source, released: undefined })?.strong, false);
  });

  test("Conflicting printed code withheld", () => {
    assert.equal(evaluate(mint, { ...source, printedCode: "T2" })?.strong, false);
  });

  test("Count and date alone cannot match", () => {
    assert.equal(
      evaluate(mint, {
        ...source,
        name: "Other",
        code: "X",
        printedCode: "X",
      }),
      null
    );
  });

  test("Code alone is not strong evidence", () => {
    assert.equal(
      evaluate(mint, {
        ...source,
        name: "Other",
        cardCount: 200,
        released: undefined,
      })?.strong,
      false
    );
  });

  test("Unique strong candidate selected", () => {
    assert.equal(matchSets([mint], [source])[0].status, "strong_candidate");
  });

  test("Multiple candidates withheld", () => {
    assert.equal(
      matchSets([mint], [
        source,
        { ...source, id: "japanese/other" },
      ])[0].status,
      "needs_review"
    );
  });

  test("Multiple MintRadar claims withheld", () => {
    const matches = matchSets(
      [
        mint,
        {
          ...mint,
          id: "00000000-0000-4000-8000-000000000002",
        },
      ],
      [source]
    );

    assert(matches.every((match) => match.selected === null));
  });

  test("No candidates remains unmatched", () => {
    assert.equal(matchSets([mint], [])[0].status, "unmatched");
  });

  test("Invalid calendar date rejected", () => {
    assert.equal(fullDate("2020-02-30"), false);
  });

  test("Unicode normalization works", () => {
    assert.equal(equal("Ｔ１", "T1"), true);
  });

  test("Blank values do not match", () => {
    assert.equal(equal("", ""), false);
  });

  console.log(`SELF-TEST PASSED: ${passed}/20`);
}

function readCommittedFile(relativePath: string): Buffer {
  return execFileSync(
    "git",
    [
      "-C",
      SOURCE,
      "show",
      `${EXPECTED_COMMIT}:${relativePath}`,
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

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 1 && args[0] === "--self-test") {
    selfTest();
    return;
  }

  assert.equal(args.length, 0, "Unexpected command arguments");

  const commit = execFileSync(
    "git",
    ["-C", SOURCE, "rev-parse", "HEAD"],
    { encoding: "utf8" }
  ).trim();

  assert.equal(commit, EXPECTED_COMMIT, "Source commit changed");

  const snapshot = await readFile(
    path.join(ROOT, "catalog-set-snapshot.csv")
  );

  assert.equal(
    sha256(snapshot),
    EXPECTED_SNAPSHOT,
    "Catalog snapshot changed"
  );

  const discoveryPath = path.join(
    ROOT,
    "discovery",
    `discovery-v1-${EXPECTED_DISCOVERY}.json`
  );

  const discoveryBytes = await readFile(discoveryPath);

  assert.equal(
    sha256(discoveryBytes),
    EXPECTED_DISCOVERY,
    "Discovery report changed"
  );

  const mintSets = recoverMintSets(
    JSON.parse(discoveryBytes.toString("utf8"))
  );

  const sourceSets: SourceSet[] = [];
  const sourceHashes: Record<string, string> = {};

  for (const config of CATALOGS) {
    const relativePath = `v1/sets/${config.catalog}.json`;

    const bytes = await readFile(
      path.join(SOURCE, relativePath)
    );

    const committed = readCommittedFile(relativePath);

    assert.equal(
      sha256(bytes),
      sha256(committed),
      `Working copy differs from source commit: ${relativePath}`
    );

    sourceHashes[relativePath] = sha256(bytes);

    sourceSets.push(
      ...validateSourceIndex(
        JSON.parse(bytes.toString("utf8")),
        config
      )
    );
  }

  assert.equal(sourceSets.length, 1050);

  assert.equal(
    new Set(sourceSets.map((source) => source.id)).size,
    sourceSets.length
  );

  const matches = matchSets(mintSets, sourceSets);

  const strong = matches.filter(
    (match) => match.status === "strong_candidate"
  );

  const review = matches.filter(
    (match) => match.status === "needs_review"
  );

  const unmatched = matches.filter(
    (match) => match.status === "unmatched"
  );

  const translationCandidates = strong.flatMap((match) => {
    if (!match.selected || match.mint.language === "EN") {
      return [];
    }

    return [
      {
        catalogSetId: match.mint.id,
        evidenceSetRevision: match.mint.metadata_revision,
        sourceSetId: match.selected.source.id,
        originalName: match.selected.source.name,
        proposedEnglishName: match.selected.source.englishName,
        verificationStatus: "pending",
        rightsCleared: false,
      },
    ];
  });

  const relationshipResearchTargets = strong.flatMap((match) => {
    if (!match.selected || match.selected.source.linkCount === 0) {
      return [];
    }

    return [
      {
        catalogSetId: match.mint.id,
        evidenceSetRevision: match.mint.metadata_revision,
        sourceSetId: match.selected.source.id,
        declaredLinkCount: match.selected.source.linkCount,
        verificationStatus: "pending",
      },
    ];
  });

  const languageSummary = CATALOGS.map((config) => {
    const rows = matches.filter(
      (match) => match.mint.language === config.language
    );

    return {
      language: config.language,
      total: rows.length,
      strongCandidates: rows.filter(
        (match) => match.status === "strong_candidate"
      ).length,
      needsReview: rows.filter(
        (match) => match.status === "needs_review"
      ).length,
      unmatched: rows.filter(
        (match) => match.status === "unmatched"
      ).length,
    };
  });

  const summary = {
    mintRadarSets: mintSets.length,
    cardCorpusSets: sourceSets.length,
    strongCandidates: strong.length,
    needsReview: review.length,
    unmatched: unmatched.length,
    translationCandidates: translationCandidates.length,
    relationshipResearchTargets: relationshipResearchTargets.length,
    verifiedIdentities: 0,
    verifiedTranslations: 0,
    verifiedRelationships: 0,
    databaseWrites: 0,
    paidProviderCalls: 0,
    languages: languageSummary,
  };

  assert.equal(
    strong.length + review.length + unmatched.length,
    mintSets.length
  );

  const report = {
    version: VERSION,
    provider: "cardcorpus",
    sourceRepository:
      "https://github.com/cardcorpus/pokemon-card-dataset",
    sourceCommit: commit,
    sourceHashes,
    snapshotSha256: EXPECTED_SNAPSHOT,
    discoverySha256: EXPECTED_DISCOVERY,
    attribution: {
      dataset: "CardCorpus Pokémon Card Dataset",
      declaredLicense: "CC BY 4.0",
      commercialUsageReviewed: false,
      thirdPartyRightsCleared: false,
    },
    summary,
    matches,
    translationCandidates,
    relationshipResearchTargets,
  };

  const contents = JSON.stringify(report, null, 2) + "\n";
  const hash = sha256(contents);

  await mkdir(OUTPUT, { recursive: true });

  const destination = path.join(
    OUTPUT,
    `cardcorpus-matching-v${VERSION}-${hash}.json`
  );

  try {
    await writeFile(destination, contents, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    assert.equal(
      sha256(await readFile(destination)),
      hash,
      "Existing report does not match expected content"
    );
  }

  console.log(
    JSON.stringify(
      {
        ...summary,
        sourceCommit: commit,
        reportSha256: hash,
        output: destination,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error("CARDCORPUS ADAPTER FAILED:", error);
  process.exitCode = 1;
});

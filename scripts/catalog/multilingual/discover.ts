
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import assert from "node:assert/strict";

const VERSION = 1;

const DEFAULT_INPUT =
  "research/multilingual/catalog-set-snapshot.csv";

const OUTPUT_ROOT =
  "research/multilingual/discovery";

const HEADERS = [
  "id",
  "category",
  "data_source",
  "external_id",
  "language",
  "name",
  "code",
  "card_count",
  "released_at",
  "series_id",
  "set_type",
  "metadata_revision",
] as const;

type CatalogSet = {
  id: string;
  category: string;
  data_source: string;
  external_id: string;
  language: string;
  name: string;
  code: string | null;
  card_count: number | null;
  released_at: string | null;
  series_id: string | null;
  set_type: string | null;
  metadata_revision: number;
};

type Candidate = {
  source: CatalogSet;
  target: CatalogSet;
  signals: string[];
  warnings: string[];
  verification_status: "pending";
  relationship_type: null;
};

type Anomaly = {
  type: string;
  setIds: string[];
  details: string;
};

function fail(message: string): never {
  throw new Error(message);
}

function normalize(value: string | null): string {
  return (value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ");
}

function digest(value: Buffer | string): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];

  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;

  function finishField() {
    row.push(field);
    field = "";
    closedQuote = false;
  }

  function finishRow() {
    finishField();
    if (row.some((value) => value !== "")) {
      rows.push(row);
    }
    row = [];
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else {
        field += ch;
      }

      continue;
    }

    if (closedQuote && ![",", "\n", "\r"].includes(ch)) {
      fail("Unexpected character after quoted CSV field");
    }

    if (ch === '"') {
      if (field !== "") {
        fail("Unexpected quote in CSV field");
      }
      quoted = true;
    } else if (ch === ",") {
      finishField();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i++;
      }
      finishRow();
    } else {
      field += ch;
    }
  }

  if (quoted) {
    fail("Unterminated quoted CSV field");
  }

  if (field !== "" || row.length || closedQuote) {
    finishRow();
  }

  return rows;
}

function nullable(value: string): string | null {
  return value === "" || value === "null"
    ? null
    : value;
}

function integer(
  value: string,
  label: string,
  minimum: number
): number {
  if (!/^\d+$/.test(value)) {
    fail(`Invalid ${label}: ${value}`);
  }

  const number = Number(value);

  if (!Number.isSafeInteger(number) || number < minimum) {
    fail(`Invalid ${label}: ${value}`);
  }

  return number;
}

function validDate(value: string | null): boolean {
  if (value === null) return true;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function parseSnapshot(
  input: string,
  expectedCount: number
): CatalogSet[] {
  const rows = parseCsv(input);
  const header = rows.shift();

  if (
    !header ||
    JSON.stringify(header) !== JSON.stringify(HEADERS)
  ) {
    fail("Unexpected catalog snapshot header");
  }

  if (rows.length !== expectedCount) {
    fail(
      `Incomplete snapshot: expected ${expectedCount}, ` +
      `received ${rows.length}`
    );
  }

  const seenIds = new Set<string>();
  const seenIdentities = new Set<string>();
  const sets: CatalogSet[] = [];

  for (const [index, row] of rows.entries()) {
    const line = index + 2;

    if (row.length !== HEADERS.length) {
      fail(`Incorrect column count in record ${line}`);
    }

    const [
      id,
      category,
      data_source,
      external_id,
      language,
      name,
      code,
      card_count,
      released_at,
      series_id,
      set_type,
      metadata_revision,
    ] = row;

    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)
    ) {
      fail(`Invalid UUID in record ${line}`);
    }

    if (
      ![category, data_source, external_id, name]
        .every((value) =>
          value.trim() !== "" && value !== "null"
        )
    ) {
      fail(`Missing required identity in record ${line}`);
    }

    if (!/^[A-Z]{2,3}(-[A-Z0-9]{2,8})*$/.test(language)) {
      fail(`Invalid language in record ${line}`);
    }

    const identity = JSON.stringify([
      data_source,
      language,
      external_id,
    ]);

    if (seenIds.has(id.toLowerCase())) {
      fail(`Duplicate UUID: ${id}`);
    }

    if (seenIdentities.has(identity)) {
      fail(`Duplicate provider identity: ${identity}`);
    }

    seenIds.add(id.toLowerCase());
    seenIdentities.add(identity);

    const releaseDate = nullable(released_at);

    if (!validDate(releaseDate)) {
      fail(`Invalid release date in record ${line}`);
    }

    sets.push({
      id,
      category,
      data_source,
      external_id,
      language,
      name,
      code: nullable(code),
      card_count:
        nullable(card_count) === null
          ? null
          : integer(card_count, "card count", 0),
      released_at: releaseDate,
      series_id: nullable(series_id),
      set_type: nullable(set_type),
      metadata_revision: integer(
        metadata_revision,
        "metadata revision",
        1
      ),
    });
  }

  return sets.sort((a, b) => compare(a.id, b.id));
}

function groupBy(
  sets: CatalogSet[],
  key: (set: CatalogSet) => string
): Map<string, CatalogSet[]> {
  const groups = new Map<string, CatalogSet[]>();

  for (const set of sets) {
    const groupKey = key(set);
    const group = groups.get(groupKey) ?? [];

    group.push(set);
    groups.set(groupKey, group);
  }

  return groups;
}

function detectAnomalies(
  sets: CatalogSet[]
): Anomaly[] {
  const anomalies: Anomaly[] = [];

  const nameGroups = groupBy(
    sets,
    (set) =>
      JSON.stringify([
        set.category,
        set.data_source,
        set.language,
        normalize(set.name),
      ])
  );

  for (const group of nameGroups.values()) {
    if (group.length < 2) continue;

    const distinctIds = new Set(
      group.map((set) => set.external_id)
    );

    if (distinctIds.size < 2) continue;

    anomalies.push({
      type: "duplicate_localized_set_name",
      setIds: group.map((set) => set.id),
      details:
        `${group.length} distinct set identifiers ` +
        `share the name "${group[0].name}"`,
    });
  }

  const metadataGroups = groupBy(
    sets.filter(
      (set) =>
        set.card_count !== null &&
        set.released_at !== null
    ),
    (set) =>
      JSON.stringify([
        set.category,
        set.data_source,
        set.language,
        normalize(set.name),
        set.card_count,
        set.released_at,
      ])
  );

  for (const group of metadataGroups.values()) {
    if (group.length < 2) continue;

    anomalies.push({
      type: "repeated_metadata_signature",
      setIds: group.map((set) => set.id),
      details:
        "Distinct sets share name, card count " +
        "and release date",
    });
  }

  const normalizedIdentityGroups = groupBy(
    sets,
    (set) =>
      JSON.stringify([
        set.category,
        set.data_source,
        set.language,
        normalize(set.external_id),
      ])
  );

  for (const group of normalizedIdentityGroups.values()) {
    if (group.length < 2) continue;

    anomalies.push({
      type: "normalized_identity_collision",
      setIds: group.map((set) => set.id),
      details:
        "Distinct provider identities collide " +
        "after normalization",
    });
  }

  for (const set of sets) {
    if (set.card_count === 0) {
      anomalies.push({
        type: "zero_card_count",
        setIds: [set.id],
        details: "Provider reports zero cards",
      });
    }

    if (set.released_at === null) {
      anomalies.push({
        type: "missing_release_date",
        setIds: [set.id],
        details: "Release date is unavailable",
      });
    }
  }

  return anomalies;
}

function generateCandidates(
  sets: CatalogSet[],
  anomalies: Anomaly[]
): Candidate[] {
  const candidates: Candidate[] = [];

  const flaggedIds = new Set(
    anomalies.flatMap((anomaly) => anomaly.setIds)
  );

  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      const a = sets[i];
      const b = sets[j];

      if (
        a.category !== b.category ||
        a.language === b.language
      ) {
        continue;
      }

      // Prefer non-English -> English.
      // Otherwise use stable UUID ordering.
      const [source, target] =
        a.language === "EN" ? [b, a] : [a, b];

      const signals: string[] = [];
      const warnings: string[] = [];

      if (
        source.data_source === target.data_source &&
        normalize(source.external_id) ===
          normalize(target.external_id)
      ) {
        signals.push("shared_provider_set_id");
      }

      if (
        normalize(source.code) !== "" &&
        normalize(source.code) === normalize(target.code)
      ) {
        signals.push("matching_set_code");
      }

      if (
        normalize(source.name) !== "" &&
        normalize(source.name) === normalize(target.name)
      ) {
        signals.push("matching_set_name");
      }

      // Counts and dates alone cannot establish
      // a candidate relationship.
      if (!signals.length) continue;

      if (
        source.card_count !== null &&
        target.card_count !== null
      ) {
        if (source.card_count === target.card_count) {
          signals.push("matching_card_count");
        } else {
          warnings.push("different_card_counts");
        }
      } else {
        warnings.push("missing_card_count");
      }

      if (source.released_at && target.released_at) {
        if (source.released_at === target.released_at) {
          signals.push("matching_release_date");
        } else {
          warnings.push("different_release_dates");
        }
      } else {
        warnings.push("missing_release_date");
      }

      if (source.data_source !== target.data_source) {
        warnings.push("different_providers");
      }

      if (
        flaggedIds.has(source.id) ||
        flaggedIds.has(target.id)
      ) {
        warnings.push("metadata_anomaly_present");
      }

      candidates.push({
        source,
        target,
        signals,
        warnings,
        verification_status: "pending",
        relationship_type: null,
      });
    }
  }

  return candidates;
}

function discover(
  sets: CatalogSet[],
  snapshotSha256: string
) {
  const anomalies = detectAnomalies(sets);
  const candidates = generateCandidates(sets, anomalies);

  const matchedIds = new Set(
    candidates.flatMap((candidate) => [
      candidate.source.id,
      candidate.target.id,
    ])
  );

  const unmatchedSets = sets.filter(
    (set) => !matchedIds.has(set.id)
  );

  const languageCounts: Record<string, number> = {};
  const categoryCounts: Record<string, number> = {};
  const pairCounts: Record<string, number> = {};

  for (const set of sets) {
    languageCounts[set.language] =
      (languageCounts[set.language] ?? 0) + 1;

    categoryCounts[set.category] =
      (categoryCounts[set.category] ?? 0) + 1;
  }

  for (const candidate of candidates) {
    const pair = [
      candidate.source.language,
      candidate.target.language,
    ].sort(compare).join(" / ");

    pairCounts[pair] = (pairCounts[pair] ?? 0) + 1;
  }

  return {
    version: VERSION,
    snapshotSha256,

    summary: {
      totalSets: sets.length,
      candidateRelationships: candidates.length,
      setsWithCandidates: matchedIds.size,
      setsWithoutCandidates: unmatchedSets.length,
      anomalyGroups: anomalies.length,
      candidatesWithMetadataWarnings:
        candidates.filter((candidate) =>
          candidate.warnings.includes(
            "metadata_anomaly_present"
          )
        ).length,
      verifiedRelationships: 0,
      verifiedTranslations: 0,
      languageCounts,
      categoryCounts,
      pairCounts,
      noDatabaseCalls: true,
      noDatabaseWrites: true,
      noProviderCalls: true,
      noAutomaticApprovals: true,
    },

    candidates,
    anomalies,
    unmatchedSets,
  };
}

function selfTest(): void {
  const fixture: CatalogSet = {
    id: "00000000-0000-4000-8000-000000000001",
    category: "Pokemon",
    data_source: "fixture",
    external_id: "neo1",
    language: "JP",
    name: "Fixture Japanese Set",
    code: "neo1",
    card_count: 96,
    released_at: "2000-01-01",
    series_id: "neo",
    set_type: null,
    metadata_revision: 1,
  };

  const english: CatalogSet = {
    ...fixture,
    id: "00000000-0000-4000-8000-000000000002",
    language: "EN",
    name: "Fixture English Set",
    card_count: 111,
    released_at: "2000-12-01",
  };

  const duplicateName: CatalogSet = {
    ...fixture,
    id: "00000000-0000-4000-8000-000000000003",
    external_id: "different-id",
    code: "different-code",
  };

  const otherGame: CatalogSet = {
    ...english,
    id: "00000000-0000-4000-8000-000000000004",
    category: "One Piece",
  };

  const fixtures = [
    fixture,
    english,
    duplicateName,
    otherGame,
  ];

  const result = discover(fixtures, digest("fixture"));

  let passed = 0;

  function check(condition: unknown, label: string) {
    assert.ok(condition, label);
    passed++;
    console.log(`PASS: ${label}`);
  }

  check(
    result.candidates.length === 1,
    "Candidate isolation across categories and languages"
  );

  check(
    result.candidates[0].source.language === "JP",
    "Stable non-English to English direction"
  );

  check(
    result.candidates[0].signals.includes(
      "shared_provider_set_id"
    ),
    "Shared provider identity discovered"
  );

  check(
    result.candidates[0].warnings.includes(
      "different_card_counts"
    ),
    "Regional card count differences preserved"
  );

  check(
    result.candidates[0].warnings.includes(
      "different_release_dates"
    ),
    "Regional release date differences preserved"
  );

  check(
    result.candidates[0].verification_status === "pending",
    "Candidate never automatically verified"
  );

  check(
    result.candidates[0].relationship_type === null,
    "Relationship type is not inferred"
  );

  check(
    result.anomalies.some(
      (item) =>
        item.type === "duplicate_localized_set_name"
    ),
    "Duplicate localized name detected"
  );

  check(
    result.anomalies.some(
      (item) =>
        item.type === "repeated_metadata_signature"
    ),
    "Repeated metadata signature detected"
  );

  check(
    result.candidates[0].warnings.includes(
      "metadata_anomaly_present"
    ),
    "Anomaly propagated to candidate"
  );

  check(
    result.unmatchedSets.length === 2,
    "Unmatched sets retained"
  );

  check(
    parseCsv('a,b\n"x,y","quoted ""name"""')[1][0]
      === "x,y",
    "Quoted CSV commas supported"
  );

  check(
    parseCsv('a,b\n"x,y","quoted ""name"""')[1][1]
      === 'quoted "name"',
    "Escaped CSV quotes supported"
  );

  check(
    parseCsv("a,b\r\nc,d\r\n").length === 2,
    "CRLF and trailing newline supported"
  );

  assert.throws(() => parseCsv('a,"unterminated'));
  passed++;
  console.log("PASS: Malformed CSV rejected");

  assert.throws(() =>
    parseSnapshot(HEADERS.join(","), 603)
  );
  passed++;
  console.log("PASS: Incomplete snapshot rejected");

  const csvRow = HEADERS.map((key) => {
    const value = fixture[key];
    return value === null ? "null" : String(value);
  }).join(",");

  const csv = `${HEADERS.join(",")}\n${csvRow}`;

  check(
    parseSnapshot(csv, 1)[0].id === fixture.id,
    "Exact UUID preserved"
  );

  check(
    parseSnapshot(csv, 1)[0].metadata_revision === 1,
    "Metadata revision preserved"
  );

  assert.throws(() =>
    parseSnapshot(`${csv}\n${csvRow}`, 2)
  );
  passed++;
  console.log("PASS: Duplicate UUID rejected");

  assert.throws(() =>
    parseSnapshot(
      csv.replace(/,1$/, ",0"),
      1
    )
  );
  passed++;
  console.log("PASS: Invalid metadata revision rejected");

  console.log(`\nSELF-TEST PASSED: ${passed}/${passed}`);
  console.log(
    "Zero database calls. Zero provider calls. Zero approvals."
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 1 && args[0] === "--self-test") {
    selfTest();
    return;
  }

  if (
    args.some(
      (arg) =>
        !arg.startsWith("--input=") &&
        !arg.startsWith("--expected-count=")
    )
  ) {
    fail("Unknown command-line argument");
  }

  const inputArgs = args.filter(
    (arg) => arg.startsWith("--input=")
  );

  const countArgs = args.filter(
    (arg) => arg.startsWith("--expected-count=")
  );

  if (inputArgs.length > 1 || countArgs.length !== 1) {
    fail(
      "Usage: --self-test | " +
      "--expected-count=603 [--input=FILE]"
    );
  }

  const input = path.resolve(
    inputArgs[0]?.slice("--input=".length) ??
    DEFAULT_INPUT
  );

  const expectedCount = integer(
    countArgs[0].slice("--expected-count=".length),
    "expected set count",
    1
  );

  const bytes = await readFile(input);
  const snapshotSha256 = digest(bytes);

  const sets = parseSnapshot(
    bytes.toString("utf8"),
    expectedCount
  );

  const report = discover(sets, snapshotSha256);

  const reportText =
    JSON.stringify(report, null, 2) + "\n";

  const reportSha256 = digest(reportText);

  const outputRoot = path.resolve(OUTPUT_ROOT);

  await mkdir(outputRoot, { recursive: true });

  const output = path.join(
    outputRoot,
    `discovery-v${VERSION}-${reportSha256}.json`
  );

  try {
    await writeFile(output, reportText, {
      flag: "wx",
    });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "EEXIST"
    ) {
      throw error;
    }

    const existing = await readFile(output);

    if (digest(existing) !== reportSha256) {
      fail("Existing discovery report integrity mismatch");
    }
  }

  console.log(
    "MintRadar — MULTILINGUAL SET DISCOVERY"
  );

  console.log(
    JSON.stringify(
      {
        ...report.summary,
        snapshotSha256,
        reportSha256,
        output,
      },
      null,
      2
    )
  );

  console.log(
    "\nDiscovery only. All relationships remain pending."
  );
}

void main().catch((error: unknown) => {
  console.error(
    "Multilingual discovery failed:",
    error instanceof Error
      ? error.message
      : String(error)
  );

  process.exitCode = 1;
});

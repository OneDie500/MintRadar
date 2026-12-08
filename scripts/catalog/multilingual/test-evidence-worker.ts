
import assert from "node:assert/strict";

import {
  authorizeCatalogSource,
  evaluateCatalogSourceAuthorization,
  getCatalogSourceAuthorization,
  listCatalogSourceAuthorizations,
  isCatalogSourceUrlAllowed,
} from "../../../lib/catalog/multilingual/source-policy";

import {
  normalizeCatalogSetName,
  normalizeCatalogIdentityClaims,
  isExactCatalogDate,
  compareCatalogIdentity,
  hashCatalogSourceContent,
  buildCatalogIdentityEvidence,
} from "../../../lib/catalog/multilingual/evidence";

import {
  getControlledSourceRequest,
  runControlledEvidenceWorker,
  validateAndRebuildEvidence,
} from "../../../lib/catalog/multilingual/worker";

import type {
  CatalogSourceAuthorization,
  CatalogIdentityClaims,
} from "../../../lib/catalog/multilingual/types";

type Test = {
  name: string;
  run: () => void | Promise<void>;
};

const tests: Test[] = [];

function test(
  name: string,
  run: Test["run"]
): void {
  tests.push({ name, run });
}

const request = getControlledSourceRequest();
const expected = request.sourceSet;

const fixturePolicy: CatalogSourceAuthorization = {
  sourceId: "synthetic-test-source",
  provider: "synthetic-test-source",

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
    "https://example.invalid",
  ],

  upstreamSources: [],

  provenanceReviewed: true,
};

const matchingClaims: CatalogIdentityClaims = {
  originalName: expected.originalName,
  language: "JP",
  releasedAt: "2000-02-04",
  cardCount: 96,
  printedCode: null,
};

const fixtureBytes = new TextEncoder().encode(
  JSON.stringify(matchingClaims)
);

const fixtureHash =
  hashCatalogSourceContent(fixtureBytes);

const retrievedAt =
  new Date().toISOString();

function makeEvidence() {
  return buildCatalogIdentityEvidence({
    authorization: fixturePolicy,
    expected,
    observed: matchingClaims,
    sourceUrl:
      "https://example.invalid/neo1",
    retrievedAt,
    contentSha256: fixtureHash,
    comparisonOptions: {
      cardCountSemanticsConfirmed: true,
      comparablePrintedCode: null,
    },
  });
}

function assertRejected(
  changes: Partial<CatalogSourceAuthorization>,
  expectedCode: string
): void {
  const result =
    evaluateCatalogSourceAuthorization(
      {
        ...fixturePolicy,
        ...changes,
      },
      request
    );

  assert.equal(result.ok, false);

  if (!result.ok) {
    assert.equal(
      result.code,
      expectedCode
    );
  }
}

/* ----------------------------------------
 * SOURCE AUTHORIZATION
 * ------------------------------------- */

test("01 — All registered sources disabled", () => {
  const sources =
    listCatalogSourceAuthorizations();

  assert.ok(sources.length > 0);

  for (const source of sources) {
    assert.equal(source.enabled, false);
    assert.equal(
      source.licensingStatus,
      "unverified"
    );
  }
});

test("02 — Unknown source rejected", () => {
  assert.deepEqual(
    authorizeCatalogSource(
      "unknown-source",
      request
    ),
    {
      ok: false,
      code: "SOURCE_NOT_CONFIGURED",
    }
  );
});

test("03 — Disabled source rejected", () => {
  assertRejected(
    { enabled: false },
    "SOURCE_DISABLED"
  );
});

test("04 — Unverified licensing rejected", () => {
  assertRejected(
    { licensingStatus: "unverified" },
    "LICENSING_NOT_VERIFIED"
  );
});

test("05 — Prohibited licensing rejected", () => {
  assertRejected(
    { licensingStatus: "prohibited" },
    "LICENSING_NOT_VERIFIED"
  );
});

test("06 — Missing licensing review rejected", () => {
  assertRejected(
    { licensingReviewedAt: null },
    "LICENSING_NOT_VERIFIED"
  );
});

test("07 — Future licensing review rejected", () => {
  assertRejected(
    {
      licensingReviewedAt:
        "2999-01-01T00:00:00.000Z",
    },
    "LICENSING_NOT_VERIFIED"
  );
});

test("08 — Missing authorization reference rejected", () => {
  assertRejected(
    { authorizationReference: null },
    "AUTHORIZATION_REFERENCE_MISSING"
  );
});

test("09 — Unauthorized automation rejected", () => {
  assertRejected(
    { automatedAccessAllowed: false },
    "AUTOMATED_ACCESS_NOT_ALLOWED"
  );
});

test("10 — Unauthorized commercial research rejected", () => {
  assertRejected(
    { commercialResearchAllowed: false },
    "COMMERCIAL_RESEARCH_NOT_ALLOWED"
  );
});

test("11 — Prohibited evidence retention rejected", () => {
  assertRejected(
    {
      normalizedEvidenceRetention: {
        mode: "prohibited",
      },
    },
    "EVIDENCE_RETENTION_NOT_ALLOWED"
  );
});

test("12 — Temporary evidence retention rejected", () => {
  assertRejected(
    {
      normalizedEvidenceRetention: {
        mode: "temporary",
        retentionSeconds: 3600,
      },
    },
    "EVIDENCE_RETENTION_NOT_ALLOWED"
  );
});

test("13 — Unreviewed provenance rejected", () => {
  assertRejected(
    { provenanceReviewed: false },
    "PROVENANCE_NOT_REVIEWED"
  );
});

test("14 — Original provider overlap rejected", () => {
  assertRejected(
    { provider: "TCGdex" },
    "SOURCE_NOT_INDEPENDENT"
  );
});

test("15 — Upstream CardCorpus overlap rejected", () => {
  assertRejected(
    { upstreamSources: ["CardCorpus"] },
    "SOURCE_NOT_INDEPENDENT"
  );
});

test("16 — Normalized provider overlap rejected", () => {
  assertRejected(
    { upstreamSources: ["TCG-DEX"] },
    "SOURCE_NOT_INDEPENDENT"
  );
});

test("17 — Unsupported language rejected", () => {
  assertRejected(
    { supportedLanguages: ["EN"] },
    "LANGUAGE_NOT_SUPPORTED"
  );
});

test("18 — Unsupported candidate kind rejected", () => {
  assertRejected(
    {
      supportedCandidateKinds: [
        "translation",
      ],
    },
    "CANDIDATE_KIND_NOT_SUPPORTED"
  );
});

test("19 — Insecure source origin rejected", () => {
  assertRejected(
    {
      allowedOrigins: [
        "http://example.invalid",
      ],
    },
    "INVALID_SOURCE_ORIGIN"
  );
});

test("20 — Synthetic authorized fixture accepted", () => {
  const result =
    evaluateCatalogSourceAuthorization(
      fixturePolicy,
      request
    );

  assert.equal(result.ok, true);
});

test("21 — Registry policy cannot be mutated through returned copy", () => {
  const policy =
    getCatalogSourceAuthorization(
      "pokemon-japan-official"
    );

  assert.ok(policy);

  policy.enabled = true;

  const original =
    getCatalogSourceAuthorization(
      "pokemon-japan-official"
    );

  assert.equal(original?.enabled, false);
});

/* ----------------------------------------
 * SOURCE URL VALIDATION
 * ------------------------------------- */

test("22 — Approved HTTPS origin accepted", () => {
  assert.equal(
    isCatalogSourceUrlAllowed(
      fixturePolicy,
      "https://example.invalid/neo1"
    ),
    true
  );
});

test("23 — Foreign origin rejected", () => {
  assert.equal(
    isCatalogSourceUrlAllowed(
      fixturePolicy,
      "https://other.invalid/neo1"
    ),
    false
  );
});

test("24 — Deceptive hostname rejected", () => {
  assert.equal(
    isCatalogSourceUrlAllowed(
      fixturePolicy,
      "https://example.invalid.other.invalid"
    ),
    false
  );
});

test("25 — URL credentials rejected", () => {
  assert.equal(
    isCatalogSourceUrlAllowed(
      fixturePolicy,
      "https://user:pass@example.invalid"
    ),
    false
  );
});

test("26 — HTTP URL rejected", () => {
  assert.equal(
    isCatalogSourceUrlAllowed(
      fixturePolicy,
      "http://example.invalid"
    ),
    false
  );
});

/* ----------------------------------------
 * IDENTITY NORMALIZATION
 * ------------------------------------- */

test("27 — Unicode and whitespace normalized", () => {
  assert.equal(
    normalizeCatalogSetName(
      "  Ｎｅｏ   Genesis  "
    ),
    "neo genesis"
  );
});

test("28 — Japanese script preserved", () => {
  assert.equal(
    normalizeCatalogSetName(
      expected.originalName
    ),
    expected.originalName.normalize("NFKC")
  );
});

test("29 — Meaningful punctuation preserved", () => {
  assert.notEqual(
    normalizeCatalogSetName("Neo-Genesis"),
    normalizeCatalogSetName("Neo Genesis")
  );
});

test("30 — Exact release date accepted", () => {
  assert.equal(
    isExactCatalogDate("2000-02-04"),
    true
  );
});

test("31 — Partial release date rejected", () => {
  assert.equal(
    isExactCatalogDate("2000-02"),
    false
  );
});

test("32 — Invalid calendar date rejected", () => {
  assert.equal(
    isExactCatalogDate("2000-02-30"),
    false
  );
});

test("33 — Valid leap date accepted", () => {
  assert.equal(
    isExactCatalogDate("2000-02-29"),
    true
  );
});

test("34 — Invalid card count rejected", () => {
  assert.throws(() =>
    normalizeCatalogIdentityClaims({
      cardCount: -1,
    })
  );
});

test("35 — Fractional card count rejected", () => {
  assert.throws(() =>
    normalizeCatalogIdentityClaims({
      cardCount: 96.5,
    })
  );
});

test("36 — Unsupported language rejected", () => {
  assert.throws(() =>
    normalizeCatalogIdentityClaims({
      language: "unknown",
    })
  );
});

/* ----------------------------------------
 * IDENTITY COMPARISON
 * ------------------------------------- */

test("37 — Comparable exact metadata agrees", () => {
  const comparison =
    compareCatalogIdentity(
      expected,
      matchingClaims,
      {
        cardCountSemanticsConfirmed: true,
      }
    );

  assert.equal(
    comparison.factualAgreement,
    true
  );

  assert.equal(
    comparison.blockers.length,
    0
  );

  assert.equal(
    comparison.independentlyVerified,
    false
  );

  assert.equal(
    comparison.rightsCleared,
    false
  );

  assert.equal(
    comparison.publicationEligible,
    false
  );
});

test("38 — Unconfirmed count semantics prevent agreement", () => {
  const comparison =
    compareCatalogIdentity(
      expected,
      matchingClaims
    );

  assert.equal(
    comparison.cardCount,
    "unavailable"
  );

  assert.equal(
    comparison.factualAgreement,
    false
  );
});

test("39 — Regional language conflict detected", () => {
  const comparison =
    compareCatalogIdentity(
      expected,
      {
        ...matchingClaims,
        language: "EN",
      },
      {
        cardCountSemanticsConfirmed: true,
      }
    );

  assert.equal(
    comparison.language,
    "conflict"
  );

  assert.equal(
    comparison.factualAgreement,
    false
  );
});

test("40 — Release date conflict detected", () => {
  const comparison =
    compareCatalogIdentity(
      expected,
      {
        ...matchingClaims,
        releasedAt: "2000-02-05",
      }
    );

  assert.ok(
    comparison.blockers.includes(
      "releaseDate_conflict"
    )
  );
});

test("41 — Comparable checklist conflict detected", () => {
  const comparison =
    compareCatalogIdentity(
      expected,
      {
        ...matchingClaims,
        cardCount: 95,
      },
      {
        cardCountSemanticsConfirmed: true,
      }
    );

  assert.equal(
    comparison.cardCount,
    "conflict"
  );
});

test("42 — Provider ID not treated as printed code", () => {
  const comparison =
    compareCatalogIdentity(
      expected,
      {
        ...matchingClaims,
        printedCode: "neo1",
      }
    );

  assert.equal(
    comparison.printedCode,
    "unavailable"
  );
});

test("43 — Missing name prevents factual agreement", () => {
  const comparison =
    compareCatalogIdentity(
      expected,
      {
        ...matchingClaims,
        originalName: null,
      },
      {
        cardCountSemanticsConfirmed: true,
      }
    );

  assert.equal(
    comparison.factualAgreement,
    false
  );
});

/* ----------------------------------------
 * EVIDENCE CONSTRUCTION
 * ------------------------------------- */

test("44 — SHA256 hashes actual fixture bytes", () => {
  assert.match(
    fixtureHash,
    /^[0-9a-f]{64}$/
  );

  assert.notEqual(
    fixtureHash,
    hashCatalogSourceContent(
      new TextEncoder().encode(
        "different fixture content"
      )
    )
  );
});

test("45 — Empty response rejected", () => {
  assert.throws(() =>
    hashCatalogSourceContent(
      new Uint8Array(0)
    )
  );
});

test("46 — Oversized response rejected", () => {
  assert.throws(() =>
    hashCatalogSourceContent(
      new Uint8Array(
        2 * 1024 * 1024 + 1
      )
    )
  );
});

test("47 — Evidence preserves pending approval flags", () => {
  const evidence = makeEvidence();

  assert.equal(
    evidence.rightsCleared,
    false
  );

  assert.equal(
    evidence.independentlyVerified,
    false
  );

  assert.equal(
    evidence.contentSha256,
    fixtureHash
  );

  assert.equal(
    evidence.claims.catalogSetId,
    expected.id
  );
});

test("48 — Disabled source cannot construct evidence", () => {
  assert.throws(() =>
    buildCatalogIdentityEvidence({
      authorization: {
        ...fixturePolicy,
        enabled: false,
      },
      expected,
      observed: matchingClaims,
      sourceUrl:
        "https://example.invalid/neo1",
      retrievedAt,
      contentSha256: fixtureHash,
    })
  );
});

test("49 — Empty evidence claims rejected", () => {
  assert.throws(() =>
    buildCatalogIdentityEvidence({
      authorization: fixturePolicy,
      expected,
      observed: {},
      sourceUrl:
        "https://example.invalid/neo1",
      retrievedAt,
      contentSha256: fixtureHash,
    })
  );
});

test("50 — Worker rebuilds evidence without trusting extra claims", () => {
  const evidence = makeEvidence();

  evidence.claims.untrustedExtra =
    "SHOULD_NOT_SURVIVE";

  const rebuilt =
    validateAndRebuildEvidence(
      [evidence],
      fixturePolicy,
      retrievedAt
    );

  assert.equal(rebuilt.length, 1);

  assert.equal(
    rebuilt[0].claims.untrustedExtra,
    undefined
  );

  assert.equal(
    rebuilt[0].rightsCleared,
    false
  );

  assert.equal(
    rebuilt[0].independentlyVerified,
    false
  );
});

test("51 — Worker rejects forged approval flags", () => {
  const evidence = makeEvidence();

  const forged = {
    ...evidence,
    independentlyVerified: true,
  } as unknown as typeof evidence;

  assert.throws(() =>
    validateAndRebuildEvidence(
      [forged],
      fixturePolicy,
      retrievedAt
    )
  );
});

test("52 — Worker rejects wrong catalog identity", () => {
  const evidence = makeEvidence();

  evidence.claims.catalogSetId =
    "wrong-catalog-set";

  assert.throws(() =>
    validateAndRebuildEvidence(
      [evidence],
      fixturePolicy,
      retrievedAt
    )
  );
});

/* ----------------------------------------
 * OFFLINE WORKER SAFETY
 * ------------------------------------- */

test("53 — Disabled sources cannot execute worker", async () => {
  for (const source of
    listCatalogSourceAuthorizations()
  ) {
    const result =
      await runControlledEvidenceWorker({
        sourceId: source.sourceId,
        dryRun: false,
      });

    assert.equal(result.ok, false);

    assert.equal(
      result.status,
      "not_authorized"
    );

    assert.equal(
      result.errorCode,
      "SOURCE_DISABLED"
    );

    assert.equal(result.providerCalls, 0);
    assert.equal(result.evidenceRecords, 0);
  }
});

test("54 — Unknown source cannot execute worker", async () => {
  const result =
    await runControlledEvidenceWorker({
      sourceId: "synthetic-test-source",
      dryRun: false,
    });

  assert.equal(result.ok, false);

  assert.equal(
    result.errorCode,
    "SOURCE_NOT_CONFIGURED"
  );

  assert.equal(result.providerCalls, 0);
  assert.equal(result.evidenceRecords, 0);
});

/* ----------------------------------------
 * TEST RUNNER
 * ------------------------------------- */

async function main(): Promise<void> {
  let passed = 0;
  let failed = 0;
  let fetchAttempts = 0;

  const originalFetch = globalThis.fetch;

  // Fail closed if any test attempts networking.
  globalThis.fetch = async () => {
    fetchAttempts += 1;

    throw new Error(
      "NETWORK_ACCESS_FORBIDDEN_IN_OFFLINE_TEST"
    );
  };

  try {
    console.log(
      "\nMintRadar — Offline Evidence Worker Tests\n"
    );

    for (const entry of tests) {
      try {
        await entry.run();

        passed += 1;

        console.log(
          `PASS ${entry.name}`
        );
      } catch (error) {
        failed += 1;

        console.error(
          `FAIL ${entry.name}`
        );

        console.error(error);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  const summary = {
    totalTests: tests.length,
    passed,
    failed,
    fetchAttempts,
    syntheticFixturesOnly: true,
    automaticApprovals: 0,
    publicationWrites: 0,
  };

  console.log(
    "\n" +
      JSON.stringify(
        summary,
        null,
        2
      )
  );

  if (
    failed > 0 ||
    fetchAttempts > 0
  ) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

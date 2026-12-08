
/**
 * MintRadar — Synthetic Worker Integration Tests
 *
 * Exercises the shared worker orchestration
 * using internally constructed synthetic dependencies.
 *
 * No production database operations.
 * No external provider requests.
 * No automatic approvals or publication.
 */

import assert from "node:assert/strict";

import {
  runSyntheticEvidenceWorker,
  runControlledEvidenceWorker,
  getControlledSourceRequest,
} from "../../../lib/catalog/multilingual/worker";

import type {
  SyntheticWorkerScenario,
} from "../../../lib/catalog/multilingual/worker";

import type {
  CatalogWorkerResult,
  CatalogJobOutcome,
} from "../../../lib/catalog/multilingual/types";

type ExpectedScenario = {
  scenario: SyntheticWorkerScenario;

  status: CatalogWorkerResult["status"];

  errorCode?: string;

  outcome?: CatalogJobOutcome;

  claims: number;

  providerExecutions: number;

  adapterInvocations: number;

  normalizations: number;

  completions: number;

  evidenceRecords: number;
};

const scenarios: ExpectedScenario[] = [
  {
    scenario: "success",
    status: "completed",
    outcome: "evidence_collected",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 1,
    completions: 1,
    evidenceRecords: 1,
  },
  {
    scenario: "source_disabled",
    status: "not_authorized",
    errorCode: "SOURCE_DISABLED",
    claims: 0,
    providerExecutions: 0,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 0,
    evidenceRecords: 0,
  },
  {
    scenario: "policy_denied",
    status: "not_authorized",
    errorCode: "PROVIDER_POLICY_NOT_AUTHORIZED",
    claims: 0,
    providerExecutions: 0,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 0,
    evidenceRecords: 0,
  },
  {
    scenario: "no_job",
    status: "not_claimed",
    claims: 1,
    providerExecutions: 0,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 0,
    evidenceRecords: 0,
  },
  {
    scenario: "claim_uncertain",
    status: "database_outcome_uncertain",
    errorCode: "CLAIM_OUTCOME_UNCERTAIN",
    claims: 1,
    providerExecutions: 0,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 0,
    evidenceRecords: 0,
  },
  {
    scenario: "wrong_identity",
    status: "database_outcome_uncertain",
    errorCode: "CLAIMED_IDENTITY_MISMATCH",
    claims: 1,
    providerExecutions: 0,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 0,
    evidenceRecords: 0,
  },
  {
    scenario: "expired_lease",
    status: "database_outcome_uncertain",
    errorCode: "CLAIMED_IDENTITY_MISMATCH",
    claims: 1,
    providerExecutions: 0,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 0,
    evidenceRecords: 0,
  },
  {
    scenario: "invalid_lease_timestamp",
    status: "database_outcome_uncertain",
    errorCode: "CLAIMED_IDENTITY_MISMATCH",
    claims: 1,
    providerExecutions: 0,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 0,
    evidenceRecords: 0,
  },
  {
    scenario: "short_lease",
    status: "completed",
    errorCode: "JOB_LEASE_TOO_SHORT",
    outcome: "retry",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "authorization_changed",
    status: "completed",
    errorCode: "SOURCE_AUTHORIZATION_CHANGED",
    outcome: "blocked",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "authorization_changed_after_provider",
    status: "completed",
    errorCode: "SOURCE_AUTHORIZATION_CHANGED",
    outcome: "blocked",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "policy_changed",
    status: "completed",
    errorCode: "SOURCE_AUTHORIZATION_CHANGED",
    outcome: "blocked",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "provider_retryable_failure",
    status: "completed",
    errorCode: "PROVIDER_TIMEOUT",
    outcome: "retry",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "provider_permanent_failure",
    status: "completed",
    errorCode: "INVALID_PROVIDER_RESPONSE",
    outcome: "needs_review",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "provider_authorization_failure",
    status: "completed",
    errorCode: "REQUEST_NOT_AUTHORIZED",
    outcome: "blocked",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "provider_exception",
    status: "completed",
    errorCode: "PROVIDER_EXECUTION_FAILED",
    outcome: "retry",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 0,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "cached_response",
    status: "completed",
    errorCode: "UNEXPECTED_PROVIDER_RESULT",
    outcome: "needs_review",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "cache_stored",
    status: "completed",
    errorCode: "UNEXPECTED_PROVIDER_RESULT",
    outcome: "needs_review",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "duplicate_adapter_invocation",
    status: "completed",
    errorCode: "MULTIPLE_ADAPTER_INVOCATIONS",
    outcome: "needs_review",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 0,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "invalid_evidence",
    status: "completed",
    errorCode: "EVIDENCE_NORMALIZATION_FAILED",
    outcome: "needs_review",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 1,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "forged_approval",
    status: "completed",
    errorCode: "EVIDENCE_NORMALIZATION_FAILED",
    outcome: "needs_review",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 1,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "lease_expired_after_provider",
    status: "database_outcome_uncertain",
    errorCode: "JOB_LEASE_NO_LONGER_VALID",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 1,
    completions: 0,
    evidenceRecords: 0,
  },
  {
    scenario: "completion_rejected",
    status: "completion_rejected",
    errorCode: "LEASE_NOT_OWNED",
    outcome: "evidence_collected",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 1,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "completion_uncertain",
    status: "database_outcome_uncertain",
    errorCode: "COMPLETION_OUTCOME_UNCERTAIN",
    outcome: "evidence_collected",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 1,
    completions: 1,
    evidenceRecords: 0,
  },
  {
    scenario: "invalid_completion",
    status: "database_outcome_uncertain",
    errorCode: "COMPLETION_OUTCOME_UNCERTAIN",
    outcome: "evidence_collected",
    claims: 1,
    providerExecutions: 1,
    adapterInvocations: 1,
    normalizations: 1,
    completions: 1,
    evidenceRecords: 0,
  },
];

async function testScenario(
  expected: ExpectedScenario
): Promise<void> {
  const report =
    await runSyntheticEvidenceWorker(
      expected.scenario
    );

  const result = report.result;

  const counters = report.counters;

  const controlled =
    getControlledSourceRequest();

  assert.equal(
    report.syntheticOnly,
    true
  );

  assert.equal(
    report.scenario,
    expected.scenario
  );

  assert.equal(
    report.realProviderCalls,
    0
  );

  assert.equal(
    report.databaseWrites,
    0
  );

  assert.equal(
    result.candidateId,
    controlled.candidateId
  );

  assert.equal(
    result.status,
    expected.status
  );

  assert.equal(
    result.errorCode,
    expected.errorCode
  );

  assert.equal(
    result.ok,
    expected.scenario === "success"
  );

  assert.equal(
    result.evidenceRecords,
    expected.evidenceRecords
  );

  assert.equal(
    result.identityVerified,
    false
  );

  assert.equal(
    result.rightsCleared,
    false
  );

  assert.equal(
    result.publicationEligible,
    false
  );

  assert.equal(
    counters.claims,
    expected.claims
  );

  assert.equal(
    counters.providerExecutions,
    expected.providerExecutions
  );

  assert.equal(
    counters.adapterInvocations,
    expected.adapterInvocations
  );

  assert.equal(
    result.providerCalls,
    expected.adapterInvocations
  );

  assert.equal(
    counters.normalizations,
    expected.normalizations
  );

  assert.equal(
    counters.completions,
    expected.completions
  );

  assert.equal(
    report.completionInputs.length,
    expected.completions
  );

  // No automatic retries or repeated
  // completion submissions.
  assert.ok(counters.claims <= 1);

  assert.ok(
    counters.providerExecutions <= 1
  );

  assert.ok(
    counters.adapterInvocations <= 1
  );

  assert.ok(
    counters.completions <= 1
  );

  if (expected.outcome) {
    const input =
      report.completionInputs[0];

    assert.ok(input);

    assert.equal(
      input.candidateId,
      controlled.candidateId
    );

    assert.equal(
      input.leaseToken,
      "00000000-0000-4000-8000-000000000001"
    );

    assert.equal(
      input.outcome,
      expected.outcome
    );

    if (
      input.outcome ===
      "evidence_collected"
    ) {
      assert.equal(
        input.errorCode,
        null
      );

      assert.equal(
        input.evidence.length,
        1
      );

      const evidence =
        input.evidence[0];

      assert.equal(
        evidence.source,
        "synthetic-test-source"
      );

      assert.equal(
        evidence.sourceUrl,
        "https://example.invalid/neo1"
      );

      assert.equal(
        evidence.independentlyVerified,
        false
      );

      assert.equal(
        evidence.rightsCleared,
        false
      );

      assert.equal(
        evidence.claims.catalogSetId,
        controlled.sourceSet.id
      );

      assert.equal(
        evidence.claims.metadataRevision,
        controlled.sourceSet.metadataRevision
      );

      const comparison =
        evidence.claims.comparison;

      assert.ok(
        comparison &&
        typeof comparison === "object" &&
        !Array.isArray(comparison)
      );

      assert.equal(
        comparison.originalName,
        "match"
      );

      assert.equal(
        comparison.language,
        "match"
      );

      assert.equal(
        comparison.releaseDate,
        "match"
      );

      assert.equal(
        comparison.cardCount,
        "unavailable"
      );

      assert.equal(
        comparison.printedCode,
        "unavailable"
      );

      assert.equal(
        comparison.factualAgreement,
        false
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
    } else {
      assert.equal(
        input.evidence,
        null
      );

      assert.equal(
        input.errorCode,
        expected.errorCode
      );
    }
  }

  if (expected.status === "completed") {
    const completion =
      result.completion;

    assert.ok(completion?.ok);

    assert.equal(
      completion.status,
      expected.outcome
    );

    assert.equal(
      completion.evidenceStored,
      expected.scenario === "success"
    );

    assert.equal(
      completion.identityVerified,
      false
    );

    assert.equal(
      completion.rightsCleared,
      false
    );

    assert.equal(
      completion.publicationEligible,
      false
    );
  }

  if (
    expected.status ===
    "database_outcome_uncertain"
  ) {
    assert.equal(
      result.completion,
      undefined
    );
  }

  if (
    expected.scenario === "success"
  ) {
    assert.ok(
      counters.authorizationChecks >= 5
    );

    assert.equal(
      counters.policyReads,
      2
    );
  }
}

async function testProductionIsolation():
  Promise<void> {
  const result =
    await runControlledEvidenceWorker({
      sourceId: "synthetic-test-source",
      dryRun: false,
    });

  assert.equal(
    result.ok,
    false
  );

  assert.equal(
    result.status,
    "not_authorized"
  );

  assert.equal(
    result.errorCode,
    "SOURCE_NOT_CONFIGURED"
  );

  assert.equal(
    result.providerCalls,
    0
  );

  assert.equal(
    result.evidenceRecords,
    0
  );
}

async function main(): Promise<void> {
  let passed = 0;

  let failed = 0;

  let fetchAttempts = 0;

  const originalFetch =
    globalThis.fetch;

  globalThis.fetch = async () => {
    fetchAttempts += 1;

    throw new Error(
      "NETWORK_ACCESS_FORBIDDEN_IN_INTEGRATION_TEST"
    );
  };

  console.log(
    "\nMintRadar — Synthetic Worker Integration Tests\n"
  );

  try {
    assert.equal(
      scenarios.length,
      25
    );

    assert.equal(
      new Set(
        scenarios.map(
          (entry) => entry.scenario
        )
      ).size,
      25
    );

    for (
      const [index, scenario]
      of scenarios.entries()
    ) {
      const number =
        String(index + 1).padStart(
          2,
          "0"
        );

      try {
        await testScenario(scenario);

        passed += 1;

        console.log(
          `PASS ${number} — ${scenario.scenario}`
        );
      } catch (error) {
        failed += 1;

        console.error(
          `FAIL ${number} — ${scenario.scenario}`
        );

        console.error(error);
      }
    }

    try {
      await testProductionIsolation();

      passed += 1;

      console.log(
        "PASS 26 — Synthetic source isolated from production"
      );
    } catch (error) {
      failed += 1;

      console.error(
        "FAIL 26 — Synthetic source isolated from production"
      );

      console.error(error);
    }
  } finally {
    globalThis.fetch =
      originalFetch;
  }

  const summary = {
    totalTests:
      scenarios.length + 1,

    syntheticScenarios:
      scenarios.length,

    productionIsolationTests: 1,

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

/**
 * MintRadar — Catalog Evidence Worker Dependencies
 *
 * Dependency contracts for controlled evidence
 * execution and isolated integration testing.
 *
 * No database connections.
 * No provider requests.
 * No environment-based activation.
 */

import type {
  CatalogSourceRequest,
  CatalogSourceAuthorization,
  ClaimedCatalogResearchJob,
  CatalogJobCompletionInput,
  CatalogJobCompletionResult,
} from "./types";

import type {
  ProviderRequest,
  ProviderAdapter,
  ProviderServiceResult,
} from "../../providers/types";

export type CatalogWorkerAuthorizationResult =
  | {
      ok: true;
      authorization: CatalogSourceAuthorization;
    }
  | {
      ok: false;
      code: string;
    };

export type CatalogWorkerDependencies = {
  authorizeSource(
    sourceId: string,
    request: CatalogSourceRequest
  ): CatalogWorkerAuthorizationResult;

  readProviderPolicy(
    authorization: CatalogSourceAuthorization
  ): Promise<boolean>;

  claimJob(
    leaseSeconds: number
  ): Promise<ClaimedCatalogResearchJob | null>;

  executeProvider(
    request: ProviderRequest,
    adapter: ProviderAdapter
  ): Promise<ProviderServiceResult>;

  completeJob(
    input: CatalogJobCompletionInput
  ): Promise<CatalogJobCompletionResult>;

  now(): number;
};
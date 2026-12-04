
import "server-only";

import {
  buildProviderCacheKey,
  assertProviderProductIdentity,
  snapshotProviderParameters,
  snapshotProviderPayload,
} from "./cache-key";

import {
  ProviderServiceError,
  policyBlockError,
  providerFailure,
} from "./errors";

import { callProviderRpc } from "./supabase-rpc";

import type {
  ProviderAdapter,
  ProviderAdapterResponse,
  ProviderCacheHit,
  ProviderCacheResult,
  ProviderPolicy,
  ProviderRequest,
  ProviderServiceResult,
  ProviderServiceSuccess,
} from "./types";

/**
 * MintRadar — Universal Provider Service
 *
 * Cache-first provider request orchestration.
 *
 * All live requests require:
 * - Verified licensing
 * - Enabled resource policy
 * - Enabled aggregate quota policy
 * - Exclusive request lease
 * - Successful quota authorization
 *
 * No automatic retries.
 * No direct database table operations.
 * No provider-specific HTTP implementation.
 */

export type ProviderRpcExecutor =
  typeof callProviderRpc;

export type ProviderServiceOptions = {
  rpc?: ProviderRpcExecutor;
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 20000;
const LEASE_SAFETY_MARGIN_MS = 5000;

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

function isNullableTimestamp(
  value: unknown
): boolean {
  return value === null || isTimestamp(value);
}

function isNullableString(
  value: unknown
): boolean {
  return (
    value === null ||
    typeof value === "string"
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

function isNonnegativeInteger(
  value: unknown
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function infrastructureError(): ProviderServiceError {
  return new ProviderServiceError(
    "INFRASTRUCTURE_ERROR"
  );
}

function validateRequest(
  input: ProviderRequest
): ProviderRequest {
  try {
    const normalizedParameters = snapshotProviderParameters(
      input.requestParameters === undefined ? {} : input.requestParameters
    );
    assertProviderProductIdentity(normalizedParameters, input.providerProductId);

    const identity = buildProviderCacheKey({
      provider: input.provider,
      resourceType: input.resourceType,
      parameters: normalizedParameters,
      keyVersion: input.keyVersion,
    });

    if (
      input.cacheKey !== identity.cacheKey ||
      input.keyVersion !== identity.keyVersion
    ) {
      throw new Error(
        "Provider request identity mismatch."
      );
    }

    if (
      input.allowStale !== undefined &&
      typeof input.allowStale !== "boolean"
    ) {
      throw new Error(
        "Invalid stale response preference."
      );
    }

    if (
      input.providerProductId !== undefined &&
      (
        typeof input.providerProductId !==
          "string" ||
        !input.providerProductId.trim()
      )
    ) {
      throw new Error(
        "Invalid provider product ID."
      );
    }

    // Recognition images and results must never enter persistent caching.
    if (identity.resourceType === "card_identification") {
      if (input.allowStale === true || input.providerProductId !== undefined ||
          Object.keys(normalizedParameters).length !== 1 ||
          typeof normalizedParameters.scanId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedParameters.scanId)) {
        throw new Error("Invalid recognition request.");
      }
    }

    return Object.freeze({
      ...identity,
      requestParameters:
        normalizedParameters,
      providerProductId:
        input.providerProductId,
      allowStale:
        input.allowStale === true,
    });
  } catch {
    throw new ProviderServiceError(
      "INVALID_REQUEST"
    );
  }
}

function validatePolicy(
  value: unknown,
  request: ProviderRequest
): ProviderPolicy {
  if (!isObject(value)) {
    throw infrastructureError();
  }

  if (
    value.provider !== request.provider ||
    value.resource_type !==
      request.resourceType ||
    (
      value.status !== "missing" &&
      value.status !== "configured"
    )
  ) {
    throw infrastructureError();
  }

  for (const field of [
    "enabled",
    "request_allowed",
    "persistent_cache_allowed",
    "stale_serving_allowed",
    "resource_quota_configured",
    "aggregate_quota_configured",
    "aggregate_quota_enabled",
  ]) {
    if (typeof value[field] !== "boolean") {
      throw infrastructureError();
    }
  }

  if (value.status === "missing") {
    if (
      value.enabled !== false ||
      value.request_allowed !== false ||
      value.persistent_cache_allowed !==
        false ||
      value.stale_serving_allowed !== false
    ) {
      throw infrastructureError();
    }

    return value as ProviderPolicy;
  }

  if (
    typeof value.licensing_verified !==
      "boolean" ||
    !isTimestamp(value.updated_at) ||
    !isPositiveInteger(
      value.request_lease_seconds
    ) ||
    !isNonnegativeInteger(
      value.freshness_seconds
    ) ||
    !isNonnegativeInteger(
      value.retention_seconds
    ) ||
    value.retention_seconds <
      value.freshness_seconds
  ) {
    throw infrastructureError();
  }

  if (
    value.request_allowed === true &&
    (
      value.enabled !== true ||
      value.licensing_verified !== true ||
      value.resource_quota_configured !==
        true ||
      value.aggregate_quota_configured !==
        true ||
      value.aggregate_quota_enabled !==
        true ||
      !isPositiveInteger(
        value.requests_per_window
      ) ||
      !isPositiveInteger(
        value.aggregate_requests_per_window
      ) ||
      !isPositiveInteger(
        value.rate_limit_window_seconds
      ) ||
      !isPositiveInteger(
        value.aggregate_rate_limit_window_seconds
      )
    )
  ) {
    throw infrastructureError();
  }

  if (
    value.persistent_cache_allowed === true &&
    (
      value.enabled !== true ||
      value.licensing_verified !== true ||
      value.retention_seconds <= 0
    )
  ) {
    throw infrastructureError();
  }

  if (
    value.stale_serving_allowed === true &&
    value.persistent_cache_allowed !== true
  ) {
    throw infrastructureError();
  }

  if (request.resourceType === "card_identification" &&
      (value.persistent_cache_allowed !== false ||
       value.stale_serving_allowed !== false ||
       value.freshness_seconds !== 0 || value.retention_seconds !== 0)) {
    throw new ProviderServiceError("REQUEST_NOT_AUTHORIZED");
  }

  return value as ProviderPolicy;
}

function validateCacheResult(
  value: unknown,
  request: ProviderRequest
): ProviderCacheResult {
  if (!isObject(value)) {
    throw infrastructureError();
  }

  if (
    value.status === "miss" ||
    value.status === "blocked"
  ) {
    if (typeof value.reason !== "string") {
      throw infrastructureError();
    }

    return {
      status: value.status,
      reason: value.reason,
    };
  }

  if (
    value.status !== "fresh" &&
    value.status !== "stale"
  ) {
    throw infrastructureError();
  }

  if (
    value.provider !== request.provider ||
    value.resource_type !==
      request.resourceType ||
    value.cache_key !== request.cacheKey ||
    value.key_version !==
      request.keyVersion ||
    !isNullableString(
      value.provider_product_id
    ) ||
    !isNullableTimestamp(
      value.provider_data_as_of
    ) ||
    !isTimestamp(value.fetched_at) ||
    !isTimestamp(value.fresh_until) ||
    !isTimestamp(value.expires_at) ||
    !isNonnegativeInteger(
      value.age_seconds
    ) ||
    typeof value.refresh_required !==
      "boolean" ||
    typeof value.response_status !==
      "number" ||
    !Number.isInteger(
      value.response_status
    ) ||
    value.response_status < 200 ||
    value.response_status > 299
  ) {
    throw infrastructureError();
  }

  if (
    value.status === "stale" &&
    request.allowStale !== true
  ) {
    throw infrastructureError();
  }

  if (
    value.refresh_required !==
      (value.status === "stale") ||
    Date.parse(value.fresh_until) <
      Date.parse(value.fetched_at) ||
    Date.parse(value.expires_at) <
      Date.parse(value.fresh_until)
  ) {
    throw infrastructureError();
  }

  if (
    request.providerProductId !== undefined &&
    value.provider_product_id !==
      request.providerProductId
  ) {
    throw infrastructureError();
  }

  try {
    return { ...value, payload: snapshotProviderPayload(value.payload) } as ProviderCacheHit;
  } catch {
    throw infrastructureError();
  }
}

function validateAdapterResponse(
  value: unknown,
  request: ProviderRequest
): ProviderAdapterResponse {
  if (
    !isObject(value) ||
    typeof value.responseStatus !==
      "number" ||
    !Number.isInteger(
      value.responseStatus
    ) ||
    value.responseStatus < 200 ||
    value.responseStatus > 299
  ) {
    throw new ProviderServiceError(
      "INVALID_PROVIDER_RESPONSE"
    );
  }

  if (
    value.providerProductId !== undefined &&
    !isNullableString(
      value.providerProductId
    )
  ) {
    throw new ProviderServiceError(
      "INVALID_PROVIDER_RESPONSE"
    );
  }

  if (
    value.providerDataAsOf !== undefined &&
    !isNullableTimestamp(
      value.providerDataAsOf
    )
  ) {
    throw new ProviderServiceError(
      "INVALID_PROVIDER_RESPONSE"
    );
  }

  if (
    request.providerProductId !== undefined &&
    value.providerProductId !== undefined &&
    value.providerProductId !== null &&
    value.providerProductId !==
      request.providerProductId
  ) {
    throw new ProviderServiceError(
      "INVALID_PROVIDER_RESPONSE"
    );
  }

  try {
    const payload = snapshotProviderPayload(value.payload);
    const cooldown = value.cooldown;
    let normalizedCooldown: ProviderAdapterResponse["cooldown"];
    if (cooldown !== undefined) {
      if (!isObject(cooldown) || cooldown.exhausted !== true ||
          (cooldown.retryAt !== undefined && !isNullableTimestamp(cooldown.retryAt))) {
        throw new Error("Invalid cooldown");
      }
      normalizedCooldown = {
        exhausted: true,
        retryAt: cooldown.retryAt as string | null | undefined,
      };
    }
    return {
      payload,
      responseStatus: value.responseStatus as number,
      providerProductId: value.providerProductId as string | null | undefined,
      providerDataAsOf: value.providerDataAsOf as string | null | undefined,
      cooldown: normalizedCooldown,
    };
  } catch {
    throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
  }
}

function assertResourceAuthorized(
  policy: ProviderPolicy
): void {
  if (policy.status === "missing") {
    throw new ProviderServiceError(
      "POLICY_MISSING"
    );
  }

  if (!policy.enabled) {
    throw new ProviderServiceError(
      "PROVIDER_DISABLED"
    );
  }

  if (
    policy.licensing_verified !== true ||
    (
      policy.licensing_status !== "approved" &&
      policy.licensing_status !== "restricted"
    )
  ) {
    throw new ProviderServiceError(
      "LICENSING_NOT_VERIFIED"
    );
  }
}

function assertLiveAuthorized(
  policy: ProviderPolicy
): void {
  assertResourceAuthorized(policy);

  if (!policy.request_allowed) {
    throw policyBlockError(
      policy.request_block_reason
    );
  }
}

function policyFingerprint(
  policy: ProviderPolicy
): string {
  return JSON.stringify([
    policy.status,
    policy.provider,
    policy.resource_type,
    policy.enabled,
    policy.request_allowed,
    policy.persistent_cache_allowed,
    policy.stale_serving_allowed,
    policy.resource_quota_configured,
    policy.aggregate_quota_configured,
    policy.aggregate_quota_enabled,
    policy.freshness_seconds,
    policy.retention_seconds,
    policy.requests_per_window,
    policy.rate_limit_window_seconds,
    policy.request_lease_seconds,
    policy.aggregate_requests_per_window,
    policy.aggregate_rate_limit_window_seconds,
    policy.licensing_status,
    policy.licensing_verified,
    policy.licensing_verified_at,
    policy.updated_at,
  ]);
}

function assertPolicyUnchanged(
  before: ProviderPolicy,
  after: ProviderPolicy
): void {
  if (
    policyFingerprint(before) !==
      policyFingerprint(after)
  ) {
    throw new ProviderServiceError(
      "POLICY_CHANGED"
    );
  }

  assertLiveAuthorized(after);
}

function cacheSuccess(
  request: ProviderRequest,
  hit: ProviderCacheHit
): ProviderServiceSuccess {
  return {
    ok: true,
    provider: request.provider,
    resourceType: request.resourceType,

    source:
      hit.status === "fresh"
        ? "cache-fresh"
        : "cache-stale",

    payload: hit.payload,
    responseStatus: hit.response_status,

    providerProductId:
      hit.provider_product_id,

    providerDataAsOf:
      hit.provider_data_as_of,

    fetchedAt: hit.fetched_at,

    cacheStored: true,

    refreshRequired:
      hit.refresh_required,
  };
}

async function executeAdapter(
  adapter: ProviderAdapter,
  request: ProviderRequest,
  timeoutMs: number
): Promise<ProviderAdapterResponse> {
  const controller =
    new AbortController();
  const deadline = performance.now() + timeoutMs;

  let timer:
    | ReturnType<typeof setTimeout>
    | undefined;

  const timeout =
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();

        reject(
          new ProviderServiceError(
            "PROVIDER_TIMEOUT"
          )
        );
      }, timeoutMs);
    });

  try {
    const result = await Promise.race([
      Promise.resolve().then(() =>
        adapter({
          request,
          signal: controller.signal,
        })
      ),
      timeout,
    ]);

    if (performance.now() >= deadline || controller.signal.aborted) {
      controller.abort();
      throw new ProviderServiceError("PROVIDER_TIMEOUT");
    }
    const response = validateAdapterResponse(result, request);
    if (performance.now() >= deadline) {
      controller.abort();
      throw new ProviderServiceError("PROVIDER_TIMEOUT");
    }
    return response;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new ProviderServiceError(
        "PROVIDER_TIMEOUT"
      );
    }

    if (
      error instanceof ProviderServiceError
    ) {
      throw error;
    }

    throw new ProviderServiceError(
      "PROVIDER_REQUEST_FAILED"
    );
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export class UniversalProviderService {
  private readonly rpc:
    ProviderRpcExecutor;

  private readonly timeoutMs: number;

  constructor(
    options: ProviderServiceOptions = {}
  ) {
    this.rpc =
      options.rpc ?? callProviderRpc;

    this.timeoutMs =
      options.timeoutMs ??
      DEFAULT_TIMEOUT_MS;

    if (
      !isPositiveInteger(
        this.timeoutMs
      ) ||
      this.timeoutMs > 120000
    ) {
      throw new ProviderServiceError(
        "INVALID_REQUEST"
      );
    }
  }

  private async readPolicy(
    request: ProviderRequest
  ): Promise<ProviderPolicy> {
    const result = await this.rpc(
      "read_provider_cache_policy",
      {
        p_provider: request.provider,
        p_resource_type:
          request.resourceType,
      }
    );

    return validatePolicy(
      result,
      request
    );
  }

  private async readCache(
    request: ProviderRequest,
    allowStale: boolean
  ): Promise<ProviderCacheResult> {
    const result = await this.rpc(
      "read_provider_cache",
      {
        p_provider: request.provider,
        p_resource_type:
          request.resourceType,
        p_cache_key: request.cacheKey,
        p_key_version: request.keyVersion,
        p_allow_stale: allowStale,
      }
    );

    return validateCacheResult(
      result,
      {
        ...request,
        allowStale,
      }
    );
  }

  private async buildLeaseKey(
    request: ProviderRequest
  ): Promise<string> {
    const result = await this.rpc(
      "build_provider_cache_lease_key",
      {
        p_resource_type:
          request.resourceType,
        p_key_version:
          request.keyVersion,
        p_cache_key:
          request.cacheKey,
      }
    );

    if (
      typeof result !== "string" ||
      !result.trim()
    ) {
      throw infrastructureError();
    }

    try {
      const parsed: unknown = JSON.parse(result);
      if (!Array.isArray(parsed) || parsed.length !== 3 ||
          parsed[0] !== request.resourceType ||
          parsed[1] !== request.keyVersion ||
          parsed[2] !== request.cacheKey) {
        throw infrastructureError();
      }
    } catch {
      throw infrastructureError();
    }
    return result;
  }

  private async acquireLease(
    request: ProviderRequest,
    leaseKey: string
  ): Promise<string | null> {
    const result = await this.rpc(
      "acquire_provider_request_lease",
      {
        p_provider: request.provider,
        p_resource_type:
          request.resourceType,
        p_control_key: leaseKey,
      }
    );

    if (result === null) {
      return null;
    }

    if (
      typeof result !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        result
      )
    ) {
      throw infrastructureError();
    }

    return result;
  }

  private async releaseLease(
    request: ProviderRequest,
    leaseKey: string,
    leaseToken: string
  ): Promise<boolean> {
    const result = await this.rpc(
      "release_provider_request_lease",
      {
        p_provider: request.provider,
        p_control_key: leaseKey,
        p_lease_token: leaseToken,
      }
    );

    if (typeof result !== "boolean") {
      throw infrastructureError();
    }

    return result;
  }

  private async consumeQuota(
    request: ProviderRequest
  ): Promise<boolean> {
    const result = await this.rpc(
      "consume_provider_request_quota",
      {
        p_provider: request.provider,
        p_resource_type:
          request.resourceType,
      }
    );

    if (typeof result !== "boolean") {
      throw infrastructureError();
    }

    return result;
  }

  private async writeCache(
    request: ProviderRequest,
    leaseToken: string,
    response: ProviderAdapterResponse,
    fetchedAt: string
  ): Promise<boolean> {
    const result = await this.rpc(
      "write_provider_cache",
      {
        p_provider: request.provider,

        p_resource_type:
          request.resourceType,

        p_cache_key:
          request.cacheKey,

        p_key_version:
          request.keyVersion,

        p_lease_token:
          leaseToken,

        p_response_payload:
          response.payload,

        p_fetched_at:
          fetchedAt,

        p_provider_product_id:
          response.providerProductId ??
          request.providerProductId ??
          null,

        p_request_parameters:
          request.requestParameters ?? {},

        p_provider_data_as_of:
          response.providerDataAsOf ??
          null,

        p_response_status:
          response.responseStatus,
      }
    );

    if (typeof result !== "boolean") {
      throw infrastructureError();
    }

    return result;
  }

  private async applyCooldown(
    request: ProviderRequest,
    error: ProviderServiceError
  ): Promise<ProviderServiceError> {
    const requestedRetryAt =
      error.retryAt
        ? Date.parse(error.retryAt)
        : Date.now() + 60000;

    const seconds = Math.max(
      60,
      Math.ceil(
        (requestedRetryAt - Date.now()) /
          1000
      )
    );

    if (
      !isPositiveInteger(seconds) ||
      seconds > 2147483647
    ) {
      throw infrastructureError();
    }

    const result = await this.rpc(
      "set_provider_request_cooldown",
      {
        p_provider: request.provider,
        p_cooldown_seconds: seconds,
      }
    );

    if (!isTimestamp(result)) {
      throw infrastructureError();
    }

    return new ProviderServiceError(
      "RATE_LIMITED",
      {
        retryAt: result,
      }
    );
  }

  private async tryStale(
    request: ProviderRequest
  ): Promise<ProviderServiceSuccess | null> {
    if (!request.allowStale) {
      return null;
    }

    const policy =
      await this.readPolicy(request);

    assertResourceAuthorized(policy);

    if (
      !policy.persistent_cache_allowed ||
      !policy.stale_serving_allowed
    ) {
      return null;
    }

    const cached =
      await this.readCache(
        request,
        true
      );

    if (
      cached.status === "fresh" ||
      cached.status === "stale"
    ) {
      return cacheSuccess(
        request,
        cached
      );
    }

    return null;
  }

  async execute(
    input: ProviderRequest,
    adapter: ProviderAdapter
  ): Promise<ProviderServiceResult> {
    let request: ProviderRequest;

    try {
      request = validateRequest(input);

      if (typeof adapter !== "function") {
        throw new ProviderServiceError(
          "INVALID_REQUEST"
        );
      }
    } catch (error) {
      return providerFailure(
        {
          provider:
            typeof input?.provider ===
              "string"
              ? input.provider
              : "unknown",

          resourceType:
            typeof input?.resourceType ===
              "string"
              ? input.resourceType
              : "unknown",
        },
        error
      );
    }

    let leaseKey: string | null = null;
    let leaseToken: string | null = null;

    let result: ProviderServiceResult;
    let liveDeadline: number | undefined;

    try {
      result = await (
        async (): Promise<ProviderServiceResult> => {
          const policy =
            await this.readPolicy(request);

          assertResourceAuthorized(policy);

          // Fresh authorized cache hits do not
          // consume provider quota.

          if (
            policy.persistent_cache_allowed
          ) {
            const cached =
              await this.readCache(
                request,
                false
              );

            if (
              cached.status === "fresh"
            ) {
              return cacheSuccess(
                request,
                cached
              );
            }

            if (
              cached.status === "blocked"
            ) {
              throw new ProviderServiceError(
                "POLICY_CHANGED"
              );
            }
          }

          if (!policy.request_allowed) {
            const stale =
              await this.tryStale(request);

            if (stale) return stale;

            assertLiveAuthorized(policy);
          }

          leaseKey =
            await this.buildLeaseKey(
              request
            );

          // Use a conservative local deadline
          // beginning before lease acquisition.

          const leaseStartedAt =
            performance.now();

          leaseToken =
            await this.acquireLease(
              request,
              leaseKey
            );

          if (!leaseToken) {
            const stale =
              await this.tryStale(request);

            if (stale) return stale;

            throw new ProviderServiceError(
              "LEASE_UNAVAILABLE"
            );
          }

          const activePolicy =
            await this.readPolicy(request);

          assertPolicyUnchanged(
            policy,
            activePolicy
          );

          // Another worker may have populated
          // the cache before this lease was
          // successfully acquired.

          if (
            activePolicy
              .persistent_cache_allowed
          ) {
            const cached =
              await this.readCache(
                request,
                false
              );

            if (
              cached.status === "fresh"
            ) {
              return cacheSuccess(
                request,
                cached
              );
            }

            if (
              cached.status === "blocked"
            ) {
              throw new ProviderServiceError(
                "POLICY_CHANGED"
              );
            }
          }

          const leaseSeconds =
            activePolicy
              .request_lease_seconds;

          if (
            !isPositiveInteger(
              leaseSeconds
            )
          ) {
            throw infrastructureError();
          }

          const leaseDeadline =
            leaseStartedAt +
            leaseSeconds * 1000 -
            LEASE_SAFETY_MARGIN_MS;
          liveDeadline = leaseDeadline;

          if (
            leaseDeadline <= performance.now()
          ) {
            throw new ProviderServiceError(
              "LEASE_INVALIDATED"
            );
          }

          const quotaAllowed =
            await this.consumeQuota(
              request
            );

          if (!quotaAllowed) {
            const stale =
              await this.tryStale(request);

            if (stale) return stale;

            throw new ProviderServiceError(
              "QUOTA_DENIED"
            );
          }

          const beforeRequestPolicy =
            await this.readPolicy(request);

          assertPolicyUnchanged(
            activePolicy,
            beforeRequestPolicy
          );

          const remainingLeaseMs =
            leaseDeadline - performance.now();

          if (remainingLeaseMs <= 0) {
            throw new ProviderServiceError(
              "LEASE_INVALIDATED"
            );
          }

          const effectiveTimeout =
            Math.min(
              this.timeoutMs,
              remainingLeaseMs
            );

          let response:
            ProviderAdapterResponse;

          try {
            response =
              await executeAdapter(
                adapter,
                request,
                effectiveTimeout
              );
          } catch (error) {
            if (
              error instanceof
                ProviderServiceError &&
              error.code === "RATE_LIMITED"
            ) {
              const rateLimitError =
                await this.applyCooldown(
                  request,
                  error
                );

              const stale =
                await this.tryStale(
                  request
                );

              if (stale) return stale;

              throw rateLimitError;
            }

            if (
              error instanceof
                ProviderServiceError &&
              (
                error.code ===
                  "PROVIDER_TIMEOUT" ||
                error.code ===
                  "PROVIDER_REQUEST_FAILED"
              )
            ) {
              const stale =
                await this.tryStale(
                  request
                );

              if (stale) return stale;
            }

            throw error;
          }

          const fetchedAt =
            new Date().toISOString();

          let providerCooldownUntil: string | undefined;
          if (response.cooldown) {
            const cooldown = await this.applyCooldown(
              request,
              new ProviderServiceError("RATE_LIMITED", {
                retryAt: response.cooldown.retryAt,
              })
            );
            providerCooldownUntil = cooldown.retryAt ?? undefined;
          }

          const finalPolicy =
            await this.readPolicy(request);

          assertPolicyUnchanged(
            activePolicy,
            finalPolicy
          );

          if (
            performance.now() >= leaseDeadline
          ) {
            throw new ProviderServiceError(
              "LEASE_INVALIDATED"
            );
          }

          let cacheStored = false;

          if (
            finalPolicy
              .persistent_cache_allowed
          ) {
            cacheStored =
              await this.writeCache(
                request,
                leaseToken,
                response,
                fetchedAt
              );

            if (!cacheStored) {
              throw new ProviderServiceError(
                "CACHE_WRITE_REJECTED"
              );
            }
          }

          if (performance.now() >= leaseDeadline) {
            throw new ProviderServiceError("LEASE_INVALIDATED");
          }

          return {
            ok: true,

            provider: request.provider,
            resourceType:
              request.resourceType,

            source: "provider-live",

            payload: response.payload,

            responseStatus:
              response.responseStatus,

            providerProductId:
              response.providerProductId ??
              request.providerProductId ??
              null,

            providerDataAsOf:
              response.providerDataAsOf ??
              null,

            fetchedAt,

            cacheStored,
            refreshRequired: false,
            ...(providerCooldownUntil ? { providerCooldownUntil } : {}),
          };
        }
      )();
    } catch (error) {
      result = providerFailure(
        request,
        error
      );
    } finally {
      if (leaseKey && leaseToken) {
        try {
          const released =
            await this.releaseLease(
              request,
              leaseKey,
              leaseToken
            );

          if (result!.ok && (!released || (result!.source === "provider-live" && liveDeadline !== undefined && performance.now() >= liveDeadline))) {
            result = providerFailure(
              request,
              new ProviderServiceError(
                "LEASE_INVALIDATED"
              )
            );
          }
        } catch {
          if (result!.ok) {
            result = providerFailure(
              request,
              infrastructureError()
            );
          }
        }
      }
    }

    return result;
  }
}

export const universalProviderService =
  new UniversalProviderService();


/**
 * MintRadar — Universal Provider Contracts
 *
 * Shared contracts for provider authorization,
 * response caching, request orchestration,
 * and provider-independent integrations.
 *
 * No network requests.
 * No database operations.
 * No provider-specific dependencies.
 */

export type JsonPrimitive =
  | string
  | number
  | boolean
  | null;

export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = {
  [key: string]: JsonValue;
};

/**
 * Read-only JSON contracts for adapter requests.
 */
export type ReadonlyJsonValue =
  | JsonPrimitive
  | readonly ReadonlyJsonValue[]
  | ReadonlyJsonObject;

export type ReadonlyJsonObject = {
  readonly [key: string]: ReadonlyJsonValue;
};

export type ProviderLicensingStatus =
  | "unverified"
  | "approved"
  | "restricted"
  | "prohibited";

export type ProviderPolicy = {
  status: "missing" | "configured";

  provider: string;
  resource_type: string;

  enabled: boolean;
  request_allowed: boolean;

  persistent_cache_allowed: boolean;
  stale_serving_allowed: boolean;

  resource_quota_configured: boolean;
  aggregate_quota_configured: boolean;
  aggregate_quota_enabled: boolean;

  request_block_reason?: string | null;
  reason?: string;

  freshness_seconds?: number;
  retention_seconds?: number;

  requests_per_window?: number | null;
  rate_limit_window_seconds?: number;
  request_lease_seconds?: number;

  aggregate_requests_per_window?: number | null;
  aggregate_rate_limit_window_seconds?: number | null;

  licensing_status?: ProviderLicensingStatus;
  licensing_verified?: boolean;
  licensing_verified_at?: string | null;

  updated_at?: string;
};

export type ProviderQuotaPolicy = {
  status: "missing" | "configured";

  provider: string;
  enabled: boolean;

  aggregate_quota_configured: boolean;

  requests_per_window?: number | null;
  rate_limit_window_seconds?: number;

  updated_at?: string;
  reason?: string;
};

export type ProviderCacheHit = {
  status: "fresh" | "stale";

  provider: string;
  resource_type: string;

  cache_key: string;
  key_version: number;

  provider_product_id: string | null;

  payload: JsonValue;
  response_status: number;

  fetched_at: string;
  provider_data_as_of: string | null;

  fresh_until: string;
  expires_at: string;

  age_seconds: number;
  refresh_required: boolean;
};

export type ProviderCacheMiss = {
  status: "miss";
  reason: string;
};

export type ProviderCacheBlocked = {
  status: "blocked";
  reason: string;
};

export type ProviderCacheResult =
  | ProviderCacheHit
  | ProviderCacheMiss
  | ProviderCacheBlocked;

export type ProviderRequestIdentity = {
  provider: string;
  resourceType: string;

  cacheKey: string;
  keyVersion: number;
};

export type ProviderRequest =
  ProviderRequestIdentity & {
    requestParameters?: JsonObject;

    providerProductId?: string;

    allowStale?: boolean;
  };

/**
 * Immutable request snapshot exposed to adapters.
 *
 * Product-specific requests must bind their
 * product identity to canonical parameters.
 *
 * Runtime validation and freezing are enforced
 * by the universal provider service.
 */
export type ProviderAdapterRequest =
  Readonly<ProviderRequestIdentity> & {
    readonly requestParameters?: ReadonlyJsonObject;

    readonly providerProductId?: string;

    readonly allowStale?: boolean;
  };

/**
 * Provider-reported quota exhaustion.
 *
 * A successful response can still indicate
 * that additional requests must be suspended.
 *
 * The central service establishes the shared
 * provider cooldown.
 */
export type ProviderCooldownSignal = {
  exhausted: true;

  retryAt?: string | null;
};

export type ProviderAdapterContext = {
  readonly request: ProviderAdapterRequest;

  readonly signal: AbortSignal;
};

/**
 * Adapter response contract.
 *
 * Payloads must contain valid JSON and satisfy
 * the universal provider serialization limits.
 *
 * Cooldown metadata is optional and does not
 * become part of the cached response payload.
 */
export type ProviderAdapterResponse = {
  payload: JsonValue;

  responseStatus: number;

  providerProductId?: string | null;
  providerDataAsOf?: string | null;

  cooldown?: ProviderCooldownSignal;
};

/**
 * Each adapter invocation represents one
 * authorized upstream request.
 *
 * Adapters must honor the AbortSignal and must
 * not perform hidden retries, pagination,
 * or additional upstream requests.
 *
 * Additional upstream requests require their
 * own universal provider service execution.
 */
export type ProviderAdapter = (
  context: ProviderAdapterContext
) => Promise<ProviderAdapterResponse>;

export type ProviderResponseSource =
  | "cache-fresh"
  | "cache-stale"
  | "provider-live";

export type ProviderServiceSuccess = {
  ok: true;

  provider: string;
  resourceType: string;

  source: ProviderResponseSource;

  payload: JsonValue;
  responseStatus: number;

  providerProductId: string | null;
  providerDataAsOf: string | null;

  fetchedAt: string;

  cacheStored: boolean;
  refreshRequired: boolean;

  /**
   * Optional shared cooldown established
   * following a successful provider response.
   */
  providerCooldownUntil?: string;
};

export type ProviderFailureCode =
  | "INVALID_REQUEST"
  | "INVALID_PROVIDER_RESPONSE"
  | "POLICY_MISSING"
  | "PROVIDER_DISABLED"
  | "LICENSING_NOT_VERIFIED"
  | "REQUEST_NOT_AUTHORIZED"
  | "LEASE_UNAVAILABLE"
  | "LEASE_INVALIDATED"
  | "QUOTA_DENIED"
  | "RATE_LIMITED"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_REQUEST_FAILED"
  | "POLICY_CHANGED"
  | "CACHE_WRITE_REJECTED"
  | "INFRASTRUCTURE_ERROR";

export type ProviderServiceFailure = {
  ok: false;

  provider: string;
  resourceType: string;

  code: ProviderFailureCode;
  message: string;

  retryable: boolean;
  retryAt?: string | null;

  /** Sanitized upstream HTTP failure status, when available. */
  upstreamStatus?: number;
};

export type ProviderServiceResult =
  | ProviderServiceSuccess
  | ProviderServiceFailure;

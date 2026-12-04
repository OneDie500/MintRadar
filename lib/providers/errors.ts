
import type {
  ProviderFailureCode,
  ProviderRequestIdentity,
  ProviderServiceFailure,
} from "./types";

/**
 * MintRadar — Universal Provider Errors
 *
 * Standardized provider-independent error handling.
 *
 * No network requests.
 * No database operations.
 * No provider-specific dependencies.
 */

type FailureDefinition = {
  message: string;
  retryable: boolean;
};

const FAILURE_DEFINITIONS: Record<
  ProviderFailureCode,
  FailureDefinition
> = {
  INVALID_REQUEST: {
    message: "Invalid provider request.",
    retryable: false,
  },

  INVALID_PROVIDER_RESPONSE: {
    message: "The provider returned an invalid response.",
    retryable: false,
  },

  POLICY_MISSING: {
    message: "Provider authorization has not been configured.",
    retryable: false,
  },

  PROVIDER_DISABLED: {
    message: "This provider resource is currently disabled.",
    retryable: false,
  },

  LICENSING_NOT_VERIFIED: {
    message: "Provider licensing has not been verified.",
    retryable: false,
  },

  REQUEST_NOT_AUTHORIZED: {
    message: "This provider request is not authorized.",
    retryable: false,
  },

  LEASE_UNAVAILABLE: {
    message: "An identical provider request may already be in progress.",
    retryable: true,
  },

  LEASE_INVALIDATED: {
    message: "Provider request authorization is no longer valid.",
    retryable: false,
  },

  QUOTA_DENIED: {
    message: "Provider quota or cooldown restrictions prevented this request.",
    retryable: true,
  },

  RATE_LIMITED: {
    message: "The external provider has temporarily limited requests.",
    retryable: true,
  },

  PROVIDER_TIMEOUT: {
    message: "The external provider request timed out.",
    retryable: true,
  },

  PROVIDER_REQUEST_FAILED: {
    message: "The external provider request could not be completed.",
    retryable: false,
  },

  POLICY_CHANGED: {
    message: "Provider authorization changed during the request.",
    retryable: false,
  },

  CACHE_WRITE_REJECTED: {
    message: "The protected provider cache rejected the response.",
    retryable: false,
  },

  INFRASTRUCTURE_ERROR: {
    message: "Protected provider infrastructure is temporarily unavailable.",
    retryable: true,
  },
};

export type ProviderErrorOptions = {
  retryAt?: string | null;
  retryable?: boolean;
  upstreamStatus?: number;
};

function normalizeRetryAt(
  value: unknown
): string | null {
  if (
    typeof value !== "string" ||
    !value.trim()
  ) {
    return null;
  }

  const timestamp = Date.parse(value);

  if (!Number.isFinite(timestamp)) {
    return null;
  }

  return new Date(timestamp).toISOString();
}

export class ProviderServiceError extends Error {
  readonly code: ProviderFailureCode;
  readonly retryable: boolean;
  readonly retryAt: string | null;
  readonly upstreamStatus?: number;

  constructor(
    code: ProviderFailureCode,
    options: ProviderErrorOptions = {}
  ) {
    const definition =
      FAILURE_DEFINITIONS[code];

    super(definition.message);

    this.name = "ProviderServiceError";
    this.code = code;

    this.retryable =
      options.retryable ??
      definition.retryable;

    const status = options.upstreamStatus;
    if (
      code === "PROVIDER_REQUEST_FAILED" &&
      typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 300 &&
      status <= 599
    ) {
      this.upstreamStatus = status;
    }

    this.retryAt = normalizeRetryAt(
      options.retryAt
    );
  }
}

export function normalizeProviderError(
  error: unknown
): ProviderServiceError {
  if (
    error instanceof ProviderServiceError
  ) {
    return error;
  }

  // Unknown errors are deliberately sanitized.
  // Never expose upstream bodies, credentials,
  // database details, or arbitrary error messages.

  return new ProviderServiceError(
    "INFRASTRUCTURE_ERROR"
  );
}

export function providerFailure(
  identity: Pick<
    ProviderRequestIdentity,
    "provider" | "resourceType"
  >,
  error: unknown
): ProviderServiceFailure {
  const normalized =
    normalizeProviderError(error);

  return {
    ok: false,

    provider: identity.provider,
    resourceType: identity.resourceType,

    code: normalized.code,
    message: normalized.message,

    retryable: normalized.retryable,
    retryAt: normalized.retryAt,
    ...(normalized.code === "PROVIDER_REQUEST_FAILED" &&
    typeof normalized.upstreamStatus === "number" &&
    Number.isInteger(normalized.upstreamStatus) &&
    normalized.upstreamStatus >= 300 &&
    normalized.upstreamStatus <= 599
      ? { upstreamStatus: normalized.upstreamStatus }
      : {}),
  };
}

export function policyBlockError(
  reason: unknown
): ProviderServiceError {
  switch (reason) {
    case "policy_missing":
      return new ProviderServiceError(
        "POLICY_MISSING"
      );

    case "provider_disabled":
      return new ProviderServiceError(
        "PROVIDER_DISABLED"
      );

    case "licensing_not_verified":
      return new ProviderServiceError(
        "LICENSING_NOT_VERIFIED"
      );

    case "resource_quota_not_configured":
    case "aggregate_quota_policy_missing":
    case "aggregate_quota_not_configured":
    case "aggregate_quota_disabled":
    default:
      return new ProviderServiceError(
        "REQUEST_NOT_AUTHORIZED"
      );
  }
}


import "server-only";

import {
  createClient,
  type SupabaseClient,
} from "@supabase/supabase-js";

/**
 * MintRadar — Universal Provider RPC Client
 *
 * Hardened server-only access to protected
 * provider infrastructure.
 *
 * Runtime RPC allowlist.
 * Bounded request execution.
 * Sanitized infrastructure errors.
 *
 * No anonymous-key fallback.
 * No direct provider table access.
 * No external provider requests.
 * No catalog or inventory modifications.
 */

export const PROVIDER_RPC_TIMEOUT_MS = 10000;

const ALLOWED_PROVIDER_RPCS = [
  "read_provider_cache_policy",
  "read_provider_quota_policy",
  "build_provider_cache_lease_key",
  "acquire_provider_request_lease",
  "release_provider_request_lease",
  "consume_provider_request_quota",
  "set_provider_request_cooldown",
  "read_provider_cache",
  "write_provider_cache",
] as const;

export type ProviderRpcName =
  (typeof ALLOWED_PROVIDER_RPCS)[number];

const allowedRpcNames: ReadonlySet<string> =
  new Set(ALLOWED_PROVIDER_RPCS);

let client: SupabaseClient | null = null;

export class ProviderRpcError extends Error {
  readonly rpcName: string;
  readonly code: string;

  constructor(
    rpcName: string,
    code: string,
    message: string
  ) {
    super(message);

    this.name = "ProviderRpcError";
    this.rpcName = rpcName;
    this.code = code;
  }
}

function validateRpcName(
  value: unknown
): asserts value is ProviderRpcName {
  if (
    typeof value !== "string" ||
    !allowedRpcNames.has(value)
  ) {
    throw new ProviderRpcError(
      "unknown",
      "RPC_NOT_ALLOWED",
      "The requested provider operation is not permitted."
    );
  }
}

function validateRpcParameters(
  parameters: unknown
): void {
  if (
    parameters === null ||
    typeof parameters !== "object" ||
    Array.isArray(parameters)
  ) {
    throw new ProviderRpcError(
      "validation",
      "INVALID_PARAMETERS",
      "Invalid protected provider parameters."
    );
  }

  const prototype =
    Object.getPrototypeOf(parameters);

  if (
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    throw new ProviderRpcError(
      "validation",
      "INVALID_PARAMETERS",
      "Invalid protected provider parameters."
    );
  }

  for (const key of Reflect.ownKeys(parameters)) {
    if (
      typeof key !== "string" ||
      !/^p_[a-z][a-z0-9_]*$/.test(key)
    ) {
      throw new ProviderRpcError(
        "validation",
        "INVALID_PARAMETERS",
        "Invalid protected provider parameter name."
      );
    }

    const descriptor =
      Object.getOwnPropertyDescriptor(
        parameters,
        key
      );

    if (
      !descriptor ||
      !descriptor.enumerable ||
      !Object.prototype.hasOwnProperty.call(
        descriptor,
        "value"
      ) ||
      descriptor.value === undefined
    ) {
      throw new ProviderRpcError(
        "validation",
        "INVALID_PARAMETERS",
        "Invalid protected provider parameter value."
      );
    }
  }
}

export function getProviderRpcClient(): SupabaseClient {
  if (client) {
    return client;
  }

  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    throw new ProviderRpcError(
      "initialize",
      "MISSING_CONFIGURATION",
      "Protected provider infrastructure is not configured."
    );
  }

  let parsedUrl: URL;

  try {
    parsedUrl = new URL(url);
  } catch {
    throw new ProviderRpcError(
      "initialize",
      "INVALID_CONFIGURATION",
      "Invalid Supabase project URL."
    );
  }

  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.search ||
    parsedUrl.hash ||
    parsedUrl.pathname !== "/"
  ) {
    throw new ProviderRpcError(
      "initialize",
      "INVALID_CONFIGURATION",
      "A secure Supabase project URL is required."
    );
  }

  const anonymousKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (
    serviceRoleKey.startsWith("sb_publishable_") ||
    (
      anonymousKey &&
      serviceRoleKey === anonymousKey
    )
  ) {
    throw new ProviderRpcError(
      "initialize",
      "INVALID_CONFIGURATION",
      "Protected provider infrastructure requires a privileged server credential."
    );
  }

  try {
    client = createClient(
      parsedUrl.origin,
      serviceRoleKey,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },

        global: {
          fetch: (input, init) =>
            globalThis.fetch(input, {
              ...init,
              cache: "no-store",
            }),
        },
      }
    );

    return client;
  } catch {
    throw new ProviderRpcError(
      "initialize",
      "INITIALIZATION_FAILED",
      "Unable to initialize protected provider infrastructure."
    );
  }
}

/**
 * Execute one protected RPC operation.
 *
 * No automatic application-level retries.
 *
 * A timeout is treated as an uncertain database
 * outcome, not proof that the operation failed
 * to commit.
 */
export async function callProviderRpc(
  rpcName: ProviderRpcName,
  parameters: Record<string, unknown>
): Promise<unknown> {
  validateRpcName(rpcName);
  validateRpcParameters(parameters);

  const supabase =
    getProviderRpcClient();

  const controller =
    new AbortController();

  let timer:
    | ReturnType<typeof setTimeout>
    | undefined;

  const startedAt =
    performance.now();

  const timeoutError = () =>
    new ProviderRpcError(
      rpcName,
      "RPC_TIMEOUT",
      `Protected provider operation timed out: ${rpcName}`
    );

  const timeout =
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();

        reject(timeoutError());
      }, PROVIDER_RPC_TIMEOUT_MS);
    });

  try {
    const operation =
      Promise.resolve().then(
        async () =>
          await supabase
            .rpc(
              rpcName,
              parameters
            )
            .abortSignal(
              controller.signal
            )
      );

    const { data, error } =
      await Promise.race([
        operation,
        timeout,
      ]);

    if (
      controller.signal.aborted ||
      performance.now() - startedAt >=
        PROVIDER_RPC_TIMEOUT_MS
    ) {
      controller.abort();

      throw timeoutError();
    }

    if (error) {
      const safeCode =
        typeof error.code === "string" &&
        /^[A-Z0-9_]{1,32}$/.test(
          error.code
        )
          ? error.code
          : "RPC_FAILED";

      throw new ProviderRpcError(
        rpcName,
        safeCode,
        `Protected provider operation failed: ${rpcName}`
      );
    }

    return data;
  } catch (error) {
    if (controller.signal.aborted) {
      throw timeoutError();
    }

    if (error instanceof ProviderRpcError) {
      throw error;
    }

    throw new ProviderRpcError(
      rpcName,
      "CONNECTION_FAILED",
      `Unable to complete provider operation: ${rpcName}`
    );
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

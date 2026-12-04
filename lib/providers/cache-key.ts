
import "server-only";

import { createHash } from "node:crypto";

import type {
  JsonObject,
  JsonValue,
  ProviderRequestIdentity,
} from "./types";

/**
 * MintRadar — Universal Provider Cache Keys
 *
 * Hardened deterministic JSON serialization.
 *
 * Existing valid version-one identities remain
 * compatible with the original implementation.
 *
 * No database operations.
 * No external provider requests.
 */

export const PROVIDER_CACHE_KEY_VERSION = 1;

export const PROVIDER_JSON_LIMITS = Object.freeze({
  maxDepth: 32,
  maxNodes: 100000,
  maxParameterBytes: 65536,
  maxPayloadBytes: 2097152,
});

type SerializationState = {
  ancestors: Set<object>;
  nodes: number;
  bytes: number;
  maxBytes: number;
};

function emit(
  value: string,
  state: SerializationState
): string {
  state.bytes += Buffer.byteLength(
    value,
    "utf8"
  );

  if (state.bytes > state.maxBytes) {
    throw new Error(
      "Provider JSON exceeds the permitted size."
    );
  }

  return value;
}

function readDataProperty(
  object: object,
  key: PropertyKey
): unknown {
  const descriptor =
    Object.getOwnPropertyDescriptor(
      object,
      key
    );

  if (
    !descriptor ||
    !descriptor.enumerable ||
    !Object.prototype.hasOwnProperty.call(
      descriptor,
      "value"
    )
  ) {
    throw new Error(
      "Hidden properties and accessors are not permitted."
    );
  }

  return descriptor.value;
}

function canonicalize(
  value: unknown,
  state: SerializationState,
  depth = 0
): string {
  state.nodes++;

  if (
    state.nodes >
    PROVIDER_JSON_LIMITS.maxNodes
  ) {
    throw new Error(
      "Provider JSON exceeds the permitted complexity."
    );
  }

  if (
    depth >
    PROVIDER_JSON_LIMITS.maxDepth
  ) {
    throw new Error(
      "Provider JSON exceeds the permitted nesting depth."
    );
  }

  if (value === null) {
    return emit("null", state);
  }

  if (typeof value === "string") {
    if (value.length > state.maxBytes) {
      throw new Error(
        "Provider JSON string exceeds the permitted size."
      );
    }

    return emit(
      JSON.stringify(value),
      state
    );
  }

  if (typeof value === "boolean") {
    return emit(
      value ? "true" : "false",
      state
    );
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(
        "Provider JSON must contain finite numbers."
      );
    }

    return emit(
      JSON.stringify(value),
      state
    );
  }

  if (typeof value !== "object") {
    throw new Error(
      "Provider JSON contains an unsupported value."
    );
  }

  if (state.ancestors.has(value)) {
    throw new Error(
      "Circular provider JSON is not permitted."
    );
  }

  state.ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      if (
        Object.getPrototypeOf(value) !==
        Array.prototype
      ) {
        throw new Error(
          "Only plain JSON arrays are permitted."
        );
      }

      if (
        value.length >
        PROVIDER_JSON_LIMITS.maxNodes
      ) {
        throw new Error(
          "Provider JSON array is too large."
        );
      }

      const ownKeys =
        Reflect.ownKeys(value);

      if (
        ownKeys.length !==
        value.length + 1
      ) {
        throw new Error(
          "Sparse arrays and additional array properties are not permitted."
        );
      }

      for (const key of ownKeys) {
        if (key === "length") {
          continue;
        }

        if (
          typeof key !== "string" ||
          !/^(0|[1-9][0-9]*)$/.test(key) ||
          Number(key) >= value.length
        ) {
          throw new Error(
            "Invalid JSON array property."
          );
        }
      }

      const entries: string[] = [];

      emit("[", state);

      for (
        let index = 0;
        index < value.length;
        index++
      ) {
        if (index > 0) {
          emit(",", state);
        }

        entries.push(
          canonicalize(
            readDataProperty(
              value,
              String(index)
            ),
            state,
            depth + 1
          )
        );
      }

      emit("]", state);

      return `[${entries.join(",")}]`;
    }

    const prototype =
      Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      throw new Error(
        "Only plain JSON objects are permitted."
      );
    }

    const ownKeys =
      Reflect.ownKeys(value);

    if (
      ownKeys.length >
      PROVIDER_JSON_LIMITS.maxNodes
    ) {
      throw new Error(
        "Provider JSON object is too large."
      );
    }

    const keys: string[] = [];

    for (const key of ownKeys) {
      if (typeof key !== "string") {
        throw new Error(
          "Symbol properties are not permitted."
        );
      }

      if (
        key === "__proto__" ||
        key === "constructor" ||
        key === "prototype"
      ) {
        throw new Error(
          "Unsafe JSON property name."
        );
      }

      if (key.length > state.maxBytes) {
        throw new Error(
          "Provider JSON property name is too large."
        );
      }

      keys.push(key);
    }

    keys.sort();

    const entries: string[] = [];

    emit("{", state);

    for (
      let index = 0;
      index < keys.length;
      index++
    ) {
      const key = keys[index];

      if (index > 0) {
        emit(",", state);
      }

      const serializedKey = emit(
        JSON.stringify(key),
        state
      );

      emit(":", state);

      const serializedValue =
        canonicalize(
          readDataProperty(value, key),
          state,
          depth + 1
        );

      entries.push(
        `${serializedKey}:${serializedValue}`
      );
    }

    emit("}", state);

    return `{${entries.join(",")}}`;
  } finally {
    state.ancestors.delete(value);
  }
}

function serializeJson(
  value: unknown,
  maxBytes: number
): string {
  return canonicalize(
    value,
    {
      ancestors: new Set<object>(),
      nodes: 0,
      bytes: 0,
      maxBytes,
    }
  );
}

function validateIdentifier(
  value: string,
  label: string
): string {
  if (
    typeof value !== "string" ||
    !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(value)
  ) {
    throw new Error(
      `Invalid provider ${label}.`
    );
  }

  return value;
}

/**
 * Strict request parameter serialization.
 */
export function canonicalizeProviderParameters(
  parameters: JsonObject
): string {
  if (
    parameters === null ||
    typeof parameters !== "object" ||
    Array.isArray(parameters)
  ) {
    throw new Error(
      "Provider parameters must be a JSON object."
    );
  }

  return serializeJson(
    parameters,
    PROVIDER_JSON_LIMITS.maxParameterBytes
  );
}

/**
 * Validate and detach a provider payload.
 *
 * Returns an independent JSON snapshot.
 */
export function snapshotProviderPayload(
  payload: unknown
): JsonValue {
  const serialized = serializeJson(
    payload,
    PROVIDER_JSON_LIMITS.maxPayloadBytes
  );

  return JSON.parse(
    serialized
  ) as JsonValue;
}

function freezeJson(
  value: JsonValue
): void {
  if (
    value === null ||
    typeof value !== "object"
  ) {
    return;
  }

  for (const entry of Object.values(value)) {
    freezeJson(entry);
  }

  Object.freeze(value);
}

/**
 * Validate, detach and recursively freeze
 * request parameters before adapter execution.
 */
export function snapshotProviderParameters(
  parameters: JsonObject
): JsonObject {
  const snapshot = JSON.parse(
    canonicalizeProviderParameters(
      parameters
    )
  ) as JsonObject;

  freezeJson(snapshot);

  return snapshot;
}

/**
 * Product-specific requests must include
 * their exact provider ID in the hashed
 * request parameters.
 *
 * providerId preserves the existing test
 * and pricing integration convention.
 */
export function assertProviderProductIdentity(
  parameters: JsonObject,
  providerProductId?: string
): void {
  const hasProviderId =
    Object.prototype.hasOwnProperty.call(
      parameters,
      "providerId"
    );

  const hasProviderProductId =
    Object.prototype.hasOwnProperty.call(
      parameters,
      "providerProductId"
    );

  const identities: unknown[] = [];

  if (hasProviderId) {
    identities.push(
      readDataProperty(
        parameters,
        "providerId"
      )
    );
  }

  if (hasProviderProductId) {
    identities.push(
      readDataProperty(
        parameters,
        "providerProductId"
      )
    );
  }

  for (const identity of identities) {
    if (
      typeof identity !== "string" ||
      !identity.trim() ||
      identity.length > 512
    ) {
      throw new Error(
        "Invalid provider product identity."
      );
    }
  }

  if (
    identities.length === 2 &&
    identities[0] !== identities[1]
  ) {
    throw new Error(
      "Conflicting provider product identities."
    );
  }

  if (providerProductId === undefined) {
    if (identities.length > 0) {
      throw new Error(
        "Provider product metadata is required."
      );
    }

    return;
  }

  if (
    typeof providerProductId !== "string" ||
    !providerProductId.trim() ||
    providerProductId.length > 512 ||
    identities.length === 0 ||
    identities.some(
      (identity) =>
        identity !== providerProductId
    )
  ) {
    throw new Error(
      "Provider product identity does not match request parameters."
    );
  }
}

export type BuildProviderCacheKeyInput = {
  provider: string;
  resourceType: string;
  parameters: JsonObject;
  keyVersion?: number;
};

export function buildProviderCacheKey(
  input: BuildProviderCacheKeyInput
): ProviderRequestIdentity {
  const provider = validateIdentifier(
    input.provider,
    "name"
  );

  const resourceType = validateIdentifier(
    input.resourceType,
    "resource type"
  );

  const keyVersion =
    input.keyVersion ??
    PROVIDER_CACHE_KEY_VERSION;

  if (
    !Number.isSafeInteger(keyVersion) ||
    keyVersion < 1 ||
    keyVersion > 2147483647
  ) {
    throw new Error(
      "Invalid provider cache key version."
    );
  }

  const canonicalParameters =
    canonicalizeProviderParameters(
      input.parameters
    );

  /**
   * Preserve the original version-one
   * canonical identity field ordering.
   */
  const canonicalIdentity =
    `{"keyVersion":${keyVersion},` +
    `"parameters":${canonicalParameters},` +
    `"provider":${JSON.stringify(provider)},` +
    `"resourceType":${JSON.stringify(resourceType)}}`;

  const digest = createHash("sha256")
    .update(canonicalIdentity, "utf8")
    .digest("hex");

  return {
    provider,
    resourceType,
    cacheKey: `sha256:${digest}`,
    keyVersion,
  };
}

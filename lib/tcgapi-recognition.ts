import "server-only";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { buildProviderCacheKey, snapshotProviderPayload } from "./providers/cache-key";
import { ProviderServiceError } from "./providers/errors";
import { UniversalProviderService } from "./providers/service";
import { executeTcgapiRecognitionTransport, TCGAPI_RESOURCES } from "./providers/tcgapi-transport";

const service = new UniversalProviderService({ timeoutMs: 30000 });
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function text(value: unknown, max = 200): string | null {
  return typeof value === "string" && value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : null;
}
function positiveId(value: unknown): number | null {
  const id = typeof value === "string" && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : value;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}
function safeImage(value: unknown): string | null {
  const candidate = text(value, 2048);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === "https:" && !url.username && !url.password && !url.port ? url.href : null;
  } catch { return null; }
}
const aliases = new Map<string, string>([
  ["pokemon", "pokemon"], ["pokemontcg", "pokemon"],
  ["magic", "magic"], ["magicthegathering", "magic"], ["mtg", "magic"],
  ["yugioh", "yugioh"], ["yugiohtcg", "yugioh"],
  ["lorcana", "lorcana"], ["disneylorcana", "lorcana"],
  ["onepiece", "onepiece"], ["onepiececardgame", "onepiece"],
]);
function gameType(value: unknown): string | null {
  const game = object(value);
  if (!game) return null;
  const slug = text(game.slug, 100);
  const name = text(game.name, 100);
  const normalize = (input: string) => aliases.get(input.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "")) ?? null;
  const a = slug ? normalize(slug) : null;
  const b = name ? normalize(name) : null;
  if ((slug && !a) || (name && !b) || (a && b && a !== b)) return null;
  return a ?? b;
}
export function normalizeRecognitionResponse(payload: unknown) {
  const root = object(payload);
  const data = object(root?.data);
  if (!root || !data || root.ok === false) throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
  const status = text(data.status, 50);
  if (!status || !Array.isArray(data.candidates) || data.candidates.length > 50) throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
  const candidates = [];
  const seen = new Map<string, unknown>();
  for (const value of data.candidates) {
    const candidate = object(value);
    if (!candidate) continue;
    const cardId = positiveId(candidate.card_id);
    const tcgplayerId = positiveId(candidate.tcgplayer_id);
    const name = text(candidate.name);
    const number = text(candidate.number, 80);
    const setName = text(object(candidate.set)?.name);
    const game = gameType(candidate.game);
    const printing = text(candidate.suggested_printing, 100);
    if (!cardId || !name || !number || !setName || !game) continue;
    const rarity = text(candidate.rarity, 100);
    const image = safeImage(candidate.image_url);
    const normalized = {
      card_id: cardId,
      ...(tcgplayerId ? { tcgplayer_id: tcgplayerId } : {}),
      name, number,
      ...(rarity ? { rarity } : {}),
      ...(image ? { image_url: image } : {}),
      ...(printing ? { suggested_printing: printing } : {}),
      set: { name: setName }, game: { slug: game }, prices: [],
    };
    const identity = JSON.stringify([cardId, printing]);
    if (seen.has(identity)) {
      if (!isDeepStrictEqual(seen.get(identity), normalized)) throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
      continue;
    }
    seen.set(identity, normalized);
    candidates.push(normalized);
  }
  const needsRetake = status.toLowerCase() === "retake" || candidates.length === 0;
  const remaining = object(root.meta)?.scans_remaining;
  return {
    data: {
      status: needsRetake ? "retake" : "review",
      message: needsRetake ? "No supported card identified. Please scan again." : "Confirm the correct card before adding it.",
      candidates: needsRetake ? [] : candidates,
      warnings: [],
    },
    meta: {
      ...(typeof remaining === "number" && Number.isSafeInteger(remaining) && remaining >= 0 ? { scans_remaining: remaining } : {}),
    },
  };
}
export async function identifyTcgapiCard(image: Blob) {
  if (process.env.TCGAPI_PROVIDER_ENABLED !== "true" || process.env.TCGAPI_RECOGNITION_ENABLED !== "true") throw new ProviderServiceError("PROVIDER_DISABLED");
  if (process.env.TCGAPI_COMMERCIAL_ENABLED !== "true") throw new ProviderServiceError("REQUEST_NOT_AUTHORIZED");
  const configuredKey = process.env.TCG_API_KEY;
  const key = configuredKey?.trim();
  if (!key || /[\u0000-\u001f\u007f]/.test(configuredKey ?? "") || !/^[\x21-\x7e]+$/.test(key)) throw new ProviderServiceError("INFRASTRUCTURE_ERROR");
  if (!(image instanceof Blob) || image.size < 1 || image.size > 8 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(image.type)) throw new ProviderServiceError("INVALID_REQUEST");
  const parameters = { scanId: randomUUID() };
  const identity = buildProviderCacheKey({ provider: "tcgapi", resourceType: TCGAPI_RESOURCES.cardIdentification, parameters });
  const result = await service.execute({ ...identity, requestParameters: parameters, allowStale: false }, async context => {
    const response = await executeTcgapiRecognitionTransport(context, image);
    let payload;
    try { payload = snapshotProviderPayload(normalizeRecognitionResponse(response.payload)); }
    catch (error) {
      if (response.cooldown) throw new ProviderServiceError("RATE_LIMITED", { retryAt: response.cooldown.retryAt });
      throw error;
    }
    return { payload, responseStatus: response.responseStatus, cooldown: response.cooldown };
  });
  if (!result.ok) throw new ProviderServiceError(result.code, { retryAt: result.retryAt, upstreamStatus: result.upstreamStatus });
  if (result.source !== "provider-live" || result.cacheStored) throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
  const normalized = normalizeRecognitionResponse(result.payload);
  if (!isDeepStrictEqual(normalized, result.payload)) throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE");
  return normalized;
}

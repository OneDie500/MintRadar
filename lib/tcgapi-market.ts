import "server-only";
import { isDeepStrictEqual } from "node:util";
import { buildProviderCacheKey, snapshotProviderPayload } from "./providers/cache-key";
import { ProviderServiceError } from "./providers/errors";
import { UniversalProviderService } from "./providers/service";
import { executeTcgapiTransport, TCGAPI_RESOURCES } from "./providers/tcgapi-transport";

const service = new UniversalProviderService({ timeoutMs: 12000 });
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown) => (typeof v === "string" || (typeof v === "number" && Number.isSafeInteger(v))) && /^[1-9]\d{0,15}$/.test(String(v)) ? String(v) : null;
const price = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const date = (v: unknown) => typeof v === "string" && v.length <= 80 && Number.isFinite(Date.parse(v)) ? v : null;
const invalid = (): never => { throw new ProviderServiceError("INVALID_PROVIDER_RESPONSE"); };
export type MarketRow = { card_id: string; printing: string; market_price: number | null; low_price: number | null; market_price_as_of: string | null; last_updated_at: string | null };
function rows(value: unknown, providerId: string): MarketRow[] {
  const list = Array.isArray(value) ? value : object(value) ? [value] : invalid();
  if (list.length > 500) invalid();
  return list.map((row: unknown) => {
    if (!object(row)) return invalid();
    if (id(row.card_id) !== providerId || typeof row.printing !== "string" || !row.printing.trim() || row.printing.length > 100 || /[\u0000-\u001f\u007f]/.test(row.printing)) return invalid();
    return { card_id: providerId, printing: row.printing.trim(), market_price: price(row.market_price), low_price: price(row.low_price), market_price_as_of: date(row.market_price_as_of), last_updated_at: date(row.last_updated_at) };
  });
}
function resolution(value: unknown, tcgplayerId: string) {
  if (!object(value)) return invalid();
  const providerId = id(value.id);
  if (!providerId || id(value.tcgplayer_id) !== tcgplayerId) return invalid();
  let image_url: string | null = null;
  if (typeof value.image_url === "string") {
    try { const url = new URL(value.image_url); if (url.protocol === "https:" && !url.username && !url.password && !url.port) image_url = url.href; } catch { /* omit invalid image */ }
  }
  return { id: providerId, tcgplayer_id: tcgplayerId, image_url };
}
export function requireMarketAccess(commercial = true) {
  if (process.env.TCGAPI_PROVIDER_ENABLED !== "true" || process.env.TCGAPI_MARKET_PRICES_ENABLED !== "true") throw new ProviderServiceError("PROVIDER_DISABLED");
  if ((commercial || process.env.NODE_ENV !== "development") && process.env.TCGAPI_COMMERCIAL_ENABLED !== "true") throw new ProviderServiceError("REQUEST_NOT_AUTHORIZED");
  const key = process.env.TCG_API_KEY;
  if (!key || /[\u0000-\u001f\u007f]/.test(key) || !/^[\x21-\x7e]+$/.test(key.trim())) throw new ProviderServiceError("INFRASTRUCTURE_ERROR");
}
export async function getMarketRows(providerId: string): Promise<MarketRow[]> {
  requireMarketAccess();
  if (id(providerId) !== providerId) throw new ProviderServiceError("INVALID_REQUEST");
  const parameters = { providerId };
  const identity = buildProviderCacheKey({ provider: "tcgapi", resourceType: TCGAPI_RESOURCES.marketPrices, parameters });
  const result = await service.execute({ ...identity, requestParameters: parameters, providerProductId: providerId, allowStale: false }, async context => {
    const response = await executeTcgapiTransport(context);
    const data = object(response.payload) ? response.payload.data : undefined;
    let normalized: MarketRow[];
    try { normalized = rows(data, providerId); } catch (error) { if (response.cooldown) throw new ProviderServiceError("RATE_LIMITED", { retryAt: response.cooldown.retryAt }); throw error; }
    return { payload: snapshotProviderPayload(normalized), responseStatus: response.responseStatus, providerProductId: providerId, ...(response.cooldown ? { cooldown: response.cooldown } : {}) };
  });
  if (!result.ok) throw new ProviderServiceError(result.code, { retryAt: result.retryAt, upstreamStatus: result.upstreamStatus });
  const checked = rows(result.payload, providerId);
  if (!isDeepStrictEqual(checked, result.payload)) return invalid();
  return checked;
}
export async function resolveTcgplayer(tcgplayerId: string) {
  requireMarketAccess(false);
  if (!/^[1-9]\d{0,11}$/.test(tcgplayerId)) throw new ProviderServiceError("INVALID_REQUEST");
  const parameters = { tcgplayerId };
  const identity = buildProviderCacheKey({ provider: "tcgapi", resourceType: TCGAPI_RESOURCES.tcgplayerResolution, parameters });
  const result = await service.execute({ ...identity, requestParameters: parameters, allowStale: false }, async context => {
    const response = await executeTcgapiTransport(context);
    let normalized;
    try { normalized = resolution(object(response.payload) ? response.payload.data : undefined, tcgplayerId); } catch (error) { if (response.cooldown) throw new ProviderServiceError("RATE_LIMITED", { retryAt: response.cooldown.retryAt }); throw error; }
    return { payload: snapshotProviderPayload(normalized), responseStatus: response.responseStatus, ...(response.cooldown ? { cooldown: response.cooldown } : {}) };
  });
  if (!result.ok) throw new ProviderServiceError(result.code, { retryAt: result.retryAt, upstreamStatus: result.upstreamStatus });
  const checked = resolution(result.payload, tcgplayerId);
  if (!isDeepStrictEqual(checked, result.payload)) return invalid();
  return checked;
}
export function marketErrorStatus(error: unknown): number {
  if (!(error instanceof ProviderServiceError)) return 502;
  if (["PROVIDER_DISABLED", "POLICY_MISSING", "LICENSING_NOT_VERIFIED", "REQUEST_NOT_AUTHORIZED", "POLICY_CHANGED"].includes(error.code)) return 403;
  if (["RATE_LIMITED", "QUOTA_DENIED"].includes(error.code)) return 429;
  if (error.code === "INVALID_REQUEST") return 400;
  if (error.code === "INFRASTRUCTURE_ERROR") return 503;
  return error.upstreamStatus === 402 || error.upstreamStatus === 403 || error.upstreamStatus === 404 ? error.upstreamStatus : 502;
}

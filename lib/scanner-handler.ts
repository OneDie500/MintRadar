import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getVendorMemberships } from "./active-vendor";
import { identifyTcgapiCard } from "./tcgapi-recognition";
import { ProviderServiceError } from "./providers/errors";

const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_BODY = MAX_IMAGE + 65536;
function fail(error: string, status: number, code: string, retryAt?: string | null) {
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (retryAt && Number.isFinite(Date.parse(retryAt))) headers["Retry-After"] = String(Math.max(1, Math.ceil((Date.parse(retryAt) - Date.now()) / 1000)));
  return NextResponse.json({ ok: false, error, code }, { status, headers });
}
type Dependencies = {
  authorize: (token: string, vendorId: string) => Promise<"authorized" | "unauthorized" | "forbidden">;
  identify: typeof identifyTcgapiCard;
  enabled: () => boolean;
  uploadTimeoutMs: number;
};
const defaults: Dependencies = {
  async authorize(token, vendorId) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) throw new Error("Missing configuration");
    const db = createClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) return "unauthorized";
    const memberships = await getVendorMemberships(db, user.id);
    if (!memberships.some(m => m.vendor_id === vendorId && m.vendor?.id === vendorId)) return "forbidden";
    return "authorized";
  },
  identify: identifyTcgapiCard,
  enabled: () => process.env.TCGAPI_PROVIDER_ENABLED === "true" && process.env.TCGAPI_RECOGNITION_ENABLED === "true" && process.env.TCGAPI_COMMERCIAL_ENABLED === "true",
  uploadTimeoutMs: 15000,
};
export function createScannerHandler(overrides: Partial<Dependencies> = {}) {
 const deps = { ...defaults, ...overrides };
 return async function POST(request: Request) {
  try {
    const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!token || token.length > 8192) return fail("Sign in to scan cards.", 401, "UNAUTHORIZED");
    const vendorId = request.headers.get("x-mintradar-vendor-id") ?? "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(vendorId)) return fail("Select an active vendor.", 400, "INVALID_VENDOR");
    if (!deps.enabled()) return fail("Card recognition is currently unavailable. Use manual comping.", 403, "PROVIDER_DISABLED");
    const authorization = await deps.authorize(token, vendorId);
    if (authorization === "unauthorized") return fail("Sign in again to scan cards.", 401, "UNAUTHORIZED");
    if (authorization !== "authorized") return fail("You do not have access to this vendor.", 403, "FORBIDDEN");
    const contentType = request.headers.get("content-type") ?? "";
    if (!/^multipart\/form-data\s*;/i.test(contentType)) return fail("Upload a card image.", 415, "INVALID_REQUEST");
    const length = request.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY)) return fail("Image upload is too large.", 413, "INVALID_REQUEST");
    if (!request.body) return fail("Image required.", 400, "INVALID_REQUEST");
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("UPLOAD_TIMEOUT")), deps.uploadTimeoutMs);
      abort = () => reject(new Error("UPLOAD_ABORTED"));
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) abort();
    });
    try {
      while (true) {
        const { done, value } = await Promise.race([reader.read(), interrupted]);
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY) { void reader.cancel().catch(() => {}); return fail("Image upload is too large.", 413, "INVALID_REQUEST"); }
        chunks.push(value);
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      return fail("Image upload interrupted. Try again.", error instanceof Error && error.message === "UPLOAD_TIMEOUT" ? 408 : 400, "INVALID_REQUEST");
    } finally {
      clearTimeout(timer);
      if (abort) request.signal.removeEventListener("abort", abort);
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    let form: FormData;
    try { form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData(); }
    catch { return fail("Invalid image upload.", 400, "INVALID_REQUEST"); }
    const image = form.get("image");
    if (!(image instanceof Blob) || form.getAll("image").length !== 1 || Array.from(form.keys()).length !== 1 || image.size < 1 || image.size > MAX_IMAGE || !["image/jpeg", "image/png", "image/webp"].includes(image.type)) return fail("Upload one JPEG, PNG or WebP image up to 8 MB.", 400, "INVALID_REQUEST");
    const result = await deps.identify(image);
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ProviderServiceError) {
      const status = error.code === "INVALID_REQUEST" ? 400 : ["PROVIDER_DISABLED", "POLICY_MISSING", "LICENSING_NOT_VERIFIED", "REQUEST_NOT_AUTHORIZED", "POLICY_CHANGED", "LEASE_INVALIDATED"].includes(error.code) ? 403 : ["RATE_LIMITED", "QUOTA_DENIED"].includes(error.code) ? 429 : error.code === "PROVIDER_TIMEOUT" ? 504 : error.code === "INFRASTRUCTURE_ERROR" || error.code === "LEASE_UNAVAILABLE" ? 503 : 502;
      return fail(error.message, status, error.code, error.retryAt);
    }
    return fail("Scanner temporarily unavailable.", 503, "INFRASTRUCTURE_ERROR");
  }
}

}

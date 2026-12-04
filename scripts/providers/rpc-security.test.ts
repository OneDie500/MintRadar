import assert from "node:assert/strict";
import { callProviderRpc, ProviderRpcError, PROVIDER_RPC_TIMEOUT_MS } from "../../lib/providers/supabase-rpc";

const keys = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"] as const;
const saved = keys.map(k => process.env[k]);
const originalFetch = globalThis.fetch;
const origin = "https://fictional-provider-test.invalid";
const secret = "fictional-service-role-test-key";
const rpc = () => callProviderRpc("read_provider_cache_policy", { p_provider: "fictional", p_resource_type: "market_price" });
let calls: { url: string; init?: RequestInit }[] = [];
let handler: typeof fetch;
let passed = 0, failed = 0, unexpected = 0;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
function configure(url = origin, key = secret, anon = "fictional-anon") {
  process.env[keys[0]] = url;
  process.env[keys[1]] = key;
  process.env[keys[2]] = anon;
}
async function test(name: string, fn: () => Promise<void>) {
  calls = [];
  handler = async () => json({ enabled: true });
  try { await fn(); passed++; console.log("PASS - " + name); }
  catch (e) { failed++; console.error("FAIL - " + name, e); }
}
async function rejectsCode(code: string) {
  await assert.rejects(rpc(), (e: unknown) => e instanceof ProviderRpcError && e.code === code);
}
async function main() {
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== origin + "/rest/v1/rpc/read_provider_cache_policy") {
      unexpected++;
      throw new Error("Unexpected mocked destination");
    }
    calls.push({ url, init });
    return handler(input, init);
  };
  try {
    await test("Missing configuration rejected", async () => {
      configure(); delete process.env[keys[1]];
      await rejectsCode("MISSING_CONFIGURATION"); assert.equal(calls.length, 0);
    });
    for (const url of ["http://fictional-provider-test.invalid", "not-a-url", "https://user:pass@fictional-provider-test.invalid", origin + "/path", origin + "?x=1", origin + "#fragment"]) {
      await test("Invalid URL rejected: " + url, async () => {
        configure(url); await rejectsCode("INVALID_CONFIGURATION"); assert.equal(calls.length, 0);
      });
    }
    await test("Publishable key rejected", async () => {
      configure(origin, "sb_publishable_fictional"); await rejectsCode("INVALID_CONFIGURATION"); assert.equal(calls.length, 0);
    });
    await test("Anonymous key rejected", async () => {
      configure(origin, "fictional-anon"); await rejectsCode("INVALID_CONFIGURATION"); assert.equal(calls.length, 0);
    });
    configure();
    await test("Successful RPC returns data", async () => {
      assert.deepEqual(await rpc(), { enabled: true }); assert.equal(calls.length, 1);
    });
    await test("Exact endpoint, POST, JSON body and no-store", async () => {
      await rpc(); assert.equal(calls.length, 1);
      const init = calls[0].init;
      assert.equal(init?.method, "POST"); assert.equal(init?.cache, "no-store");
      assert.deepEqual(JSON.parse(String(init?.body)), { p_provider: "fictional", p_resource_type: "market_price" });
    });
    await test("Only fictional privileged credential sent", async () => {
      await rpc(); const h = new Headers(calls[0].init?.headers);
      assert.equal(h.get("apikey"), secret); assert.equal(h.get("authorization"), "Bearer " + secret);
      assert.ok(!JSON.stringify([...h.entries()]).includes("fictional-anon"));
    });
    await test("Abort signal supplied", async () => {
      await rpc(); assert.ok(calls[0].init?.signal); assert.equal(calls[0].init?.signal?.aborted, false);
    });
    await test("Database error sanitized, safe code retained", async () => {
      handler = async () => json({ code: "42501", message: secret, details: secret, hint: secret }, 403);
      await assert.rejects(rpc(), (e: unknown) => e instanceof ProviderRpcError && e.code === "42501" && !JSON.stringify(e).includes(secret) && !e.message.includes(secret));
      assert.equal(calls.length, 1);
    });
    await test("Unsafe database error code sanitized", async () => {
      handler = async () => json({ code: "private secret!", message: secret }, 400);
      await rejectsCode("RPC_FAILED"); assert.equal(calls.length, 1);
    });
    await test("HTTP 503 does not retry POST", async () => {
      handler = async () => json({ code: "UNAVAILABLE", message: secret }, 503);
      await assert.rejects(rpc(), ProviderRpcError); assert.equal(calls.length, 1);
    });
    await test("Transport rejection sanitized without retry", async () => {
      handler = async () => { throw new Error(secret); };
      await assert.rejects(rpc(), (e: unknown) => e instanceof ProviderRpcError && !e.message.includes(secret) && !JSON.stringify(e).includes(secret));
      assert.equal(calls.length, 1);
    });
    await test("Cooperative transport timeout aborts signal", async () => {
      let aborted = false;
      handler = async (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }, { once: true });
      });
      const start = performance.now();
      await rejectsCode("RPC_TIMEOUT");
      assert.ok(performance.now() - start >= PROVIDER_RPC_TIMEOUT_MS - 100);
      assert.equal(aborted, true); assert.equal(calls.length, 1);
    });
    await test("Noncooperative transport cannot return late success", async () => {
      let finish: (() => void) | undefined;
      handler = async () => new Promise<Response>(resolve => { finish = () => resolve(json({ late: true })); });
      try { await rejectsCode("RPC_TIMEOUT"); assert.equal(calls.length, 1); assert.equal(calls[0].init?.signal?.aborted, true); }
      finally { finish?.(); }
    });
    await test("Subsequent request succeeds after timeout", async () => {
      assert.deepEqual(await rpc(), { enabled: true }); assert.equal(calls.length, 1);
    });
    await test("No unexpected destinations", async () => { assert.equal(unexpected, 0); });
  } finally {
    globalThis.fetch = originalFetch;
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  }
  console.log(`\\n===== RPC SECURITY TEST SUMMARY =====\\nTotal tests: ${passed + failed}\\nPassed: ${passed}\\nFailed: ${failed}\\nUnexpected destinations: ${unexpected}`.replace(/\\n/g, "\n"));
  if (failed || unexpected) process.exitCode = 1;
  else console.log("PASS - ALL RPC SECURITY TESTS");
}
main().catch(e => { console.error(e); process.exitCode = 1; });

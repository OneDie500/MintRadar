import "server-only";
import assert from "node:assert/strict";
import { identifyTcgapiCard, normalizeRecognitionResponse } from "../../lib/tcgapi-recognition";
import { UniversalProviderService } from "../../lib/providers/service";
import { ProviderServiceError, providerFailure } from "../../lib/providers/errors";
import type { ProviderServiceResult } from "../../lib/providers/types";

const originalExecute = UniversalProviderService.prototype.execute;
const originalFetch = globalThis.fetch;
const keys = ["TCGAPI_PROVIDER_ENABLED", "TCGAPI_RECOGNITION_ENABLED", "TCGAPI_COMMERCIAL_ENABLED", "TCG_API_KEY"] as const;
const originalEnv = keys.map(key => process.env[key]);
const candidate = { card_id: 12345, tcgplayer_id: 67890, name: "Fictional Card", number: "001", set: { name: "Test Set" }, game: { slug: "pokemon" }, suggested_printing: "Holofoil", prices: [{ market_price: 999 }] };
const fixture = (candidates: unknown[] = [candidate], status = "matched") => ({ data: { status, candidates }, meta: { scans_remaining: 5 } });
const jpeg = new Blob([new Uint8Array([255,216,255,224,0,0,0,0,0,0,0,0])], {type:"image/jpeg"});
let body: unknown = fixture();
let status = 200;
let calls = 0, executions = 0, passed = 0, failed = 0;
let forced: ProviderServiceError | undefined;
let source: "provider-live" | "cache-fresh" = "provider-live";
let stored = false;
let cooldown = false;
const scanIds = new Set<string>();
function reset() {
  process.env.TCGAPI_PROVIDER_ENABLED = "true";
  process.env.TCGAPI_RECOGNITION_ENABLED = "true";
  process.env.TCGAPI_COMMERCIAL_ENABLED = "true";
  process.env.TCG_API_KEY = "fictional-test-key";
  body = fixture(); status = 200; calls = 0; executions = 0; forced = undefined; source = "provider-live"; stored = false; cooldown = false;
}
async function test(name: string, fn: () => unknown) {
  reset();
  try { await fn(); passed++; console.log(`PASS - ${name}`); }
  catch (error) { failed++; console.error(`FAIL - ${name}`, error); }
}
const rejects = (fn: () => Promise<unknown>, code: string) => assert.rejects(fn, (e: unknown) => e instanceof ProviderServiceError && e.code === code);
async function main() {
  globalThis.fetch = async (input, init) => {
    calls++;
    assert.equal(String(input), "https://api.tcgapi.dev/v1/identify");
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("X-API-Key"), "fictional-test-key");
    assert.equal(init?.redirect, "error");
    assert.ok(init?.body instanceof FormData);
    assert.ok(init.body.get("image") instanceof Blob);
    return new Response(JSON.stringify(body), {status, headers: {"Content-Type":"application/json", "Retry-After":"120"}});
  };
  UniversalProviderService.prototype.execute = async function(request, adapter): Promise<ProviderServiceResult> {
    executions++;
    assert.equal(request.provider,"tcgapi"); assert.equal(request.resourceType,"card_identification");
    assert.equal(request.allowStale,false); assert.equal(request.providerProductId,undefined);
    const params = request.requestParameters!;
    assert.deepEqual(Object.keys(params),["scanId"]);
    assert.match(String(params.scanId), /^[0-9a-f-]{36}$/i);
    assert.ok(!scanIds.has(String(params.scanId))); scanIds.add(String(params.scanId));
    if (forced) return providerFailure(request,forced);
    try {
      const result = await adapter({request,signal:new AbortController().signal});
      cooldown = Boolean(result.cooldown);
      return {ok:true,provider:request.provider,resourceType:request.resourceType,source,payload:result.payload,responseStatus:result.responseStatus,providerProductId:null,providerDataAsOf:null,fetchedAt:new Date().toISOString(),cacheStored:stored,refreshRequired:false};
    } catch (e) { if (e instanceof ProviderServiceError) return providerFailure(request,e); throw e; }
  };
  try {
    await test("Valid recognition and pricing isolation", async()=>{const r=await identifyTcgapiCard(jpeg);assert.equal(r.data.candidates[0].card_id,12345);assert.deepEqual(r.data.candidates[0].prices,[]);assert.equal(calls,1);});
    await test("Unique scan identity",async()=>{await identifyTcgapiCard(jpeg);await identifyTcgapiCard(jpeg);assert.equal(calls,2);});
    await test("Identical candidates deduplicated",()=>assert.equal(normalizeRecognitionResponse(fixture([candidate,candidate])).data.candidates.length,1));
    await test("Conflicting candidates rejected",()=>assert.throws(()=>normalizeRecognitionResponse(fixture([candidate,{...candidate,name:"Different"}]))));
    await test("Unsupported game withheld",()=>assert.equal(normalizeRecognitionResponse(fixture([{...candidate,game:{slug:"unknown"}}])).data.status,"retake"));
    await test("Conflicting game withheld",()=>assert.equal(normalizeRecognitionResponse(fixture([{...candidate,game:{slug:"pokemon",name:"Magic"}}])).data.status,"retake"));
    await test("Invalid ID withheld",()=>assert.equal(normalizeRecognitionResponse(fixture([{...candidate,card_id:-1}])).data.candidates.length,0));
    await test("Missing number withheld",()=>assert.equal(normalizeRecognitionResponse(fixture([{...candidate,number:""}])).data.candidates.length,0));
    await test("Unsafe image omitted",()=>assert.equal(normalizeRecognitionResponse(fixture([{...candidate,image_url:"http://example.com/card.jpg"}])).data.candidates[0].image_url,undefined));
    await test("Retake discards candidates",()=>assert.deepEqual(normalizeRecognitionResponse(fixture([candidate],"retake")).data.candidates,[]));
    await test("Malformed response rejected",()=>assert.throws(()=>normalizeRecognitionResponse({data:{status:"matched"}})));
    await test("Disabled provider",async()=>{process.env.TCGAPI_PROVIDER_ENABLED="false";await rejects(()=>identifyTcgapiCard(jpeg),"PROVIDER_DISABLED");assert.equal(executions,0);});
    await test("Recognition flag",async()=>{process.env.TCGAPI_RECOGNITION_ENABLED="false";await rejects(()=>identifyTcgapiCard(jpeg),"PROVIDER_DISABLED");assert.equal(executions,0);});
    await test("Commercial authorization",async()=>{process.env.TCGAPI_COMMERCIAL_ENABLED="false";await rejects(()=>identifyTcgapiCard(jpeg),"REQUEST_NOT_AUTHORIZED");assert.equal(executions,0);});
    await test("Missing key",async()=>{delete process.env.TCG_API_KEY;await rejects(()=>identifyTcgapiCard(jpeg),"INFRASTRUCTURE_ERROR");assert.equal(executions,0);});
    await test("Empty image",async()=>{await rejects(()=>identifyTcgapiCard(new Blob([],{type:"image/jpeg"})),"INVALID_REQUEST");assert.equal(executions,0);});
    await test("Unsupported MIME",async()=>{await rejects(()=>identifyTcgapiCard(new Blob(["test"],{type:"image/gif"})),"INVALID_REQUEST");assert.equal(executions,0);});
    await test("Oversized image",async()=>{await rejects(()=>identifyTcgapiCard(new Blob([new Uint8Array(8*1024*1024+1)],{type:"image/jpeg"})),"INVALID_REQUEST");assert.equal(executions,0);});
    await test("Invalid image signature",async()=>{await rejects(()=>identifyTcgapiCard(new Blob(["not a jpeg"],{type:"image/jpeg"})),"INVALID_REQUEST");assert.equal(calls,0);});
    await test("Cached recognition rejected",async()=>{source="cache-fresh";await rejects(()=>identifyTcgapiCard(jpeg),"INVALID_PROVIDER_RESPONSE");});
    await test("Stored recognition rejected",async()=>{stored=true;await rejects(()=>identifyTcgapiCard(jpeg),"INVALID_PROVIDER_RESPONSE");});
    await test("Quota denial prevents transport",async()=>{forced=new ProviderServiceError("QUOTA_DENIED");await rejects(()=>identifyTcgapiCard(jpeg),"QUOTA_DENIED");assert.equal(calls,0);});
    await test("HTTP 429 preserved",async()=>{status=429;await rejects(()=>identifyTcgapiCard(jpeg),"RATE_LIMITED");assert.equal(calls,1);});
    await test("Successful exhaustion signals cooldown",async()=>{body={...fixture(),rate_limit:{daily_remaining:0}};await identifyTcgapiCard(jpeg);assert.equal(cooldown,true);});
    await test("Malformed exhausted response preserves rate limit",async()=>{body={rate_limit:{daily_remaining:0}};await rejects(()=>identifyTcgapiCard(jpeg),"RATE_LIMITED");});
  } finally {
    globalThis.fetch=originalFetch; UniversalProviderService.prototype.execute=originalExecute;
    keys.forEach((key,i)=>{const value=originalEnv[i];if(value===undefined)delete process.env[key];else process.env[key]=value;});
  }
  console.log(`\nPASSED: ${passed}\nFAILED: ${failed}\nTOTAL: ${passed+failed}\nReal external requests: 0 (mocked fetch)\nReal Supabase requests: 0 (mocked service)`);
  if(failed) process.exitCode=1;
}
void main().catch(error=>{console.error(error);process.exitCode=1;});

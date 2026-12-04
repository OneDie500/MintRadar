import assert from "node:assert/strict";
import { createScannerHandler } from "../../lib/scanner-handler";
import { ProviderServiceError } from "../../lib/providers/errors";
const vendor = "12345678-1234-1234-1234-123456789abc";
const headers = { authorization: "Bearer fictional-token", "x-mintradar-vendor-id": vendor };
let calls = 0, authCalls = 0, passed = 0;
type Options = NonNullable<Parameters<typeof createScannerHandler>[0]>;
const fixture: Awaited<ReturnType<NonNullable<Options["identify"]>>> = { data: { status: "retake", message: "Retake", candidates: [], warnings: [] }, meta: {} };
function handler(options: Options = {}) {
  return createScannerHandler({ enabled: () => true, authorize: async (token, id) => { authCalls++; assert.equal(token, "fictional-token"); assert.equal(id, vendor); return "authorized"; }, identify: async () => { calls++; return fixture; }, ...options });
}
function form() { const f = new FormData(); f.append("image", new Blob([new Uint8Array([255,216,255,0])], {type:"image/jpeg"}), "card.jpg"); return f; }
function req(body: BodyInit | null = form(), extra: Record<string,string> = {}) { return new Request("https://example.invalid/api/scanner/identify", {method:"POST", headers:{...headers,...extra},body}); }
async function check(name: string, request: Request, status: number, options: Options = {}, expectedCalls = 0, expectedAuth?: number) {
  calls = 0; authCalls = 0;
  const response = await handler(options)(request);
  assert.equal(response.status,status,name); assert.equal(response.headers.get("cache-control"),"no-store");
  assert.equal((await response.json()).ok,status===200); assert.equal(calls,expectedCalls);
  if(expectedAuth !== undefined) assert.equal(authCalls,expectedAuth);
  passed++; console.log("PASS - " + name);
}
async function main() {
 await check("Missing token",req(form(),{authorization:""}),401,{},0,0);
 await check("Malformed token",req(form(),{authorization:"Basic abc"}),401,{},0,0);
 await check("Oversized token",req(form(),{authorization:"Bearer "+"a".repeat(8193)}),401,{},0,0);
 await check("Invalid vendor",req(form(),{"x-mintradar-vendor-id":"bad"}),400,{},0,0);
 await check("Disabled before auth",req(),403,{enabled:()=>false},0,0);
 await check("Invalid session",req(),401,{authorize:async()=>"unauthorized"});
 await check("Forbidden membership",req(),403,{authorize:async()=>"forbidden"});
 await check("Auth infrastructure failure",req(),503,{authorize:async()=>{throw new Error("private detail");}});
 await check("Wrong content type",req("abc"),415);
 await check("Oversized declared body",req(form(),{"content-length":"99999999"}),413);
 await check("Oversized actual body",req(new Uint8Array(8*1024*1024+65537),{"content-type":"multipart/form-data; boundary=x"}),413);
 await check("Missing body",req(null,{"content-type":"multipart/form-data; boundary=x"}),400);
 await check("Malformed multipart",req("bad",{"content-type":"multipart/form-data; boundary=x"}),400);
 await check("Missing image",req(new FormData()),400);
 const duplicate=form(); duplicate.append("image",new Blob(["x"],{type:"image/jpeg"}),"x.jpg"); await check("Duplicate image",req(duplicate),400);
 const extra=form(); extra.append("extra","x"); await check("Extra field",req(extra),400);
 const wrong=new FormData(); wrong.append("image",new Blob(["x"],{type:"text/plain"}),"x.txt"); await check("Wrong MIME",req(wrong),400);
 const empty=new FormData(); empty.append("image",new Blob([],{type:"image/jpeg"}),"x.jpg"); await check("Empty image",req(empty),400);
 await check("Authorized recognition",req(),200,{},1,1);
 await check("Quota denied",req(),429,{identify:async()=>{throw new ProviderServiceError("QUOTA_DENIED");}});
 await check("Provider timeout",req(),504,{identify:async()=>{throw new ProviderServiceError("PROVIDER_TIMEOUT");}});
 await check("Provider infrastructure failure",req(),503,{identify:async()=>{throw new ProviderServiceError("INFRASTRUCTURE_ERROR");}});
 const stalled=new ReadableStream<Uint8Array>({pull(){return new Promise<void>(()=>{});}});
 const init: RequestInit & {duplex:string}={method:"POST",headers:{...headers,"content-type":"multipart/form-data; boundary=x"},body:stalled,duplex:"half"};
 await check("Stalled upload timeout",new Request("https://example.invalid",init),408,{uploadTimeoutMs:20});
 console.log(`PASSED: ${passed}\nFAILED: 0\nTOTAL: ${passed}`);
}
main().catch(error=>{console.error(error);process.exitCode=1;});

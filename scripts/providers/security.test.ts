import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildProviderCacheKey, canonicalizeProviderParameters as canonical, snapshotProviderParameters as snapshot, snapshotProviderPayload as payload, assertProviderProductIdentity as identity, PROVIDER_JSON_LIMITS as limits } from '../../lib/providers/cache-key';
import { callProviderRpc, ProviderRpcError, type ProviderRpcName } from '../../lib/providers/supabase-rpc';
import type { JsonObject, JsonValue } from '../../lib/providers/types';

let passed = 0, failed = 0, networkAttempts = 0;
const originalFetch = globalThis.fetch;
async function test(name: string, run: () => void | Promise<void>) {
  try { await run(); passed++; console.log(`PASS - ${name}`); }
  catch (error) { failed++; console.error(`FAIL - ${name}`, error); }
}
async function main() {
  globalThis.fetch = async () => { networkAttempts++; throw new Error('Network forbidden'); };
  try {
    await test('Object getters rejected without execution', () => { let invoked = false; assert.throws(() => canonical({get secret(){invoked=true; return 'secret';}})); assert.equal(invoked,false); });
    await test('Object setters rejected', () => { const o = {}; Object.defineProperty(o,'value',{enumerable:true,set(_v:unknown){}}); assert.throws(()=>canonical(o)); });
    await test('Hidden properties rejected', () => { const o = {}; Object.defineProperty(o,'hidden',{value:true}); assert.throws(()=>canonical(o)); });
    await test('Symbol properties rejected', () => { assert.throws(()=>canonical({visible:true,[Symbol('hidden')]:true})); });
    await test('Additional array properties rejected', () => { assert.throws(()=>canonical({input:Object.assign([1,2,3],{extra:true})})); });
    await test('Array getters rejected without execution', () => { let invoked=false; const a=[1]; Object.defineProperty(a,'0',{enumerable:true,get(){invoked=true;return 1;}}); assert.throws(()=>canonical({input:a})); assert.equal(invoked,false); });
    for(const key of ['__proto__','constructor','prototype']) await test(`Unsafe property rejected: ${key}`,()=>{assert.throws(()=>canonical(JSON.parse(`{"${key}":{"unsafe":true}}`) as JsonObject));});
    await test('Excessive nesting rejected',()=>{let o:JsonObject={};for(let i=0;i<limits.maxDepth+2;i++)o={nested:o};assert.throws(()=>canonical(o));});
    await test('Excessive parameter size rejected',()=>{assert.throws(()=>canonical({value:'x'.repeat(limits.maxParameterBytes)}));});
    await test('Parameter size includes JSON overhead',()=>{const value='x'.repeat(limits.maxParameterBytes-12);assert.equal(Buffer.byteLength(canonical({value}),'utf8'),limits.maxParameterBytes);assert.throws(()=>canonical({value:value+'x'}));});
    await test('UTF-8 multibyte limits',()=>{assert.throws(()=>canonical({value:'é'.repeat(limits.maxParameterBytes)}));});
    await test('Excessive payload size rejected',()=>{assert.throws(()=>payload('x'.repeat(limits.maxPayloadBytes)));});
    await test('Excessive node count rejected',()=>{assert.throws(()=>payload(new Array(limits.maxNodes).fill(null)));});
    await test('Payload getters rejected without execution',()=>{let invoked=false;assert.throws(()=>payload({get price(){invoked=true;return 25;}}));assert.equal(invoked,false);});
    await test('Request snapshot detached',()=>{const o={card:{id:'12345'}};const s=snapshot(o);o.card.id='99999';assert.deepEqual(s,{card:{id:'12345'}});});
    await test('Request snapshot recursively frozen',()=>{const s=snapshot({nested:{values:[{price:25}]}});const n=s.nested as JsonObject;const a=n.values as JsonValue[];for(const o of [s,n,a,a[0]])assert.equal(Object.isFrozen(o),true);});
    await test('Frozen parameters cannot be overwritten',()=>{const s=snapshot({providerId:'12345'});assert.equal(Reflect.set(s,'providerId','99999'),false);assert.equal(s.providerId,'12345');});
    await test('Payload snapshot detached',()=>{const o={prices:[{market:25}]};const s=payload(o);o.prices[0].market=999;assert.deepEqual(s,{prices:[{market:25}]});});
    await test('Exact providerId accepted',()=>{assert.doesNotThrow(()=>identity({providerId:'12345'},'12345'));});
    await test('Exact providerProductId accepted',()=>{assert.doesNotThrow(()=>identity({providerProductId:'12345'},'12345'));});
    await test('Matching aliases accepted',()=>{assert.doesNotThrow(()=>identity({providerId:'12345',providerProductId:'12345'},'12345'));});
    await test('Mismatched identity rejected',()=>{assert.throws(()=>identity({providerId:'12345'},'99999'));});
    await test('Conflicting aliases rejected',()=>{assert.throws(()=>identity({providerId:'12345',providerProductId:'99999'},'12345'));});
    await test('Unbound metadata rejected',()=>{assert.throws(()=>identity({printing:'Normal'},'12345'));});
    await test('Missing metadata rejected',()=>{assert.throws(()=>identity({providerId:'12345'}));});
    await test('Identity casing significant',()=>{assert.throws(()=>identity({providerId:'ABC123'},'abc123'));});
    await test('Non-product searches supported',()=>{assert.doesNotThrow(()=>identity({query:'Charizard',page:1}));});
    await test('Version-one hash preserved',()=>{const text='{"keyVersion":1,"parameters":{"listingType":"raw","printing":"Normal","providerId":"12345"},"provider":"simulated_provider","resourceType":"market_price"}';const expected='sha256:'+createHash('sha256').update(text,'utf8').digest('hex');assert.equal(buildProviderCacheKey({provider:'simulated_provider',resourceType:'market_price',parameters:{providerId:'12345',printing:'Normal',listingType:'raw'}}).cacheKey,expected);});
    const code=(expected:string)=>(e:unknown)=>e instanceof ProviderRpcError && e.code===expected;
    await test('Unauthorized RPC rejected',async()=>{await assert.rejects(callProviderRpc('unauthorized_rpc' as ProviderRpcName,{}),code('RPC_NOT_ALLOWED'));});
    await test('Invalid RPC parameter names rejected',async()=>{await assert.rejects(callProviderRpc('read_provider_cache_policy',{provider:'simulated_provider'}),code('INVALID_PARAMETERS'));});
    await test('Undefined RPC parameters rejected',async()=>{await assert.rejects(callProviderRpc('read_provider_cache_policy',{p_provider:undefined}),code('INVALID_PARAMETERS'));});
    await test('RPC getters rejected without execution',async()=>{let invoked=false;await assert.rejects(callProviderRpc('read_provider_cache_policy',{get p_provider(){invoked=true;return 'simulated_provider';}}),code('INVALID_PARAMETERS'));assert.equal(invoked,false);});
    await test('No network access',()=>{assert.equal(networkAttempts,0);});
  } finally {globalThis.fetch=originalFetch;}
  console.log('\n===== SECURITY TEST SUMMARY =====');
  console.log(`Total tests: ${passed+failed}\nPassed: ${passed}\nFailed: ${failed}\nNetwork attempts: ${networkAttempts}`);
  if(failed || networkAttempts) process.exitCode=1; else console.log('PASS - ALL PROVIDER SECURITY TESTS');
}
main().catch(error=>{console.error(error);process.exitCode=1;});

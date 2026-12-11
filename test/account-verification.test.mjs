import test from 'node:test';import assert from 'node:assert/strict';import {verifyGoogleAccount} from '../src/backends/account-verification.mjs';import {syncBrowserCredential} from '../src/backends/browser-credential-sync.mjs';import {AppError} from '../src/common.mjs';
import {robinError} from '../src/backends/robin-errors.mjs';
const id='g_'+'b'.repeat(24);
function fixture(){let a={id,email:'synthetic@example.invalid',enabled:false,backend_enabled:{aist:false,robin:true},cookie_revision:'one',models:[{id:'image-test',capabilities:[1]},{id:'gemini-flash-test',capabilities:[1]}],grants:{aist:'synced',robin:'authenticated'}},calls=0;const usage=[],steps=[];const engine={prepareAccount:async account=>account,async *generate(account,input){calls++;assert.equal(account.id,id);assert.equal(input.model,'gemini-flash-test');yield{kind:'text',text:'OK'};yield{kind:'finish'};}};const robin={cache:new Map(),modes:async()=>[{id:'gemini-flash-test'}],execute:async(_path,{verificationAccount})=>{calls++;assert.equal(verificationAccount.id,id);return{response:Response.json({choices:[{message:{content:'OK'}}]}),release(){}};}};return{accounts:{get:async()=>a,put:async next=>{a=structuredClone(next);},recordUsage:async(...args)=>usage.push(args)},backends:{get:b=>b==='aist'?{engine}:robin},engine,steps,usage,get:()=>({a,calls})};}
for(const backend of ['aist','robin'])test(backend+' verifies only selected account once and preserves independent switches',async()=>{const f=fixture();const r=await verifyGoogleAccount(f,id,backend,undefined,s=>f.steps.push(s));assert.equal(r.verified,true);assert.equal(f.get().calls,1);assert.deepEqual(f.steps,['models','generation']);assert.equal(f.get().a.grants[backend],'verified');assert.deepEqual(f.get().a.backend_enabled,{aist:false,robin:true});assert.equal(f.usage[0][1],backend);});
test('failed generation retains credentials and catalog, records a specific failure and never retries',async()=>{const f=fixture();f.engine.generate=async function*(){throw new AppError(403,'synthetic permission denied','fixture_denied');};await assert.rejects(verifyGoogleAccount(f,id,'aist'),{code:'fixture_denied'});assert.equal(f.get().a.cookie_revision,'one');assert.equal(f.get().a.models.length,2);assert.equal(f.get().a.grants.aist,'synced');assert.equal(f.get().a.verification.aist.state,'failed');assert.equal(f.usage[0][2],false);});
test('sync saves private credentials before validation and does not roll them back on a model rejection',async()=>{let account,stored={};const accounts={get:async()=>{if(!account)throw new AppError(404,'missing');return account;},put:async v=>{account=structuredClone(v);}};let checked=0;const grants={read:async()=>stored,save:async(_id,v)=>{stored=structuredClone(v);}};await assert.rejects(syncBrowserCredential({accounts,grants,verify:async()=>{checked++;assert.equal(stored.aist.cookies.length,2);throw new AppError(403,'denied','fixture_denied');}},{account_id:id,expected_email:'synthetic@example.invalid',target:'aist',authuser:0,cookies:[{name:'SID',value:'synthetic',domain:'.google.com'},{name:'SAPISID',value:'synthetic',domain:'.google.com'}]}),{code:'fixture_denied'});assert.equal(checked,1);assert.ok(stored.aist.revision);assert.equal(account.grants.aist,'synced');});

test('Robin browser sync enables after verification and preserves the other backend', async () => {
 const f=fixture();
 const old=f.get().a;
 old.enabled=true;
 old.backend_enabled={aist:true,robin:false};
 old.grants={aist:'verified',robin:'authenticated'};
 const grants={read:async()=>({}),bindRobin:async()=>{}};
 const verify=(id,backend,signal,step)=>{
  assert.deepEqual(f.get().a.backend_enabled,{aist:true,robin:false});
  return verifyGoogleAccount(f,id,backend,signal,step,{enableRobinAfterSync:true});
 };
 const synced=await syncBrowserCredential({...f,grants,verify},{account_id:id,expected_email:old.email,target:'robin',oauth_token:'synthetic'});
 assert.equal(synced.verified,true);
 assert.deepEqual(f.get().a.backend_enabled,{aist:true,robin:true});
 assert.equal(f.get().a.grants.robin,'verified');
});

test('Robin recovery uses the saved grant, keeps legacy isolation on rebind, and restores scheduling only after verification',async()=>{
 const f=fixture(),a=f.get().a,robin=f.backends.get('robin');
 a.grants={aist:'verified',robin:'needs_conversation_cleanup'};
 a.backend_enabled={aist:true,robin:false};a.enabled=true;
 let recoveryAttempts=0;
 robin.recoverCleanup=async(account,_signal,confirmed)=>{
  recoveryAttempts++;
  assert.equal(account.grants.robin,'needs_conversation_cleanup');
  if(!confirmed)throw new AppError(409,'legacy cleanup','robin_cleanup_confirmation_required');
  return true;
 };
 await assert.rejects(syncBrowserCredential({...f,grants:{read:async()=>({}),bindRobin:async()=>{}},verify:(id,backend,signal,progress)=>
   verifyGoogleAccount(f,id,backend,signal,progress,{enableRobinAfterSync:true})},
  {account_id:id,expected_email:a.email,target:'robin',oauth_token:'synthetic'}),{code:'robin_cleanup_confirmation_required'});
 assert.equal(f.get().calls,0);assert.equal(f.get().a.grants.robin,'needs_conversation_cleanup');
 const verified=await verifyGoogleAccount(f,id,'robin',undefined,undefined,{cleanupConfirmed:true});
 assert.equal(recoveryAttempts,2);assert.equal(f.get().calls,1);assert.equal(verified.verified,true);
 assert.deepEqual(f.get().a.backend_enabled,{aist:true,robin:true});
});

test('Robin browser sync keeps a disabled backend off on generation failure or cancellation', async () => {
 for(const cancel of [false,true]){
  const f=fixture();
  const old=f.get().a;
  old.backend_enabled={aist:false,robin:false};
  const controller=new AbortController();
  const verify=(id,backend,signal,step)=>verifyGoogleAccount(f,id,backend,signal,step,{enableRobinAfterSync:true});
  const robin=f.backends.get('robin');
  const execute=robin.execute;
  robin.execute=async(...args)=>{
   if(!cancel)throw new AppError(502,'synthetic failure','fixture_denied');
   const result=await execute(...args);
   controller.abort();
   return result;
  };
  let exchanged=false;
  const grants={read:async()=>({}),bindRobin:async()=>{exchanged=true;}};
  await assert.rejects(syncBrowserCredential({...f,grants,verify},{
   account_id:id,expected_email:old.email,target:'robin',oauth_token:'synthetic',
  },controller.signal),{code:cancel?'cancelled':'fixture_denied'});
  assert.equal(exchanged,true);
  assert.equal(f.get().a.grants.robin,'authenticated');
  assert.deepEqual(f.get().a.backend_enabled,{aist:false,robin:false});
  assert.equal(f.get().a.enabled,false);
 }
});


test("Robin verification records the failed RPC and clears the prior runtime error after success", async () => {
 const f=fixture();
 const robin=f.backends.get("robin");
 const readModels=robin.modes;
 robin.modes=async()=>{
  throw robinError(new AppError(502,"Robin 上游拒绝请求（gRPC 9）","backend_rpc_failed"),"catalog",9);
 };
 await assert.rejects(verifyGoogleAccount(f,id,"robin"),{code:"backend_rpc_failed"});
 assert.equal(f.get().a.verification.robin.state,"failed");
 assert.deepEqual(f.get().a.verification.robin.diagnostic,{phase:"catalog",rpc:"GetUserStatus",grpc_status:9,reason:null});
 assert.equal(f.usage.length,0);
 robin.modes=readModels;
 f.get().a.robin_error={code:"backend_rpc_failed"};
 await verifyGoogleAccount(f,id,"robin");
 assert.equal(f.get().a.verification.robin.state,"verified");
 assert.equal(f.get().a.robin_error,undefined);
});

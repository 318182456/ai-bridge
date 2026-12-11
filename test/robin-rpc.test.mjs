import test from 'node:test';
import assert from 'node:assert/strict';
import {Duplex} from 'node:stream';
import {AppError} from '../src/common.mjs';
import {Robin} from '../src/backends/robin.mjs';
import {RobinRPC} from '../src/backends/robin-rpc.mjs';
import {first, message} from '../src/backends/robin-wire.mjs';

test('Robin maps reasoning effort before calling upstream and reports default thinking for none', async () => {
 const account = {id: 'synthetic-account', grants: {robin: 'verified'}};
 const models = [{id: 'gemini-auto', mode: 'synthetic-mode'}];
 const shard = message([[1, 'answer'], [7, 'OK']]);
 const answer = message([[1003, message([[1, message([[1, shard], [2, message([[1, 'synthetic-conversation']])]])]])]]);
 const sent = [];
 const rpc = {
  async *call(method, frames) {
   if (method === 'DeleteConversation') return;
   assert.equal(method, 'ProcessQuery');
   const initial = first(frames[0].data, 1000).value;
   const context = first(first(initial, 1001).value, 1).value;
   sent.push(first(context, 48)?.value);
   yield answer;
  },
 };
 const robin = new Robin({dataDir: 'synthetic', rpc, tokenProvider: async () => 'synthetic-token'});
 robin.cache.set(account.id, {at: Date.now(), models});
 const json = {model: 'gemini-auto', messages: [{role: 'user', content: 'Reply with OK'}]};
 const execute = effort => robin.execute('/v1/chat/completions', {
  json: {...json, reasoning_effort: effort}, verificationAccount: account,
 });

 for (const [effort, expected] of [[undefined, undefined], ['none', undefined], ['minimal', 1n],
  ['low', 1n], ['medium', 4n], ['high', 2n], ['xhigh', 2n], ['max', 2n]]) {
  const {response} = await execute(effort);
  const body = await response.json();
  assert.equal(body.choices[0].message.content, 'OK');
  assert.deepEqual(body.ai_bridge.ignored_parameters, effort === 'none' ? ['reasoning_effort'] : []);
  assert.equal(sent.pop(), expected);
 }
 for (const effort of ['invalid', 1, ['high']]) {
  await assert.rejects(execute(effort), {status: 400, code: 'unsupported_parameter'});
 }
 assert.deepEqual(sent, []);
});

test('Robin returns a validated client tool call through SSE and cleans its conversation', async () => {
 const account={id:'synthetic-account',grants:{robin:'verified'}};
 const models=[{id:'gemini-auto',mode:'synthetic-mode'}];
 const toolJson=JSON.stringify({content:'',tool_calls:[{name:'lookup',arguments:{id:7}}]});
 const shard=message([[1,'answer'],[7,'```json\n'+toolJson+'\n```']]);
 const answer=message([[1003,message([[1,message([[1,shard],[2,message([[1,'synthetic-conversation']])]])]])]]);
 const methods=[];
 const rpc={async *call(method){
  methods.push(method);
  if(method==='ProcessQuery')yield answer;
 }};
 const robin=new Robin({dataDir:'synthetic',rpc,tokenProvider:async()=>'synthetic-token'});
 robin.cache.set(account.id,{at:Date.now(),models});
 const {response}=await robin.execute('/v1/chat/completions',{verificationAccount:account,json:{
  model:'gemini-auto',stream:true,messages:[{role:'user',content:'Look up item 7'}],
  tools:[{type:'function',function:{name:'lookup',parameters:{type:'object',properties:{id:{type:'integer'}},required:['id']}}}],
 }});
 const chunks=(await response.text()).split('\n\n');
 const firstChunk=JSON.parse(chunks[0].slice('data: '.length));
 const lastChunk=JSON.parse(chunks[1].slice('data: '.length));
 assert.deepEqual(firstChunk.choices[0].delta.tool_calls[0].function,{name:'lookup',arguments:'{"id":7}'});
 assert.equal(firstChunk.choices[0].delta.tool_calls[0].index,0);
 assert.equal(firstChunk.choices[0].finish_reason,null);
 assert.equal(lastChunk.choices[0].finish_reason,'tool_calls');
 assert.equal(chunks[2],'data: [DONE]');
 assert.deepEqual(methods,['ProcessQuery','DeleteConversation']);
});

test('Robin cancellation interrupts pending TLS and never opens an HTTP/2 stream',async()=>{
 let opened=0,entered;
 const ready=new Promise(resolve=>entered=resolve);
 const rpc=new RobinRPC({connect:()=>{opened++;throw Error('must not connect');},connectTLS:(_host,_port,{signal})=>new Promise((_resolve,reject)=>{entered();signal.addEventListener('abort',()=>reject(Object.assign(Error('aborted'),{name:'AbortError'})),{once:true});})});
 const controller=new AbortController();
 const work=(async()=>{for await(const _ of rpc.call('GetUserStatus',[],{token:'synthetic-token',signal:controller.signal})){} })();
 await ready;controller.abort();await assert.rejects(work,error=>error.code==='cancelled'||error.status===499);assert.equal(opened,0);assert.equal(rpc.users,0);rpc.close();
});

test('Robin shutdown disposes a TLS socket which completes after cancellation',async()=>{
 let finish,entered,destroyed=0,opened=0;
 const ready=new Promise(resolve=>entered=resolve);
 const rpc=new RobinRPC({connect:()=>{opened++;},connectTLS:()=>new Promise(resolve=>{finish=resolve;entered();})});
 const work=rpc.sessionFor();await ready;rpc.close();finish({destroy(){destroyed++;}});
 await assert.rejects(work);assert.equal(destroyed,1);assert.equal(opened,0);assert.equal(rpc.session,null);
});


function fixtureRpc({event = "trailers", headers, cleanupTimeout = 5000}) {
 const rpc = new RobinRPC({timeout: 1000, cleanupTimeout});
 rpc.sessionFor=async()=>({
  request(){
   const stream=new Duplex({
    read(){},
    write(_chunk,_encoding,callback){callback();},
   });
   stream.close=()=>stream.push(null);
   setImmediate(()=>{
    stream.emit("response",event==="response"?{":status":200,...headers}:{":status":200});
    if(event==="trailers")stream.emit("trailers",headers);
    if(headers)stream.push(null);
   });
   return stream;
  },
 });
 return rpc;
}

async function collectRpc(rpc,method) {
 for await (const _ of rpc.call(method,[],{token:"synthetic-token"})) {}
}

test("Robin records only safe fixed gRPC causes from headers or trailers", async t => {
 const unsafe="Private prompt details for synthetic@example.invalid";
 const examples=[
  ["GetUserStatus","response","Please accept the Terms of Service. "+unsafe,"catalog","上游提示需要确认服务条款"],
  ["ProcessQuery","trailers",unsafe,"generation",null],
  ["DeleteConversation","trailers","Account not eligible for this model. "+unsafe,"cleanup","上游提示账号不符合该模型的使用条件"],
 ];
 for(const [method,event,message,phase,reason] of examples){
  const rpc=fixtureRpc({event,headers:{"grpc-status":"9","grpc-message":encodeURIComponent(message)}});
  t.after(()=>rpc.close());
  await assert.rejects(collectRpc(rpc,method),error=>{
   assert.equal(error.status,502);
   assert.equal(error.code,"backend_rpc_failed");
   assert.deepEqual(error.robinDiagnostic,{phase,rpc:method,grpc_status:9,reason});
   assert.doesNotMatch(error.message+JSON.stringify(error.robinDiagnostic),/synthetic@example|Private prompt/);
   return true;
  });
 }
 const malformed=fixtureRpc({headers:{"grpc-status":"malformed-status"}});
 t.after(()=>malformed.close());
 await assert.rejects(collectRpc(malformed,"DeleteConversation"),error=>
  error.code==="backend_rpc_failed"&&error.robinDiagnostic.grpc_status===null);
 const missing=fixtureRpc({headers:{}});
 t.after(()=>missing.close());
 await assert.rejects(collectRpc(missing,"DeleteConversation"),{code:"backend_cleanup_unconfirmed"});
});

test("Robin has an independent deadline for conversation cleanup", async t => {
 const rpc=fixtureRpc({event:"response",cleanupTimeout:20});
 const keepAlive=setTimeout(()=>{},500);
 t.after(()=>{clearTimeout(keepAlive);rpc.close();});
 await assert.rejects(collectRpc(rpc,"DeleteConversation"),error=>{
  assert.equal(error.status,504);
  assert.equal(error.code,"backend_timeout");
  assert.equal(error.robinDiagnostic.phase,"cleanup");
  return true;
 });
});

test("Robin retains a runtime cleanup error with the existing account isolation", async () => {
 const account={id:"runtime-fixture",enabled:true,backend_enabled:{aist:true,robin:true},grants:{aist:"verified",robin:"verified"}};
 const registry={list:async()=>[structuredClone(account)],get:async()=>account,put:async()=>{}};
 const models=[{id:"gemini-auto",mode:"synthetic-mode"}];
 const shard=message([[1,"answer"],[7,"OK"]]);
 const answer=message([[1003,message([[1,message([[1,shard],[2,message([[1,"current-conversation"]])]])]])]]);
 let deletionCalls=0;
 const robin=new Robin({dataDir:"synthetic",accounts:registry,tokenProvider:async()=>"synthetic-token",
  rpc:{async *call(method){
   if(method==="ProcessQuery")yield answer;
   else{deletionCalls++;throw new AppError(504,"Robin 请求超时","backend_timeout");}
  }},
 });
 robin.cache.set(account.id,{at:Date.now(),models});
 await assert.rejects(robin.execute("/v1/chat/completions",{json:{model:"gemini-auto",messages:[{role:"user",content:"OK"}]}}),
  {code:"backend_timeout"});
 assert.equal(deletionCalls,2);
 assert.equal(account.grants.robin,"needs_conversation_cleanup");
 assert.equal(account.backend_enabled.aist,true);
 assert.equal(account.robin_error.diagnostic.rpc,"DeleteConversation");
 assert.equal(account.robin_error.code,"backend_timeout");
 assert.deepEqual(account.robin_cleanup,{pending:["current-conversation"],unknown:false,restore_enabled:true});
 assert.equal(account.enabled,true);
});

test("Robin verifies an explicit pre-data auth refusal without replaying generation or isolating the account",async()=>{
 const rejected=fixtureRpc({headers:{"grpc-status":"16"}});let refusal;
 try{await collectRpc(rejected,"ProcessQuery");}catch(error){refusal=error;}finally{rejected.close();}
 assert.equal(refusal.rejectedWithoutData,true);
 const a={id:"runtime-fixture",enabled:true,grants:{robin:"verified"}};
 const registry={list:async()=>[structuredClone(a)],get:async()=>a,put:async()=>{}};
 const used=[],calls=[];
 const robin=new Robin({dataDir:"synthetic",accounts:registry,tokenProvider:async(_id,_signal,{rejectedToken})=>{
  used.push(rejectedToken);return rejectedToken?"renewed":"original";
 },rpc:{async *call(method){calls.push(method);throw refusal;}}});
 robin.cache.set(a.id,{at:Date.now(),models:[{id:"gemini-auto",mode:"synthetic"}]});
 await assert.rejects(robin.execute("/v1/chat/completions",{json:{model:"gemini-auto",messages:[{role:"user",content:"OK"}]}}),{code:"robin_access_refreshed"});
 assert.deepEqual(calls,["ProcessQuery"]);assert.deepEqual(used,[undefined,"original"]);
 assert.equal(a.grants.robin,"verified");assert.equal(a.robin_cleanup,undefined);
});

test("Robin retries only stored owned conversation IDs and keeps legacy cases isolated until confirmed",async()=>{
 const a={id:"runtime-fixture",enabled:false,grants:{robin:"needs_conversation_cleanup"},backend_enabled:{robin:true}};
 const ids=[],registry={put:async()=>{}};
 const robin=new Robin({dataDir:"synthetic",accounts:registry,tokenProvider:async()=>"synthetic",rpc:{async *call(method,[frame]){
  assert.equal(method,"DeleteConversation");ids.push(first(frame.data,1).value.toString());
 }}});
 await assert.rejects(robin.recoverCleanup(a,undefined,false),{code:"robin_cleanup_confirmation_required"});
 assert.deepEqual(ids,[]);
 assert.equal(await robin.recoverCleanup(a,undefined,true),true);
 a.robin_cleanup.pending.push("owned-id");
 assert.equal(await robin.recoverCleanup(a,undefined,false),true);
 assert.deepEqual(ids,["owned-id"]);assert.deepEqual(a.robin_cleanup.pending,[]);
 assert.equal(a.grants.robin,"needs_conversation_cleanup");
});

import test from 'node:test';
import assert from 'node:assert/strict';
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

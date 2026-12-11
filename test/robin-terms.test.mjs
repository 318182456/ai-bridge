import {test} from "node:test";
import assert from "node:assert/strict";
import {registerRobinTerms} from "../src/admin/robin-terms.mjs";
import {fields,message} from "../src/backends/robin-wire.mjs";

const accountId="g_"+"1".repeat(24),otherId="g_"+"2".repeat(24);
const url="https://support.google.com/gemini?p=awb_phh";
const at=Date.UTC(2026,0,1);

function fixture(){
 const routes=[],calls=[];
 const state={now:at,version:9,url,flag:" ",master:"mock-primary",email:"sample@example.invalid",
  reply:message([[1,message([[1,3]])]]),acceptError:null,activeSession:true};
 const account={id:accountId,email:"sample@example.invalid",grants:{robin:"needs_conversation_cleanup"},enabled:false};
 const robin={
  token:async()=> "mock-access",
  rpc:{async *call(method,[frame],options){
   assert.equal(options.token,"mock-access");assert.ok(options.signal instanceof AbortSignal);
   calls.push({method,frame:frame.data});
   if(method==="GetTermsOfServiceVersion")yield message([[1,1],[2,state.version],[3,message([[1,state.flag],[5,state.url]])]]);
   else if(method==="AcceptTermsOfService") {
    if(state.acceptError)throw state.acceptError;
    if(state.reply!==null)yield state.reply;
   }
   else assert.fail("unexpected RPC "+method);
  }}
 };
 registerRobinTerms({register:(method,path,access,handler)=>routes.push({method,path,access,handler}),
  send:(res,data)=>{res.data=data;},body:async req=>req.input,accounts:{get:async id=>({...account,id})},
  grants:{read:async()=>({robin:{email:state.email,master_token:state.master,android_id:"sample-device"}})},
  backends:{get:()=>robin},queue:{add:async (action,_signal,meta)=>{
   assert.ok(meta.key||meta.sharedKey);return action(new AbortController().signal);
  }},owner:p=>p.session,checkSession:req=>{assert.ok(state.activeSession,"expired admin session");return{session:req.session};},now:()=>state.now});
 const request=async (suffix,input,id=accountId,session="mock-admin")=>{
  const path="/api/backends/robin/accounts/"+id+"/terms/"+suffix;
  const route=routes.find(r=>r.path.test(path));
  assert.equal(route.method,"POST");assert.equal(route.access,"mutation");
  const res={};
  await route.handler({req:{input,session},res,principal:{session},match:route.path.exec(path)});
  return res.data;
 };
 const preview=()=>request("preview",{});
 const confirm=(preview,opts={})=>request("accept",{confirmed:true,preview_id:preview.preview_id,version:preview.version,...opts});
 return {state,account,calls,request,preview,confirm};
}

test("Robin terms preview is read-only and one explicit version-bound confirmation is submitted once",async()=>{
 const ctx=fixture(),preview=await ctx.preview();
 assert.equal(preview.version,9);
 assert.equal(preview.url,url);
 assert.equal(preview.expires_at,new Date(at+600000).toISOString());
 assert.deepEqual(Object.keys(preview).sort(),["expires_at","preview_id","url","version"]);
 assert.deepEqual(ctx.calls.map(x=>x.method),["GetTermsOfServiceVersion"]);
 await assert.rejects(ctx.confirm(preview,{confirmed:false}),{status:400});
 assert.equal(ctx.calls.length,1);
 const accepted=await ctx.confirm(preview);
 assert.deepEqual(accepted,{version:9,accepted_at:new Date(at).toISOString()});
 assert.deepEqual(ctx.calls.map(x=>x.method),["GetTermsOfServiceVersion","GetTermsOfServiceVersion","AcceptTermsOfService"]);
 const get=fields(ctx.calls[0].frame);
 assert.equal(fields(get.find(f=>f.tag===2).value)[0].value,2n);
 const accept=fields(ctx.calls[2].frame);
 assert.equal(accept.find(f=>f.tag===5).value,1n);
 assert.equal(accept.find(f=>f.tag===6).value,9n);
 assert.equal(fields(accept.find(f=>f.tag===7).value)[0].value,2n);
 assert.equal(ctx.account.grants.robin,"needs_conversation_cleanup");
 await assert.rejects(ctx.confirm(preview),{code:"robin_terms_preview_expired"});
 assert.equal(ctx.calls.length,3);
});

test("Robin terms confirmation is scoped to the admin session, account and previewed version",async()=>{
 const ctx=fixture(),preview=await ctx.preview();
 const input={confirmed:true,preview_id:preview.preview_id,version:preview.version};
 await assert.rejects(ctx.request("accept",input,otherId),{code:"robin_terms_preview_expired"});
 await assert.rejects(ctx.request("accept",input,accountId,"other-session"),{code:"robin_terms_preview_expired"});
 await assert.rejects(ctx.confirm(preview,{version:10}),{code:"robin_terms_preview_expired"});
 ctx.state.now+=600000;
 await assert.rejects(ctx.confirm(preview),{code:"robin_terms_preview_expired"});
 assert.deepEqual(ctx.calls.map(x=>x.method),["GetTermsOfServiceVersion"]);
});

test("Robin terms rechecks the admin session before sending a queued confirmation",async()=>{
 const ctx=fixture(),preview=await ctx.preview();
 ctx.state.activeSession=false;
 await assert.rejects(ctx.confirm(preview),/expired admin session/);
 assert.ok(ctx.calls.every(x=>x.method==="GetTermsOfServiceVersion"));
});

test("Robin terms confirmation is stopped for changed documents, versions or stored authorization",async()=>{
 for(const [change,error] of [
  [{flag:"a change in the terms summary"},"robin_terms_version_changed"],
  [{version:10},"robin_terms_version_changed"],
  [{url:"https://policies.google.com/terms"},"robin_terms_version_changed"],
  [{master:"new mock token"},"robin_terms_preview_expired"],
 ]) {
  const ctx=fixture(),preview=await ctx.preview();
  Object.assign(ctx.state,change);
  await assert.rejects(ctx.confirm(preview),{code:error});
  assert.ok(ctx.calls.every(x=>x.method==="GetTermsOfServiceVersion"));
 }
});

test("Robin terms rejects unverifiable links and does not treat an empty response as a confirmation",async()=>{
 for(const wrong of ["https://other.example.invalid", "http://support.google.com/gemini","https://support.google.com/gemini?token=mock-value"]){
  const ctx=fixture();
  ctx.state.url=wrong;
  await assert.rejects(ctx.preview(),{code:"robin_terms_document_unavailable"});
 }
 const ctx=fixture(),preview=await ctx.preview();
 ctx.state.reply=Buffer.alloc(0);
 await assert.rejects(ctx.confirm(preview),{code:"robin_terms_receipt_missing"});
 assert.equal(ctx.account.enabled,false);
 await assert.rejects(ctx.confirm(preview),{code:"robin_terms_preview_expired"});
});

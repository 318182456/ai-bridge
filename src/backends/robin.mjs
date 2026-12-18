import {cleanupPlan} from './robin-recovery.mjs';
import {backendEnabled} from './account-state.mjs';
import {GoogleAccounts} from "./google-store.mjs";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {RobinRPC} from "./robin-rpc.mjs";
import {robinError} from "./robin-errors.mjs";
import {decodeRobinQuota} from "./robin-quota.mjs";
import {message,decodeModes,queryFrames,decodeAnswer} from "./robin-wire.mjs";
import {prepareChat,toolMessage} from "../chat.mjs";
import {AppError,object} from "../common.mjs";
const robinThinking = new Map([
  ["none", undefined], ["minimal", 1], ["low", 1], ["medium", 4],
  ["high", 2], ["xhigh", 2], ["max", 2],
]);
const MAX_PENDING_CONVERSATIONS=16;
const ownsConversationId=id=>typeof id==='string'&&id.length<=256&&/^[^\s\x00-\x1f\x7f]+$/.test(id);
// Native in-process implementation. No sidecar server, vendored service or localhost HTTP.
export class Robin {
 constructor({dataDir,logger,rpc=new RobinRPC(),tokenProvider,accounts=new GoogleAccounts(dataDir)}={}){Object.assign(this,{dir:join(dataDir,"backends","robin"),logger,rpc,tokenProvider,registry:accounts});this.cursor=0;this.active=0;this.conversations=new Map();this.cache=new Map();}
 status(){return{id:"robin",state:this.active?"ready":"managed",active_requests:this.active,resident_processes:0};}
 async catalogEntries(){return(await this.registry.list()).flatMap(a=>(a.robin_models||[]).map(model=>({model,account:{id:a.id,name:a.name||a.email},available:backendEnabled(a,"robin")&&["verified","authenticated"].includes(a.grants?.robin),checked_at:a.checked_at})));}
 async accountIdentity(id){const a=await this.registry.get(id);return{id:a.id,name:a.name||a.email};}
 async recordUsage(id,success,tokens){await this.registry.recordUsage(id,"robin",success,tokens);}
 async accounts(){return(await this.registry.list()).map(a=>({...a,state:a.grants?.robin==="verified"?"ready":a.grants?.robin||"not_authorized"}));}
 async saveOutcome(id,{isolate,conversation,uncertainConversation,failure,remember}){
  const current=await this.registry.get(id);
  if(isolate){
   const previous=this.cleanupState(current),pending=new Set(previous?.pending);
   const known=ownsConversationId(conversation)&&(pending.has(conversation)||pending.size<MAX_PENDING_CONVERSATIONS);
   if(known)pending.add(conversation);
   current.robin_cleanup={pending:[...pending],unknown:!!previous?.unknown||!known||uncertainConversation,restore_enabled:previous?.restore_enabled??backendEnabled(current,"robin")};
   if(!previous)current.robin_cleanup_retry=cleanupPlan(current,failure,0);
   const aist=backendEnabled(current,"aist");
   current.backend_enabled={aist,robin:false};current.enabled=aist;
   current.grants={...current.grants,robin:"needs_conversation_cleanup"};
  }
  if(remember&&failure?.robinDiagnostic&&(![404,499].includes(failure.status)||isolate)){
   current.robin_error={checked_at:new Date().toISOString(),code:failure.code,message:failure.message,diagnostic:failure.robinDiagnostic};
  }else if(remember&&!failure&&current.robin_error&&current.grants.robin!=="needs_conversation_cleanup"){
   delete current.robin_error;
  }else if(!isolate)return;
  await this.registry.put(current);
 }
 async verify(account,signal){const models=await this.modes(account,signal),model=models.find(m=>/flash/i.test(m.id))||models[0];if(!model)throw new AppError(503,"Robin 没有可验证模型");const result=await this.execute("/v1/chat/completions",{json:{model:model.id,messages:[{role:"user",content:"Reply with OK only."}]},signal,verificationAccount:account});const response=await result.response.json();if(!response.choices?.[0]?.message?.content)throw new AppError(502,"Robin 生成校验未返回正文");account.robin_models=models;account.grants.robin="verified";await this.registry.put(account);}
 async selectAccount(input){const all=(await this.accounts()).filter(a=>backendEnabled(a,"robin")&&["verified","authenticated"].includes(a.grants?.robin)&&(!input.account_id||input.account_id===a.id));const base=input.model.replace(/-(?:low|medium|high)$/,"");const accounts=all.filter(a=>!a.robin_models?.length||(a.robin_models||[]).some(m=>m.id===input.model||m.id===base));if(!accounts.length)throw new AppError(503,"没有支持此模型的已验证 Robin 账号","no_eligible_account");return accounts[input.account_id?0:this.cursor++%accounts.length].id;}
 async open(path,options){return this.execute(path,options);}
 cleanupState(account){
  if(account.grants?.robin!=="needs_conversation_cleanup")return null;
  const saved=account.robin_cleanup;
  if(!saved)return{pending:[],unknown:true,restore_enabled:account.backend_enabled?.robin===true};
  const pending=Array.isArray(saved.pending)?saved.pending:[];
  const valid=[...new Set(pending.filter(ownsConversationId))].slice(0,MAX_PENDING_CONVERSATIONS);
  return{pending:valid,unknown:saved.unknown!==false||!Array.isArray(saved.pending)||pending.some(id=>!ownsConversationId(id))||new Set(pending).size>MAX_PENDING_CONVERSATIONS,restore_enabled:saved.restore_enabled===true};
 }
 async recoverCleanup(account,signal,confirmed){
  const state=this.cleanupState(account);
  if(!state)return false;
  if(state.unknown&&!confirmed)throw new AppError(409,"仍有无法定位的旧会话，请先在官方 Gemini 中检查并确认清理","robin_cleanup_confirmation_required");
  while(state.pending.length){
   const conversation=state.pending[0];
   if(this.conversations.has(conversation))throw robinError(new AppError(409,"Robin 会话仍在处理，请稍后重试","backend_cleanup_busy"),"cleanup");
   await this.deleteConversation(account,conversation,{signal});
   state.pending.shift();account.robin_cleanup=state;await this.registry.put(account);
  }
  if(state.unknown){state.unknown=false;account.robin_cleanup=state;await this.registry.put(account);}
  return state.restore_enabled;
 }
 async token(account,signal,rejectedToken){
  try{
   if(!this.tokenProvider)throw new AppError(401,"请完成 Google / Robin 授权","backend_auth_required");
   return await this.tokenProvider(account.id,signal,{rejectedToken});
  }catch(error){throw robinError(error,"authorization");}
 }
 async *callWithRenewal(account,method,frames,{signal,token}={}){
  let access=token??await this.token(account,signal);
  for(let attempt=0;attempt<2;attempt++){
   try{
    yield* this.rpc.call(method,frames,{token:access,signal});
    return;
   }catch(error){
    if(attempt||signal?.aborted||!error.rejectedWithoutData)throw error;
    const renewed=await this.token(account,signal,access);
    if(renewed===access)throw error;
    access=renewed;
   }
  }
 }
 async deleteConversation(account,conversation,options){
  try{for await(const _ of this.callWithRenewal(account,"DeleteConversation",[{data:message([[1,conversation],[2,message([[4,2]])]])}],options)){} }
  catch(error){throw robinError(error,"cleanup");}
 }
 async quota(account, parentSignal){
  const timeout = AbortSignal.timeout(30000);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
  let payload;
  try {
   const request = message([[1, message([[4, 2]])]]);
   for await (const frame of this.callWithRenewal(account, "GetUsageInfo", [{data: request}], {signal})) {
    if (payload) throw new AppError(502, "Robin 返回了多条额度响应", "invalid_robin_quota");
    payload = frame;
   }
   return {checked_at: new Date().toISOString(), windows: decodeRobinQuota(payload)};
  } catch (error) {
   if (timeout.aborted && !parentSignal?.aborted) throw new AppError(504, "Robin 额度查询超时", "backend_timeout");
   throw robinError(error, "quota");
  }
 }
 async modes(account,signal){const cache=this.cache.get(account.id);if(cache&&Date.now()-cache.at<300000)return cache.models;let models=[];
  try{
   for await(const frame of this.callWithRenewal(account,"GetUserStatus",[{data:message([[1,message([[4,2]])]])}],{signal}))models.push(...decodeModes(frame));
   if(!models.length)throw new AppError(503,"Robin 未返回账号实时模型目录","backend_models_failed");
  }catch(error){throw robinError(error,"catalog");}
  const current=await this.registry.get(account.id);current.robin_models=models;current.catalog_updated_at={...current.catalog_updated_at,robin:new Date().toISOString()};await this.registry.put(current);
  this.cache.set(account.id,{at:Date.now(),models});return models;}
 async execute(path,{signal,json:input,verificationAccount}={}){
  const accounts=verificationAccount?[verificationAccount]:(await this.accounts()).filter(a=>backendEnabled(a,"robin")&&["verified","authenticated"].includes(a.grants?.robin));if(!accounts.length)throw new AppError(401,"请先完成 Google / Robin 授权","backend_auth_required");
  if(path==="/v1/models"){const all=new Map();for(const account of accounts)for(const m of await this.modes(account,signal))all.set(m.id,{id:m.id,object:"model",owned_by:"robin"});return{response:Response.json({object:"list",data:[...all.values()]}),release:()=>{}};}
  if(path!=="/v1/chat/completions")throw new AppError(400,"不支持此 Robin 接口");
  const {reasoning_effort: effort, ...chatInput} = object(input);
  // ASVS 2.2.1: only the supported effort values can select a Robin protocol setting.
  if (effort != null && !robinThinking.has(effort))
    throw new AppError(400, "Robin 的 reasoning_effort 支持 none、minimal、low、medium、high、xhigh、max", "unsupported_parameter");
  const parsed = prepareChat(chatInput, value => value);
  if (effort === "none") parsed.ignoredParameters.push("reasoning_effort");
  const account=input.account_id?accounts.find(a=>a.id===input.account_id):accounts[this.cursor++%accounts.length];if(!account)throw new AppError(404,"指定 Robin 账号不可用","no_eligible_account");
  const owner=Symbol();this.active++;
  let conversation="",cleaned=false,submitted=false,rejectedBeforeFrames=false,uncertainConversation=false,phase="catalog",failure,token;
  try{
   const models=await this.modes(account,signal),base=input.model.replace(/-(?:low|medium|high)$/,""),model=models.find(m=>m.id===input.model||m.id===base);if(!model)throw new AppError(404,"Robin 账号不支持此模型","model_not_found");
   phase="generation";
   token=await this.token(account,signal);const shards=new Map();let confirmed=false;submitted=true;
   for await(const frame of this.rpc.call("ProcessQuery",queryFrames(parsed.prompt,model.mode,robinThinking.get(effort)),{token,signal,bidi:true})){
    const answer=decodeAnswer(frame);
    if(answer.conversation){
     const existingOwner=this.conversations.get(answer.conversation);
     if(!ownsConversationId(answer.conversation)||(existingOwner&&existingOwner!==owner)||(conversation&&conversation!==answer.conversation)){
      uncertainConversation=true;throw new AppError(502,"Robin 返回了不属于当前请求的会话标识","backend_isolation_failed");
     }
     conversation=answer.conversation;this.conversations.set(conversation,owner);
    }
    if(answer.effectiveMode&&answer.effectiveMode!==model.mode)throw new AppError(502,"Robin 上游切换了请求的模型，已拒绝冒充原模型返回","backend_model_changed");
    for(const part of answer.shards)if(part.text)shards.set(part.id||"default",part.text);
    if([...shards.values()].join("").length>8*1024*1024)throw new AppError(502,"Robin 响应过大");
    if(answer.done){confirmed=true;break;}
   }
   const text=[...shards.values()].join("");if(!text.trim())throw new AppError(502,"Robin 返回空响应","backend_response_empty");
   const assistant=toolMessage({response:text},parsed.tooling,"Robin");const payload={id:"chatcmpl-"+randomUUID(),object:"chat.completion",created:Math.floor(Date.now()/1000),model:input.model,choices:[{index:0,message:assistant,finish_reason:assistant.tool_calls?.length?"tool_calls":"stop"}],ai_bridge:{backend:"robin",account_id:account.id,completion_confirmed:confirmed,usage_source:"not_reported",ignored_parameters:parsed.ignoredParameters,tool_mode:parsed.tooling?"prompt-emulated":null}};
   if(!conversation)throw new AppError(502,"Robin 缺少会话标识，无法确认上下文隔离","backend_isolation_failed");
   phase="cleanup";
   await this.deleteConversation(account,conversation,{token});cleaned=true;
   if(!verificationAccount&&account.grants?.robin==="authenticated"){
    const current=await this.registry.get(account.id);
    if(current.grants?.robin==="authenticated"){current.grants.robin="verified";current.state="ready";current.checked_at=new Date().toISOString();await this.registry.put(current);}
   }
   if(input.stream){
    const delta={...assistant};
    if(assistant.tool_calls)delta.tool_calls=assistant.tool_calls.map((call,index)=>({index,...call}));
    const chunk={...payload,object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason:null}]};
    const finish={...payload,object:"chat.completion.chunk",choices:[{index:0,delta:{},finish_reason:payload.choices[0].finish_reason}]};
    return{response:new Response("data: "+JSON.stringify(chunk)+"\n\ndata: "+JSON.stringify(finish)+"\n\ndata: [DONE]\n\n",{headers:{"content-type":"text/event-stream","x-stream-mode":"buffered"}}),release:()=>{}};
   }
   return{response:Response.json(payload),release:()=>{}};
  }catch(error){
   failure=robinError(error,phase);
   if(submitted&&phase==="generation"&&failure.rejectedWithoutData){
    rejectedBeforeFrames=true;
    try{
     const renewed=await this.token(account,signal,token);
     if(renewed!==token)failure=robinError(new AppError(503,"Robin 已刷新访问令牌，请重试本次请求","robin_access_refreshed"),"generation",16);
    }catch(refreshError){failure=refreshError;}
   }
   throw failure;
  }finally{
   try{
    if(conversation&&!cleaned){try{await this.deleteConversation(account,conversation);cleaned=true;}catch{}}
    const isolate=submitted&&!rejectedBeforeFrames&&(!cleaned||uncertainConversation);
    if(isolate||!verificationAccount){
     try{await this.saveOutcome(account.id,{isolate,conversation:cleaned?null:conversation,uncertainConversation,failure,remember:!verificationAccount});}
     catch(error){
      if(isolate)throw error;
      this.logger?.warn?.("robin.diagnostic_save_failed",{account_id:account.id});
     }
    }
   }finally{if(this.conversations.get(conversation)===owner)this.conversations.delete(conversation);this.active--;}
  }
 }
 async close(){this.rpc.close();}
}

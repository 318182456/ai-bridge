import {AppError,object} from "../common.mjs";
import {registerKeys} from "./keys.mjs";
import {registerSettings} from "./settings.mjs";
import {registerRecords,recordStats} from "./records.mjs";
export function registerAdmin(ctx){
  const {register,send,store,body,quotas,logger,sessions,googleAccounts,queue,backends}=ctx;
  const robinQuotaSnapshots=new Map();
  registerKeys(ctx);registerSettings(ctx);registerRecords(ctx);
  register("GET",/^\/api\/accounts\/(a_[a-f0-9]{16})\/quota$/,"read",async({res,match})=>send(res,quotas.view(match[1])));
  register("POST",/^\/api\/accounts\/(a_[a-f0-9]{16})\/quota$/,"mutation",async({req,res,match})=>{
    const input=await body(req);if(input.force!=null&&typeof input.force!=="boolean")throw new AppError(400,"force 必须为布尔值");
    store.get(match[1]);quotas.refresh(match[1],{force:input.force===true});send(res,quotas.view(match[1]),202);
  });
  register("POST",/^\/api\/backends\/robin\/accounts\/(g_[a-f0-9]{24})\/quota$/,"mutation",async({req,res,match,signal})=>{
    if(Object.keys(object(await body(req))).length)throw new AppError(400,"Robin 额度查询无需参数");
    const id=match[1];
    const snapshot=await queue.add(async jobSignal=>{
      const account=await googleAccounts.get(id);
      const grant=account.grants?.robin;
      if(!["authenticated","verified","needs_conversation_cleanup"].includes(grant))
        throw new AppError(409,"请先授权 Robin","backend_auth_required");
      const now=Date.now();
      for(const [key,cached] of robinQuotaSnapshots)if(cached.expires<=now)robinQuotaSnapshots.delete(key);
      const cached=robinQuotaSnapshots.get(id);
      if(cached?.account===account&&cached.syncedAt===account.synced_at&&cached.grant===grant)return cached.value;
      const value=await backends.get("robin").quota(account,jobSignal);
      robinQuotaSnapshots.set(id,{account,syncedAt:account.synced_at,grant,expires:Date.now()+30000,value});
      return value;
    },signal,{sharedKey:id,resource:"robin-quota:"+id,metadata:{kind:"quota",summary:"查询 Robin 额度"}});
    send(res,snapshot);
  });
  register("POST","/api/accounts/bulk","mutation",async({req,res})=>{
    const input=await body(req);
    if(!Array.isArray(input.ids)||!input.ids.length||input.ids.length>100||typeof input.enabled!=="boolean")throw new AppError(400,"请选择1–100个账号和启用状态");
    const accounts=[...new Set(input.ids)].map(id=>store.get(id)),skipped=[];let updated=0;
    for(const a of accounts){
      if(input.enabled&&(!a.checked_at||!a.models.length||["login_required","account_suspended","generation_unverified"].includes(a.status))){skipped.push({id:a.id,name:a.name,reason:"需先完成登录校验"});continue;}
      a.enabled=input.enabled;if(!a.enabled){a.last_error=null;a.last_verification_error=null;a.quota_error=null;}if(a.enabled)a.status="ready";updated++;
    }
    await store.save();
    await sessions?.closeWhere(s => accounts.some(a => a.id === s.account && !a.enabled));
    logger.info("accounts.bulk_updated",{count:updated});send(res,{updated,skipped});
  });
  register("GET","/api/overview","read",async({res})=>{
    store.prune();const accounts=store.list(),records=store.state.events;
    const google=await googleAccounts?.list()||[];const linked=new Set(google.map(g=>g.agy_account_id).filter(Boolean));const ranking=accounts.filter(a=>!linked.has(a.id));
    for(const g of google){const cli=accounts.find(a=>a.id===g.agy_account_id);const rows=Object.values(g.usage||{});ranking.push({id:g.id,name:cli?.name||g.name||g.email,total_tokens:(cli?.total_tokens||0)+rows.reduce((n,u)=>n+u.total_tokens,0),requests:(cli?.requests||0)+rows.reduce((n,u)=>n+u.requests,0)});}
    const days=new Map(),models=new Map();
    const now=Date.now(),since=now-7*86400000,sinceYesterday=now-86400000,recent={total:0,robin:0};
    for(const e of records){
      const at=Date.parse(e.at);
      if(at>=sinceYesterday&&at<=now){recent.total++;if(e.backend==='robin'||(!e.backend&&e.account_name==='Robin（内置后端）'))recent.robin++;}
      if(!Number.isFinite(at)||at<since)continue;
      const day=new Date(at+8*3600000).toISOString().slice(0,10);
      if(!days.has(day))days.set(day,{day,success:0,failures:0,tokens:0});
      const d=days.get(day);d[e.status===200?"success":"failures"]++;d.tokens+=e.total_tokens||0;
      const name=e.model||"未进入模型调度";if(!models.has(name))models.set(name,{model:name,count:0,tokens:0});
      const m=models.get(name);m.count++;m.tokens+=e.total_tokens||0;
    }
    send(res,{accounts:ranking.length,enabled:accounts.filter(a=>a.enabled&&!linked.has(a.id)).length+google.filter(g=>g.enabled).length,
      totals:accounts.concat(Object.values(store.state.backend_usage)).reduce((t,a)=>({requests:t.requests+a.requests,successes:t.successes+a.successes,failures:t.failures+a.failures,tokens:t.tokens+a.total_tokens,reports:t.reports+(a.token_reports||0)}),{requests:0,successes:0,failures:0,tokens:0,reports:0}),
      retained:recordStats(records),recent_requests:recent,days:[...days.values()].sort((a,b)=>a.day.localeCompare(b.day)),models:[...models.values()].sort((a,b)=>b.count-a.count).slice(0,8),
      ranking:ranking.sort((a,b)=>b.requests-a.requests).slice(0,8).map(a=>({id:a.id,name:a.name,tokens:a.total_tokens,requests:a.requests})),
      retention_days:store.state.settings.log_retention_days,max_entries:store.state.settings.log_max_entries});
  });
}

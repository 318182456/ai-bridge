import {createHash,randomUUID} from "node:crypto";
import {AppError,object} from "../common.mjs";
import {acceptRobinTerms,readRobinTerms} from "../backends/robin-terms.mjs";

const ttl=10*60*1000;
const maxPreviews=1000;
const expired=()=>new AppError(409,"条款预览已失效，请重新查看","robin_terms_preview_expired");

export function registerRobinTerms({register,send,body,accounts,grants,backends,queue,owner,checkSession,now=Date.now}){
 const previews=new Map();
 const robin=()=>backends.get("robin");
 const fingerprint=(...parts)=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
 async function binding(id){
  const account=await accounts.get(id),grant=(await grants.read(id)).robin;
  if(!grant?.master_token)throw new AppError(401,"请先完成 Robin 授权","backend_auth_required");
  if(typeof grant.email!=="string"||typeof account.email!=="string"||grant.email.toLowerCase()!==account.email.toLowerCase())
   throw new AppError(409,"Robin 授权与该账号不匹配","account_identity_mismatch");
  return {account,proof:fingerprint(grant.email,grant.master_token,grant.android_id)};
 }
 function prune(){
  for(const [key,preview] of previews)if(preview.expiresAt<=now())previews.delete(key);
 }
 register("POST",/^\/api\/backends\/robin\/accounts\/(g_[a-f0-9]{24})\/terms\/preview$/,"mutation",
  async({req,res,principal,match,signal})=>{
   if(Object.keys(object(await body(req))).length)throw new AppError(400,"条款预览无需参数");
   const id=match[1],session=fingerprint(owner(principal));
   const result=await queue.add(async jobSignal=>{
    const {account,proof}=await binding(id);
    const {version,url,documentHash}=await readRobinTerms(robin(),account,jobSignal);
    const previewId=randomUUID(),expiresAt=now()+ttl;
    prune();
    for(const [key,preview] of previews)
     if(preview.id===id&&preview.session===session)previews.delete(key);
    if(previews.size>=maxPreviews)throw new AppError(429,"条款预览请求过多，请稍后重试");
    previews.set(previewId,{id,session,proof,version,url,documentHash,expiresAt});
    return {version,url,preview_id:previewId,expires_at:new Date(expiresAt).toISOString()};
   },signal,{sharedKey:id,metadata:{kind:"account",summary:"查看 Robin 服务条款"}});
   send(res,result);
  });
 register("POST",/^\/api\/backends\/robin\/accounts\/(g_[a-f0-9]{24})\/terms\/accept$/,"mutation",
  async({req,res,principal,match,signal})=>{
   const input=object(await body(req)),id=match[1],session=fingerprint(owner(principal));
   if(Object.keys(input).length!==3||input.confirmed!==true||
      typeof input.preview_id!=="string"||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.preview_id)||
      !Number.isSafeInteger(input.version)||input.version<1)
    throw new AppError(400,"请先查看条款，再明确确认同意");
   const result=await queue.add(async jobSignal=>{
    prune();
    const preview=previews.get(input.preview_id);
    if(!preview||preview.id!==id||preview.session!==session||preview.version!==input.version)throw expired();
    // Consume before the first upstream operation so double submits cannot repeat consent.
    previews.delete(input.preview_id);
    const {account,proof}=await binding(id);
    if(proof!==preview.proof)throw expired();
    const current=await readRobinTerms(robin(),account,jobSignal);
    if(current.version!==preview.version||current.url!==preview.url||
       current.documentHash!==preview.documentHash||now()>=preview.expiresAt)
     throw new AppError(409,"Robin 条款已更新或预览已过期，请重新查看","robin_terms_version_changed");
    const latest=await binding(id);
    if(latest.proof!==proof)throw expired();
    return acceptRobinTerms(robin(),latest.account,current.version,jobSignal,{now,beforeSend:()=>{
     if(now()>=preview.expiresAt||fingerprint(owner(checkSession(req)))!==session)throw expired();
    }});
   },signal,{key:id,lane:"login",metadata:{kind:"account",summary:"提交 Robin 服务条款确认"}});
   send(res,result);
  });
}

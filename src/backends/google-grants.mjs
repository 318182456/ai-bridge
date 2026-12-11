import {authResponse} from './google-auth-response.mjs';
import {connectTLS,proxySetting} from "../runtime/tls-tunnel.mjs";
import {mkdir,readFile,writeFile,rename} from "node:fs/promises";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import https from "node:https";
import {AppError} from "../common.mjs";
const reusableAccess=(grant,rejectedToken)=>grant?.access_token&&grant.access_token!==rejectedToken&&grant.expires_at>Date.now()+60000;
const cancelled=()=>new AppError(499,"授权已取消","cancelled");
function awaitAccess(work,signal){
 if(!signal)return work;
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(cancelled());
  signal.addEventListener("abort",abort,{once:true});
  work.then(resolve,reject).finally(()=>signal.removeEventListener("abort",abort));
  if(signal.aborted)abort();
 });
}
// Credentials stay on the server; public account records contain grant states only.
export class GoogleGrants {
 constructor(root,{post,storage}={}){this.storage=storage;this.dir=join(root,"google","grants");this.post=post||authForm;this.pending=new Map();this.writes=new Map();}
 path(id){if(!/^g_[a-f0-9]{24}$/.test(id))throw new AppError(400,"账号标识无效");return join(this.dir,id+".json");}
 async read(id){this.path(id);if(this.storage)return await this.storage.document("google-grant/"+id)||{};try{return JSON.parse(await readFile(this.path(id),"utf8"));}catch(e){if(e.code==="ENOENT")return{};throw e;}}
 async save(id,value){return this.#serializeWrite(id,()=>this.#write(id,value));}
 async #write(id,value){const path=this.path(id);if(this.storage)return this.storage.putDocument("google-grant/"+id,value);await mkdir(this.dir,{recursive:true,mode:0o700});await writeFile(path+".tmp",JSON.stringify(value),{mode:0o600});await rename(path+".tmp",path);}
 async #serializeWrite(id,action){
  const pending=this.writes.get(id),write=(pending?pending.catch(()=>{}):Promise.resolve()).then(action);
  this.writes.set(id,write);
  try{return await write;}finally{if(this.writes.get(id)===write)this.writes.delete(id);}
 }
 async bindRobin(account,oauthToken,signal){
  if(typeof oauthToken!=="string"||!oauthToken||oauthToken.length>16384)throw new AppError(400,"Google 未返回有效的 Robin 授权","robin_authorization_missing");
  const old=await this.read(account.id),androidId=old.robin?.android_id||randomBytes(8).toString("hex");
  // Explicitly accepted gpsoauth compatibility placeholder; this is not genuine device attestation.
  // Keep token acceptance and exact Google-returned identity mandatory (ASVS 16.5.3).
  const values=await this.post({accountType:"HOSTED_OR_GOOGLE",Email:account.email,has_permission:"1",source:"android",androidId,service:"ac2dm",add_account:"1",ACCESS_TOKEN:"1",Token:oauthToken,droidguard_results:"dummy123",client_sig:"38918a453d07199354f8b19af05ec6562ced5788"},{signal});
  if(!values.Token)throw new AppError(401,"Google 未授予 Robin 访问权限","robin_authorization_failed");
  // Bind the returned Google subject to the selected account; never silently relabel another identity.
  if(typeof values.Email!=="string"||values.Email.toLowerCase()!==account.email.toLowerCase())throw new AppError(409,"Google 授权身份与所选账号不一致，请选择该账号重新授权","account_identity_mismatch");
  old.robin={email:account.email,android_id:androidId,master_token:values.Token};await this.save(account.id,old);return{bound:true};
 }
 async robinToken(id,signal,{rejectedToken}={}){
  if(signal?.aborted)throw cancelled();
  const pending=this.pending.get(id);
  if(pending){
   const {token,renewed}=await awaitAccess(pending,signal);
   if(renewed||token!==rejectedToken)return token;
   // A concurrent ordinary lookup may have returned this rejected token from cache.
   return this.robinToken(id,signal,{rejectedToken});
  }
  const work=(async()=>{
   const grant=(await this.read(id)).robin;
   if(!grant?.master_token)throw new AppError(401,"Robin 尚未授权","backend_auth_required");
   if(reusableAccess(grant,rejectedToken))return{token:grant.access_token,renewed:false};
   // The shared exchange has its own network deadlines. Cancellation belongs to each waiter.
   const data=await this.post({accountType:"HOSTED_OR_GOOGLE",Email:grant.email,has_permission:"1",source:"android",androidId:grant.android_id,EncryptedPasswd:grant.master_token,service:"oauth2:https://www.googleapis.com/auth/assistant",app:"com.google.android.googlequicksearchbox",client_sig:"38918a453d07199354f8b19af05ec6562ced5788"});
   if(!data.Auth)throw new AppError(401,"Robin 授权需要重新确认","backend_auth_required");
   // Keep the last identity check and write together with explicit grant mutations.
   return this.#serializeWrite(id,async()=>{
    const latest=await this.read(id),current=latest.robin;
    if(current?.master_token!==grant.master_token||current.android_id!==grant.android_id||current.email!==grant.email||current.access_token!==grant.access_token){
     if(current?.master_token&&reusableAccess(current,rejectedToken))return{token:current.access_token,renewed:false};
     throw new AppError(409,"Robin 授权已更新，请重试","robin_grant_changed");
    }
    const lifetime=Number(data.ExpiresIn);
    latest.robin={...current,access_token:data.Auth,expires_at:Date.now()+(Number.isFinite(lifetime)&&lifetime>0?Math.min(lifetime,86400):3600)*1000};
    await this.#write(id,latest);
    return{token:data.Auth,renewed:true};
   });
  })().finally(()=>this.pending.delete(id));
  this.pending.set(id,work);
  return (await awaitAccess(work,signal)).token;
 }
}
function authForm(values,{signal}={}){
 const body=new URLSearchParams(values).toString();const agent=proxySetting()?new https.Agent({keepAlive:false}):false;if(agent)agent.createConnection=(_options,done)=>{connectTLS("android.clients.google.com",443,{signal}).then(socket=>done(null,socket),done);};return new Promise((resolve,reject)=>{
  const req=https.request({hostname:"android.clients.google.com",path:"/auth",method:"POST",agent,headers:{"accept-encoding":"identity","content-type":"application/x-www-form-urlencoded","content-length":Buffer.byteLength(body),"user-agent":"GoogleAuth/1.4"},signal,timeout:20000},response=>{
   let size=0;const chunks=[];response.on("data",b=>{size+=b.length;if(size>65536)response.destroy();else chunks.push(b);});response.once("error",()=>reject(new AppError(502,"Google 授权响应中断","google_auth_failed")));response.once("end",()=>{try{resolve(authResponse(response.statusCode,Buffer.concat(chunks).toString("utf8"),{phase:values.Token?"master":"access"}));}catch(error){reject(error);}});
  });req.once("timeout",()=>req.destroy());req.once("error",()=>reject(new AppError(signal?.aborted?499:502,signal?.aborted?"授权已取消":"Google 授权连接失败",signal?.aborted?"cancelled":"google_auth_failed")));req.once("close",()=>agent&&agent.destroy());req.end(body);
 });
}

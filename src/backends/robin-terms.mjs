import {createHash} from "node:crypto";
import {AppError} from "../common.mjs";
import {fields,message} from "./robin-wire.mjs";

const maxVersion=0x7fffffff;
const timeoutMs=12000;
const maxReplyBytes=512*1024;
// Android client type matches ProcessQuery. The ToS source is a separate enum.
// Android request and response field evidence: Summeretto docs/stage2-robin-protocol.md §5.7.6.
// Main-service numeric version and timestamp: gemini-app2api docs/ACCOUNT_LIFECYCLE.md.
const androidMetadata=message([[4,2]]);
const invalid=()=>new AppError(502,"Robin 返回的条款资料无效","robin_terms_invalid");

function single(entries,tag,wire){
 const matches=entries.filter(entry=>entry.tag===tag);
 if(matches.length>1||matches.some(entry=>entry.wire!==wire))throw invalid();
 return matches[0]?.value;
}

function googleDocument(value){
 if(value.length>2048)return null;
 const text=value.toString("utf8");
 let url;
 try{url=new URL(text);}catch{return null;}
 if(url.protocol!=="https:"||url.port||url.username||url.password||url.hash)return null;
 const knownPath=(url.hostname==="support.google.com"&&/^\/gemini(?:\/answer\/\d+)?\/?$/.test(url.pathname))||
  (url.hostname==="policies.google.com"&&/^\/(?:terms|privacy)\/?$/.test(url.pathname));
 if(!knownPath)return null;
 for(const [key,value] of url.searchParams)
  if(!["p","hl"].includes(key)||!/^[A-Za-z0-9_-]{1,80}$/.test(value)||url.searchParams.getAll(key).length!==1)return null;
 return url.href;
}

async function unary(robin,account,method,data,signal,beforeSend){
 const token=await robin.token(account,signal);
 beforeSend?.();
 let response;
 try{
  for await(const frame of robin.rpc.call(method,[{data}],{token,signal})){
   if(response!==undefined||!Buffer.isBuffer(frame)||frame.length>maxReplyBytes)throw invalid();
   response=frame;
  }
 }catch(error){
  const grpc=error.robinDiagnostic?.grpc_status;
  if(Number.isInteger(grpc))throw new AppError(error.status,"Robin 条款请求被上游拒绝（gRPC "+grpc+"）",error.code);
  throw error;
 }
 if(response===undefined)throw invalid();
 return response;
}

function deadline(signal){
 return AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)].filter(Boolean));
}

export async function readRobinTerms(robin,account,signal){
 const reply=await unary(robin,account,"GetTermsOfServiceVersion",message([[1,"zh-CN"],[2,androidMetadata]]),deadline(signal));
 const entries=fields(reply),version=single(entries,2,0),document=single(entries,3,2);
 if(version===undefined||version<1n||version>BigInt(maxVersion)||!document)
  throw new AppError(409,"Robin 未返回可确认的条款版本，请在官方 Gemini 查阅","robin_terms_unavailable");
 const links=new Set(),documentFields=fields(document);
 for(const tag of [1,4,5]){
  const value=single(documentFields,tag,2);
  const url=value&&googleDocument(value);
  if(url)links.add(url);
 }
 if(links.size!==1)
  throw new AppError(409,"Robin 未返回单一可核对的官方条款链接，请在官方 Gemini 查阅","robin_terms_document_unavailable");
 return {version:Number(version),url:[...links][0],documentHash:createHash("sha256").update(document).digest("hex")};
}

export async function acceptRobinTerms(robin,account,version,signal,{now=Date.now,beforeSend}={}){
 if(!Number.isSafeInteger(version)||version<1||version>maxVersion)throw invalid();
 const submittedAt=now();
 const timestamp=message([[1,Math.floor(submittedAt/1000)],[2,(submittedAt%1000)*1000000]]);
 const request=message([[4,"AI Bridge"],[5,1],[6,version],[7,androidMetadata],[10,timestamp]]);
 const reply=await unary(robin,account,"AcceptTermsOfService",request,deadline(signal),beforeSend);
 const confirmation=single(fields(reply),1,2);
 if(!confirmation)throw new AppError(502,"Robin 未返回完整的条款确认回执","robin_terms_receipt_missing");
 fields(confirmation);
 return {version,accepted_at:new Date(now()).toISOString()};
}

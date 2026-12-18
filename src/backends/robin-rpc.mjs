import {connectTLS} from "../runtime/tls-tunnel.mjs";
import http2 from "node:http2";
import {setTimeout as sleep} from "node:timers/promises";
import {GrpcDecoder,grpc} from "./robin-wire.mjs";
import {AppError} from "../common.mjs";
import {robinError,robinPreconditionReason} from "./robin-errors.mjs";

const phases = new Map([
 ["GetUserStatus","catalog"],["GetUsageInfo","quota"],["ProcessQuery","generation"],["DeleteConversation","cleanup"],
 ["GetTermsOfServiceVersion","terms_version"],["AcceptTermsOfService","terms_accept"],
]);
const incompleteUnary={
 cleanup:["Robin 未确认会话已清理","backend_cleanup_unconfirmed"],
 quota:["Robin 未确认额度查询完成","invalid_robin_quota"],
 terms_version:["Robin 未确认条款查询完成","invalid_robin_terms_response"],
 terms_accept:["Robin 未确认收到条款确认","invalid_robin_terms_response"],
};
export class RobinRPC {
 constructor({origin="https://robinfrontend-pa.googleapis.com",timeout=180000,cleanupTimeout=15000,connect=http2.connect,connectTLS:tlsConnector=connectTLS}={}){Object.assign(this,{origin,timeout,cleanupTimeout,connect,tlsConnector});this.session=null;this.users=0;this.idle=null;}
 async sessionFor(signal){
  if(signal?.aborted)throw new AppError(499,"请求已取消","cancelled");
  const wait=promise=>signal?new Promise((resolve,reject)=>{const abort=()=>{signal.removeEventListener("abort",abort);reject(new AppError(499,"请求已取消","cancelled"));};signal.addEventListener("abort",abort,{once:true});promise.then(value=>{signal.removeEventListener("abort",abort);resolve(value);},error=>{signal.removeEventListener("abort",abort);reject(error);});if(signal.aborted)abort();}):promise;
  if(this.session&&!this.session.closed&&!this.session.destroyed)return this.session;
  if(this.connecting)return wait(this.connecting);
  const controller=new AbortController();this.connectionController=controller;
  this.connecting=(async()=>{
   const url=new URL(this.origin),socket=await this.tlsConnector(url.hostname,Number(url.port)||443,{alpn:["h2"],signal:controller.signal});
   if(controller.signal.aborted){socket.destroy();throw new AppError(499,"请求已取消","cancelled");}
   const s=this.connect(this.origin,{createConnection:()=>socket,settings:{enablePush:false}});
   s.on("error",()=>{if(this.session===s)this.session=null;});s.on("goaway",()=>{if(this.session===s)this.session=null;s.close();});this.session=s;return s;
  })().finally(()=>{if(this.connectionController===controller)this.connectionController=null;this.connecting=null;});return wait(this.connecting);
 }

 async *call(method,frames,{token,signal,bidi=false}={}){
  const phase=phases.get(method);
  if(!phase||typeof token!=="string"||/[\r\n]/.test(token))throw new AppError(400,"Robin RPC 参数无效");
  if(signal?.aborted)throw robinError(new AppError(499,"请求已取消","cancelled"),phase);
  clearTimeout(this.idle);this.users++;
  const controller=new AbortController(),cancel=()=>controller.abort();
  signal?.addEventListener("abort",cancel,{once:true});
  const operationTimeout=phase==='cleanup'?this.cleanupTimeout:incompleteUnary[phase]?20000:this.timeout;
  const timeout=Math.min(this.timeout,operationTimeout);
  const timer=setTimeout(cancel,timeout);timer.unref?.();
  let stream,writer,status=null,invalidStatus=false,httpStatus=0,reason=null,receivedData=false;
  const readStatus=headers=>{
   if(headers["grpc-status"]==null)return;
   const value=String(headers["grpc-status"]);
   status=/^(?:[0-9]|1[0-6])$/.test(value)?Number(value):null;
   invalidStatus=status===null;
   reason=robinPreconditionReason(status,headers["grpc-message"]);
  };
  const cancelled=()=>robinError(new AppError(signal?.aborted?499:504,signal?.aborted?"请求已取消":"Robin 请求超时",signal?.aborted?"cancelled":"backend_timeout"),phase);
  try{
   stream=(await this.sessionFor(controller.signal)).request({":method":"POST",":path":"/assistant.mobile.robin.RobinService/"+method,"content-type":"application/grpc","te":"trailers","grpc-accept-encoding":"gzip",authorization:"Bearer "+token,"user-agent":"grpc-java/1.60.0"});
   const abort=()=>stream.close(http2.constants.NGHTTP2_CANCEL);controller.signal.addEventListener("abort",abort,{once:true});if(controller.signal.aborted)abort();
   stream.on("response",h=>{httpStatus=Number(h[":status"]);readStatus(h);});stream.on("trailers",readStatus);
   writer=(async()=>{for(const frame of frames){if(controller.signal.aborted)break;stream.write(grpc(frame.data));if(frame.delay)await sleep(frame.delay,undefined,{signal:controller.signal});}if(!bidi&&!controller.signal.aborted)stream.end();})();writer.catch(()=>{});
   const decoder=new GrpcDecoder();for await(const bytes of stream){if(controller.signal.aborted)break;if(bytes.length)receivedData=true;for(const payload of decoder.feed(bytes))yield payload;}
   if(controller.signal.aborted)throw cancelled();
   if(httpStatus===200&&!invalidStatus&&status===null&&incompleteUnary[phase])
    throw robinError(new AppError(502,...incompleteUnary[phase]),phase);
   if(httpStatus!==200||invalidStatus||(status!==null&&status!==0)){
    const suffix=status!=null&&status!==0?"（gRPC "+status+"）":"";
    const error=robinError(new AppError(status===16?401:status===7?403:status===8?429:502,"Robin 上游拒绝请求"+suffix,"backend_rpc_failed"),phase,status,reason);
    if(httpStatus===200&&status===16&&!receivedData)error.rejectedWithoutData=true;
    throw error;
   }
   decoder.finish();
  }catch(error){
   if(controller.signal.aborted)throw cancelled();
   if(error instanceof AppError)throw robinError(error,phase);
   throw robinError(new AppError(502,"Robin 连接失败","backend_connection_failed"),phase);
  }
  finally{clearTimeout(timer);signal?.removeEventListener("abort",cancel);controller.abort();stream?.close();await writer?.catch(()=>{});this.users--;if(!this.users){this.idle=setTimeout(()=>this.close(),120000);this.idle.unref?.();}}
 }
 close(){clearTimeout(this.idle);this.connectionController?.abort();this.session?.destroy();this.session=null;}
}

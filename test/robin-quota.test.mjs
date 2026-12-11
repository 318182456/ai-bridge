import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {Duplex} from "node:stream";
import {createApplication} from "../src/server.mjs";
import {Runner} from "../src/runner.mjs";
import {Robin} from "../src/backends/robin.mjs";
import {RobinRPC} from "../src/backends/robin-rpc.mjs";
import {decodeRobinQuota} from "../src/backends/robin-quota.mjs";
import {message, grpc} from "../src/backends/robin-wire.mjs";

const group=(type, ...rows)=>message([[1,type],...rows.map(row=>[2,row])]);
function usage(value,{label,seconds}={}) {
  const usageField = value === undefined ? [] : [Buffer.alloc(5)];
  if (usageField.length) {
    usageField[0][0]=0x15; // field 2 as float32
    usageField[0].writeFloatLE(value,1);
  }
  return Buffer.concat([
    ...usageField,
    message([...(label?[[3,label]]:[]),...(seconds?[[1,message([[1,seconds],[2,200000000]])]]:[])]),
  ]);
}

test("Robin quota decoding preserves independently reported rows and empty versus unknown usage",()=>{
  const seconds=1796970000;
  const payload=message([
    [3,group(1,usage(0,{label:"Gemini",seconds}),usage(1))],
    [3,group(2,usage(undefined,{seconds}),usage(Number.NaN))],
    [3,group(3,usage(0.5))],
    [3,message([[1,1],[2,usage(0.5)],[3,message([[1,123]])]])],
  ]);
  const refresh_at=new Date(seconds*1000+200).toISOString();
  assert.deepEqual(decodeRobinQuota(payload),[
    {type:"five_hour",label:"Gemini",used_fraction:0,remaining_fraction:1,refresh_at},
    {type:"five_hour",used_fraction:1,remaining_fraction:0,refresh_at:null},
    {type:"weekly",used_fraction:null,remaining_fraction:null,refresh_at},
    {type:"weekly",used_fraction:null,remaining_fraction:null,refresh_at:null},
  ]);
  assert.deepEqual(decodeRobinQuota(message([[3,group(4,usage(0))]])),[]);
  assert.throws(()=>decodeRobinQuota(message([[3,1]])),{code:"invalid_robin_quota"});
});

test("account-scoped Robin quota uses only GetUsageInfo, requires admin and CSRF, and coalesces refreshes",async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),"bridge-robin-quota-"));
  const id="g_"+"a".repeat(24), unbackedId="g_"+"b".repeat(24);
  const password="synthetic-quota-admin-1234", key="synthetic-quota-api-key-1234";
  const frames=[], requests=[];
  let trailingStatus=true;
  const rpc=new RobinRPC();
  rpc.sessionFor=async()=>({request(headers){
    requests.push(headers[":path"]);
    const stream=new Duplex({
      read(){},
      write(chunk,_encoding,done){frames.push(Buffer.from(chunk));done();},
    });
    stream.close=()=>stream.push(null);
    setImmediate(()=>{
      stream.emit("response",{":status":200});
      stream.push(grpc(message([[3,group(1,usage(0.25))]])));
      if(trailingStatus)stream.emit("trailers",{"grpc-status":"0"});
      stream.push(null);
    });
    return stream;
  }});
  const robin=new Robin({dataDir,rpc,tokenProvider:async accountId=>{
    assert.equal(accountId,id);
    return "synthetic-access-token";
  }});
  const app=await createApplication({dataDir,password,key,robin,runner:new Runner({dataDir,command:process.execPath,prefix:[resolve("test/fixtures/fake-cli.mjs")]})});
  t.after(async()=>{
    await app.browserSync.close();app.tasks.close();app.loginManager.close();await app.backends.close();await app.runner.close();
    app.server.closeAllConnections();await new Promise(r=>app.server.close(r));await app.store.pending;await rm(dataDir,{recursive:true,force:true});
  });
  await app.browserSync.accounts.put({id,email:"quota@example.invalid",enabled:false,grants:{robin:"needs_conversation_cleanup"}});
  await app.browserSync.accounts.put({id:unbackedId,email:"no-quota@example.invalid",grants:{aist:"verified",robin:"not_authorized"}});
  await new Promise(r=>app.server.listen(0,"127.0.0.1",r));
  const origin="http://127.0.0.1:"+app.server.address().port;
  const route=accountId=>origin+"/api/backends/robin/accounts/"+accountId+"/quota";
  const post=(url,data,headers={})=>fetch(url,{method:"POST",headers:{origin,"content-type":"application/json",...headers},body:JSON.stringify(data)});
  assert.equal((await post(route(id),{},{authorization:"Bearer "+key})).status,401);
  const login=await post(origin+"/auth/login",{password});
  const cookie=login.headers.get("set-cookie").split(";")[0], csrf=(await login.json()).csrf;
  const credentials={cookie,"x-csrf-token":csrf};
  assert.equal((await post(route(id),{},{cookie})).status,403);
  assert.equal((await post(route(id),{rpc:"ProcessQuery"},credentials)).status,400);
  assert.equal((await post(route("invalid"),{},credentials)).status,404);
  assert.equal((await post(route("g_"+"0".repeat(24)),{},credentials)).status,404);
  assert.equal((await post(route(unbackedId),{},credentials)).status,409);
  assert.equal(requests.length,0);
  const results=await Promise.all([post(route(id),{},credentials),post(route(id),{},credentials)]);
  for(const response of results)assert.equal(response.status,200);
  const [first,second]=await Promise.all(results.map(res=>res.json()));
  assert.deepEqual(first,second);
  assert.deepEqual(first.windows,[{type:"five_hour",used_fraction:0.25,remaining_fraction:0.75,refresh_at:null}]);
  assert.deepEqual(frames,[grpc(message([[1,message([[4,2]])]]))]);
  assert.deepEqual(requests,["/assistant.mobile.robin.RobinService/GetUsageInfo"]);
  assert.equal(app.store.state.events.length,0);

  const account=await app.browserSync.accounts.get(id);
  account.synced_at=new Date().toISOString();
  trailingStatus=false;
  const broken=await post(route(id),{},credentials);
  assert.equal(broken.status,502);
  assert.equal((await broken.json()).error.code,"invalid_robin_quota");
  assert.equal(requests.length,2);
  assert.equal(account.grants.robin,"needs_conversation_cleanup");
});

import test from "node:test";
import assert from "node:assert/strict";
import {Robin} from "../src/backends/robin.mjs";
import {SerialQueue} from "../src/queue.mjs";
import {verifyGoogleAccount} from "../src/backends/account-verification.mjs";
import {cleanupStatus,recoverDue} from "../src/backends/robin-recovery.mjs";
import {setBackendEnabled} from "../src/backends/account-state.mjs";
import {AppError} from "../src/common.mjs";

function fixture() {
  const account = {id:"fixture",grants:{robin:"needs_conversation_cleanup"},enabled:false,
    robin_cleanup:{pending:["owned"],unknown:false,restore_enabled:true}};
  const accounts = {list:async()=>[account],get:async()=>account,put:async()=>{}};
  const robin = new Robin({dataDir:"synthetic",accounts});
  const options = {accounts,backends:new Map([["robin",robin]]),queue:new SerialQueue(),
    verify:verifyGoogleAccount,logger:{warn:assert.fail}};
  const tick = time=>recoverDue(options,new AbortController().signal,()=>time);
  return {account,robin,tick};
}

test("background cleanup retries only pending IDs and verifies before restoring",async()=>{
  const {account,robin,tick}=fixture();
  const calls=[];
  robin.deleteConversation=async(a,id)=>{
    assert.equal(cleanupStatus(a).status,"running");
    calls.push(id);
    if(calls.length===1)throw new AppError(504,"timeout","backend_timeout");
  };
  robin.modes=async()=>[{id:"flash"}];
  robin.execute=async()=>{
    assert.equal(account.enabled,false);
    calls.push("verify");
    return {response:Response.json({choices:[{message:{content:"OK"}}]})};
  };
  await tick(0);
  await tick(59999);
  assert.deepEqual(calls,[]);
  await tick(60000);
  assert.equal(Date.parse(cleanupStatus(account).next_at),360000);
  await tick(360000);
  assert.deepEqual(calls,["owned","owned","verify"]);
  assert.equal(account.backend_enabled.robin,true);
  assert.equal(cleanupStatus(account),null);
  assert.equal(account.robin_cleanup_retry,undefined);
});

test("automatic retries stop after three failures or explicit auth rejection",async()=>{
  for(const auth of [true,false]){
    const {account,robin,tick}=fixture();
    let count=0;
    robin.deleteConversation=async()=>{
      count++;
      throw auth?new AppError(401,"expired","google_auth_invalid_grant"):new AppError(502,"network","google_auth_failed");
    };
    for(const time of [0,60000,360000,1259999,1260000,9999999])await tick(time);
    assert.equal(count,auth?1:3);
    assert.equal(cleanupStatus(account).status,auth?"auth":"exhausted");
    assert.equal(account.enabled,false);
  }
});

test("manual disable and uncertain ownership stop scheduled recovery",async()=>{
  for(const disable of [true,false]){
    const {account,robin,tick}=fixture();
    await tick(0);
    if(disable)setBackendEnabled(account,"robin",false);
    else account.robin_cleanup.unknown=true;
    robin.deleteConversation=assert.fail;
    await tick(60000);
    assert.equal(cleanupStatus(account).status,"manual");
    assert.equal(account.robin_cleanup_retry.attempts,0);
  }
});

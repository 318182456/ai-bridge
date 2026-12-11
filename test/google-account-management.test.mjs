import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {createApplication} from '../src/server.mjs';import {Runner} from '../src/runner.mjs';import {GoogleAccounts} from '../src/backends/google-store.mjs';import {backendEnabled,setBackendEnabled} from '../src/backends/account-state.mjs';import {GoogleGrants} from '../src/backends/google-grants.mjs';import {authResponse} from '../src/backends/google-auth-response.mjs';
const id='g_'+'1'.repeat(24);
test('backend switches persist independently, agy links are explicit, and record deletion preserves native accounts and revokes pairing',async()=>{
 const root=await mkdtemp(join(tmpdir(),'bridge-google-management-')),password='synthetic-management-password-12345';const app=await createApplication({dataDir:root,password,key:'synthetic-api-key-123456789',runner:new Runner({dataDir:root,command:process.execPath,prefix:[resolve('test/fixtures/fake-cli.mjs')]})});await app.browserSync.accounts.put({id,email:'synthetic@example.invalid',enabled:true,state:'authenticated',grants:{aist:'synced',robin:'authenticated'},models:[]});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+app.server.address().port;
 try{const r=await fetch(origin+'/auth/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({password})}),cookie=r.headers.get('set-cookie').split(';')[0],csrf=(await r.json()).csrf;const api=(path,method='GET',data,token=csrf)=>fetch(origin+path,{method,headers:{origin,cookie,'x-csrf-token':token,'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)}),path='/api/backends/aist/accounts/'+id;
 assert.equal((await api(path,'DELETE',undefined,'wrong')).status,403);
 const unknownId='g_'+'0'.repeat(24),robinVerify='/api/backends/robin/accounts/'+unknownId+'/verify';
 for(const input of [{cleanup_confirmed:false},{cleanup_confirmed:'true'},{cleanup_confirmed:true,unknown:true}])
  assert.equal((await api(robinVerify,'POST',input)).status,400);
 assert.equal((await api(robinVerify,'POST',{cleanup_confirmed:true},'wrong')).status,403);
 assert.equal((await api(robinVerify,'POST',{cleanup_confirmed:true})).status,404);
 assert.equal((await api(path+'/verify','POST',{cleanup_confirmed:true})).status,400);
 assert.equal((await api(path+'/name','PATCH',{name:'Alias'},'wrong')).status,403);assert.equal((await api(path+'/name','PATCH',{name:'  '})).status,400);assert.equal((await api(path+'/name','PATCH',{name:'Alias',email:'other@example.invalid'})).status,400);assert.equal((await api(path+'/name','PATCH',{name:'  Personal Robin  '})).status,200);let renamed=await new GoogleAccounts(root).get(id);assert.equal(renamed.name,'Personal Robin');assert.equal(renamed.email,'synthetic@example.invalid');assert.equal(renamed.grants.aist,'synced');const listed=(await(await api('/api/backends/aist/accounts')).json()).accounts[0];assert.equal(listed.name,'Personal Robin');assert.equal(listed.label,'synthetic@example.invalid');

 assert.equal((await api(path,'PATCH',{backend:'aist',enabled:false})).status,200);let a=(await(await api('/api/backends/aist/accounts')).json()).accounts[0];assert.deepEqual(a.backend_enabled,{aist:false,robin:true});assert.equal(a.enabled,true);
 assert.equal((await api(path,'PATCH',{backend:'robin',enabled:false})).status,200);a=await app.browserSync.accounts.get(id);assert.equal(a.enabled,false);assert.equal((await api(path,'PATCH',{backend:'aist',enabled:true})).status,200);const reloaded=await new GoogleAccounts(root).get(id);assert.equal(backendEnabled(reloaded,'aist'),true);assert.equal(backendEnabled(reloaded,'robin'),false);
 const native=await app.store.create({name:'Explicit native account'});const linked=await(await api(path+'/agy','POST',{native_account_id:native.id})).json();assert.equal(linked.account_id,native.id);assert.equal((await app.browserSync.accounts.get(id)).agy_account_id,native.id);assert.equal((await api(path+'/agy','POST',{create:true})).status,200);assert.equal(app.store.list().length,1);assert.equal(app.store.get(native.id).status,'not_logged_in');
 const pair=await(await api('/api/browser-sync','POST',{target:'robin',account_id:id})).json();let release;const blocking=app.queue.add(()=>new Promise(r=>release=r),undefined,{sharedKey:id});await new Promise(r=>setTimeout(r,15));let deleted=false;const deletion=api(path,'DELETE').then(r=>{deleted=true;return r;});await new Promise(r=>setTimeout(r,15));assert.equal(deleted,false);release();await blocking;assert.equal((await deletion).status,200);assert.equal(app.store.list().length,1);await assert.rejects(new GoogleAccounts(root).get(id),{status:404});assert.equal((await fetch(origin+'/api/browser-sync/'+pair.id+'/deliver',{method:'POST',headers:{authorization:'Bearer '+pair.token,'content-type':'application/json'},body:JSON.stringify({oauth_token:'synthetic'})})).status,401);
 }finally{await app.browserSync.close();app.tasks.close();app.loginManager.close();await app.backends.close();await app.runner.close();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));await app.store.pending;await rm(root,{recursive:true,force:true});}
});
test('unauthorized backend cannot be enabled and one switch does not change its sibling',()=>{const a={enabled:true,grants:{aist:'synced',robin:'not_authorized'}};assert.throws(()=>setBackendEnabled(a,'robin',true),{code:'backend_auth_required'});setBackendEnabled(a,'aist',false);assert.equal(backendEnabled(a,'aist'),false);assert.equal(backendEnabled(a,'robin'),false);});
test('Robin binding stores the master grant without minting an access token during login',async()=>{let data={},calls=0;const g=new GoogleGrants('synthetic',{storage:{document:async()=>structuredClone(data),putDocument:async(_k,v)=>{data=structuredClone(v);}},post:async values=>{calls++;assert.ok(values.Token);if(values.droidguard_results!=="dummy123")throw authResponse(400,"Error=MissingDroidguard",{phase:"master"});return{Token:'synthetic-private-master',Email:'synthetic@example.invalid'};}});await g.bindRobin({id,email:'synthetic@example.invalid'},'synthetic-one-use');assert.equal(calls,1);assert.equal(data.robin.access_token,undefined);});
test('JSON OAuth errors identify the exchange phase without exposing returned details',()=>{assert.throws(()=>authResponse(400,JSON.stringify({error:'invalid_scope',error_description:'synthetic-private-token'}),{phase:'access'}),e=>e.code==='google_auth_invalid_scope'&&e.message.includes('访问令牌')&&!e.message.includes('synthetic-private'));assert.throws(()=>authResponse(400,'<html>synthetic-private-secret</html>',{phase:'master'}),e=>e.code==='google_auth_failed'&&e.message.includes('首次凭据交换')&&!e.message.includes('synthetic-private'));});

test('MissingDroidguard is reported as an unmet verification requirement without changing the authorization request',()=>{assert.throws(()=>authResponse(400,'Error=MissingDroidguard',{phase:'master'}),e=>e.code==='google_auth_device_verification_required'&&e.message.includes('首次凭据交换')&&e.message.includes('设备验证')&&!e.message.includes('封禁'));});

test('Google must return the selected identity before a new Robin grant can be stored',async()=>{let saved=0;for(const email of ['other@example.invalid',undefined]){const grants=new GoogleGrants('synthetic',{storage:{document:async()=>({robin:{master_token:'synthetic-old'}}),putDocument:async()=>{saved++;}},post:async()=>({Token:'synthetic-new',...(email?{Email:email}:{})})});await assert.rejects(grants.bindRobin({id,email:"synthetic@example.invalid"},'synthetic-one-shot-token'),{code:'account_identity_mismatch'});}assert.equal(saved,0);});

test('Robin renews a rejected still-live access token once and keeps a newer cached token',async()=>{
 let data={robin:{master_token:'synthetic-master',access_token:'synthetic-access-old',expires_at:Date.now()+3600000}},exchanges=0;
 const grants=new GoogleGrants('synthetic',{
  storage:{document:async()=>structuredClone(data),putDocument:async(_key,value)=>{data=structuredClone(value);}},
  post:async()=>{exchanges++;return{Auth:'synthetic-access-new',ExpiresIn:3600};},
 });
 const ordinary=grants.robinToken(id);
 const renew=()=>grants.robinToken(id,undefined,{rejectedToken:'synthetic-access-old'});
 assert.deepEqual(await Promise.all([ordinary,renew(),renew()]),['synthetic-access-old','synthetic-access-new','synthetic-access-new']);
 assert.equal(exchanges,1);
 assert.equal(await renew(),'synthetic-access-new');
 assert.equal(exchanges,1);
});

test('an in-flight Robin exchange cannot overwrite a newer saved binding',async()=>{
 let data={robin:{master_token:'synthetic-old-master',access_token:'synthetic-rejected',expires_at:Date.now()+3600000}},writes=0;
 let begin,finish;
 const started=new Promise(resolve=>{begin=resolve;}),exchange=new Promise(resolve=>{finish=resolve;});
 const grants=new GoogleGrants('synthetic',{
  storage:{document:async()=>structuredClone(data),putDocument:async(_key,value)=>{writes++;data=structuredClone(value);}},
  post:async()=>{begin();return exchange;},
 });
 const refresh=grants.robinToken(id,undefined,{rejectedToken:'synthetic-rejected'});
 await started;
 data.robin={master_token:'synthetic-new-master',access_token:'synthetic-current-access',expires_at:Date.now()+3600000};
 finish({Auth:'synthetic-late-access',ExpiresIn:3600});
 assert.equal(await refresh,'synthetic-current-access');
 assert.equal(data.robin.master_token,'synthetic-new-master');
 assert.equal(writes,0);
});

test('canceling one token waiter leaves the concurrent same-account refresh available',async()=>{
 let data={robin:{master_token:'synthetic-master'}},exchanges=0;
 let begin,finish;
 const started=new Promise(resolve=>{begin=resolve;}),exchange=new Promise(resolve=>{finish=resolve;});
 const grants=new GoogleGrants('synthetic',{
  storage:{document:async()=>structuredClone(data),putDocument:async(_key,value)=>{data=structuredClone(value);}},
  post:async()=>{exchanges++;begin();return exchange;},
 });
 const controller=new AbortController();
 const first=grants.robinToken(id,controller.signal);
 await started;
 const second=grants.robinToken(id);
 controller.abort();
 await assert.rejects(first,error=>error.status===499&&error.code==='cancelled');
 finish({Auth:'synthetic-fresh-access',ExpiresIn:3600});
 assert.equal(await second,'synthetic-fresh-access');
 assert.equal(exchanges,1);
});

test('grant revocation requested during a refresh commit remains the latest saved state',async()=>{
 let data={robin:{master_token:'synthetic-master'}},reads=0,begin,finish;
 const commitRead=new Promise(resolve=>{begin=resolve;}),resumeRead=new Promise(resolve=>{finish=resolve;});
 const grants=new GoogleGrants('synthetic',{
  storage:{
   document:async()=>{const snapshot=structuredClone(data);if(++reads===2){begin();await resumeRead;}return snapshot;},
   putDocument:async(_key,value)=>{data=structuredClone(value);},
  },
  post:async()=>({Auth:'synthetic-access',ExpiresIn:3600}),
 });
 const refresh=grants.robinToken(id);
 await commitRead;
 const revoke=grants.save(id,{});
 finish();
 await Promise.all([refresh,revoke]);
 assert.deepEqual(data,{});
});
